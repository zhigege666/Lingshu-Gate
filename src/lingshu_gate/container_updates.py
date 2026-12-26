"""仅向宿主预设的 Watchtower 请求更新当前 Gate 容器。"""
from __future__ import annotations

import logging
import os
import re
import threading
import time
from pathlib import Path
from typing import Any

import httpx2

from lingshu_gate.registry import ToolExecutionError
from lingshu_gate.release_updates import ReleaseUpdateService
from lingshu_gate.runtime_environment import _in_container
from lingshu_gate.service_io import ServiceConfigError, secret_file

_TOKEN = Path("/run/secrets/lingshu_gate_update_token")
_ENDPOINT = "http://gate-updater:8080/v1/update"
_DAY = 24 * 60 * 60


def _conflict() -> ToolExecutionError:
    return ToolExecutionError("update_settings_conflict", "Update settings or release changed",
                              next_action="Reload settings and confirm the current release.")


class ContainerUpdates:
    def __init__(self, releases: ReleaseUpdateService) -> None:
        self.releases = releases
        self.container = os.getenv("LINGSHU_GATE_UPDATE_CONTAINER", "")
        self.in_container = _in_container()
        self._lock = threading.Lock()
        self._pending: tuple[str, float] | None = None
        self._stop = threading.Event()
        self._worker: threading.Thread | None = None

    def _mode(self) -> str:
        if not self.in_container:
            return "native"
        if not self.container:
            return "unconfigured"
        if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}", self.container):
            return "invalid"
        try:
            secret_file(_TOKEN)
        except ServiceConfigError:
            return "invalid"
        return "configured"

    def _pending_version(self) -> str | None:
        pending = self._pending
        return pending[0] if pending and pending[1] > time.monotonic() else None

    def view(self, can_manage: bool) -> dict[str, Any]:
        settings = self.releases.settings(include_schedule=True)
        due = settings.pop("next_check_at")
        return {"current_version": self.releases.current_version, **settings, "container_update": {
            "mode": self._mode(), "can_manage": can_manage, "automatic": due is not None,
            "next_check_at": due, "pending_version": self._pending_version(),
        }}

    def _require_configured(self) -> None:
        if self._mode() != "configured":
            raise ToolExecutionError("update_not_configured", "Container updater is not configured",
                                     next_action="Check the dedicated updater, container name and token file on the host.")

    def set_automatic(self, revision: int, enabled: bool, actor_id: str) -> None:
        if enabled:
            self._require_configured()
        due = int(time.time()) + _DAY if enabled else None
        with self.releases.database.session() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("INSERT OR IGNORE INTO release_update_settings(id, revision) VALUES(1, 0)")
            changed = db.execute("UPDATE release_update_settings SET next_check_at=?, revision=revision+1 "
                                 "WHERE id=1 AND revision=?", (due, revision))
            if changed.rowcount != 1:
                raise _conflict()
            self.releases.audit.emit_event("gate.release_update.automatic_changed", source="system_settings",
                                           payload={"actor_id": actor_id, "enabled": enabled}, connection=db)

    def _send(self, version: str, image: str) -> None:
        # 主机固定别名、单容器和正式版镜像。请求不接受 URL、镜像名或 Docker 参数。
        try:
            token = secret_file(_TOKEN)
            with httpx2.Client(trust_env=False, follow_redirects=False, timeout=5) as client:
                with client.stream("POST", _ENDPOINT, params={
                    "container": "^" + re.escape(self.container) + "$", "image": image, "async": "true",
                }, headers={"Authorization": "Bearer " + token}) as response:
                    if response.status_code != 202:
                        raise ToolExecutionError("update_rejected", "The updater did not accept the request",
                                                 next_action="Check the host updater configuration and status.")
        except ServiceConfigError:
            raise ToolExecutionError("update_not_configured", "Updater token unavailable",
                                     next_action="Check the mounted token file.") from None
        except (httpx2.HTTPError, OSError):
            # 连接断开时，宿主可能已收到请求。与正常回执一样避免立即重复触发。
            self._pending = (version, time.monotonic() + 600)
            raise ToolExecutionError("update_outcome_unknown", "Container update outcome is unknown",
                                     next_action="Check the running version and updater logs before retrying.") from None
        self._pending = (version, time.monotonic() + 600)

    def apply(self, revision: int, expected_version: str | None, actor_id: str | None) -> None:
        self._require_configured()
        if not self._lock.acquire(blocking=False):
            raise ToolExecutionError("update_busy", "An update is in progress", next_action="Check the running version.")
        try:
            if self._pending_version():
                raise ToolExecutionError("update_busy", "An update was already requested", next_action="Check the running version.")
            latest = self.releases.check(actor_id, for_update=True)
            version = latest["latest_version"]
            if expected_version is None and not latest["update_available"]:
                return
            if not latest["update_available"] or (expected_version is not None and expected_version != version):
                raise _conflict()
            # 发行工作流向不可变正文追加唯一的官方镜像行。只采用匹配该版本的仓库。
            repositories = re.findall(
                r"^Docker Hub mirror: `docker\.io/([a-z0-9][a-z0-9_-]{2,29}/lingshu-gate):" + re.escape(version) + r"`\r?$",
                latest["release_notes"], re.MULTILINE,
            )
            if len(repositories) != 1:
                raise ToolExecutionError("update_image_unverified", "Cannot verify the published Docker Hub image",
                                         next_action="Review the stable release and update manually.")
            # 查新版可能耗时。停机、关闭自动升级或更改代理后，不沿用先前的决定。
            payload = {"actor_id": actor_id, "automatic": actor_id is None, "target_version": version}
            with self.releases.database.session() as db:
                db.execute("BEGIN IMMEDIATE")
                row = db.execute("SELECT revision, next_check_at FROM release_update_settings WHERE id=1").fetchone()
                if self._stop.is_set() or (row["revision"] if row else 0) != revision:
                    raise _conflict()
                if actor_id is None and (not row or row["next_check_at"] is None):
                    raise _conflict()
                # 请求与设置变更共用写入顺序，宿主操作在事务提交后进行。
                self.releases.audit.emit_event("gate.release_update.requested", source="system_settings",
                                               payload=payload, connection=db)
            self._send(version, repositories[0] + ":latest")
            self.releases.audit.emit_event("gate.release_update.accepted", source="system_settings", payload=payload)
        finally:
            self._lock.release()

    def tick(self) -> None:
        now = int(time.time())
        db = self.releases.database
        row = db.query_one("SELECT revision, next_check_at FROM release_update_settings WHERE id=1 AND next_check_at<=?", (now,))
        if row is None:
            return
        # 检查前先持久化下次时间，避免升级重启或网络异常时反复触发。
        with db.session() as connection:
            claimed = connection.execute("UPDATE release_update_settings SET next_check_at=? "
                                         "WHERE id=1 AND revision=? AND next_check_at=?",
                                         (now + _DAY, row["revision"], row["next_check_at"]))
        if claimed.rowcount == 1:
            self.apply(row["revision"], None, None)

    def start(self) -> None:
        if not self.in_container or not self.container:
            return
        self._stop.clear()

        def run() -> None:
            while not self._stop.wait(60):
                try:
                    self.tick()
                except Exception as exc:
                    code = exc.code if isinstance(exc, ToolExecutionError) else "update_check_failed"
                    try:
                        self.releases.audit.emit_event("gate.release_update.automatic_failed", source="system_settings",
                                                       payload={"code": code})
                    except Exception:
                        logging.getLogger(__name__).warning("gate.release_update.audit_unavailable")

        self._worker = threading.Thread(target=run, daemon=True, name="gate-container-update")
        self._worker.start()

    def stop(self) -> None:
        self._stop.set()
        if self._worker:
            self._worker.join(timeout=2)
