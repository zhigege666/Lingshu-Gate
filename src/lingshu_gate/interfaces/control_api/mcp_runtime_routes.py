"""MCP runtime server control-plane routes."""

from __future__ import annotations

from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Query

from lingshu_gate.access_control import AccessControlStore
from lingshu_gate.auth import AuthPrincipal
from lingshu_gate.config import Settings
from lingshu_gate.interfaces.control_api.dependencies import AuthDependency
from lingshu_gate.mcp_runtime import McpRuntimeManager
from lingshu_gate.mcp_server_detail import McpServerDetailSection, build_mcp_server_detail
from lingshu_gate.models import McpServerListResponse, McpServerStatusResponse
from lingshu_gate.observability_store import ObservabilityStore


def register_mcp_runtime_routes(
    app: FastAPI,
    *,
    settings: Settings,
    mcp_runtime: McpRuntimeManager,
    observability_store: ObservabilityStore,
    access_store: AccessControlStore,
    require_operations_manager: AuthDependency,
) -> None:
    """Register server inventory and lifecycle routes."""

    @app.get(
        "/v1/mcp/servers",
        response_model=McpServerListResponse,
        tags=["mcp"],
    )
    def list_mcp_servers(principal: AuthPrincipal = Depends(require_operations_manager)) -> McpServerListResponse:
        result = mcp_runtime.list_servers()
        if access_store.node_links is not None:
            result.servers.extend(access_store.node_links.remote_servers(principal))
        return result

    @app.get(
        "/v1/mcp/servers/{server_id}",
        response_model=McpServerStatusResponse,
        tags=["mcp"],
    )
    def get_mcp_server(server_id: str, principal: AuthPrincipal = Depends(require_operations_manager)) -> McpServerStatusResponse:
        if access_store.node_links is not None:
            for remote in access_store.node_links.remote_servers(principal):
                if remote.id == server_id:
                    return remote
        try:
            return mcp_runtime.get_server(server_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.get(
        "/v1/mcp/servers/{server_id}/detail",
        tags=["mcp"],
        dependencies=[Depends(require_operations_manager)],
    )
    def get_mcp_server_detail(
        server_id: str,
        section: McpServerDetailSection | None = None,
        limit: int = Query(default=80, ge=1, le=200),
        principal: AuthPrincipal = Depends(require_operations_manager),
    ) -> dict[str, Any]:
        if section in {None, "logs", "events", "recovery"}:
            if access_store.observability_server_ids(principal, [server_id]) == []:
                raise HTTPException(404, detail="MCP log scope not found")
        try:
            return build_mcp_server_detail(
                settings,
                mcp_runtime,
                observability_store,
                server_id,
                section=section,
                limit=limit,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.post(
        "/v1/mcp/servers/{server_id}/start",
        response_model=McpServerStatusResponse,
        tags=["mcp"],
        dependencies=[Depends(require_operations_manager)],
    )
    def start_mcp_server(server_id: str) -> McpServerStatusResponse:
        try:
            server = mcp_runtime.request_start(server_id)
        except KeyError as exc:
            observability_store.add_log(
                "error",
                f"Server start failed: {server_id}",
                source="runtime",
                server_id=server_id,
                event_type="gate.server.failed",
                payload={"error": str(exc)},
            )
            raise HTTPException(status_code=404, detail=str(exc)) from exc

        observability_store.emit_event(
            "gate.server.started",
            source="runtime",
            subject_type="server",
            subject_id=server_id,
        )
        return server

    @app.post(
        "/v1/mcp/servers/{server_id}/stop",
        response_model=McpServerStatusResponse,
        tags=["mcp"],
        dependencies=[Depends(require_operations_manager)],
    )
    def stop_mcp_server(server_id: str) -> McpServerStatusResponse:
        try:
            server = mcp_runtime.request_stop(server_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        observability_store.emit_event(
            "gate.server.stopped",
            source="runtime",
            subject_type="server",
            subject_id=server_id,
        )
        return server

    @app.post(
        "/v1/mcp/servers/{server_id}/restart",
        response_model=McpServerStatusResponse,
        tags=["mcp"],
        dependencies=[Depends(require_operations_manager)],
    )
    def restart_mcp_server(server_id: str) -> McpServerStatusResponse:
        try:
            server = mcp_runtime.request_restart(server_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        observability_store.emit_event(
            "gate.server.restarted",
            source="runtime",
            subject_type="server",
            subject_id=server_id,
        )
        return server

    @app.get(
        "/v1/mcp/servers/{server_id}/tools",
        tags=["mcp"],
        dependencies=[Depends(require_operations_manager)],
    )
    def list_mcp_server_tools(server_id: str) -> list[dict[str, object]]:
        try:
            return mcp_runtime.list_server_tools(server_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
