"""互联资源的本地身份和来源标记。"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping
from typing import Any


def digest(value: Any) -> str:
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(raw.encode()).hexdigest()


def linked_server_id(peer_id: str, pairing: str, origin: str, binding: str) -> str:
    # 线路、显示名均不参与身份。取消配对、重建服务、撤销后重新共享均隔离旧授权。
    return "link-" + digest([peer_id, pairing, origin, binding])[:32]


def linked_tool_id(server_id: str, source_id: str, name: str) -> str:
    # 与本地发现的 MCP 工具共享命名空间，截断或字符归一化后仍能区分不同源工具。
    slug = re.sub(r"[^a-zA-Z0-9_-]", "_", name)[:56]
    return f"mcp.{server_id}.{slug}_{digest(source_id)[:16]}"


def is_linked_server(server_id: str) -> bool:
    return re.fullmatch(r"link-[a-f0-9]{32}", server_id) is not None


def origin_fields(metadata: Mapping[str, Any]) -> dict[str, str]:
    """只向已通过资源过滤的调用方展示来源，不包含路由、公钥或共享凭据。"""
    if not metadata.get("origin_node_id"):
        return {}
    return {key: str(metadata[key]) for key in (
        "origin_node_id", "origin_node_name", "origin_server_id", "max_access"
    ) if metadata.get(key)}
