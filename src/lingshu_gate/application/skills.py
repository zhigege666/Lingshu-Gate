"""个人云端 Skill 库。版本只追加，文件按精确键在 SQLite 内读取，不落地执行。"""

from __future__ import annotations

import base64
import sqlite3
from typing import Any
from uuid import uuid4

from lingshu_gate.auth import iso_now
from lingshu_gate.database import SQLiteDatabase
from lingshu_gate.observability_store import ObservabilityStore
from lingshu_gate.skill_archives import SkillArchive, is_skill_image

MANAGE_SKILLS = "skills.manage.self"
MAX_READ_CHARS = 16_384


class SkillError(Exception):
    def __init__(self, code: str, status: int = 404) -> None:
        self.code, self.status = code, status
        super().__init__(code)


def available_skills(db: sqlite3.Connection, owner: str, kind: str, authorization_id: str,
                     *, selected_only: bool = False) -> list[dict[str, Any]]:
    rows = db.execute("""
        SELECT s.id, s.name, s.revision, v.description, v.digest, v.version, g.skill_id IS NOT NULL AS selected
        FROM skills s JOIN skill_versions v ON v.skill_id=s.id AND v.digest=s.active_digest
        LEFT JOIN skill_grants g ON g.skill_id=s.id AND g.kind=? AND g.authorization_id=?
        WHERE s.owner_id=? AND (?=0 OR g.skill_id IS NOT NULL)
        ORDER BY s.name
    """, (kind, authorization_id, owner, int(selected_only)))
    return [{**dict(row), "selected": bool(row["selected"])} for row in rows]


def read_file(db: sqlite3.Connection, skill_id: str, digest: str, path: str,
              offset: int, limit: int = MAX_READ_CHARS) -> dict[str, Any]:
    """调用方在同一读快照内校验所属用户、版本及访问权。路径只作键，不参与文件系统拼接。"""
    row = db.execute("SELECT data FROM skill_files WHERE skill_id=? AND digest=? AND path=?",
                     (skill_id, digest, path)).fetchone()
    if row is None:
        raise SkillError("skill_file_not_found")
    data = bytes(row["data"])
    if is_skill_image(path, data):
        text, encoding = base64.b64encode(data).decode("ascii"), "base64"
    else:
        text, encoding = data.decode("utf-8-sig"), "utf-8"
    if offset > len(text):
        raise SkillError("invalid_skill_offset", 400)
    end = min(offset + limit, len(text))
    return {"id": skill_id, "digest": digest, "path": path, "encoding": encoding,
            "text": text[offset:end], "offset": offset, "next_offset": end if end < len(text) else None}


def list_files(db: sqlite3.Connection, skill_id: str, digest: str) -> list[dict[str, Any]]:
    return [dict(row) for row in db.execute(
        "SELECT path, length(data) AS size_bytes FROM skill_files WHERE skill_id=? AND digest=? ORDER BY path",
        (skill_id, digest))]


class SkillLibrary:
    def __init__(self, database: SQLiteDatabase, events: ObservabilityStore) -> None:
        self.database, self.events = database, events

    def list_skills(self, owner: str) -> list[dict[str, Any]]:
        return [dict(row) for row in self.database.query_all("""
            SELECT s.id, s.name, s.revision, s.updated_at, s.active_digest, v.description,
                   v.digest AS latest_digest, v.version AS latest_version, a.version AS active_version,
                   (SELECT count(*) FROM skill_grants g WHERE g.skill_id=s.id) AS grant_count
            FROM skills s JOIN skill_versions v ON v.skill_id=s.id AND
                v.version=(SELECT max(version) FROM skill_versions WHERE skill_id=s.id)
            LEFT JOIN skill_versions a ON a.skill_id=s.id AND a.digest=s.active_digest
            WHERE s.owner_id=? ORDER BY s.updated_at DESC, s.name
        """, (owner,))]

    @staticmethod
    def _owned(db: sqlite3.Connection, owner: str, skill_id: str) -> sqlite3.Row:
        row = db.execute("SELECT id, name, active_digest, revision, updated_at FROM skills WHERE id=? AND owner_id=?",
                         (skill_id, owner)).fetchone()
        if row is None:
            raise SkillError("skill_not_found")
        return row

    def detail(self, owner: str, skill_id: str) -> dict[str, Any]:
        with self.database.session() as db:
            db.execute("BEGIN")
            skill = self._owned(db, owner, skill_id)
            versions = db.execute("""
                SELECT digest, version, description, file_count, size_bytes, created_at
                FROM skill_versions WHERE skill_id=? ORDER BY version DESC
            """, (skill_id,))
            return {**dict(skill), "versions": [dict(row) for row in versions]}

    def preview(self, owner: str, skill_id: str, digest: str, path: str, offset: int) -> dict[str, Any]:
        with self.database.session() as db:
            db.execute("BEGIN")
            self._owned(db, owner, skill_id)
            result = read_file(db, skill_id, digest, path, offset)
            if path == "SKILL.md" and offset == 0:
                result["files"] = list_files(db, skill_id, digest)
            return result

    def upload(self, owner: str, archive: SkillArchive) -> dict[str, Any]:
        now, files = iso_now(), archive.files
        with self.database.session() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT id FROM skills WHERE owner_id=? AND name=?", (owner, archive.name)).fetchone()
            skill_id = row["id"] if row else str(uuid4())
            existing = db.execute("SELECT version FROM skill_versions WHERE skill_id=? AND digest=?",
                                  (skill_id, archive.digest)).fetchone()
            if existing:
                return {"id": skill_id, "version": existing["version"], "digest": archive.digest, "created": False}
            if row:
                db.execute("UPDATE skills SET revision=revision+1, updated_at=? WHERE id=?", (now, skill_id))
            else:
                db.execute("INSERT INTO skills(id,owner_id,name,revision,updated_at) VALUES(?,?,?,1,?)",
                           (skill_id, owner, archive.name, now))
            version = db.execute("SELECT coalesce(max(version),0)+1 FROM skill_versions WHERE skill_id=?",
                                 (skill_id,)).fetchone()[0]
            db.execute("""INSERT INTO skill_versions
                (skill_id,digest,version,description,created_at,file_count,size_bytes) VALUES(?,?,?,?,?,?,?)""",
                (skill_id, archive.digest, version, archive.description, now, len(files), sum(map(len, files.values()))))
            db.executemany("INSERT INTO skill_files(skill_id,digest,path,data) VALUES(?,?,?,?)",
                           ((skill_id, archive.digest, path, data) for path, data in files.items()))
            self.events.emit_event("gate.skills.uploaded", source="skills", subject_type="skill", subject_id=skill_id,
                                   payload={"actor_id": owner, "version": version, "digest": archive.digest}, connection=db)
            return {"id": skill_id, "version": version, "digest": archive.digest, "created": True}

    def publish(self, owner: str, skill_id: str, digest: str | None, expected_revision: int) -> dict[str, Any]:
        with self.database.session() as db:
            db.execute("BEGIN IMMEDIATE")
            skill = self._owned(db, owner, skill_id)
            if skill["revision"] != expected_revision:
                raise SkillError("revision_conflict", 409)
            if skill["active_digest"] == digest:
                return dict(skill)
            if digest is not None and not db.execute(
                "SELECT 1 FROM skill_versions WHERE skill_id=? AND digest=?", (skill_id, digest)
            ).fetchone():
                raise SkillError("skill_version_not_found")
            db.execute("UPDATE skills SET active_digest=?, revision=revision+1, updated_at=? WHERE id=?",
                       (digest, iso_now(), skill_id))
            if digest is None:
                # 停用同时撤销分发权限；以后再次发布也不会恢复旧授权。
                db.execute("DELETE FROM skill_grants WHERE skill_id=?", (skill_id,))
            self.events.emit_event("gate.skills.published" if digest else "gate.skills.disabled",
                                   source="skills", subject_type="skill", subject_id=skill_id,
                                   payload={"actor_id": owner, "previous_digest": skill["active_digest"],
                                            "digest": digest, "revision": expected_revision + 1}, connection=db)
            return dict(self._owned(db, owner, skill_id))
