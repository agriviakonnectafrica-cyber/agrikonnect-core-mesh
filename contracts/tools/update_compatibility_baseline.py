# -*- coding: utf-8 -*-
"""Crée une nouvelle baseline de compatibilité après revue explicite des schémas."""
from pathlib import Path
import hashlib
import json

ROOT = Path(__file__).resolve().parents[1]
EVENT_DIR = ROOT / "CORE-EVENT-CONTRACTS-001"


def main():
    events = []
    for path in sorted((EVENT_DIR / "schemas/events").glob("*.schema.json")):
        schema = json.loads(path.read_text(encoding="utf-8"))
        events.append({
            "eventType": path.name.removesuffix(".schema.json"),
            "schemaVersion": "1.0.0",
            "schemaId": schema["$id"],
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        })
    baseline = {
        "reference": "CORE-EVENT-CONTRACTS-001",
        "version": "1.0.0-proposal",
        "status": "PROPOSED",
        "policy": "BACKWARD",
        "created": "2026-12-08",
        "note": "Baseline initiale du lot ; aucun schéma antérieur publié n'est disponible dans le workspace. Immutabilité contrôlée à partir de cette baseline.",
        "events": events,
    }
    (EVENT_DIR / "compatibility-baseline.json").write_text(json.dumps(baseline, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"baseline_events": len(events)}, ensure_ascii=False))


if __name__ == "__main__":
    main()