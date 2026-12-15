"""在临时目录中构造真实链接和管道，不要求 Windows 开发人员模式。"""
from __future__ import annotations

import os
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

import pytest


@contextmanager
def posix_launcher_modes(root: Path) -> Iterator[None]:
    """Windows 的 chmod 只更新只读位。仅给临时 start.sh 记录实际请求的执行位。"""
    if os.name != "nt":
        yield
        return

    modes: dict[Path, int] = {}
    chmod, stat = Path.chmod, Path.stat

    def record(path, mode, **kwargs):
        chmod(path, mode, **kwargs)
        if path.name == "start.sh" and path.is_relative_to(root):
            modes[path] = mode & 0o111

    def read(path, **kwargs):
        info = stat(path, **kwargs)
        if path not in modes:
            return info
        return os.stat_result((info.st_mode | modes[path], *info[1:]))

    with patch.object(Path, "chmod", record), patch.object(Path, "stat", read):
        yield


def make_link(link: Path, target: str | Path, *, directory: bool = False) -> None:
    """优先使用符号链接。缺少创建权限时用 NTFS 联接验证拒绝重解析点的路径。"""
    try:
        link.symlink_to(target, target_is_directory=directory)
        return
    except OSError as error:
        if os.name != "nt" or error.winerror != 1314:
            raise
    import _winapi

    absolute = (link.parent / target).absolute()
    if absolute == link:
        # CreateJunction 要求目标已存在，先建立联接再使它指向自身。
        link.mkdir()
        staged = link.with_suffix(".junction")
        _winapi.CreateJunction(str(link), str(staged))
        link.rmdir()
        staged.rename(link)
    else:
        _winapi.CreateJunction(os.path.abspath(absolute), str(link))


def make_fifo(path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    if os.name != "nt":
        os.mkfifo(path)
        return
    import _winapi

    # Windows 没有 mkfifo。只替换打开这个路径的系统调用，返回真正的管道读句柄，
    # 让生产代码检查句柄类型和释放资源。目录枚举仍看到普通文件。
    path.touch()
    create_file = _winapi.CreateFile

    def open_pipe(name, access, share, security, disposition, flags, template):
        if Path(name) != path:
            return create_file(name, access, share, security, disposition, flags, template)
        assert flags & 0x00200000  # FILE_FLAG_OPEN_REPARSE_POINT
        reader, writer = _winapi.CreatePipe(None, 0)
        _winapi.CloseHandle(writer)
        return reader

    monkeypatch.setattr(_winapi, "CreateFile", open_pipe)
