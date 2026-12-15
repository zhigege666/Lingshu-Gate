"""Offline, bounded artifact export checks; no sandbox or runtime is started."""

from __future__ import annotations

import os

import pytest

from lingshu_gate.git_source import digest_json, verify_git_snapshot, network_secret_values
from lingshu_gate.network_artifact import _resolve_link, export_network_artifact
from filesystem_fixtures import make_link


def export(source, target, **options):
    target.mkdir(exist_ok=True)
    return export_network_artifact(source, target, ignored={".git"}, forbidden_values=["synthetic-proxy-secret"], cancelled=lambda: False, **options)


def test_regular_files_and_relative_internal_package_links_remain_contained(tmp_path):
    source, target = tmp_path / "source", tmp_path / "artifact"
    (source / "node_modules" / ".pnpm").mkdir(parents=True)
    (source / "node_modules" / ".pnpm" / "package.js").write_text("export {};")
    link = source / "node_modules" / "package.js"
    relative = ".pnpm/package.js"
    try:
        link.symlink_to(relative)
    except OSError as error:
        if os.name != "nt" or error.winerror != 1314:
            raise
        # 无 Windows 符号链接权限时，仍然校验实际导出的内容和相对目标解析。
        result = export(source, target)
        assert result["bytes"] == len("export {};")
        resolved = _resolve_link(target, target / "node_modules" / link.name, relative, {".git"})
        assert resolved.is_relative_to(target) and resolved.read_text() == "export {};"
        return
    result = export(source, target)
    assert result["bytes"] == len("export {};")
    exported = target / "node_modules" / link.name
    assert exported.is_symlink() and exported.resolve(strict=True).is_relative_to(target)
    assert exported.read_text() == "export {};"


@pytest.mark.parametrize("kind", ["absolute", "outside", "cycle", "ignored"])
def test_artifact_links_cannot_escape_or_copy_host_files(tmp_path, kind):
    source, target = tmp_path / "source", tmp_path / "artifact"
    source.mkdir()
    outside = tmp_path / "outside"
    outside.write_text("private-host-data")
    (source / ".git").mkdir()
    (source / ".git" / "private").write_text("hidden")
    links = {"absolute": str(outside), "outside": "../outside", "cycle": "link", "ignored": ".git/private"}
    make_link(source / "link", links[kind])
    with pytest.raises(ValueError, match="network_artifact_link_rejected"):
        _resolve_link(source, source / "link", links[kind], {".git"})
    with pytest.raises(ValueError, match="network_artifact_link_rejected"):
        export(source, target)


def test_artifact_scan_cross_chunk_network_value_is_rejected(tmp_path):
    source, target = tmp_path / "source", tmp_path / "artifact"
    source.mkdir()
    (source / "file").write_bytes(b"x" * (1024 * 1024 - 5) + b"synthetic-proxy-secret")
    with pytest.raises(ValueError, match="network_artifact_secret_rejected"):
        export(source, target)


def test_reflected_basic_secret_component_is_filtered_from_artifact(tmp_path):
    source, target = tmp_path / "source", tmp_path / "artifact"
    source.mkdir()
    target.mkdir()
    (source / "file").write_text("fixture-bare-private-token")
    values = network_secret_values({"git.git_credential": "public-username:fixture-bare-private-token"})
    assert "public-username" not in values
    with pytest.raises(ValueError, match="network_artifact_secret_rejected") as rejected:
        export_network_artifact(source, target, ignored=set(), forbidden_values=values, cancelled=lambda: False)
    assert "fixture-bare-private-token" not in str(rejected.value)


def test_artifact_size_file_count_cancel_and_timeout_bounds(tmp_path):
    source, target = tmp_path / "source", tmp_path / "artifact"
    source.mkdir()
    (source / "file").write_bytes(b"12345")
    with pytest.raises(ValueError, match="size_limit"):
        export(source, target, limits={"files": 2, "bytes": 4, "seconds": 30})
    os.unlink(target / "file")
    with pytest.raises(ValueError, match="file_limit"):
        export(source, target, limits={"files": 0, "bytes": 10, "seconds": 30})
    with pytest.raises(TimeoutError, match="network_artifact_timeout"):
        export(source, target, limits={"files": 2, "bytes": 10, "seconds": -1})
    with pytest.raises(InterruptedError):
        export_network_artifact(source, target, ignored=set(), forbidden_values=[], cancelled=lambda: True)


@pytest.mark.parametrize("change", ["content", "addition", "removal", "link", "inventory"])
def test_git_snapshot_drift_blocks_fixed_commit_reuse(tmp_path, change):
    import hashlib
    from lingshu_gate.registry import ToolExecutionError
    content = b"original"
    (tmp_path / "index.js").write_bytes(content)
    inventory = [{"path": "index.js", "size_bytes": len(content), "sha256": hashlib.sha256(content).hexdigest()}]
    upload = {"root_dir": str(tmp_path), "analysis": {"git_source": {"project_root": "."}, "included_files": inventory, "file_list_sha256": digest_json(inventory)}}
    verify_git_snapshot(upload)
    if change == "content":
        (tmp_path / "index.js").write_bytes(b"modified")
    if change == "addition":
        (tmp_path / "extra.js").write_bytes(b"new")
    if change == "removal":
        (tmp_path / "index.js").unlink()
    if change == "link":
        make_link(tmp_path / "link", "index.js")
    if change == "inventory":
        upload["analysis"]["file_list_sha256"] = "0" * 64
    with pytest.raises(ToolExecutionError) as rejected:
        verify_git_snapshot(upload)
    assert rejected.value.code == "git_snapshot_changed"


def test_directory_link_is_rejected_before_descent_and_snapshot_reuse(tmp_path):
    import hashlib
    from lingshu_gate.registry import ToolExecutionError

    source, outside, target = tmp_path / "source", tmp_path / "outside", tmp_path / "artifact"
    source.mkdir()
    outside.mkdir()
    (source / "index.js").write_bytes(b"ok")
    # 即使目标目录为空，后来往目录中增加文件也会改变快照边界。
    make_link(source / "dependency", outside, directory=True)
    inventory = [{"path": "index.js", "size_bytes": 2, "sha256": hashlib.sha256(b"ok").hexdigest()}]
    upload = {"root_dir": str(source), "analysis": {"git_source": {"project_root": "."},
              "included_files": inventory, "file_list_sha256": digest_json(inventory)}}
    with pytest.raises(ToolExecutionError) as rejected:
        verify_git_snapshot(upload)
    assert rejected.value.code == "git_snapshot_changed"
    (outside / "private").write_text("synthetic-private")
    with pytest.raises(ValueError, match="network_artifact_link_rejected"):
        export(source, target)
    assert not (target / "dependency").exists()
