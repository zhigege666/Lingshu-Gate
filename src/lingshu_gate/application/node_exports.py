"""提供方的节点委托。只从本机已发布的物理 MCP 中选择，绝不导出控制面或外来服务。"""

from __future__ import annotations

import sqlite3
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Literal
from uuid import uuid4

from pydantic import Field

from lingshu_gate.access_control import AccessControlStore, _tool_fingerprint
from lingshu_gate.application.schema_validation import validate_arguments
from lingshu_gate.argument_policy import check_policy
from lingshu_gate.auth import AuthPrincipal
from lingshu_gate.domain.node_links import BoundShare, Fingerprint, Peer, ServiceId, Share, StrictModel, ToolId
from lingshu_gate.domain.node_origin import digest, is_linked_server
from lingshu_gate.mcp_authorization_policy import config_target_digest, server_binding, tool_snapshot
from lingshu_gate.mcp_runtime import McpRuntimeManager
from lingshu_gate.models import ToolDefinition
from lingshu_gate.registry import (
    RegistrySnapshotCapacityError, ToolExecutionError, ToolNotFoundError, ToolRegistry, tool_definition_revision,
)
from lingshu_gate.transports.node_link import NodeLinkError


class SharedTool(StrictModel):
    id: ToolId
    name: str = Field(min_length=1, max_length=512)
    description: str = Field(max_length=32768)
    access: Literal["read", "write"]
    revision: Fingerprint
    input_schema: dict[str, Any]
    output_schema: dict[str, Any] | None = None


class SharedService(StrictModel):
    server_id: ServiceId
    name: str = Field(min_length=1, max_length=256)
    binding: Fingerprint
    max_access: Literal["read", "write"]
    private_only: bool
    tools: list[SharedTool] = Field(min_length=1, max_length=5000)


class SharedCall(StrictModel):
    op: Literal["invoke"]
    server_id: ServiceId
    binding: Fingerprint
    tool_id: ToolId
    revision: Fingerprint
    actor_id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:@-]+$")
    correlation_id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$")
    arguments: dict[str, Any]


@dataclass
class Published:
    definition: ToolDefinition
    access: str
    binding: str
    snapshot: str

    @property
    def revision(self) -> str:
        return digest([self.snapshot, tool_definition_revision(self.definition)])

    def visible(self, share: BoundShare) -> bool:
        if share.binding != self.binding:
            return False
        if share.rule.mode == "selected":
            return share.selected.get(self.definition.id) == self.snapshot
        return share.rule.mode == "write" or self.access == "read"


def share_binding(share: BoundShare) -> str:
    return digest([share.generation, share.binding])


class NodeExports:
    def __init__(self, registry: ToolRegistry, access: AccessControlStore, runtime: McpRuntimeManager) -> None:
        self.registry, self.access, self.runtime = registry, access, runtime

    def _binding(self, conn: sqlite3.Connection, server: str) -> str | None:
        if is_linked_server(server):
            return None
        if self.access.business_credentials and self.access.business_credentials.store.is_managed_server(server):
            return None
        try:
            # 正在运行的目标必须仍对应已保存的身份。待重载的新地址不能继承旧进程的调用权限。
            manifest = self.runtime.local_share_manifest(server)
            if manifest is None or manifest.user_credentials:
                return None
            binding = server_binding(conn, server)
            row = conn.execute("SELECT target_digest FROM gate_mcp_authorization_identities WHERE server_id=?",
                               (server,)).fetchone()
            target = {"launch_type": manifest.launch.type, "transport": manifest.transport.type,
                      "endpoint": manifest.transport.endpoint if manifest.transport.type == "streamable_http" else None}
            if row is None or not row[0] or config_target_digest(target) != row[0]:
                return None
            # 同一服务 ID 下重换可执行入口、启动参数或下游认证方式也需要重新批准。
            return digest([binding, manifest.launch.model_dump(mode="json"), manifest.transport.model_dump(mode="json")])
        except (ValueError, KeyError, OSError):
            return None

    def _published(self, definitions: list[ToolDefinition]) -> dict[str, dict[str, Published]]:
        eligible = [item for item in definitions if item.source == "mcp" and item.metadata.get("server_id")
                    and not item.metadata.get("origin_node_id") and not item.metadata.get("required_control_permission")
                    and item.metadata.get("original_tool_name")]
        result: dict[str, dict[str, Published]] = {}
        bindings: dict[str, str | None] = {}
        with self.access.database.session() as conn:
            conn.execute("BEGIN")
            rows = self.access._load_catalog_classifications(
                conn, ((str(item.metadata["server_id"]), item.id) for item in eligible))
            for item in eligible:
                server = str(item.metadata["server_id"])
                row = rows.get((server, item.id))
                if (not row or row["status"] != "published" or row["effective_access"] not in {"read", "write"}
                        or row["fingerprint"] != _tool_fingerprint(item) or not row["reviewed_at"]):
                    continue
                if server not in bindings:
                    bindings[server] = self._binding(conn, server)
                binding = bindings[server]
                if binding:
                    result.setdefault(server, {})[item.id] = Published(
                        item, row["effective_access"], binding, tool_snapshot(item, row))
        return result

    def inventory(self, peers: Mapping[str, Peer]) -> tuple[list[dict[str, Any]], dict[str, list[str]]]:
        # 只按本机发布状态核对共享，既不依赖对端在线，也不把线路限制误显示成工具已撤销。
        published = self._published(self.registry.list_definitions(
            include=lambda tool: tool.source == "mcp" and not tool.metadata.get("origin_node_id")))
        inactive: dict[str, list[str]] = {}
        for key, peer in peers.items():
            for share in peer.shares:
                tools = published.get(share.rule.server_id, {})
                if share.rule.mode == "selected":
                    ready = all(tool_id in tools and tools[tool_id].visible(share) for tool_id in share.rule.tool_ids)
                else:
                    ready = any(tool.visible(share) for tool in tools.values())
                if not ready:
                    inactive.setdefault(key, []).append(share.rule.server_id)
        services = [
            {"server_id": server,
             "server_name": next(iter(items.values())).definition.metadata.get("server_name") or server,
             "tools": [{"id": key, "name": item.definition.name, "access": item.access}
                       for key, item in sorted(items.items())]}
            for server, items in sorted(published.items())
        ]
        return services, inactive

    def bind(self, previous: list[BoundShare], rules: list[Share]) -> list[BoundShare]:
        old = {item.rule.server_id: item for item in previous}
        changed = any(rule.server_id not in old or old[rule.server_id].rule != rule for rule in rules)
        # 纯撤销不依赖目录健康或当前规模。新增或变更时按实际同步上限预检。
        current = self._published(self._candidates(rules)) if changed else {}
        shares = []
        for rule in rules:
            existing = old.get(rule.server_id)
            if existing and existing.rule == rule:
                # 编辑其他服务时保留离线服务原快照，不能顺带重新批准同名重建的服务。
                shares.append(existing)
                continue
            tools = current.get(rule.server_id)
            if not tools or not set(rule.tool_ids) <= tools.keys():
                raise NodeLinkError("node_share_invalid")
            selected = {key: tools[key].snapshot for key in rule.tool_ids}
            binding = next(iter(tools.values())).binding
            # 修改线路限制或增选工具不能同时批准已替换的服务、重新审核的旧工具。
            if existing and (existing.binding != binding or any(
                    existing.selected[key] != selected[key] for key in existing.selected.keys() & selected.keys())):
                raise NodeLinkError("node_share_changed")
            if rule.mode == "read" and not any(t.access == "read" for t in tools.values()):
                raise NodeLinkError("node_share_invalid")
            shares.append(BoundShare(rule=rule, binding=binding, selected=selected,
                                     generation=existing.generation if existing else uuid4().hex))
        return shares

    def _candidates(self, rules: list[Share]) -> list[ToolDefinition]:
        # 预览和同步共用同一查询上限。指定模式只按工具 ID 读取，持续模式按实例索引读取。
        selected = [key for rule in rules for key in rule.tool_ids]
        if len(selected) > 5000:
            raise NodeLinkError("node_frame_too_large")
        continuous = [rule.server_id for rule in rules if rule.mode != "selected"]
        try:
            snapshot = self.registry.mcp_snapshot(continuous, max_tools=5000 - len(selected))
        except RegistrySnapshotCapacityError:
            raise NodeLinkError("node_frame_too_large") from None
        definitions = self.registry.get_definitions(selected)
        definitions.extend(entry.structure.copy_definition() for entry in snapshot.tools)
        return definitions

    def catalog(self, peer: Peer, *, private: bool) -> list[dict[str, Any]]:
        rules = {s.rule.server_id: s for s in peer.shares if private or not s.rule.private_only}
        if not rules:
            return []
        definitions = self._candidates([s.rule for s in rules.values()])
        result = []
        for server, published in sorted(self._published(definitions).items()):
            share = rules[server]
            tools = []
            for key, tool in sorted(published.items()):
                if not tool.visible(share):
                    continue
                definition = tool.definition
                tools.append({"id": key, "access": tool.access, "name": definition.name,
                              "description": definition.description, "revision": tool.revision,
                              "input_schema": definition.input_schema or {"type": "object"},
                              "output_schema": definition.metadata.get("outputSchema")})
            if tools:
                name = next(iter(published.values())).definition.metadata.get("server_name") or server
                result.append({"server_id": server, "name": name, "binding": share_binding(share),
                               "private_only": share.rule.private_only,
                               "max_access": "write" if share.rule.mode == "write" or any(
                                   t["access"] == "write" for t in tools) else "read", "tools": tools})
        return result

    def _resolve(self, peer: Peer, call: SharedCall, private: bool) -> Published:
        share = next((item for item in peer.shares if item.rule.server_id == call.server_id), None)
        if not share or share_binding(share) != call.binding or (share.rule.private_only and not private):
            raise NodeLinkError("node_share_denied")
        tool = self._published(self.registry.get_definitions([call.tool_id])).get(call.server_id, {}).get(call.tool_id)
        if not tool or not tool.visible(share) or call.revision != tool.revision:
            raise NodeLinkError("node_share_changed")
        return tool

    def invoke(self, peer: Peer, call: SharedCall, private: bool, current_peer: Callable[[], Peer]) -> dict[str, Any]:
        # 机器身份只证明请求来源。执行权限完全由提供方当前共享、本地已发布分类和参数规则决定。
        started = time.monotonic()
        actor = AuthPrincipal(id=f"node:{peer.card.node_id}:{call.actor_id}", username=peer.card.name,
                              role="node", auth_type="node")
        required = "unknown"
        dispatched = False
        outcome = "not_invoked"
        rejection = "node delegation rejected"

        def mark_started() -> None:
            nonlocal dispatched
            dispatched = True

        def final_guard(arguments: dict[str, Any]) -> None:
            # 必须在下游队列等待结束以后复核。已撤回、重建、改密或分类变化一律拒绝。
            self._resolve(current_peer(), call, private)
            check_policy(self.access.argument_policies.current(call.tool_id), arguments)

        try:
            if "fileRef" in call.arguments:
                raise NodeLinkError("node_share_denied")
            tool = self._resolve(peer, call, private)
            required = tool.access
            prepared = self.registry.prepare(call.tool_id, call.arguments, expected_definition=tool.definition)
            try:
                validate_arguments(tool.definition.input_schema or {"type": "object"}, prepared.arguments)
            except ToolExecutionError as exc:
                # 校验资源繁忙发生在下游派发之前，不能误报为共享已撤销或权限不足。
                if exc.code in {"catalog_validation_busy", "catalog_validation_timeout"}:
                    rejection = "node validation busy"
                    raise NodeLinkError("node_busy") from None
                rejection = "node argument validation failed"
                raise NodeLinkError("node_request_invalid") from None
            output = self.runtime.invoke_mcp_tool_for_user(
                call.server_id, tool.definition.metadata["original_tool_name"], prepared.arguments,
                user_id=actor.id, retry_read_only=False, arguments_guard=final_guard, dispatch_started=mark_started)
            outcome = "error" if output.get("isError") else "success"
            return {"ok": True, "output": output}
        except NodeLinkError:
            raise
        except (ToolExecutionError, ToolNotFoundError, ValueError, KeyError, RuntimeError, OSError, TimeoutError):
            # 传输、下游异常可能包含本机路径和请求内容，跨节点只返回稳定状态。
            raise NodeLinkError("node_outcome_unknown" if dispatched else "node_share_denied") from None
        finally:
            decision = {"server_id": call.server_id, "required_access": required,
                        "granted_access": required if dispatched else "none", "allowed": dispatched,
                        "reason": "node delegation" if dispatched else rejection}
            self.access._record_invocation_audit(
                actor, ToolDefinition(id=call.tool_id, name=call.tool_id, source="mcp", description=""),
                correlation_id=call.correlation_id, decision=decision, outcome="error" if dispatched and outcome == "not_invoked" else outcome,
                duration_ms=round((time.monotonic() - started) * 1000),
                payload={"values_recorded": False, "caller_node_id": peer.card.node_id,
                         "caller_node_name": peer.card.name, "caller_user_id": call.actor_id})
