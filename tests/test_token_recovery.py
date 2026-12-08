"""覆盖令牌回显的真实认证、存储和配置状态切换。"""
from __future__ import annotations

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from lingshu_gate.auth import AuthStore, hash_secret
from lingshu_gate.observability_store import ObservabilityStore
from lingshu_gate.token_authorizations import TokenAuthorizationStore
from lingshu_gate.token_recovery import TokenRecoveryUnavailable
from test_builtin_oauth import ISSUER, PASSWORD, gate as gate
from test_token_authorizations import save, tokens as tokens


def administrator(gate):
    owner, session, _ = gate["auth"].login(username="synthetic-admin", password=PASSWORD)
    return owner, session


def test_default_encrypted_recovery_survives_restart_and_lists_stay_masked(tokens, gate):
    created = save(tokens, gate, name="Synthetic recovery")
    owner, session = gate["principals"]["alice"], gate["sessions"]["alice"]
    secret = created["token"]
    row = gate["db"].query_one("SELECT token_hash FROM api_tokens WHERE id=?", (created["id"],))
    encrypted = gate["db"].query_one("SELECT encrypted_value FROM api_token_recovery_secrets WHERE token_id=?", (created["id"],))[0]
    assert row["token_hash"] == hash_secret(secret) and secret not in encrypted
    assert all("token" not in item for item in gate["auth"].list_api_tokens(user_id=owner.id))
    assert tokens.recovery_secret(owner, session, created["id"]) == {"state": "available", "token": secret}

    restarted_auth = AuthStore(gate["settings"], gate["db"])
    restarted = TokenAuthorizationStore(restarted_auth, gate["access"], gate["registry"], ObservabilityStore(gate["db"]))
    assert restarted.recovery_secret(owner, session, created["id"])["token"] == secret
    events = gate["db"].query_all("SELECT payload_json FROM events WHERE type LIKE 'gate.auth.token_recovery_%'")
    assert events and all(secret not in event[0] for event in events)


def test_switch_preserves_existing_copies_and_legacy_owner_can_bind(tokens, gate):
    admin, admin_session = administrator(gate)
    owner, session = gate["principals"]["alice"], gate["sessions"]["alice"]
    before = save(tokens, gate, name="Before")
    assert tokens.recovery_settings(admin, admin_session) == {"enabled": True, "revision": 0}
    assert tokens.save_recovery_settings(admin, admin_session, False, 0) == {"enabled": False, "revision": 1}
    assert tokens.recovery_secret(owner, session, before["id"]) == {"state": "disabled"}
    during = gate["auth"].create_api_token(principal=owner, name="During", scopes=["tools.read"])
    assert gate["db"].query_one("SELECT 1 FROM api_token_recovery_secrets WHERE token_id=?", (during["id"],)) is None
    assert tokens.save_recovery_settings(admin, admin_session, True, 1) == {"enabled": True, "revision": 2}
    assert tokens.recovery_secret(owner, session, before["id"])["token"] == before["token"]
    assert tokens.recovery_secret(owner, session, during["id"]) == {"state": "not_saved"}
    assert tokens.recovery_secret(owner, session, during["id"], supplied=during["token"])["token"] == during["token"]
    assert tokens.recovery_secret(owner, session, during["id"])["token"] == during["token"]


def test_http_owner_origin_cookie_policy_and_no_store(tokens, gate):
    created = save(tokens, gate)
    admin, admin_session = administrator(gate)
    path = f"/v1/auth/tokens/{created['id']}/recovery-secret"
    with TestClient(gate["app"], base_url=ISSUER) as browser:
        browser.cookies.set(gate["auth"].cookie_name, gate["sessions"]["alice"])
        assert browser.post(path, json={}).status_code == 403
        assert browser.post(path, json={}, headers={"Origin": "https://attacker.example"}).status_code == 403
        response = browser.post(path, json={}, headers={"Origin": ISSUER})
        assert response.status_code == 200 and response.json()["token"] == created["token"]
        assert response.headers["cache-control"] == "no-store" and response.headers["pragma"] == "no-cache"
        assert browser.get("/v1/system-settings/token-recovery").status_code == 403
        assert browser.post(path, json={}, headers={"Origin": ISSUER, "Authorization": "Bearer " + created["token"]}).status_code == 403
        browser.cookies.set(gate["auth"].cookie_name, gate["sessions"]["bob"])
        assert browser.post(path, json={}, headers={"Origin": ISSUER}).status_code == 404
        browser.cookies.set(gate["auth"].cookie_name, admin_session)
        assert browser.post(path, json={}, headers={"Origin": ISSUER}).status_code == 404
        assert browser.put("/v1/system-settings/token-recovery", json={"enabled": False, "expected_revision": 0}).status_code == 403
        assert browser.put("/v1/system-settings/token-recovery", json={"enabled": False, "expected_revision": 0}, headers={"Origin": ISSUER}).status_code == 200
        assert browser.put("/v1/system-settings/token-recovery", json={"enabled": True, "expected_revision": 0}, headers={"Origin": ISSUER}).status_code == 409
        assert tokens.recovery_settings(admin, admin_session)["enabled"] is False


def test_binding_checks_exact_secret_and_disabled_revoked_and_cross_user(tokens, gate):
    admin, admin_session = administrator(gate)
    tokens.save_recovery_settings(admin, admin_session, False, 0)
    owner = gate["principals"]["alice"]
    legacy = gate["auth"].create_api_token(principal=owner, name="Legacy", scopes=["tools.read"])
    path = f"/v1/auth/tokens/{legacy['id']}/recovery-secret/bind"
    with TestClient(gate["app"], base_url=ISSUER) as browser:
        browser.cookies.set(gate["auth"].cookie_name, gate["sessions"]["alice"])
        assert browser.post(path, json={"token": legacy["token"]}, headers={"Origin": ISSUER}).status_code == 409
        tokens.save_recovery_settings(admin, admin_session, True, 1)
        wrong = "synthetic-wrong-value"
        response = browser.post(path, json={"token": wrong}, headers={"Origin": ISSUER})
        assert response.status_code == 400 and wrong not in response.text
        browser.cookies.set(gate["auth"].cookie_name, gate["sessions"]["bob"])
        assert browser.post(path, json={"token": legacy["token"]}, headers={"Origin": ISSUER}).status_code == 404
        browser.cookies.set(gate["auth"].cookie_name, gate["sessions"]["alice"])
        assert browser.post(path, json={"token": legacy["token"]}, headers={"Origin": ISSUER}).json()["token"] == legacy["token"]
        gate["auth"].revoke_api_token(legacy["id"], user_id=owner.id)
        response = browser.post(path.removesuffix("/bind"), json={}, headers={"Origin": ISSUER})
        assert response.status_code == 409 and legacy["token"] not in response.text


def test_missing_key_fails_closed_and_does_not_create_partial_token(tokens, gate):
    created = save(tokens, gate)
    owner, session = gate["principals"]["alice"], gate["sessions"]["alice"]
    key = gate["auth"].token_recovery.key_path
    key.rename(key.with_suffix(".missing-test"))
    with pytest.raises(TokenRecoveryUnavailable, match="key_unavailable"):
        tokens.recovery_secret(owner, session, created["id"])
    with pytest.raises(TokenRecoveryUnavailable, match="key_unavailable"):
        gate["auth"].create_api_token(principal=owner, name="Cannot save", scopes=["tools.read"])
    assert len(gate["auth"].list_api_tokens(user_id=owner.id)) == 1
    assert not key.exists()


def test_ciphertext_swapped_between_tokens_never_returns_the_wrong_secret(tokens, gate):
    first, second = save(tokens, gate, name="First"), save(tokens, gate, name="Second")
    ciphertext = gate["db"].query_one("SELECT encrypted_value FROM api_token_recovery_secrets WHERE token_id=?", (second["id"],))[0]
    gate["db"].execute("UPDATE api_token_recovery_secrets SET encrypted_value=? WHERE token_id=?", (ciphertext, first["id"]))
    with pytest.raises(TokenRecoveryUnavailable, match="secret_unavailable"):
        tokens.recovery_secret(gate["principals"]["alice"], gate["sessions"]["alice"], first["id"])


def test_replaced_key_does_not_mix_old_and_new_ciphertexts(tokens, gate):
    save(tokens, gate)
    owner = gate["principals"]["alice"]
    gate["auth"].token_recovery.key_path.write_bytes(Fernet.generate_key())
    with pytest.raises(TokenRecoveryUnavailable, match="key_unavailable"):
        gate["auth"].create_api_token(principal=owner, name="Cannot save", scopes=["tools.read"])
    assert len(gate["auth"].list_api_tokens(user_id=owner.id)) == 1


def test_settings_audit_failure_rolls_back_policy(tokens, gate):
    admin, session = administrator(gate)
    gate["db"].execute("CREATE TRIGGER reject_recovery_audit BEFORE INSERT ON events "
        "WHEN NEW.type='gate.auth.token_recovery_settings_updated' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END")
    with pytest.raises(Exception, match="synthetic audit failure"):
        tokens.save_recovery_settings(admin, session, False, 0)
    assert tokens.recovery_settings(admin, session) == {"enabled": True, "revision": 0}
