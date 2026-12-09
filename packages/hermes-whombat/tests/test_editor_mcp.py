"""A call to Whombat's own tools (the session's MCP servers in Hermes's gateway) gets Hermes's own limit, not a fixed
30 seconds: some of them wait longer by design (a backup opened to look inside, a new connection, a server's snapshot)."""

from __future__ import annotations

import importlib

import pytest

from whombat_hermes import editor_mcp

from .conftest import needs_hermes


def test_the_fixed_limit_goes_and_everything_else_stays():
    configs = editor_mcp.own_limit(lambda *a, **k: {"editor_whombat_0a1b2c3d": {"command": "node", "timeout": 30,
                                                                              "connect_timeout": 5, "lazy": False}})
    assert configs() == {"editor_whombat_0a1b2c3d": {"command": "node", "connect_timeout": 5, "lazy": False}}
    assert editor_mcp.own_limit(configs) is configs


def _resolve_tool_timeout():
    for module in ("tools.mcp.models", "tools.mcp.common"):
        try:
            return importlib.import_module(module)._resolve_tool_timeout
        except (ImportError, AttributeError):
            continue
    pytest.skip("this Hermes has no MCP tool-call limit to compare with")


@needs_hermes
def test_hermes_gives_whombat_s_tools_its_own_limit(hermes_home, monkeypatch: pytest.MonkeyPatch):
    from gateway import session_local_mcp

    monkeypatch.setattr(session_local_mcp, "_configs", session_local_mcp._configs)
    editor_mcp.install()
    editor_mcp.install()
    servers = [{"name": "whombat", "command": "node", "args": ["bridge.mjs"], "env": []}]
    made = session_local_mcp._configs(servers, {0: "editor_whombat_0a1b2c3d"}, str(hermes_home))
    config = made["editor_whombat_0a1b2c3d"]
    assert "timeout" not in config
    assert config["command"] == "node"
    assert _resolve_tool_timeout()(config) >= 300
