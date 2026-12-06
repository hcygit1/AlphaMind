"""Keyword fallback intent router (used when no LLM is configured or available)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class Intent:
    name: str
    arguments: dict[str, Any] = field(default_factory=dict)


class IntentRouter:
    def route(self, message: str) -> Intent:
        text = message.strip().lower()
        if any(keyword in text for keyword in ("深度分析", "投研", "分析一下")):
            return Intent(name="deep_research", arguments={"message": message})
        if any(keyword in text for keyword in ("执行决策", "执行交易", "下单")):
            return Intent(name="execute_decision", arguments={})
        if any(keyword in text for keyword in ("持仓", "仓位", "我的账户", "订单")):
            return Intent(name="trading_query", arguments={})
        if any(keyword in text for keyword in ("总结", "报告", "最终决策", "风控")):
            return Intent(name="report_summary", arguments={})
        if any(keyword in text for keyword in ("因子", "ic", "分层")):
            return Intent(name="factor_eval_query", arguments={})
        if any(keyword in text for keyword in ("回测", "策略", "夏普", "换手")):
            return Intent(name="strategy_run_query", arguments={})
        return Intent(name="chat", arguments={})
