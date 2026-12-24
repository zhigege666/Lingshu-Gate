from __future__ import annotations

import base64
import io
import json
import stat
import struct
import zipfile
from dataclasses import FrozenInstanceError

import pytest

from lingshu_gate import skill_archives
from lingshu_gate.skill_archives import SkillArchiveError, parse_skill_archive

_SKILL = b"---\nname: demo-skill\ndescription: Example skill\n---\n# Demo\n"
_ENTRY = ("SKILL.md", _SKILL)


def _zip(*files: tuple[str | zipfile.ZipInfo, bytes], compression: int = zipfile.ZIP_DEFLATED) -> bytes:
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", compression=compression) as archive:
        for name, data in files:
            archive.writestr(name, data)
    return stream.getvalue()


def _reject(payload: bytes, code: str = "invalid_skill_archive") -> SkillArchiveError:
    with pytest.raises(SkillArchiveError) as exc:
        parse_skill_archive(payload)
    assert exc.value.code == code
    return exc.value


def test_normalizes_single_wrapper_and_content_digest_without_mutable_state() -> None:
    data = ("references/参考.md", "说明".encode())
    direct = parse_skill_archive(_zip(_ENTRY, data, compression=zipfile.ZIP_STORED))
    wrapped = parse_skill_archive(
        _zip(
            ("demo/", b""),
            ("demo/" + data[0], data[1]),
            ("demo/SKILL.md", _SKILL),
            ("demo/references/", b""),
        )
    )
    assert (direct.name, direct.description) == ("demo-skill", "Example skill")
    assert direct == wrapped
    assert len(bytes.fromhex(direct.digest)) == 32
    assert direct.files == dict([_ENTRY, data])
    assert parse_skill_archive(_zip(_ENTRY, ("references/参考.md", b"changed"))).digest != direct.digest
    assert parse_skill_archive(_zip(_ENTRY, ("references/other.md", data[1]))).digest != direct.digest
    direct.files.clear()
    assert direct.files["SKILL.md"] == _SKILL
    with pytest.raises(FrozenInstanceError):
        direct.digest = ""  # type: ignore[misc]


def test_bom_multiline_description_and_unicode_are_supported() -> None:
    content = "\ufeff---\r\nname: a-2\r\ndescription: |-\r\n  第一行\r\n  第二行\r\n---\r\n正文".encode()
    result = parse_skill_archive(_zip(("SKILL.md", content)))
    assert result.description == "第一行\n第二行"
    assert result.files["SKILL.md"] == content


@pytest.mark.parametrize(
    "document",
    [
        "# Missing metadata",
        "---\nname: sample\ndescription: Invalid",
        "---\nname: sample\n---",
        "---\ndescription: Example\n---",
        "---\nname: sample\nname: other\ndescription: Duplicate\n---",
        "---\nname: sample\ndescription: [items]\n---",
        "---\nname: sample\ndescription: ' '\n---",
        '---\nname: sample\ndescription: "value\\x1b"\n---',
        "---\nname: sample\ndescription: &a Sample\nextra: *a\n---",
        "---\nname: sample\ndescription: !!python/object:demo {}\n---",
        "---\nname: sample\ndescription: " + "a" * 1025 + "\n---",
    ],
)
def test_rejects_invalid_frontmatter(document: str) -> None:
    _reject(_zip(("SKILL.md", document.encode())), "invalid_skill_metadata")


@pytest.mark.parametrize("name", ["-a", "a-", "A", "a--b", "a_b", "a b", "名称", "a" * 65])
def test_limits_skill_name(name: str) -> None:
    _reject(_zip(("SKILL.md", _SKILL.replace(b"demo-skill", name.encode()))), "invalid_skill_metadata")


def test_accepts_exact_metadata_limits() -> None:
    content = f"---\nname: {'a' * 64}\ndescription: {'字' * 1024}\n---".encode()
    assert len(parse_skill_archive(_zip(("SKILL.md", content))).description) == 1024


@pytest.mark.parametrize(
    "names",
    [
        [],
        ["readme.md"],
        ["skill.md"],
        ["a/b/SKILL.md"],
        ["a/SKILL.md", "b/other.md"],
        ["a/SKILL.md", "SKILL.md"],
        ["SKILL.md", "references/SKILL.md"],
        ["SKILL.md", "skill.md"],
        ["SKILL.md", "foo", "foo/bar"],
        ["SKILL.md", "foo/bar", "foo"],
        ["SKILL.md", "ref/a", "REF/b"],
        ["SKILL.md", "ref/a", "ref/A"],
    ],
)
def test_rejects_missing_or_multiple_entries_and_member_collisions(names: list[str]) -> None:
    _reject(_zip(*[(item, _SKILL) for item in names]))


@pytest.mark.parametrize(
    "name",
    [
        "../private",
        "/private",
        "C:/private",
        "//host/private",
        "refs/./private",
        "~/private",
        "refs//private",
        "refs/private.",
        "refs/con.txt",
        "a" * 200 + "/" + "b" * 200 + "/" + "c" * 111,
    ],
)
def test_unsafe_member_names_never_appear_in_the_response(name: str) -> None:
    error = _reject(_zip(_ENTRY, (name, b"data")))
    assert "private" not in str(error) + json.dumps(error.issues)


def test_rejects_backslash_and_nul_before_zipfile_normalization() -> None:
    data = _zip(_ENTRY, ("dir/item.md", b"value"))
    _reject(data.replace(b"dir/item.md", b"dir\\item.md"))
    _reject(data.replace(b"dir/item.md", b"dir\x00item.md"))


def test_rejects_links_duplicate_and_encrypted_entries() -> None:
    link = zipfile.ZipInfo("link")
    link.create_system = 3
    link.external_attr = (stat.S_IFLNK | 0o777) << 16
    _reject(_zip(_ENTRY, (link, b"ref")))
    with pytest.warns(UserWarning, match="Duplicate name"):
        _reject(_zip(_ENTRY, _ENTRY))
    data = bytearray(_zip(_ENTRY))
    for offset in (6, data.index(b"PK\x01\x02") + 8):
        struct.pack_into("<H", data, offset, 1)
    _reject(bytes(data))


def test_rejects_corrupt_archive_and_bad_crc() -> None:
    _reject(b"bad archive")
    _reject(_zip(_ENTRY, compression=zipfile.ZIP_STORED).replace(b"Example", b"Changed"))


@pytest.mark.parametrize(
    ("budget", "limit"),
    [
        ("MAX_SKILL_ZIP_BYTES", 64),
        ("MAX_SKILL_MEMBERS", 1),
        ("MAX_SKILL_FILE_BYTES", 128),
        ("MAX_SKILL_EXTRACTED_BYTES", 1024),
    ],
)
def test_budget_rejects_before_opening_members(monkeypatch: pytest.MonkeyPatch, budget: str, limit: int) -> None:
    data = _zip(_ENTRY, ("asset", b"a" * 1024))
    monkeypatch.setattr(skill_archives, budget, limit)
    monkeypatch.setattr(zipfile.ZipFile, "open", lambda *_a, **_k: pytest.fail("must not decompress"))
    _reject(data, "skill_archive_too_large")


def test_rejects_real_high_compression_oversized_member() -> None:
    data = _zip(_ENTRY, ("asset", b"a" * (skill_archives.MAX_SKILL_FILE_BYTES + 1)))
    assert len(data) < skill_archives.MAX_SKILL_ZIP_BYTES
    _reject(data, "skill_archive_too_large")


@pytest.mark.parametrize(
    ("text", "reason"),
    [
        (r"读取C:\private\work.txt", "windows_drive"),
        ('target = "d:/private/work.txt"', "windows_drive"),
        (r'{"root": "E:\\private\\work"}', "windows_drive"),
        (r"\\private-host\private-share\file", "unc"),
        (r'{"share":"\\\\private-host\\private-share"}', "unc"),
        ("//private-host/private-share/file", "unc"),
        ("[参考](file:///private/ref.txt)", "file_uri"),
        ("FILE://private-host/share", "file_uri"),
        ("file:/private/ref.txt", "file_uri"),
        ("读取/private/ref.txt", "posix"),
        ('Path("/x/private/ref.txt")', "posix"),
        ("#!/usr/bin/env python3", "posix"),
        ("cd /", "posix"),
        ('open("/x")', "posix"),
        ("读取 /etc", "posix"),
        ("目标目录 /single-token", "posix"),
        ("生成路径位于/home/private/report.md", "posix"),
        ('open("/api/private.txt")', "posix"),
        ("[本地](/private/file.txt)", "posix"),
        ("示例 `/opt/private`", "posix"),
        ("~/.private/config", "home"),
        (r"~user\private\config", "home"),
        ("$HOME/.private/config", "home"),
        ("${HOME}/.private/config", "home"),
        (r"Join-Path $env:USERPROFILE 'private'", "home"),
        (r"%USERPROFILE%\private", "home"),
        (r"%HOMEDRIVE%%HOMEPATH%\private", "home"),
        ("https://example.test/docs 然后打开 /private/ref.txt", "posix"),
        ("GET /api/path 然后打开 /private/ref.txt", "posix"),
    ],
)
def test_detects_local_dependencies_without_echoing_content(text: str, reason: str) -> None:
    content = f"\ufeff标题\r\n{text} sensitive-value\r\n".encode()
    with pytest.raises(SkillArchiveError) as exc:
        parse_skill_archive(_zip(_ENTRY, ("references/ref.md", content)))

    assert exc.value.issues == [
        {"file": "references/ref.md", "line": 2, "code": reason},
    ]
    payload = json.dumps(exc.value.issues) + str(exc.value)
    assert "private" not in payload
    assert "sensitive-value" not in payload


@pytest.mark.parametrize(
    "text",
    [
        "[更多](references/info.md)",
        "python ./scripts/run.py --config=./references/config.json",
        "from pathlib import Path\nroot = Path(__file__).parent / 'assets'",
        "读取相对路径 ../references/doc.md",
        "`${SKILL_ROOT}/references/doc.md`",
        "$HOMELESS/scripts/run.py",
        "README.md 与 安装/配置",
        "https://example.test/a/b?next=/private/file",
        "下载 https://example.test/abc 然后 GET /files/a",
        "POST /v1/skills HTTP/1.1",
        "路由：/api/v1/status",
        "endpoint = '/custom/path'",
        "fetch('/api/v1/status')",
        '@router.get("/v1/status")',
        "x = a / b",
        "`新增`/`删除`/`更新`",
        "调用 `/demo-skill` 获取指引",
        "<skill-root>/scripts/run.py",
        "请读取 <本技能目录>/references/check.md",
        "URI demo-service://service/docs/chapter",
        "URL `/api/action`",
        "接口 /v1/action",
        "API /v1/action",
    ],
)
def test_avoids_relative_references_and_explicit_network_routes(text: str) -> None:
    parse_skill_archive(_zip(("SKILL.md", _SKILL + text.encode())))


@pytest.mark.parametrize(
    "line",
    [
        'plan = root / "plan.json"',
        'self.plan = self.root / name / "steps.json"',
        'report = output / f"result-{index}.txt"',
        'return (source / (stem + ".txt")).read_text()',
        'candidate = cwd / relative',
        'spec = {"url": "/console/status"}',
        "server.middlewares.use('/__proxy_status__', handler)",
        "写入/撤销记录均需保留。读取/校验通过不代表可提交。",
        r"const id = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;",
        r"const safe = input.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');",
        r"const trim = text.replace(/\s+/gu, ' ');",
        r"const redaction = { regex: /Bearer\s+[A-Za-z0-9._~+\/-]+=*/giu };",
        r'pattern = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*://[^/@\s]+@")',
        r'pattern = re.compile(r"^(?:[A-Za-z]:[\\/]|/|\\\\|(?:https?://|ssh://))")',
        "写回型格式化（如 `prettier --write` / `eslint --fix` / `stylelint --fix`）",
    ],
)
def test_syntax_is_not_a_local_dependency(line: str) -> None:
    parse_skill_archive(_zip(_ENTRY, ("scripts/example.txt", line.encode())))


@pytest.mark.parametrize(
    ("line", "code"),
    [
        ('p = root / "/abs/path.json"', "posix"),
        ("p = output / name; open('/data/logs')", "posix"),
        ('root = "/"', "posix"),
        ('Path("/")', "posix"),
        ('root / "a"; target = "/x"', "posix"),
        ("cd / && echo done", "posix"),
        ("写入/业务/记录.txt", "posix"),
        ("读取/校验结果.json", "posix"),
        ("写入/撤销后，读取/etc/passwd", "posix"),
        (r"let x = /foo\s+bar/gu; let p = '/opt/bin/tool';", "posix"),
        (r"const path = '/foo/bar/g';", "posix"),
        (r"const pattern = /abc/g; readFileSync('C:\files\key')", "windows_drive"),
        (r"const regex = /a/b; const p = '\\server\share\path';", "unc"),
        (r'{"url":"/api/status","root":"/etc/config"}', "posix"),
        (r"server.middlewares.use('/status', read('/usr/data'))", "posix"),
        (r'const re = /abc/; const url = "file:///tmp/ref";', "file_uri"),
        ('open("/portal/login")', "posix"),
        (r"dir = root / name; user = '$HOME/.private'", "home"),
        ("读取/根目录/配置", "posix"),
        ("write /", "posix"),
        ("--output /", "posix"),
    ],
)
def test_real_paths_alongside_language_syntax_are_blocked(line: str, code: str) -> None:
    error = _reject(_zip(_ENTRY, ("notes.md", line.encode())), "skill_path_validation_failed")
    assert error.issues == [{"file": "notes.md", "line": 1, "code": code}]


def test_scans_all_text_and_only_skips_recognized_binary_assets() -> None:
    png = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    )
    assert parse_skill_archive(_zip(_ENTRY, ("assets/sample.png", png))).files["assets/sample.png"] == png
    error = _reject(
        _zip(
            ("SKILL.md", _SKILL.replace(b"Example skill", b"/private/var")),
            ("references/readme.md", b"example:\r\n```\r\n/etc/demo\r\n```"),
            ("scripts/run", b"python /app/check.py"),
            ("assets/sample.png", b'{"dir": "/var/log/sample"}'),
            ("scripts/hidden.png", png),
        ),
        "skill_path_validation_failed",
    )
    assert [(i["file"], i["line"]) for i in error.issues] == [
        ("SKILL.md", 3),
        ("references/readme.md", 3),
        ("scripts/run", 1),
        ("assets/sample.png", 1),
        ("scripts/hidden.png", None),
    ]


def test_checks_yaml_decoded_description() -> None:
    data = _SKILL.replace(b"Example skill", rb'"\u002fprivate\u002fdata"')
    _reject(_zip(("SKILL.md", data)), "skill_path_validation_failed")


@pytest.mark.parametrize("data", [b"\xff", b"bad\x00text"])
def test_rejects_unscannable_text(data: bytes) -> None:
    error = _reject(_zip(_ENTRY, ("scripts/run.py", data)), "skill_path_validation_failed")
    assert error.issues[0]["code"] == "unsupported_text"


def test_limits_error_payload_without_allowing_content() -> None:
    error = _reject(_zip(_ENTRY, ("notes.txt", b"/tmp/example\n" * 21)), "skill_path_validation_failed")
    assert len(error.issues) == 20


@pytest.mark.parametrize("name", ["~/private", "$HOME/private", "%USERPROFILE%/private"])
def test_rejects_home_dependencies_after_removing_wrapper(name: str) -> None:
    _reject(_zip(("wrapper/SKILL.md", _SKILL), ("wrapper/" + name, b"info")))


def test_scans_yaml_escapes_in_nested_metadata_and_preserves_source_line_number() -> None:
    data = _SKILL.replace(b"Example skill", b'Example skill\nmetadata:\n  local: "\\u002fprivate\\u002fdata"')
    error = _reject(_zip(("SKILL.md", data)), "skill_path_validation_failed")
    assert error.issues == [{"file": "SKILL.md", "line": 5, "code": "posix"}]


def test_plain_text_disguised_as_gif_is_still_checked() -> None:
    error = _reject(_zip(_ENTRY, ("assets/example.gif", b"GIF89a\n/private/data;")), "skill_path_validation_failed")
    assert error.issues == [{"file": "assets/example.gif", "line": 2, "code": "posix"}]
