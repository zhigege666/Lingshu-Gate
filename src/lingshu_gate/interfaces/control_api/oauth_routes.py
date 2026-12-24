"""Public OAuth endpoints and private, permission-checked management adapters."""
from __future__ import annotations

import asyncio
import base64
import binascii
import json
import secrets
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any, Literal
from urllib.parse import parse_qsl, unquote, urlencode

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, ValidationError
from starlette.concurrency import run_in_threadpool

from lingshu_gate.access_control import AccessDeniedError
from lingshu_gate.auth import AuthPrincipal, hash_secret
from lingshu_gate.application.console_session_security import ConsoleCsrfError, ConsoleSessionCsrf, live_console_session
from lingshu_gate.domain.oauth_management import MAX_MANAGEMENT_TARGETS, management_tool_permissions
from lingshu_gate.interfaces.control_api.console_security import console_origin_allowed
from lingshu_gate.oauth_server import (
    BROWSER_COOKIE, INTERACTION_TTL, MAX_INTERACTION_TICKET, MAX_TOOLS, SESSION_COOKIE, OAuthError, OAuthServer, callback, tool_scope_matches,
)
from lingshu_gate.observability_store import ObservabilityStore

SAFE_HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache", "Referrer-Policy": "no-referrer",
                "X-Content-Type-Options": "nosniff"}
PUBLIC_HEADERS = {**SAFE_HEADERS, "Content-Security-Policy": "default-src 'none'; script-src 'self'; "
                  "style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; "
                  "font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
                  "X-Frame-Options": "DENY"}


class StrictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class ConfigRequest(StrictRequest):
    enabled: StrictBool = False
    issuer: str = Field(max_length=2048)
    resource: str = Field(max_length=2048)
    expected_revision: int = Field(ge=0)


class ClientRequest(StrictRequest):
    name: str = Field(min_length=1, max_length=100)
    redirect_uris: list[str] = Field(min_length=1, max_length=10)
    scopes: list[str] = Field(min_length=1, max_length=4)
    resources: list[str] | None = Field(default=None, min_length=1, max_length=2)


class ManagementConfigRequest(StrictRequest):
    enabled: StrictBool
    expected_revision: int = Field(ge=0)


class ManagementTargetsRequest(StrictRequest):
    expected_revision: int = Field(ge=1)
    expected_target_revision: int = Field(ge=1)
    targets: dict[str, list[str]] = Field(max_length=MAX_MANAGEMENT_TARGETS)


class ManagementTargetsPreview(ManagementTargetsRequest):
    csrf: str = Field(min_length=40, max_length=MAX_INTERACTION_TICKET)


class ManagementTargetsUpdate(ManagementTargetsRequest):
    confirmation: str = Field(min_length=40, max_length=MAX_INTERACTION_TICKET)


class ClientUpdate(ClientRequest):
    enabled: StrictBool
    expected_revision: int = Field(ge=1)
    rotate_secret: StrictBool = False


class InteractionRequest(StrictRequest):
    request_id: str = Field(min_length=40, max_length=MAX_INTERACTION_TICKET)
    csrf: str = Field(min_length=40, max_length=128)


class LoginRequest(InteractionRequest):
    username: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1, max_length=1024)


class ServerPolicyRequest(StrictRequest):
    server_id: str = Field(min_length=1, max_length=512)
    mode: Literal["continuous"] = "continuous"
    access: Literal["read", "write"]
    server_binding: str | None = Field(default=None, min_length=1, max_length=128)


class ConsentRequest(InteractionRequest):
    tool_ids: list[str] = Field(default_factory=list, max_length=MAX_TOOLS)
    server_policies: list[ServerPolicyRequest] = Field(default_factory=list, max_length=100)
    grant_days: int = Field(default=7, ge=1, le=30)
    rate_per_minute: int = Field(default=6000, ge=1, le=10000)
    concurrency: int = Field(default=100, ge=1, le=100)
    deny: StrictBool = False
    management_targets: dict[str, list[str]] = Field(default_factory=dict, max_length=MAX_MANAGEMENT_TARGETS)


class NarrowRequest(StrictRequest):
    expected_revision: int = Field(ge=1)
    tool_ids: list[str] = Field(min_length=1, max_length=MAX_TOOLS)
    expires_at: int = Field(ge=1)
    rate_per_minute: int = Field(ge=1, le=10000)
    concurrency: int = Field(ge=1, le=100)


class RevokeRequest(StrictRequest):
    expected_revision: int = Field(ge=1)


class ScopePreviewRequest(NarrowRequest):
    tool_ids: list[str] = Field(default_factory=list, max_length=MAX_TOOLS)
    server_policies: list[ServerPolicyRequest] = Field(default_factory=list, max_length=100)
    csrf: str = Field(min_length=40, max_length=MAX_INTERACTION_TICKET)
    catalog_revision: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")


class ScopeUpdateRequest(NarrowRequest):
    tool_ids: list[str] = Field(default_factory=list, max_length=MAX_TOOLS)
    server_policies: list[ServerPolicyRequest] = Field(default_factory=list, max_length=100)
    confirmation: str = Field(min_length=40, max_length=MAX_INTERACTION_TICKET)
    catalog_revision: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")


class ScopeCatalogRequest(StrictRequest):
    query: str = Field(default="", max_length=256)
    server_id: str = Field(default="", max_length=512)
    access: Literal["", "read", "write"] = ""
    view: Literal["tools", "groups", "unavailable"] = "tools"
    limit: int = Field(default=50, ge=1, le=100)
    max_bytes: int = Field(default=65536, ge=8192, le=65536)
    cursor: str | None = Field(default=None, max_length=MAX_INTERACTION_TICKET)
    catalog_revision: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")


class ScopeSelectionRequest(StrictRequest):
    csrf: str = Field(min_length=40, max_length=MAX_INTERACTION_TICKET)
    expected_revision: int = Field(ge=1)
    catalog_revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    mode: Literal["ids", "all", "read", "groups"]
    tool_ids: list[str] = Field(default_factory=list, max_length=MAX_TOOLS)
    server_ids: list[str] = Field(default_factory=list, max_length=100)
    checked: StrictBool = True
    metadata_ids: list[str] = Field(default_factory=list, max_length=100)
    max_bytes: int = Field(default=65536, ge=2048, le=65536)


class OAuthRateBoundary:
    """Bounded single-Core admission; never trusts arbitrary X-Forwarded-For."""
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.windows: dict[str, dict[tuple[str, str], deque[float]]] = {}
        self.global_windows: dict[str, deque[float]] = {}

    def check(self, request: Request, kind: str, limit: int = 60, principal: AuthPrincipal | None = None) -> None:
        if kind in {"token", "revoke"}:
            raise ValueError("protocol endpoints require separate ingress and authenticated-client admission")
        identity = principal.id if principal else request.client.host if request.client else "unknown"
        # Anonymous browser traffic cannot spend authenticated browser budgets.
        # Protocol budgets are charged separately, only after client validation.
        lane, ceiling = (("authenticated", 400) if principal else ("login", 120) if kind == "login"
                         else ("authorize", 150) if kind == "authorize"
                         else ("discovery", 240) if kind == "discovery"
                         else ("cancel", 60) if kind == "decision" else ("public-browser", 300))
        self._take(lane, identity, kind, limit, ceiling)

    def protocol_inbound(self, request: Request, endpoint: str) -> None:
        # Cheap per-source/endpoint admission before reading any body. No
        # unauthenticated global pool can block every legitimate client.
        source = request.client.host if request.client else "unknown"
        self._take("protocol-inbound-" + endpoint, source, endpoint, 60, None, evict_sources=True)

    def protocol_failed(self, request: Request, endpoint: str) -> None:
        # Unknown, disabled and wrong-secret clients share the same response.
        # Track the resolved source, never a spoofable client_id. Classification
        # still needs a cheap read-only credential check so valid credentials
        # are not rejected merely because prior failures named that client.
        source = request.client.host if request.client else "unknown"
        self._take("protocol-failure-" + endpoint, source, endpoint, 10, None, evict_sources=True)

    def protocol_client(self, client_id: str, operation: str) -> None:
        # Call only after current client credentials are validated. Keep the
        # total at 600/min, reserving capacity for each operation; one client's
        # own ceiling cannot spend an entire shared operation budget.
        limit, ceiling = {"exchange": (30, 180), "refresh": (60, 300), "revoke": (30, 120)}[operation]
        self._take("protocol-client-" + operation, client_id, operation, limit, ceiling)

    def _take(self, lane: str, identity: str, kind: str, limit: int,
              ceiling: int | None, *, evict_sources: bool = False) -> None:
        now = time.monotonic()
        with self.lock:
            windows = self.windows.setdefault(lane, {})
            global_window = self.global_windows.setdefault(lane, deque()) if ceiling is not None else None
            for key in list(windows):
                window = windows[key]
                while window and window[0] <= now - 60:
                    window.popleft()
                if not window:
                    del windows[key]
            while global_window and global_window[0] <= now - 60:
                global_window.popleft()
            if len(windows) >= 4096 and (identity, kind) not in windows:
                if not evict_sources:
                    raise OAuthError("rate_limit_exceeded", 429)
                # Bounded least-recently-used source tracking instead of a
                # reject-all gate when unauthenticated identities fill it.
                del windows[next(iter(windows))]
            key = (identity, kind)
            window = windows.pop(key, deque())
            windows[key] = window
            if len(window) >= limit or (global_window is not None and ceiling is not None and len(global_window) >= ceiling):
                raise OAuthError("rate_limit_exceeded", 429)
            window.append(now)
            if global_window is not None:
                global_window.append(now)


async def read_body(request: Request, maximum: int = 32768) -> bytes:
    try:
        length = request.headers.get("content-length")
        if length and (not length.isdigit() or int(length) > maximum):
            raise OAuthError("request_too_large", 413)
        body = bytearray()
        async with asyncio.timeout(5):
            async for chunk in request.stream():
                body.extend(chunk)
                if len(body) > maximum:
                    raise OAuthError("request_too_large", 413)
        return bytes(body)
    except TimeoutError as exc:
        raise OAuthError("request_timeout", 408) from exc


async def read_json(request: Request, model: type[BaseModel], maximum: int = 32768) -> Any:
    if request.headers.get("content-type", "").split(";", 1)[0] != "application/json":
        raise OAuthError("invalid_request")
    try:
        return model.model_validate(json.loads(await read_body(request, maximum)))
    except (ValidationError, ValueError, UnicodeError, RecursionError) as exc:
        raise OAuthError("invalid_request") from exc


def parse_fields(value: str, allowed: set[str], maximum_value: int = 2048) -> dict[str, str]:
    try:
        pairs = parse_qsl(value, keep_blank_values=True, strict_parsing=True, max_num_fields=20)
    except ValueError as exc:
        raise OAuthError("invalid_request") from exc
    if (len(pairs) != len(dict(pairs)) or any(key not in allowed or len(item) > maximum_value for key, item in pairs)):
        raise OAuthError("invalid_request")
    return dict(pairs)


def authorization_ui_locale(value: str) -> str | None:
    """Bounded, optional language hint; never part of the authorization envelope."""
    if len(value) > 128:
        raise OAuthError("invalid_request")
    supported = {"zh": "zh-CN", "zh-cn": "zh-CN", "zh-hans": "zh-CN", "zh-hans-cn": "zh-CN",
                 "en": "en-US", "en-us": "en-US"}
    for tag in value.split(" "):
        if locale := supported.get(tag.lower()):
            return locale
    # Unrecognized or malformed tags do not change the existing UI preference.
    return None


def client_auth(request: Request, fields: dict[str, str]) -> tuple[str, str]:
    header = request.headers.get("authorization")
    if header is not None:
        if fields.get("client_secret") or not header.startswith("Basic ") or len(header) > 2048:
            raise OAuthError("invalid_client", 401)
        try:
            value = base64.b64decode(header[6:], validate=True).decode("utf-8")
            client_id, secret = (unquote(part) for part in value.split(":", 1))
        except (binascii.Error, UnicodeError, ValueError) as exc:
            raise OAuthError("invalid_client", 401) from exc
        if fields.get("client_id") and fields["client_id"] != client_id:
            raise OAuthError("invalid_client", 401)
    else:
        client_id, secret = fields.get("client_id", ""), fields.get("client_secret", "")
    if len(client_id) > 256 or len(secret) > 256:
        raise OAuthError("invalid_client", 401)
    return client_id, secret


def register_oauth_routes(app: FastAPI, *, server: OAuthServer, observability: ObservabilityStore) -> None:
    rate = OAuthRateBoundary()
    management_csrf = ConsoleSessionCsrf(server.auth)
    static = Path(__file__).resolve().parents[2] / "static" / "oauth"

    def event(action: str, principal: AuthPrincipal | None = None, subject: str = "") -> None:
        observability.emit_event("gate.oauth." + action, source="oauth", subject_type="oauth",
                                 subject_id=subject, payload={"actor_id": principal.id if principal else None})

    @app.exception_handler(OAuthError)
    async def error_handler(_request: Request, error: OAuthError) -> JSONResponse:
        headers = dict(SAFE_HEADERS)
        if error.status == 429:
            headers["Retry-After"] = "60"
        if error.code == "invalid_client":
            headers["WWW-Authenticate"] = 'Basic realm="lingshu-gate-oauth"'
        return JSONResponse({"error": error.code}, status_code=error.status, headers=headers)

    def require_permission(request: Request, permission: str) -> AuthPrincipal:
        principal = server.auth.authenticate_request(request)
        # Management cannot be bootstrapped by an auth-disabled system principal.
        if not server.auth.enabled:
            raise OAuthError("authentication_required", 403)
        try:
            server.access.require_control_permission(principal, permission)
        except AccessDeniedError as exc:
            raise OAuthError("permission_denied", 403) from exc
        if request.method not in {"GET", "HEAD"} and principal.auth_type == "session":
            # Console uses its private origin. This header is browser-controlled;
            # no CORS is offered. It is not used to derive any issuer/resource URL.
            if not console_origin_allowed(request):
                raise OAuthError("invalid_origin", 403)
        return principal

    def admin(request: Request) -> AuthPrincipal:
        return require_permission(request, "external_connections.manage")

    def owner(request: Request) -> AuthPrincipal:
        return require_permission(request, "credentials.manage.self")

    def scope_owner(request: Request) -> AuthPrincipal:
        principal = owner(request)
        if principal.auth_type != "session" or not request.cookies.get(server.auth.cookie_name):
            raise OAuthError("session_required", 403)
        if not console_origin_allowed(request, required=request.method not in {"GET", "HEAD"}):
            raise OAuthError("invalid_origin", 403)
        return principal

    def management_owner(request: Request) -> AuthPrincipal:
        principal = server.auth.authenticate_request(request)
        session = request.cookies.get(server.auth.cookie_name, "")
        if not server.auth.enabled or live_console_session(server.auth, principal, session) is None:
            raise OAuthError("session_required", 403)
        if not console_origin_allowed(request, required=request.method not in {"GET", "HEAD"}):
            raise OAuthError("invalid_origin", 403)
        server.management_owner(principal)
        return principal

    def csrf_consume(request: Request, principal: AuthPrincipal, body: BaseModel) -> None:
        digest = hash_secret(json.dumps(body.model_dump(), sort_keys=True, separators=(",", ":"), ensure_ascii=False))
        try:
            management_csrf.consume(principal, request.cookies.get(server.auth.cookie_name, ""),
                request.headers.get("X-CSRF-Token", ""), request.url.path, digest)
        except ConsoleCsrfError as exc:
            raise OAuthError(exc.code, exc.status) from exc

    @app.get("/v1/auth/oauth/management/config", tags=["oauth-management"])
    def management_config(_principal: AuthPrincipal = Depends(management_owner)) -> JSONResponse:
        return JSONResponse(server.store.management_config(), headers=SAFE_HEADERS)

    @app.post("/v1/auth/oauth/management/csrf", tags=["oauth-management"])
    async def management_ticket(request: Request, principal: AuthPrincipal = Depends(management_owner)) -> JSONResponse:
        fields = parse_fields(request.url.query, {"action", "request_digest"})
        digest = fields.get("request_digest", "")
        if fields.get("action") == "config" and not digest:
            # Bind the exact typed snapshot without requiring WebCrypto on a
            # private Console origin. The subsequent write still consumes once.
            body = await read_json(request, ManagementConfigRequest)
            digest = hash_secret(json.dumps(body.model_dump(), sort_keys=True, separators=(",", ":"), ensure_ascii=False))
        if fields.get("action") != "config" or len(digest) != 64 or any(char not in "0123456789abcdef" for char in digest):
            raise OAuthError("invalid_request")
        try:
            ticket = management_csrf.issue(principal, request.cookies.get(server.auth.cookie_name, ""),
                                         "/v1/auth/oauth/management/config", digest)
        except ConsoleCsrfError as exc:
            raise OAuthError(exc.code, exc.status) from exc
        return JSONResponse(ticket, headers=SAFE_HEADERS)

    @app.post("/v1/auth/oauth/management/config", tags=["oauth-management"])
    async def management_save(request: Request, principal: AuthPrincipal = Depends(management_owner)) -> JSONResponse:
        body = await read_json(request, ManagementConfigRequest)
        csrf_consume(request, principal, body)
        result = await run_in_threadpool(server.save_management_config, body.enabled, body.expected_revision,
                                        principal=principal, session=request.cookies.get(server.auth.cookie_name, ""))
        return JSONResponse(result, headers=SAFE_HEADERS)

    def browser_post(request: Request) -> str:
        config = server.ready_config()
        if not console_origin_allowed(request, expected_origin=config["issuer"]):
            raise OAuthError("invalid_origin", 403)
        return request.cookies.get(BROWSER_COOKIE, "")

    def safe_config() -> dict[str, Any]:
        config = server.store.config()
        issuer = config["issuer"]
        return {**config, "metadata_url": issuer + "/.well-known/oauth-authorization-server" if issuer else "",
                "authorization_endpoint": issuer + "/oauth/authorize" if issuer else "",
                "token_endpoint": issuer + "/oauth/token" if issuer else "",
                "jwks_uri": issuer + "/oauth/jwks" if issuer else "",
                "signing_keys": [{"kid": row["kid"], "active": bool(row["active"]), "retire_at": row["retire_at"]}
                                 for row in server.store.database.query_all("SELECT kid,active,retire_at FROM gate_oauth_keys")],
                "scopes_supported": ["tools.read", "tools.invoke"]}

    @app.get("/v1/auth/oauth/config", tags=["oauth-management"])
    def config(_principal: AuthPrincipal = Depends(admin)) -> dict[str, Any]:
        return safe_config()

    @app.put("/v1/auth/oauth/config", tags=["oauth-management"])
    async def save_config(request: Request, principal: AuthPrincipal = Depends(admin)) -> dict[str, Any]:
        body = await read_json(request, ConfigRequest)
        await run_in_threadpool(server.save_config, body.model_dump(exclude={"expected_revision"}), body.expected_revision)
        event("configuration_saved", principal)
        return safe_config()

    @app.post("/v1/auth/oauth/keys/rotate", tags=["oauth-management"])
    async def rotate_key(request: Request, principal: AuthPrincipal = Depends(admin)) -> dict[str, Any]:
        await read_json(request, StrictRequest)
        rate.check(request, "key-rotation", 5, principal)
        kid = await run_in_threadpool(server.rotate_key)
        event("signing_key_rotated", principal, kid)
        return safe_config()

    @app.get("/v1/auth/oauth/clients", tags=["oauth-management"])
    def clients(_principal: AuthPrincipal = Depends(admin)) -> dict[str, Any]:
        return {"clients": server.store.clients()}

    @app.post("/v1/auth/oauth/clients", tags=["oauth-management"], status_code=201)
    async def create_client(request: Request, principal: AuthPrincipal = Depends(admin)) -> JSONResponse:
        body = await read_json(request, ClientRequest)
        result = await run_in_threadpool(server.create_client, body.name, body.redirect_uris, body.scopes, resources=body.resources)
        event("client_created", principal, result["client"]["id"])
        return JSONResponse(result, status_code=201, headers=SAFE_HEADERS)

    @app.patch("/v1/auth/oauth/clients/{client_id}", tags=["oauth-management"])
    async def update_client(client_id: str, request: Request, principal: AuthPrincipal = Depends(admin)) -> JSONResponse:
        body = await read_json(request, ClientUpdate)
        result = await run_in_threadpool(server.update_client, client_id, body.expected_revision, enabled=body.enabled,
                                      name=body.name, redirects=body.redirect_uris, scopes=body.scopes,
                                      rotate=body.rotate_secret, resources=body.resources)
        event("client_updated", principal, client_id)
        return JSONResponse(result, headers=SAFE_HEADERS)

    def describe_grant(grant: dict[str, Any], current: dict[str, dict[str, Any]]) -> dict[str, Any]:
        client = server.store.database.query_one("SELECT name,enabled,scopes_json,resources_json FROM gate_oauth_clients WHERE id=?", (grant["client_id"],))
        management = grant["target_revision"] > 0
        safe = {key: value for key, value in grant.items() if key not in {"tools_json", "scopes_json", "management_targets_json", "server_policies_json"}}
        state = ("revoked" if grant["revoked_at"] is not None else "expired" if grant["expires_at"] <= int(time.time())
                 else "disabled" if not client or not client["enabled"] or not server.store.config()["enabled"]
                 or (management and (grant["resource"] != server.store.management_config()["resource"]
                     or not server.store.management_config()["active"] or "management" not in json.loads(client["resources_json"])))
                 or (not management and (grant["resource"] != server.store.config()["resource"] or "business" not in json.loads(client["resources_json"]))) else "active")
        scopes = set(json.loads(client["scopes_json"])) if client else set()
        tools = [{**value, "server_name": current[key]["server_name"] if key in current else value.get("server_name"),
                  "currently_authorized": key in current and tool_scope_matches(value, current[key])
                  and (not management or management_tool_permissions(key) <= scopes & set(grant["scopes"]))
                  and (("operations.manage" if management else "tools.read") if value["access"] == "read" else "tools.invoke") in scopes}
                 for key, value in grant["tools"].items()]
        continuous_servers = {item["server_id"] for item in grant["server_policies"]}
        continuous_count = sum(("tools.read" if value["access"] == "read" else "tools.invoke") in scopes
                               for key, value in current.items() if key not in grant["tools"] and value["server_id"] in continuous_servers)
        return {**safe, "tools": tools, "client_name": client["name"] if client else grant["client_id"],
                "resource_kind": "management" if management else "business", "state": state,
                "skill_read_allowed": state == "active" and not management and "tools.read" in scopes
                                      and "tools.read" in grant["scopes"],
                "effective_tool_count": sum(bool(item["currently_authorized"]) for item in tools) + continuous_count,
                "scope_catalog_mode": "paged" if server.candidate_catalog is not None and not management else "legacy",
                "scope_currently_authorized": all(item["currently_authorized"] for item in tools)}

    def grant_catalog(principal: AuthPrincipal, grant: dict[str, Any]) -> dict[str, dict[str, Any]]:
        if grant["target_revision"] > 0:
            try:
                return server.catalog(principal, grant["scopes"], resource=grant["resource"], tool_ids=grant["tools"])
            except OAuthError:
                return {}
        if grant["server_policies"] or any("server_binding" in item for item in grant["tools"].values()):
            try:
                return server._grant_tools(principal, grant, grant["scopes"])
            except OAuthError:
                return {}
        return server.catalog(principal, ["tools.read", "tools.invoke"], tool_ids=grant["tools"])

    @app.get("/v1/auth/oauth/grants", tags=["oauth-management"])
    def grants(principal: AuthPrincipal = Depends(owner)) -> dict[str, Any]:
        result = []
        for grant in server.store.grants(principal.id):
            result.append({**describe_grant(grant, grant_catalog(principal, grant)),
                           "tool_discovery_mode": grant["tool_discovery_mode"] if grant["resource"] == server.store.config()["resource"] else "direct"})
        return {"grants": result}

    @app.get("/v1/auth/oauth/grants/{grant_id}/management-targets", tags=["oauth-management"])
    def management_targets(grant_id: str, request: Request, principal: AuthPrincipal = Depends(management_owner)) -> JSONResponse:
        rate.check(request, "management-target-options", 30, principal)
        return JSONResponse(server.management_target_options(principal, request.cookies[server.auth.cookie_name], grant_id), headers=SAFE_HEADERS)

    @app.post("/v1/auth/oauth/grants/{grant_id}/management-targets/preview", tags=["oauth-management"])
    async def management_targets_preview(grant_id: str, request: Request, principal: AuthPrincipal = Depends(management_owner)) -> JSONResponse:
        rate.check(request, "management-target-preview", 30, principal)
        body = await read_json(request, ManagementTargetsPreview, 2 * 1024 * 1024)
        result = await run_in_threadpool(server.preview_management_targets, principal, request.cookies[server.auth.cookie_name], grant_id,
            body.csrf, body.expected_revision, body.expected_target_revision, body.targets)
        return JSONResponse(result, headers=SAFE_HEADERS)

    @app.post("/v1/auth/oauth/grants/{grant_id}/management-targets", tags=["oauth-management"])
    async def management_targets_save(grant_id: str, request: Request, principal: AuthPrincipal = Depends(management_owner)) -> JSONResponse:
        rate.check(request, "management-target-update", 30, principal)
        body = await read_json(request, ManagementTargetsUpdate, 2 * 1024 * 1024)
        grant = await run_in_threadpool(server.update_management_targets, principal, request.cookies[server.auth.cookie_name], grant_id,
            body.confirmation, body.expected_revision, body.expected_target_revision, body.targets)
        return JSONResponse(describe_grant(grant, grant_catalog(principal, grant)), headers=SAFE_HEADERS)

    @app.patch("/v1/auth/oauth/grants/{grant_id}", tags=["oauth-management"])
    async def narrow_grant(grant_id: str, request: Request, principal: AuthPrincipal = Depends(owner)) -> dict[str, Any]:
        body = await read_json(request, NarrowRequest, 2 * 1024 * 1024)
        grant = await run_in_threadpool(server.narrow_grant, principal.id, grant_id, body.expected_revision, body.tool_ids,
                                   body.expires_at, body.rate_per_minute, body.concurrency)
        event("grant_narrowed", principal, grant_id)
        current = await run_in_threadpool(grant_catalog, principal, grant)
        return describe_grant(grant, current)

    @app.get("/v1/auth/oauth/grants/{grant_id}/scope-options", tags=["oauth-management"])
    def scope_options(grant_id: str, request: Request, principal: AuthPrincipal = Depends(scope_owner)) -> JSONResponse:
        rate.check(request, "grant-scope-options", 30, principal)
        return JSONResponse(server.scope_options(principal, grant_id, request.cookies[server.auth.cookie_name]), headers=SAFE_HEADERS)

    @app.get("/v1/auth/oauth/grants/{grant_id}/scope-catalog", tags=["oauth-management"])
    def scope_catalog(grant_id: str, request: Request, principal: AuthPrincipal = Depends(scope_owner)) -> JSONResponse:
        rate.check(request, "grant-scope-catalog", 120, principal)
        if len(request.scope.get("query_string", b"")) > 32768:
            raise OAuthError("request_too_large", 413)
        fields: dict[str, Any] = parse_fields(request.url.query, set(ScopeCatalogRequest.model_fields), MAX_INTERACTION_TICKET)
        for key in ("limit", "max_bytes"):
            if key in fields:
                if not fields[key].isascii() or not fields[key].isdecimal() or len(fields[key]) > 6:
                    raise OAuthError("invalid_request")
                fields[key] = int(fields[key])
        try:
            body = ScopeCatalogRequest.model_validate(fields)
        except ValidationError:
            raise OAuthError("invalid_request") from None
        return JSONResponse(server.scope_catalog(principal, grant_id, request.cookies[server.auth.cookie_name],
            **body.model_dump()), headers=SAFE_HEADERS)

    @app.post("/v1/auth/oauth/grants/{grant_id}/scope-selection", tags=["oauth-management"])
    async def scope_selection(grant_id: str, request: Request, principal: AuthPrincipal = Depends(scope_owner)) -> JSONResponse:
        rate.check(request, "grant-scope-selection", 120, principal)
        body = await read_json(request, ScopeSelectionRequest, 4 * 1024 * 1024)
        result = await run_in_threadpool(server.scope_selection, principal, grant_id, request.cookies[server.auth.cookie_name],
            body.csrf, body.expected_revision, body.catalog_revision, mode=body.mode, tool_ids=body.tool_ids,
            server_ids=body.server_ids, checked=body.checked, metadata_ids=body.metadata_ids, max_bytes=body.max_bytes)
        return JSONResponse(result, headers=SAFE_HEADERS)

    @app.post("/v1/auth/oauth/grants/{grant_id}/scope-preview", tags=["oauth-management"])
    async def preview_scope(grant_id: str, request: Request, principal: AuthPrincipal = Depends(scope_owner)) -> JSONResponse:
        rate.check(request, "grant-scope-preview", 30, principal)
        body = await read_json(request, ScopePreviewRequest, 4 * 1024 * 1024)
        result = await run_in_threadpool(server.preview_scope, principal, grant_id, request.cookies[server.auth.cookie_name],
                                        body.csrf, body.expected_revision, body.tool_ids, body.expires_at,
                                        body.rate_per_minute, body.concurrency, body.catalog_revision,
                                        server_policies=([item.model_dump(exclude_none=True) for item in body.server_policies]
                                                         if "server_policies" in body.model_fields_set else None))
        return JSONResponse(result, headers=SAFE_HEADERS)

    @app.post("/v1/auth/oauth/grants/{grant_id}/scope", tags=["oauth-management"])
    async def update_scope(grant_id: str, request: Request, principal: AuthPrincipal = Depends(scope_owner)) -> JSONResponse:
        rate.check(request, "grant-scope-update", 30, principal)
        body = await read_json(request, ScopeUpdateRequest, 4 * 1024 * 1024)
        grant = await run_in_threadpool(server.update_scope, principal, grant_id, request.cookies[server.auth.cookie_name],
                                       body.confirmation, body.expected_revision, body.tool_ids, body.expires_at,
                                      body.rate_per_minute, body.concurrency, body.catalog_revision,
                                      server_policies=([item.model_dump(exclude_none=True) for item in body.server_policies]
                                                       if "server_policies" in body.model_fields_set else None))
        current = await run_in_threadpool(grant_catalog, principal, grant)
        return JSONResponse(describe_grant(grant, current), headers=SAFE_HEADERS)

    @app.post("/v1/auth/oauth/grants/{grant_id}/revoke", tags=["oauth-management"])
    async def revoke_grant(grant_id: str, request: Request, principal: AuthPrincipal = Depends(owner)) -> dict[str, Any]:
        body = await read_json(request, RevokeRequest)
        grant = await run_in_threadpool(server.narrow_grant, principal.id, grant_id, body.expected_revision, [], 0, 0, 0, revoke=True)
        event("grant_revoked", principal, grant_id)
        current = await run_in_threadpool(grant_catalog, principal, grant)
        return describe_grant(grant, current)

    @app.get("/.well-known/oauth-authorization-server", include_in_schema=False)
    def metadata(request: Request) -> JSONResponse:
        rate.check(request, "discovery", 120)
        return JSONResponse(server.metadata(), headers=SAFE_HEADERS)

    @app.get("/oauth/jwks", include_in_schema=False)
    def jwks(request: Request) -> JSONResponse:
        rate.check(request, "discovery", 120)
        return JSONResponse(server.jwks(), headers=SAFE_HEADERS)

    @app.get("/oauth/authorize", include_in_schema=False)
    def authorize(request: Request) -> RedirectResponse:
        principal = server.session_principal(request.cookies.get(SESSION_COOKIE))
        rate.check(request, "authorize", 30, principal)
        config = server.ready_config()
        if len(request.scope.get("query_string", b"")) > 8192:
            raise OAuthError("request_too_large", 413)
        params = parse_fields(request.url.query, {"client_id", "redirect_uri", "response_type", "scope",
                                                "resource", "code_challenge", "code_challenge_method", "state", "ui_locales"})
        ui_locale = authorization_ui_locale(params.pop("ui_locales", ""))
        existing_browser = request.cookies.get(BROWSER_COOKIE)
        new_browser = secrets.token_urlsafe(32) if not existing_browser else ""
        browser = existing_browser or new_browser
        try:
            interaction = server.start_authorization(params, browser)
        except OAuthError as error:
            client = server.store.database.query_one("SELECT redirect_uris_json FROM gate_oauth_clients WHERE id=? AND enabled=1",
                                                      (params.get("client_id", ""),))
            if client and params.get("redirect_uri") in json.loads(client["redirect_uris_json"]):
                return RedirectResponse(callback(params, config["issuer"], error=error.code), status_code=303, headers=SAFE_HEADERS)
            raise
        fragment = urlencode({"request": interaction, **({"ui_locales": ui_locale} if ui_locale else {})})
        response = RedirectResponse(config["issuer"] + "/oauth/consent#" + fragment, status_code=303, headers=SAFE_HEADERS)
        # Reuse the browser binding for concurrent interactions without reflecting
        # a supplied cookie into Set-Cookie or extending its original lifetime.
        if new_browser:
            response.set_cookie(BROWSER_COOKIE, new_browser, secure=True, httponly=True, samesite="lax",
                                path="/oauth", max_age=INTERACTION_TTL)
        return response

    @app.get("/oauth/consent", include_in_schema=False)
    def consent_page() -> FileResponse:
        server.ready_config()
        target = static / "oauth.html"
        if not target.is_file():
            raise OAuthError("authorization_ui_unavailable", 503)
        return FileResponse(target, headers=PUBLIC_HEADERS)

    @app.get("/oauth/assets/{asset_path:path}", include_in_schema=False)
    def asset(asset_path: str) -> FileResponse:
        server.ready_config()
        base = (static / "assets").resolve()
        target = (base / asset_path).resolve()
        if not target.is_relative_to(base) or not target.is_file():
            raise OAuthError("asset_not_found", 404)
        return FileResponse(target, headers=PUBLIC_HEADERS)

    @app.get("/oauth/context", include_in_schema=False)
    def context(request: Request) -> JSONResponse:
        principal = server.session_principal(request.cookies.get(SESSION_COOKIE))
        rate.check(request, "context", 60, principal)
        if len(request.scope.get("query_string", b"")) > 32768:
            raise OAuthError("request_too_large", 413)
        fields = parse_fields(request.url.query, {"request_id"}, MAX_INTERACTION_TICKET)
        result = server.consent_context(fields.get("request_id", ""), request.cookies.get(BROWSER_COOKIE, ""),
                                        request.cookies.get(SESSION_COOKIE))
        return JSONResponse(result, headers=SAFE_HEADERS)

    @app.post("/oauth/login", include_in_schema=False)
    async def login(request: Request) -> JSONResponse:
        rate.check(request, "login", 10)
        browser = browser_post(request)
        body = await read_json(request, LoginRequest)
        with server.store.transaction() as connection:
            row, authorization = server.interaction(connection, body.request_id, browser, body.csrf)
            if row["completed"]:
                raise OAuthError("authorization_completed", 409)
        try:
            principal, token, _ = await run_in_threadpool(server.auth.login, username=body.username,
                                                       password=body.password, purpose="oauth_consent")
        except HTTPException as exc:
            event("login_failed")
            raise OAuthError("login_failed", 401) from exc
        try:
            server.session_principal(token, resource=authorization["resource"])
            rate.check(request, "context", 60, principal)
            result = await run_in_threadpool(server.consent_context, body.request_id, browser, token)
        except BaseException:
            server.auth.logout(token, purpose="oauth_consent")
            raise
        response = JSONResponse(result, headers=SAFE_HEADERS)
        response.set_cookie(SESSION_COOKIE, token, secure=True, httponly=True, samesite="lax", path="/oauth", max_age=1800)
        event("login", principal)
        return response

    @app.post("/oauth/logout", include_in_schema=False)
    async def logout(request: Request) -> JSONResponse:
        browser = browser_post(request)
        body = await read_json(request, InteractionRequest)
        with server.store.transaction() as connection:
            _, authorization = server.interaction(connection, body.request_id, browser, body.csrf)
        principal = await run_in_threadpool(server.session_principal, request.cookies.get(SESSION_COOKIE), resource=authorization["resource"])
        rate.check(request, "logout", 30, principal)
        await run_in_threadpool(server.release_interaction, body.request_id, browser, body.csrf)
        server.auth.logout(request.cookies.get(SESSION_COOKIE), purpose="oauth_consent")
        response = JSONResponse({"logged_out": True}, headers=SAFE_HEADERS)
        response.delete_cookie(SESSION_COOKIE, secure=True, httponly=True, samesite="lax", path="/oauth")
        event("logout", principal)
        return response

    @app.post("/oauth/decision", include_in_schema=False)
    async def decision(request: Request) -> JSONResponse:
        browser = browser_post(request)
        body = await read_json(request, ConsentRequest, 2 * 1024 * 1024)
        with server.store.transaction() as connection:
            _, authorization = server.interaction(connection, body.request_id, browser, body.csrf)
        principal = await run_in_threadpool(server.session_principal, request.cookies.get(SESSION_COOKIE), resource=authorization["resource"])
        rate.check(request, "decision", 30, principal)
        management = server.resource_policy(authorization["resource"])["kind"] == "management"
        result = await run_in_threadpool(server.consent, body.request_id, browser, body.csrf, principal, body.tool_ids, body.grant_days,
                                30 if management and "rate_per_minute" not in body.model_fields_set else body.rate_per_minute,
                                1 if management and "concurrency" not in body.model_fields_set else body.concurrency,
                                deny=body.deny, management_targets=body.management_targets,
                                server_policies=[item.model_dump(exclude_none=True) for item in body.server_policies])
        row = server.store.database.query_one("SELECT request_json FROM gate_oauth_interactions WHERE id_hash=?",
                                               (hash_secret(body.request_id),))
        grant_id = json.loads(row["request_json"]).get("grant_id", "") if row else ""
        event("consent_denied" if body.deny else "consent_granted", principal, grant_id)
        return JSONResponse({"redirect": result}, headers=SAFE_HEADERS)

    async def form(request: Request, allowed: set[str]) -> dict[str, str]:
        if request.headers.get("content-type", "").split(";", 1)[0] != "application/x-www-form-urlencoded":
            raise OAuthError("invalid_request")
        try:
            return parse_fields((await read_body(request)).decode("utf-8"), allowed)
        except UnicodeError as exc:
            raise OAuthError("invalid_request") from exc

    async def admitted_client(request: Request, fields: dict[str, str], endpoint: str) -> tuple[str, str]:
        try:
            client_id, secret = client_auth(request, fields)
            await run_in_threadpool(server.validate_client_credentials, client_id, secret)
        except OAuthError as exc:
            if exc.code == "invalid_client":
                rate.protocol_failed(request, endpoint)
            raise
        operation = ("revoke" if endpoint == "revoke" else
                     "refresh" if fields.get("grant_type") == "refresh_token" else "exchange")
        rate.protocol_client(client_id, operation)
        return client_id, secret

    @app.post("/oauth/token", include_in_schema=False)
    async def token(request: Request) -> JSONResponse:
        rate.protocol_inbound(request, "token")
        fields = await form(request, {"grant_type", "client_id", "client_secret", "code", "redirect_uri", "resource",
                                      "code_verifier", "refresh_token", "scope"})
        try:
            client_id, secret = await admitted_client(request, fields, "token")
            result = await run_in_threadpool(server.token, fields, client_id, secret)
        except OAuthError:
            event("token_rejected")
            raise
        event("token_issued", subject=client_id)
        return JSONResponse(result, headers=SAFE_HEADERS)

    @app.post("/oauth/revoke", include_in_schema=False)
    async def revoke(request: Request) -> Response:
        rate.protocol_inbound(request, "revoke")
        fields = await form(request, {"token", "token_type_hint", "client_id", "client_secret"})
        client_id, secret = await admitted_client(request, fields, "revoke")
        await run_in_threadpool(server.revoke_token, fields.get("token", ""), client_id, secret)
        event("token_revoked", subject=client_id)
        return Response(status_code=200, headers=SAFE_HEADERS)
