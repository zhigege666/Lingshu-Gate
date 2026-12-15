"""Built-in OAuth policy and cryptographic operations, disabled until configured.

RS256/JWT/Fernet use maintained libraries. SQLite serializes code consumption,
refresh rotation and replay revocation. HTTP, persistence and policy are separate.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import stat
import time
from collections.abc import Iterable
from contextlib import nullcontext
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from uuid import uuid4

import jwt
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from lingshu_gate.access_control import AccessControlStore
from lingshu_gate.auth import AuthPrincipal, AuthStore, hash_secret
from lingshu_gate.domain.node_origin import is_linked_server, origin_fields
from lingshu_gate.application.console_session_security import live_console_session, session_binding, session_binding_matches
from lingshu_gate.domain.oauth_management import (
    BUSINESS_SCOPES, MANAGEMENT_SCOPES, MANAGEMENT_TOOL_IDS, MANAGEMENT_READ_TOOLS,
    management_resource, management_tool_snapshot, normalize_management_targets,
    CREDENTIAL_MANAGEMENT_TOOL_IDS, management_tool_server, management_tool_permissions,
    management_tool_actions,
)
from lingshu_gate.external_connection import _https_resource
from lingshu_gate.mcp_authorization_policy import bind_server_policies, server_binding, tool_snapshot
from lingshu_gate.observability_store import ObservabilityStore
from lingshu_gate.oauth_store import OAuthStore
from lingshu_gate.ports.oauth_candidate_catalog import OAuthCandidateCatalogPort
from lingshu_gate.registry import RegistrySnapshotCapacityError, ToolInvocationContext, ToolRegistry

SCOPES = BUSINESS_SCOPES | MANAGEMENT_SCOPES
CODE_TTL = 60
ACCESS_TTL = 600
REFRESH_TTL = 30 * 86400
INTERACTION_TTL = 600
MAX_INTERACTION_TICKET = 16384
MAX_AUTHENTICATED_INTERACTIONS = 200
MAX_USER_INTERACTIONS = 5
MAX_CLIENT_INTERACTIONS = 50
MAX_AUTHENTICATED_COMPLETIONS = 3072
MAX_ANONYMOUS_COMPLETIONS = 1024
MAX_USER_COMPLETIONS = 64
MAX_TOOLS = 5000
SCOPE_CONFIRMATION_TTL = 600
MAX_SCOPE_CONFIRMATIONS = 3072
MAX_USER_SCOPE_CONFIRMATIONS = 64
BROWSER_COOKIE = "__Secure-lingshu_gate_oauth_browser"
SESSION_COOKIE = "__Secure-lingshu_gate_oauth_session"
PKCE_CHALLENGE = re.compile(r"^[A-Za-z0-9_-]{43}$")
PKCE_VERIFIER = re.compile(r"^[A-Za-z0-9._~-]{43,128}$")


class OAuthError(Exception):
    """Fixed public error code; never include user-provided values."""
    def __init__(self, code: str, status: int = 400) -> None:
        self.code, self.status = code, status
        super().__init__(code)


def scope_set(value: str) -> list[str]:
    values = value.split(" ")
    if not value or len(value) > 256 or any(item not in SCOPES for item in values):
        raise OAuthError("invalid_scope")
    return sorted(set(values))


def valid_callback(value: str) -> bool:
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError:
        return False
    return bool(len(value) <= 2048 and parsed.scheme == "https" and parsed.hostname
                and not parsed.username and not parsed.password and not parsed.fragment
                and (port is None or 1 <= port <= 65535)
                and not any(ord(char) < 33 or ord(char) > 126 or char in {'\\', '"', '<', '>'} for char in value)
                and "*" not in value
                and not {key for key, _ in parse_qsl(parsed.query)} & {"code", "state", "iss", "error"})


def valid_issuer(value: str) -> bool:
    # A fixed HTTPS origin gives unambiguous well-known and browser endpoints.
    return valid_callback(value) and _https_resource(value) and urlsplit(value).path == ""


def callback(request: dict[str, Any], issuer: str, **result: str) -> str:
    parsed = urlsplit(request["redirect_uri"])
    params = parse_qsl(parsed.query, keep_blank_values=True)
    params += list(result.items()) + [("iss", issuer)]
    if request.get("state"):
        params.append(("state", request["state"]))
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urlencode(params), ""))


def tool_scope_matches(saved: dict[str, Any], current: dict[str, Any]) -> bool:
    # Display-only MCP names can change without changing a permission envelope.
    return all(saved.get(key) == current.get(key) for key in ("id", "server_id", "access", "snapshot"))


class OAuthServer:
    def __init__(self, store: OAuthStore, auth: AuthStore, access: AccessControlStore,
                 registry: ToolRegistry, data_dir: Path, *, candidate_catalog: OAuthCandidateCatalogPort | None = None) -> None:
        self.store, self.auth, self.access, self.registry = store, auth, access, registry
        self.key_path = data_dir / "oauth-signing.key"
        self.candidate_catalog = candidate_catalog
        self._candidate_incarnation = secrets.token_hex(16)

    def ready_config(self, connection: sqlite3.Connection | None = None) -> dict[str, Any]:
        config = self.store.config(connection)
        if not self.auth.enabled or not config["enabled"] or not valid_issuer(config["issuer"]):
            raise OAuthError("oauth_disabled", 404)
        return config

    def resource_policy(self, resource: str, connection: sqlite3.Connection | None = None) -> dict[str, Any]:
        config = self.ready_config(connection)
        if resource == config["resource"]:
            return {**config, "kind": "business", "allowed_scopes": BUSINESS_SCOPES}
        if resource == management_resource(config["resource"]):
            management = self.store.management_config(connection)
            if not management["active"]:
                raise OAuthError("oauth_management_disabled", 404)
            return {**config, "resource": resource, "kind": "management", "allowed_scopes": MANAGEMENT_SCOPES,
                    "management_revision": management["revision"]}
        raise OAuthError("invalid_target")

    def save_management_config(self, enabled: bool, revision: int, *, principal: AuthPrincipal | None = None,
                               session: str = "") -> dict[str, Any]:
        with self.store.transaction() as connection:
            if principal is not None:
                current_owner = live_console_session(self.auth, principal, session)
                if current_owner is None:
                    raise OAuthError("session_required", 403)
                self.management_owner(current_owner, connection=connection)
            current = self.store.management_config(connection)
            if current["revision"] != revision:
                raise OAuthError("revision_conflict", 409)
            if enabled:
                self.ready_config(connection)
                if not connection.execute("SELECT kid FROM gate_oauth_keys WHERE active=1").fetchone():
                    raise OAuthError("signing_key_required", 409)
            if not enabled:
                connection.execute("UPDATE gate_oauth_families SET revoked_at=? WHERE revoked_at IS NULL AND grant_id IN "
                    "(SELECT id FROM gate_oauth_grants WHERE resource=?)", (int(time.time()), current["resource"]))
                connection.execute("DELETE FROM gate_oauth_codes WHERE resource=?", (current["resource"],))
            connection.execute("INSERT INTO gate_oauth_management_config VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET "
                               "enabled=excluded.enabled,revision=excluded.revision", (int(enabled), revision + 1))
            if principal is not None:
                ObservabilityStore(self.store.database).emit_event("gate.oauth.management_configuration_saved", source="oauth",
                    subject_type="oauth", payload={"actor_id": principal.id, "enabled": enabled,
                                                   "previous_revision": revision, "revision": revision + 1}, connection=connection)
        return self.store.management_config()

    def metadata(self) -> dict[str, Any]:
        config = self.ready_config()
        issuer = config["issuer"]
        return {"issuer": issuer, "authorization_endpoint": issuer + "/oauth/authorize",
                "token_endpoint": issuer + "/oauth/token", "revocation_endpoint": issuer + "/oauth/revoke",
                "jwks_uri": issuer + "/oauth/jwks", "response_types_supported": ["code"],
                "grant_types_supported": ["authorization_code", "refresh_token"],
                "code_challenge_methods_supported": ["S256"], "scopes_supported": sorted(BUSINESS_SCOPES),
                "token_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
                "revocation_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
                "authorization_response_iss_parameter_supported": True}

    def jwks(self) -> dict[str, Any]:
        self.ready_config()
        return {"keys": [json.loads(row["public_json"]) for row in self.store.database.query_all(
            "SELECT public_json FROM gate_oauth_keys WHERE active=1 OR retire_at>?", (int(time.time()),))]}

    def _master_key(self, *, create: bool = False) -> bytes:
        try:
            if create and not self.key_path.exists():
                if self.store.database.query_one("SELECT kid FROM gate_oauth_keys LIMIT 1"):
                    raise OAuthError("signing_key_unavailable", 503)
                self.key_path.parent.mkdir(parents=True, exist_ok=True)
                try:
                    fd = os.open(self.key_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL,
                                 0o600)
                except FileExistsError:
                    pass
                else:
                    with os.fdopen(fd, "wb") as stream:
                        stream.write(Fernet.generate_key())
                        stream.flush()
                        os.fsync(stream.fileno())
            metadata = self.key_path.lstat()
            if (not stat.S_ISREG(metadata.st_mode) or metadata.st_size != 44
                    or (os.name == "posix" and stat.S_IMODE(metadata.st_mode) & 0o077)):
                raise OAuthError("signing_key_unavailable", 503)
            fd = os.open(self.key_path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
            with os.fdopen(fd, "rb") as stream:
                key = stream.read(45)
            Fernet(key)  # Validate the persisted encoding before deriving keys.
            return key
        except (OSError, ValueError) as exc:
            raise OAuthError("signing_key_unavailable", 503) from exc

    def _fernet(self, *, create: bool = False) -> Fernet:
        return Fernet(self._master_key(create=create))

    def _ticket_cipher(self) -> Fernet:
        # Maintained HKDF/Fernet primitives; a distinct purpose key prevents
        # browser tickets from sharing the signing-private-key encryption key.
        derived = HKDF(algorithm=hashes.SHA256(), length=32,
                       salt=b"lingshu_gate_builtin_oauth", info=b"browser_authorization_v1").derive(
                           base64.urlsafe_b64decode(self._master_key()))
        return Fernet(base64.urlsafe_b64encode(derived))

    def rotate_key(self) -> str:
        key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
        private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                    serialization.NoEncryption())
        encrypted = self._fernet(create=True).encrypt(private).decode()
        kid = uuid4().hex
        public = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
        public.update(kid=kid, alg="RS256", use="sig")
        with self.store.transaction() as connection:
            now = int(time.time())
            connection.execute("DELETE FROM gate_oauth_keys WHERE active=0 AND retire_at<=?", (now,))
            if connection.execute("SELECT COUNT(*) FROM gate_oauth_keys").fetchone()[0] >= 10:
                raise OAuthError("key_rotation_limit", 429)
            connection.execute("UPDATE gate_oauth_keys SET active=0,retire_at=? WHERE active=1", (now + ACCESS_TTL,))
            connection.execute("INSERT INTO gate_oauth_keys VALUES(?,?,?,?,?,?)",
                               (kid, encrypted, json.dumps(public), 1, None, now))
        return kid

    def save_config(self, payload: dict[str, Any], revision: int) -> dict[str, Any]:
        if not valid_issuer(payload["issuer"]) or not _https_resource(payload["resource"]) or not valid_callback(payload["resource"]):
            raise OAuthError("invalid_configuration")
        if urlsplit(payload["resource"]).path != "/mcp":
            raise OAuthError("resource_must_use_mcp_path")
        if payload["enabled"] and not self.auth.enabled:
            raise OAuthError("authentication_required", 409)
        with self.store.transaction() as connection:
            old = self.store.config(connection)
            if old["revision"] != revision:
                raise OAuthError("revision_conflict", 409)
            changed = old["issuer"] != payload["issuer"] or old["resource"] != payload["resource"]
            if old["enabled"] and changed:
                raise OAuthError("disable_before_changing_urls", 409)
            if payload["enabled"] and not connection.execute("SELECT kid FROM gate_oauth_keys WHERE active=1").fetchone():
                raise OAuthError("signing_key_required", 409)
            external = self.auth.external_connections
            if payload["enabled"] and external is not None:
                configured = external.configuration()
                if configured.enabled and (configured.canonical_resource_url or configured.endpoint) != payload["resource"]:
                    raise OAuthError("resource_configuration_conflict", 409)
                if configured.enabled and payload["issuer"] in configured.trusted_issuers:
                    raise OAuthError("issuer_configuration_conflict", 409)
            if changed or not payload["enabled"]:
                now = int(time.time())
                connection.execute("UPDATE gate_oauth_families SET revoked_at=? WHERE revoked_at IS NULL", (now,))
                connection.execute("DELETE FROM gate_oauth_codes")
                connection.execute("DELETE FROM gate_oauth_interactions")
                connection.execute("UPDATE gate_oauth_management_config SET enabled=0,revision=revision+1 WHERE enabled=1")
            connection.execute("INSERT INTO gate_oauth_config VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET "
                               "payload_json=excluded.payload_json,revision=excluded.revision",
                               (json.dumps(payload), revision + 1))
        return self.store.config()

    def create_client(self, name: str, redirects: list[str], scopes: list[str], *, resources: list[str] | None = None) -> dict[str, Any]:
        resources = ["business"] if resources is None else resources
        self._check_client_fields(name, redirects, scopes, resources)
        client_id, secret = "lgc_" + secrets.token_urlsafe(24), secrets.token_urlsafe(48)
        with self.store.transaction() as connection:
            if connection.execute("SELECT COUNT(*) FROM gate_oauth_clients").fetchone()[0] >= 100:
                raise OAuthError("client_limit", 409)
            connection.execute("INSERT INTO gate_oauth_clients VALUES(?,?,?,?,?,?,?,?,?)",
                               (client_id, name.strip(), json.dumps(redirects), json.dumps(sorted(set(scopes))),
                                hash_secret(secret), 1, 1, int(time.time()), json.dumps(sorted(resources))))
        return {"client": next(client for client in self.store.clients() if client["id"] == client_id),
                "client_secret": secret}

    @staticmethod
    def _check_client_fields(name: str, redirects: list[str], scopes: list[str], resources: list[str]) -> None:
        if (not name.strip() or len(name) > 100 or any(ord(c) < 32 for c in name)
                or not 1 <= len(redirects) <= 10 or len(set(redirects)) != len(redirects)
                or not all(valid_callback(uri) for uri in redirects)
                or not scopes or not set(scopes) <= SCOPES or not resources or len(resources) != len(set(resources))
                or not set(resources) <= {"business", "management"}
                or ("operations.manage" in scopes) != ("management" in resources)
                or ("credentials.manage.system" in scopes and "management" not in resources)):
            raise OAuthError("invalid_client_configuration")

    def update_client(self, client_id: str, revision: int, *, enabled: bool,
                      name: str, redirects: list[str], scopes: list[str], rotate: bool = False,
                      resources: list[str] | None = None) -> dict[str, Any]:
        secret = secrets.token_urlsafe(48) if rotate else None
        with self.store.transaction() as connection:
            row = connection.execute("SELECT * FROM gate_oauth_clients WHERE id=?", (client_id,)).fetchone()
            if not row:
                raise OAuthError("client_not_found", 404)
            if row["revision"] != revision:
                raise OAuthError("revision_conflict", 409)
            resources = json.loads(row["resources_json"]) if resources is None else resources
            self._check_client_fields(name, redirects, scopes, resources)
            connection.execute("UPDATE gate_oauth_clients SET name=?,redirect_uris_json=?,scopes_json=?,"
                               "enabled=?,secret_hash=?,resources_json=?,revision=revision+1 WHERE id=?",
                               (name.strip(), json.dumps(redirects), json.dumps(sorted(set(scopes))), int(enabled),
                                hash_secret(secret) if secret else row["secret_hash"], json.dumps(sorted(resources)), client_id))
            # A stale in-flight authorization must be restarted after any client edit.
            connection.execute("DELETE FROM gate_oauth_codes WHERE client_id=?", (client_id,))
            if not enabled or rotate:
                connection.execute("UPDATE gate_oauth_families SET revoked_at=? WHERE grant_id IN "
                                   "(SELECT id FROM gate_oauth_grants WHERE client_id=?) AND revoked_at IS NULL",
                                   (int(time.time()), client_id))
        result: dict[str, Any] = {"client": next(item for item in self.store.clients() if item["id"] == client_id)}
        if secret:
            result["client_secret"] = secret
        return result

    def start_authorization(self, params: dict[str, str], browser: str) -> str:
        config = self.ready_config()
        row = self.store.database.query_one("SELECT * FROM gate_oauth_clients WHERE id=? AND enabled=1",
                                            (params.get("client_id", ""),))
        if not row or params.get("redirect_uri") not in json.loads(row["redirect_uris_json"]):
            # Do not redirect errors until the client and exact callback are trusted.
            raise OAuthError("invalid_client_or_redirect")
        scopes = scope_set(params.get("scope", "tools.read"))
        if (params.get("response_type") != "code" or params.get("code_challenge_method") != "S256"
                or not PKCE_CHALLENGE.fullmatch(params.get("code_challenge", ""))):
            raise OAuthError("invalid_authorization_request")
        policy = self.resource_policy(params.get("resource", ""))
        if (not set(scopes) <= policy["allowed_scopes"] or policy["kind"] not in json.loads(row["resources_json"])
                or (policy["kind"] == "management" and "operations.manage" not in scopes)
                or not set(scopes) <= set(json.loads(row["scopes_json"]))):
            raise OAuthError("invalid_scope")
        request = {**params, "scopes": scopes, "client_revision": row["revision"],
                   "configuration_revision": config["revision"], "issuer": config["issuer"]}
        if policy["kind"] == "management":
            request["management_revision"] = policy["management_revision"]
        payload = {"purpose": "authorization_v1", "browser_hash": hash_secret(browser),
                   "request": request, "csrf": secrets.token_urlsafe(32), "expires_at": int(time.time()) + INTERACTION_TTL}
        interaction = self._ticket_cipher().encrypt(json.dumps(payload).encode()).decode()
        if len(interaction) > MAX_INTERACTION_TICKET:
            raise OAuthError("invalid_authorization_request")
        # Unauthenticated authorize requests create no database interaction.
        return interaction

    def _ticket(self, interaction: str, browser: str, csrf: str | None = None) -> dict[str, Any]:
        if not browser or not 40 <= len(interaction) <= MAX_INTERACTION_TICKET:
            raise OAuthError("authorization_expired", 410)
        try:
            payload = json.loads(self._ticket_cipher().decrypt(interaction.encode(), ttl=INTERACTION_TTL))
            if payload["purpose"] != "authorization_v1" or payload["expires_at"] <= int(time.time()):
                raise OAuthError("authorization_expired", 410)
            if not hmac.compare_digest(payload["browser_hash"], hash_secret(browser)):
                raise OAuthError("invalid_browser", 403)
            if csrf is not None and not hmac.compare_digest(payload["csrf"], csrf):
                raise OAuthError("invalid_csrf", 403)
            return dict(payload)
        except (InvalidToken, ValueError, TypeError, KeyError, UnicodeError) as exc:
            raise OAuthError("authorization_expired", 410) from exc

    @staticmethod
    def _cleanup_interactions(connection: sqlite3.Connection) -> None:
        now = int(time.time())
        connection.execute("DELETE FROM gate_oauth_interactions WHERE expires_at<=?", (now,))
        connection.execute("DELETE FROM gate_oauth_codes WHERE expires_at<?", (now - ACCESS_TTL,))
        connection.execute("DELETE FROM gate_oauth_families WHERE expires_at<?", (now - ACCESS_TTL,))

    def _admit_authenticated(self, connection: sqlite3.Connection, user_id: str, client_id: str) -> None:
        self._cleanup_interactions(connection)
        if (connection.execute("SELECT COUNT(*) FROM gate_oauth_interactions WHERE completed=0").fetchone()[0] >= MAX_AUTHENTICATED_INTERACTIONS
                or connection.execute("SELECT COUNT(*) FROM gate_oauth_interactions WHERE completed=0 AND user_id=?",
                                      (user_id,)).fetchone()[0] >= MAX_USER_INTERACTIONS
                or connection.execute("SELECT COUNT(*) FROM gate_oauth_interactions WHERE completed=0 AND client_id=?",
                                      (client_id,)).fetchone()[0] >= MAX_CLIENT_INTERACTIONS):
            raise OAuthError("authorization_capacity", 429)

    def _complete(self, connection: sqlite3.Connection, interaction: str, row: Any,
                  request: dict[str, Any], user_id: str | None, grant_id: str = "") -> None:
        self._cleanup_interactions(connection)
        if user_id:
            count = connection.execute("SELECT COUNT(*) FROM gate_oauth_interactions WHERE completed=1 AND user_id IS NOT NULL").fetchone()[0]
            own = connection.execute("SELECT COUNT(*) FROM gate_oauth_interactions WHERE completed=1 AND user_id=?", (user_id,)).fetchone()[0]
            if count >= MAX_AUTHENTICATED_COMPLETIONS or own >= MAX_USER_COMPLETIONS:
                raise OAuthError("authorization_capacity", 429)
        elif connection.execute("SELECT COUNT(*) FROM gate_oauth_interactions WHERE completed=1 AND user_id IS NULL").fetchone()[0] >= MAX_ANONYMOUS_COMPLETIONS:
            raise OAuthError("authorization_capacity", 429)
        # Retain only a small replay tombstone; completion immediately releases
        # the authenticated slot and the potentially large catalog/request.
        connection.execute("INSERT INTO gate_oauth_interactions "
                           "(id_hash,browser_hash,csrf_hash,request_json,catalog_json,expires_at,completed,user_id,client_id) "
                           "VALUES(?,?,?,?,?, ?,1,?,?) ON CONFLICT(id_hash) DO UPDATE SET "
                           "completed=1,request_json=excluded.request_json,catalog_json='{}',user_id=excluded.user_id",
                           (hash_secret(interaction), row["browser_hash"], row["csrf_hash"],
                            json.dumps({"grant_id": grant_id}) if grant_id else "{}", "{}", row["expires_at"], user_id, request["client_id"]))

    def interaction(self, connection: sqlite3.Connection, interaction: str, browser: str,
                    csrf: str | None = None) -> tuple[Any, dict[str, Any]]:
        payload = self._ticket(interaction, browser, csrf)
        config = self.ready_config(connection)
        row = connection.execute("SELECT * FROM gate_oauth_interactions WHERE id_hash=?",
                                 (hash_secret(interaction),)).fetchone()
        if row and row["expires_at"] <= int(time.time()):
            raise OAuthError("authorization_expired", 410)
        request = payload["request"]
        policy = self.resource_policy(request["resource"], connection)
        client = connection.execute("SELECT * FROM gate_oauth_clients WHERE id=? AND enabled=1",
                                    (request["client_id"],)).fetchone()
        if (not client or client["revision"] != request["client_revision"]
                or config["revision"] != request["configuration_revision"]
                or config["issuer"] != request["issuer"]
                or policy["kind"] not in json.loads(client["resources_json"])
                or not set(request["scopes"]) <= policy["allowed_scopes"]
                or policy.get("management_revision") != request.get("management_revision")):
            raise OAuthError("authorization_changed", 409)
        if row is None:
            row = {"browser_hash": payload["browser_hash"], "csrf_hash": hash_secret(payload["csrf"]),
                   "completed": 0, "expires_at": payload["expires_at"], "catalog_json": "{}", "user_id": None}
        return row, request

    def session_principal(self, session: str | None, *, resource: str | None = None) -> AuthPrincipal | None:
        principal = self.auth._principal_from_session(session, purpose="oauth_consent") if session else None
        if resource is not None and self.resource_policy(resource)["kind"] == "management":
            return self.management_owner(principal) if principal is not None else None
        if principal is not None and (principal.must_change_password
                or not self.access.has_control_permission(principal, "credentials.manage.self")):
            raise OAuthError("user_authorization_unavailable", 403)
        return principal

    def management_owner(self, principal: AuthPrincipal, *, connection: sqlite3.Connection | None = None) -> AuthPrincipal:
        row = (connection.execute("SELECT * FROM users WHERE id=?", (principal.id,)).fetchone() if connection
               else self.store.database.query_one("SELECT * FROM users WHERE id=?", (principal.id,)))
        if not row or row["status"] != "active" or row["must_change_password"]:
            raise OAuthError("management_admin_required", 403)
        if "admin" not in self.auth._roles_for_user(principal.id):
            raise OAuthError("management_admin_required", 403)
        current = self.auth._build_principal(row, auth_type="session")
        if "admin" not in current.roles or "operations.manage" not in current.permissions:
            raise OAuthError("management_admin_required", 403)
        return current

    def catalog(self, principal: AuthPrincipal, scopes: list[str], *, connection: sqlite3.Connection | None = None,
                resource: str | None = None, tool_ids: Iterable[str] | None = None) -> dict[str, dict[str, Any]]:
        if resource is not None and self.resource_policy(resource, connection)["kind"] == "management":
            current = self.management_owner(principal, connection=connection)
            if "operations.manage" not in scopes:
                return {}
            return {tool.id: {"id": tool.id, "name": tool.name, "server_id": management_tool_server(tool.id),
                              "server_name": "Gate credentials" if tool.id in CREDENTIAL_MANAGEMENT_TOOL_IDS else "Gate configuration",
                              "access": "read" if tool.id in MANAGEMENT_READ_TOOLS else "write",
                              "snapshot": management_tool_snapshot(tool)}
                    for tool in self.registry.get_definitions(MANAGEMENT_TOOL_IDS if tool_ids is None else tool_ids)
                    if tool.source == "builtin" and tool.id in MANAGEMENT_TOOL_IDS
                    and tool.metadata.get("server_id") == management_tool_server(tool.id)
                    and management_tool_permissions(tool.id) <= set(scopes) & set(current.permissions)
                    and (tool.id in MANAGEMENT_READ_TOOLS or ("tools.invoke" in scopes and "tools.invoke" in current.permissions))}
        definitions = self.registry.list_definitions() if tool_ids is None else self.registry.get_definitions(tool_ids)
        with (nullcontext(connection) if connection is not None else self.store.database.session()) as read_connection:
            visible = self.access.visible_tools(principal, definitions, connection=read_connection)
            classifications = self.access._load_classifications(read_connection,
                ((str(tool.metadata.get("server_id", "")), tool.id) for tool in visible))
        result = {}
        for tool in visible:
            policy = tool.metadata.get("gate_access", {})
            access = policy.get("required_access")
            required_scope = "tools.read" if access == "read" else "tools.invoke"
            server_id = tool.metadata.get("server_id")
            if (tool.source != "mcp" or policy.get("classification_status") != "published"
                    or access not in {"read", "write"} or required_scope not in scopes or not server_id):
                continue
            classification = classifications[(str(server_id), tool.id)]
            if classification["status"] != "published" or classification["effective_access"] != access:
                continue
            snapshot = tool_snapshot(tool, classification)
            result[tool.id] = {"id": tool.id, "name": tool.name, "server_id": str(server_id),
                               "server_name": tool.metadata["server_name"].strip()
                               if isinstance(tool.metadata.get("server_name"), str) and tool.metadata["server_name"].strip() else None,
                               "access": access, "snapshot": snapshot, **origin_fields(tool.metadata)}
        if len(result) > MAX_TOOLS:
            raise OAuthError("tool_catalog_limit", 409)
        return result

    def _grant_tools(self, principal: AuthPrincipal, grant: dict[str, Any], scopes: list[str], *,
                     connection: sqlite3.Connection | None = None) -> dict[str, dict[str, Any]]:
        """The database grant is the sole tool authority; a JWT supplies no tool IDs."""
        saved = grant["tools"]
        if len(saved) > MAX_TOOLS or len({value["server_id"] for value in saved.values()}) > 100:
            raise OAuthError("invalid_grant")
        policies = grant.get("server_policies", []) if not grant["target_revision"] else []
        if policies and self.candidate_catalog is not None:
            self.candidate_catalog.synchronize()
        candidates = set(saved)
        with (nullcontext(connection) if connection is not None else self.store.database.session()) as read_connection:
            valid_policies = []
            for policy in policies:
                try:
                    if server_binding(read_connection, policy["server_id"]) == policy["server_binding"]:
                        valid_policies.append(policy)
                except (ValueError, KeyError):
                    continue
            if valid_policies:
                server_ids = [item["server_id"] for item in valid_policies]
                if self.candidate_catalog is not None:
                    for access in ("read", "write"):
                        scoped_servers = [item["server_id"] for item in valid_policies if item["access"] == access]
                        if scoped_servers:
                            allowed = set(scopes) & ({"tools.read"} if access == "read" else BUSINESS_SCOPES)
                            candidates.update(self.candidate_catalog.resolve(read_connection, principal, allowed,
                                mode="groups", server_ids=scoped_servers))
                else:
                    try:
                        snapshot = self.registry.mcp_snapshot(server_ids, max_tools=MAX_TOOLS)
                    except RegistrySnapshotCapacityError:
                        raise OAuthError("tool_catalog_limit", 409) from None
                    candidates.update(item.structure.id for item in snapshot.tools)
        current = self.catalog(principal, scopes, connection=connection,
                               resource=grant["resource"], tool_ids=candidates)
        result = {key: value for key, value in saved.items()
                  if key in current and tool_scope_matches(value, current[key])}
        # 持续范围按每次请求的分类、账号权限及该 JWT/family scope 重新求交集。
        # 服务被删除重建后，生命周期绑定不相等，原授权不得复活。
        with (nullcontext(connection) if connection is not None else self.store.database.session()) as read_connection:
            for key in list(result):
                if "server_binding" in saved[key]:
                    try:
                        if server_binding(read_connection, saved[key]["server_id"]) != saved[key]["server_binding"]:
                            result.pop(key)
                    except ValueError:
                        result.pop(key)
            for policy in valid_policies:
                try:
                    if server_binding(read_connection, policy["server_id"]) != policy["server_binding"]:
                        continue
                except (ValueError, KeyError):
                    continue
                result.update({key: value for key, value in current.items()
                               if value["server_id"] == policy["server_id"]
                               and (policy["access"] == "write" or value["access"] == "read")})
        return result

    @staticmethod
    def _bind_tool_snapshots(connection: sqlite3.Connection, tools: dict[str, dict[str, Any]], *,
                             skip_unavailable: bool = False) -> dict[str, dict[str, Any]]:
        bindings: dict[str, str] = {}
        result = {}
        for key, tool in tools.items():
            server_id = tool["server_id"]
            try:
                if server_id not in bindings:
                    bindings[server_id] = server_binding(connection, server_id)
            except ValueError as exc:
                if skip_unavailable:
                    continue
                raise OAuthError(str(exc), 409) from None
            result[key] = {**tool, "server_binding": bindings[server_id]}
        return result

    def _fresh_owner(self, principal: AuthPrincipal) -> AuthPrincipal:
        row = self.store.database.query_one("SELECT * FROM users WHERE id=?", (principal.id,))
        if not row or row["status"] != "active" or row["must_change_password"] or principal.auth_type != "session":
            raise OAuthError("user_authorization_unavailable", 403)
        current = self.auth._build_principal(row, auth_type="session")
        if not self.access.has_control_permission(current, "credentials.manage.self"):
            raise OAuthError("permission_denied", 403)
        return current

    def _console_owner(self, principal: AuthPrincipal, session: str) -> AuthPrincipal:
        current = live_console_session(self.auth, principal, session)
        if current is None:
            raise OAuthError("session_required", 403)
        return self._fresh_owner(current)

    def _live_grant(self, connection: sqlite3.Connection, user_id: str,
                                  grant_id: str) -> tuple[dict[str, Any], Any, dict[str, Any]]:
        row = connection.execute("SELECT * FROM gate_oauth_grants WHERE id=? AND user_id=?", (grant_id, user_id)).fetchone()
        if not row:
            raise OAuthError("grant_not_found", 404)
        grant = self.store.grant(row)
        config = self.ready_config(connection)
        client = connection.execute("SELECT * FROM gate_oauth_clients WHERE id=? AND enabled=1", (grant["client_id"],)).fetchone()
        if (not client or grant["revoked_at"] is not None or grant["expires_at"] <= int(time.time())
                or grant["resource"] != config["resource"] or "business" not in json.loads(client["resources_json"])):
            raise OAuthError("grant_scope_unavailable", 409)
        return grant, client, config

    @staticmethod
    def _catalog_digest(tools: dict[str, dict[str, Any]]) -> str:
        return hash_secret(json.dumps([[key, item["server_id"], item["access"], item["snapshot"]]
                                       for key, item in sorted(tools.items())], separators=(",", ":")))

    def _scope_catalog(self, connection: sqlite3.Connection, principal: AuthPrincipal,
                       grant: dict[str, Any], client: Any) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
        # OAuth capability ceilings stay separate from the mutable tool list.
        # A narrower family is never widened to match another family.
        visible = self.catalog(principal, sorted(SCOPES), connection=connection)
        ceiling = set(grant["scopes"]) & set(json.loads(client["scopes_json"]))
        eligible = {key: tool for key, tool in visible.items()
                    if ("tools.read" if tool["access"] == "read" else "tools.invoke") in ceiling}
        return eligible, visible

    def _scope_policies(self, connection: sqlite3.Connection, principal: AuthPrincipal, grant: dict[str, Any],
                        client: Any, policies: list[dict[str, Any]], selected: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
        if not policies:
            return []
        if grant["target_revision"]:
            raise OAuthError("invalid_server_policies")
        if len(policies) > 100:
            raise OAuthError("server_scope_limit")
        previous = {item["server_id"]: item for item in grant.get("server_policies", [])}
        bound: list[dict[str, Any]] = []
        retained: set[str] = set()
        seen: set[str] = set()
        for policy in policies:
            server_id = policy.get("server_id")
            if (not isinstance(server_id, str) or server_id in seen
                    or set(policy) - {"server_id", "mode", "access", "server_binding"}):
                raise OAuthError("invalid_server_policy")
            seen.add(server_id)
            old = previous.get(server_id)
            if old is not None and "server_binding" not in policy:
                policy = {**policy, "server_binding": old["server_binding"]}
            unchanged = old and all(policy.get(key) == old[key] for key in ("server_id", "mode", "access"))
            # 三字段旧客户端与未修改的行继承原身份；失效身份可保留，但不恢复访问。
            # 重新绑定必须显式提交当前 binding，再经预览和单次确认完成。
            if old is not None and unchanged and policy["server_binding"] == old["server_binding"]:
                assert old is not None
                bound.append(dict(old))
                retained.add(server_id)
                continue
            try:
                bound.extend(bind_server_policies(connection, [policy]))
            except ValueError as exc:
                raise OAuthError(str(exc), 409) from None
        bound.sort(key=lambda item: item["server_id"])
        ceiling = self._candidate_ceiling(grant, client)
        # 无当前工具时，服务级账号授权仍可表达持续意图；逐工具授权不能推导为服务授权。
        visible_servers = {item["server_id"] for item in selected.values()}
        if any(item["server_id"] in visible_servers for item in bound):
            raise OAuthError("server_policy_conflict")
        current_catalog: dict[str, dict[str, Any]] | None = None
        for policy in bound:
            if policy["server_id"] in retained:
                continue
            required = {"tools.read"} if policy["access"] == "read" else {"tools.read", "tools.invoke"}
            if not required <= ceiling:
                raise OAuthError("grant_scope_insufficient", 409)
            if is_linked_server(policy["server_id"]) and (
                self.access.node_links is None or not self.access.node_links.can_grant(
                    policy["server_id"], "", policy["access"])
            ):
                raise OAuthError("server_scope_exceeds_node_share", 409)
            permission = self.access._effective_access_map(connection, principal, [(policy["server_id"], "")])[(policy["server_id"], "")]
            if permission not in {"read", "write"}:
                if current_catalog is None:
                    current_catalog, _ = self._scope_catalog(connection, principal, grant, client)
                if not any(item["server_id"] == policy["server_id"] for item in current_catalog.values()):
                    raise OAuthError("server_scope_unavailable", 409)
        return bound

    @staticmethod
    def _scope_binding(principal: AuthPrincipal, session: str, grant: dict[str, Any], client: Any,
                       config: dict[str, Any], catalog: dict[str, dict[str, Any]]) -> dict[str, Any]:
        return {**session_binding(principal, session), "grant_id": grant["id"],
                "grant_revision": grant["revision"], "client_id": client["id"], "client_revision": client["revision"],
                "configuration_revision": config["revision"], "resource": grant["resource"],
                "catalog_digest": OAuthServer._catalog_digest(catalog)}

    def _scope_ticket(self, token: str, purpose: str, principal: AuthPrincipal,
                      session: str, grant_id: str) -> dict[str, Any]:
        code = "invalid_csrf" if purpose in {"grant_scope_options_v1", "grant_scope_options_v2"} else "scope_confirmation_changed"
        try:
            if not 40 <= len(token) <= MAX_INTERACTION_TICKET:
                raise OAuthError(code, 403)
            payload = json.loads(self._ticket_cipher().decrypt(token.encode(), ttl=SCOPE_CONFIRMATION_TTL))
            if (payload["purpose"] != purpose or not session_binding_matches(payload, principal, session)
                    or payload["grant_id"] != grant_id or payload["expires_at"] <= int(time.time())):
                raise OAuthError(code, 403)
            return dict(payload)
        except (InvalidToken, ValueError, TypeError, KeyError, UnicodeError) as exc:
            raise OAuthError(code, 403) from exc

    @staticmethod
    def _check_scope_binding(binding: dict[str, Any], current: dict[str, Any]) -> None:
        if binding["expires_at"] <= int(time.time()):
            raise OAuthError("scope_confirmation_changed", 403)
        if any(binding.get(key) != current[key] for key in current if key != "catalog_digest"):
            raise OAuthError("revision_conflict", 409)
        if binding["catalog_digest"] != current["catalog_digest"]:
            raise OAuthError("tool_scope_changed", 409)

    @staticmethod
    def _quota_only_target(grant: dict[str, Any], tool_ids: list[str], policies: list[dict[str, Any]],
                           expires_at: int, rate: int, concurrency: int) -> bool:
        if (expires_at != grant["expires_at"] or set(tool_ids) != set(grant["tools"])
                or (rate == grant["rate_per_minute"] and concurrency == grant["concurrency"])):
            return False
        if any(set(item) - {"server_id", "mode", "access", "server_binding"} for item in policies):
            return False
        def intent(values: list[dict[str, Any]]) -> list[tuple[str, str, str]]:
            return sorted((str(item.get("server_id")), str(item.get("mode")), str(item.get("access"))) for item in values)

        previous = {item["server_id"]: item for item in grant["server_policies"]}
        if any("server_binding" in item and item["server_binding"] != previous.get(item.get("server_id"), {}).get("server_binding")
               for item in policies):
            return False
        return intent(policies) == intent(grant["server_policies"])

    @staticmethod
    def _scope_target(grant: dict[str, Any], catalog: dict[str, dict[str, Any]], visible: dict[str, dict[str, Any]],
                      revision: int, tool_ids: list[str], expires_at: int, rate: int,
                      concurrency: int, server_policies: list[dict[str, Any]] | None = None,
                      preserve_scope: bool = False) -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
        if revision != grant["revision"]:
            raise OAuthError("revision_conflict", 409)
        if ((not tool_ids and not server_policies) or len(tool_ids) > MAX_TOOLS or any(not isinstance(key, str) or not 1 <= len(key) <= 512 for key in tool_ids)
                or len(set(tool_ids)) != len(tool_ids)):
            raise OAuthError("invalid_request")
        if not preserve_scope and any(key in visible and key not in catalog for key in tool_ids):
            raise OAuthError("grant_scope_insufficient", 409)
        if not preserve_scope and not set(tool_ids) <= set(catalog):
            raise OAuthError("tool_scope_changed", 409)
        # 仅配额变更保留已保存快照，不借此次确认重新批准已失效的工具或服务身份。
        tools = dict(grant["tools"]) if preserve_scope else {key: catalog[key] for key in sorted(tool_ids)}
        if len({item["server_id"] for item in tools.values()} | {item["server_id"] for item in server_policies or []}) > 100:
            raise OAuthError("server_scope_limit")
        if not (int(time.time()) < expires_at <= grant["expires_at"]
                and 1 <= rate <= 10000 and 1 <= concurrency <= 100):
            raise OAuthError("grant_limits_can_only_narrow")
        target = {"tool_ids": list(tools), "server_policies": server_policies or [], "expires_at": expires_at,
                  "rate_per_minute": rate, "concurrency": concurrency}
        return tools, target

    @staticmethod
    def _target_digest(target: dict[str, Any]) -> str:
        return hash_secret(json.dumps(target, sort_keys=True, separators=(",", ":")))

    @staticmethod
    def _scope_difference(grant: dict[str, Any], tools: dict[str, dict[str, Any]]) -> tuple[list[str], list[str]]:
        added = [key for key in tools if key not in grant["tools"] or not tool_scope_matches(grant["tools"][key], tools[key])
                 or ("server_binding" in tools[key]
                     and grant["tools"][key].get("server_binding") != tools[key]["server_binding"])]
        removed = [key for key in grant["tools"] if key not in tools or key in added]
        return added, removed

    def _scope_unavailable_servers(self, connection: sqlite3.Connection, principal: AuthPrincipal,
                                   grant: dict[str, Any], client: Any,
                                   catalog: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
        # Diagnostics follow current tool visibility, including the admin's
        # explicit API/Console bypass. Never enumerate another user's services.
        visible = self.access.visible_tools(principal, self.registry.list_definitions(), connection=connection)
        classifications = {(row["server_id"], row["tool_id"]): row for row in
                           connection.execute("SELECT * FROM mcp_tool_classifications").fetchall()}
        groups: dict[str, dict[str, Any]] = {}
        client_scopes = set(json.loads(client["scopes_json"]))
        for tool in visible:
            server_id = tool.metadata.get("server_id")
            if tool.source != "mcp" or not server_id or tool.id in catalog:
                continue
            classification = classifications.get((str(server_id), tool.id))
            if not classification or classification["status"] != "published":
                reason = "classification_not_published"
            elif classification["effective_access"] not in {"read", "write"}:
                reason = "classification_unavailable"
            else:
                scope = "tools.read" if classification["effective_access"] == "read" else "tools.invoke"
                if scope not in grant["scopes"]:
                    reason = "grant_scope_ceiling"
                elif scope not in client_scopes:
                    reason = "client_scope_ceiling"
                else:
                    reason = "classification_unavailable"
            name = tool.metadata.get("server_name")
            group = groups.setdefault(str(server_id), {"server_id": str(server_id),
                "server_name": name.strip() if isinstance(name, str) and name.strip() else None, "counts": {}})
            group["counts"][reason] = group["counts"].get(reason, 0) + 1
        return [{"server_id": group["server_id"], "server_name": group["server_name"],
                 "reasons": [{"code": code, "count": count} for code, count in sorted(group["counts"].items())]}
                for _, group in sorted(groups.items())]

    def scope_options(self, principal: AuthPrincipal, grant_id: str, session: str) -> dict[str, Any]:
        with self.store.transaction() as connection:
            principal = self._console_owner(principal, session)
            grant, client, config = self._live_grant(connection, principal.id, grant_id)
            catalog, _ = self._scope_catalog(connection, principal, grant, client)
            payload = {**self._scope_binding(principal, session, grant, client, config, catalog),
                       "purpose": "grant_scope_options_v1", "expires_at": int(time.time()) + SCOPE_CONFIRMATION_TTL}
            csrf = self._ticket_cipher().encrypt(json.dumps(payload).encode()).decode()
            family_limits: dict[tuple[str, ...], int] = {}
            for row in connection.execute("SELECT scopes_json FROM gate_oauth_families WHERE grant_id=? AND revoked_at IS NULL AND expires_at>?",
                                          (grant_id, int(time.time()))).fetchall():
                scopes = tuple(sorted(set(json.loads(row["scopes_json"])) & set(grant["scopes"]) & set(json.loads(client["scopes_json"]))))
                family_limits[scopes] = family_limits.get(scopes, 0) + 1
            servers: dict[str, dict[str, Any]] = {}
            for item in catalog.values():
                group = servers.setdefault(item["server_id"], {"server_id": item["server_id"],
                    "server_name": item["server_name"], "tool_count": 0, "read_count": 0, "write_count": 0,
                    **origin_fields(item)})
                group["tool_count"] += 1
                group[item["access"] + "_count"] += 1
            for policy in grant["server_policies"]:
                servers.setdefault(policy["server_id"], {"server_id": policy["server_id"], "server_name": None,
                    "tool_count": 0, "read_count": 0, "write_count": 0})
            for item in servers.values():
                try:
                    item["server_binding"] = server_binding(connection, item["server_id"])
                except ValueError:
                    item["server_binding"] = None
            return {"csrf": csrf, "expires_at": payload["expires_at"], "grant_revision": grant["revision"],
                    "server_policies": grant["server_policies"], "servers": list(servers.values()),
                    "scopes": grant["scopes"], "effective_scopes": sorted(set(grant["scopes"]) & set(json.loads(client["scopes_json"]))),
                    "family_scope_limits": [{"scopes": list(scopes), "count": count} for scopes, count in sorted(family_limits.items())],
                    "tools": list(catalog.values()),
                    "unavailable_servers": self._scope_unavailable_servers(connection, principal, grant, client, catalog),
                    "can_review_classifications": self.access.has_control_permission(principal, "classifications.manage")}

    def _candidate_port(self) -> OAuthCandidateCatalogPort:
        if self.candidate_catalog is None:
            raise OAuthError("scope_catalog_unavailable", 503)
        return self.candidate_catalog

    def _candidate_binding(self, connection: sqlite3.Connection, principal: AuthPrincipal, session: str,
                           grant: dict[str, Any], client: Any, config: dict[str, Any],
                           synchronized_generation: int | None = None) -> dict[str, Any]:
        binding = self._scope_binding(principal, session, grant, client, config, {})
        marker = self._candidate_port().revision_marker(connection, principal)
        if synchronized_generation is not None and marker[0] != synchronized_generation:
            raise OAuthError("tool_scope_changed", 409)
        binding["catalog_digest"] = hash_secret(json.dumps([self._candidate_incarnation, marker, principal.roles, principal.permissions,
            grant["scopes"], client["scopes_json"], client["resources_json"], grant["expires_at"],
            grant["rate_per_minute"], grant["concurrency"], self._catalog_digest(grant["tools"]), grant["server_policies"]], sort_keys=True))
        return binding

    @staticmethod
    def _candidate_ceiling(grant: dict[str, Any], client: Any) -> set[str]:
        if "business" not in json.loads(client["resources_json"]):
            raise OAuthError("grant_scope_unavailable", 409)
        return set(grant["scopes"]) & set(json.loads(client["scopes_json"])) & BUSINESS_SCOPES

    @staticmethod
    def _candidate_revision(binding: dict[str, Any]) -> str:
        return hash_secret(json.dumps(binding, sort_keys=True, separators=(",", ":")))

    def scope_catalog(self, principal: AuthPrincipal, grant_id: str, session: str, *, query: str = "",
                      server_id: str = "", access: str = "", view: str = "tools", limit: int = 50,
                      max_bytes: int = 65536, cursor: str | None = None, catalog_revision: str | None = None) -> dict[str, Any]:
        port = self._candidate_port()
        generation = port.synchronize()
        filters = {"query": query, "server_id": server_id, "access": access, "view": view, "limit": limit, "max_bytes": max_bytes}
        with self.store.transaction() as connection:
            principal = self._console_owner(principal, session)
            grant, client, config = self._live_grant(connection, principal.id, grant_id)
            ceiling = self._candidate_ceiling(grant, client)
            binding = self._candidate_binding(connection, principal, session, grant, client, config, generation)
            revision = self._candidate_revision(binding)
            if catalog_revision is not None and catalog_revision != revision:
                raise OAuthError("tool_scope_changed", 409)
            after = ""
            if cursor:
                saved = self._scope_ticket(cursor, "grant_scope_cursor_v2", principal, session, grant_id)
                self._check_scope_binding(saved, binding)
                if saved.get("filters") != filters or not isinstance(saved.get("after"), str):
                    raise OAuthError("scope_catalog_cursor_invalid", 409)
                after = saved["after"]
            page = port.page(connection, principal, ceiling, query=query, server_id=server_id,
                             access=access, view=view, limit=limit, after=after, grant_scopes=set(grant["scopes"]))
            if view == "groups":
                for item in page["items"]:
                    try:
                        item["server_binding"] = server_binding(connection, item["server_id"])
                    except ValueError:
                        item["server_binding"] = None
            expires = min(int(time.time()) + SCOPE_CONFIRMATION_TTL, grant["expires_at"])
            ticket = {**binding, "purpose": "grant_scope_options_v2", "expires_at": expires}
            csrf = self._ticket_cipher().encrypt(json.dumps(ticket).encode()).decode()
            families: dict[tuple[str, ...], int] = {}
            for row in connection.execute("SELECT scopes_json FROM gate_oauth_families WHERE grant_id=? AND revoked_at IS NULL AND expires_at>?",
                                          (grant_id, int(time.time()))):
                family_scopes = tuple(sorted(set(json.loads(row[0])) & ceiling))
                families[family_scopes] = families.get(family_scopes, 0) + 1
            result = {"complete": False, "view": view, "csrf": csrf, "expires_at": expires,
                "grant_revision": grant["revision"], "catalog_revision": revision, "scopes": grant["scopes"],
                "server_policies": grant["server_policies"],
                "effective_scopes": sorted(ceiling), "family_scope_limits": [
                    {"scopes": list(scopes), "count": count} for scopes, count in sorted(families.items())],
                "selection_limits": {"tools": MAX_TOOLS, "mcps": 100},
                "catalog_counts": page["catalog_counts"], "matching_counts": page["matching_counts"],
                "unavailable_counts": page["unavailable_counts"],
                "can_review_classifications": self.access.has_control_permission(principal, "classifications.manage"),
                "items": page["items"], "next_cursor": None}
            while True:
                has_more = page["has_more"] or len(result["items"]) < len(page["items"])
                if has_more and result["items"]:
                    next_ticket = {**ticket, "purpose": "grant_scope_cursor_v2", "filters": filters,
                                   "after": result["items"][-1][page["item_key"]]}
                    result["next_cursor"] = self._ticket_cipher().encrypt(json.dumps(next_ticket).encode()).decode()
                else:
                    result["next_cursor"] = None
                if len(json.dumps(result, ensure_ascii=False).encode()) <= max_bytes:
                    break
                if not result["items"]:
                    raise OAuthError("scope_catalog_output_limit")
                result["items"] = result["items"][:-1]
                if not result["items"]:
                    raise OAuthError("scope_catalog_output_limit")
            self._check_scope_binding(ticket, self._candidate_binding(connection, principal, session, grant, client, config, generation))
            return result

    @staticmethod
    def _validate_draft_ids(ids: list[str]) -> None:
        if (len(ids) > MAX_TOOLS or len(set(ids)) != len(ids)
                or any(not isinstance(key, str) or not 1 <= len(key) <= 512 for key in ids)):
            raise OAuthError("invalid_request")

    def scope_selection(self, principal: AuthPrincipal, grant_id: str, session: str, csrf: str,
                        revision: int, catalog_revision: str, *, mode: str, tool_ids: list[str],
                        server_ids: list[str], checked: bool, metadata_ids: list[str], max_bytes: int = 65536) -> dict[str, Any]:
        self._validate_draft_ids(tool_ids)
        if (mode not in {"ids", "all", "read", "groups"} or len(server_ids) > 100
                or len(set(server_ids)) != len(server_ids) or any(not 1 <= len(key) <= 512 for key in server_ids)
                or len(metadata_ids) > 100 or any(not 1 <= len(key) <= 512 for key in metadata_ids)):
            raise OAuthError("invalid_request")
        port = self._candidate_port()
        generation = port.synchronize()
        saved = self._scope_ticket(csrf, "grant_scope_options_v2", principal, session, grant_id)
        with self.store.transaction() as connection:
            principal = self._console_owner(principal, session)
            grant, client, config = self._live_grant(connection, principal.id, grant_id)
            current = self._candidate_binding(connection, principal, session, grant, client, config, generation)
            self._check_scope_binding(saved, current)
            if revision != grant["revision"] or catalog_revision != self._candidate_revision(current):
                raise OAuthError("revision_conflict", 409)
            ceiling = self._candidate_ceiling(grant, client)
            selected = list(tool_ids)
            if mode in {"all", "read"}:
                selected = port.resolve(connection, principal, ceiling, mode=mode, server_ids=[])
            elif mode == "groups":
                if not server_ids:
                    raise OAuthError("invalid_request")
                if checked:
                    group_ids = port.resolve(connection, principal, ceiling, mode=mode, server_ids=server_ids)
                    selected = sorted(set(selected) | set(group_ids))
                else:
                    known = port.selected(connection, principal, ceiling, selected)
                    group = set(server_ids)
                    removed_ids = {key for key, tool in {**grant["tools"], **known}.items() if tool["server_id"] in group}
                    selected = [key for key in selected if key not in removed_ids]
            if len(selected) > MAX_TOOLS:
                raise OAuthError("scope_selection_tool_limit", 409)
            tools = port.selected(connection, principal, ceiling, selected)
            servers = {tool["server_id"] for tool in tools.values()}
            if len(servers) > 100:
                raise OAuthError("server_scope_limit", 409)
            added, removed = self._scope_difference(grant, tools)
            counts = {"tools": len(tools), "mcps": len(servers),
                      "read": sum(item["access"] == "read" for item in tools.values()),
                      "write": sum(item["access"] == "write" for item in tools.values())}
            groups = [{"server_id": key, "selected_count": sum(item["server_id"] == key for item in tools.values())}
                      for key in sorted(servers)]
            metadata = port.selected(connection, principal, ceiling, metadata_ids) if metadata_ids else dict(list(tools.items())[:50])
            summaries = list(metadata.values())
            while len(json.dumps({"tools": summaries, "group_selected_counts": groups}, ensure_ascii=False).encode()) > max_bytes:
                if not summaries:
                    raise OAuthError("scope_catalog_output_limit")
                summaries.pop()
            result = {"catalog_revision": catalog_revision, "tool_ids": selected, "available_ids": list(tools),
                "unavailable_ids": [key for key in selected if key not in tools], "tools": summaries,
                "selected_counts": counts, "group_selected_counts": groups,
                "difference_summary": {"added": len(added), "removed": len(removed),
                    "added_write": sum(tools[key]["access"] == "write" for key in added),
                    "removed_write": sum(grant["tools"][key]["access"] == "write" for key in removed), "write": counts["write"]}}
            self._check_scope_binding(saved, self._candidate_binding(connection, principal, session, grant, client, config, generation))
            return result

    def preview_scope(self, principal: AuthPrincipal, grant_id: str, session: str, csrf: str,
                      revision: int, tool_ids: list[str], expires_at: int, rate: int, concurrency: int,
                      catalog_revision: str | None = None, *, server_policies: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        paged = catalog_revision is not None
        generation = self._candidate_port().synchronize() if paged else None
        binding = self._scope_ticket(csrf, "grant_scope_options_v2" if paged else "grant_scope_options_v1", principal, session, grant_id)
        with self.store.transaction() as connection:
            principal = self._console_owner(principal, session)
            grant, client, config = self._live_grant(connection, principal.id, grant_id)
            if paged:
                self._validate_draft_ids(tool_ids)
                catalog = self._candidate_port().selected(connection, principal, self._candidate_ceiling(grant, client), tool_ids)
                visible = catalog
                current = self._candidate_binding(connection, principal, session, grant, client, config, generation)
                if catalog_revision != self._candidate_revision(current):
                    raise OAuthError("tool_scope_changed", 409)
            else:
                catalog, visible = self._scope_catalog(connection, principal, grant, client)
                current = self._scope_binding(principal, session, grant, client, config, catalog)
            self._check_scope_binding(binding, current)
            submitted_policies = grant["server_policies"] if server_policies is None else server_policies
            quota_only = self._quota_only_target(grant, tool_ids, submitted_policies, expires_at, rate, concurrency)
            policies = grant["server_policies"] if quota_only else self._scope_policies(connection, principal, grant, client,
                submitted_policies, {key: catalog[key] for key in tool_ids if key in catalog})
            tools, target = self._scope_target(grant, catalog, visible, revision, tool_ids, expires_at, rate, concurrency, policies,
                                               preserve_scope=quota_only)
            if not quota_only:
                tools = self._bind_tool_snapshots(connection, tools)
            target["tool_binding_digest"] = self._target_digest({key: item.get("server_binding") for key, item in tools.items()})
            added, removed = self._scope_difference(grant, tools)
            now = int(time.time())
            connection.execute("DELETE FROM gate_oauth_scope_confirmations WHERE expires_at<=?", (now,))
            existing = connection.execute("SELECT 1 FROM gate_oauth_scope_confirmations WHERE grant_id=?", (grant_id,)).fetchone()
            count = connection.execute("SELECT COUNT(*),SUM(user_id=?) FROM gate_oauth_scope_confirmations", (principal.id,)).fetchone()
            if not existing and (count[0] >= MAX_SCOPE_CONFIRMATIONS or (count[1] or 0) >= MAX_USER_SCOPE_CONFIRMATIONS):
                raise OAuthError("scope_confirmation_capacity", 429)
            payload = {**current, "purpose": "grant_scope_confirmation_v2" if paged else "grant_scope_confirmation_v1", "target_digest": self._target_digest(target),
                       "expires_at": min(now + SCOPE_CONFIRMATION_TTL, grant["expires_at"])}
            token = self._ticket_cipher().encrypt(json.dumps(payload).encode()).decode()
            connection.execute("INSERT INTO gate_oauth_scope_confirmations VALUES(?,?,?,?,?) "
                               "ON CONFLICT(grant_id) DO UPDATE SET user_id=excluded.user_id,session_hash=excluded.session_hash,"
                               "token_hash=excluded.token_hash,expires_at=excluded.expires_at",
                               (grant_id, principal.id, hash_secret(session), hash_secret(token), payload["expires_at"]))
            result = {"confirmation": token, "confirmation_expires_at": payload["expires_at"], **target, "added": added, "removed": removed,
                    "previous_tools": list(grant["tools"].values()), "tools": list(tools.values()),
                    "previous_server_policies": grant["server_policies"],
                    "previous_rate_per_minute": grant["rate_per_minute"], "previous_concurrency": grant["concurrency"]}
            if paged:
                self._check_scope_binding(binding, self._candidate_binding(connection, principal, session, grant, client, config, generation))
                result["previous_tools"] = []
                result["tools"] = list(tools.values())[:50]
                while len(json.dumps(result["tools"], ensure_ascii=False).encode()) > 65536:
                    result["tools"].pop()
                result["difference_summary"] = {"added": len(added), "removed": len(removed),
                    "added_write": sum(tools[key]["access"] == "write" for key in added),
                    "removed_write": sum(grant["tools"][key]["access"] == "write" for key in removed),
                    "write": sum(item["access"] == "write" for item in tools.values())}
            return result

    def update_scope(self, principal: AuthPrincipal, grant_id: str, session: str, confirmation: str,
                     revision: int, tool_ids: list[str], expires_at: int, rate: int, concurrency: int,
                     catalog_revision: str | None = None, *, server_policies: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        paged = catalog_revision is not None
        generation = self._candidate_port().synchronize() if paged else None
        binding = self._scope_ticket(confirmation, "grant_scope_confirmation_v2" if paged else "grant_scope_confirmation_v1", principal, session, grant_id)
        with self.store.transaction() as connection:
            principal = self._console_owner(principal, session)
            grant, client, config = self._live_grant(connection, principal.id, grant_id)
            if paged:
                self._validate_draft_ids(tool_ids)
                catalog = self._candidate_port().selected(connection, principal, self._candidate_ceiling(grant, client), tool_ids)
                visible = catalog
                current = self._candidate_binding(connection, principal, session, grant, client, config, generation)
                if catalog_revision != self._candidate_revision(current):
                    raise OAuthError("tool_scope_changed", 409)
                self._check_scope_binding(binding, current)
            else:
                catalog, visible = self._scope_catalog(connection, principal, grant, client)
                self._check_scope_binding(binding, self._scope_binding(principal, session, grant, client, config, catalog))
            submitted_policies = grant["server_policies"] if server_policies is None else server_policies
            quota_only = self._quota_only_target(grant, tool_ids, submitted_policies, expires_at, rate, concurrency)
            policies = grant["server_policies"] if quota_only else self._scope_policies(connection, principal, grant, client,
                submitted_policies, {key: catalog[key] for key in tool_ids if key in catalog})
            tools, target = self._scope_target(grant, catalog, visible, revision, tool_ids, expires_at, rate, concurrency, policies,
                                               preserve_scope=quota_only)
            if not quota_only:
                tools = self._bind_tool_snapshots(connection, tools)
            target["tool_binding_digest"] = self._target_digest({key: item.get("server_binding") for key, item in tools.items()})
            if binding["target_digest"] != self._target_digest(target):
                raise OAuthError("scope_confirmation_changed", 409)
            pending = connection.execute("SELECT * FROM gate_oauth_scope_confirmations WHERE grant_id=? AND user_id=?",
                                         (grant_id, principal.id)).fetchone()
            if (not pending or pending["expires_at"] <= int(time.time())
                    or not hmac.compare_digest(pending["token_hash"], hash_secret(confirmation))
                    or not hmac.compare_digest(pending["session_hash"], hash_secret(session))):
                raise OAuthError("scope_confirmation_changed", 409)
            added, removed = self._scope_difference(grant, tools)
            if paged:
                self._check_scope_binding(binding, self._candidate_binding(connection, principal, session, grant, client, config, generation))
            if connection.execute("UPDATE gate_oauth_grants SET tools_json=?,server_policies_json=?,expires_at=?,rate_per_minute=?,concurrency=?,revision=revision+1 "
                                  "WHERE id=? AND user_id=? AND revision=? AND revoked_at IS NULL",
                                  (json.dumps(tools), json.dumps(policies), expires_at, rate, concurrency, grant_id, principal.id, revision)).rowcount != 1:
                raise OAuthError("revision_conflict", 409)
            connection.execute("DELETE FROM gate_oauth_scope_confirmations WHERE grant_id=?", (grant_id,))
            ObservabilityStore(self.store.database).emit_event("gate.oauth.grant_scope_updated", source="oauth", subject_type="oauth",
                subject_id=grant_id, payload={"actor_id": principal.id, "client_id": client["id"], "previous_revision": revision,
                    "revision": revision + 1, "added_tool_ids": added, "removed_tool_ids": removed,
                    "previous_server_policies": grant["server_policies"], "server_policies": policies,
                    "previous_rate_per_minute": grant["rate_per_minute"], "rate_per_minute": rate,
                    "previous_concurrency": grant["concurrency"], "concurrency": concurrency,
                    "target_digest": self._target_digest(target), "scopes_unchanged": True}, connection=connection)
            return self.store.grant(connection.execute("SELECT * FROM gate_oauth_grants WHERE id=?", (grant_id,)).fetchone())

    def consent_context(self, interaction: str, browser: str, session: str | None) -> dict[str, Any]:
        csrf = self._ticket(interaction, browser)["csrf"]
        with self.store.transaction() as connection:
            row, request = self.interaction(connection, interaction, browser)
            client = connection.execute("SELECT name FROM gate_oauth_clients WHERE id=?",
                                        (request["client_id"],)).fetchone()
        principal = self.session_principal(session, resource=request["resource"])
        catalog = self.catalog(principal, request["scopes"], resource=request["resource"]) if principal and not row["completed"] else {}
        with self.store.transaction() as connection:
            row, request = self.interaction(connection, interaction, browser)
            if not row["completed"]:
                if principal is None:
                    connection.execute("DELETE FROM gate_oauth_interactions WHERE id_hash=? AND completed=0", (hash_secret(interaction),))
                else:
                    if self.resource_policy(request["resource"], connection)["kind"] == "business":
                        catalog = self._bind_tool_snapshots(connection, catalog, skip_unavailable=True)
                    stored = connection.execute("SELECT user_id FROM gate_oauth_interactions WHERE id_hash=?", (hash_secret(interaction),)).fetchone()
                    if stored and stored["user_id"] != principal.id:
                        connection.execute("DELETE FROM gate_oauth_interactions WHERE id_hash=?", (hash_secret(interaction),))
                        stored = None
                    if not stored:
                        self._admit_authenticated(connection, principal.id, request["client_id"])
                        connection.execute("INSERT INTO gate_oauth_interactions "
                                           "(id_hash,browser_hash,csrf_hash,request_json,expires_at,user_id,client_id) VALUES(?,?,?,?,?,?,?)",
                                           (hash_secret(interaction), hash_secret(browser), hash_secret(csrf), json.dumps(request),
                                            row["expires_at"], principal.id, request["client_id"]))
                    bindings: dict[str, str] = {}
                    if self.resource_policy(request["resource"], connection)["kind"] == "business":
                        for tool in catalog.values():
                            try:
                                bindings[tool["server_id"]] = server_binding(connection, tool["server_id"])
                            except ValueError:
                                continue
                    connection.execute("UPDATE gate_oauth_interactions SET catalog_json=? WHERE id_hash=?",
                                       (json.dumps({"user_id": principal.id, "tools": catalog, "server_bindings": bindings}), hash_secret(interaction)))
        return {"csrf": csrf, "completed": bool(row["completed"]), "expires_at": row["expires_at"],
                "phase": "completed" if row["completed"] else "authenticated" if principal else "preauth",
                "client": {"id": request["client_id"], "name": client["name"]},
                "resource": request["resource"], "scopes": request["scopes"],
                "resource_kind": self.resource_policy(request["resource"])["kind"],
                "user": {"id": principal.id, "username": principal.username,
                         "display_name": principal.display_name} if principal else None,
                "tools": list(catalog.values()), "max_grant_days": 30,
                "server_bindings": bindings if principal and not row["completed"] else {},
                "default_rate_per_minute": 6000 if request["resource"] == self.store.config()["resource"] else 30,
                "default_concurrency": 100 if request["resource"] == self.store.config()["resource"] else 1,
                "access_seconds": ACCESS_TTL, "refresh_days": 30}

    def release_interaction(self, interaction: str, browser: str, csrf: str) -> None:
        with self.store.transaction() as connection:
            self.interaction(connection, interaction, browser, csrf)
            connection.execute("DELETE FROM gate_oauth_interactions WHERE id_hash=? AND completed=0", (hash_secret(interaction),))

    def consent(self, interaction: str, browser: str, csrf: str, principal: AuthPrincipal | None,
                tool_ids: list[str], grant_days: int, rate: int, concurrency: int, *, deny: bool = False,
                management_targets: dict[str, list[str]] | None = None,
                server_policies: list[dict[str, Any]] | None = None) -> str:
        if not deny and principal is None:
            raise OAuthError("login_required", 401)
        if not deny and ((not tool_ids and not server_policies) or len(tool_ids) > MAX_TOOLS or len(set(tool_ids)) != len(tool_ids)
                or not 1 <= grant_days <= 30 or not 1 <= rate <= 10000 or not 1 <= concurrency <= 100):
            raise OAuthError("invalid_consent")
        with self.store.transaction() as connection:
            _, request = self.interaction(connection, interaction, browser, csrf)
        current = self.catalog(principal, request["scopes"], resource=request["resource"]) if principal and not deny else {}
        code, grant_id = secrets.token_urlsafe(32), uuid4().hex
        with self.store.transaction() as connection:
            row, request = self.interaction(connection, interaction, browser, csrf)
            if row["completed"]:
                raise OAuthError("authorization_completed", 409)
            if deny:
                self._complete(connection, interaction, row, request, principal.id if principal else None)
                return callback(request, request["issuer"], error="access_denied")
            assert principal is not None
            management = self.resource_policy(request["resource"], connection)["kind"] == "management"
            targets: dict[str, list[str]] = {}
            if management:
                current = self.catalog(principal, request["scopes"], resource=request["resource"], connection=connection)
                try:
                    targets = normalize_management_targets(management_targets)
                except ValueError:
                    raise OAuthError("invalid_management_targets") from None
            elif management_targets:
                raise OAuthError("invalid_management_targets")
            offered = json.loads(row["catalog_json"])
            if not management:
                current = self._bind_tool_snapshots(connection, {key: current[key] for key in tool_ids if key in current})
            if offered.get("user_id") != principal.id or any(
                    tool_id not in current or not tool_scope_matches(offered.get("tools", {}).get(tool_id, {}), current[tool_id])
                    or (offered.get("tools", {}).get(tool_id, {}).get("server_binding") != current[tool_id].get("server_binding"))
                    for tool_id in tool_ids):
                raise OAuthError("tool_scope_changed", 409)
            tools = {tool_id: current[tool_id] for tool_id in tool_ids}
            client = connection.execute("SELECT * FROM gate_oauth_clients WHERE id=?", (request["client_id"],)).fetchone()
            policies = self._scope_policies(connection, principal,
                {"target_revision": 1 if management else 0, "scopes": request["scopes"]}, client, server_policies or [], tools)
            if any(offered.get("server_bindings", {}).get(item["server_id"]) != item["server_binding"] for item in policies):
                raise OAuthError("tool_scope_changed", 409)
            granted_scopes = sorted({"tools.read" if value["access"] == "read" else "tools.invoke"
                                     for value in tools.values()} | ({"tools.read"} if policies else set())
                                    | ({"tools.invoke"} if any(item["access"] == "write" for item in policies) else set()))
            if management:
                granted_scopes = sorted({"operations.manage"}
                    | ({"tools.invoke"} if "tools.invoke" in granted_scopes else set())
                    | ({"credentials.manage.system"} if set(tools) & CREDENTIAL_MANAGEMENT_TOOL_IDS else set()))
            if len({item["server_id"] for item in tools.values()} | {item["server_id"] for item in policies}) > 100:
                raise OAuthError("server_scope_limit")
            if connection.execute("SELECT COUNT(*) FROM gate_oauth_grants WHERE user_id=?", (principal.id,)).fetchone()[0] >= 1000:
                raise OAuthError("grant_limit", 409)
            now = int(time.time())
            connection.execute("INSERT INTO gate_oauth_grants "
                               "(id,user_id,client_id,resource,scopes_json,tools_json,expires_at,rate_per_minute,concurrency,"
                               "revoked_at,revision,created_at,management_targets_json,target_revision,server_policies_json) "
                               "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                               (grant_id, principal.id, request["client_id"], request["resource"],
                                json.dumps(granted_scopes), json.dumps(tools), now + grant_days * 86400,
                                rate, concurrency, None, 1, now, json.dumps(targets), 1 if management else 0, json.dumps(policies)))
            if policies:
                ObservabilityStore(self.store.database).emit_event("gate.oauth.grant_server_policies_created", source="oauth",
                    subject_type="oauth", subject_id=grant_id, payload={"actor_id": principal.id,
                        "client_id": request["client_id"], "server_policies": policies,
                        "rate_per_minute": rate, "concurrency": concurrency}, connection=connection)
            connection.execute("INSERT INTO gate_oauth_codes VALUES(?,?,?,?,?,?,?,NULL)",
                               (hash_secret(code), grant_id, request["client_id"], request["redirect_uri"],
                                request["resource"], request["code_challenge"], now + CODE_TTL))
            self._complete(connection, interaction, row, request, principal.id, grant_id)
        return callback(request, request["issuer"], code=code)

    def authenticate_client(self, connection: sqlite3.Connection, client_id: str, secret: str) -> Any:
        row = connection.execute("SELECT * FROM gate_oauth_clients WHERE id=?", (client_id,)).fetchone()
        expected = row["secret_hash"] if row else "0" * 64
        if not hmac.compare_digest(expected, hash_secret(secret)) or not secret or not row or not row["enabled"]:
            raise OAuthError("invalid_client", 401)
        return row

    def validate_client_credentials(self, client_id: str, secret: str) -> None:
        # The public protocol's low-cost admission read does not take SQLite's
        # writer lock. Token/revoke still authenticate again in their mutation
        # transaction, including after any admission wait or concurrent rotation.
        with self.store.database.session() as connection:
            self.ready_config(connection)
            self.authenticate_client(connection, client_id, secret)

    def _active_grant(self, connection: sqlite3.Connection, grant_id: str, client: Any,
                      resource: str, now: int) -> dict[str, Any]:
        policy = self.resource_policy(resource, connection)
        row = connection.execute("SELECT g.*,u.status,u.must_change_password FROM gate_oauth_grants g "
                                 "JOIN users u ON u.id=g.user_id WHERE g.id=?", (grant_id,)).fetchone()
        if (not row or row["revoked_at"] is not None or row["expires_at"] <= now or row["status"] != "active"
                or row["must_change_password"] or row["client_id"] != client["id"] or row["resource"] != resource
                or policy["kind"] not in json.loads(client["resources_json"])):
            raise OAuthError("invalid_grant")
        grant = self.store.grant(row)
        if policy["kind"] == "management":
            owner = connection.execute("SELECT * FROM users WHERE id=?", (grant["user_id"],)).fetchone()
            if "admin" not in self.auth._roles_for_user(grant["user_id"]):
                raise OAuthError("management_admin_required", 403)
            self.management_owner(self.auth._build_principal(owner, auth_type="session"), connection=connection)
            if "operations.manage" not in set(grant["scopes"]) & set(json.loads(client["scopes_json"])):
                raise OAuthError("invalid_grant")
        if not set(grant["scopes"]) & set(json.loads(client["scopes_json"])):
            raise OAuthError("invalid_grant")
        return grant

    def _sign(self, connection: sqlite3.Connection, grant: dict[str, Any], family: dict[str, Any],
              scopes: list[str], now: int) -> tuple[str, int]:
        row = connection.execute("SELECT * FROM gate_oauth_keys WHERE active=1").fetchone()
        if not row:
            raise OAuthError("signing_key_unavailable", 503)
        try:
            private = serialization.load_pem_private_key(
                self._fernet().decrypt(row["encrypted_private"].encode()), password=None)
            if not isinstance(private, rsa.RSAPrivateKey):
                raise OAuthError("signing_key_unavailable", 503)
            expires_at = min(now + ACCESS_TTL, grant["expires_at"], family["expires_at"])
            claims = {"iss": self.store.config(connection)["issuer"], "sub": grant["user_id"],
                      "aud": grant["resource"], "client_id": grant["client_id"], "gid": grant["id"],
                      "fid": family["id"], "scope": " ".join(scopes), "iat": now, "nbf": now,
                      "exp": expires_at, "jti": uuid4().hex, "token_use": "access"}
            return jwt.encode(claims, private, algorithm="RS256", headers={"kid": row["kid"], "typ": "at+jwt"}), expires_at - now
        except (InvalidToken, ValueError, TypeError) as exc:
            raise OAuthError("signing_key_unavailable", 503) from exc

    def token(self, fields: dict[str, str], client_id: str, secret: str) -> dict[str, Any]:
        refresh, error = secrets.token_urlsafe(48), None
        with self.store.transaction() as connection:
            # Lock admission may wait. Exchange deadlines use the time after
            # acquisition, never a stale timestamp from request arrival.
            now = int(time.time())
            self.ready_config(connection)
            client = self.authenticate_client(connection, client_id, secret)
            resource = fields.get("resource", "")
            policy = self.resource_policy(resource, connection)
            if policy["kind"] not in json.loads(client["resources_json"]):
                raise OAuthError("invalid_target")
            if fields.get("grant_type") == "authorization_code":
                row = connection.execute("SELECT * FROM gate_oauth_codes WHERE code_hash=?",
                                         (hash_secret(fields.get("code", "")),)).fetchone()
                verifier = fields.get("code_verifier", "")
                challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
                if (not row
                        or row["client_id"] != client_id or row["redirect_uri"] != fields.get("redirect_uri")
                        or row["resource"] != resource or not PKCE_VERIFIER.fullmatch(verifier)
                        or not hmac.compare_digest(challenge, row["challenge"])):
                    raise OAuthError("invalid_grant")
                grant = self._active_grant(connection, row["grant_id"], client, resource, now)
                if row["consumed_at"] is not None:
                    connection.execute("UPDATE gate_oauth_families SET revoked_at=? WHERE grant_id=? AND revoked_at IS NULL",
                                       (now, grant["id"]))
                    error = OAuthError("invalid_grant")
                else:
                    if row["expires_at"] <= now:
                        raise OAuthError("invalid_grant")
                    scopes = sorted(set(grant["scopes"]) & set(json.loads(client["scopes_json"])) & policy["allowed_scopes"])
                    family = {"id": uuid4().hex, "expires_at": min(now + REFRESH_TTL, grant["expires_at"])}
                    connection.execute("UPDATE gate_oauth_codes SET consumed_at=? WHERE code_hash=? AND consumed_at IS NULL",
                                       (now, row["code_hash"]))
                    connection.execute("INSERT INTO gate_oauth_families VALUES(?,?,?,?,NULL)",
                                       (family["id"], grant["id"], json.dumps(scopes), family["expires_at"]))
            elif fields.get("grant_type") == "refresh_token":
                row = connection.execute("SELECT r.*,f.grant_id,f.scopes_json,f.expires_at,f.revoked_at "
                                         "FROM gate_oauth_refresh r JOIN gate_oauth_families f ON f.id=r.family_id "
                                         "WHERE r.token_hash=?", (hash_secret(fields.get("refresh_token", "")),)).fetchone()
                if not row:
                    raise OAuthError("invalid_grant")
                grant = self._active_grant(connection, row["grant_id"], client, resource, now)
                if row["consumed_at"] is not None:
                    # Commit this revocation before returning invalid_grant. Raising
                    # inside this transaction would accidentally roll it back.
                    connection.execute("UPDATE gate_oauth_families SET revoked_at=? WHERE id=?", (now, row["family_id"]))
                    error = OAuthError("invalid_grant")
                elif row["revoked_at"] is not None or row["expires_at"] <= now:
                    raise OAuthError("invalid_grant")
                if not error:
                    family = {"id": row["family_id"], "expires_at": row["expires_at"]}
                    ceiling = set(json.loads(row["scopes_json"])) & set(grant["scopes"]) & set(json.loads(client["scopes_json"])) & policy["allowed_scopes"]
                    scopes = scope_set(fields["scope"]) if "scope" in fields else sorted(ceiling)
                    if not set(scopes) <= ceiling or not scopes or (policy["kind"] == "management" and "operations.manage" not in scopes):
                        raise OAuthError("invalid_scope")
                    if connection.execute("SELECT COUNT(*) FROM gate_oauth_refresh WHERE family_id=?",
                                          (family["id"],)).fetchone()[0] >= 10000:
                        connection.execute("UPDATE gate_oauth_families SET revoked_at=? WHERE id=?", (now, family["id"]))
                        error = OAuthError("invalid_grant")
                    else:
                        connection.execute("UPDATE gate_oauth_refresh SET consumed_at=? WHERE token_hash=?",
                                           (now, row["token_hash"]))
                        connection.execute("UPDATE gate_oauth_families SET scopes_json=? WHERE id=?",
                                           (json.dumps(scopes), family["id"]))
            else:
                raise OAuthError("unsupported_grant_type")
            if not error:
                access_token, expires_in = self._sign(connection, grant, family, scopes, now)
                connection.execute("INSERT INTO gate_oauth_refresh VALUES(?,?,NULL,?)",
                                   (hash_secret(refresh), family["id"], now))
        if error:
            raise error
        return {"access_token": access_token, "token_type": "Bearer", "expires_in": expires_in,
                "refresh_token": refresh, "scope": " ".join(scopes), "resource": resource}

    def _claims(self, token: str, *, expected_resource: str | None = None) -> dict[str, Any]:
        config = self.resource_policy(expected_resource or self.ready_config()["resource"])
        try:
            if not token or len(token) > 16384 or token.count(".") != 2:
                raise OAuthError("invalid_token", 401)
            header = jwt.get_unverified_header(token)
            if (header.get("alg") != "RS256" or header.get("typ") != "at+jwt"
                    or any(key in header for key in ("jku", "jwk", "x5u", "crit"))):
                raise OAuthError("invalid_token", 401)
            row = self.store.database.query_one("SELECT * FROM gate_oauth_keys WHERE kid=? AND (active=1 OR retire_at>?)",
                                               (header.get("kid"), int(time.time())))
            if not row:
                raise OAuthError("invalid_token", 401)
            public = jwt.algorithms.RSAAlgorithm.from_jwk(row["public_json"])
            if not isinstance(public, rsa.RSAPublicKey):
                raise OAuthError("invalid_token", 401)
            claims = jwt.decode(token, public, algorithms=["RS256"], audience=config["resource"], issuer=config["issuer"],
                                options={"require": ["iss", "sub", "aud", "exp", "iat", "nbf", "client_id", "gid", "fid", "scope", "jti"]})
            if (claims["aud"] != config["resource"] or claims.get("token_use") != "access"
                    or any(not isinstance(claims[key], str) or not 1 <= len(claims[key]) <= 256
                           for key in ("sub", "client_id", "gid", "fid", "jti"))
                    or any(not isinstance(claims[key], int) or isinstance(claims[key], bool) for key in ("exp", "iat", "nbf"))
                    or claims["exp"] - claims["iat"] > ACCESS_TTL):
                raise OAuthError("invalid_token", 401)
            if not isinstance(claims["scope"], str):
                raise OAuthError("invalid_token", 401)
            scope_set(claims["scope"])
            return claims
        except (jwt.PyJWTError, ValueError, TypeError, KeyError, OverflowError, sqlite3.Error) as exc:
            raise OAuthError("invalid_token", 401) from exc

    def verify(self, token: str, *, expected_resource: str | None = None) -> AuthPrincipal:
        claims = self._claims(token, expected_resource=expected_resource)
        return self._verified_principal(claims)

    def refresh_verified_principal(self, principal: AuthPrincipal) -> AuthPrincipal:
        """Recheck an authenticated in-process proof; never accept this from arguments."""
        if (not principal.oauth_builtin or principal.auth_type != "oauth"
                or principal.oauth_issuer != self.store.config()["issuer"]):
            raise OAuthError("invalid_token", 401)
        return self._verified_principal({"exp": principal.oauth_token_expires_at,
            "client_id": principal.oauth_client_id, "gid": principal.external_grant_id,
            "aud": principal.oauth_resource, "fid": principal.oauth_family_id,
            "sub": principal.id, "scope": " ".join(principal.scopes), "iss": principal.oauth_issuer})

    def _verified_principal(self, claims: dict[str, Any]) -> AuthPrincipal:
        with self.store.transaction() as connection:
            now = int(time.time())
            if claims["exp"] <= now:
                raise OAuthError("invalid_token", 401)
            client = connection.execute("SELECT * FROM gate_oauth_clients WHERE id=? AND enabled=1",
                                        (claims["client_id"],)).fetchone()
            if not client:
                raise OAuthError("invalid_token", 401)
            grant = self._active_grant(connection, claims["gid"], client, claims["aud"], now)
            family = connection.execute("SELECT * FROM gate_oauth_families WHERE id=? AND grant_id=?",
                                        (claims["fid"], grant["id"])).fetchone()
            if (claims["sub"] != grant["user_id"] or not family or family["revoked_at"] is not None
                    or family["expires_at"] <= now):
                raise OAuthError("invalid_token", 401)
            row = connection.execute("SELECT * FROM users WHERE id=?", (grant["user_id"],)).fetchone()
        principal = self.auth._build_principal(row, auth_type="session")
        policy = self.resource_policy(claims["aud"])
        if policy["kind"] == "management":
            principal = self.management_owner(principal)
        elif not self.access.has_control_permission(principal, "credentials.manage.self"):
            raise OAuthError("invalid_token", 401)
        scopes = sorted(set(scope_set(claims["scope"])) & set(grant["scopes"]) &
                        set(json.loads(client["scopes_json"])) & set(json.loads(family["scopes_json"])))
        scopes = sorted(set(scopes) & policy["allowed_scopes"])
        if policy["kind"] == "management" and "operations.manage" not in scopes:
            raise OAuthError("invalid_token", 401)
        tools = self._grant_tools(principal, grant, scopes)
        return replace(principal, auth_type="oauth", scopes=tuple(scopes), delegated_scopes=tuple(scopes),
                       external_grant_id=grant["id"], external_tool_ids=tuple(tools),
                       external_server_ids=tuple(sorted({value["server_id"] for value in tools.values()})),
                       external_access=tuple(sorted({value["access"] for value in tools.values()})),
                       external_expires_at=datetime.fromtimestamp(min(claims["exp"], grant["expires_at"]), timezone.utc).isoformat(),
                       external_rate_per_minute=grant["rate_per_minute"], external_concurrency=grant["concurrency"],
                       oauth_builtin=True, oauth_issuer=claims["iss"], oauth_resource=claims["aud"], oauth_client_id=client["id"],
                       oauth_family_id=family["id"], oauth_token_expires_at=claims["exp"], oauth_target_revision=grant["target_revision"],
                       oauth_tool_snapshots=tuple(sorted((key, value["snapshot"]) for key, value in tools.items())))

    def management_authority(self, context: ToolInvocationContext, tool_id: str, *, write: bool = False,
                             target_id: str | None = None, action: str | None = None,
                             connection: sqlite3.Connection | None = None) -> dict[str, Any]:
        """Recheck verified proof at dispatch/worker boundaries; never persist a bearer."""
        with (nullcontext(connection) if connection is not None else self.store.database.session()) as current:
            config = self.resource_policy(self.store.management_config(current)["resource"], current)
            now = int(time.time())
            if (context.auth_type != "oauth" or not context.oauth_builtin or config["kind"] != "management"
                    or context.oauth_issuer != config["issuer"] or context.oauth_resource != config["resource"]
                    or context.oauth_token_expires_at <= now or tool_id not in MANAGEMENT_TOOL_IDS):
                raise OAuthError("management_authorization_invalid", 403)
            client = current.execute("SELECT * FROM gate_oauth_clients WHERE id=? AND enabled=1", (context.oauth_client_id,)).fetchone()
            if not client:
                raise OAuthError("management_authorization_invalid", 403)
            grant = self._active_grant(current, context.oauth_grant_id or "", client, config["resource"], now)
            family = current.execute("SELECT * FROM gate_oauth_families WHERE id=? AND grant_id=?", (context.oauth_family_id, grant["id"])).fetchone()
            if (grant["user_id"] != context.actor_id or not family or family["revoked_at"] is not None
                    or family["expires_at"] <= now or context.oauth_target_revision != grant["target_revision"]):
                raise OAuthError("management_authorization_invalid", 403)
            user = current.execute("SELECT * FROM users WHERE id=?", (context.actor_id,)).fetchone()
            owner = self.management_owner(self.auth._build_principal(user, auth_type="session"), connection=current)
            scopes = (set(context.scopes) & set(grant["scopes"]) & set(json.loads(client["scopes_json"]))
                      & set(json.loads(family["scopes_json"])) & set(context.permissions) & set(owner.permissions))
            if context.delegated_scopes is not None:
                scopes &= set(context.delegated_scopes)
            if not management_tool_permissions(tool_id) <= scopes or (write and "tools.invoke" not in scopes):
                raise OAuthError("management_scope_insufficient", 403)
            catalog = self._grant_tools(owner, grant, sorted(scopes), connection=current)
            saved, offered = grant["tools"].get(tool_id), catalog.get(tool_id)
            proof = dict(context.oauth_tool_snapshots).get(tool_id)
            if (not saved or not offered or not tool_scope_matches(saved, offered) or proof != offered["snapshot"]
                    or (offered["access"] == "write" and "tools.invoke" not in scopes)):
                raise OAuthError("management_tool_not_authorized", 403)
            if target_id is not None:
                actions = set(grant["management_targets"].get(target_id, [])) & management_tool_actions(tool_id)
                if not actions or (action is not None and action not in actions):
                    raise OAuthError("management_target_not_authorized", 403)
            return grant

    def _management_console_owner(self, principal: AuthPrincipal, session: str,
                                  connection: sqlite3.Connection) -> AuthPrincipal:
        current = live_console_session(self.auth, principal, session)
        if current is None:
            raise OAuthError("session_required", 403)
        current = self.management_owner(current, connection=connection)
        if "tools.invoke" not in current.permissions:
            raise OAuthError("management_scope_insufficient", 403)
        return current

    def _management_target_binding(self, connection: sqlite3.Connection, principal: AuthPrincipal,
                                   session: str, grant_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
        config = self.resource_policy(self.store.management_config(connection)["resource"], connection)
        row = connection.execute("SELECT * FROM gate_oauth_grants WHERE id=? AND user_id=? AND resource=?",
                                 (grant_id, principal.id, config["resource"])).fetchone()
        if not row:
            raise OAuthError("grant_not_found", 404)
        client = connection.execute("SELECT * FROM gate_oauth_clients WHERE id=? AND enabled=1", (row["client_id"],)).fetchone()
        if not client:
            raise OAuthError("grant_inactive", 409)
        grant = self._active_grant(connection, grant_id, client, config["resource"], int(time.time()))
        if "operations.manage" not in set(grant["scopes"]) & set(json.loads(client["scopes_json"])):
            raise OAuthError("grant_inactive", 409)
        binding = {**session_binding(principal, session), "grant_id": grant_id, "grant_revision": grant["revision"],
                   "target_revision": grant["target_revision"], "client_revision": client["revision"],
                   "config_revision": config["revision"], "management_revision": config["management_revision"],
                   "targets_digest": self._target_digest(grant["management_targets"]), "tools_digest": self._target_digest(grant["tools"])}
        return grant, binding

    def _management_target_ticket(self, token: str, purpose: str, principal: AuthPrincipal, session: str,
                                  grant_id: str) -> dict[str, Any]:
        try:
            if not 40 <= len(token) <= MAX_INTERACTION_TICKET:
                raise ValueError
            binding = json.loads(self._ticket_cipher().decrypt(token.encode()))
            if (not isinstance(binding, dict) or binding.get("purpose") != purpose
                    or not session_binding_matches(binding, principal, session) or binding.get("grant_id") != grant_id
                    or not isinstance(binding.get("expires_at"), int) or binding["expires_at"] <= int(time.time())):
                raise ValueError
            return binding
        except (InvalidToken, ValueError, TypeError, KeyError, UnicodeError):
            raise OAuthError("invalid_management_confirmation", 403) from None

    @staticmethod
    def _check_management_target_binding(binding: dict[str, Any], current: dict[str, Any],
                                         revision: int, target_revision: int) -> None:
        if revision != current["grant_revision"] or target_revision != current["target_revision"]:
            raise OAuthError("revision_conflict", 409)
        if any(binding.get(key) != value for key, value in current.items()):
            raise OAuthError("management_confirmation_changed", 409)

    def management_target_options(self, principal: AuthPrincipal, session: str, grant_id: str) -> dict[str, Any]:
        with self.store.transaction() as connection:
            principal = self._management_console_owner(principal, session, connection)
            grant, binding = self._management_target_binding(connection, principal, session, grant_id)
            expires = min(int(time.time()) + SCOPE_CONFIRMATION_TTL, grant["expires_at"])
            csrf = self._ticket_cipher().encrypt(json.dumps({**binding, "purpose": "management_target_options_v1", "expires_at": expires}).encode()).decode()
            return {"csrf": csrf, "expires_at": expires, "expected_revision": grant["revision"],
                    "expected_target_revision": grant["target_revision"], "targets": grant["management_targets"],
                    "scopes": grant["scopes"], "tool_ids": sorted(grant["tools"])}

    def preview_management_targets(self, principal: AuthPrincipal, session: str, grant_id: str, csrf: str,
                                   revision: int, target_revision: int, targets: dict[str, list[str]]) -> dict[str, Any]:
        supplied = self._management_target_ticket(csrf, "management_target_options_v1", principal, session, grant_id)
        try:
            targets = normalize_management_targets(targets, allow_empty=True)
        except ValueError:
            raise OAuthError("invalid_management_targets") from None
        with self.store.transaction() as connection:
            principal = self._management_console_owner(principal, session, connection)
            grant, binding = self._management_target_binding(connection, principal, session, grant_id)
            self._check_management_target_binding(supplied, binding, revision, target_revision)
            now = int(time.time())
            connection.execute("DELETE FROM gate_oauth_scope_confirmations WHERE expires_at<=?", (now,))
            exists = connection.execute("SELECT 1 FROM gate_oauth_scope_confirmations WHERE grant_id=?", (grant_id,)).fetchone()
            counts = connection.execute("SELECT COUNT(*),SUM(user_id=?) FROM gate_oauth_scope_confirmations", (principal.id,)).fetchone()
            if not exists and (counts[0] >= MAX_SCOPE_CONFIRMATIONS or (counts[1] or 0) >= MAX_USER_SCOPE_CONFIRMATIONS):
                raise OAuthError("scope_confirmation_capacity", 429)
            expires = min(now + SCOPE_CONFIRMATION_TTL, grant["expires_at"])
            token = self._ticket_cipher().encrypt(json.dumps({**binding, "purpose": "management_target_confirmation_v1",
                "target_digest": self._target_digest(targets), "expires_at": expires}).encode()).decode()
            connection.execute("INSERT INTO gate_oauth_scope_confirmations VALUES(?,?,?,?,?) ON CONFLICT(grant_id) DO UPDATE SET "
                "user_id=excluded.user_id,session_hash=excluded.session_hash,token_hash=excluded.token_hash,expires_at=excluded.expires_at",
                (grant_id, principal.id, hash_secret(session), hash_secret(token), expires))
            return {"confirmation": token, "confirmation_expires_at": expires, "expected_revision": revision,
                    "expected_target_revision": target_revision, "previous_targets": grant["management_targets"],
                    "targets": targets, "scopes_unchanged": True, "tools_unchanged": True}

    def update_management_targets(self, principal: AuthPrincipal, session: str, grant_id: str, confirmation: str,
                                  revision: int, target_revision: int, targets: dict[str, list[str]]) -> dict[str, Any]:
        supplied = self._management_target_ticket(confirmation, "management_target_confirmation_v1", principal, session, grant_id)
        try:
            targets = normalize_management_targets(targets, allow_empty=True)
        except ValueError:
            raise OAuthError("invalid_management_targets") from None
        with self.store.transaction() as connection:
            principal = self._management_console_owner(principal, session, connection)
            grant, binding = self._management_target_binding(connection, principal, session, grant_id)
            self._check_management_target_binding(supplied, binding, revision, target_revision)
            pending = connection.execute("SELECT * FROM gate_oauth_scope_confirmations WHERE grant_id=? AND user_id=?", (grant_id, principal.id)).fetchone()
            if (supplied.get("target_digest") != self._target_digest(targets) or not pending or pending["expires_at"] <= int(time.time())
                    or not hmac.compare_digest(pending["session_hash"], hash_secret(session))
                    or not hmac.compare_digest(pending["token_hash"], hash_secret(confirmation))):
                raise OAuthError("management_confirmation_changed", 409)
            if connection.execute("UPDATE gate_oauth_grants SET management_targets_json=?,target_revision=target_revision+1,revision=revision+1 "
                    "WHERE id=? AND user_id=? AND revision=? AND target_revision=? AND revoked_at IS NULL",
                    (json.dumps(targets), grant_id, principal.id, revision, target_revision)).rowcount != 1:
                raise OAuthError("revision_conflict", 409)
            connection.execute("DELETE FROM gate_oauth_scope_confirmations WHERE grant_id=?", (grant_id,))
            ObservabilityStore(self.store.database).emit_event("gate.oauth.management_targets_updated", source="oauth", subject_type="oauth",
                subject_id=grant_id, payload={"actor_id": principal.id, "client_id": grant["client_id"], "previous_revision": revision,
                "revision": revision + 1, "previous_target_revision": target_revision, "target_revision": target_revision + 1,
                "previous_targets_digest": binding["targets_digest"], "targets_digest": self._target_digest(targets),
                "scopes_unchanged": True, "tools_unchanged": True}, connection=connection)
            return self.store.grant(connection.execute("SELECT * FROM gate_oauth_grants WHERE id=?", (grant_id,)).fetchone())

    def revoke_token(self, token: str, client_id: str, secret: str) -> None:
        # RFC 7009: unknown/already revoked tokens return success, without an oracle.
        with self.store.transaction() as connection:
            self.ready_config(connection)
            self.authenticate_client(connection, client_id, secret)
            try:
                claims = None
                if token.count(".") == 2 and len(token) <= 16384:
                    untrusted = jwt.decode(token, options={"verify_signature": False})
                    bound = connection.execute("SELECT resource FROM gate_oauth_grants WHERE id=? AND client_id=?",
                                               (untrusted.get("gid"), client_id)).fetchone()
                    if bound:
                        claims = self._claims(token, expected_resource=bound["resource"])
            except (OAuthError, jwt.PyJWTError, ValueError, TypeError, AttributeError):
                claims = None
            family_id = claims["fid"] if claims and claims["client_id"] == client_id else None
            if not family_id:
                row = connection.execute("SELECT r.family_id FROM gate_oauth_refresh r "
                                         "JOIN gate_oauth_families f ON f.id=r.family_id "
                                         "JOIN gate_oauth_grants g ON g.id=f.grant_id WHERE r.token_hash=? AND g.client_id=?",
                                         (hash_secret(token), client_id)).fetchone()
                family_id = row["family_id"] if row else None
            if family_id:
                connection.execute("UPDATE gate_oauth_families SET revoked_at=? WHERE id=? AND revoked_at IS NULL",
                                   (int(time.time()), family_id))

    def narrow_grant(self, user_id: str, grant_id: str, revision: int, tools: list[str],
                     expires_at: int, rate: int, concurrency: int, revoke: bool = False) -> dict[str, Any]:
        with self.store.transaction() as connection:
            row = connection.execute("SELECT * FROM gate_oauth_grants WHERE id=? AND user_id=?",
                                     (grant_id, user_id)).fetchone()
            if not row:
                raise OAuthError("grant_not_found", 404)
            grant = self.store.grant(row)
            if row["revision"] != revision:
                raise OAuthError("revision_conflict", 409)
            if not revoke and (row["revoked_at"] is not None or not tools or not set(tools) <= set(grant["tools"])
                    or not int(time.time()) < expires_at <= row["expires_at"]
                    or not 1 <= rate <= row["rate_per_minute"] or not 1 <= concurrency <= row["concurrency"]):
                raise OAuthError("grant_can_only_narrow")
            if revoke:
                connection.execute("UPDATE gate_oauth_grants SET revoked_at=COALESCE(revoked_at,?),revision=revision+1 WHERE id=?",
                                   (int(time.time()), grant_id))
                connection.execute("UPDATE gate_oauth_families SET revoked_at=? WHERE grant_id=? AND revoked_at IS NULL",
                                   (int(time.time()), grant_id))
            else:
                retained = {key: grant["tools"][key] for key in tools}
                scopes = sorted({"tools.read" if value["access"] == "read" else "tools.invoke"
                                 for value in retained.values()} & set(grant["scopes"]))
                if row["resource"] == self.store.management_config(connection)["resource"]:
                    scopes = sorted(({"operations.manage"} | ({"tools.invoke"} if "tools.invoke" in scopes else set())
                        | ({"credentials.manage.system"} if set(retained) & CREDENTIAL_MANAGEMENT_TOOL_IDS else set()))
                        & set(grant["scopes"]))
                connection.execute("UPDATE gate_oauth_grants SET tools_json=?,scopes_json=?,expires_at=?,rate_per_minute=?,concurrency=?,"
                                   "revision=revision+1 WHERE id=?", (json.dumps(retained), json.dumps(scopes),
                                                                  expires_at, rate, concurrency, grant_id))
        return next(grant for grant in self.store.grants(user_id) if grant["id"] == grant_id)
