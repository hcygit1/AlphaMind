# AlphaMind/graph/setup.py

from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
import contextvars
from contextvars import ContextVar
import logging
import threading
from typing import Any, Callable, Dict, Iterator

from langchain_core.messages import HumanMessage
from langchain_core.runnables import RunnableConfig
from langgraph.graph import END, START, StateGraph
from langgraph.prebuilt import ToolNode

from alphamind.agents import (
    create_aggressive_debator,
    create_bear_researcher,
    create_bull_researcher,
    create_conservative_debator,
    create_fundamentals_analyst,
    create_hot_money_tracker,
    create_lockup_watcher,
    create_market_analyst,
    create_neutral_debator,
    create_news_analyst,
    create_policy_analyst,
    create_portfolio_manager,
    create_quality_gate,
    create_research_manager,
    create_social_media_analyst,
    create_trader,
)
from alphamind.agents.utils.agent_states import AgentState

from .conditional_logic import ConditionalLogic

logger = logging.getLogger(__name__)


class ResearchCancelledError(Exception):
    """当用户主动中断投研任务时在节点/工具边界抛出，立即终止后续 LLM 调用。"""


# analyst 注册表：key -> (节点工厂, 报告 state key, 英文标识, 中文阶段名)
ANALYST_REGISTRY: Dict[str, tuple] = {
    "market": (create_market_analyst, "market_report", "Market Analyst", "技术面分析"),
    "social": (create_social_media_analyst, "sentiment_report", "Social Analyst", "舆情情绪分析"),
    "news": (create_news_analyst, "news_report", "News Analyst", "新闻与公告分析"),
    "fundamentals": (create_fundamentals_analyst, "fundamentals_report", "Fundamentals Analyst", "基本面与财务分析"),
    "policy": (create_policy_analyst, "policy_report", "Policy Analyst", "产业与监管政策分析"),
    "hot_money": (create_hot_money_tracker, "hot_money_report", "Hot Money Tracker", "主力资金与龙虎榜追踪"),
    "lockup": (create_lockup_watcher, "lockup_report", "Lockup Watcher", "限售解禁与减持监控"),
}

DEFAULT_MAX_ANALYST_WORKERS = 3
MAX_ANALYST_TOOL_ROUNDS = 8

# 通过 ContextVar 传递运行期中断信号与实时阶段回调，避免写入 LangGraph configurable
# 导致 SqliteSaver 检查点 JSON 序列化报错，同时天然随 copy_context() 传入工作线程。
_runtime_hooks: ContextVar[tuple[threading.Event | None, Callable[[str, str], None] | None]] = (
    ContextVar("alphamind_graph_runtime_hooks", default=(None, None))
)


@contextmanager
def graph_runtime_hooks(
    cancel_event: threading.Event | None = None,
    on_progress: Callable[[str, str], None] | None = None,
) -> Iterator[None]:
    token = _runtime_hooks.set((cancel_event, on_progress))
    try:
        yield
    finally:
        _runtime_hooks.reset(token)


def _check_cancel(cancel_event: threading.Event | None) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise ResearchCancelledError("任务已中断")


def _extract_runtime_hooks(
    config: RunnableConfig | dict[str, Any] | None = None,
) -> tuple[threading.Event | None, Callable[[str, str], None] | None]:
    cancel_event, on_progress = _runtime_hooks.get()
    if cancel_event is not None or on_progress is not None:
        return cancel_event, on_progress
    if not config or not isinstance(config, dict):
        return None, None
    configurable = config.get("configurable") or {}
    return configurable.get("cancel_event"), configurable.get("on_progress")


class GraphSetup:
    """Handles the setup and configuration of the agent graph."""

    def __init__(
        self,
        quick_thinking_llm: Any,
        deep_thinking_llm: Any,
        tool_nodes: Dict[str, ToolNode],
        conditional_logic: ConditionalLogic,
        max_analyst_workers: int = DEFAULT_MAX_ANALYST_WORKERS,
    ):
        """Initialize with required components."""
        self.quick_thinking_llm = quick_thinking_llm
        self.deep_thinking_llm = deep_thinking_llm
        self.tool_nodes = tool_nodes
        self.conditional_logic = conditional_logic
        self.max_analyst_workers = max(1, int(max_analyst_workers))

    def _run_single_analyst(
        self,
        analyst_type: str,
        analyst_node: Callable[[dict[str, Any]], dict[str, Any]],
        report_key: str,
        label: str,
        base_state: dict[str, Any],
        runnable_config: RunnableConfig | None,
        cancel_event: threading.Event | None,
    ) -> str:
        """在独立局部 messages 上下文中执行单个 Analyst 的 ReAct 工具循环，互不污染消息历史。"""
        _check_cancel(cancel_event)
        tool_node = self.tool_nodes[analyst_type]
        company = str(base_state.get("company_of_interest") or "")
        local_messages: list[Any] = [HumanMessage(content=company)]

        try:
            last_content = ""
            for _ in range(MAX_ANALYST_TOOL_ROUNDS):
                _check_cancel(cancel_event)
                local_state = {**base_state, "messages": local_messages}
                out = analyst_node(local_state)
                produced_msgs = out.get("messages") or []
                if produced_msgs:
                    local_messages.extend(produced_msgs)
                    ai_msg = produced_msgs[-1]
                    last_content = str(getattr(ai_msg, "content", "") or "")
                    tool_calls = getattr(ai_msg, "tool_calls", None) or []
                else:
                    tool_calls = []

                report_text = str(out.get(report_key) or "")
                if not tool_calls:
                    return report_text or last_content

                _check_cancel(cancel_event)
                tool_out = tool_node.invoke({"messages": local_messages}, config=runnable_config)
                tool_msgs = tool_out.get("messages") or []
                local_messages.extend(tool_msgs)

            return last_content or (
                f"[分析提示: {label} 达到工具调用轮数上限，已截断返回当前结果。]"
            )
        except ResearchCancelledError:
            raise
        except Exception as exc:
            logger.exception("%s failed: %s", label, exc)
            return (
                f"[分析失败: {label} 在本次运行中遇到错误（{type(exc).__name__}），"
                "未能生成报告。请将该维度视为数据缺失，谨慎评估整体结论。]"
            )

    def _guard_node(
        self,
        node_fn: Callable[[AgentState], dict[str, Any]],
        stage_id: str | None = None,
        stage_message: str | None = None,
        emit_when: Callable[[dict[str, Any]], bool] | None = None,
    ) -> Callable[[AgentState, RunnableConfig], dict[str, Any]]:
        """包装下游节点：前置检查中断信号，完成后按条件推送实时阶段事件。"""

        def wrapped(state: AgentState, config: RunnableConfig | None = None) -> dict[str, Any]:
            cancel_event, on_progress = _extract_runtime_hooks(config)
            _check_cancel(cancel_event)
            result = node_fn(state)
            _check_cancel(cancel_event)
            if (
                on_progress is not None
                and stage_id
                and stage_message
                and (emit_when is None or emit_when(result))
            ):
                on_progress(stage_id, stage_message)
            return result

        return wrapped

    def setup_graph(
        self,
        selected_analysts=[
            "market",
            "social",
            "news",
            "fundamentals",
            "policy",
            "hot_money",
            "lockup",
        ],
    ):
        """Set up and compile the agent workflow graph."""
        if len(selected_analysts) == 0:
            raise ValueError("Trading Agents Graph Setup Error: no analysts selected!")

        unknown = [a for a in selected_analysts if a not in ANALYST_REGISTRY]
        if unknown:
            raise ValueError(
                f"Trading Agents Graph Setup Error: unknown analysts {unknown}; "
                f"available: {list(ANALYST_REGISTRY)}"
            )

        analyst_specs: list[tuple[str, Callable, str, str, str]] = []
        for analyst_type in selected_analysts:
            factory, report_key, label, zh_label = ANALYST_REGISTRY[analyst_type]
            analyst_specs.append(
                (analyst_type, factory(self.quick_thinking_llm), report_key, label, zh_label)
            )

        def run_analysts_parallel(
            state: AgentState, config: RunnableConfig | None = None
        ) -> dict[str, Any]:
            cancel_event, on_progress = _extract_runtime_hooks(config)
            _check_cancel(cancel_event)

            total = len(analyst_specs)
            workers = min(self.max_analyst_workers, total)
            if on_progress is not None:
                on_progress(
                    "analysts",
                    f"启动 {total} 维分析师并行调研（并发度 {workers}）…",
                )

            reports: dict[str, str] = {}
            done_count = 0
            progress_lock = threading.Lock()
            base_state = dict(state)

            if workers == 1:
                for a_type, node_fn, r_key, label, zh_label in analyst_specs:
                    _check_cancel(cancel_event)
                    reports[r_key] = self._run_single_analyst(
                        a_type, node_fn, r_key, label, base_state, config, cancel_event
                    )
                    done_count += 1
                    if on_progress is not None:
                        on_progress(a_type, f"{zh_label}完成（{done_count}/{total}）")
            else:
                executor = ThreadPoolExecutor(
                    max_workers=workers, thread_name_prefix="alphamind-analyst"
                )
                futures = {}
                try:
                    for a_type, node_fn, r_key, label, zh_label in analyst_specs:
                        ctx = contextvars.copy_context()
                        fut = executor.submit(
                            ctx.run,
                            self._run_single_analyst,
                            a_type,
                            node_fn,
                            r_key,
                            label,
                            base_state,
                            config,
                            cancel_event,
                        )
                        futures[fut] = (a_type, r_key, zh_label)

                    for fut in as_completed(futures):
                        a_type, r_key, zh_label = futures[fut]
                        report_content = fut.result()
                        with progress_lock:
                            reports[r_key] = report_content
                            done_count += 1
                            current_done = done_count
                        if on_progress is not None and not (cancel_event and cancel_event.is_set()):
                            on_progress(a_type, f"{zh_label}完成（{current_done}/{total}）")
                except ResearchCancelledError:
                    executor.shutdown(wait=False, cancel_futures=True)
                    raise
                finally:
                    executor.shutdown(wait=False)

            _check_cancel(cancel_event)
            return {
                **reports,
                "messages": [HumanMessage(content="Continue")],
            }

        # Create downstream nodes with cancellation check & granular stage progress
        quality_gate_node = self._guard_node(
            create_quality_gate(self.quick_thinking_llm),
            stage_id="quality_gate",
            stage_message="数据质量门控校验完成",
        )
        bull_researcher_node = self._guard_node(
            create_bull_researcher(self.quick_thinking_llm),
            stage_id="debate",
            stage_message="多方研究员完成论点陈述",
        )
        bear_researcher_node = self._guard_node(
            create_bear_researcher(self.quick_thinking_llm),
            stage_id="debate",
            stage_message="空方研究员完成反驳质询",
        )
        research_manager_node = self._guard_node(
            create_research_manager(self.deep_thinking_llm),
            stage_id="debate",
            stage_message="研究总监完成多空综合裁定",
        )
        trader_node = self._guard_node(
            create_trader(self.quick_thinking_llm),
            stage_id="trader",
            stage_message="交易员生成 A 股仓位与价格执行计划",
        )
        aggressive_analyst = self._guard_node(
            create_aggressive_debator(self.quick_thinking_llm),
            stage_id="risk",
            stage_message="激进派风控评估完成",
        )
        conservative_analyst = self._guard_node(
            create_conservative_debator(self.quick_thinking_llm),
            stage_id="risk",
            stage_message="稳健派风控评估完成",
        )
        neutral_analyst = self._guard_node(
            create_neutral_debator(self.quick_thinking_llm),
            stage_id="risk",
            stage_message="中性派风控评估完成",
        )
        portfolio_manager_node = self._guard_node(
            create_portfolio_manager(self.deep_thinking_llm),
            stage_id="pm",
            stage_message="投资组合经理生成最终投资决策",
        )

        # Build workflow
        workflow = StateGraph(AgentState)
        workflow.add_node("Analysts Parallel", run_analysts_parallel)
        workflow.add_node("Quality Gate", quality_gate_node)
        workflow.add_node("Bull Researcher", bull_researcher_node)
        workflow.add_node("Bear Researcher", bear_researcher_node)
        workflow.add_node("Research Manager", research_manager_node)
        workflow.add_node("Trader", trader_node)
        workflow.add_node("Aggressive Analyst", aggressive_analyst)
        workflow.add_node("Neutral Analyst", neutral_analyst)
        workflow.add_node("Conservative Analyst", conservative_analyst)
        workflow.add_node("Portfolio Manager", portfolio_manager_node)

        # Define edges
        workflow.add_edge(START, "Analysts Parallel")
        workflow.add_edge("Analysts Parallel", "Quality Gate")
        workflow.add_edge("Quality Gate", "Bull Researcher")

        workflow.add_conditional_edges(
            "Bull Researcher",
            self.conditional_logic.should_continue_debate,
            {
                "Bear Researcher": "Bear Researcher",
                "Research Manager": "Research Manager",
            },
        )
        workflow.add_conditional_edges(
            "Bear Researcher",
            self.conditional_logic.should_continue_debate,
            {
                "Bull Researcher": "Bull Researcher",
                "Research Manager": "Research Manager",
            },
        )
        workflow.add_edge("Research Manager", "Trader")
        workflow.add_edge("Trader", "Aggressive Analyst")
        workflow.add_conditional_edges(
            "Aggressive Analyst",
            self.conditional_logic.should_continue_risk_analysis,
            {
                "Conservative Analyst": "Conservative Analyst",
                "Portfolio Manager": "Portfolio Manager",
            },
        )
        workflow.add_conditional_edges(
            "Conservative Analyst",
            self.conditional_logic.should_continue_risk_analysis,
            {
                "Neutral Analyst": "Neutral Analyst",
                "Portfolio Manager": "Portfolio Manager",
            },
        )
        workflow.add_conditional_edges(
            "Neutral Analyst",
            self.conditional_logic.should_continue_risk_analysis,
            {
                "Aggressive Analyst": "Aggressive Analyst",
                "Portfolio Manager": "Portfolio Manager",
            },
        )
        workflow.add_edge("Portfolio Manager", END)

        return workflow
