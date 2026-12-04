"""独立且轻量的 JSON Schema 参数校验子进程。"""
from __future__ import annotations

import json
import sys
from typing import Any

MAX_ARGUMENT_BYTES = 1_048_576
MAX_SCHEMA_BYTES = 131_072


def _worker() -> None:
    # 子进程不继承 Gate 运行时对象；父进程在取消或超时时会终止它。
    if sys.platform == "linux":
        try:
            import resource

            resource.setrlimit(resource.RLIMIT_CPU, (2, 3))
            resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024, 512 * 1024 * 1024))
        except ImportError:
            pass  # 其他平台仍由父进程控制运行时限。

    from jsonschema import FormatChecker
    from jsonschema.validators import validator_for
    from referencing import Registry
    from referencing.exceptions import NoSuchResource

    def no_remote(uri: str) -> Any:
        raise NoSuchResource(ref=uri)  # type: ignore[call-arg]

    try:
        raw = sys.stdin.buffer.read(MAX_ARGUMENT_BYTES + MAX_SCHEMA_BYTES + 64)
        payload = json.loads(raw)
        schema = payload["schema"]
        cls = validator_for(schema, default=None) if "$schema" in schema else validator_for(schema)
        if cls is None:
            raise ValueError
        cls.check_schema(schema)
        cls(schema, format_checker=FormatChecker(), registry=Registry(retrieve=no_remote)).validate(payload["arguments"])  # type: ignore[call-arg]
        sys.stdout.write("valid")
    except Exception:  # noqa: BLE001 - 不回显不可信的 Schema 或参数。
        raise SystemExit(1) from None


if __name__ == "__main__":
    if sys.argv[1:] != ["--worker"]:
        raise SystemExit(2)
    _worker()
