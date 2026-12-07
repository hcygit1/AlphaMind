"""Agent API service wrapper."""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any

from alphamind.agent_runtime.context.types import AgentContext
from alphamind.agent_runtime.runtime import AgentRuntime
from alphamind.agent_runtime.tools.deep_research import DeepResearchTool
from alphamind.agent_runtime.tools.quant_query import FactorEvalQueryTool, StrategyRunQueryTool
from alphamind.agent_runtime.tools.registry import ToolRegistry
from alphamind.agent_runtime.tools.report_summary import ReportSummaryTool
from alphamind.agent_runtime.tools.trading import ExecuteDecisionTool, TradingQueryTool
from server.core.llm_config import build_research_config
from server.db.repositories import (
    add_agent_message,
    create_agent_session,
    get_agent_session,
    get_page_context,
    list_agent_messages,
)
from server.services.research_service import ResearchService

logger = logging.getLogger(__name__)

_UNSET = object()

_PROVIDER_KEY_ENV: dict[str, tuple[str, ...]] = {
    "openai": ("OPENAI_API_KEY",),
    "deepseek": ("DEEPSEEK_API_KEY",),
    "qwen": ("DASHSCOPE_API_KEY",),
    "openrouter": ("OPENROUTER_API_KEY",),
    "xai": ("XAI_API_KEY",),
    "glm": ("ZHIPU_API_KEY",),
    "minimax": ("MINIMAX_API_KEY",),
    "anthropic": ("ANTHROPIC_API_KEY",),
    "google": ("GOOGLE_API_KEY", "GEMINI_API_KEY"),
    "azure": ("AZURE_OPENAI_API_KEY",),
}


def _has_llm_credentials(provider: str) -> bool:
    provider_lower = provider.strip().lower()
    if provider_lower in ("workbuddy", "acp"):
        from alphamind.llm_clients.acp_client import is_workbuddy_available

        return is_workbuddy_available()
    if provider_lower == "ollama" or os.getenv("ALPHAMIND_LLM_BACKEND_URL"):
        return True
    env_names = _PROVIDER_KEY_ENV.get(provider_lower, ())
    return any(bool(os.getenv(name, "").strip()) for name in env_names)


def build_default_agent_llm() -> Any | None:
    """按当前工作台配置构建 quick_think_llm；未配置凭证或初始化失败时返回 None（走规则路由兜底）。"""
    try:
        config = build_research_config()
        provider = str(config.get("llm_provider") or "openai")
        if not _has_llm_credentials(provider):
            return None
        from alphamind.llm_clients.factory import create_llm_client

        client = create_llm_client(
            provider=provider,
            model=config["quick_think_llm"],
            base_url=config.get("backend_url"),
        )
        return client.get_llm()
    except Exception as exc:
        logger.warning("无法初始化 Agent LLM，将使用离线关键词路由: %s", exc)
        return None


class AgentService:
    def __init__(self, db_path: Path | str, research_service=None, llm: Any = _UNSET):
        self.db_path = Path(db_path)
        self.research_service = research_service or ResearchService(self.db_path)
        self._explicit_llm = llm

    def _resolve_llm(self) -> Any | None:
        if self._explicit_llm is not _UNSET:
            return self._explicit_llm
        return build_default_agent_llm()

    def create_session(self, title: str) -> dict:
        return create_agent_session(self.db_path, title=title)

    def get_session(self, session_id: str) -> dict:
        return get_agent_session(self.db_path, session_id)

    def list_messages(self, session_id: str) -> list[dict]:
        return list_agent_messages(self.db_path, session_id)

    def add_user_message(self, session_id: str, content: str) -> dict:
        return add_agent_message(self.db_path, session_id, "user", content)

    def add_assistant_message(
        self,
        session_id: str,
        content: str,
        tool_calls: list[dict] | None = None,
    ) -> dict:
        return add_agent_message(self.db_path, session_id, "assistant", content, tool_calls)

    def handle_message(self, session_id: str, content: str) -> dict:
        self.add_user_message(session_id, content)
        page_context = get_page_context(self.db_path, session_id)
        context = AgentContext(
            user_id="default_user",
            workspace_id="default_workspace",
            session_id=session_id,
            page=self._runtime_page_context(page_context),
            recent_messages=self.list_messages(session_id),
        )
        runtime = AgentRuntime(
            tool_registry=self._tool_registry(),
            llm=self._resolve_llm(),
        )
        response = runtime.handle_message(content, context)
        assistant = self.add_assistant_message(
            session_id,
            response.content,
            response.tool_cards,
        )
        return {
            "message_id": assistant["id"],
            "role": "assistant",
            "content": response.content,
            "tool_cards": response.tool_cards,
        }

    def _tool_registry(self) -> ToolRegistry:
        registry = ToolRegistry()
        registry.register(ReportSummaryTool(self.db_path))
        registry.register(DeepResearchTool(self.research_service))
        registry.register(TradingQueryTool(self.db_path))
        registry.register(ExecuteDecisionTool(self.db_path))
        registry.register(FactorEvalQueryTool(self.db_path))
        registry.register(StrategyRunQueryTool(self.db_path))
        return registry

    def _runtime_page_context(self, page_context: dict) -> dict:
        if not page_context:
            return {}
        context_json = page_context.get("context_json") or {}
        return {**page_context, "context": context_json}
