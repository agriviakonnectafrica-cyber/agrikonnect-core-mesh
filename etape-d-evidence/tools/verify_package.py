# -*- coding: utf-8 -*-
"""Vérifie le dossier CORE-ETAPE-D-EVIDENCE-001 et son manifeste SHA-256."""
from pathlib import Path
import hashlib, json, re, sys


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def main(root):
    root = Path(root).resolve()
    manifest = root / "MANIFEST-ETAPE-D.sha256"
    assert manifest.is_file(), "Manifeste absent"
    expected = {}
    for line in manifest.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        digest, rel = line.split("  ", 1)
        assert len(digest) == 64
        expected[rel] = digest
    actual_files = sorted(str(p.relative_to(root)) for p in root.rglob("*") if p.is_file()
                          and p.name != "MANIFEST-ETAPE-D.sha256")
    assert sorted(expected) == actual_files, ("Fichiers non couverts", set(actual_files) - set(expected),
                                             "Entrées orphelines", set(expected) - set(actual_files))
    for rel, digest in expected.items():
        path = root / rel
        assert not path.is_symlink(), f"Lien symbolique interdit : {rel}"
        assert sha(path) == digest, f"Empreinte divergente : {rel}"
        assert not any(part in {".env", "node_modules", "__pycache__", "secrets"} for part in path.parts), rel
    dyn = json.loads((root / "dynamic-results.json").read_text())
    res = json.loads((root / "res22-results.json").read_text())
    assert len(dyn["results"]) == 33 and dyn["counts"] == {"PASS": 33}
    assert len(res["results"]) == 30 and res["counts"] == {"PASS": 30}
    assert all(r["status"] == "PASS" for r in dyn["results"] + res["results"])
    summary = json.loads((root / "execution-summary.json").read_text())
    assert summary["gate_f"] == "BLOCKED" and summary["production_values_arbitrated"] is False
    migration_manifest = json.loads((root / "migration-source-manifest.json").read_text())
    assert migration_manifest["count"] == 32
    forbidden = [
        re.compile(r"etape-d-root" + r"-test-only"),
        re.compile(r"BEGIN (?:RSA |EC )?PRIVATE KEY"),
        re.compile(r"SCRAM-SHA-256\$\d+:"),
        re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"),
    ]
    for rel in actual_files:
        path = root / rel
        text = path.read_text(errors="ignore")
        for pattern in forbidden:
            assert not pattern.search(text), f"Motif sensible interdit dans {rel}"
    result = {"status": "PASS", "root": str(root), "files": len(expected),
              "transverse": "33/33 PASS", "res22": "30/30 PASS",
              "migrations": 32, "manifest": manifest.name,
              "manifest_sha256": sha(manifest),
              "gate_f": "BLOCKED", "production_code": False}
    print(json.dumps(result, ensure_ascii=False))
    return result


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).resolve().parents[1])