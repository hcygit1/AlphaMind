"""Agent Runtime orchestration: LLM Tool-Calling loop with deterministic keyword fallback."""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from typing import Any

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage

from alphamind.agent_runtime.context.types import AgentContext
from alphamind.agent_runtime.router import IntentRouter
from alphamind.agent_runtime.tools.registry import ToolRegistry

logger = logging.getLogger(__name__)

_MAX_HISTORY_MESSAGES = 10

_SYSTEM_PROMPT = """你是 AlphaMind A 股智能投研工作台的内置 AI 助手。
请使用简洁、专业、客观的中文回答用户问题，善用 Markdown 列表或重点加粗呈现关键数据。

行为与工具调用准则：
1. 涉及投研报告结论、风险点、估值、多空辩论或具体章节时，优先调用 `report_summary` 获取真实内容，不要凭空编造数据。
2. 涉及账户现金、持仓、T+1 可卖股数、订单或待执行决策时，调用 `trading_query`。
3. 涉及因子实验室 IC/分层表现或策略回测历史表现时，分别调用 `factor_eval_query` 或 `strategy_run_query`。
4. 你可以按需组合调用多个只读工具（例如同时查报告与查持仓）后再给出综合分析。
5. 【严格安全护栏】`execute_decision`（模拟下单）与 `deep_research`（发起后台深度投研）属于有副作用的写操作工具：
   - 仅当用户明确发出执行指令（如“帮我执行决策/下单”、“启动对某股票的深度投研”）时才允许调用；
   - 若用户只是询问“这份报告值不值得买？”、“风险怎么样？”、“我现在现金够买吗？”，严禁调用写操作工具，只可调用只读工具并给出分析建议。
"""


def _extract_text(msg: Any) -> str:
    content = getattr(msg, "content", msg)
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and item.get("type") == "text":
                parts.append(str(item.get("text") or ""))
        return "\n".join(p for p in parts if p).strip()
    return str(content or "").strip()


def _format_page_context(page: dict[str, Any]) -> str:
    if not page:
        return "当前页面上下文：默认工作区（未绑定特定页面状态）"
    page_name = page.get("page") or "unknown"
    ctx = page.get("context") or page.get("context_json") or {}
    if not ctx:
        return f"当前所在页面：{page_name}"
    ctx_str = json.dumps(ctx, ensure_ascii=False)
    return f"当前所在页面：{page_name}\n页面实时状态：{ctx_str}"


def _build_history_messages(message: str, recent_messages: list[dict[str, Any]]) -> list[BaseMessage]:
    history = list(recent_messages or [])
    # AgentService 会先将当前 user 消息落库再读取 recent_messages，避免末尾重复追加同一条提问
    if history and history[-1].get("role") == "user" and str(history[-1].get("content") or "") == message:
        history = history[:-1]
    history = history[-_MAX_HISTORY_MESSAGES:]

    built: list[BaseMessage] = []
    for item in history:
        role = item.get("role")
        text = str(item.get("content") or "").strip()
        if not text:
            continue
        if role == "user":
            built.append(HumanMessage(content=text))
        elif role == "assistant":
            built.append(AIMessage(content=text))
    built.append(HumanMessage(content=message))
    return built


@dataclass
class AgentResponse:
    content: str
    tool_cards: list[dict[str, Any]] = field(default_factory=list)


class AgentRuntime:
    def __init__(
        self,
        tool_registry: ToolRegistry | None = None,
        router: IntentRouter | None = None,
        llm: Any | None = None,
        max_tool_rounds: int = 3,
    ) -> None:
        self.tool_registry = tool_registry or ToolRegistry()
        self.router = router or IntentRouter()
        self.llm = llm
        self.max_tool_rounds = max(1, max_tool_rounds)

    def handle_message(self, message: str, context: AgentContext) -> AgentResponse:
        if self.llm is not None:
            try:
                return self._handle_with_llm(message, context)
            except Exception as exc:
                logger.warning("AgentRuntime LLM 调用失败，回退至规则路由: %s", exc)
        return self._handle_with_router(message, context)

    def _handle_with_llm(self, message: str, context: AgentContext) -> AgentResponse:
        system_text = f"{_SYSTEM_PROMPT}\n{_format_page_context(context.page)}"
        messages: list[BaseMessage] = [
            SystemMessage(content=system_text),
            *_build_history_messages(message, context.recent_messages),
        ]

        schemas = self.tool_registry.tool_schemas()
        runner = (
            self.llm.bind_tools(schemas)
            if schemas and hasattr(self.llm, "bind_tools")
            else self.llm
        )

        tool_cards: list[dict[str, Any]] = []
        tool_outputs: list[str] = []

        for round_idx in range(self.max_tool_rounds):
            ai_msg = runner.invoke(messages)
            tool_calls = getattr(ai_msg, "tool_calls", None) or []
            if not tool_calls:
                final_text = _extract_text(ai_msg)
                if not final_text and tool_outputs:
                    final_text = "\n\n".join(tool_outputs)
                return AgentResponse(
                    content=final_text or "已完成处理。",
                    tool_cards=tool_cards,
                )

            messages.append(ai_msg)
            for call_idx, call in enumerate(tool_calls):
                tool_name = str(call.get("name") or "")
                raw_args = call.get("args") or {}
                if isinstance(raw_args, str):
                    try:
                        arguments = json.loads(raw_args)
                    except Exception:
                        arguments = {}
                elif isinstance(raw_args, dict):
                    arguments = raw_args
                else:
                    arguments = {}
                call_id = str(call.get("id") or f"call_{round_idx}_{call_idx}")

                tool = self.tool_registry.get(tool_name)
                if tool is None:
                    obs_text = f"工具 {tool_name} 未启用或不存在。"
                    tool_cards.append({"type": tool_name, "status": "failed", "payload": {}})
                else:
                    try:
                        result = tool.run(arguments, context)
                        obs_text = result.content
                        tool_outputs.append(result.content)
                        tool_cards.append(
                            {
                                "type": result.tool_name,
                                "status": result.status,
                                "payload": result.payload,
                            }
                        )
                    except Exception as tool_exc:
                        logger.warning("工具 %s 执行异常: %s", tool_name, tool_exc)
                        obs_text = f"工具 {tool_name} 执行出错：{tool_exc}"
                        tool_cards.append(
                            {"type": tool_name, "status": "failed", "payload": {"error": str(tool_exc)}}
                        )

                messages.append(ToolMessage(content=obs_text, tool_call_id=call_id, name=tool_name))

        # 达到最大工具轮数后，不带工具再请求一次汇总总结
        final_msg = self.llm.invoke(messages)
        final_text = _extract_text(final_msg)
        if not final_text and tool_outputs:
            final_text = "\n\n".join(tool_outputs)
        return AgentResponse(
            content=final_text or "已完成查询。",
            tool_cards=tool_cards,
        )

    def _handle_with_router(self, message: str, context: AgentContext) -> AgentResponse:
        intent = self.router.route(message)
        if intent.name == "chat":
            return AgentResponse(content="我可以帮你总结当前报告，或启动深度投研任务。")

        tool = self.tool_registry.get(intent.name)
        if tool is None:
            return AgentResponse(content=f"当前版本还没有启用 {intent.name} 工具。")

        result = tool.run(intent.arguments, context)
        return AgentResponse(
            content=result.content,
            tool_cards=[
                {
                    "type": result.tool_name,
                    "status": result.status,
                    "payload": result.payload,
                }
            ],
        )
