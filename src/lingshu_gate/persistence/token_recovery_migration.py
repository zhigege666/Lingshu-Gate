"""API 令牌回显策略与加密副本；旧令牌的摘要保持不变。"""
from __future__ import annotations

import sqlite3

from lingshu_gate.persistence.migrations import execute_sql_script

TOKEN_RECOVERY_MIGRATION_ID = "0026_gate_token_recovery"


def apply_token_recovery_migration(connection: sqlite3.Connection) -> None:
    execute_sql_script(connection, """
CREATE TABLE api_token_recovery_settings (
    id INTEGER PRIMARY KEY CHECK (id=1),
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    revision INTEGER NOT NULL CHECK (revision>=0)
);
INSERT INTO api_token_recovery_settings VALUES (1,1,0);
CREATE TABLE api_token_recovery_secrets (
    token_id TEXT PRIMARY KEY REFERENCES api_tokens(id) ON DELETE CASCADE,
    encrypted_value TEXT NOT NULL
);
""")
