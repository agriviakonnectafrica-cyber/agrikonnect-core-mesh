# -*- coding: utf-8 -*-
"""Vérification globale des preuves, de l'intégrité et des limites du lot."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "evidence"
EVIDENCE.mkdir(exist_ok=True)
checks = []


def check(cid, label, condition, details=""):
    checks.append({"id": cid, "controle": label, "resultat": "PASS" if condition else "FAIL", "details": str(details)})


for script, evidence_name in (("verify_openapi.py", "openapi"), ("verify_events.py", "jsonschema")):
    proc = subprocess.run([sys.executable, str(ROOT / "tools" / script)], cwd=ROOT, text=True, capture_output=True, timeout=180)
    check(f"GLOBAL-{evidence_name.upper()}-RUN", f"{script} exécuté avec succès", proc.returncode == 0, proc.stdout.strip() or proc.stderr.strip())
    check(f"GLOBAL-{evidence_name.upper()}-OUT", f"Sortie {script} lisible", proc.stdout.strip().startswith("{"), proc.stdout[:300])

api = json.loads((EVIDENCE / "openapi-validation.json").read_text(encoding="utf-8"))
evt = json.loads((EVIDENCE / "jsonschema-validation.json").read_text(encoding="utf-8"))
compat = json.loads((EVIDENCE / "event-compatibility.json").read_text(encoding="utf-8"))
check("GLOBAL-API-SUMMARY", "Synthèse OpenAPI sans échec", api["summary"]["checks_fail"] == 0 and api["summary"]["specifications"] == 8 and api["summary"]["paths"] == 73 and api["summary"]["operations"] == 103, api["summary"])
check("GLOBAL-EVT-SUMMARY", "Synthèse JSON Schema sans échec", evt["summary"]["checks_fail"] == 0 and evt["summary"]["event_types"] == 58 and evt["summary"]["schemas"] == 61 and evt["summary"]["valid_examples"] == 58 and evt["summary"]["negative_cases_rejected"] == 22, evt["summary"])
check("GLOBAL-COMPAT", "Baseline sans retrait ni modification", not compat["removedEventTypes"] and not compat["changedBaselineSchemas"], {"removed": compat["removedEventTypes"], "changed": compat["changedBaselineSchemas"]})

manifest = ROOT / "MANIFEST.sha256"
check("GLOBAL-MANIFEST-EXISTS", "Manifeste SHA-256 présent", manifest.is_file(), manifest)
listed = {}
if manifest.is_file():
    for line in manifest.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        digest, rel = line.split("  ", 1)
        listed[rel] = digest
    check("GLOBAL-MANIFEST-FORMAT", "Manifeste au format SHA-256", all(len(d) == 64 and all(c in "0123456789abcdef" for c in d) for d in listed.values()), len(listed))
    mismatches = []
    for rel, expected in listed.items():
        path = ROOT / rel
        if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            mismatches.append(rel)
    check("GLOBAL-MANIFEST-HASH", "Toutes les empreintes du manifeste correspondent", not mismatches, mismatches[:20])
    actual = {
        p.relative_to(ROOT).as_posix()
        for p in ROOT.rglob("*")
        if p.is_file() and p != manifest and "__pycache__" not in p.parts and p.suffix not in {".pyc", ".pyo"}
    }
    check("GLOBAL-MANIFEST-COMPLETE", "Manifeste complet sans fichier omis", set(listed) == actual, {"manquants": sorted(actual - set(listed))[:20], "en_trop": sorted(set(listed) - actual)[:20]})

forbidden_files = []
for pattern in ("*.sql", "*.ts", "*.js", "package.json", "Dockerfile", ".env"):
    forbidden_files.extend(str(p.relative_to(ROOT)) for p in ROOT.rglob(pattern) if p.is_file())
check("GLOBAL-NO-IMPL", "Aucun DDL, code de production ou fichier d'environnement", not forbidden_files, forbidden_files)
check("GLOBAL-NO-PROD-CLAIM", "Les preuves indiquent implemented=false", api["summary"]["implemented"] is False and evt["summary"]["implemented"] is False, {"openapi": api["summary"]["implemented"], "events": evt["summary"]["implemented"]})

failed = [c for c in checks if c["resultat"] == "FAIL"]
report = {
    "reference": "CORE-CONTRACTS-GLOBAL-VERIFICATION-001",
    "date": "2026-12-08",
    "status": "PROPOSED",
    "summary": {"checks_total": len(checks), "checks_pass": len(checks) - len(failed), "checks_fail": len(failed), "manifest_files": len(listed)},
    "checks": checks,
}
(EVIDENCE / "global-verification.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(json.dumps(report["summary"], ensure_ascii=False))
if failed:
    print(json.dumps(failed, ensure_ascii=False, indent=2))
    sys.exit(1)