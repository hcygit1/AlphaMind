"""Report summary and section detail tool."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from alphamind.agent_runtime.context.types import AgentContext
from alphamind.agent_runtime.tools.base import ToolResult
from server.db.repositories import get_report, list_reports
from server.services.report_service import SECTION_DEFS, build_report_detail

_VALID_SECTION_IDS = [sec_id for sec_id, _, _ in SECTION_DEFS]
_MAX_SECTION_CHARS = 2400


def _clean_ticker(raw: Any) -> str:
    if not raw:
        return ""
    return str(raw).strip().split()[0]


class ReportSummaryTool:
    name = "report_summary"
    description = (
        "只读工具：读取当前打开或指定股票的历史深度投研报告（含最终信号、摘要及指定章节详细正文，如基本面、"
        "市场技术面、政策、游资、解禁、多空辩论、交易计划、风控辩论、最终决策）。"
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "report_id": {
                "type": "string",
                "description": "可选。报告 ID；不传时默认读取当前页面打开的报告，或按 ticker 查找最新报告。",
            },
            "ticker": {
                "type": "string",
                "description": "可选。6 位股票代码（如 '300750'），未指定 report_id 时按代码查找最新一份报告。",
            },
            "section": {
                "type": "string",
                "description": (
                    "可选。要深入读取的报告章节 ID：market / sentiment / news / fundamentals / "
                    "policy / hot_money / lockup / debate / trader / risk / final_decision，或 'all' 获取各章关键内容。"
                ),
            },
        },
    }

    def __init__(self, db_path: Path | str):
        self.db_path = Path(db_path)

    def run(self, arguments: dict[str, Any], context: AgentContext) -> ToolResult:
        page_context = context.page.get("context") or context.page.get("context_json") or {}
        report_id = arguments.get("report_id") or page_context.get("active_report_id")
        ticker_arg = _clean_ticker(arguments.get("ticker"))

        report: dict[str, Any] = {}
        if report_id:
            report = get_report(self.db_path, str(report_id))
            if not report:
                return ToolResult(
                    tool_name=self.name,
                    status="failed",
                    content="没有找到对应报告。",
                    payload={"report_id": report_id},
                )
        elif ticker_arg:
            for item in list_reports(self.db_path):
                if _clean_ticker(item.get("ticker")) == ticker_arg:
                    report = item
                    report_id = item["id"]
                    break
            if not report:
                return ToolResult(
                    tool_name=self.name,
                    status="failed",
                    content=f"没有找到股票 {ticker_arg} 的历史投研报告。",
                    payload={"ticker": ticker_arg},
                )
        else:
            return ToolResult(
                tool_name=self.name,
                status="failed",
                content="当前页面没有可总结的报告。请先打开一个报告或提供股票代码。",
            )

        content_parts = [
            f"{report['ticker']} 在 {report['trade_date']} 的最终信号是 {report['signal']}。摘要：{report['summary']}"
        ]

        requested_section = str(arguments.get("section") or "").strip()
        active_tab = str(page_context.get("active_tab") or "").strip()
        sections = self._load_sections(str(report_id))

        if requested_section == "all" and sections:
            digest = []
            for sec in sections:
                raw_text = (sec.get("raw") or sec.get("summary") or "").strip()
                if raw_text:
                    digest.append(f"【{sec['title']}】\n{raw_text[:500]}")
            if digest:
                content_parts.append("\n\n".join(digest))
        elif requested_section and requested_section in _VALID_SECTION_IDS:
            sec = next((s for s in sections if s.get("id") == requested_section), None)
            if sec:
                body = (sec.get("raw") or sec.get("summary") or "").strip()[:_MAX_SECTION_CHARS]
                content_parts.append(f"章节【{sec['title']}】：\n{body}")
        elif active_tab:
            sec = next((s for s in sections if s.get("id") == active_tab), None)
            if sec:
                body = (sec.get("raw") or sec.get("summary") or "").strip()[:_MAX_SECTION_CHARS]
                content_parts.append(f"当前章节：{sec['title']}。{body}")

        payload: dict[str, Any] = {"report_id": report_id}
        if requested_section:
            payload["section"] = requested_section
        if active_tab:
            payload["active_tab"] = active_tab

        return ToolResult(
            tool_name=self.name,
            status="completed",
            content="\n\n".join(content_parts),
            payload=payload,
        )

    def _load_sections(self, report_id: str) -> list[dict[str, str]]:
        try:
            detail = build_report_detail(self.db_path, report_id)
            return detail.get("sections", [])
        except Exception:
            return []
