"""Quant lab read-only query tools: 查询最近因子评价记录与策略回测记录。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from alphamind.agent_runtime.context.types import AgentContext
from alphamind.agent_runtime.tools.base import ToolResult
from server.db.repositories import list_factor_evals, list_strategy_runs


def _fmt_pct(value: float | None) -> str:
    if value is None:
        return "—"
    return f"{value * 100:.2f}%"


class FactorEvalQueryTool:
    name = "factor_eval_query"
    description = (
        "只读工具：查询因子实验室最近保存的价量因子评价记录（含 IC 均值、ICIR、IC 胜率、多空年化收益及 Q1~Q5 分组年化）。"
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "factor_key": {
                "type": "string",
                "description": "可选。按因子名称过滤（如 'momentum'、'reversal'、'volatility'）。",
            },
            "limit": {
                "type": "integer",
                "description": "可选。返回最近记录条数，默认 5。",
            },
        },
    }

    def __init__(self, db_path: Path | str):
        self.db_path = Path(db_path)

    def run(self, arguments: dict[str, Any], context: AgentContext) -> ToolResult:
        factor_key = arguments.get("factor_key") or None
        limit = max(1, min(int(arguments.get("limit") or 5), 20))
        rows = list_factor_evals(self.db_path, factor_key=factor_key, limit=limit)
        if not rows:
            return ToolResult(
                tool_name=self.name,
                status="completed",
                content="暂无已保存的因子评价记录，可先在因子实验室运行一次评价。",
                payload={"records": []},
            )

        lines = []
        for r in rows:
            q_text = ""
            raw_q = r.get("quantile_annuals")
            if raw_q:
                try:
                    q_map = json.loads(raw_q) if isinstance(raw_q, str) else raw_q
                    if isinstance(q_map, dict) and q_map:
                        q_text = "，分组年化 " + " / ".join(
                            f"{k}:{_fmt_pct(v)}" for k, v in q_map.items()
                        )
                except Exception:
                    pass
            ic_mean = f"{r['ic_mean']:.4f}" if r.get("ic_mean") is not None else "—"
            icir = f"{r['icir']:.3f}" if r.get("icir") is not None else "—"
            lines.append(
                f"- {r['factor_key']} ({r['params']}) [{r.get('start_date') or ''}~{r.get('end_date') or ''}, "
                f"{r['n_periods']}期]：IC均值 {ic_mean}，ICIR {icir}，"
                f"胜率 {_fmt_pct(r.get('win_rate'))}，多空年化 {_fmt_pct(r.get('long_short_annual'))}{q_text}"
            )

        return ToolResult(
            tool_name=self.name,
            status="completed",
            content="最近因子评价记录：\n" + "\n".join(lines),
            payload={"count": len(rows), "latest_factor": rows[0]["factor_key"]},
        )


class StrategyRunQueryTool:
    name = "strategy_run_query"
    description = (
        "只读工具：查询策略回测模块最近保存的回测记录（含策略年化、基准年化、夏普比率、最大回撤、月度胜率与换手率）。"
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "name": {
                "type": "string",
                "description": "可选。按策略名称精确过滤。",
            },
            "limit": {
                "type": "integer",
                "description": "可选。返回最近记录条数，默认 5。",
            },
        },
    }

    def __init__(self, db_path: Path | str):
        self.db_path = Path(db_path)

    def run(self, arguments: dict[str, Any], context: AgentContext) -> ToolResult:
        name = arguments.get("name") or None
        limit = max(1, min(int(arguments.get("limit") or 5), 20))
        rows = list_strategy_runs(self.db_path, name=name, limit=limit)
        if not rows:
            return ToolResult(
                tool_name=self.name,
                status="completed",
                content="暂无已保存的策略回测记录，可先在策略回测页运行一次回测。",
                payload={"runs": []},
            )

        lines = []
        for r in rows:
            sharpe = f"{r['sharpe']:.2f}" if r.get("sharpe") is not None else "—"
            lines.append(
                f"- {r['name']} [{r.get('start_date') or ''}~{r.get('end_date') or ''}, {r['n_periods']}期]："
                f"年化 {_fmt_pct(r.get('annual_return'))}（基准 {_fmt_pct(r.get('benchmark_annual_return'))}），"
                f"夏普 {sharpe}，最大回撤 {_fmt_pct(r.get('max_drawdown'))}，"
                f"月胜率 {_fmt_pct(r.get('win_rate'))}，月均换手 {_fmt_pct(r.get('avg_turnover'))}"
            )

        return ToolResult(
            tool_name=self.name,
            status="completed",
            content="最近策略回测记录：\n" + "\n".join(lines),
            payload={"count": len(rows), "latest_name": rows[0]["name"]},
        )
