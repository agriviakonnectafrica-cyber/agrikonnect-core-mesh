# -*- coding: utf-8 -*-
"""Construit un manifeste SHA-256 autonome du lot, sans s'y inclure."""
from pathlib import Path
import hashlib

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "MANIFEST.sha256"
EXCLUDED_DIRS = {"__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"}


def main():
    lines = []
    files = []
    for path in sorted(ROOT.rglob("*")):
        if not path.is_file() or path == MANIFEST:
            continue
        if any(part in EXCLUDED_DIRS for part in path.parts):
            continue
        if path.suffix in {".pyc", ".pyo"}:
            continue
        rel = path.relative_to(ROOT).as_posix()
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        lines.append(f"{digest}  {rel}")
        files.append(rel)
    MANIFEST.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print({"manifest": str(MANIFEST), "files": len(files)})


if __name__ == "__main__":
    main()