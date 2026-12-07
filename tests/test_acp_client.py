"""Unit tests for WorkBuddy / ACP stdio JSON-RPC client and LangChain adapter."""

from __future__ import annotations

import os
import sys
import textwrap
from pathlib import Path

import pytest
from langchain_core.tools import tool
from pydantic import BaseModel

from alphamind.agent_runtime.context.types import AgentContext
from alphamind.agent_runtime.runtime import AgentRuntime
from alphamind.agent_runtime.tools.base import ToolResult
from alphamind.agent_runtime.tools.registry import ToolRegistry
from alphamind.llm_clients import create_llm_client
from alphamind.llm_clients.acp_client import (
    WorkBuddyACPChatModel,
    authenticate_workbuddy_acp,
    shutdown_all_acp_workers,
)
from server.core.llm_config import build_research_config
from server.services.agent_service import _has_llm_credentials
from server.services.token_usage import TokenUsageCallback


_MOCK_ACP_SERVER_CODE = textwrap.dedent(
    """\
    import json
    import sys

    init_count = 0
    session_seq = 0

    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        msg = json.loads(line)
        req_id = msg.get("id")
        method = msg.get("method")
        params = msg.get("params") or {}

        if method == "initialize":
            init_count += 1
            sys.stdout.write(json.dumps({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": 1,
                    "agentInfo": {"name": "mock-workbuddy", "version": "1.0.0"},
                },
            }) + "\\n")
            sys.stdout.flush()

        elif method == "authenticate":
            sys.stdout.write(json.dumps({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "_meta": {
                        "codebuddy.ai/userinfo": {
                            "userNickname": "TestQuantUser",
                        }
                    }
                },
            }) + "\\n")
            sys.stdout.flush()

        elif method == "session/new":
            session_seq += 1
            sys.stdout.write(json.dumps({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {"sessionId": f"sess_{session_seq}"},
            }) + "\\n")
            sys.stdout.flush()

        elif method == "session/prompt":
            sess_id = params["sessionId"]
            prompt_blocks = params.get("prompt") or []
            prompt_text = "\\n".join(b.get("text", "") for b in prompt_blocks)

            if "CRASH_ONCE" in prompt_text and not os.path.exists(os.environ["CRASH_MARKER"]):
                open(os.environ["CRASH_MARKER"], "w").write("1")
                sys.exit(1)

            # Decide mock response based on prompt content
            if "Tool Calling Protocol" in prompt_text and "[Tool Result:" not in prompt_text:
                if "stock_quote" in prompt_text:
                    reply = '```json\\n{"tool_calls": [{"name": "stock_quote", "args": {"symbol": "600519"}}]}\\n```'
                elif "echo_tool" in prompt_text:
                    reply = '{"tool_calls": [{"name": "echo_tool", "args": {"query": "茅台"}}]}'
                else:
                    reply = "无需工具"
            elif "JSON Schema:" in prompt_text:
                reply = '{"rating": "Buy", "confidence": 88}'
            else:
                reply = f"ACP回复(init={init_count},sess={session_seq}): 收到请求"

            # Emit thought chunk + two message chunks
            for update in (
                {"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "正在推理..."}},
                {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": reply[:6]}},
                {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": reply[6:]}},
            ):
                sys.stdout.write(json.dumps({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {"sessionId": sess_id, "update": update},
                }) + "\\n")
            sys.stdout.flush()

            # Test bidirectional permission request gets cancelled without hanging
            if "ASK_PERM" in prompt_text:
                sys.stdout.write(json.dumps({
                    "jsonrpc": "2.0",
                    "id": "perm_1",
                    "method": "session/request_permission",
                    "params": {"sessionId": sess_id},
                }) + "\\n")
                sys.stdout.flush()
                perm_resp = json.loads(sys.stdin.readline())
                assert perm_resp["id"] == "perm_1"

            sys.stdout.write(json.dumps({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "stopReason": "end_turn",
                    "usage": {"inputTokens": 40, "outputTokens": 15, "totalTokens": 55},
                },
            }) + "\\n")
            sys.stdout.flush()

        elif method == "session/close":
            sys.stdout.write(json.dumps({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {},
            }) + "\\n")
            sys.stdout.flush()
    """
)


@pytest.fixture()
def mock_acp_cmd(tmp_path: Path):
    script = tmp_path / "mock_acp_server.py"
    script.write_text("import os\n" + _MOCK_ACP_SERVER_CODE, encoding="utf-8")
    yield [sys.executable, "-u", str(script), "--acp"]
    shutdown_all_acp_workers()


def test_acp_chat_invoke_reuses_warm_worker_and_tracks_tokens(mock_acp_cmd):
    usage_cb = TokenUsageCallback()
    client = create_llm_client(
        provider="workbuddy",
        model="deepseek-v4.1-flash",
        custom_command=mock_acp_cmd,
        callbacks=[usage_cb],
    )
    llm = client.get_llm()

    res1 = llm.invoke("你好 ASK_PERM")
    res2 = llm.invoke("第二次调用")

    assert "ACP回复(init=1,sess=1)" in res1.content
    assert "ACP回复(init=1,sess=2)" in res2.content
    assert res1.additional_kwargs.get("reasoning_content") == "正在推理..."

    snap = usage_cb.snapshot()
    assert snap["calls"] == 2
    assert snap["prompt_tokens"] == 80
    assert snap["completion_tokens"] == 30
    assert snap["total_tokens"] == 110


def test_acp_bind_tools_with_langchain_tool_and_agent_runtime(mock_acp_cmd):
    @tool
    def stock_quote(symbol: str) -> str:
        """Fetch latest stock quote."""
        return f"{symbol}: 1520.00"

    llm = WorkBuddyACPChatModel(model="deepseek-v4.1-flash", custom_command=mock_acp_cmd)
    bound = llm.bind_tools([stock_quote])
    ai_msg = bound.invoke("请查询贵州茅台股价")

    assert ai_msg.content == ""
    assert len(ai_msg.tool_calls) == 1
    assert ai_msg.tool_calls[0]["name"] == "stock_quote"
    assert ai_msg.tool_calls[0]["args"] == {"symbol": "600519"}

    # Full multi-turn AgentRuntime loop with OpenAI dict schema tool
    class _EchoTool:
        name = "echo_tool"
        description = "Echo research query"
        parameters = {
            "type": "object",
            "properties": {"query": {"type": "string"}},
            "required": ["query"],
        }

        def run(self, arguments, context):
            return ToolResult(
                tool_name=self.name,
                status="completed",
                content=f"查到结果:{arguments.get('query')}",
                payload=arguments,
            )

    registry = ToolRegistry()
    registry.register(_EchoTool())
    runtime = AgentRuntime(tool_registry=registry, llm=llm)
    resp = runtime.handle_message(
        "帮我查一下茅台",
        AgentContext(user_id="u1", workspace_id="w1", session_id="s1"),
    )
    assert len(resp.tool_cards) == 1
    assert resp.tool_cards[0]["type"] == "echo_tool"
    assert "ACP回复" in resp.content


def test_acp_structured_output_and_crash_recovery(mock_acp_cmd, tmp_path: Path, monkeypatch):
    class _Decision(BaseModel):
        rating: str
        confidence: int

    crash_marker = tmp_path / "crashed.flag"
    monkeypatch.setenv("CRASH_MARKER", str(crash_marker))

    llm = WorkBuddyACPChatModel(model="deepseek-v4.1-flash", custom_command=mock_acp_cmd)

    # First call triggers subprocess crash once; pool should automatically retry on fresh worker
    recovered = llm.invoke("测试恢复 CRASH_ONCE")
    assert "ACP回复(init=1,sess=1)" in recovered.content

    structured = llm.with_structured_output(_Decision)
    parsed = structured.invoke("给出投资评级")
    assert isinstance(parsed, _Decision)
    assert parsed.rating == "Buy"
    assert parsed.confidence == 88


def test_workbuddy_provider_preset_and_credentials(monkeypatch, tmp_path: Path):
    fake_script = tmp_path / "fake_wb.sh"
    fake_script.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    monkeypatch.setenv("ALPHAMIND_LLM_PROVIDER", "workbuddy")
    monkeypatch.setenv("ALPHAMIND_ACP_COMMAND", f"{sys.executable} {fake_script}")
    monkeypatch.setenv("ALPHAMIND_LLM_BACKEND_URL", "https://stale.example.com/v1")
    monkeypatch.delenv("ALPHAMIND_DEEP_LLM", raising=False)
    monkeypatch.delenv("ALPHAMIND_QUICK_LLM", raising=False)

    cfg = build_research_config()
    assert cfg["llm_provider"] == "workbuddy"
    assert cfg["deep_think_llm"] == "deepseek-v4.1-flash"
    assert cfg["quick_think_llm"] == "deepseek-v4.1-flash"
    assert cfg["max_analyst_workers"] == 2
    assert cfg["backend_url"] is None
    assert _has_llm_credentials("workbuddy") is True


def test_authenticate_workbuddy_acp_helper(mock_acp_cmd):
    res = authenticate_workbuddy_acp(method_id="internal", custom_command=mock_acp_cmd)
    userinfo = res["result"]["_meta"]["codebuddy.ai/userinfo"]
    assert userinfo["userNickname"] == "TestQuantUser"

