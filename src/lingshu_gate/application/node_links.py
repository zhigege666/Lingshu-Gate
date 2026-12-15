"""节点互联。每个节点既可作为入口，也可仅向受信对端提供自己的已发布服务。"""

from __future__ import annotations

import re
import sqlite3
import threading
import time
from collections import Counter
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any
from uuid import uuid4

from lingshu_gate.access_control import AccessControlStore
from lingshu_gate.application.node_exports import NodeExports, SharedCall
from lingshu_gate.application.node_imports import RemoteCatalog, project
from lingshu_gate.auth import AuthPrincipal, iso_now
from lingshu_gate.domain.node_links import (
    BoundShare, LocalChange, Mutation, Network, NodeCard, Peer, PeerAction, PeerChange, ShareChange,
)
from lingshu_gate.domain.node_origin import digest
from lingshu_gate.mcp_runtime import McpRuntimeManager
from lingshu_gate.models import McpServerStatusResponse, ToolDefinition
from lingshu_gate.persistence.node_link_store import NodeLinkStore
from lingshu_gate.registry import ToolDispatchRejectedError, ToolExecutionError, ToolRegistry
from lingshu_gate.transports.node_link import (
    NodeIdentity, NodeLink, NodeLinkError, open_request, request_sender, seal_response,
)

SYNC_INTERVAL = 30
REMOTE_ERRORS = frozenset({"node_share_denied", "node_share_changed", "node_outcome_unknown",
                           "node_busy", "node_request_invalid", "node_frame_too_large"})


@dataclass
class Directory:
    last_sync: str | None = None
    last_success: float = 0
    error: str | None = None
    snapshot: str | None = None
    servers: list[McpServerStatusResponse] = field(default_factory=list)
    advertised: NodeCard | None = None
    suggestions: list[NodeCard] = field(default_factory=list)


class NodeLinks:
    def __init__(self, store: NodeLinkStore, access: AccessControlStore, runtime: McpRuntimeManager,
                 registry: ToolRegistry, *, enabled: bool) -> None:
        self.store, self.registry, self.enabled = store, registry, enabled
        self.exports = NodeExports(registry, access, runtime)
        self._lock = threading.RLock()
        self._idle = threading.Condition(self._lock)
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._ready = False
        self._syncing: set[str] = set()
        self._pending: set[str] = set()
        self._hints: dict[str, str] = {}
        self._directories: dict[str, Directory] = {}
        self._revision = 0
        self._network: Network | None = None
        self._link: NodeLink | None = None
        self._blocked = False
        if enabled:
            try:
                self._revision, self._network, identity = store.load()
                if identity is not None:
                    self._link = NodeLink(identity)
            except NodeLinkError:
                # 缺失密钥只关闭互联，不能静默更换身份或使所有本机 MCP 不可用。
                self._blocked = True

    def _check(self) -> None:
        if not self.enabled or self._stop.is_set():
            raise NodeLinkError("node_unavailable")
        if self._blocked:
            raise NodeLinkError("node_identity_invalid")

    def _peer(self, key: str) -> Peer:
        self._check()
        peer = self._network.peers.get(key) if self._network else None
        if peer is None or not peer.enabled:
            raise NodeLinkError("node_peer_missing")
        return peer

    def start(self) -> None:
        with self._lock:
            self._ready = True
            self._schedule()

    def _schedule(self, key: str | None = None) -> None:
        if not self._ready or self._stop.is_set() or not self._network or not self._network.peers:
            return
        if key is not None:
            self._pending.add(key)
        else:
            self._pending.update(self._network.peers)
        if self._thread is None:
            self._thread = threading.Thread(target=self._run, name="gate-node-sync", daemon=True)
            self._thread.start()
        self._wake.set()

    def _run(self) -> None:
        # 不在启动关键路径和全局锁内等待远端。每个节点最多一个同步任务，独立超时。
        with ThreadPoolExecutor(max_workers=6, thread_name_prefix="gate-node") as pool:
            next_poll = time.monotonic() + SYNC_INTERVAL
            while not self._stop.is_set():
                with self._lock:
                    if self._stop.is_set():
                        break
                    self._wake.clear()
                    assert self._network is not None
                    if time.monotonic() >= next_poll:
                        self._pending.update(self._network.peers)
                        next_poll = time.monotonic() + SYNC_INTERVAL
                    for key in self._pending - self._syncing:
                        self._pending.discard(key)
                        peer = self._network.peers.get(key)
                        if peer and peer.enabled:
                            self._syncing.add(key)
                            pool.submit(self._synchronize, key)
                self._wake.wait(max(0, next_poll - time.monotonic()))

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(timeout=12)

    def remote_servers(self, principal: AuthPrincipal | None = None) -> list[McpServerStatusResponse]:
        with self._lock:
            servers = [server.model_copy(update={"status": "failed", "health_status": "unhealthy",
                                                  "last_error": state.error}) if state.error else server
                       for state in self._directories.values() for server in state.servers]
        if not servers or principal is None or (principal.auth_type == "session" and "admin" in principal.roles):
            return servers
        # 运维权限可管理本机运行时，不能据此推断所有远程服务及其工具数量。
        if principal.auth_type == "token" and principal.api_token_authorization_mode != "independent":
            return []
        definitions = self.registry.list_definitions(include=lambda tool: bool(tool.metadata.get("origin_node_id")))
        allowed = self.exports.access.visible_tools(principal, definitions)
        counts = Counter(tool.metadata["server_id"] for tool in allowed)
        return [server.model_copy(update={"tool_count": counts[server.id]}) for server in servers if counts[server.id]]

    def can_grant(self, server_id: str, tool_id: str, level: str) -> bool:
        entries = self.registry.mcp_snapshot([server_id], max_tools=5000).tools
        for entry in entries:
            tool = entry.structure
            if tool_id and tool.id != tool_id:
                continue
            if tool.metadata.get("origin_node_id"):
                maximum = tool.metadata["origin_access" if tool_id else "max_access"]
                return level == "read" or level == maximum
        return False

    def view(self) -> dict[str, Any]:
        with self._lock:
            self._check()
            network, link = self._network, self._link
            peers, suggestions = [], {}
            if network and link:
                for key, peer in network.peers.items():
                    state = self._directories.get(key, Directory())
                    route = link.current_route(peer.card.public_key)
                    status = ("disabled" if not peer.enabled else "offline" if state.error else
                              "online" if state.last_sync else "pending")
                    peers.append({**peer.card.model_dump(), "enabled": peer.enabled, "status": status,
                                  "allow_public": peer.allow_public, "allow_relay": peer.allow_relay,
                                  "active_route": route.model_dump() if route and status == "online" else None,
                                  "last_sync": state.last_sync, "error": state.error,
                                  "shares": [item.rule.model_dump() for item in peer.shares],
                                  "service_count": len(state.servers),
                                  "tool_count": sum(item.tool_count for item in state.servers)})
                    if status == "online":
                        for card in state.suggestions:
                            if card.node_id != network.local.node_id and card.node_id not in network.peers:
                                suggestions[card.node_id] = card.model_dump()
            result = {"revision": self._revision, "local": network.local.model_dump() if network else None,
                      "discoverable": bool(network and network.discoverable),
                      "peers": peers, "suggestions": list(suggestions.values())[:64]}
        services, inactive = self.exports.inventory(network.peers if network else {})
        for row in peers:
            row["inactive_shares"] = inactive.get(row["node_id"], [])
        return {**result, "services": services}

    def _prepare(self, change: Mutation) -> tuple[str, list[BoundShare]]:
        self._check()
        if change.expected_revision != self._revision:
            raise NodeLinkError("node_revision_conflict")
        network = self._network
        shares: list[BoundShare] = []
        if not isinstance(change, LocalChange):
            if not network:
                raise NodeLinkError("node_unavailable")
            if isinstance(change, PeerChange):
                key = change.card.node_id
                if key == network.local.node_id or (key not in network.peers and len(network.peers) >= 64):
                    raise NodeLinkError("node_identity_invalid")
            else:
                if change.node_id not in network.peers:
                    raise NodeLinkError("node_peer_missing")
                if isinstance(change, ShareChange):
                    shares = self.exports.bind(network.peers[change.node_id].shares, change.shares)
        # 将新共享绑定到预览时的真实服务身份和工具快照，任何影响授权的更换均使票据失效。
        commitment = digest([change.model_dump(), [s.model_dump(exclude={"generation"}) for s in shares]])
        return commitment, shares

    def preview(self, change: Mutation) -> str:
        with self._lock:
            return self._prepare(change)[0]

    def apply(self, change: Mutation, actor: AuthPrincipal, consume: Callable[[str], None],
              refresh: Callable[[], None]) -> None:
        with self._lock:
            commitment, shares = self._prepare(change)
            consume(commitment)
            network, link = self._network, self._link
            if isinstance(change, PeerAction) and change.action == "sync":
                self._peer(change.node_id)
                # 手动同步可能与刚收到的共享变更通知重叠。等该节点本轮探测结束再刷新，
                # 等待时释放配置锁，其他对端、共享撤销和业务调用都可以独立进行。
                if not self._idle.wait_for(lambda: change.node_id not in self._syncing, timeout=11):
                    raise NodeLinkError("node_busy")
                if change.expected_revision != self._revision:
                    raise NodeLinkError("node_revision_conflict")
                self._peer(change.node_id)
                refresh()
                self.store.record_sync(change.node_id, actor.id, self._revision)
                self._pending.discard(change.node_id)
                self._syncing.add(change.node_id)
            else:
                if isinstance(change, LocalChange):
                    identity = link.identity if link else NodeIdentity.generate()
                    local = NodeCard(name=change.name, area=change.area, routes=change.routes,
                                     node_id=identity.node_id, public_key=identity.public_key)
                    target = local.node_id
                    updated = Network(local=local, discoverable=change.discoverable,
                                      peers=network.peers if network else {})
                else:
                    assert network and link
                    identity = link.identity
                    peers = network.peers.copy()
                    if isinstance(change, PeerChange):
                        target = change.card.node_id
                        previous = peers.get(target)
                        peers[target] = Peer(card=change.card, enabled=change.enabled, allow_public=change.allow_public,
                                             allow_relay=change.allow_relay,
                                             pairing=previous.pairing if previous else uuid4().hex,
                                             shares=previous.shares if previous else [])
                    elif isinstance(change, ShareChange):
                        target = change.node_id
                        peers[target] = peers[target].model_copy(update={"shares": shares})
                    else:
                        target = change.node_id
                        peers.pop(target)
                    updated = network.model_copy(update={"peers": peers})
                self._revision = self.store.save(expected_revision=change.expected_revision, network=updated,
                    identity=identity, actor_id=actor.id, action=change.action, target_id=target, refresh=refresh)
                self._network, self._link = updated, link or NodeLink(identity)
                if isinstance(change, (PeerChange, PeerAction)):
                    self._directories.pop(target, None)
                    self._hints.pop(target, None)
                    self._pending.discard(target)
                    self.registry.unregister_by_metadata("origin_node_id", target, source="mcp",
                                                         retire=isinstance(change, PeerAction))
                if not isinstance(change, PeerAction):
                    self._schedule(None if isinstance(change, LocalChange) else target)
                return
        self._synchronize(change.node_id)

    def _synchronize(self, key: str) -> None:
        peer = None
        try:
            with self._lock:
                peer = self._peer(key)
                assert self._network and self._link
                link, area = self._link, self._network.local.area
                # 只通知该对端获准看到的变更。摘要不会暴露其他对端、未公开的名片或服务清单。
                hint = digest([peer.pairing, [share.model_dump() for share in peer.shares],
                               self._network.local.model_dump() if self._network.discoverable else None])
            response = link.exchange(peer.card.public_key, peer.addresses(area), {"op": "catalog"},
                                     allow_public=peer.allow_public, allow_relay=peer.allow_relay,
                                     probe=True, timeout=10, catalog_hint=hint)
            error_code = response.get("error")
            if isinstance(error_code, str) and error_code in REMOTE_ERRORS:
                raise NodeLinkError(error_code)
            catalog = RemoteCatalog.model_validate(response)
            if catalog.advertised and catalog.advertised.node_id != key:
                raise NodeLinkError("node_identity_invalid")
            version = digest(response["services"])
            with self._lock:
                previous = self._directories.get(key)
            updated = previous is None or previous.snapshot != version or bool(previous.error)
            if updated:
                records, servers = project(peer, catalog)
            with self._lock:
                if self._peer(key) is not peer or self._network.local.area != area:
                    return
                if updated:
                    self.registry.replace_by_metadata("origin_node_id", key, records, source="mcp")
                else:
                    assert previous
                    servers = previous.servers
                self._directories[key] = Directory(iso_now(), time.monotonic(), None, version, servers,
                                                   catalog.advertised, catalog.suggestions)
        except Exception as error:
            # 一个对端的异常不影响其他目录。临时断线只移除可调用定义，保留历史授权快照。
            with self._lock:
                if not self._stop.is_set() and self._network and peer and self._network.peers.get(key) is peer:
                    state = self._directories.setdefault(key, Directory())
                    state.error = error.code if isinstance(error, NodeLinkError) else "node_response_invalid"
                    self.registry.unregister_by_metadata("origin_node_id", key, source="mcp", retire=False)
        finally:
            with self._lock:
                self._syncing.discard(key)
                self._idle.notify_all()
                if key in self._pending:
                    self._wake.set()

    def exchange(self, raw: bytes, *, private_source: bool) -> bytes:
        sender = request_sender(raw)
        with self._lock:
            peer = self._peer(sender)
            assert self._link is not None
            identity = self._link.identity
        request_id, payload = open_request(identity, peer.card.public_key, raw)
        self.store.claim(sender, request_id)
        route_kind = payload.pop("_route_kind")
        private = private_source and route_kind in {"lan", "overlay"}

        def current() -> Peer:
            with self._lock:
                if self._peer(sender) is not peer:
                    raise NodeLinkError("node_share_changed")
                return peer

        try:
            current()
            if not private and not (peer.allow_relay if route_kind == "relay" else peer.allow_public):
                raise NodeLinkError("node_share_denied")
            if payload.get("op") == "catalog" and payload.keys() <= {"op", "hint"}:
                with self._lock:
                    current()
                    assert self._network
                    hint = payload.get("hint")
                    if hint is not None:
                        if not isinstance(hint, str) or not re.fullmatch("[0-9a-f]{64}", hint):
                            raise NodeLinkError("node_request_invalid")
                        # 只把变化作为重新拉取的提示，不能通过通知导入服务、扩大权限或改变线路。
                        if self._hints.get(sender) != hint:
                            self._hints[sender] = hint
                            self._schedule(sender)
                    # 只转发对端本人明确允许推荐的名片。建议名片永远不能直接触发网络访问。
                    suggestions = [state.advertised.model_dump() for key, state in self._directories.items()
                                   if key != sender and state.advertised and not state.error
                                   and time.monotonic() - state.last_success < 2 * SYNC_INTERVAL]
                    advertised = self._network.local.model_dump() if self._network.discoverable else None
                result = {"services": self.exports.catalog(peer, private=private),
                          "advertised": advertised, "suggestions": suggestions}
                current()
            else:
                result = self.exports.invoke(peer, SharedCall.model_validate(payload), private, current)
            return seal_response(identity, peer.card.public_key, request_id, result)
        except NodeLinkError as exc:
            code = exc.code if exc.code in REMOTE_ERRORS else "node_share_denied"
        except (ValueError, TypeError, KeyError):
            code = "node_request_invalid"
        except (RuntimeError, OSError, sqlite3.Error):
            code = "node_outcome_unknown"
        return seal_response(identity, peer.card.public_key, request_id, {"error": code})

    def invoke(self, definition: ToolDefinition, principal: AuthPrincipal, correlation: str,
               arguments: dict[str, Any], *, guard: Callable[[dict[str, Any]], None], started: Callable[[], None]) -> dict[str, Any]:
        meta = definition.metadata
        key = meta["origin_node_id"]
        try:
            with self._lock:
                peer = self._peer(key)
                assert self._network and self._link
                area, link = self._network.local.area, self._link
            payload = SharedCall(op="invoke", server_id=meta["origin_server_id"], binding=meta["origin_binding"],
                                 tool_id=meta["origin_tool_id"], revision=meta["origin_revision"],
                                 actor_id=principal.id, correlation_id=correlation, arguments=arguments)
            guard(arguments)
            with self._lock:
                if self._peer(key) is not peer or self._network.local.area != area:
                    raise ToolDispatchRejectedError("node_share_changed", "Node configuration changed.")
            started()
            response = link.exchange(peer.card.public_key, peer.addresses(area), payload.model_dump(),
                                     allow_public=peer.allow_public and not meta["private_only"],
                                     allow_relay=peer.allow_relay and not meta["private_only"])
            if response.get("ok") is True and isinstance(response.get("output"), dict):
                return response["output"]
            error = response.get("error")
            if isinstance(error, str) and error in REMOTE_ERRORS:
                if error in {"node_share_changed", "node_share_denied"}:
                    with self._lock:
                        self._schedule(key)
                raise NodeLinkError(error)
            raise NodeLinkError("node_outcome_unknown")
        except NodeLinkError as exc:
            if exc.code == "node_busy":
                raise ToolExecutionError(exc.code, "The node is busy. No tool call was dispatched.", retryable=False,
                                         next_action="Wait for capacity before making a new request.") from None
            raise ToolExecutionError(exc.code, "Remote operation unavailable. Check the source node before retrying.",
                                     retryable=False) from None
