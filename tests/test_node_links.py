"""隔离 SQLite 和回环 Gate 进程内服务，验证账户、节点、工具与个人令牌的实际调用链。"""

from __future__ import annotations

import json
import os
import socket
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx
import pytest
import uvicorn
from fastapi import FastAPI

from lingshu_gate.argument_policy import PolicyWrite
from lingshu_gate.database import SQLiteDatabase
from lingshu_gate.domain.node_links import Share
from lingshu_gate.oauth_server import OAuthError
from lingshu_gate.persistence.migrations import MigrationRunner
from lingshu_gate.persistence.node_link_store import NodeLinkStore
from lingshu_gate.persistence.node_links_migration import NODE_LINKS_MIGRATION_ID
from lingshu_gate.protocol.version import MCP_PROTOCOL_VERSION
from lingshu_gate.registry import ToolExecutionError
from lingshu_gate.transports.node_link import EXCHANGE_PATH, NodeIdentity, NodeLinkError, _open, _seal
from test_authorization_discovery import rpc
from test_builtin_oauth import PASSWORD, enable, exchange, issue_code
from test_token_authorizations import draft


@pytest.fixture
def downstream():
    calls = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            method = body["method"]
            if method == "server/discover":
                result = {"supportedVersions": [MCP_PROTOCOL_VERSION], "capabilities": {"tools": {}},
                          "_meta": {"io.modelcontextprotocol/serverInfo": {"name": "Synthetic", "version": "1"}}}
            elif method == "tools/list":
                result = {"tools": [{"name": name, "description": "Synthetic " + name,
                           "inputSchema": {"type": "object", "properties": {"key": {"type": "string"}},
                                           "additionalProperties": False}} for name in ("read", "write", "unreviewed")]}
            elif method == "tools/call":
                calls.append((body["params"]["name"], body["params"]["arguments"],
                              self.headers.get("Authorization"), self.headers.get("Cookie")))
                result = {"content": [{"type": "text", "text": "Synthetic reply"}], "isError": False}
            else:
                raise AssertionError(method)
            payload = json.dumps({"jsonrpc": "2.0", "id": body["id"], "result": result}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        worker = threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True)
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/mcp", calls
        finally:
            server.shutdown()
            worker.join(2)


def create_node(directory, monkeypatch, *, auth_enabled=True):
    for name in tuple(os.environ):
        if name.startswith("LINGSHU_GATE_"):
            monkeypatch.delenv(name)
    for name, value in {
        "DATA_DIR": str(directory), "CONFIG_DIR": str(directory / "mcp.d"),
        "DB_URL": f"sqlite:///{directory / 'gate.db'}", "ALLOWED_ROOT": str(directory),
        "ADMIN_USERNAME": "synthetic-admin", "ADMIN_PASSWORD": PASSWORD, "AUTH_ENABLED": str(auth_enabled).lower(),
        "LOG_LEVEL": "WARNING",
    }.items():
        monkeypatch.setenv("LINGSHU_GATE_" + name, value)
    from lingshu_gate.main import create_app

    app = create_app()
    auth = app.state.auth_store
    if auth.enabled:
        admin = next(user for user in auth.list_users() if user["username"] == "synthetic-admin")
        if admin["must_change_password"]:
            auth.change_password(admin["id"], PASSWORD)
    return app


def configure_mcp(app, endpoint, server="demo", **options):
    app.state.mcp_config_store.save_config({"id": server, "name": "Synthetic demo", "auto_start": True,
        "enabled": True, "launch": {"type": "external"}, "transport": {"type": "streamable_http", "endpoint": endpoint},
        **options})


def publish(app, server="demo"):
    state = app.state
    state.tool_catalog.synchronize()
    admin = state.auth_store.list_users()[0]["id"]
    for level in ("read", "write"):
        state.access_store.set_classification(server_id=server, tool_id=f"mcp.{server}.{level}", access=level,
            destructive=level == "write", idempotent=level == "read", reviewer_id=admin)
    state.access_store.publish_classifications(server_id=server, reviewer_id=admin, tool_ids=[
        f"mcp.{server}.read", f"mcp.{server}.write"])


@dataclass
class Gate:
    app: FastAPI
    client: httpx.Client
    url: str

    def view(self):
        response = self.client.get("/v1/node-links")
        assert response.status_code == 200, response.text
        return response.json()

    def edit(self, action, **fields):
        body = {"action": action, "expected_revision": self.view()["revision"], **fields}
        preview = self.client.post("/v1/node-links/preview", json=body)
        assert preview.status_code == 200, preview.text
        assert preview.headers.get("cache-control") == "no-store"
        response = self.client.post("/v1/node-links/apply", json={**body, "csrf": preview.json()["csrf"]})
        assert response.status_code == 200, response.text
        return response.json()

    def local(self, name, **fields):
        return self.edit("local", name=name, area="local", routes=[{"url": self.url, "kind": "lan"}], **fields)["local"]

    def pair(self, card, enabled=True):
        return self.edit("peer", card=card, enabled=enabled, allow_public=False, allow_relay=False)

    def sync(self, card, expected=1):
        key = card["node_id"]
        view = self.edit("sync", node_id=key)
        state = next(item for item in view["peers"] if item["node_id"] == key)
        assert state["status"] == "online", state["error"]
        assert state["active_route"]["kind"] == "lan"
        assert state["service_count"] == expected
        return view


@contextmanager
def serving(app):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{sock.getsockname()[1]}"
        config = uvicorn.Config(app, log_config=None, access_log=False, proxy_headers=False, ws="none",
                                timeout_graceful_shutdown=3)
        server = uvicorn.Server(config)
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 8
            while not server.started and thread.is_alive() and time.monotonic() < deadline:
                time.sleep(0.01)
            assert server.started
            with httpx.Client(base_url=url, trust_env=False, headers={"Origin": url}, timeout=15) as client:
                auth = app.state.auth_store
                if auth.enabled:
                    _, cookie, _ = auth.login(username="synthetic-admin", password=PASSWORD)
                    client.cookies.set(auth.cookie_name, cookie)
                yield Gate(app, client, url)
        finally:
            server.should_exit = True
            thread.join(15)
            assert not thread.is_alive()


@pytest.fixture
def pair(tmp_path, monkeypatch, downstream):
    endpoint, calls = downstream
    source = create_node(tmp_path / "source", monkeypatch)
    entry = create_node(tmp_path / "entry", monkeypatch)
    configure_mcp(source, endpoint)
    with serving(source) as b, serving(entry) as a:
        publish(source)
        b_card = b.local("Source")
        a_card = a.local("Entry")
        b.pair(a_card)
        a.pair(b_card)
        yield a, b, a_card, b_card, calls


def member(gate):
    auth = gate.app.state.auth_store
    user = auth.create_user(username="synthetic-member", password=PASSWORD, role="operator")
    principal, cookie, _ = auth.login(username=user["username"], password=PASSWORD)
    client = httpx.Client(base_url=gate.url, trust_env=False, headers={"Origin": gate.url}, timeout=15)
    client.cookies.set(auth.cookie_name, cookie)
    return principal, client


def independent(client, **overrides):
    path = "/v1/auth/tokens/authorization"
    offered = client.get(path + "-options").json()
    request = draft(offered, **overrides)
    preview = client.post(path + "-preview", json={**request, "csrf": offered["csrf"]})
    assert preview.status_code == 200, preview.text
    created = client.post(path, json={**request, "confirmation": preview.json()["confirmation"]})
    assert created.status_code == 200, created.text
    return created.json()["token"]


def call(client, token, name, **args):
    # 实际 AI 客户端只配置一个入口和令牌，不携带控制台的会话和 Origin。
    with httpx.Client(base_url=client.base_url, trust_env=False, timeout=15) as ai:
        response = rpc(ai, token, "tools/call", {"name": "gate_" + name, "arguments": args})
    assert response.status_code == 200, response.text
    return response.json()["result"]


def resources(gate):
    response = gate.client.get("/v1/access/resources")
    return [resource for resource in response.json()["resources"] if resource.get("origin_node_id")]


def test_two_gates_local_user_and_independent_token_can_invoke_only_shared_tools(pair, monkeypatch):
    a, b, ac, bc, calls = pair
    assert a.sync(bc, 0)["services"] == []
    assert len(b.view()["services"]) == 1
    assert {item["access"] for item in b.view()["services"][0]["tools"]} == {"read", "write"}
    b.edit("share", node_id=ac["node_id"], shares=[{"server_id": "demo", "mode": "read"}])
    # 共享变化的通知只会触发入口重新拉取。无需用户逐个触发同步或再次登录。
    deadline = time.monotonic() + 8
    while not a.app.state.node_links.remote_servers() and time.monotonic() < deadline:
        time.sleep(0.05)
    assert a.view()["services"] == []
    [remote] = resources(a)
    assert remote["origin_node_id"] == bc["node_id"] and remote["origin_server_id"] == "demo"
    assert remote["classification"] == "read" and remote["classification_status"] == "published"
    assert "127.0.0.1" not in json.dumps(remote)
    actor, client = member(a)
    server_id = remote["server_id"]
    with client:
        assert len(b.app.state.auth_store.list_users()) == 1
        assert client.get("/v1/node-links").status_code == 403
        assert not a.app.state.node_links.remote_servers(actor)
        assert client.get("/v1/me/mcp-servers?origin=remote").json()["total"] == 0
        grant = {"subject_type": "user", "subject_id": actor.id, "server_id": server_id, "permission_type_code": "read"}
        assert a.client.put("/v1/access/grants", json={**grant, "permission_type_code": "write"}).status_code == 400
        saved = a.client.put("/v1/access/grants", json=grant)
        assert saved.status_code == 200, saved.text
        assert a.app.state.node_links.remote_servers(actor)[0].tool_count == 1
        status = a.client.get("/v1/mcp/servers/" + server_id).json()
        assert status["max_access"] == "read" and status["allowed_actions"] == []
        detail = client.get("/v1/tools/" + remote["tool_id"]).json()
        assert detail["metadata"]["origin_node_id"] == bc["node_id"]
        assert "origin_binding" not in detail["metadata"] and "origin_revision" not in detail["metadata"]
        assert client.get("/v1/me/mcp-servers?origin=remote").json()["servers"][0]["origin_node_name"] == "Source"
        assert client.get("/v1/me/mcp-servers?origin=local").json()["total"] == 0
        auth = a.app.state.auth_store
        legacy = auth.create_api_token(principal=actor, name="Legacy", scopes=["tools.read", "tools.invoke"])
        assert call(client, legacy["token"], "catalog_search", origin_node_id=bc["node_id"])["structuredContent"]["tools"] == []
        [candidate] = client.get("/v1/auth/tokens/authorization-options").json()["tools"]
        assert candidate["origin_node_id"] == bc["node_id"]
        token = independent(client, tool_ids=[candidate["id"]])
        [tool] = call(client, token, "catalog_search", origin_node_id=bc["node_id"])["structuredContent"]["tools"]
        assert tool["origin_node_name"] == "Source"
        assert call(client, token, "catalog_search", origin_node_id=ac["node_id"])["structuredContent"]["tools"] == []
        assert call(client, token, "instance_list")["structuredContent"]["instances"][0]["origin_node_id"] == bc["node_id"]
        described = call(client, token, "tool_describe", tool_ref=tool["tool_ref"])["structuredContent"]
        assert described["origin_server_id"] == "demo"
        args = {"tool_ref": tool["tool_ref"], "schema_revision": described["schema_revision"],
                "arguments": {"key": "synthetic-input"}}
        result = call(client, token, "tool_invoke", **args)
        assert "Synthetic reply" in str(result), result
        assert calls == [("read", args["arguments"], None, None)]
        entry = a.app.state.database.query_one("SELECT * FROM invocation_audits WHERE tool_id=?", (tool["tool_ref"],))
        source = b.app.state.database.query_one("SELECT * FROM invocation_audits WHERE auth_type='node'")
        assert entry["correlation_id"] == source["correlation_id"]
        assert json.loads(source["payload_json"])["caller_user_id"] == actor.id
        assert "synthetic-input" not in source["payload_json"] + entry["payload_json"]
        with monkeypatch.context() as patch:
            # 模拟变更通知尚未送达，即使入口还保留旧目录，提供方也须拒绝调用。
            patch.setattr(b.app.state.node_links, "_schedule", lambda *_: None)
            b.edit("share", node_id=ac["node_id"], shares=[])
        assert a.app.state.node_links.remote_servers()
        assert call(client, token, "tool_invoke", **args)["isError"]
        assert len(calls) == 1
        a.sync(bc, 0)
        assert not resources(a)
        b.edit("share", node_id=ac["node_id"], shares=[{"server_id": "demo", "mode": "read"}])
        a.sync(bc)
        assert resources(a)[0]["server_id"] != server_id
        assert client.get("/v1/me/mcp-servers?origin=remote").json()["total"] == 0


def test_management_preview_identity_restart_and_replay(tmp_path, monkeypatch):
    app = create_node(tmp_path, monkeypatch)
    with serving(app) as gate:
        store = NodeLinkStore(app.state.database, tmp_path)
        assert store.load() == (0, None, None) and not store.key_path.exists()
        body = {"action": "local", "expected_revision": 0, "name": "Source", "area": "lab",
                "routes": [{"kind": "lan", "url": gate.url}]}
        client = gate.client
        preview, apply = "/v1/node-links/preview", "/v1/node-links/apply"
        assert client.post(preview, json=body, headers={"Origin": "https://invalid.example"}).status_code == 403
        assert client.post(preview, json={**body, "unexpected": "hidden"}).status_code == 422
        assert client.get("/v1/node-links", headers={"Authorization": "Bearer invalid"}).status_code == 403
        ticket = client.post(preview, json=body).json()["csrf"]
        assert client.post(apply, json={**body, "name": "changed", "csrf": ticket}).status_code == 403
        assert not store.key_path.exists()
        response = client.post(apply, json={**body, "csrf": ticket})
        assert response.status_code == 200, response.text
        assert client.post(apply, json={**body, "csrf": ticket}).status_code == 409
        revision, network, identity = store.load()
        assert revision == 1 and network.local.node_id == identity.node_id == response.json()["local"]["node_id"]
        row = app.state.database.query_one("SELECT * FROM node_link_settings")
        assert identity.private_bytes() not in bytes(row["encrypted_identity"])
        assert not network.discoverable
        assert gate.local("Renamed")["node_id"] == identity.node_id
        store.claim(identity.node_id, "a" * 32)
        with pytest.raises(NodeLinkError, match="node_replayed"):
            NodeLinkStore(app.state.database, tmp_path).claim(identity.node_id, "a" * 32)
        with pytest.raises(NodeLinkError, match="node_identity_invalid"):
            NodeLinkStore(app.state.database, tmp_path / "no-key").load()
        assert not (tmp_path / "no-key" / "node-identity.key").exists()


def test_in_place_upgrade_key_loss_and_auth_disabled_fail_closed(tmp_path, monkeypatch):
    # 先用旧迁移集合创建带业务记录的测试库，升级和重复启动均不得修改旧记录。
    with monkeypatch.context() as patch:
        patch.setattr("lingshu_gate.database.MigrationRunner", lambda connect, steps:
            MigrationRunner(connect, [step for step in steps if step.id != NODE_LINKS_MIGRATION_ID]))
        db = SQLiteDatabase(f"sqlite:///{tmp_path / 'gate.db'}", tmp_path)
        db.execute("""INSERT INTO events(id,type,source,subject_type,subject_id,payload_json,created_at)
                      VALUES ('before-upgrade','test','test','test','demo','{}','2025-01-01T00:00:00Z')""")
        assert not db.query_one("SELECT 1 FROM sqlite_schema WHERE name='node_link_settings'")
    with serving(create_node(tmp_path, monkeypatch)) as gate:
        assert not gate.view()["local"] and not gate.view()["peers"]
        assert not (tmp_path / "node-identity.key").exists()
        local = gate.local("Entry")
        event = db.query_one("SELECT * FROM events WHERE type='gate.node_link.local'")
        actor = gate.app.state.auth_store.list_users()[0]
        assert json.loads(event["payload_json"]) == {"actor_id": actor["id"], "revision": 1}
        assert event["subject_id"] == local["node_id"]
    with serving(create_node(tmp_path, monkeypatch, auth_enabled=False)) as gate:
        assert gate.client.get("/v1/node-links").status_code == 403
        assert gate.client.post(EXCHANGE_PATH, content=b"").status_code == 403
        assert not gate.app.state.node_links.remote_servers()
    key = tmp_path / "node-identity.key"
    key.write_bytes(b"invalid-test-key")
    with serving(create_node(tmp_path, monkeypatch)) as gate:
        response = gate.client.get("/v1/node-links")
        assert response.status_code == 409 and response.json()["detail"]["code"] == "node_identity_invalid"
        assert gate.client.get("/v1/tools").status_code == 200
        assert key.read_bytes() == b"invalid-test-key" and db.query_one("SELECT 1 FROM events WHERE id='before-upgrade'")
        assert len(db.query_all("SELECT * FROM schema_migrations WHERE id=?", (NODE_LINKS_MIGRATION_ID,))) == 1


def test_ineligible_personal_credentials_and_managed_accounts_hidden(tmp_path, monkeypatch, downstream):
    app = create_node(tmp_path, monkeypatch)
    configure_mcp(app, downstream[0], "personal", user_credentials=[
        {"id": "account", "name": "Account", "injection": {"name": "X-Example-Account"}}])
    configure_mcp(app, downstream[0], "demo")
    with serving(app) as gate:
        publish(app, "personal")
        publish(app, "demo")
        assert [item["server_id"] for item in gate.view()["services"]] == ["demo"]
        store = app.state.access_store.business_credentials.store
        monkeypatch.setattr(store, "is_managed_server", lambda server: server == "demo")
        assert gate.view()["services"] == []
        identity = NodeIdentity.generate()
        gate.local("Entry")
        gate.pair({"node_id": identity.node_id, "public_key": identity.public_key, "name": "Other", "area": "lab",
                   "routes": [{"kind": "lan", "url": "http://127.0.0.1:8000"}]}, enabled=False)
        for server in ("personal", "demo", "builtin"):
            result = gate.client.post("/v1/node-links/preview", json={"action": "share", "node_id": identity.node_id,
                "expected_revision": gate.view()["revision"], "shares": [{"server_id": server, "mode": "read"}]})
            assert result.status_code == 409 and result.json()["detail"]["code"] == "node_share_invalid"


def test_share_preview_uses_only_selected_indexes_and_rejects_oversized_union(pair, monkeypatch):
    _, b, ac, _, _ = pair
    links = b.app.state.node_links
    peer = links.store.load()[1].peers[ac["node_id"]]

    def reject_scan(*args, **kwargs):
        raise AssertionError("preview or sync copied unrelated definitions")

    monkeypatch.setattr(links.registry, "list_definitions", reject_scan)
    selected = Share(server_id="demo", mode="selected", tool_ids=["mcp.demo.read"])
    shares = links.exports.bind([], [selected])
    [service] = links.exports.catalog(peer.model_copy(update={"shares": shares}), private=True)
    assert [tool["id"] for tool in service["tools"]] == selected.tool_ids
    other = Share(server_id="other", mode="selected", tool_ids=[f"mcp.other.note{i}" for i in range(5000)])
    with pytest.raises(NodeLinkError, match="node_frame_too_large"):
        links.exports.bind(shares, [selected, other])
    assert links.exports.bind(shares, []) == []


def test_late_catalog_cannot_restore_a_disabled_peer(pair, monkeypatch):
    a, b, ac, bc, _ = pair
    b.edit("share", node_id=ac["node_id"], shares=[{"server_id": "demo", "mode": "read"}])
    a.sync(bc)
    links = a.app.state.node_links
    received, resume = threading.Event(), threading.Event()
    original = links._link.exchange

    def delayed(*args, **kwargs):
        result = original(*args, **kwargs)
        received.set()
        assert resume.wait(10)
        return result

    monkeypatch.setattr(links._link, "exchange", delayed)
    with ThreadPoolExecutor(max_workers=1) as pool:
        sync = pool.submit(a.edit, "sync", node_id=bc["node_id"])
        try:
            assert received.wait(8)
            a.pair(bc, enabled=False)
        finally:
            resume.set()
        sync.result(timeout=12)
    assert a.view()["peers"][0]["status"] == "disabled"
    assert not links.remote_servers() and not resources(a)


def test_both_nodes_restart_and_change_address_preserves_user_grant_and_token(tmp_path, monkeypatch, downstream):
    endpoint, calls = downstream
    source = create_node(tmp_path / "source", monkeypatch)
    configure_mcp(source, endpoint)
    with serving(source) as b, serving(create_node(tmp_path / "entry", monkeypatch)) as a:
        publish(source)
        ac, bc = a.local("Entry"), b.local("Source")
        b.pair(ac)
        a.pair(bc)
        share = {"server_id": "demo", "mode": "selected", "tool_ids": ["mcp.demo.read"]}
        b.edit("share", node_id=ac["node_id"], shares=[share])
        a.sync(bc)
        [remote] = resources(a)
        actor, client = member(a)
        with client:
            grant = {"subject_type": "user", "subject_id": actor.id, "server_id": remote["server_id"],
                     "permission_type_code": "read"}
            a.client.put("/v1/access/grants", json=grant).raise_for_status()
            token = independent(client, tool_ids=[remote["tool_id"]])
            [tool] = call(client, token, "catalog_search")["structuredContent"]["tools"]

    # 两边释放旧运行时和连接池，重建应用并更新回环端口，不再创建用户、发布或授权。
    with serving(create_node(tmp_path / "source", monkeypatch)) as b, serving(create_node(tmp_path / "entry", monkeypatch)) as a:
        assert b.view()["local"] == bc and a.view()["local"] == ac
        assert not b.view()["peers"][0]["inactive_shares"]
        b.pair(a.local("Entry"))
        a.pair(b.local("Source"))
        a.sync(bc)
        [resumed] = resources(a)
        assert resumed["server_id"] == remote["server_id"]
        [listed] = call(a.client, token, "catalog_search")["structuredContent"]["tools"]
        assert listed["tool_ref"] == tool["tool_ref"]
        result = call(a.client, token, "tool_invoke", tool_ref=tool["tool_ref"],
                      schema_revision=tool["schema_revision"], arguments={})
        assert "Synthetic reply" in str(result)
        assert calls == [("read", {}, None, None)]


def test_three_nodes_same_service_names_parallel_calls_no_transitive_trust(pair, tmp_path, monkeypatch, downstream):
    a, b, ac, bc, calls = pair
    c_app = create_node(tmp_path / "third", monkeypatch)
    configure_mcp(c_app, downstream[0])
    with serving(c_app) as c:
        publish(c_app)
        cc = c.local("Third", discoverable=True)
        c.pair(ac)
        a.pair(cc)
        for provider in (b, c):
            provider.edit("share", node_id=ac["node_id"], shares=[{"server_id": "demo", "mode": "read"}])
        a.sync(bc)
        a.sync(cc)
        # C 允许被推荐，B 默认没有开启。推荐本身不添加任何连接或转授任何服务。
        assert b.sync(ac, 0)["suggestions"] == [cc]
        assert not c.sync(ac, 0)["suggestions"]
        assert len(b.view()["peers"]) == 1
        servers = resources(a)
        assert len({item["server_id"] for item in servers}) == 2
        assert {item["origin_server_id"] for item in servers} == {"demo"}
        assert not a.view()["services"]
        actor, client = member(a)
        with client:
            for item in servers:
                a.app.state.access_store.save_grant(subject_type="user", subject_id=actor.id, server_id=item["server_id"],
                    permission_type_code="read", created_by=actor.id)
            token = independent(client, server_policies=[
                {"server_id": item["server_id"], "mode": "continuous", "access": "read"} for item in servers])
            tools = call(client, token, "catalog_search")["structuredContent"]["tools"]
            assert {tool["origin_node_id"] for tool in tools} == {bc["node_id"], cc["node_id"]}
            rendezvous = threading.Barrier(2, timeout=8)

            def simultaneous(original):
                def invoke(*args):
                    rendezvous.wait()
                    return original(*args)
                return invoke

            # 两台提供方都必须先收到业务请求才能返回，串行执行无法通过此验证。
            with monkeypatch.context() as patch:
                for provider in (b, c):
                    exports = provider.app.state.node_links.exports
                    patch.setattr(exports, "invoke", simultaneous(exports.invoke))
                with ThreadPoolExecutor(max_workers=2) as pool:
                    tasks = [pool.submit(call, client, token, "tool_invoke", tool_ref=tool["tool_ref"],
                        schema_revision=tool["schema_revision"], arguments={"key": tool["origin_node_name"]}) for tool in tools]
                    for task in tasks:
                        result = task.result(timeout=16)
                        assert "Synthetic reply" in str(result), result
            assert {item[1]["key"] for item in calls} == {"Source", "Third"}
            a.pair(bc, enabled=False)
            assert [item["origin_node_id"] for item in resources(a)] == [cc["node_id"]]
            a.pair(bc)
            a.sync(bc)
            assert {item["server_id"] for item in resources(a)} == {item["server_id"] for item in servers}
            a.edit("remove", node_id=bc["node_id"])
            a.pair(bc)
            a.sync(bc)
            assert [tool["origin_node_id"] for tool in call(client, token, "catalog_search")["structuredContent"]["tools"]] == [cc["node_id"]]


def test_selected_tools_recheck_source_policy_reclassification_and_local_revocation(pair):
    a, b, ac, bc, calls = pair
    rule = {"server_id": "demo", "mode": "selected", "tool_ids": ["mcp.demo.write"]}
    b.edit("share", node_id=ac["node_id"], shares=[rule])
    a.sync(bc)
    [resource] = resources(a)
    assert resource["classification"] == "write"
    key, ref = resource["server_id"], resource["tool_id"]
    actor, client = member(a)
    with client:
        grant = {"subject_type": "user", "subject_id": actor.id, "server_id": key, "permission_type_code": "write"}
        response = a.client.put("/v1/access/grants", json=grant)
        assert response.status_code == 200
        token = independent(client, tool_ids=[ref], scopes=["tools.read", "tools.invoke"])
        [tool] = call(client, token, "catalog_search")["structuredContent"]["tools"]
        kwargs = {"tool_ref": ref, "schema_revision": tool["schema_revision"]}
        b.app.state.access_store.argument_policies.save("mcp.demo.write", PolicyWrite(
            enabled=True, expected_revision=0, rules=[{"id": "match", "pointer": "/key", "operator": "equals", "value": "ok"}]),
            actor_id="synthetic-admin", authorize=lambda conn: None, observability=b.app.state.observability_store)
        assert call(client, token, "tool_invoke", **kwargs, arguments={"key": "no"})["isError"]
        assert not calls
        a.sync(bc)
        assert "Synthetic reply" in str(call(client, token, "tool_invoke", **kwargs, arguments={"key": "ok"}))
        assert len(calls) == 1
        a.client.put("/v1/access/grants", json={**grant, "permission_type_code": "none"}).raise_for_status()
        assert not call(client, token, "catalog_search")["structuredContent"]["tools"]
        a.client.put("/v1/access/grants", json=grant).raise_for_status()
        with pytest.raises(ValueError, match="source node"):
            a.app.state.access_store.set_classification(server_id=key, tool_id=ref, access="read",
                destructive=False, idempotent=True, reviewer_id=actor.id)
        publish(b.app)
        assert call(client, token, "tool_invoke", **kwargs, arguments={"key": "ok"})["isError"]
        assert len(calls) == 1
        a.sync(bc, 0)
        assert not resources(a)
        state = b.view()
        assert state["peers"][0]["inactive_shares"] == ["demo"]
        # 调整线路限制不能同时确认新审核结果。
        response = b.client.post("/v1/node-links/preview", json={"action": "share", "node_id": ac["node_id"],
            "expected_revision": state["revision"], "shares": [{**rule, "private_only": False}]})
        assert response.status_code == 409 and response.json()["detail"]["code"] == "node_share_changed"


def test_read_only_ceiling_applies_to_account_token_and_oauth(pair):
    a, b, ac, bc, calls = pair
    b.edit("share", node_id=ac["node_id"], shares=[{"server_id": "demo", "mode": "read"}])
    a.sync(bc)
    [resource] = resources(a)
    sid = resource["server_id"]
    actor, client = member(a)
    with client:
        state = a.app.state
        role = next(item for item in state.access_store.list_roles() if item["code"] == "operator")
        state.access_store.save_grant(subject_type="role", subject_id=role["id"], server_id=sid,
                                     permission_type_code="read", created_by=actor.id)
        offered = client.get("/v1/auth/tokens/authorization-options").json()
        policy = {"server_id": sid, "mode": "continuous", "access": "write"}
        request = draft(offered, server_policies=[policy])
        denied = client.post("/v1/auth/tokens/authorization-preview", json={**request, "csrf": offered["csrf"]})
        assert denied.status_code in {400, 409, 422} and "server_scope_exceeds_node_share" in denied.text, denied.text
        oauth = state.oauth_server
        oauth.candidate_catalog.synchronize()
        scopes = ["tools.read", "tools.invoke"]
        grant = {"target_revision": 0, "scopes": scopes}
        config = {"resources_json": '["business"]', "scopes_json": json.dumps(scopes)}
        with state.database.session() as conn:
            with pytest.raises(OAuthError, match="server_scope_exceeds_node_share"):
                oauth._scope_policies(conn, actor, grant, config, [policy], {})
            allowed = oauth._scope_policies(conn, actor, grant, config, [{**policy, "access": "read"}], {})
            assert allowed[0]["server_id"] == sid
            for view in ("groups", "tools"):
                result = oauth.candidate_catalog.page(conn, actor, set(scopes), query="", server_id=sid, access="",
                    view=view, after="", limit=20, grant_scopes=set(scopes))
                assert result["items"][0]["origin_node_id"] == bc["node_id"]
                assert result["items"][0]["max_access"] == "read"
        # 使用 Gate 自身的授权码与 PKCE 流程签发业务 OAuth 令牌，调用时仍只连接入口。
        _, consent, _ = state.auth_store.login(username=actor.username, password=PASSWORD, purpose="oauth_consent")
        gate = {"server": oauth, "principals": {actor.username: actor}, "oauth_sessions": {actor.username: consent}}
        oauth_client, secret = enable(gate)
        code = issue_code(gate, oauth_client, user=actor.username, tools=[resource["tool_id"]])
        bearer = exchange(oauth, oauth_client, secret, code)["access_token"]
        [tool] = call(client, bearer, "catalog_search")["structuredContent"]["tools"]
        assert tool["origin_node_id"] == bc["node_id"]
        result = call(client, bearer, "tool_invoke", tool_ref=tool["tool_ref"],
                      schema_revision=tool["schema_revision"], arguments={})
        assert "Synthetic reply" in str(result)
        assert calls == [("read", {}, None, None)]
        b.edit("share", node_id=ac["node_id"], shares=[])
        a.sync(bc, 0)
        with httpx.Client(base_url=a.url, trust_env=False, timeout=15) as ai:
            revoked = rpc(ai, bearer, "tools/call", {"name": "gate_catalog_search", "arguments": {}})
            assert revoked.status_code in {401, 403} or not revoked.json()["result"]["structuredContent"]["tools"]


def test_revoke_while_queued_on_provider_blocks_final_dispatch(pair, monkeypatch):
    a, b, ac, bc, calls = pair
    b.edit("share", node_id=ac["node_id"], shares=[{"server_id": "demo", "mode": "write"}])
    a.sync(bc)
    write = next(item for item in resources(a) if item["classification"] == "write")
    token = independent(a.client, tool_ids=[write["tool_id"]], scopes=["tools.read", "tools.invoke"])
    [tool] = call(a.client, token, "catalog_search", origin_node_id=bc["node_id"])["structuredContent"]["tools"]
    assert tool["tool_ref"] == write["tool_id"]
    waiting, proceed = threading.Event(), threading.Event()
    runtime = b.app.state.mcp_runtime
    original = runtime.invoke_mcp_tool_for_user

    def delayed(*args, **kwargs):
        waiting.set()
        assert proceed.wait(10)
        return original(*args, **kwargs)

    monkeypatch.setattr(runtime, "invoke_mcp_tool_for_user", delayed)
    with ThreadPoolExecutor(max_workers=1) as pool:
        result = pool.submit(call, a.client, token, "tool_invoke", tool_ref=tool["tool_ref"],
                             schema_revision=tool["schema_revision"], arguments={})
        try:
            assert waiting.wait(8)
            b.edit("share", node_id=ac["node_id"], shares=[])
        finally:
            proceed.set()
        assert result.result(timeout=12)["isError"]
    assert not calls
    row = b.app.state.database.query_one("SELECT outcome,decision FROM invocation_audits WHERE auth_type='node'")
    assert row["outcome"] == "not_invoked" and row["decision"] == "deny"


def test_provider_validation_saturation_is_not_a_permission_error(pair, monkeypatch):
    a, b, ac, bc, calls = pair
    b.edit("share", node_id=ac["node_id"], shares=[{"server_id": "demo", "mode": "read"}])
    a.sync(bc)
    [resource] = resources(a)
    token = independent(a.client, tool_ids=[resource["tool_id"]])
    [tool] = call(a.client, token, "catalog_search", origin_node_id=bc["node_id"])["structuredContent"]["tools"]

    def busy(*args):
        raise ToolExecutionError("catalog_validation_busy", "synthetic-private-detail")

    monkeypatch.setattr("lingshu_gate.application.node_exports.validate_arguments", busy)
    result = call(a.client, token, "tool_invoke", tool_ref=tool["tool_ref"],
                  schema_revision=tool["schema_revision"], arguments={})
    assert result["structuredContent"]["error"]["code"] == "node_busy"
    assert "synthetic-private-detail" not in str(result) and not calls
    assert a.view()["peers"][0]["status"] == "online"
    row = b.app.state.database.query_one("SELECT outcome,reason FROM invocation_audits WHERE auth_type='node'")
    assert row["outcome"] == "not_invoked" and row["reason"] == "node validation busy"


def test_direct_discovery_login_is_independent_and_source_offline_is_recoverable(pair):
    a, b, ac, bc, calls = pair
    b.edit("share", node_id=ac["node_id"], shares=[{"server_id": "demo", "mode": "read"}])
    a.sync(bc)
    [remote] = resources(a)
    client = a.client
    token = independent(client, tool_ids=[remote["tool_id"]])
    token_id = a.app.state.auth_store.list_api_tokens()[0]["id"]
    path = f"/v1/auth/authorizations/api/{token_id}/discovery"
    offered = client.get(path).json()
    body = {"expected_revision": offered["discovery_revision"], "tool_discovery_mode": "direct", "csrf": offered["csrf"]}
    confirm = client.post(path + "-preview", json=body)
    confirm.raise_for_status()
    client.post(path, json={**body, "csrf": confirm.json()["csrf"]}).raise_for_status()
    with httpx.Client(base_url=a.url, trust_env=False, timeout=15) as ai:
        def listed():
            return [tool for tool in rpc(ai, token).json()["result"]["tools"] if tool["name"].startswith("mcp__")]

        [tool] = listed()
        assert "Source / demo" in tool["title"] and tool["annotations"]["readOnlyHint"]
        assert not tool["annotations"]["idempotentHint"]
        b.pair(ac, enabled=False)
        failed = a.edit("sync", node_id=bc["node_id"])
        assert failed["peers"][0]["status"] == "offline"
        assert not listed()
        b.pair(ac)
        a.sync(bc)
        assert listed() == [tool]
        reply = rpc(ai, token, "tools/call", {"name": tool["name"], "arguments": {}})
        assert "Synthetic reply" in reply.text, reply.text
        assert len(calls) == 1


def test_private_route_filter_preserves_only_the_same_published_token_snapshot(pair, monkeypatch):
    a, b, ac, bc, calls = pair
    b.edit("share", node_id=ac["node_id"], shares=[{"server_id": "demo", "mode": "read"}])
    a.sync(bc)
    [remote] = resources(a)
    token = independent(a.client, tool_ids=[remote["tool_id"]])

    def listed():
        return call(a.client, token, "catalog_search", origin_node_id=bc["node_id"])["structuredContent"]["tools"]

    [tool] = listed()
    kwargs = {"tool_ref": tool["tool_ref"], "schema_revision": tool["schema_revision"], "arguments": {}}
    exports = b.app.state.node_links.exports
    catalog = exports.catalog
    # 模拟只剩公网线路时提供方返回受限目录。入口需要实际移除引用，不能使用过期缓存。
    with monkeypatch.context() as patch:
        patch.setattr(exports, "catalog", lambda peer, *, private: catalog(peer, private=False))
        a.sync(bc, 0)
        a.app.state.tool_catalog.synchronize()
        assert not listed()
        assert call(a.client, token, "tool_invoke", **kwargs)["isError"] and not calls
    a.sync(bc)
    assert listed() == [tool]
    assert "Synthetic reply" in str(call(a.client, token, "tool_invoke", **kwargs))
    # 同一个实例重新审核后发布也必须使指定工具的旧授权失效。
    publish(b.app)
    a.sync(bc)
    assert resources(a)[0]["server_id"] == remote["server_id"]
    assert not listed()
    assert call(a.client, token, "tool_invoke", **kwargs)["isError"] and len(calls) == 1


def test_exchange_boundary_bindings_replay_and_private_routes(pair):
    a, b, ac, bc, _ = pair
    b.edit("share", node_id=ac["node_id"], shares=[{"server_id": "demo", "mode": "read"}])
    identity = a.app.state.node_links.store.load()[2]
    public = bc["public_key"]
    media = {"Content-Type": "application/octet-stream"}
    with httpx.Client(base_url=b.url, trust_env=False, timeout=15, headers=media) as wire:
        def request(key, route=0, sender=identity):
            return _seal(sender, public, key * 32, {"op": "catalog"}, route=route)

        def decode(key, reply):
            assert reply.status_code == 200
            return _open(identity, public, reply.content, reply_to=key * 32)[1]

        assert wire.post(EXCHANGE_PATH, content=request("1", sender=NodeIdentity.generate())).status_code == 403
        assert wire.post(EXCHANGE_PATH, content=request("2"), headers={"Cookie": "other=ignored"}).status_code == 403
        assert wire.post(EXCHANGE_PATH, content=request("2"), headers={"Authorization": "Bearer ignored"}).status_code == 403
        initial = request("2")
        assert len(decode("2", wire.post(EXCHANGE_PATH, content=initial))["services"]) == 1
        assert wire.post(EXCHANGE_PATH, content=initial).status_code == 403
        forwarded = wire.post(EXCHANGE_PATH, content=request("3"), headers={"X-Forwarded-For": "127.0.0.1"})
        assert decode("3", forwarded) == {"error": "node_share_denied"}
        assert decode("4", wire.post(EXCHANGE_PATH, content=request("4", route=2))) == {"error": "node_share_denied"}
        b.edit("peer", card=ac, enabled=True, allow_public=True, allow_relay=False)
        assert not decode("5", wire.post(EXCHANGE_PATH, content=request("5", route=2)))["services"]
        b.edit("share", node_id=ac["node_id"], shares=[{"server_id": "demo", "mode": "read", "private_only": False}])
        assert len(decode("6", wire.post(EXCHANGE_PATH, content=request("6", route=2)))["services"]) == 1
        assert decode("7", wire.post(EXCHANGE_PATH, content=request("7", route=3))) == {"error": "node_share_denied"}
        assert wire.post(EXCHANGE_PATH, content=b"0" * (1024 * 1024 + 1)).status_code == 413


def test_approval_bound_to_reviewed_tool_and_provider_identity(pair):
    a, b, ac, bc, _ = pair
    body = {"action": "share", "expected_revision": b.view()["revision"], "node_id": ac["node_id"],
            "shares": [{"server_id": "demo", "mode": "selected", "tool_ids": ["mcp.demo.read"]}]}
    ticket = b.client.post("/v1/node-links/preview", json=body).json()["csrf"]
    publish(b.app)
    assert b.client.post("/v1/node-links/apply", json={**body, "csrf": ticket}).status_code == 403
    assert not b.view()["peers"][0]["shares"]
    b.edit("share", node_id=ac["node_id"], shares=[{"server_id": "demo", "mode": "read"}])
    a.sync(bc)
    [remote] = resources(a)
    # 不能将同一远程资源再分享给其他节点，也不能冒充来源端重新批准。
    forbidden = {**body, "node_id": bc["node_id"], "expected_revision": a.view()["revision"],
                 "shares": [{"server_id": remote["server_id"], "mode": "write"}]}
    assert a.client.post("/v1/node-links/preview", json=forbidden).status_code == 409
    b.app.state.database.execute("UPDATE gate_mcp_authorization_identities SET binding='new-instance' WHERE server_id='demo'")
    a.sync(bc, 0)
    assert not resources(a)
    state = b.view()
    assert state["peers"][0]["inactive_shares"] == ["demo"]
    changed = {**body, "expected_revision": state["revision"], "shares": [{"server_id": "demo", "mode": "write"}]}
    assert b.client.post("/v1/node-links/preview", json=changed).status_code == 409
    b.edit("share", node_id=ac["node_id"], shares=[])
    assert not b.edit("share", node_id=ac["node_id"], shares=body["shares"])["peers"][0]["inactive_shares"]
    a.sync(bc)
    assert resources(a)[0]["server_id"] != remote["server_id"]
