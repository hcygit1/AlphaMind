"""Tool registry for Agent Runtime."""

from __future__ import annotations

from typing import Any

from alphamind.agent_runtime.tools.base import AgentTool

_EMPTY_PARAMS: dict[str, Any] = {
    "type": "object",
    "properties": {},
}


class ToolRegistry:
    def __init__(self) -> None:
        self._tools: dict[str, AgentTool] = {}

    def register(self, tool: AgentTool) -> None:
        self._tools[tool.name] = tool

    def get(self, name: str) -> AgentTool | None:
        return self._tools.get(name)

    def names(self) -> list[str]:
        return sorted(self._tools)

    def all(self) -> list[AgentTool]:
        return [self._tools[name] for name in sorted(self._tools)]

    def tool_schemas(self) -> list[dict[str, Any]]:
        """导出供 LangChain ChatModel.bind_tools 使用的标准 OpenAI function schema。"""
        schemas: list[dict[str, Any]] = []
        for tool in self.all():
            description = getattr(tool, "description", None) or f"调用 {tool.name} 工具。"
            parameters = getattr(tool, "parameters", None) or _EMPTY_PARAMS
            schemas.append(
                {
                    "type": "function",
                    "function": {
                        "name": tool.name,
                        "description": description,
                        "parameters": parameters,
                    },
                }
            )
        return schemas
