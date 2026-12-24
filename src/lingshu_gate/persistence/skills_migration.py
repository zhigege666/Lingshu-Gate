"""个人 Skill 版本、文件和业务授权。旧授权默认不关联任何 Skill。"""

import sqlite3

from lingshu_gate.persistence.migrations import execute_sql_script

SKILLS_MIGRATION_ID = "0028_skills"


def apply_skills_migration(connection: sqlite3.Connection) -> None:
    execute_sql_script(connection, """
        CREATE TABLE skills (
            id TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            active_digest TEXT,
            revision INTEGER NOT NULL CHECK(revision > 0),
            updated_at TEXT NOT NULL,
            UNIQUE(owner_id, name)
        );
        CREATE TABLE skill_versions (
            skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
            digest TEXT NOT NULL,
            version INTEGER NOT NULL,
            description TEXT NOT NULL,
            created_at TEXT NOT NULL,
            file_count INTEGER NOT NULL,
            size_bytes INTEGER NOT NULL,
            PRIMARY KEY(skill_id, digest),
            UNIQUE(skill_id, version)
        );
        CREATE TABLE skill_files (
            skill_id TEXT NOT NULL,
            digest TEXT NOT NULL,
            path TEXT NOT NULL,
            data BLOB NOT NULL,
            PRIMARY KEY(skill_id, digest, path),
            FOREIGN KEY(skill_id, digest) REFERENCES skill_versions(skill_id, digest) ON DELETE CASCADE
        );
        CREATE TABLE skill_grants (
            kind TEXT NOT NULL CHECK(kind IN ('api', 'builtin', 'external')),
            authorization_id TEXT NOT NULL,
            skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
            PRIMARY KEY(kind, authorization_id, skill_id)
        );
        CREATE INDEX skill_grants_by_skill ON skill_grants(skill_id);
    """)
