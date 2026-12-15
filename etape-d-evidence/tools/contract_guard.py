# -*- coding: utf-8 -*-
"""Garde-fou CI de l'Étape D : bloque tout Contract destructif non approuvé."""
from pathlib import Path
import re, sys, json

PATTERNS = [
    (r"\bDROP\s+TABLE\b", "DROP_TABLE"),
    (r"\bDROP\s+SCHEMA\b", "DROP_SCHEMA"),
    (r"\bDROP\s+COLUMN\b", "DROP_COLUMN"),
    (r"\bTRUNCATE\b", "TRUNCATE"),
    (r"\bALTER\s+TABLE\b[\s\S]*?\bRENAME\b", "RENAME"),
    (r"\bALTER\s+COLUMN\b[^;]*\bTYPE\b", "COLUMN_TYPE_CHANGE"),
]


def scan(paths):
    violations = []
    for path in paths:
        text = Path(path).read_text(encoding="utf-8")
        for pattern, code in PATTERNS:
            if re.search(pattern, text, re.I):
                violations.append({"file": str(path), "rule": code})
    return violations


if __name__ == "__main__":
    target = Path(sys.argv[1])
    files = sorted(target.rglob("*.sql")) if target.is_dir() else [target]
    violations = scan(files)
    result = {"status": "BLOCKED" if violations else "PASS", "files": len(files), "violations": violations}
    print(json.dumps(result, ensure_ascii=False))
    if len(sys.argv) > 2:
        Path(sys.argv[2]).write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    raise SystemExit(1 if violations else 0)