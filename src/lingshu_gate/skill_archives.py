"""校验云端 Skill ZIP，生成不依赖 ZIP 顺序、时间戳和外层目录的内容快照。"""

from __future__ import annotations

import hashlib
import io
import re
import stat
import struct
import unicodedata
import zipfile
import zlib
from dataclasses import dataclass, field
from pathlib import PurePosixPath
from typing import Any

import yaml

from lingshu_gate.project_uploads import _validated_zip_member
from lingshu_gate.service_io import ServiceConfigError, parse_document

MAX_SKILL_ZIP_BYTES = 4 * 1024 * 1024
MAX_SKILL_FILE_BYTES = 4 * 1024 * 1024
MAX_SKILL_EXTRACTED_BYTES = 16 * 1024 * 1024
MAX_SKILL_MEMBERS = 512
_MAX_ISSUES = 20
# 响应只提供包内定位，不携带原文。额外保留一条用于判断导出是否截断。
_MAX_REPORT_ISSUES = 1024
_NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
_DELIMITER = re.compile(r"^---[ \t]*$", re.MULTILINE)

# 只在明确的网络语境中略过路径，不全局豁免 /api、/v1 等目录名。
_WEB = re.compile(
    r"""(?<![A-Za-z0-9+.-])(?!(?:file):)(?:[A-Za-z][A-Za-z0-9+.-]{1,31}|\*)://[^\s"'`<>()\[\]，。；、]+"""
    r"""|(?:\b(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\s+"""
    r"""|(?:\b(?:route|endpoint|url|api)\b["']?|接口|路由)(?:\s*[:=：]\s*|\s+)"""
    r"""|\b(?:fetch|(?:app|router|middlewares)\.use|(?:app|router|requests|httpx)\."""
    r"""(?:get|post|put|patch|delete|route))\(\s*)"""
    r"""["'`]?/(?!/)[^\s"'`<>()\[\]，。；、]*""",
    re.IGNORECASE,
)
_HOME = re.compile(
    r"""(?<![A-Za-z0-9_./\\])(?:~[A-Za-z0-9_.-]*"""
    r"""[/\\]|(?:\$(?:env:)?(?:HOME|USERPROFILE|HOMEPATH)"""
    r"""|\$\{(?:env:)?(?:HOME|USERPROFILE|HOMEPATH)\}"""
    r"""|%(?:HOME|USERPROFILE|HOMEPATH)%)(?![A-Za-z0-9_]))""",
    re.IGNORECASE,
)
_LOCAL_PATHS = (
    ("file_uri", re.compile(r"(?<![A-Za-z0-9_])file:[/\\]", re.IGNORECASE)),
    ("windows_drive", re.compile(r"(?<![A-Za-z0-9_./\\-])[A-Za-z]:[/\\]")),
    # 正则中的协议分支（如 ://| 或 ://[^/）没有共享主机名。
    ("unc", re.compile(r"""(?<![\\/])(?:\\{2,}|//)(?!\[\^)[^\\/\s"'`<>|]+[\\/]+[^\s\\/]""")),
    ("home", _HOME),
)
_PLACEHOLDER = re.compile(r"<[^<>/\\$%\r\n]{1,128}>(?=/)")
_POSIX = re.compile(
    r"""(?:^|[\s"'`‘“=([{,:;>|（，：；、]|#!|读取|打开|位于|写入|保存到|安装在"""
    r"""|(?<=[\u3400-\u9fff])(?=/(?:home|Users|root|etc|tmp|var|usr|opt|mnt|srv|bin|dev|Volumes)(?:/|$)))"""
    r"""(?P<path>/(?!/)[^\s"'`<>()\[\]{},;，。；、：！？]*)"""
)
_SYSTEM_ROOT = re.compile(
    r"/(?:Users|Applications|Volumes|usr|home|root|etc|bin|sbin|boot|var|dev|tmp|mnt|media|opt|proc|sys|srv|run|"
    r"lib|lib64|private|app|data|work|workspace|workspaces)"
)
_FILE_CONTEXT = re.compile(
    r"""(?:(?<![A-Za-z0-9_-])(?:cd|cp|mv|cat|rm|mkdir|open|read|write)\b"""
    r"""|\b(?:file|path|dir|directory|root|cwd|output|source|target)\b"""
    r"""|文件|目录|路径|读取|打开|位于|写入|保存到|安装在)[\s:=(："'`]*$""",
    re.IGNORECASE,
)

# 仅匹配赋值或字符串方法中的正则字面量。字符类可包含斜杠，其他斜杠必须转义。
# 保留同一行其余部分，尤其是后续参数里的真实文件路径。
_JS_PATTERN = re.compile(
    r"""(?:[=:]|\.(?:replace(?:All)?|match(?:All)?|split|search)\()\s*+"""
    r"""/(?=[^/*])(?P<body>(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n])*+\]|[^/\\\[\r\n"']++)++)"""
    r"""/[dgimsuvy]*+(?=\s*+(?:[,;.)}\]]|$))"""
)
_JOIN_LEFT = re.compile(r"\b(?:root|cwd|source|target|output|path|dir|directory|file)\s+$", re.IGNORECASE)
_JOIN_RIGHT = re.compile(r"""[ \t]+[\w("'$]""")
_REGEX_SEPARATOR = re.compile(r"(?:(?<=\(\?:)|(?<=\|))/(?=\|)")


def _mask_pattern(match: re.Match[str]) -> str:
    body = match["body"]
    if body.startswith(("^", "[")) or re.search(r"\\[dDsSwWbB]", body):
        return " "
    return match[0]


@dataclass(frozen=True, slots=True)
class SkillArchive:
    name: str
    description: str = field(repr=False)
    digest: str
    _files: tuple[tuple[str, bytes], ...] = field(repr=False)

    @property
    def files(self) -> dict[str, bytes]:
        # 调用方可使用普通字典，但修改副本不会改变已核验的版本。
        return dict(self._files)


class SkillArchiveError(ValueError):
    def __init__(self, code: str, message: str, issues: list[dict[str, Any]] | None = None) -> None:
        super().__init__(message)
        self.code = code
        rows = issues or []
        self.issues = rows[:_MAX_ISSUES]
        self.additional_issues = rows[_MAX_ISSUES:_MAX_REPORT_ISSUES]
        self.truncated = len(rows) > _MAX_REPORT_ISSUES


def _invalid() -> SkillArchiveError:
    return SkillArchiveError("invalid_skill_archive", "请检查 ZIP 格式、成员类型、包内相对路径和重复文件。")


def _too_large() -> SkillArchiveError:
    return SkillArchiveError("skill_archive_too_large", "ZIP 或单文件上限 4 MiB，解压总量上限 16 MiB，最多 512 项。")


def _plan(archive: zipfile.ZipFile) -> dict[str, zipfile.ZipInfo]:
    infos = archive.infolist()
    if len(infos) > MAX_SKILL_MEMBERS:
        raise _too_large()
    total = 0
    members: dict[str, zipfile.ZipInfo] = {}
    seen: set[str] = set()
    # 记录显式文件和隐式父目录，避免先写子项再写同名文件或跨平台大小写别名。
    paths: dict[str, tuple[str, bool]] = {}
    for info in infos:
        parts, alias = _validated_zip_member(info)
        path = "/".join(parts)
        directory = info.is_dir()
        kind = stat.S_IFMT(info.external_attr >> 16)
        if (
            len(path) > 512
            or "." in info.orig_filename.split("/")
            or _HOME.match(path)
            or alias in seen
            or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
            or info.flag_bits & 0x40
            or (directory and info.file_size)
            or (kind and kind != (stat.S_IFDIR if directory else stat.S_IFREG))
        ):
            raise _invalid()
        seen.add(alias)
        for length in range(1, len(parts) + 1):
            prefix = "/".join(parts[:length])
            expected = (prefix, length < len(parts) or directory)
            if paths.setdefault(prefix.casefold(), expected) != expected:
                raise _invalid()
        total += info.file_size
        if info.file_size > MAX_SKILL_FILE_BYTES or total > MAX_SKILL_EXTRACTED_BYTES:
            raise _too_large()
        members[path] = info

    roots = [p for p, i in members.items() if not i.is_dir() and p.split("/")[-1].casefold() == "skill.md"]
    if len(roots) != 1 or roots[0].count("/") > 1 or roots[0].split("/")[-1] != "SKILL.md":
        raise SkillArchiveError("invalid_skill_archive", "请在包根或唯一的顶层目录放置一个 SKILL.md。")
    prefix = roots[0].removesuffix("SKILL.md")
    if prefix and any(path != prefix[:-1] and not path.startswith(prefix) for path in members):
        raise SkillArchiveError("invalid_skill_archive", "所有文件必须位于同一 Skill 目录。")
    plan = {path.removeprefix(prefix): info for path, info in members.items() if not info.is_dir()}
    if any(_HOME.match(path) for path in plan):
        raise _invalid()
    return plan


def _read_files(payload: bytes) -> dict[str, bytes]:
    if len(payload) > MAX_SKILL_ZIP_BYTES:
        raise _too_large()
    try:
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            files: dict[str, bytes] = {}
            for path, info in _plan(archive).items():
                with archive.open(info) as source:
                    data = source.read(info.file_size + 1)
                if len(data) != info.file_size:
                    raise _invalid()
                files[path] = data
            return files
    except SkillArchiveError:
        raise
    except (zipfile.BadZipFile, ValueError, RuntimeError, OSError, EOFError, struct.error, zlib.error):
        # 归档库和项目 ZIP 校验器的异常可能带有攻击者提供的完整路径。
        raise _invalid() from None


def is_skill_image(path: str, data: bytes) -> bool:
    if not path.startswith("assets/") or (data.isascii() and b"\x00" not in data):
        return False
    suffix = PurePosixPath(path).suffix.lower()
    if suffix == ".png":
        return data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR") and data.endswith(b"IEND\xaeB\x60\x82")
    if suffix in {".jpg", ".jpeg"}:
        return data.startswith(b"\xff\xd8\xff") and data.endswith(b"\xff\xd9")
    if suffix == ".gif":
        return data.startswith((b"GIF87a", b"GIF89a")) and data.endswith(b";")
    if suffix == ".webp":
        return data[:4] == b"RIFF" and data[8:12] == b"WEBP" and int.from_bytes(data[4:8], "little") + 8 == len(data)
    return False


def _local_path(line: str) -> str | None:
    if not any(c in line for c in "/\\$%"):
        return None
    text = _JS_PATTERN.sub(_mask_pattern, line) if "/" in line else line
    if "/|" in text:
        # 正则分支 (?:/|...) 中只替换单个分隔符，后面的分支仍参与扫描。
        text = _REGEX_SEPARATOR.sub(" ", text)
    text = _WEB.sub(" ", text.replace(r"\/", "/"))
    for code, pattern in _LOCAL_PATHS:
        if pattern.search(text):
            return code
    # <skill-dir>/doc.md 是占位符拼接，`/skill-name` 常用于表示斜线命令。
    text = _PLACEHOLDER.sub("ROOT", text)
    for match in _POSIX.finditer(text):
        path = match["path"]
        start = match.start("path")
        context = text[max(0, start - 80) : start]
        # pathlib 的中缀运算符有左右操作数。只跳过运算符，不跳过右侧路径。
        if path == "/" and _JOIN_LEFT.search(context) and _JOIN_RIGHT.match(text, start + 1):
            continue
        # “读取/校验”一类并列中文词不含路径分段、扩展名或引号。
        if context.endswith(("读取", "写入", "打开")) and re.fullmatch(r"/[\u3400-\u9fff]+", path):
            continue
        if _FILE_CONTEXT.search(context) or _SYSTEM_ROOT.fullmatch(path):
            return "posix"
        if path == "/" or (re.fullmatch(r"/[\w-]+", path) and not context.endswith(('"', "'", "=", "("))):
            continue
        return "posix"
    return None


def _scan(files: dict[str, bytes]) -> str:
    issues: list[dict[str, Any]] = []
    entry = ""
    for path, data in files.items():
        if len(issues) > _MAX_REPORT_ISSUES:
            break
        if is_skill_image(path, data):
            continue
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            issues.append({"file": path, "line": None, "code": "unsupported_text"})
            continue
        if path == "SKILL.md":
            entry = text
        if not any(c in text for c in "/\\$%\x00"):
            continue
        for number, line in enumerate(io.StringIO(text, newline=None), 1):
            code = "unsupported_text" if "\x00" in line else _local_path(line)
            if code:
                issues.append({"file": path, "line": number, "code": code})
                if len(issues) > _MAX_REPORT_ISSUES:
                    break
    if issues:
        raise SkillArchiveError(
            "skill_path_validation_failed",
            "请使用包内相对路径和 UTF-8 文本，二进制仅支持 assets 下的 PNG、JPEG、GIF、WebP。",
            issues,
        )
    return entry


def _metadata(text: str) -> tuple[str, str]:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    first = _DELIMITER.match(text)
    last = _DELIMITER.search(text, first.end()) if first else None
    if not first or not last:
        raise SkillArchiveError("invalid_skill_metadata", "SKILL.md 须以 --- 包围的 YAML 元数据开头。")
    header = text[first.end() : last.start()]
    try:
        data = parse_document(header.encode())
        # 额外检查 YAML 双引号转义后的值，覆盖扩展元数据和目录描述。
        if "\\" in header:
            for event in yaml.parse(header):
                if isinstance(event, yaml.ScalarEvent) and event.style == '"':
                    for value in event.value.splitlines():
                        if code := _local_path(value):
                            number = event.start_mark.line + 1 if event.start_mark else None
                            raise SkillArchiveError(
                                "skill_path_validation_failed",
                                "元数据包含本机路径，请改用包内相对路径。",
                                [{"file": "SKILL.md", "line": number, "code": code}],
                            )
    except (ServiceConfigError, OverflowError, yaml.YAMLError):
        raise SkillArchiveError("invalid_skill_metadata", "请检查 SKILL.md 的 YAML 格式、重复键和字段类型。") from None
    name = data.get("name")
    description = data.get("description")
    if not isinstance(name, str) or len(name) > 64 or not _NAME.fullmatch(name):
        raise SkillArchiveError("invalid_skill_metadata", "name 必须是 1 至 64 个小写字母、数字或分隔用的单个连字符。")
    if (
        not isinstance(description, str)
        or not description.strip()
        or len(description) > 1024
        or any(c not in "\r\n\t" and unicodedata.category(c) in {"Cc", "Cs"} for c in description)
    ):
        raise SkillArchiveError("invalid_skill_metadata", "description 必须是 1 至 1024 个字符的非空文本。")
    return name, description.strip()


def parse_skill_archive(payload: bytes) -> SkillArchive:
    files = _read_files(payload)
    name, description = _metadata(_scan(files))
    ordered = tuple(sorted(files.items()))
    digest = hashlib.sha256()
    for path, data in ordered:
        # 路径和内容分别带长度，避免不同文件边界拼接成同一字节串。
        for block in (path.encode(), data):
            digest.update(len(block).to_bytes(8, "big"))
            digest.update(block)
    return SkillArchive(name, description, digest.hexdigest(), ordered)
