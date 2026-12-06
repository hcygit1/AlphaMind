from pathlib import Path
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

from alphamind.agent_runtime.context.types import AgentContext
from alphamind.agent_runtime.router import IntentRouter
from alphamind.agent_runtime.runtime import AgentRuntime
from alphamind.agent_runtime.tools.base import ToolResult
from alphamind.agent_runtime.tools.registry import ToolRegistry
from server.db.connection import init_db
from server.db.repositories import save_page_context, upsert_default_identity, upsert_report
from server.services.agent_service import AgentService


class FakeTool:
    name = "report_summary"

    def run(self, arguments, context):
        return ToolResult(
            tool_name=self.name,
            status="completed",
            content="这是报告摘要。",
            payload={"section": arguments.get("section")},
        )


def make_context():
    return AgentContext(
        user_id="default_user",
        workspace_id="default_workspace",
        session_id="session_1",
        page={"page": "report_detail", "context": {"active_report_id": "report_1"}},
        report={},
        task={},
        memory={},
        recent_messages=[],
    )


def test_intent_router_detects_report_summary():
    router = IntentRouter()
    intent = router.route("总结这个报告")
    assert intent.name == "report_summary"


def test_intent_router_prioritizes_deep_research_for_mixed_report_analysis():
    router = IntentRouter()
    intent = router.route("请分析一下报告")
    assert intent.name == "deep_research"
    assert intent.arguments == {"message": "请分析一下报告"}


def test_intent_router_detects_deep_research():
    router = IntentRouter()
    intent = router.route("帮我做一次深度投研")
    assert intent.name == "deep_research"
    assert intent.arguments == {"message": "帮我做一次深度投研"}


def test_intent_router_detects_trading_query():
    router = IntentRouter()
    assert router.route("查一下我的持仓").name == "trading_query"
    assert router.route("当前仓位怎么样").name == "trading_query"
    assert router.route("看看最近的订单").name == "trading_query"


def test_intent_router_detects_execute_decision():
    router = IntentRouter()
    assert router.route("执行决策").name == "execute_decision"
    assert router.route("帮我下单").name == "execute_decision"


def test_agent_runtime_dispatches_report_summary_tool():
    registry = ToolRegistry()
    registry.register(FakeTool())
    runtime = AgentRuntime(tool_registry=registry)

    response = runtime.handle_message(
        message="总结这个报告",
        context=make_context(),
    )

    assert response.content == "这是报告摘要。"
    assert response.tool_cards == [
        {
            "type": "report_summary",
            "status": "completed",
            "payload": {"section": None},
        }
    ]


def test_agent_runtime_chat_fallback_returns_help_without_tool_cards():
    runtime = AgentRuntime()

    response = runtime.handle_message("你好", make_context())

    assert response.content == "我可以帮你总结当前报告，或启动深度投研任务。"
    assert response.tool_cards == []


def test_agent_runtime_unregistered_tool_fallback_returns_disabled_message():
    runtime = AgentRuntime()

    response = runtime.handle_message("帮我做一次深度投研", make_context())

    assert response.content == "当前版本还没有启用 deep_research 工具。"
    assert response.tool_cards == []


class FakeTradingTool:
    name = "trading_query"
    description = "查询账户持仓"
    parameters = {"type": "object", "properties": {}}

    def run(self, arguments, context):
        return ToolResult(
            tool_name=self.name,
            status="completed",
            content="模拟账户现金 723,517.08 元，持仓 600036 4000 股。",
            payload={"cash": 723517.08},
        )


class ScriptedToolCallingLLM:
    """按预设响应序列模拟支持 bind_tools 的 LangChain ChatModel。"""

    def __init__(self, responses: list[AIMessage]):
        self.responses = list(responses)
        self.bound_schemas = None
        self.calls: list[list] = []

    def bind_tools(self, schemas):
        self.bound_schemas = schemas
        return self

    def invoke(self, messages):
        self.calls.append(list(messages))
        if not self.responses:
            raise AssertionError("ScriptedToolCallingLLM 预设响应已耗尽")
        return self.responses.pop(0)


class BrokenLLM:
    def bind_tools(self, schemas):
        return self

    def invoke(self, messages):
        raise RuntimeError("API connection refused")


def test_agent_runtime_llm_single_tool_call_and_summary():
    registry = ToolRegistry()
    registry.register(FakeTool())
    llm = ScriptedToolCallingLLM(
        [
            AIMessage(
                content="",
                tool_calls=[
                    {"name": "report_summary", "args": {"section": "risk"}, "id": "call_1"}
                ],
            ),
            AIMessage(content="根据报告风控章节，核心风险在于短期原材料价格波动。"),
        ]
    )
    runtime = AgentRuntime(tool_registry=registry, llm=llm)

    response = runtime.handle_message("这份报告的核心风险是什么？", make_context())

    assert response.content == "根据报告风控章节，核心风险在于短期原材料价格波动。"
    assert response.tool_cards == [
        {"type": "report_summary", "status": "completed", "payload": {"section": "risk"}}
    ]
    assert llm.bound_schemas is not None
    assert llm.bound_schemas[0]["function"]["name"] == "report_summary"
    # 第二轮输入必须包含 ToolMessage 回填
    assert any(isinstance(m, ToolMessage) and m.tool_call_id == "call_1" for m in llm.calls[1])


def test_agent_runtime_llm_multi_tool_chaining_and_history_dedup():
    registry = ToolRegistry()
    registry.register(FakeTool())
    registry.register(FakeTradingTool())
    llm = ScriptedToolCallingLLM(
        [
            AIMessage(
                content="",
                tool_calls=[
                    {"name": "report_summary", "args": {"section": "trader"}, "id": "c1"},
                    {"name": "trading_query", "args": {}, "id": "c2"},
                ],
            ),
            AIMessage(content="报告建议逢低布局，您当前可用现金 72.35 万元充足。"),
        ]
    )
    ctx = make_context()
    # 模拟 AgentService 先将当前用户消息入库再传入 recent_messages 的场景
    ctx.recent_messages = [
        {"role": "assistant", "content": "欢迎使用。"},
        {"role": "user", "content": "总结报告并看看我现金够不够买"},
    ]
    runtime = AgentRuntime(tool_registry=registry, llm=llm)

    response = runtime.handle_message("总结报告并看看我现金够不够买", ctx)

    assert "72.35 万元" in response.content
    assert [card["type"] for card in response.tool_cards] == ["report_summary", "trading_query"]
    first_call_humans = [m for m in llm.calls[0] if isinstance(m, HumanMessage)]
    assert len(first_call_humans) == 1
    assert isinstance(llm.calls[0][0], SystemMessage)
    assert "report_1" in llm.calls[0][0].content


def test_agent_runtime_llm_direct_answer_without_tools():
    llm = ScriptedToolCallingLLM([AIMessage(content="A 股实行 T+1 交收制度，当日买入次一交易日方可卖出。")])
    runtime = AgentRuntime(tool_registry=ToolRegistry(), llm=llm)

    response = runtime.handle_message("A股T+1是什么意思？", make_context())

    assert "T+1" in response.content
    assert response.tool_cards == []


def test_agent_runtime_falls_back_to_router_when_llm_fails():
    registry = ToolRegistry()
    registry.register(FakeTool())
    runtime = AgentRuntime(tool_registry=registry, llm=BrokenLLM())

    response = runtime.handle_message("总结这个报告", make_context())

    assert response.content == "这是报告摘要。"
    assert response.tool_cards[0]["type"] == "report_summary"


def test_agent_service_end_to_end_with_injected_llm(tmp_path: Path):
    db_path = tmp_path / "agent_e2e.sqlite3"
    state_path = tmp_path / "state.json"
    state_path.write_text(
        '{"risk_debate_state": {"judge_decision": "严格执行 228 元止损"}, "final_trade_decision": "**Rating**: Buy"}',
        encoding="utf-8",
    )
    init_db(db_path)
    upsert_default_identity(db_path)
    report = upsert_report(db_path, "300750", "2026-11-26", "Buy", "储能超预期", str(state_path))

    llm = ScriptedToolCallingLLM(
        [
            AIMessage(
                content="",
                tool_calls=[{"name": "report_summary", "args": {"section": "risk"}, "id": "call_r1"}],
            ),
            AIMessage(content="风控结论：严格执行 228 元止损纪律。"),
        ]
    )
    service = AgentService(db_path, llm=llm)
    sess = service.create_session("测试会话")
    save_page_context(
        db_path,
        session_id=sess["id"],
        page="report_detail",
        context={"active_report_id": report["id"], "ticker": "300750 宁德时代"},
    )

    result = service.handle_message(sess["id"], "风控怎么说的？")

    assert result["content"] == "风控结论：严格执行 228 元止损纪律。"
    assert result["tool_cards"][0]["type"] == "report_summary"
    assert len(service.list_messages(sess["id"])) == 2
