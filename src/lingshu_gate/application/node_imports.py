"""入口节点将已验证的发布快照转换为独立、不可本地改配的物理 MCP 服务。"""

from __future__ import annotations

import json
import sqlite3
from typing import Any
from uuid import uuid4

from pydantic import Field

from lingshu_gate.application.node_exports import SharedService
from lingshu_gate.domain.node_links import NodeCard, Peer, StrictModel
from lingshu_gate.domain.node_origin import is_linked_server, linked_server_id, linked_tool_id
from lingshu_gate.domain.tool_structure import freeze_tool_definition
from lingshu_gate.models import McpServerStatusResponse, ToolDefinition
from lingshu_gate.registry import ToolDispatchRejectedError, ToolRecord
from lingshu_gate.transports.node_link import NodeLinkError


class RemoteCatalog(StrictModel):
    services: list[SharedService] = Field(max_length=100)
    advertised: NodeCard | None = None
    suggestions: list[NodeCard] = Field(default_factory=list, max_length=64)


def _unavailable(*args: Any, **kwargs: Any) -> dict[str, Any]:
    # 不允许调用者跳过入口授权并直接通过 Registry 执行远程业务。
    raise ToolDispatchRejectedError("node_share_denied", "Use an authorized node link.")


def project(peer: Peer, catalog: RemoteCatalog) -> tuple[list[ToolRecord], list[McpServerStatusResponse]]:
    records: list[ToolRecord] = []
    servers = []
    seen: set[str] = set()
    for service in catalog.services:
        if is_linked_server(service.server_id) or service.server_id in seen:
            raise NodeLinkError("node_response_invalid")
        seen.add(service.server_id)
        server_id = linked_server_id(peer.card.node_id, peer.pairing, service.server_id, service.binding)
        origin = {"origin_node_id": peer.card.node_id, "origin_node_name": peer.card.name,
                  "origin_server_id": service.server_id}
        servers.append(McpServerStatusResponse(
            id=server_id, name=service.name, enabled=True, launch_type="external", transport_type="node_link",
            status="running", desired_state="running", effective_should_run=True, health_status="healthy",
            tool_count=len(service.tools), allowed_actions=[], origin_node_id=peer.card.node_id,
            origin_node_name=peer.card.name, origin_server_id=service.server_id, max_access=service.max_access))
        tool_ids: set[str] = set()
        for tool in service.tools:
            prefix = f"mcp.{service.server_id}."
            if (tool.id in tool_ids or not tool.id.startswith(prefix) or tool.id == prefix or len(records) >= 5000
                    or (tool.access == "write" and service.max_access != "write")):
                raise NodeLinkError("node_response_invalid")
            tool_ids.add(tool.id)
            # 对端只提供有界的工具合同，禁止透传控制权限、下游凭据、内部注解或本地 ID。
            name = tool.id[len(prefix):]
            metadata: dict[str, Any] = {
                **origin, "server_id": server_id, "server_name": service.name, "transport_type": "node_link",
                "original_tool_name": name, "origin_tool_id": tool.id, "origin_revision": tool.revision,
                "origin_binding": service.binding, "origin_access": tool.access, "max_access": service.max_access,
                "private_only": service.private_only,
            }
            if tool.output_schema is not None:
                metadata["outputSchema"] = tool.output_schema
            definition = ToolDefinition(
                id=linked_tool_id(server_id, tool.id, name), name=tool.name, description=tool.description,
                permission=tool.access, source="mcp", input_schema=tool.input_schema, metadata=metadata)
            freeze_tool_definition(definition)
            records.append(ToolRecord(definition, _unavailable))
    return records, servers


def mirror_classification(connection: sqlite3.Connection, definition: ToolDefinition, fingerprint: str,
                          existing: dict[str, Any] | None, now: str) -> None:
    """镜像的是已签名的发布结论，不能由 MCP annotations 或 discovery 自行授权。"""
    meta = definition.metadata
    server_id, level = meta["server_id"], meta["origin_access"]
    if (definition.source != "mcp" or not is_linked_server(server_id) or level not in {"read", "write"}
            or level != definition.permission or meta["transport_type"] != "node_link"):
        raise ValueError("node_classification_invalid")
    reviewed_at = now
    if existing and existing["source"] == "node_link" and existing["fingerprint"] == fingerprint:
        if existing["status"] == "published" and existing["effective_access"] == level:
            return
        # 只剩公网线路时，私网工具会暂时从目录消失。指纹包含来源审核版本，实例 ID
        # 绑定配对和共享生命周期，只有同一发布快照重新可用时才能沿用指定工具授权。
        if existing["status"] == "stale" and existing["reviewed_at"]:
            reviewed_at = existing["reviewed_at"]
    evidence = json.dumps({"node_id": meta["origin_node_id"], "publication": meta["origin_revision"]})
    connection.execute("""INSERT INTO mcp_tool_classifications
        (id,server_id,tool_id,tool_name,fingerprint,suggested_access,effective_access,status,confidence,source,
         destructive,idempotent,open_world,evidence_json,reviewed_by,reviewed_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,'published',1,'node_link',?,0,1,?,?,?,?,?)
        ON CONFLICT(server_id,tool_id) DO UPDATE SET tool_name=excluded.tool_name,fingerprint=excluded.fingerprint,
        suggested_access=excluded.suggested_access,effective_access=excluded.effective_access,
        status=excluded.status,source=excluded.source,destructive=excluded.destructive,evidence_json=excluded.evidence_json,
        reviewed_by=excluded.reviewed_by,reviewed_at=excluded.reviewed_at,updated_at=excluded.updated_at""",
        (str(uuid4()), server_id, definition.id, definition.name, fingerprint, level, level, int(level == "write"),
         evidence, "node:" + meta["origin_node_id"], reviewed_at, now, now))
