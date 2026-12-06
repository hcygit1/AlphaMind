from contextlib import contextmanager
from contextvars import ContextVar
from typing import Dict, Iterator, Optional

import alphamind.default_config as default_config

# 进程级默认配置（兼容单线程/CLI set_config 调用）
_config: Optional[Dict] = None
# 线程/协程级上下文隔离配置：并发运行多个 AlphaMindGraph 时互不覆盖
_scoped_config: ContextVar[Optional[Dict]] = ContextVar("alphamind_dataflows_config", default=None)


def initialize_config() -> None:
    """Initialize the configuration with default values."""
    global _config
    if _config is None:
        _config = default_config.DEFAULT_CONFIG.copy()


def set_config(config: Dict) -> None:
    """Update the configuration with custom values."""
    global _config
    if _config is None:
        _config = default_config.DEFAULT_CONFIG.copy()
    _config.update(config)
    current_scoped = _scoped_config.get()
    if current_scoped is not None:
        merged = current_scoped.copy()
        merged.update(config)
        _scoped_config.set(merged)


@contextmanager
def config_context(config: Dict) -> Iterator[Dict]:
    """在当前执行上下文（含 copy_context 子线程）内隔离生效配置，退出时自动恢复。"""
    initialize_config()
    merged = (_config or default_config.DEFAULT_CONFIG).copy()
    merged.update(config)
    token = _scoped_config.set(merged)
    try:
        yield merged
    finally:
        _scoped_config.reset(token)


def get_config() -> Dict:
    """Get the current configuration (context-local first, then global default)."""
    scoped = _scoped_config.get()
    if scoped is not None:
        return scoped.copy()
    if _config is None:
        initialize_config()
    return _config.copy()


# Initialize with default config
initialize_config()
