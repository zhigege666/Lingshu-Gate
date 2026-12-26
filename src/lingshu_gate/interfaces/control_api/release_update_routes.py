"""Authenticated GitHub release update configuration and checks."""
from __future__ import annotations

from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from lingshu_gate.access_control import AccessControlStore, AccessDeniedError
from lingshu_gate.auth import AuthPrincipal, AuthStore
from lingshu_gate.container_updates import ContainerUpdates
from lingshu_gate.interfaces.control_api.console_security import console_origin_allowed
from lingshu_gate.release_updates import ReleaseUpdateService
from lingshu_gate.registry import ToolExecutionError


class UpdateSettingsWrite(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    expected_revision: int = Field(ge=0)
    proxy_profile_id: str | None = Field(default=None, min_length=1, max_length=128)
    proxy_profile_version: int | None = Field(default=None, ge=1)


class ContainerUpdateWrite(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    expected_revision: int = Field(ge=0)
    confirmed: bool


class ApplyUpdate(ContainerUpdateWrite):
    expected_version: str = Field(max_length=96, pattern=r"^[0-9]+\.[0-9]+\.[0-9]+$")


class AutomaticUpdate(ContainerUpdateWrite):
    enabled: bool


def register_release_update_routes(
    app: FastAPI, *, service: ReleaseUpdateService, auth: AuthStore, access: AccessControlStore,
) -> ContainerUpdates:
    containers = ContainerUpdates(service)

    def manage(request: Request) -> AuthPrincipal:
        principal = auth.authenticate_request(request)
        try:
            access.require_control_permission(principal, "system_settings.manage")
        except AccessDeniedError as exc:
            raise HTTPException(status_code=403, detail=exc.reason) from exc
        return principal

    def can_update(principal: AuthPrincipal) -> bool:
        return (principal.auth_type == "session" and "admin" in principal.roles and
                not principal.must_change_password and auth.enabled)

    def administrator(request: Request, principal: AuthPrincipal = Depends(manage)) -> AuthPrincipal:
        if not can_update(principal) or "authorization" in request.headers or not console_origin_allowed(request):
            raise HTTPException(403, detail={"code": "update_admin_session_required"})
        return principal

    def invoke(action: Any) -> Any:
        try:
            return action()
        except ToolExecutionError as exc:
            raise HTTPException(status_code=409, detail=exc.to_payload()["error"]) from None
        except (ValueError, KeyError):
            raise HTTPException(status_code=400, detail={
                "code": "update_settings_invalid", "message": "Invalid update configuration",
            }) from None

    @app.get("/v1/system-settings/updates", tags=["settings"])
    def get_settings(_principal: AuthPrincipal = Depends(manage)) -> dict[str, Any]:
        return containers.view(can_update(_principal))

    @app.put("/v1/system-settings/updates", tags=["settings"])
    def put_settings(body: dict[str, Any], _principal: AuthPrincipal = Depends(manage)) -> dict[str, Any]:
        def action() -> dict[str, Any]:
            parsed = UpdateSettingsWrite.model_validate(body)
            return service.save(
                expected_revision=parsed.expected_revision,
                proxy_profile_id=parsed.proxy_profile_id,
                proxy_profile_version=parsed.proxy_profile_version,
                actor_id=_principal.id,
            )
        return invoke(action)

    @app.post("/v1/system-settings/updates/check", tags=["settings"])
    def check_updates(_principal: AuthPrincipal = Depends(manage)) -> dict[str, Any]:
        return invoke(lambda: service.check(_principal.id))

    @app.post("/v1/system-settings/updates/apply", tags=["settings"], status_code=202)
    def apply_update(body: ApplyUpdate, actor: AuthPrincipal = Depends(administrator)) -> dict[str, Any]:
        if not body.confirmed:
            raise HTTPException(400, detail={"code": "update_confirmation_required"})
        invoke(lambda: containers.apply(body.expected_revision, body.expected_version, actor.id))
        return {"target_version": body.expected_version}

    @app.put("/v1/system-settings/updates/automatic", tags=["settings"])
    def automatic(body: AutomaticUpdate, actor: AuthPrincipal = Depends(administrator)) -> dict[str, Any]:
        if not body.confirmed:
            raise HTTPException(400, detail={"code": "update_confirmation_required"})
        invoke(lambda: containers.set_automatic(body.expected_revision, body.enabled, actor.id))
        return containers.view(True)

    return containers
