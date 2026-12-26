"""Release update settings migration."""
from __future__ import annotations
import sqlite3
from lingshu_gate.persistence.migrations import execute_sql_script

RELEASE_UPDATES_MIGRATION_ID = "0025_gate_release_updates"
CONTAINER_UPDATE_MIGRATION_ID = "0029_container_update"

def apply_release_updates_migration(connection: sqlite3.Connection) -> None:
    execute_sql_script(connection, """
    CREATE TABLE release_update_settings (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        revision INTEGER NOT NULL,
        proxy_profile_id TEXT,
        proxy_profile_version INTEGER
    );
    """)


def apply_container_update_migration(connection: sqlite3.Connection) -> None:
    # 空值表示关闭。已有实例升级时保留代理选择，不自动启用容器升级。
    connection.execute("ALTER TABLE release_update_settings ADD COLUMN next_check_at INTEGER")
