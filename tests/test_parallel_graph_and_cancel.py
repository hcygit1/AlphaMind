"""Tests for Phase 2: contextvars config isolation, bounded parallel analysts,
isolated per-analyst tool loops, granular progress hooks, and cooperative cancellation.
"""

from __future__ import annotations

import threading
import time
from typing import Any
from unittest.mock import patch

from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.tools import tool
from langgraph.prebuilt import ToolNode
import pytest

from alphamind.dataflows.config import config_context, get_config, set_config
from alphamind.graph.conditional_logic import ConditionalLogic
from alphamind.graph.propagation import Propagator
from alphamind.graph.setup import GraphSetup, ResearchCancelledError, graph_runtime_hooks


def test_dataflows_config_context_thread_isolation():
    set_config({"output_language": "Chinese"})
    seen: dict[str, str] = {}
    barrier = threading.Barrier(2)

    def worker(name: str, lang: str) -> None:
        with config_context({"output_language": lang}):
            barrier.wait(timeout=2.0)
            seen[name] = get_config()["output_language"]

    t1 = threading.Thread(target=worker, args=("t1", "English"))
    t2 = threading.Thread(target=worker, args=("t2", "Japanese"))
    t1.start()
    t2.start()
    t1.join(timeout=3.0)
    t2.join(timeout=3.0)

    assert seen == {"t1": "English", "t2": "Japanese"}
    assert get_config()["output_language"] == "Chinese"


@tool
def _dummy_lookup(ticker: str) -> str:
    """Dummy stock tool for isolated ReAct loop testing."""
    return f"data_for_{ticker}"


def _make_fake_analyst_factory(report_key: str, tag: str, sleep_sec: float = 0.08):
    def factory(_llm: Any):
        def node(state: dict[str, Any]) -> dict[str, Any]:
            msgs = state["messages"]
            has_tool_result = any(isinstance(m, ToolMessage) for m in msgs)
            if not has_tool_result:
                ai = AIMessage(
                    content="",
                    tool_calls=[
                        {
                            "name": "_dummy_lookup",
                            "args": {"ticker": state["company_of_interest"]},
                            "id": f"tc_{tag}",
                        }
                    ],
                )
                return {"messages": [ai], report_key: ""}
            time.sleep(sleep_sec)
            tool_outputs = [m.content for m in msgs if isinstance(m, ToolMessage)]
            report = f"{tag}_report({','.join(str(x) for x in tool_outputs)})"
            return {"messages": [AIMessage(content=report)], report_key: report}

        return node

    return factory


def _stub_downstream_factories(call_log: list[str], cancel_after_qg: threading.Event | None = None):
    def qg(_llm):
        def node(state):
            call_log.append("quality_gate")
            if cancel_after_qg is not None:
                cancel_after_qg.set()
            return {"data_quality_summary": "OK"}

        return node

    def bull(_llm):
        def node(state):
            call_log.append("bull")
            d = dict(state["investment_debate_state"])
            d["count"] = d.get("count", 0) + 1
            d["current_response"] = "Bull: upside"
            return {"investment_debate_state": d}

        return node

    def bear(_llm):
        def node(state):
            call_log.append("bear")
            d = dict(state["investment_debate_state"])
            d["count"] = d.get("count", 0) + 1
            d["current_response"] = "Bear: risk"
            return {"investment_debate_state": d}

        return node

    def rm(_llm):
        def node(state):
            call_log.append("rm")
            d = dict(state["investment_debate_state"])
            d["judge_decision"] = "Buy plan"
            return {"investment_debate_state": d, "investment_plan": "Buy plan"}

        return node

    def trader(_llm):
        def node(state):
            call_log.append("trader")
            return {"trader_investment_plan": "Action: Buy"}

        return node

    def agg(_llm):
        def node(state):
            call_log.append("agg")
            r = dict(state["risk_debate_state"])
            r["count"] = r.get("count", 0) + 1
            r["latest_speaker"] = "Aggressive"
            return {"risk_debate_state": r}

        return node

    def cons(_llm):
        def node(state):
            call_log.append("cons")
            r = dict(state["risk_debate_state"])
            r["count"] = r.get("count", 0) + 1
            r["latest_speaker"] = "Conservative"
            return {"risk_debate_state": r}

        return node

    def neu(_llm):
        def node(state):
            call_log.append("neu")
            r = dict(state["risk_debate_state"])
            r["count"] = r.get("count", 0) + 1
            r["latest_speaker"] = "Neutral"
            return {"risk_debate_state": r}

        return node

    def pm(_llm):
        def node(state):
            call_log.append("pm")
            return {"final_trade_decision": "**Rating**: Buy\n\n**Executive Summary**: OK"}

        return node

    return {
        "create_quality_gate": qg,
        "create_bull_researcher": bull,
        "create_bear_researcher": bear,
        "create_research_manager": rm,
        "create_trader": trader,
        "create_aggressive_debator": agg,
        "create_conservative_debator": cons,
        "create_neutral_debator": neu,
        "create_portfolio_manager": pm,
    }


def test_analysts_run_in_parallel_with_isolated_tool_loops_and_progress():
    selected = ["market", "social", "news", "fundamentals"]
    fake_registry = {
        "market": (_make_fake_analyst_factory("market_report", "MKT", 0.10), "market_report", "Market", "技术面分析"),
        "social": (_make_fake_analyst_factory("sentiment_report", "SOC", 0.10), "sentiment_report", "Social", "舆情分析"),
        "news": (_make_fake_analyst_factory("news_report", "NWS", 0.10), "news_report", "News", "新闻分析"),
        "fundamentals": (_make_fake_analyst_factory("fundamentals_report", "FND", 0.10), "fundamentals_report", "Fund", "基本面分析"),
    }
    tool_nodes = {k: ToolNode([_dummy_lookup], handle_tool_errors=True) for k in selected}
    call_log: list[str] = []
    progress_events: list[tuple[str, str]] = []

    with patch("alphamind.graph.setup.ANALYST_REGISTRY", fake_registry), patch.multiple(
        "alphamind.graph.setup", **_stub_downstream_factories(call_log)
    ):
        setup = GraphSetup(
            quick_thinking_llm=object(),
            deep_thinking_llm=object(),
            tool_nodes=tool_nodes,
            conditional_logic=ConditionalLogic(max_debate_rounds=1, max_risk_discuss_rounds=1),
            max_analyst_workers=4,
        )
        graph = setup.setup_graph(selected).compile()

        init_state = Propagator().create_initial_state("300750", "2026-11-26")
        t0 = time.perf_counter()
        with graph_runtime_hooks(on_progress=lambda stg, msg: progress_events.append((stg, msg))):
            final_state = graph.invoke(init_state)
        elapsed = time.perf_counter() - t0

    # 4 个各睡 0.10s 的分析师串行至少 0.40s；4 并发应在 ~0.12-0.26s 内完成
    assert elapsed < 0.32, f"Expected parallel execution < 0.32s, got {elapsed:.3f}s"
    assert final_state["market_report"] == "MKT_report(data_for_300750)"
    assert final_state["sentiment_report"] == "SOC_report(data_for_300750)"
    assert final_state["news_report"] == "NWS_report(data_for_300750)"
    assert final_state["fundamentals_report"] == "FND_report(data_for_300750)"
    assert "pm" in call_log

    stages = [stg for stg, _ in progress_events]
    for expected_stage in ("analysts", "market", "social", "news", "fundamentals", "quality_gate", "trader", "pm"):
        assert expected_stage in stages


def test_cooperative_cancellation_stops_downstream_llm_nodes():
    selected = ["market", "social"]
    fake_registry = {
        "market": (_make_fake_analyst_factory("market_report", "MKT", 0.01), "market_report", "Market", "技术面分析"),
        "social": (_make_fake_analyst_factory("sentiment_report", "SOC", 0.01), "sentiment_report", "Social", "舆情分析"),
    }
    tool_nodes = {k: ToolNode([_dummy_lookup], handle_tool_errors=True) for k in selected}
    call_log: list[str] = []
    cancel_event = threading.Event()

    with patch("alphamind.graph.setup.ANALYST_REGISTRY", fake_registry), patch.multiple(
        "alphamind.graph.setup",
        **_stub_downstream_factories(call_log, cancel_after_qg=cancel_event),
    ):
        setup = GraphSetup(
            quick_thinking_llm=object(),
            deep_thinking_llm=object(),
            tool_nodes=tool_nodes,
            conditional_logic=ConditionalLogic(max_debate_rounds=1, max_risk_discuss_rounds=1),
            max_analyst_workers=2,
        )
        graph = setup.setup_graph(selected).compile()
        init_state = Propagator().create_initial_state("300750", "2026-11-26")

        with pytest.raises(ResearchCancelledError):
            with graph_runtime_hooks(cancel_event=cancel_event):
                graph.invoke(init_state)

    # Quality Gate 触发中断后，后续辩论、交易员、风控、PM 一个都不应被调用
    assert call_log == ["quality_gate"]


def test_single_analyst_failure_degrades_without_aborting_siblings():
    def broken_factory(_llm):
        def node(_state):
            raise RuntimeError("EastMoney connection reset")

        return node

    selected = ["market", "social"]
    fake_registry = {
        "market": (broken_factory, "market_report", "Market Analyst", "技术面分析"),
        "social": (_make_fake_analyst_factory("sentiment_report", "SOC", 0.01), "sentiment_report", "Social", "舆情分析"),
    }
    tool_nodes = {k: ToolNode([_dummy_lookup], handle_tool_errors=True) for k in selected}
    call_log: list[str] = []

    with patch("alphamind.graph.setup.ANALYST_REGISTRY", fake_registry), patch.multiple(
        "alphamind.graph.setup", **_stub_downstream_factories(call_log)
    ):
        setup = GraphSetup(
            quick_thinking_llm=object(),
            deep_thinking_llm=object(),
            tool_nodes=tool_nodes,
            conditional_logic=ConditionalLogic(max_debate_rounds=1, max_risk_discuss_rounds=1),
            max_analyst_workers=2,
        )
        graph = setup.setup_graph(selected).compile()
        final_state = graph.invoke(Propagator().create_initial_state("300750", "2026-11-26"))

    assert "[分析失败: Market Analyst" in final_state["market_report"]
    assert final_state["sentiment_report"] == "SOC_report(data_for_300750)"
    assert "pm" in call_log
