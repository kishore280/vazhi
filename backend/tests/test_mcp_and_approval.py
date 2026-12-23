import json

import pytest
from vazhi.agents.mcp import service as mcp_service
from vazhi.agents.tool_approval import (
    _normalize_runtime_path,
    create_tool_approval_middleware,
    normalize_tool_approval_mode,
)


def test_to_camel_case():
    assert mcp_service.to_camel_case("search_docs") == "searchDocs"
    assert mcp_service.to_camel_case("kb-lookup") == "kbLookup"
    assert mcp_service.to_camel_case("Simple") == "simple"


def test_load_configured_mcp_servers_filters_invalid(monkeypatch):
    payload = {
        "valid_http": {"transport": "streamable_http", "url": "http://localhost:9000/mcp"},
        "valid_sse": {"transport": "sse", "url": "http://localhost:9001/sse"},
        "bad_transport": {"transport": "stdio", "command": "ls"},
    }
    monkeypatch.setattr(mcp_service.settings, "vazhi_mcp_servers", json.dumps(payload))
    servers = mcp_service._load_configured_mcp_servers()
    assert set(servers.keys()) == {"valid_http", "valid_sse"}


def test_load_configured_mcp_servers_handles_invalid_json(monkeypatch):
    monkeypatch.setattr(mcp_service.settings, "vazhi_mcp_servers", "{not-json")
    assert mcp_service._load_configured_mcp_servers() == {}


def test_tool_approval_mode_and_path_normalization():
    assert normalize_tool_approval_mode("default") == "default"
    assert normalize_tool_approval_mode(" always_trust ") == "always_trust"
    with pytest.raises(ValueError):
        normalize_tool_approval_mode("yolo")

    assert create_tool_approval_middleware("always_trust") is None
    assert create_tool_approval_middleware("default") is not None

    assert str(_normalize_runtime_path("/workspace/file.txt")) == "/workspace/file.txt"
    assert _normalize_runtime_path("relative/path.txt") is None
    assert _normalize_runtime_path("/workspace/../etc/passwd") is None
    assert _normalize_runtime_path("http://evil.com/a") is None
