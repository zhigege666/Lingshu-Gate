"""只允许本人 Console 会话管理 Skill。验证 ZIP 与文件夹使用同一个导入入口。"""

from __future__ import annotations

import io
import zipfile
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile

from lingshu_gate.access_control import AccessControlStore
from lingshu_gate.application.console_session_security import ConsoleCsrfError, ConsoleSessionCsrf, live_console_session
from lingshu_gate.application.skills import MANAGE_SKILLS, SkillError, SkillLibrary
from lingshu_gate.auth import AuthPrincipal, AuthStore, hash_secret
from lingshu_gate.interfaces.control_api.console_security import console_origin_allowed
from lingshu_gate.skill_archives import (
    MAX_SKILL_EXTRACTED_BYTES,
    MAX_SKILL_FILE_BYTES,
    MAX_SKILL_MEMBERS,
    SkillArchiveError,
    parse_skill_archive,
)

BASE = "/v1/skills"
PRIVATE = {"Cache-Control": "no-store"}


class Publication(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    skill_id: str = Field(min_length=1, max_length=64)
    digest: str | None = Field(pattern=r"^[a-f0-9]{64}$")
    expected_revision: int = Field(ge=1)


def _archive(entries: list[tuple[str, bytes]]) -> bytes:
    if len(entries) == 1 and entries[0][0].lower().endswith(".zip") and "/" not in entries[0][0]:
        return entries[0][1]
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED) as target:
        for name, data in entries:
            target.writestr(name, data)
    return stream.getvalue()


async def _read_upload(request: Request) -> list[tuple[str, bytes]]:
    size = request.headers.get("content-length", "")
    if not size.isdecimal() or len(size) > 10 or int(size) > MAX_SKILL_EXTRACTED_BYTES + 1024 * 1024:
        raise HTTPException(413, detail="skill_archive_too_large")
    entries: list[tuple[str, bytes]] = []
    names: set[str] = set()
    total = 0
    async with request.form(max_files=MAX_SKILL_MEMBERS, max_fields=0) as form:
        for key, part in form.multi_items():
            if key != "files" or not isinstance(part, UploadFile) or not part.filename:
                raise HTTPException(400, detail="invalid_skill_archive")
            name = part.filename
            if len(name) > 512 or "\x00" in name or "\\" in name or name in names:
                raise HTTPException(400, detail="invalid_skill_archive")
            names.add(name)
            data = await part.read(MAX_SKILL_FILE_BYTES + 1)
            total += len(data)
            if len(data) > MAX_SKILL_FILE_BYTES or total > MAX_SKILL_EXTRACTED_BYTES:
                raise HTTPException(413, detail="skill_archive_too_large")
            entries.append((name, data))
    if not entries:
        raise HTTPException(400, detail="invalid_skill_archive")
    return entries


def register_personal_library_routes(app: FastAPI, auth: AuthStore, access: AccessControlStore, library: SkillLibrary) -> None:
    csrf = ConsoleSessionCsrf(auth)

    def owner(request: Request) -> AuthPrincipal:
        session = request.cookies.get(auth.cookie_name, "")
        current = live_console_session(auth, auth.authenticate_request(request), session)
        if not auth.enabled or current is None:
            raise HTTPException(403, detail="session_required")
        if not access.has_control_permission(current, MANAGE_SKILLS):
            raise HTTPException(403, detail="skill_permission_required", headers=PRIVATE)
        if request.method != "GET" and not console_origin_allowed(request):
            raise HTTPException(403, detail="origin_not_allowed")
        return current

    def ticket(request: Request, actor: AuthPrincipal, change: Publication | None, *, issue: bool) -> dict[str, Any]:
        target = "skills:publication" if change else "skills:upload"
        digest = hash_secret(change.model_dump_json() if change else "upload")
        session = request.cookies.get(auth.cookie_name, "")
        try:
            if issue:
                return csrf.issue(actor, session, target, digest)
            csrf.consume(actor, session, request.headers.get("x-gate-csrf", ""), target, digest)
            return {}
        except ConsoleCsrfError as exc:
            raise HTTPException(exc.status, detail=exc.code, headers=PRIVATE) from None

    @app.exception_handler(SkillError)
    async def skill_error(_: Request, exc: SkillError) -> JSONResponse:
        return JSONResponse({"detail": {"code": exc.code}}, status_code=exc.status, headers=PRIVATE)

    @app.post(BASE + "/csrf", tags=["skills"])
    def csrf_ticket(request: Request, change: Publication | None = None,
                    actor: AuthPrincipal = Depends(owner)) -> JSONResponse:
        return JSONResponse(ticket(request, actor, change, issue=True), headers=PRIVATE)

    @app.get(BASE, tags=["skills"])
    def index(actor: AuthPrincipal = Depends(owner)) -> JSONResponse:
        return JSONResponse({"skills": library.list_skills(actor.id)}, headers=PRIVATE)

    @app.post(BASE + "/upload", tags=["skills"])
    async def upload(request: Request, actor: AuthPrincipal = Depends(owner)) -> JSONResponse:
        await run_in_threadpool(ticket, request, actor, None, issue=False)
        entries = await _read_upload(request)

        def import_files() -> dict[str, Any]:
            try:
                archive = parse_skill_archive(_archive(entries))
            except SkillArchiveError as exc:
                status = 413 if exc.code == "skill_archive_too_large" else 422
                detail: dict[str, Any] = {"code": exc.code, "message": str(exc), "issues": exc.issues}
                if exc.additional_issues:
                    detail.update(additional_issues=exc.additional_issues, truncated=exc.truncated)
                raise HTTPException(status, detail=detail, headers=PRIVATE) from None
            # 上传期间会话或权限可能已改变。通过扫描后再次鉴权，再保存不可变版本。
            return library.upload(owner(request).id, archive)

        return JSONResponse(await run_in_threadpool(import_files), headers=PRIVATE)

    @app.post(BASE + "/publication", tags=["skills"])
    def publication(request: Request, change: Publication, actor: AuthPrincipal = Depends(owner)) -> JSONResponse:
        ticket(request, actor, change, issue=False)
        return JSONResponse(library.publish(actor.id, **change.model_dump()), headers=PRIVATE)

    @app.get(BASE + "/{skill_id}", tags=["skills"])
    def detail(skill_id: str, actor: AuthPrincipal = Depends(owner)) -> JSONResponse:
        return JSONResponse(library.detail(actor.id, skill_id), headers=PRIVATE)

    @app.get(BASE + "/{skill_id}/versions/{digest}/file", tags=["skills"])
    def preview(skill_id: str, digest: str, path: str = Query("SKILL.md", min_length=1, max_length=512),
                offset: int = Query(0, ge=0), actor: AuthPrincipal = Depends(owner)) -> JSONResponse:
        return JSONResponse(library.preview(actor.id, skill_id, digest, path, offset), headers=PRIVATE)
