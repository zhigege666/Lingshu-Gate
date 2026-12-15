"""No real engine, network, credentials or project scripts in these fixtures."""
from __future__ import annotations

import json
import os
import sqlite3
from dataclasses import replace
from pathlib import PureWindowsPath
from unittest.mock import patch

import pytest

from lingshu_gate.adapters.native_executor.controller import PodmanController
from lingshu_gate.adapters.native_executor.journal import JobJournal
from lingshu_gate.adapters.native_executor.packages import engine_satisfies
from lingshu_gate.adapters.safe_network_factory import create_safe_network_executor, unavailable_readiness
from lingshu_gate.config import Settings
from lingshu_gate.native_executor_config import NativeExecutorConfig
from lingshu_gate.registry import ToolExecutionError

IMAGE = "registry.example.invalid/gate-executor@sha256:" + "a" * 64


def config(tmp_path):
    root = tmp_path / "executor"
    root.mkdir(mode=0o700)
    (root / "workspaces").mkdir(mode=0o700)
    return NativeExecutorConfig(enabled=True, root=root, podman_bin=str(tmp_path / "podman"), image=IMAGE)


@pytest.mark.parametrize("image", ["node:latest", "node:22", "--privileged", "node@sha256:bad"])
def test_unpinned_administrator_images_are_rejected(tmp_path, image):
    with pytest.raises(ValueError):
        replace(config(tmp_path), image=image)


def test_core_factory_does_not_import_or_probe_engine(tmp_path):
    settings = Settings(runtime_role="core", native_executor=config(tmp_path))
    with patch("lingshu_gate.adapters.native_executor.executor.NativeNetworkExecutor", side_effect=AssertionError("Core must not touch the engine")):
        assert create_safe_network_executor(settings) is None
    assert unavailable_readiness(settings)["missing"] == ["core_gateway_only_native_delivery_disabled"]


def test_disabled_factory_and_other_platform_require_no_engine(tmp_path):
    assert create_safe_network_executor(Settings()) is None
    with patch("lingshu_gate.adapters.safe_network_factory.sys.platform", "darwin"):
        settings = Settings(native_executor=config(tmp_path))
        assert create_safe_network_executor(settings) is None
        assert unavailable_readiness(settings)["missing"] == ["unsupported_platform_linux_required"]


def test_disabled_default_configuration_loads_with_windows_path_semantics(monkeypatch):
    monkeypatch.delenv("LINGSHU_GATE_NATIVE_EXECUTOR", raising=False)
    with patch("lingshu_gate.native_executor_config.Path", PureWindowsPath):
        assert not Settings.from_env().native_executor.enabled
        assert not NativeExecutorConfig.parse({"enabled": False}).enabled


@pytest.mark.parametrize("enabled", [None, 0, 1, "false", "true"])
def test_executor_enablement_requires_an_explicit_boolean(enabled):
    with pytest.raises(ValueError, match="boolean"):
        NativeExecutorConfig.parse({"enabled": enabled})


@pytest.mark.parametrize("binary", ["podman", "./podman", "/usr/bin/podman\n"])
def test_enabled_executor_keeps_absolute_reviewed_binary_requirement(tmp_path, binary):
    with pytest.raises(ValueError, match="administrator-reviewed absolute Podman binary"):
        replace(config(tmp_path), podman_bin=binary)


def test_reviewed_windows_binary_cannot_enable_an_unsupported_executor():
    with patch("lingshu_gate.native_executor_config.Path", PureWindowsPath):
        config = NativeExecutorConfig.parse({"enabled": True, "root": r"C:\GateExecutor",
            "image": IMAGE, "podman_bin": r"C:\Program Files\Podman\podman.exe"})
        with patch("lingshu_gate.adapters.safe_network_factory.sys.platform", "win32"), patch(
            "lingshu_gate.adapters.native_executor.executor.NativeNetworkExecutor",
            side_effect=AssertionError("Windows must not touch the engine"),
        ):
            settings = Settings(native_executor=config)
            assert create_safe_network_executor(settings) is None
            assert unavailable_readiness(settings)["missing"] == ["unsupported_platform_linux_required"]


def test_workspace_without_actual_tmpfs_quota_fails_closed(tmp_path):
    controller = PodmanController(config(tmp_path))
    assert not controller._quota()
    with pytest.raises(ToolExecutionError) as blocked:
        controller.require_ready()
    assert "bounded_workspace" in blocked.value.details["missing"]


def test_journal_survives_restart_and_never_replays_a_phase(tmp_path):
    journal = JobJournal(tmp_path)
    first = journal.reserve("build:fixture:install", {"source": "a"}, "install")
    journal.update(first["key"], "running", container_id="b" * 64, cgroup="/fixture")
    journal.close()
    journal = JobJournal(tmp_path)
    assert journal.unfinished()[0]["container_id"] == "b" * 64
    with pytest.raises(InterruptedError):
        journal.reserve(first["key"], {"source": "a"}, "install")
    with pytest.raises(ToolExecutionError) as conflict:
        journal.reserve(first["key"], {"source": "changed"}, "install")
    assert conflict.value.code == "executor_idempotency_conflict"
    journal.close()


def test_journal_enforces_single_owner(tmp_path):
    journal = JobJournal(tmp_path)
    with pytest.raises(ToolExecutionError) as busy:
        JobJournal(tmp_path)
    assert busy.value.code == "executor_owner_busy"
    journal.close()


def test_failed_journal_open_releases_the_owner_lock(tmp_path):
    with patch("sqlite3.connect", side_effect=sqlite3.OperationalError("fixture")):
        with pytest.raises(sqlite3.OperationalError) as failure:
            JobJournal(tmp_path)
    # 即使异常回溯仍引用首次构造的对象，下一次启动也应当能立即接管。
    journal = JobJournal(tmp_path)
    assert failure.value.args == ("fixture",)
    journal.close()


def test_container_argv_is_fixed_offline_and_only_content_mounted(tmp_path):
    controller = PodmanController(config(tmp_path))
    directory = controller.workspaces / "fixture"
    directory.mkdir()
    (directory / "output").mkdir()
    (directory / "request.json").write_text(json.dumps({"kind": "tool_probe"}))
    observed = []
    def cli(argv, **kwargs):
        observed.extend(argv)
        return ("b" * 64).encode()
    with patch.object(controller, "_cli", side_effect=cli), patch("lingshu_gate.adapters.native_executor.controller._runner_user", return_value="1000:1000"):
        assert controller._create({"name": "gate-job-" + "a" * 32, "digest": "a" * 64}, directory, {}) == "b" * 64
    assert "--user=1000:1000" in observed
    for required in ["--pull=never", "--network=none", "--cap-drop=ALL", "--read-only", "--read-only-tmpfs=false", "--image-volume=ignore", "--unsetenv-all", "--restart=no", "--health-cmd=none", "--http-proxy=false", "--security-opt=no-new-privileges", "--cgroups=enabled", "--pids-limit=128", "--log-driver=none", "--entrypoint=/usr/bin/python3"]:
        assert required in observed
    assert not any("socket" in argument or "--privileged" in argument or "--network=host" in argument for argument in observed)
    assert IMAGE in observed


@pytest.mark.parametrize("node,engines,expected", [("22.13.0", "^20.17.0 || >=22.9.0", True), ("22.8.0", "^20.17.0 || >=22.9.0", False), ("20.17.0", "^20.17.0 || >=22.9.0", True), ("22.13.0", ">=22.13", True), ("22.12.0", ">=22.13", False), ("22.13.0", "unknown", False), ("22.13.0", "*", False)])
def test_exact_official_node_engines_and_unknown_syntax(node, engines, expected):
    assert engine_satisfies(node, engines) is expected


@pytest.mark.parametrize("name,kind", [("../escape", "file"), ("package/link", "link"), ("package/device", "device")])
def test_official_archive_rejects_traversal_links_and_special_types(tmp_path, name, kind):
    import io
    import tarfile
    from lingshu_gate.adapters.native_executor.packages import extract_official
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w:gz") as archive:
        entry = tarfile.TarInfo(name)
        entry.type = tarfile.SYMTYPE if kind == "link" else tarfile.CHRTYPE if kind == "device" else tarfile.REGTYPE
        archive.addfile(entry)
    target = tmp_path / "tool"
    target.mkdir()
    with pytest.raises(ToolExecutionError):
        extract_official(stream.getvalue(), target, {"files": 4, "expanded_bytes": 1024})
    assert not (tmp_path / "escape").exists()


def test_official_archive_pax_metadata_cannot_bypass_expanded_budget(tmp_path):
    import io
    import tarfile
    from lingshu_gate.adapters.native_executor.packages import extract_official
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w:gz", format=tarfile.PAX_FORMAT) as archive:
        entry = tarfile.TarInfo("package/file")
        entry.pax_headers = {"comment": "a" * (2 * 1024 * 1024)}
        archive.addfile(entry)
    target = tmp_path / "tool"
    target.mkdir()
    with pytest.raises(ToolExecutionError) as limited:
        extract_official(stream.getvalue(), target, {"files": 4, "expanded_bytes": 1024})
    assert limited.value.code == "package_manager_archive_limit"


@pytest.mark.parametrize("absent", ["cpu", "memory", "pids", "image", "namespaces_distinct", "runner_nondumpable"])
def test_start_readiness_identifies_actual_missing_controller_image_or_evidence(tmp_path, absent):
    settings = config(tmp_path)
    # 只检查绝对路径和文件模式。引擎、用户和命名空间证据均来自 Linux 测试夹具。
    binary = tmp_path / "podman"
    binary.touch(mode=0o500)
    binary.chmod(0o500)
    controller = PodmanController(settings)
    checks = {"network_disconnected", "namespaces_distinct", "root_readonly", "no_new_privileges", "capabilities_dropped", "controller_limits", "runner_nondumpable"} - {absent}
    def cli(argv, **kwargs):
        if argv[0] == "info":
            return json.dumps({"host": {"security": {"rootless": True}, "cgroupVersion": "v2", "cgroupControllers": list({"cpu", "memory", "pids"} - {absent})}}).encode()
        assert argv[:2] == ["image", "inspect"] and kwargs.get("allow_failure")
        return b"" if absent == "image" else json.dumps([{"RepoDigests": [IMAGE]}]).encode()
    report = {"report": {"checks": list(checks), "node_version": "22.13.0"}}
    module = "lingshu_gate.adapters.native_executor.controller"
    try:
        with (
            patch(module + ".sys", platform="linux"),
            patch(module + ".os", wraps=os) as host,
            patch(module + ".secure_directory"),
            patch.object(controller, "_quota", return_value=True),
            patch.object(controller, "_cli", side_effect=cli),
            patch.object(controller, "reconcile"),
            patch.object(controller, "run", return_value=report),
            patch.object(controller, "release_output"),
        ):
            host.getuid = lambda: 1000
            host.readlink = lambda path: "fixture:" + path
            host.X_OK = os.X_OK
            controller.start()
    finally:
        binary.chmod(0o700)
    expected = "delegated_cgroup_controller_" + absent + "_required" if absent in {"cpu", "memory", "pids"} else "preloaded_exact_image_digest_required" if absent == "image" else "sandbox_selftest_" + absent + "_required"
    assert expected in controller.readiness()["missing"]
    assert not controller.readiness()["available"]
    controller.journal.close()
