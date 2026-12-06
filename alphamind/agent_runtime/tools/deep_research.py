"""Deep research task creation tool."""

from __future__ import annotations

from datetime import date
from typing import Any

from alphamind.agent_runtime.context.types import AgentContext
from alphamind.agent_runtime.tools.base import ToolResult


def _clean_ticker(raw: Any) -> str:
    if not raw:
        return ""
    return str(raw).strip().split()[0]


class DeepResearchTool:
    name = "deep_research"
    description = (
        "写操作工具（仅在用户明确要求启动/发起深度投研任务时调用）：为指定股票代码与交易日期创建后台多智能体深度投研任务。"
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "ticker": {
                "type": "string",
                "description": "股票代码或简称，例如 '300750' 或 '600519'。",
            },
            "trade_date": {
                "type": "string",
                "description": "分析日期（YYYY-MM-DD）；若用户明确要启动投研但未指定日期，可传今日日期。",
            },
        },
    }

    def __init__(self, research_service):
        self.research_service = research_service

    def run(self, arguments: dict[str, Any], context: AgentContext) -> ToolResult:
        page_context = context.page.get("context") or context.page.get("context_json") or {}
        ticker = _clean_ticker(arguments.get("ticker") or page_context.get("ticker"))
        trade_date = arguments.get("trade_date") or page_context.get("trade_date")
        if ticker and not trade_date and arguments.get("ticker"):
            trade_date = date.today().isoformat()
        if not ticker or not trade_date:
            return ToolResult(
                tool_name=self.name,
                status="failed",
                content="请提供股票代码和分析日期。",
            )

        try:
            task = self.research_service.create_task(str(ticker), str(trade_date))
            self.research_service.start_task(task["id"])
        except RuntimeError as exc:
            return ToolResult(
                tool_name=self.name,
                status="failed",
                content=str(exc),
                payload={
                    "ticker": ticker,
                    "trade_date": trade_date,
                },
            )

        return ToolResult(
            tool_name=self.name,
            status="accepted",
            content=f"已创建 {ticker} 在 {trade_date} 的深度投研任务。",
            payload={
                "task_id": task["id"],
                "ticker": ticker,
                "trade_date": trade_date,
            },
        )
