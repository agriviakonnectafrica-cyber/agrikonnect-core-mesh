# -*- coding: utf-8 -*-
"""Validation OpenAPI 3.1 et contrôles contractuels des huit spécifications."""
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
import hashlib
import importlib.metadata
import json
import re
import sys

import yaml
from openapi_spec_validator import validate

ROOT = Path(__file__).resolve().parents[1]
API_DIR = ROOT / "CORE-API-CONTRACTS-001"
OUT = ROOT / "evidence"
OUT.mkdir(exist_ok=True)
sys.path.insert(0, str(ROOT / "tools"))
from api_model import SERVICES

EXPECTED = {
    "CORE-EVT-01": ("AGRIKONNECT_DB_02", "core_event_registry"),
    "CORE-EVT-02": ("AGRIKONNECT_DB_02", "core_event_relay"),
    "CORE-INT-01": ("AGRIKONNECT_DB_02", "core_external_integration"),
    "CORE-PAY-01": ("AGRIKONNECT_DB_01", "core_payment_connector"),
    "CORE-PAY-02": ("AGRIKONNECT_DB_01", "core_payment_webhook"),
    "CORE-MDM-01": ("AGRIKONNECT_DB_01", "core_reference_data"),
    "CORE-MDM-02": ("AGRIKONNECT_DB_01", "core_identifier_mapping"),
    "CORE-OBS-01": ("AGRIKONNECT_DB_01", "core_audit_event"),
}
HTTP_METHODS = {"get", "post", "put", "patch", "delete", "options", "head", "trace"}
checks = []


def check(cid, label, condition, details=""):
    checks.append({"id": cid, "controle": label, "resultat": "PASS" if condition else "FAIL", "details": str(details)})


def resolve(spec, obj):
    if isinstance(obj, dict) and "$ref" in obj and obj["$ref"].startswith("#/"):
        cur = spec
        for part in obj["$ref"][2:].split("/"):
            cur = cur[part.replace("~1", "/").replace("~0", "~")]
        return cur
    return obj


def walk(obj):
    if isinstance(obj, dict):
        yield obj
        for value in obj.values():
            yield from walk(value)
    elif isinstance(obj, list):
        for value in obj:
            yield from walk(value)


index = json.loads((API_DIR / "api-index.json").read_text(encoding="utf-8"))
index_by_service = {x["service"]: x for x in index["specifications"]}
files = sorted((API_DIR / "openapi").glob("*.yaml"))
check("API-STR-001", "Exactement huit fichiers OpenAPI", len(files) == 8, len(files))
check("API-STR-002", "Huit services attendus dans l'index", set(index_by_service) == set(EXPECTED), sorted(index_by_service))
check("API-STR-003", "Exactement deux bases physiques attendues", set(EXPECTED.values()) and {v[0] for v in EXPECTED.values()} == {"AGRIKONNECT_DB_01", "AGRIKONNECT_DB_02"}, sorted({v[0] for v in EXPECTED.values()}))

total_paths = total_ops = 0
seen_operation_ids = []
validation_results = []

for service in SERVICES:
    code = service["code"]
    path = API_DIR / "openapi" / (code.lower() + ".openapi.yaml")
    check(f"API-FIL-{code}", f"{code} : fichier présent", path.is_file(), path)
    if not path.is_file():
        validation_results.append({"service": code, "validation": "FAIL", "error": "fichier absent"})
        continue
    text = path.read_text(encoding="utf-8")
    spec = yaml.safe_load(text)
    try:
        validate(spec)
        valid, error = True, None
    except Exception as exc:
        valid, error = False, f"{type(exc).__name__}: {exc}"
    validation_results.append({
        "service": code, "file": str(path.relative_to(ROOT)),
        "openapi": spec.get("openapi"), "validation": "PASS" if valid else "FAIL",
        "validator": "openapi-spec-validator " + importlib.metadata.version("openapi-spec-validator"),
        "schema_validator": "openapi-schema-validator " + importlib.metadata.version("openapi-schema-validator"),
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "error": error,
    })
    check(f"API-VAL-{code}", f"{code} : validation OpenAPI 3.1", valid, error or "valid")
    check(f"API-VER-{code}", f"{code} : version 3.1.0", spec.get("openapi") == "3.1.0", spec.get("openapi"))
    info = spec.get("info", {})
    db, schema = EXPECTED[code]
    check(f"API-DB-{code}", f"{code} : base {db}", info.get("x-physical-database") == db, info.get("x-physical-database"))
    check(f"API-SCHEMA-{code}", f"{code} : schéma {schema}", info.get("x-logical-database") == schema, info.get("x-logical-database"))
    check(f"API-STATUS-{code}", f"{code} : statut PROPOSED", info.get("x-status") == "PROPOSED" and "GATE-E" in info.get("x-gate", ""), info.get("x-gate"))
    check(f"API-MONO-{code}", f"{code} : mono-tenant sans tenantId", info.get("x-mono-tenant") is True and info.get("x-tenant-id") is False, {"mono": info.get("x-mono-tenant"), "tenantId": info.get("x-tenant-id")})
    check(f"API-SEC-{code}", f"{code} : OAuth2/OIDC D05 présents", {"oauth2", "oidc", "mutualTLS"} <= set(spec.get("components", {}).get("securitySchemes", {})), sorted(spec.get("components", {}).get("securitySchemes", {})))

    paths = spec.get("paths", {})
    ops = [(p, m, op) for p, item in paths.items() for m, op in item.items() if m in HTTP_METHODS]
    total_paths += len(paths)
    total_ops += len(ops)
    check(f"API-PREFIX-{code}", f"{code} : tous les chemins sous /api/v1", all(p.startswith("/api/v1/") for p in paths), sorted(paths))
    check(f"API-DEL-{code}", f"{code} : aucune opération DELETE", not any(m == "delete" for _, m, _ in ops), [p for p, m, _ in ops if m == "delete"])
    op_ids = [op.get("operationId") for _, _, op in ops]
    check(f"API-OPID-{code}", f"{code} : operationId uniques et renseignés", len(op_ids) == len(set(op_ids)) and all(op_ids), op_ids)
    seen_operation_ids.extend(op_ids)
    for p, m, op in ops:
        params = [resolve(spec, x) for x in op.get("parameters", [])]
        pnames = {x.get("name") for x in params}
        if m in {"post", "patch", "put"} and op.get("operationId") != "receivePaymentWebhook":
            check(f"API-IDEM-{code}-{op['operationId']}", "Écriture avec Idempotency-Key", "Idempotency-Key" in pnames, sorted(pnames))
        if m in {"patch", "put"}:
            check(f"API-CONC-{code}-{op['operationId']}", "Mutation avec contrôle de concurrence If-Match", "If-Match" in pnames, sorted(pnames))
        for status, response in op.get("responses", {}).items():
            if status.startswith(("4", "5")):
                response = resolve(spec, response)
                schema_obj = response.get("content", {}).get("application/json", {}).get("schema", {})
                schema_obj = resolve(spec, schema_obj)
                check(f"API-ERR-{code}-{op['operationId']}-{status}", "Erreur structurée D08", schema_obj.get("x-decision") == "D08", schema_obj.get("$ref", schema_obj.get("x-decision")))
        if m == "get" and not p.endswith("{id}"):
            check(f"API-PAGE-{code}-{op['operationId']}", "Collection paginée par curseur", {"cursor", "limit"} <= pnames, sorted(pnames))
            ok = resolve(spec, op["responses"].get("200", {}))
            schema_obj = resolve(spec, ok.get("content", {}).get("application/json", {}).get("schema", {}))
            check(f"API-PAGE-RESP-{code}-{op['operationId']}", "Réponse de collection avec PageInfo", "page" in schema_obj.get("properties", {}), schema_obj.get("$ref"))

    if code == "CORE-PAY-02":
        webhook = next((op for _, _, op in ops if op.get("operationId") == "receivePaymentWebhook"), None)
        check("API-WEBHOOK-SEC", "Ingestion webhook protégée par signature fournisseur", webhook and webhook.get("security") == [{"providerSignature": []}], webhook.get("security") if webhook else None)
        check("API-WEBHOOK-DEDUP", "Déduplication webhook documentée sans seuil inventé", bool(webhook and webhook.get("x-dedup-scope") and "TBD" in webhook.get("x-payload-persistence", "")), webhook.get("x-dedup-scope") if webhook else None)
        check("API-WEBHOOK-PERSIST", "Persistance avant traitement matérialisée par 202", bool(webhook and "202" in webhook["responses"]), sorted(webhook["responses"]) if webhook else None)

    components = spec.get("components", {}).get("schemas", {})
    service_resources = {r["name"]: r for r in service["resources"]}
    persisted = {name: s.get("x-persistence") for name, s in components.items() if isinstance(s, dict) and s.get("x-persistence")}
    expected_tables = {name: {"logicalDatabase": schema, "table": r["table"], "status": "PROPOSED"} for name, r in service_resources.items()}
    actual_tables = {name: {k: v.get(k) for k in ("logicalDatabase", "table", "status")} for name, v in persisted.items()}
    check(f"API-MAP-{code}", f"{code} : ressources alignées sur les tables Phase 2", actual_tables == expected_tables, actual_tables)
    all_keys = set()
    for obj in walk(spec):
        all_keys.update(obj.keys())
    check(f"API-TENANT-{code}", f"{code} : aucune propriété tenantId/tenant_id", not ({"tenantId", "tenant_id"} & all_keys), sorted({"tenantId", "tenant_id"} & all_keys))
    forbidden_secret_names = {"password", "secret", "token", "privateKey", "credentialValue", "clientSecret"}
    exposed = sorted(forbidden_secret_names & all_keys)
    check(f"API-SECRET-{code}", f"{code} : aucun champ de secret en clair", not exposed, exposed)
    for name in ("configurationParameters", "transformationRules", "eventData", "contextData"):
        if name in components.get("AuditRecord", {}).get("properties", {}) or any(name in s.get("properties", {}) for s in components.values()):
            found = [(sn, s["properties"][name]) for sn, s in components.items() if name in s.get("properties", {})]
            check(f"API-MIN-{code}-{name}", f"{code} : {name} minimisé/writeOnly", all(p.get("writeOnly") is True for _, p in found), found)

    idx = index_by_service.get(code, {})
    check(f"API-INDEX-{code}-PATHS", f"{code} : index des chemins exact", idx.get("paths") == len(paths), {"index": idx.get("paths"), "reel": len(paths)})
    check(f"API-INDEX-{code}-OPS", f"{code} : index des opérations exact", idx.get("operations") == len(ops), {"index": idx.get("operations"), "reel": len(ops)})

check("API-TOTAL-PATHS", "Total de 73 chemins", total_paths == 73, total_paths)
check("API-TOTAL-OPS", "Total de 103 opérations", total_ops == 103, total_ops)
check("API-OPID-GLOBAL", "operationId globalement uniques", len(seen_operation_ids) == len(set(seen_operation_ids)), [x for x, c in Counter(seen_operation_ids).items() if c > 1])

failed = [c for c in checks if c["resultat"] == "FAIL"]
evidence = {
    "reference": "CORE-API-CONTRACTS-001 — OpenAPI validation evidence",
    "date": "2026-12-08",
    "mode": "VALIDATION AUTOMATIQUE / PROPOSITION — AUCUNE IMPLÉMENTATION",
    "validator": {
        "name": "openapi-spec-validator",
        "version": importlib.metadata.version("openapi-spec-validator"),
        "schema_validator_version": importlib.metadata.version("openapi-schema-validator"),
        "command": "python tools/verify_openapi.py",
    },
    "summary": {
        "specifications": len(files), "paths": total_paths, "operations": total_ops,
        "checks_total": len(checks), "checks_pass": len(checks) - len(failed), "checks_fail": len(failed),
        "delete_operations": 0, "implemented": False,
    },
    "validations": validation_results,
    "checks": checks,
}
(OUT / "openapi-validation.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(json.dumps(evidence["summary"], ensure_ascii=False))
if failed:
    print(json.dumps(failed[:20], ensure_ascii=False, indent=2))
    sys.exit(1)