"""用独立的临时 SQLite、真实 Console 会话和 MCP 请求验证 Skill 分发边界。"""
from __future__ import annotations

import base64
import io
import json
import zipfile
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from lingshu_gate.application.skills import SkillLibrary
from lingshu_gate.authorization_discovery import register_authorization_discovery_routes
from lingshu_gate.interfaces.control_api.personal_library_routes import register_personal_library_routes
from lingshu_gate.mcp_gateway import GATEWAY_INSTRUCTIONS, register_mcp_gateway_route
from lingshu_gate.observability_store import ObservabilityStore
from lingshu_gate.result_budget import META_KEY
from lingshu_gate.skill_archives import parse_skill_archive
from lingshu_gate.skill_mcp import READ, SEARCH, authorized_catalog
from lingshu_gate.tool_catalog import ToolCatalog
from test_authorization_discovery import gate as gate
from test_authorization_discovery import ISSUER, legacy, rpc, set_mode
from test_external_oauth_http import PASSWORD, oauth_http as oauth_http
from test_oauth_live_scope import initial
from test_tool_preferences import update

ORIGIN = {"Origin": ISSUER}


@pytest.fixture
def client(gate):
    app = gate["app"]
    for user in ("alice", "bob"):
        gate["access"].set_user_roles(gate["users"][user]["id"], ["operator"])
    library = SkillLibrary(gate["db"], ObservabilityStore(gate["db"]))
    register_authorization_discovery_routes(app, gate["auth"], gate["access"], ObservabilityStore(gate["db"]))
    register_personal_library_routes(app, gate["auth"], gate["access"], library)
    register_mcp_gateway_route(app, gate["settings"], gate["registry"], gate["access"],
                               gate["auth"].authenticate_mcp_request,
                               catalog=ToolCatalog(gate["registry"], gate["access"]))
    with TestClient(app, base_url=ISSUER) as browser:
        browser.cookies.set(gate["auth"].cookie_name, gate["sessions"]["alice"])
        yield browser


def entry(text="private-procedure", name="release-kit", description="Check the release bundle"):
    return f"---\nname: {name}\ndescription: {description}\n---\n{text}".encode()


def pack(files):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        for path, data in files.items():
            archive.writestr(path, data)
    return stream.getvalue()


def ticket(client, change=None):
    issued = client.post("/v1/skills/csrf", headers=ORIGIN, json=change)
    assert issued.status_code == 200, issued.text
    return {**ORIGIN, "X-Gate-CSRF": issued.json()["csrf"]}


def send(client, files, headers=None):
    return client.post("/v1/skills/upload", headers=headers or ticket(client),
                       files=[("files", (path, data)) for path, data in files.items()])


def upload(client, data=None, files=None):
    result = send(client, {"skill.zip": pack(files or {"SKILL.md": data or entry()})})
    assert result.status_code == 200, result.text
    return result.json()


def publish(client, item, *, disable=False, revision=None):
    info = client.get("/v1/skills/" + item["id"]).json()
    change = {"skill_id": item["id"], "expected_revision": revision or info["revision"],
              "digest": None if disable else item["digest"]}
    return client.post("/v1/skills/publication", json=change, headers=ticket(client, change))


def selection_path(token, kind="api"):
    return f"/v1/auth/authorizations/{kind}/{token['id']}/skills"


def selection_ticket(client, path, origin=ORIGIN):
    offered = client.get(path)
    assert offered.status_code == 200, offered.text
    issued = client.post(path + "/csrf", headers=origin, json={"selection_revision": offered.json()["selection_revision"]})
    assert issued.status_code == 200, issued.text
    return issued.json()["csrf"]


def grant(client, token, ids, kind="api", csrf=None):
    path = selection_path(token, kind)
    if not csrf:
        csrf = selection_ticket(client, path)
    return client.post(path, headers=ORIGIN, json={"skill_ids": ids, "csrf": csrf})


def test_client_switches_and_readbacks_do_not_allocate_write_tickets(client, gate):
    first, other = legacy(gate), legacy(gate, "Other")
    paths = [selection_path(first), selection_path(other)]
    before = gate["db"].query_all("SELECT token_hash FROM console_csrf_tickets")
    for i in range(36):
        response = client.get(paths[i % 2])
        assert response.status_code == 200 and "csrf" not in response.json()
        assert response.headers["cache-control"] == "no-store"
    assert gate["db"].query_all("SELECT token_hash FROM console_csrf_tickets") == before
    item = upload(client)
    assert publish(client, item).status_code == 200
    for i in range(18):
        assert grant(client, first, [item["id"]] if i % 2 == 0 else []).status_code == 200
        assert client.get(paths[0]).json()["skills"][0]["selected"] is (i % 2 == 0)
    assert gate["db"].query_all("SELECT token_hash FROM console_csrf_tickets") == before


def test_selection_revision_rechecks_origin_client_and_original_snapshot(client, gate):
    first, other = legacy(gate), legacy(gate, "Other")
    path = selection_path(first)
    item = upload(client)
    assert publish(client, item).status_code == 200
    body = {"selection_revision": client.get(path).json()["selection_revision"]}
    assert client.post(path + "/csrf", json=body, headers={"Origin": "https://other.example.test"}).status_code == 403
    assert client.post(selection_path(other) + "/csrf", json=body, headers=ORIGIN).status_code == 409
    assert grant(client, first, [item["id"]]).status_code == 200
    assert client.post(path + "/csrf", json=body, headers=ORIGIN).status_code == 409
    assert client.get(path).json()["skills"][0]["selected"]
    assert not gate["db"].query_all("SELECT 1 FROM console_csrf_tickets WHERE target LIKE 'skills:%'")


def names(client, value):
    return {t["name"] for t in rpc(client, value).json()["result"]["tools"]}


def call(client, value, tool, **arguments):
    response = rpc(client, value, "tools/call", {"name": tool, "arguments": arguments})
    assert response.status_code == 200, response.text
    return response.json()["result"]


def instructions(client, value, *, legacy_handshake=False):
    if legacy_handshake:
        response = client.post("/mcp", headers={"Authorization": "Bearer " + value}, json={
            "jsonrpc": "2.0", "id": 3, "method": "initialize", "params": {"protocolVersion": "2025-11-25",
            "capabilities": {}, "clientInfo": {"name": "synthetic", "version": "1"}}})
    else:
        response = rpc(client, value, "server/discover")
    assert response.status_code == 200, response.text
    return response.json()["result"]["instructions"]


@pytest.mark.parametrize("mode", ["on_demand", "direct"])
def test_explicit_grants_and_both_handshakes(client, gate, mode):
    token, other = legacy(gate), legacy(gate, "Other")
    value = token["token"]
    set_mode(client, "api", token["id"], mode)
    before = names(client, value)
    item = upload(client, files={"SKILL.md": entry(), "references/a.md": b"read-on-demand"})
    key = item["id"]
    assert not {READ, SEARCH} & before
    assert not client.get(selection_path(token)).json()["skills"]
    assert grant(client, token, [key]).status_code == 400
    assert publish(client, item).status_code == 200
    assert names(client, value) == before
    assert instructions(client, value) == GATEWAY_INSTRUCTIONS
    assert grant(client, token, [key]).status_code == 200
    assert names(client, value) == before | {READ, SEARCH}
    for handshake in (True, False):
        catalog = instructions(client, value, legacy_handshake=handshake)
        # 有些客户端延迟加载时只展示首行的前 250 个字符，须在摘要中保留两条入口。
        guide = catalog.splitlines()[0]
        assert len(guide) <= 250 and SEARCH in guide and READ in guide
        assert key in catalog and "Check the release bundle" in catalog and "private-procedure" not in catalog
    assert call(client, value, SEARCH, query="release")["structuredContent"]["skills"][0]["id"] == key
    content = call(client, value, READ, id=key)["structuredContent"]
    assert "private-procedure" in content["text"] and "read-on-demand" not in content["text"]
    assert call(client, value, READ, id=key, path="references/a.md")["isError"]
    ref = {"id": key, "digest": content["digest"]}
    assert call(client, value, READ, **ref, list_files=True)["structuredContent"]["files"][1]["path"] == "references/a.md"
    assert call(client, value, READ, **ref, path="references/a.md")["structuredContent"]["text"] == "read-on-demand"
    assert call(client, value, READ, **ref, path="../SKILL.md")["isError"]
    assert call(client, value, READ, id=key, command="not-allowed")["isError"]
    assert instructions(client, other["token"]) == GATEWAY_INSTRUCTIONS
    assert call(client, other["token"], READ, id=key)["isError"]
    assert grant(client, token, []).status_code == 200
    assert names(client, value) == before
    assert call(client, value, READ, id=key)["isError"]
    audits = gate["db"].query_all("SELECT * FROM invocation_audits WHERE server_id='gate-skills'")
    assert {r["decision"] for r in audits} == {"allow", "deny"}
    assert all("private-procedure" not in str(dict(r)) for r in audits)


def test_reupload_version_rollback_disable_and_stale_confirmations(client, gate):
    token = legacy(gate)
    a = upload(client)
    assert upload(client) == {**a, "created": False}
    assert publish(client, a).status_code == 200
    assert grant(client, token, [a["id"]]).status_code == 200
    stale = selection_ticket(client, selection_path(token))
    b = upload(client, entry("updated-guide"))
    assert a["id"] == b["id"] and b["version"] == 2
    assert publish(client, b, revision=2).status_code == 409
    assert call(client, token["token"], READ, id=b["id"])["structuredContent"]["digest"] == a["digest"]
    assert publish(client, b).status_code == 200
    assert grant(client, token, [], csrf=stale).status_code == 409
    assert call(client, token["token"], READ, id=b["id"], digest=a["digest"])["isError"]
    assert publish(client, a).status_code == 200
    assert len(client.get("/v1/skills/" + a["id"]).json()["versions"]) == 2
    assert publish(client, a, disable=True).status_code == 200
    assert call(client, token["token"], READ, id=a["id"])["isError"]
    assert publish(client, b).status_code == 200
    assert READ not in names(client, token["token"])
    assert not client.get(selection_path(token)).json()["skills"][0]["selected"]


@pytest.mark.parametrize("count", [21, 1024, 1025])
def test_private_scan_report_preserves_positions_and_limits_output(client, gate, count):
    content = (b"plan = root / 'plan.json'\n" + b"open('/private/local-name')\n" * count)
    response = send(client, {"bundle/SKILL.md": entry(), "bundle/scripts/prepare.py": content})
    assert response.status_code == 422
    assert "no-store" in response.headers["cache-control"]
    assert "local-name" not in response.text and "open(" not in response.text
    detail = response.json()["detail"]
    assert len(detail["issues"]) == 20
    assert detail["truncated"] is (count > 1024)
    assert detail["issues"] + detail["additional_issues"] == [
        {"file": "scripts/prepare.py", "line": n + 2, "code": "posix"} for n in range(min(count, 1024))
    ]
    assert not client.get("/v1/skills").json()["skills"]


def test_grant_confirmation_rejects_disable_and_republish_of_same_digest(client, gate):
    token, item = legacy(gate), upload(client)
    assert publish(client, item).status_code == 200
    offered = client.get(selection_path(token)).json()
    pending = selection_ticket(client, selection_path(token))
    assert publish(client, item, disable=True).status_code == 200
    assert publish(client, item).status_code == 200
    current = client.get(selection_path(token)).json()
    assert current["skills"][0]["revision"] > offered["skills"][0]["revision"]
    assert current["skills"][0]["digest"] == offered["skills"][0]["digest"]
    assert grant(client, token, [item["id"]], csrf=pending).status_code == 409
    assert not client.get(selection_path(token)).json()["skills"][0]["selected"]
    assert grant(client, token, [item["id"]]).status_code == 200
    assert "revision" not in call(client, token["token"], SEARCH)["structuredContent"]["skills"][0]


def test_folder_scan_private_files_and_session_boundaries(client, gate):
    token = legacy(gate)
    unsafe = send(client, {"bundle/SKILL.md": entry(), "bundle/scripts/start.sh": b"echo hi\ncat /home/example/x"})
    assert unsafe.status_code == 422 and "/home/example" not in unsafe.text
    assert unsafe.json()["detail"]["issues"][0]["line"] == 2
    assert client.get("/v1/skills").json()["skills"] == []
    assert client.post("/v1/skills/csrf", headers={"Origin": "https://other.example.test"}).status_code == 403
    assert send(client, {"SKILL.md": entry()}, ORIGIN).status_code == 403
    credentials = ticket(client)
    first = send(client, {"bundle/SKILL.md": entry(), "bundle/references/notes.md": b"notes"}, credentials)
    assert first.status_code == 200, first.text
    assert send(client, {"SKILL.md": entry()}, credentials).status_code == 403
    item = first.json()
    path = "/v1/skills/" + item["id"]
    file = path + "/versions/" + item["digest"] + "/file"
    assert len(client.get(file).json()["files"]) == 2
    assert client.get(path, headers={"Authorization": "Bearer " + token["token"]}).status_code == 403
    assert publish(client, item).status_code == 200
    client.cookies.set(gate["auth"].cookie_name, gate["sessions"]["bob"])
    assert client.get(path).status_code == client.get(file).status_code == 404
    assert client.get(selection_path(token)).status_code == 404
    assert upload(client)["id"] != item["id"]
    client.cookies.set(gate["auth"].cookie_name, gate["sessions"]["reader"])
    assert client.get("/v1/skills").status_code == 403


@pytest.mark.parametrize(("enabled", "scopes", "expected"), [
    (False, ["tools.read"], 409),
    (True, ["tools.invoke"], 403),
    (True, ["tools.read"], 409),
])
def test_live_oauth_client_changes_invalidate_skill_confirmation(client, gate, enabled, scopes, expected):
    app, _, oauth, _ = initial(gate)
    item = upload(client)
    assert publish(client, item).status_code == 200
    path = selection_path(oauth, "builtin")
    pending = selection_ticket(client, path)
    assert client.get("/v1/auth/oauth/grants").json()["grants"][0]["skill_read_allowed"]
    gate["server"].update_client(app["id"], app["revision"], enabled=enabled, name=app["name"],
                                 redirects=app["redirect_uris"], scopes=scopes)
    assert grant(client, oauth, [item["id"]], "builtin", pending).status_code == expected
    allowed = enabled and "tools.read" in scopes
    assert client.get("/v1/auth/oauth/grants").json()["grants"][0]["skill_read_allowed"] == allowed
    assert client.get(path).status_code == (200 if allowed else expected)
    assert not gate["db"].query_all("SELECT * FROM skill_grants")


def test_oauth_and_budget_scope(client, gate):
    _, _, oauth, proof = initial(gate)
    item = upload(client, entry("测试" * 2200))
    assert publish(client, item).status_code == 200
    assert grant(client, oauth, [item["id"]], "builtin").status_code == 200
    assert READ in names(client, proof["access_token"])
    assert not call(client, proof["access_token"], READ, id=item["id"])["isError"]
    token = legacy(gate)
    assert READ not in names(client, token["token"])
    assert grant(client, token, [item["id"]]).status_code == 200
    update(client, token, result_budget={"enabled": True, "max_characters": 1024})
    first = call(client, token["token"], READ, id=item["id"])["structuredContent"]
    assert len(json.dumps(first, ensure_ascii=False, separators=(",", ":"))) <= 1024 and first["next_offset"]
    second = call(client, token["token"], READ, id=item["id"], offset=first["next_offset"], digest=first["digest"])
    assert second["structuredContent"]["offset"] == first["next_offset"]
    gate["access"].set_user_roles(gate["users"]["alice"]["id"], ["viewer"])
    assert READ not in names(client, token["token"])
    assert call(client, token["token"], READ, id=item["id"])["isError"]


@pytest.mark.parametrize("mode", ["on_demand", "direct"])
def test_skill_selection_preserves_pins_and_existing_result_handles(client, gate, mode):
    """已经拿到的普通工具结果可以跨 Skill 授权变更继续读，不重新执行原调用。"""
    text = "旧工具的大结果\n" * 480
    calls = []

    def read(arguments):
        calls.append(arguments)
        return {"content": [{"type": "text", "text": text}]}

    registry = gate["registry"]
    registry.register(registry.get_definition("mcp.A.read"), read, replace=True)
    token = legacy(gate)
    update(client, token, tool_discovery_mode=mode, result_budget={"enabled": True, "max_characters": 1024},
           pinned_tools=[{"kind": "tool", "tool_ref": "mcp.A.read"}])
    value = token["token"]
    before = names(client, value)
    tool = next(name for name in before if name.startswith("gate_pinned_") or name == "mcp__A__read")
    result = call(client, value, tool)
    meta = result["_meta"][META_KEY]
    assert meta["applied"] and "gate_result_read" in before
    ref = meta["result_ref"]
    item = upload(client)
    assert publish(client, item).status_code == 200
    assert grant(client, token, [item["id"]]).status_code == 200
    assert names(client, value) == before | {READ, SEARCH}
    assert not call(client, value, READ, id=item["id"])["isError"]
    page = call(client, value, "gate_result_read", result_ref=ref, offset=0, limit=800)["structuredContent"]
    assert page["text"] == text[:page["next_offset"]] and page["has_more"]
    assert grant(client, token, []).status_code == 200
    assert names(client, value) == before
    offset = page["next_offset"]
    page = call(client, value, "gate_result_read", result_ref=ref, offset=offset, limit=800)["structuredContent"]
    assert page["text"] == text[offset:page["next_offset"]] and len(calls) == 1


def test_read_scope_rechecked_after_assignment_and_mcp_has_no_management_surface(client, gate):
    token = legacy(gate)
    item = upload(client)
    assert publish(client, item).status_code == 200
    assert grant(client, token, [item["id"]]).status_code == 200
    assert instructions(client, token["token"]) != GATEWAY_INSTRUCTIONS
    actor = gate["auth"]._principal_from_api_token(token["token"])
    gate["access"].refresh_principal = lambda current: replace(current, scopes=("tools.invoke",))
    assert not authorized_catalog(gate["access"], actor)
    gate["access"].refresh_principal = None
    gate["auth"].update_api_token_scopes(token["id"], principal=gate["principals"]["alice"], scopes=["tools.invoke"])
    assert client.get(selection_path(token)).status_code == 403
    assert instructions(client, token["token"]) == GATEWAY_INSTRUCTIONS
    assert not {READ, SEARCH} & names(client, token["token"])
    assert call(client, token["token"], READ, id=item["id"])["isError"]
    gate["auth"].revoke_api_token(token["id"])
    assert rpc(client, token["token"]).status_code == 401


def test_images_use_base64_and_unavailable_paths_never_expose_other_contents(client, gate):
    token = legacy(gate)
    # 文件签名与字节均可通过 UTF-8 解码时，仍应按二进制附件读取。
    content = b"GIF89a\x01\x00\x01\x00\x00\x00\x00;"
    item = upload(client, files={"SKILL.md": entry(), "assets/empty.gif": content})
    assert publish(client, item).status_code == 200
    assert grant(client, token, [item["id"]]).status_code == 200
    args = {"id": item["id"], "digest": item["digest"], "path": "assets/empty.gif"}
    image = call(client, token["token"], READ, **args)["structuredContent"]
    assert image["encoding"] == "base64" and base64.b64decode(image["text"]) == content
    assert call(client, token["token"], READ, **args, offset=65535)["isError"]


def test_grant_and_publication_confirmations_bind_to_owner_and_request(client, gate):
    token = legacy(gate)
    first = upload(client)
    other = upload(client, entry(name="another"))
    change = {"skill_id": first["id"], "digest": first["digest"], "expected_revision": 1}
    headers = ticket(client, change)
    assert client.post("/v1/skills/publication", json={**change, "digest": other["digest"]},
                       headers=headers).status_code == 403
    assert client.post("/v1/skills/publication", json=change, headers=headers).status_code == 200
    assert client.post("/v1/skills/publication", json=change, headers=headers).status_code == 403
    csrf = selection_ticket(client, selection_path(token))
    assert grant(client, token, [first["id"]], csrf=csrf).status_code == 200
    assert grant(client, token, [], csrf=csrf).status_code == 409
    assert grant(client, token, [first["id"]] * 2).status_code == 400
    assert grant(client, token, [other["id"]]).status_code == 400
    assert client.post(selection_path(token), json={"skill_ids": [], "csrf": csrf}).status_code == 403
    assert len(client.get("/v1/skills").json()["skills"]) == 2
    events = gate["db"].query_all("SELECT type, payload_json FROM events WHERE source='skills'")
    assert len(events) == 4 and all("private-procedure" not in row["payload_json"] for row in events)


def test_long_catalog_retains_last_skill_and_returns_only_matching_files(client, gate):
    library = SkillLibrary(gate["db"], ObservabilityStore(gate["db"]))
    owner = gate["principals"]["alice"].id
    token = legacy(gate)
    ids = []
    for i in range(86):
        description = "Portable reference " + str(i) + " " + "上下文" * 45
        archive = parse_skill_archive(pack({"SKILL.md": entry(name=f"kit-{i:02d}", description=description)}))
        saved = library.upload(owner, archive)
        library.publish(owner, saved["id"], saved["digest"], 1)
        ids.append(saved["id"])
    assert grant(client, token, ids).status_code == 200
    for handshake in (True, False):
        catalog = instructions(client, token["token"], legacy_handshake=handshake)
        assert catalog.index(ids[-1]) > 10_000 and catalog.count('"description"') == 86
        assert description in catalog.splitlines()[-1] and "private-procedure" not in catalog
    page = call(client, token["token"], SEARCH, query="kit-85")["structuredContent"]
    assert [row["id"] for row in page["skills"]] == [ids[-1]]
    assert page["next_offset"] is None
    assert call(client, token["token"], SEARCH, limit=2)["structuredContent"]["next_offset"] == 2
    assert not call(client, token["token"], READ, id=ids[-1])["isError"]


def test_real_application_and_external_business_grant(oauth_http):
    """完整应用走临时环回 HTTP，读技能不能触发下游调用或扩大其他客户端的权限。"""
    env = oauth_http
    auth = env.state.auth_store
    _, session, _ = auth.login(username=env.users["admin"]["username"], password=PASSWORD)
    origin = {"Origin": str(env.client.base_url).rstrip("/")}
    env.client.cookies.set(auth.cookie_name, session)

    def headers(body=None):
        result = env.client.post("/v1/skills/csrf", headers=origin, json=body)
        assert result.status_code == 200, result.text
        return {**origin, "X-Gate-CSRF": result.json()["csrf"]}

    uploaded = env.client.post("/v1/skills/upload", headers=headers(), files={"files": ("SKILL.md", entry())})
    assert uploaded.status_code == 200, uploaded.text
    item = uploaded.json()
    change = {"skill_id": item["id"], "digest": item["digest"], "expected_revision": 1}
    assert env.client.post("/v1/skills/publication", headers=headers(change), json=change).status_code == 200
    path = selection_path(env.grants["admin"], "external")
    csrf = selection_ticket(env.client, path, origin)
    assert env.client.post(path, headers=origin, json={"csrf": csrf, "skill_ids": [item["id"]]}).status_code == 200
    env.client.cookies.clear()
    token = env.token("admin", claims={"scope": "tools.read"})
    assert {READ, SEARCH} <= env.names(token)
    assert not {READ, SEARCH} & env.names(env.token("bob"))
    response = env.rpc("tools/call", token=token, params={"name": READ, "arguments": {"id": item["id"]}})
    assert "private-procedure" in response.json()["result"]["structuredContent"]["text"]
    assert not env.calls


def test_disabled_external_identity_invalidates_pending_skill_grant(oauth_http):
    env = oauth_http
    auth = env.state.auth_store
    _, session, _ = auth.login(username=env.users["admin"]["username"], password=PASSWORD)
    env.client.cookies.set(auth.cookie_name, session)
    path = selection_path(env.grants["admin"], "external")
    pending = selection_ticket(env.client, path, {"Origin": str(env.client.base_url).rstrip("/")})
    link = env.links["admin"]
    env.state.external_connection_store.update_subject_link(link["id"], enabled=False,
                                                            expected_revision=link["revision"])
    assert env.client.get(path).status_code == 409
    result = env.client.post(path, headers={"Origin": str(env.client.base_url).rstrip("/")},
                             json={"csrf": pending, "skill_ids": []})
    assert result.status_code == 409
    assert not env.calls


@pytest.mark.parametrize("mode", ["on_demand", "direct"])
def test_existing_downstream_calls_survive_skill_changes(oauth_http, mode):
    """同一真实 HTTP 客户端沿用旧工具和旧 schema，Skill 操作不应改变下游调用次数、凭据或可见范围。"""
    env = oauth_http
    auth = env.state.auth_store
    actor, session, _ = auth.login(username=env.users["admin"]["username"], password=PASSWORD)
    target = env.grants["admin"]
    if mode == "on_demand":
        auth.database.execute("DELETE FROM authorization_discovery WHERE kind='external' AND authorization_id=?",
                              (target["id"],))
    path = selection_path(target, "external")
    token = env.token("admin")
    library = SkillLibrary(auth.database, ObservabilityStore(auth.database))
    origin = {"Origin": str(env.client.base_url).rstrip("/")}

    def select(ids):
        env.client.cookies.set(auth.cookie_name, session)
        try:
            csrf = selection_ticket(env.client, path, origin)
            saved = env.client.post(path, headers=origin, json={"csrf": csrf, "skill_ids": ids})
            assert saved.status_code == 200, saved.text
        finally:
            env.client.cookies.clear()

    def invoke(name, **arguments):
        response = env.rpc("tools/call", token=token, params={"name": name, "arguments": arguments})
        assert response.status_code == 200, response.text
        return response.json()["result"]

    def tools():
        return env.rpc("tools/list", token=token).json()["result"]["tools"]

    original = tools()
    if mode == "on_demand":
        tool = "gate_tool_invoke"
        metadata = invoke("gate_tool_describe", tool_ref="mcp.A.read")["structuredContent"]
        args = {"tool_ref": "mcp.A.read", "schema_revision": metadata["schema_revision"], "arguments": {}}
    else:
        tool, args = "mcp__A__read", {}

    def check(count, has_skill):
        current = tools()
        assert [item for item in current if item["name"] not in (READ, SEARCH)] == original
        assert {item["name"] for item in current} & {READ, SEARCH} == ({READ, SEARCH} if has_skill else set())
        if mode == "on_demand":
            assert invoke("gate_tool_describe", tool_ref="mcp.A.read")["structuredContent"] == metadata
            assert invoke("gate_tool_invoke", **{**args, "tool_ref": "mcp.A.write"})["isError"]
        else:
            env.assert_denied_without_dispatch(token, "mcp.A.write")
        assert env.calls == ({"mcp.A.read": count - 1} if count > 1 else {})
        received = invoke(tool, **args)
        assert not received.get("isError") and received["content"][0]["text"] == "synthetic call"
        assert env.calls == {"mcp.A.read": count}
        assert env.downstream_credentials[-1] == ("mcp.A.read", "Bearer synthetic-personal-admin")

    check(1, False)
    first = library.upload(actor.id, parse_skill_archive(pack({"SKILL.md": entry()})))
    library.publish(actor.id, first["id"], first["digest"], 1)
    check(2, False)
    select([first["id"]])
    assert "private-procedure" in invoke(READ, id=first["id"])["structuredContent"]["text"]
    check(3, True)
    newer = library.upload(actor.id, parse_skill_archive(pack({"SKILL.md": entry("updated-procedure")})))
    revision = library.detail(actor.id, newer["id"])["revision"]
    library.publish(actor.id, newer["id"], newer["digest"], revision)
    assert "updated-procedure" in invoke(READ, id=first["id"])["structuredContent"]["text"]
    check(4, True)
    select([])
    assert invoke(READ, id=first["id"])["isError"]
    check(5, False)
