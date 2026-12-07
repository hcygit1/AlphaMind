"""WorkBuddy / ACP (Agent Client Protocol) LLM client over stdio JSON-RPC 2.0."""

from __future__ import annotations

import atexit
import json
import logging
import os
import queue
import re
import shlex
import shutil
import subprocess
import threading
import uuid
from collections import deque
from pathlib import Path
from typing import Any, Optional

from langchain_core.callbacks import CallbackManagerForLLMRun
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.runnables import Runnable, RunnableLambda
from langchain_core.utils.function_calling import convert_to_openai_tool
from pydantic import BaseModel, Field

from .base_client import BaseLLMClient

logger = logging.getLogger(__name__)

_MACOS_WORKBUDDY_ELECTRON = "/Applications/WorkBuddy.app/Contents/MacOS/Electron"
_MACOS_WORKBUDDY_CLI = (
    "/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy"
)
_MACOS_WORKBUDDY_LITE_BUNDLE = (
    "/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs"
)

_ACP_BASE_SYSTEM_PROMPT = (
    "You are a stateless financial research and quantitative analysis LLM backend for AlphaMind. "
    "Follow the system instructions and user messages in the prompt strictly. "
    "Never mention IDE file editing or local shell tools."
)

_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)```", re.DOTALL | re.IGNORECASE)


def _find_standalone_codebuddy_cli() -> Optional[str]:
    candidates = [
        shutil.which("codebuddy"),
        shutil.which("cbc"),
        str(Path.home() / ".local" / "bin" / "codebuddy"),
        "/opt/homebrew/bin/codebuddy",
        "/usr/local/bin/codebuddy",
    ]
    for path in candidates:
        if path and os.path.exists(path):
            return path
    return None


def resolve_workbuddy_acp_command(
    model: Optional[str] = None,
    custom_command: str | list[str] | None = None,
) -> tuple[list[str], dict[str, str]]:
    """Resolve the executable command and extra environment variables for WorkBuddy / CodeBuddy ACP."""
    raw_custom = custom_command if custom_command is not None else os.getenv("ALPHAMIND_ACP_COMMAND", "").strip()
    extra_env: dict[str, str] = {}

    if raw_custom:
        argv = shlex.split(raw_custom) if isinstance(raw_custom, str) else list(raw_custom)
        if not argv:
            raise FileNotFoundError("ALPHAMIND_ACP_COMMAND is empty.")
        if "--acp" not in argv:
            argv.append("--acp")
        if model and "--model" not in argv:
            argv.extend(["--model", model])
        return argv, extra_env

    use_lite_wb = False
    standalone_cli = _find_standalone_codebuddy_cli()
    if standalone_cli:
        argv = [standalone_cli]
    elif os.path.exists(_MACOS_WORKBUDDY_ELECTRON) and os.path.exists(_MACOS_WORKBUDDY_CLI):
        argv = [_MACOS_WORKBUDDY_ELECTRON, _MACOS_WORKBUDDY_CLI]
        extra_env["ELECTRON_RUN_AS_NODE"] = "1"
        if os.path.exists(_MACOS_WORKBUDDY_LITE_BUNDLE):
            extra_env["CODEBUDDY_FORCE_LITE_WB_BUNDLE"] = "1"
            use_lite_wb = True
    else:
        raise FileNotFoundError(
            "未找到本机 codebuddy CLI 或 WorkBuddy.app；请先安装官方 CLI："
            "`curl -fsSL https://www.codebuddy.cn/cli/install.sh | bash` 或设置 ALPHAMIND_ACP_COMMAND。"
        )

    if use_lite_wb:
        # WorkBuddy desktop's lite-wb bundle dispatches ACP stdio through ServerModeStrategy (--serve --acp)
        argv.append("--serve")

    argv.extend(
        [
            "--acp",
            "--tools",
            "",
            "--no-session-persistence",
            "--strict-mcp-config",
            "--setting-sources",
            "user",
            "--system-prompt",
            _ACP_BASE_SYSTEM_PROMPT,
        ]
    )
    if model:
        argv.extend(["--model", model])
    return argv, extra_env


def is_workbuddy_available(custom_command: str | list[str] | None = None) -> bool:
    """Return True if WorkBuddy ACP executable is available on this machine."""
    try:
        resolve_workbuddy_acp_command(custom_command=custom_command)
        return True
    except FileNotFoundError:
        return False


class _ACPProcessDeadError(RuntimeError):
    """Raised when the underlying ACP subprocess exits or breaks pipe."""


class _ACPWorker:
    """Persistent single-flight stdio JSON-RPC 2.0 client for one ACP subprocess."""

    def __init__(
        self,
        argv: list[str],
        extra_env: dict[str, str],
        cwd: str,
        on_auth_url: Any = None,
    ) -> None:
        env = os.environ.copy()
        env.update(extra_env)
        self._cwd = cwd
        self._on_auth_url = on_auth_url
        self._proc = subprocess.Popen(
            argv,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            cwd=cwd,
            env=env,
        )
        self._write_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._next_id = 0
        self._pending: dict[int, tuple[threading.Event, dict[str, Any]]] = {}
        self._sessions: dict[str, dict[str, list[str]]] = {}
        self._stderr_tail: deque[str] = deque(maxlen=25)
        self._closed = False
        self._initialized = False

        self._stdout_thread = threading.Thread(
            target=self._read_stdout_loop, name="alphamind-acp-stdout", daemon=True
        )
        self._stderr_thread = threading.Thread(
            target=self._read_stderr_loop, name="alphamind-acp-stderr", daemon=True
        )
        self._stdout_thread.start()
        self._stderr_thread.start()

    def is_alive(self) -> bool:
        return not self._closed and self._proc.poll() is None

    def _stderr_summary(self) -> str:
        text = "\n".join(self._stderr_tail).strip()
        return text[-800:] if text else "no stderr output"

    def _read_stderr_loop(self) -> None:
        stream = self._proc.stderr
        if stream is None:
            return
        try:
            for line in stream:
                stripped = line.rstrip("\r\n")
                if stripped:
                    self._stderr_tail.append(stripped)
        except Exception:
            pass

    def _read_stdout_loop(self) -> None:
        stream = self._proc.stdout
        if stream is None:
            return
        try:
            for raw_line in stream:
                line = raw_line.strip()
                if not line or not line.startswith("{"):
                    continue
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(msg, dict):
                    continue
                self._dispatch_incoming(msg)
        except Exception as exc:
            logger.debug("ACP stdout loop terminated: %s", exc)
        finally:
            self._fail_all_pending("ACP subprocess closed stdout")

    def _dispatch_incoming(self, msg: dict[str, Any]) -> None:
        has_id = "id" in msg and msg["id"] is not None
        has_method = "method" in msg

        if has_id and not has_method:
            req_id = msg["id"]
            with self._state_lock:
                entry = self._pending.pop(req_id, None)
            if entry is not None:
                event, holder = entry
                holder["message"] = msg
                event.set()
            return

        if has_method and not has_id:
            method = msg.get("method")
            if method == "_codebuddy.ai/authUrl":
                params = msg.get("params") or {}
                auth_url = str(params.get("authUrl") or "").strip()
                if auth_url and callable(self._on_auth_url):
                    try:
                        self._on_auth_url(auth_url)
                    except Exception:
                        pass
                return
            if method == "session/update":
                params = msg.get("params") or {}
                session_id = str(params.get("sessionId") or "")
                update = params.get("update") or {}
                kind = update.get("sessionUpdate")
                content = update.get("content") or {}
                if isinstance(content, dict) and content.get("type") == "text":
                    piece = str(content.get("text") or "")
                    with self._state_lock:
                        bucket = self._sessions.get(session_id)
                        if bucket is not None:
                            if kind == "agent_message_chunk":
                                bucket["text"].append(piece)
                            elif kind == "agent_thought_chunk":
                                bucket["thought"].append(piece)
            return

        if has_method and has_id:
            # Respond immediately to bidirectional requests so the agent never blocks
            req_id = msg["id"]
            method = msg.get("method")
            if method == "session/request_permission":
                self._send_raw(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {"outcome": {"outcome": "cancelled"}},
                    }
                )
            else:
                self._send_raw(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32601, "message": f"Unsupported client method: {method}"},
                    }
                )

    def _fail_all_pending(self, reason: str) -> None:
        with self._state_lock:
            self._closed = True
            pending_items = list(self._pending.values())
            self._pending.clear()
        for event, holder in pending_items:
            holder["eof_reason"] = reason
            event.set()

    def _send_raw(self, payload: dict[str, Any]) -> None:
        stdin = self._proc.stdin
        if stdin is None or not self.is_alive():
            raise _ACPProcessDeadError(f"ACP process is not running ({self._stderr_summary()})")
        serialized = json.dumps(payload, ensure_ascii=False) + "\n"
        try:
            with self._write_lock:
                stdin.write(serialized)
                stdin.flush()
        except OSError as exc:
            self._closed = True
            raise _ACPProcessDeadError(
                f"Failed writing to ACP process: {exc} ({self._stderr_summary()})"
            ) from exc

    def request(self, method: str, params: dict[str, Any], timeout: float) -> dict[str, Any]:
        event = threading.Event()
        holder: dict[str, Any] = {}
        with self._state_lock:
            if self._closed or self._proc.poll() is not None:
                raise _ACPProcessDeadError(
                    f"ACP process exited before '{method}' ({self._stderr_summary()})"
                )
            self._next_id += 1
            req_id = self._next_id
            self._pending[req_id] = (event, holder)

        try:
            self._send_raw({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params})
        except Exception:
            with self._state_lock:
                self._pending.pop(req_id, None)
            raise

        if not event.wait(timeout=timeout):
            with self._state_lock:
                self._pending.pop(req_id, None)
            raise TimeoutError(f"ACP request '{method}' timed out after {timeout:.1f}s")

        if "eof_reason" in holder:
            raise _ACPProcessDeadError(
                f"{holder['eof_reason']} while waiting for '{method}' ({self._stderr_summary()})"
            )

        response = holder.get("message") or {}
        if "error" in response and response["error"] is not None:
            err = response["error"]
            code = err.get("code") if isinstance(err, dict) else None
            err_msg = err.get("message") if isinstance(err, dict) else str(err)
            if code == -32000 and "Authentication required" in str(err_msg):
                raise RuntimeError(
                    "WorkBuddy ACP 尚未完成命令行登录授权（Authentication required）。"
                    "请先运行 `.venv/bin/python scripts/workbuddy_login.py` 在浏览器完成一次授权登录。"
                )
            raise RuntimeError(f"ACP '{method}' error ({code}): {err_msg}")

        result = response.get("result")
        return result if isinstance(result, dict) else {}

    def ensure_initialized(self, timeout: float) -> None:
        if self._initialized:
            return
        self.request(
            "initialize",
            {
                "protocolVersion": 1,
                "clientInfo": {"name": "alphamind", "version": "0.2.0"},
                "clientCapabilities": {
                    "fs": {"readTextFile": False, "writeTextFile": False},
                    "terminal": False,
                },
            },
            timeout=min(timeout, 30.0),
        )
        self._initialized = True

    def run_prompt(self, prompt_text: str, timeout: float) -> dict[str, Any]:
        self.ensure_initialized(timeout=timeout)
        new_sess = self.request(
            "session/new",
            {"cwd": self._cwd, "mcpServers": []},
            timeout=min(timeout, 30.0),
        )
        session_id = str(new_sess.get("sessionId") or "")
        if not session_id:
            raise RuntimeError(f"ACP session/new did not return sessionId: {new_sess}")

        with self._state_lock:
            self._sessions[session_id] = {"text": [], "thought": []}

        try:
            prompt_res = self.request(
                "session/prompt",
                {
                    "sessionId": session_id,
                    "prompt": [{"type": "text", "text": prompt_text}],
                },
                timeout=timeout,
            )
            with self._state_lock:
                bucket = self._sessions.get(session_id) or {"text": [], "thought": []}
                text = "".join(bucket["text"])
                reasoning = "".join(bucket["thought"])
            return {
                "text": text,
                "reasoning": reasoning,
                "usage": prompt_res.get("usage"),
                "stop_reason": prompt_res.get("stopReason"),
            }
        finally:
            with self._state_lock:
                self._sessions.pop(session_id, None)
            if self.is_alive():
                try:
                    self.request("session/close", {"sessionId": session_id}, timeout=5.0)
                except Exception:
                    pass

    def close(self) -> None:
        self._closed = True
        try:
            if self._proc.stdin:
                self._proc.stdin.close()
        except Exception:
            pass
        if self._proc.poll() is None:
            try:
                self._proc.terminate()
                self._proc.wait(timeout=2.0)
            except Exception:
                try:
                    self._proc.kill()
                except Exception:
                    pass


class _ACPWorkerPool:
    """Small warm subprocess pool keyed by (argv, extra_env)."""

    def __init__(self, max_idle_per_key: int = 2) -> None:
        self._max_idle = max_idle_per_key
        self._lock = threading.Lock()
        self._pools: dict[tuple[Any, ...], queue.LifoQueue[_ACPWorker]] = {}
        self._all_workers: set[_ACPWorker] = set()

    @staticmethod
    def _make_key(argv: list[str], extra_env: dict[str, str]) -> tuple[Any, ...]:
        return (tuple(argv), tuple(sorted(extra_env.items())))

    def _checkout(self, argv: list[str], extra_env: dict[str, str], cwd: str) -> _ACPWorker:
        key = self._make_key(argv, extra_env)
        with self._lock:
            q = self._pools.get(key)
        if q is not None:
            while True:
                try:
                    worker = q.get_nowait()
                except queue.Empty:
                    break
                if worker.is_alive():
                    return worker
                self._discard(worker)

        worker = _ACPWorker(argv=argv, extra_env=extra_env, cwd=cwd)
        with self._lock:
            self._all_workers.add(worker)
        return worker

    def _checkin(self, argv: list[str], extra_env: dict[str, str], worker: _ACPWorker) -> None:
        if not worker.is_alive():
            self._discard(worker)
            return
        key = self._make_key(argv, extra_env)
        with self._lock:
            q = self._pools.get(key)
            if q is None:
                q = queue.LifoQueue(maxsize=self._max_idle)
                self._pools[key] = q
        try:
            q.put_nowait(worker)
        except queue.Full:
            self._discard(worker)

    def _discard(self, worker: _ACPWorker) -> None:
        with self._lock:
            self._all_workers.discard(worker)
        worker.close()

    def execute_prompt(
        self,
        argv: list[str],
        extra_env: dict[str, str],
        cwd: str,
        prompt_text: str,
        timeout: float,
    ) -> dict[str, Any]:
        last_exc: Exception | None = None
        for attempt in range(2):
            worker = self._checkout(argv, extra_env, cwd)
            try:
                result = worker.run_prompt(prompt_text=prompt_text, timeout=timeout)
                self._checkin(argv, extra_env, worker)
                return result
            except (_ACPProcessDeadError, TimeoutError) as exc:
                last_exc = exc
                self._discard(worker)
                if isinstance(exc, TimeoutError) or attempt == 1:
                    raise
            except Exception:
                self._checkin(argv, extra_env, worker)
                raise
        assert last_exc is not None
        raise last_exc

    def shutdown_all(self) -> None:
        with self._lock:
            workers = list(self._all_workers)
            self._all_workers.clear()
            self._pools.clear()
        for worker in workers:
            worker.close()


_GLOBAL_POOL = _ACPWorkerPool(max_idle_per_key=2)
atexit.register(_GLOBAL_POOL.shutdown_all)


def shutdown_all_acp_workers() -> None:
    """Close all warm ACP worker subprocesses."""
    _GLOBAL_POOL.shutdown_all()


def authenticate_workbuddy_acp(
    method_id: str = "internal",
    timeout: float = 300.0,
    custom_command: str | list[str] | None = None,
    on_auth_url: Any = None,
) -> dict[str, Any]:
    """Trigger WorkBuddy ACP's official browser OAuth login (`authenticate` JSON-RPC method).

    Supported method_id values returned by WorkBuddy ACP initialize:
    - ``internal``: 国内公网版（微信扫码 / workbuddy.cn）
    - ``iOA``: 腾讯内网 iOA 登录
    - ``external``: 海外版（Google / GitHub 登录）
    - ``selfhosted``: 私有化部署企业域名登录
    """
    shutdown_all_acp_workers()
    argv, extra_env = resolve_workbuddy_acp_command(custom_command=custom_command)
    worker = _ACPWorker(
        argv=argv,
        extra_env=extra_env,
        cwd=os.getcwd(),
        on_auth_url=on_auth_url,
    )
    try:
        init_res = worker.request(
            "initialize",
            {
                "protocolVersion": 1,
                "clientInfo": {"name": "alphamind", "version": "0.2.0"},
                "clientCapabilities": {
                    "fs": {"readTextFile": False, "writeTextFile": False},
                    "terminal": False,
                },
            },
            timeout=30.0,
        )
        auth_res = worker.request(
            "authenticate",
            {"methodId": method_id},
            timeout=timeout,
        )
        return {
            "auth_methods": init_res.get("authMethods", []),
            "result": auth_res,
        }
    finally:
        worker.close()


def _message_text(msg: BaseMessage) -> str:
    content = msg.content
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and item.get("type") == "text":
                parts.append(str(item.get("text") or ""))
        return "\n".join(p for p in parts if p)
    return str(content or "")


def _build_tool_protocol_prompt(bound_tools: list[dict[str, Any]]) -> str:
    tools_json = json.dumps(bound_tools, ensure_ascii=False, indent=2)
    return (
        "## 工具调用协议 (Tool Calling Protocol)\n"
        "你可以使用以下工具（OpenAI Function JSON Schema）：\n"
        f"{tools_json}\n\n"
        "严格遵循以下输出规则：\n"
        "1. 当你需要调用一个或多个工具来获取数据时，**只输出一个合法的 JSON 对象**，不要包含任何其他解释文字或 Markdown 标题，格式严格为：\n"
        '   {"tool_calls": [{"name": "工具名", "args": {"参数名": "参数值"}}]}\n'
        "2. 当对话中的 `[Tool Result]` 已经提供了所需数据、或者当前问题无需再调用工具时，请直接输出最终正文内容，不要再输出 `tool_calls` JSON。"
    )


def _format_messages_for_acp(
    messages: list[BaseMessage], bound_tools: list[dict[str, Any]]
) -> str:
    system_parts: list[str] = []
    turn_parts: list[str] = []

    for msg in messages:
        text = _message_text(msg).strip()
        if isinstance(msg, SystemMessage):
            if text:
                system_parts.append(text)
        elif isinstance(msg, HumanMessage):
            if text:
                turn_parts.append(f"[User]\n{text}")
        elif isinstance(msg, AIMessage):
            tool_calls = getattr(msg, "tool_calls", None) or []
            if tool_calls:
                serialized_calls = json.dumps(
                    {
                        "tool_calls": [
                            {
                                "id": tc.get("id"),
                                "name": tc.get("name"),
                                "args": tc.get("args") or {},
                            }
                            for tc in tool_calls
                        ]
                    },
                    ensure_ascii=False,
                )
                if text:
                    turn_parts.append(f"[Assistant]\n{text}\n[Assistant Tool Calls]\n{serialized_calls}")
                else:
                    turn_parts.append(f"[Assistant Tool Calls]\n{serialized_calls}")
            elif text:
                turn_parts.append(f"[Assistant]\n{text}")
        elif isinstance(msg, ToolMessage):
            tool_name = getattr(msg, "name", None) or "tool"
            call_id = getattr(msg, "tool_call_id", "")
            turn_parts.append(f"[Tool Result: name={tool_name} id={call_id}]\n{text}")
        else:
            if text:
                turn_parts.append(f"[Message]\n{text}")

    if bound_tools:
        system_parts.append(_build_tool_protocol_prompt(bound_tools))

    sections: list[str] = []
    if system_parts:
        sections.append("[System Instructions]\n" + "\n\n".join(system_parts))
    if turn_parts:
        sections.append("\n\n".join(turn_parts))
    return "\n\n---\n\n".join(sections).strip()


def _extract_json_candidates(text: str) -> list[Any]:
    candidates: list[Any] = []
    stripped = text.strip()
    if not stripped:
        return candidates

    for match in _JSON_FENCE_RE.finditer(stripped):
        inner = match.group(1).strip()
        if inner:
            try:
                candidates.append(json.loads(inner))
            except json.JSONDecodeError:
                pass

    try:
        candidates.append(json.loads(stripped))
        return candidates
    except json.JSONDecodeError:
        pass

    decoder = json.JSONDecoder()
    idx = 0
    length = len(stripped)
    while idx < length:
        brace = stripped.find("{", idx)
        if brace == -1:
            break
        try:
            obj, end = decoder.raw_decode(stripped, brace)
            candidates.append(obj)
            idx = end
        except json.JSONDecodeError:
            idx = brace + 1
    return candidates


def _parse_tool_calls(text: str, allowed_names: set[str]) -> list[dict[str, Any]]:
    for obj in _extract_json_candidates(text):
        if not isinstance(obj, dict):
            continue
        raw_calls: list[Any] | None = None
        if isinstance(obj.get("tool_calls"), list):
            raw_calls = obj["tool_calls"]
        elif obj.get("name") in allowed_names and "args" in obj:
            raw_calls = [obj]
        elif obj.get("name") in allowed_names and "arguments" in obj:
            raw_calls = [obj]

        if not raw_calls:
            continue

        parsed: list[dict[str, Any]] = []
        for item in raw_calls:
            if not isinstance(item, dict):
                continue
            fn_block = item.get("function") if isinstance(item.get("function"), dict) else item
            name = str(fn_block.get("name") or "")
            if name not in allowed_names:
                continue
            raw_args = fn_block.get("args")
            if raw_args is None:
                raw_args = fn_block.get("arguments", {})
            if isinstance(raw_args, str):
                try:
                    args = json.loads(raw_args)
                except json.JSONDecodeError:
                    args = {}
            elif isinstance(raw_args, dict):
                args = raw_args
            else:
                args = {}

            call_id = str(item.get("id") or f"call_{uuid.uuid4().hex[:12]}")
            parsed.append(
                {
                    "name": name,
                    "args": args,
                    "id": call_id,
                    "type": "tool_call",
                }
            )
        if parsed:
            return parsed
    return []


def _append_schema_instruction(prompt_input: Any, schema: type[BaseModel]) -> Any:
    schema_json = json.dumps(schema.model_json_schema(), ensure_ascii=False)
    instruction = (
        "\n\n请仅输出一个符合以下 JSON Schema 的合法 JSON 对象，"
        "不要包含 Markdown 代码块包裹或任何额外解释文字。\n"
        f"JSON Schema: {schema_json}"
    )
    if isinstance(prompt_input, str):
        return prompt_input + instruction
    if hasattr(prompt_input, "to_messages"):
        msgs = list(prompt_input.to_messages())
        msgs.append(HumanMessage(content=instruction.strip()))
        return msgs
    if isinstance(prompt_input, list):
        copied = list(prompt_input)
        if copied and isinstance(copied[-1], dict) and copied[-1].get("role") == "user":
            last = dict(copied[-1])
            last["content"] = str(last.get("content") or "") + instruction
            copied[-1] = last
            return copied
        copied.append(HumanMessage(content=instruction.strip()))
        return copied
    return prompt_input


class WorkBuddyACPChatModel(BaseChatModel):
    """LangChain ChatModel backed by WorkBuddy's ACP stdio server."""

    model: str = "deepseek-v4.1-flash"
    provider: str = "workbuddy"
    timeout: float = 240.0
    custom_command: Any = None
    cwd: Optional[str] = None
    bound_tools: list[dict[str, Any]] = Field(default_factory=list)

    @property
    def _llm_type(self) -> str:
        return "workbuddy-acp"

    @property
    def _identifying_params(self) -> dict[str, Any]:
        return {"model": self.model, "provider": self.provider}

    def bind_tools(self, tools: list[Any], **kwargs: Any) -> Runnable[Any, BaseMessage]:
        normalized: list[dict[str, Any]] = []
        for tool in tools:
            if isinstance(tool, dict) and tool.get("type") == "function" and "function" in tool:
                normalized.append(tool)
            else:
                normalized.append(convert_to_openai_tool(tool))
        return self.model_copy(update={"bound_tools": normalized})

    def with_structured_output(self, schema: Any, **kwargs: Any) -> Runnable[Any, Any]:
        if not (isinstance(schema, type) and issubclass(schema, BaseModel)):
            raise NotImplementedError("WorkBuddyACPChatModel structured output requires a Pydantic BaseModel.")

        base_model = self.model_copy(update={"bound_tools": []})

        def _invoke_structured(prompt_input: Any) -> Any:
            augmented = _append_schema_instruction(prompt_input, schema)
            ai_msg = base_model.invoke(augmented)
            raw_text = _message_text(ai_msg)
            for candidate in _extract_json_candidates(raw_text):
                if isinstance(candidate, dict):
                    return schema.model_validate(candidate)
            raise ValueError(f"Failed to parse structured JSON for {schema.__name__}: {raw_text[:240]}")

        return RunnableLambda(_invoke_structured)

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: Optional[list[str]] = None,
        run_manager: Optional[CallbackManagerForLLMRun] = None,
        **kwargs: Any,
    ) -> ChatResult:
        argv, extra_env = resolve_workbuddy_acp_command(
            model=self.model,
            custom_command=self.custom_command,
        )
        effective_cwd = self.cwd or os.getcwd()
        prompt_text = _format_messages_for_acp(messages, self.bound_tools)

        acp_result = _GLOBAL_POOL.execute_prompt(
            argv=argv,
            extra_env=extra_env,
            cwd=effective_cwd,
            prompt_text=prompt_text,
            timeout=self.timeout,
        )

        text = str(acp_result.get("text") or "").strip()
        reasoning = str(acp_result.get("reasoning") or "").strip()

        if stop:
            for token in stop:
                if token and token in text:
                    text = text.split(token, 1)[0]

        allowed_names = {
            str(t.get("function", {}).get("name") or "")
            for t in self.bound_tools
            if isinstance(t, dict)
        }
        allowed_names.discard("")

        tool_calls = _parse_tool_calls(text, allowed_names) if allowed_names else []
        additional_kwargs: dict[str, Any] = {}
        if reasoning:
            additional_kwargs["reasoning_content"] = reasoning

        if tool_calls:
            ai_message = AIMessage(
                content="",
                tool_calls=tool_calls,
                additional_kwargs=additional_kwargs,
            )
        else:
            ai_message = AIMessage(
                content=text,
                additional_kwargs=additional_kwargs,
            )

        llm_output: dict[str, Any] = {"model_name": self.model}
        raw_usage = acp_result.get("usage")
        if isinstance(raw_usage, dict):
            prompt_tokens = int(raw_usage.get("inputTokens") or 0)
            completion_tokens = int(raw_usage.get("outputTokens") or 0)
            total_tokens = int(raw_usage.get("totalTokens") or (prompt_tokens + completion_tokens))
            llm_output["token_usage"] = {
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "total_tokens": total_tokens,
            }

        return ChatResult(
            generations=[ChatGeneration(message=ai_message)],
            llm_output=llm_output,
        )


class WorkBuddyACPClient(BaseLLMClient):
    """LLM client factory wrapper for WorkBuddy ACP."""

    def __init__(
        self,
        model: str = "deepseek-v4.1-flash",
        base_url: Optional[str] = None,
        provider: str = "workbuddy",
        **kwargs: Any,
    ) -> None:
        super().__init__(model, base_url, **kwargs)
        self.provider = provider.lower()

    def get_llm(self) -> WorkBuddyACPChatModel:
        init_kwargs: dict[str, Any] = {
            "model": self.model,
            "provider": self.provider,
        }
        if "timeout" in self.kwargs and self.kwargs["timeout"] is not None:
            init_kwargs["timeout"] = float(self.kwargs["timeout"])
        if "callbacks" in self.kwargs and self.kwargs["callbacks"] is not None:
            init_kwargs["callbacks"] = self.kwargs["callbacks"]
        if "custom_command" in self.kwargs:
            init_kwargs["custom_command"] = self.kwargs["custom_command"]
        if "cwd" in self.kwargs:
            init_kwargs["cwd"] = self.kwargs["cwd"]
        return WorkBuddyACPChatModel(**init_kwargs)

    def validate_model(self) -> bool:
        return True
