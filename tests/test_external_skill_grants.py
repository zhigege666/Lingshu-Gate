"""外部客户端切换、独立读取范围和授权审计。"""

import pytest

from lingshu_gate.application.skills import SkillLibrary
from lingshu_gate.authorization_discovery import register_authorization_discovery_routes
from lingshu_gate.observability_store import ObservabilityStore
from lingshu_gate.skill_archives import parse_skill_archive
from test_external_connection_management import api as api
from test_external_connection_management import draft
from test_skill_delivery import ISSUER, entry, grant, pack, selection_path, selection_ticket

GRANTS = "/v1/auth/external-grants"
TRUST = {
    "enabled": True, "mode": "direct", "endpoint": ISSUER + "/mcp",
    "trusted_issuers": ["https://id.example.test"],
    "issuer_jwks": [["https://id.example.test", "https://id.example.test/jwks"]],
    "resource_mappings": [[ISSUER + "/mcp", ISSUER + "/mcp"]],
    "client_allowlist": ["synthetic-client", "replacement", "other-client"],
}


@pytest.fixture
def external(api):
    client, login, store, access, users, auth, database = api
    auth.external_connections = store
    register_authorization_discovery_routes(client.app, auth, access, ObservabilityStore(database))
    store.save_config(TRUST, 0)
    owner = users["writer"]["id"]
    access.set_user_roles(owner, ["operator"])
    store.create_subject_link({"issuer": TRUST["trusted_issuers"][0], "subject": "writer",
                               "user_id": owner, "enabled": True})
    client.base_url = ISSUER
    login("writer")
    created = client.post(GRANTS, json=draft(enabled=True))
    assert created.status_code == 201, created.text
    return created.json()


@pytest.fixture
def selected(api, external):
    client, _, store, *_ = api
    library = SkillLibrary(store.database, ObservabilityStore(store.database))
    owner = external["user_id"]
    skill = library.upload(owner, parse_skill_archive(pack({"SKILL.md": entry()})))
    library.publish(owner, skill["id"], skill["digest"], 1)
    saved = grant(client, external, [skill["id"]], kind="external")
    assert saved.status_code == 200, saved.text
    return skill["id"]


def test_client_change_clears_only_its_skills_and_preserves_ordinary_edits(api, external, selected):
    client, _, store, *_ = api
    events = ObservabilityStore(store.database)
    path = f"{GRANTS}/{external['id']}"
    skills = selection_path(external, "external")
    other = client.post(GRANTS, json=draft(enabled=True, client_id="other-client")).json()
    assert grant(client, other, [selected], kind="external").status_code == 200

    edited = client.patch(path, json=draft(enabled=True, rate_per_minute=10, expected_revision=1))
    assert edited.status_code == 200, edited.text
    replacement = draft(enabled=True, client_id="replacement", expected_revision=2)
    assert client.patch(path, json={**replacement, "expected_revision": 1}).status_code == 409
    assert client.get(skills).json()["skills"][0]["selected"] is True
    assert client.get(skills).json()["external_client_id"] == external["client_id"]
    old_ticket = selection_ticket(client, skills)
    changed = client.patch(path, json=replacement)
    assert changed.status_code == 200 and changed.json()["client_id"] == "replacement"
    assert grant(client, external, [selected], kind="external", csrf=old_ticket).status_code == 409
    assert client.get(skills).json()["skills"][0]["selected"] is False
    assert client.get(skills).json()["external_client_id"] == "replacement"
    assert client.get(selection_path(other, "external")).json()["skills"][0]["selected"] is True
    updates = events.list_events(subject_id=external["id"], event_type="gate.skills.grants_updated")
    assert len(updates) == 2
    assert updates[0]["subject_type"] == "external"
    assert updates[0]["payload"] == {"actor_id": external["user_id"], "skill_ids": [], "reason": "client_id_changed"}
    assert len(events.list_events(subject_id=external["id"], event_type="gate.external.grant_updated")) == 2


def test_client_change_and_skill_audit_roll_back_together(api, external, selected):
    client, _, store, *_ = api
    # 最后一次审计写入失败时，前面的换绑、授权删除和审计均须回滚。
    store.database.execute("""CREATE TRIGGER reject_update BEFORE INSERT ON events
        WHEN NEW.type='gate.external.grant_updated' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END""")
    path = f"{GRANTS}/{external['id']}"
    failed = client.patch(path, json=draft(enabled=True, client_id="replacement", expected_revision=1))
    assert failed.status_code == 500 and failed.json()["detail"] == "external_grant_update_failed"
    current = client.get(path).json()
    assert current["client_id"] == external["client_id"] and current["revision"] == 1
    assert client.get(selection_path(external, "external")).json()["skills"][0]["selected"] is True
    events = ObservabilityStore(store.database)
    assert len(events.list_events(subject_id=external["id"], event_type="gate.skills.grants_updated")) == 1


def test_skill_selection_survives_loss_of_tool_scope(api, external, selected):
    client, _, _, access, *_ = api
    assert external["skill_read_allowed"] is True
    for item in access.list_grants(subject_type="user", subject_id=external["user_id"]):
        access.delete_grant(item["id"])
    path = f"{GRANTS}/{external['id']}"
    for row in (client.get(path).json(), client.get(GRANTS).json()["grants"][0]):
        assert row["activation_errors"] == ["scope_not_currently_authorized"]
        assert row["state"] == "disabled" and row["scope_currently_authorized"] is False
        assert row["skill_read_allowed"] is True
    assert client.patch(path, json=draft(enabled=True, expected_revision=1)).status_code == 403
    assert client.get(selection_path(external, "external")).json()["skills"][0]["selected"] is True
    assert grant(client, external, [], kind="external").status_code == 200
    access.set_user_roles(external["user_id"], ["writer"])
    assert client.get(path).json()["skill_read_allowed"] is False
    assert client.get(selection_path(external, "external")).status_code == 403


@pytest.mark.parametrize(("reason", "status"), [
    ("revoked", 409), ("expired", 409), ("disabled", 403), ("write_only", 403),
    ("trust_disabled", 409), ("client_blocked", 409), ("subject_disabled", 409),
])
def test_unavailable_external_skill_read_scope(api, external, reason, status):
    client, _, store, *_ = api
    path = f"{GRANTS}/{external['id']}"
    if reason == "revoked":
        assert client.delete(path).status_code == 200
    elif reason == "disabled":
        assert client.patch(path, json={"enabled": False, "expected_revision": 1}).status_code == 200
    elif reason == "expired":
        expired = draft(enabled=True, policy_version=2, expires_at="2000-01-01T00:00:00Z")
        store.update_grant(external["user_id"], external["id"], expired, 1)
    elif reason == "write_only":
        write_only = draft(enabled=True, access=["write"], server_allowlist=["B"],
                           tool_allowlist=["mcp.B.write"], expected_revision=1)
        changed = client.patch(path, json=write_only)
        assert changed.status_code == 200 and changed.json()["scope_currently_authorized"] is True
    elif reason == "trust_disabled":
        store.save_config({**TRUST, "enabled": False}, 1)
    elif reason == "client_blocked":
        store.save_config({**TRUST, "client_allowlist": ["replacement"]}, 1)
    else:
        link = store.list_subject_links()[0]
        store.update_subject_link(link["id"], enabled=False, expected_revision=link["revision"])
    assert client.get(path).json()["skill_read_allowed"] is False
    assert client.get(GRANTS).json()["grants"][0]["skill_read_allowed"] is False
    assert client.get(selection_path(external, "external")).status_code == status
