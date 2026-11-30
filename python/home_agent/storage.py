"""Atomic local JSON persistence shared by settings and conversation history."""

import json
import os
from pathlib import Path


def write_json(path: Path, value: dict) -> None:
    """Write restricted-permission JSON and atomically replace the target file."""
    serialized = json.dumps(value, ensure_ascii=False, allow_nan=False)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = path.with_suffix(path.suffix + ".tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        handle.write(serialized)
        handle.flush()
        os.fsync(handle.fileno())
    temporary.replace(path)
