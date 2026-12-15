"""执行器冻结产物的安全读取、目录发布和清理。"""
from __future__ import annotations

import os
import shutil
import stat
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import BinaryIO


def is_reparse_point(info: os.stat_result) -> bool:
    """Windows 目录联接和其他重解析点不一定被识别为符号链接。"""
    return bool((getattr(info, "st_file_attributes", 0) or 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def rename_directory(source: Path, destination: Path) -> None:
    # Windows 在目录句柄刚关闭时偶尔仍拒绝改名。只重试改名，绝不重跑命令或下载。
    for attempt in range(6):
        try:
            source.rename(destination)
            return
        except PermissionError as error:
            if (getattr(error, "winerror", None) not in {5, 32, 33}
                    or attempt == 5 or os.path.lexists(destination)):
                raise
            time.sleep(0.01 * 2 ** attempt)


def remove_frozen_tree(root: Path) -> None:
    """只用于已停止的任务目录或尚未发布的临时目录。"""
    info = root.lstat()
    if not stat.S_ISDIR(info.st_mode) or is_reparse_point(info):
        raise NotADirectoryError(root)
    root.chmod(0o700)
    for parent, folders, files in os.walk(root, followlinks=False):
        # 不穿过目录联接，也不能修改外部链接目标的权限。
        descend = []
        for name in folders:
            item = Path(parent) / name
            info = item.lstat()
            if not stat.S_ISLNK(info.st_mode) and not is_reparse_point(info):
                item.chmod(0o700)
                descend.append(name)
        folders[:] = descend
        if sys.platform == "win32":
            for name in files:
                item = Path(parent) / name
                info = item.lstat()
                if stat.S_ISREG(info.st_mode) and not is_reparse_point(info) and info.st_nlink == 1:
                    item.chmod(0o600)
    shutil.rmtree(root)


def _open_descriptor(path: Path) -> int:
    if sys.platform == "win32":
        import _winapi
        import msvcrt

        # 直接打开重解析点本身，避免在检查和打开之间被换成指向其他文件的链接。
        named = path.lstat()
        if not stat.S_ISREG(named.st_mode) or is_reparse_point(named):
            raise ValueError("safe_regular_file_rejected")
        open_reparse_point = 0x00200000
        share_read_delete = 0x1 | 0x4
        handle = _winapi.CreateFile(str(path), _winapi.GENERIC_READ, share_read_delete, 0,
                                    _winapi.OPEN_EXISTING, open_reparse_point, 0)
        try:
            if _winapi.GetFileType(handle) != _winapi.FILE_TYPE_DISK:
                raise ValueError("safe_regular_file_rejected")
            descriptor = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY | os.O_NOINHERIT)
        except BaseException:
            _winapi.CloseHandle(handle)
            raise
        # open_osfhandle 成功后，描述符接管原生句柄。
        try:
            if not os.path.samestat(named, os.fstat(descriptor)):
                raise ValueError("safe_regular_file_changed")
            return descriptor
        except BaseException:
            os.close(descriptor)
            raise
    if not hasattr(os, "O_NOFOLLOW") or not hasattr(os, "O_NONBLOCK"):
        raise ValueError("safe_regular_file_platform_unsupported")
    return os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)


@contextmanager
def open_regular_file(path: Path, *, maximum: int) -> Iterator[tuple[BinaryIO, os.stat_result]]:
    descriptor: int | None = None
    reader: BinaryIO | None = None
    try:
        descriptor = _open_descriptor(path)
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode) or is_reparse_point(before) or not 0 <= before.st_size <= maximum:
            raise ValueError("safe_regular_file_rejected")
        reader = os.fdopen(descriptor, "rb")
        descriptor = None
        yield reader, before
        after = os.fstat(reader.fileno())
        named = os.stat(path, follow_symlinks=False)
        if (not os.path.samestat(after, before) or not os.path.samestat(named, before)
                or (after.st_size, after.st_mtime_ns) != (before.st_size, before.st_mtime_ns)
                or not stat.S_ISREG(named.st_mode) or is_reparse_point(named)):
            raise ValueError("safe_regular_file_changed")
    finally:
        if reader is not None:
            reader.close()
        if descriptor is not None:
            os.close(descriptor)
