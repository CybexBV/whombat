"""How long one call to Whombat's own tools may take in Hermes's gateway.

Whombat hands its tools to Hermes as the session's own MCP servers (ACP ``mcpServers``), which Hermes's gateway
connects with the settings ``gateway.session_local_mcp._configs`` writes. Since Hermes 1.0.0 those settings hold a
fixed 30-second limit on every tool call (``timeout``; earlier releases wrote it under a name nothing read, so the calls
had Hermes's own limit, 300 seconds by default). Several of Whombat's tools take longer by design: opening a backup to
look inside waits up to 50 seconds, adding a connection up to 45, a server's snapshot up to three minutes. The plugin
takes the fixed limit out again, so these calls get Hermes's own limit (``timeouts.mcp.tool_call``, else 300 s).
"""

from __future__ import annotations

from typing import Any, Callable

_WRAPPED = "_whombat_editor_mcp_limit"


def own_limit(configs: Callable[..., Any]) -> Callable[..., Any]:
    """``_configs`` without the fixed per-call limit on the editor's servers (idempotent)."""
    if getattr(configs, _WRAPPED, False):
        return configs

    def wrapped(*args: Any, **kwargs: Any) -> Any:
        made = configs(*args, **kwargs)
        for config in made.values() if isinstance(made, dict) else ():
            if isinstance(config, dict):
                config.pop("timeout", None)
        return made

    setattr(wrapped, _WRAPPED, True)
    wrapped.__wrapped__ = configs  # type: ignore[attr-defined]
    return wrapped


def install() -> None:
    """Wraps the gateway's editor MCP settings in this process (idempotent)."""
    from gateway import session_local_mcp

    session_local_mcp._configs = own_limit(session_local_mcp._configs)
