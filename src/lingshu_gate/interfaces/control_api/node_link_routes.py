"""节点控制面使用本机会话。节点间只交换独立认证的二进制报文。"""

from __future__ import annotations

import ipaddress
import json
import sqlite3
import threading

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from lingshu_gate.access_control import AccessControlStore
from lingshu_gate.application.console_session_security import ConsoleCsrfError, ConsoleSessionCsrf
from lingshu_gate.application.node_links import NodeLinks
from lingshu_gate.auth import AuthPrincipal, AuthStore
from lingshu_gate.domain.node_links import parse_change
from lingshu_gate.endpoint_security import is_canonical_rfc1918_ipv4
from lingshu_gate.interfaces.control_api.console_security import console_origin_allowed
from lingshu_gate.service_io import unique_pairs
from lingshu_gate.transports.node_link import EXCHANGE_PATH, MAX_REQUEST_BYTES, NodeLinkError, is_overlay_ip

_NO_STORE = {"Cache-Control": "no-store"}
_TARGET = "POST:/v1/node-links/apply"


def _private_source(request: Request) -> bool:
    # 反向代理的本地套接字不能证明原始来路属于内网。代理入口应显式使用公网或中继线路。
    if not request.client or any(key in request.headers for key in ("forwarded", "x-forwarded-for", "x-real-ip")):
        return False
    try:
        host = request.client.host
        return ipaddress.ip_address(host).is_loopback or is_canonical_rfc1918_ipv4(host) or is_overlay_ip(host)
    except ValueError:
        return False


async def _body(request: Request, media_type: str) -> bytes:
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != media_type:
        raise HTTPException(415, detail={"code": "node_request_invalid"})
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_REQUEST_BYTES:
            raise HTTPException(413, detail={"code": "node_frame_too_large"})
        data.extend(chunk)
    return bytes(data)


def register_node_link_routes(app: FastAPI, *, service: NodeLinks, auth: AuthStore, access: AccessControlStore) -> None:
    csrf = ConsoleSessionCsrf(auth)
    capacity = threading.BoundedSemaphore(16)

    def manage(request: Request) -> AuthPrincipal:
        if not auth.enabled or "authorization" in request.headers:
            raise HTTPException(403, detail={"code": "node_forbidden"})
        actor = auth.authenticate_request(request)
        if (actor.auth_type != "session" or "admin" not in actor.roles
                or not access.has_control_permission(actor, "system_settings.manage")):
            raise HTTPException(403, detail={"code": "node_forbidden"})
        return actor

    def control(request: Request, raw: bytes | None = None, apply: bool = False) -> JSONResponse:
        actor = manage(request)
        try:
            if raw is not None:
                session = request.cookies.get(auth.cookie_name, "")
                body = json.loads(raw, object_pairs_hook=unique_pairs)
                if not isinstance(body, dict):
                    raise ValueError
                ticket = body.pop("csrf", None) if apply else None
                change = parse_change.validate_python(body)
                if not apply:
                    preview = csrf.issue(actor, session, _TARGET, service.preview(change))
                    return JSONResponse({**preview, "summary": change.action}, headers=_NO_STORE)
                if not isinstance(ticket, str):
                    raise ConsoleCsrfError("invalid_csrf")

                def refresh() -> None:
                    if manage(request).id != actor.id:
                        raise ConsoleCsrfError("session_required")

                service.apply(change, actor, lambda value: csrf.consume(actor, session, ticket, _TARGET, value), refresh)
            return JSONResponse(service.view(), headers=_NO_STORE)
        except ConsoleCsrfError as exc:
            code = {"invalid_csrf": "node_preview_expired", "csrf_capacity": "node_busy"}.get(exc.code, "node_forbidden")
            raise HTTPException(exc.status, detail={"code": code}) from None
        except NodeLinkError as exc:
            raise HTTPException(409, detail={"code": exc.code}) from None
        except (ValueError, TypeError, RecursionError):
            raise HTTPException(422, detail={"code": "node_request_invalid"}) from None
        except sqlite3.Error:
            raise HTTPException(503, detail={"code": "node_unavailable"}) from None

    @app.get("/v1/node-links")
    def read(request: Request) -> JSONResponse:
        return control(request)

    @app.post("/v1/node-links/preview")
    @app.post("/v1/node-links/apply")
    async def write(request: Request) -> JSONResponse:
        if not console_origin_allowed(request):
            raise HTTPException(403, detail={"code": "node_forbidden"})
        raw = await _body(request, "application/json")
        return await run_in_threadpool(control, request, raw, request.url.path.endswith("/apply"))

    @app.post(EXCHANGE_PATH, include_in_schema=False)
    async def exchange(request: Request) -> Response:
        if not auth.enabled or "authorization" in request.headers or "cookie" in request.headers:
            return Response(status_code=403, headers=_NO_STORE)
        if not capacity.acquire(blocking=False):
            return Response(status_code=503, headers=_NO_STORE)
        try:
            raw = await _body(request, "application/octet-stream")
            sealed = await run_in_threadpool(service.exchange, raw, private_source=_private_source(request))
            return Response(sealed, media_type="application/octet-stream", headers=_NO_STORE)
        except (NodeLinkError, ValueError, KeyError, TypeError, sqlite3.Error):
            # 对未完成双向认证的请求，不披露节点是否存在、是否启用或密钥状态。
            return Response(status_code=403, headers=_NO_STORE)
        finally:
            capacity.release()
