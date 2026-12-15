# -*- coding: utf-8 -*-
"""Consolidation des 33 scénarios transverses et 30 cas RES-22 après essais."""
from pathlib import Path
import json
from common import *

DYN_PATH = EVIDENCE / "dynamic-results.json"
RES_PATH = EVIDENCE / "res22-results.json"
DYN = load_json(DYN_PATH)
RES = load_json(RES_PATH)


def upsert(book, ident, status, summary, details, evidence):
    now = iso6(now_utc())
    item = next((r for r in book["results"] if r["id"] == ident), None)
    if item is None:
        item = {"id": ident, "started_at": now}
        book["results"].append(item)
    item.update({"status": status, "summary": summary, "details": details,
                 "evidence": evidence, "finished_at": now})
    for path in evidence:
        assert (ROOT / path).is_file(), f"Preuve absente : {path}"


def refresh(book):
    book["results"].sort(key=lambda r: r["id"])
    counts = {}
    for r in book["results"]:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
    book["counts"] = counts
    book["updated_at"] = iso6(now_utc())


pit = load_json(EVIDENCE / "pitr/pitr-verification.json")
perf = load_json(EVIDENCE / "performance/performance-results.json")
restore = load_json(EVIDENCE / "backup-restore/restore-verification.json")
backup_state = load_json(RUNTIME / "backup-restore-state.json")
ha = load_json(EVIDENCE / "ha-failover/ha-verification.json")
redis = load_json(EVIDENCE / "redis-rb01/redis-rb01-verification.json")
assert pit["status"] == "PASS" and perf["hmac_real"]["chain_valid"] is True
assert restore["status"] == ha["status"] == redis["status"] == "PASS"

upsert(RES, "AUD-T25", "PASS", "Restauration PITR UTC des deux bases et rapprochement indépendant",
       {"target": pit["recovery_target_utc"], "rpo_seconds": pit["rpo_observed_seconds"],
        "rto_seconds": pit["rto_observed_seconds"],
        "pre_target_markers": {k: v["pre_target_marker"] for k, v in pit["databases"].items()},
        "post_target_markers": {k: v["post_target_marker"] for k, v in pit["databases"].items()},
        "audit_chains_valid": all(x["valid"] for x in pit["audit_chains"]),
        "independent_anchor": pit["independent_anchor"]["status"]},
       ["evidence/pitr/pitr-verification.json", "evidence/pitr/independent-anchor-verification.log",
        "logs/pitr-prepare.log", "logs/pitr-run.log"])
upsert(RES, "AUD-T29", "PASS", "Volumétrie RES-10 mesurée et chaîne HMAC réelle échantillonnée",
       {"audit_rows_loaded": perf["model"]["audit_rows"], "outbox_rows_loaded": perf["model"]["outbox_rows"],
        "audit_storage_bytes": perf["audit_storage"]["total_bytes"],
        "audit_insert_seconds": perf["load"]["audit_insert_seconds"],
        "index_build_seconds": perf["load"]["audit_secondary_index_seconds"],
        "real_hmac_records": perf["hmac_real"]["records"],
        "real_hmac_ingestion_eps": perf["hmac_real"]["ingestion_eps"],
        "real_hmac_verification_eps": perf["hmac_real"]["verification_eps"],
        "chain_valid": perf["hmac_real"]["chain_valid"],
        "partitioning_decision": perf["decision"]["partitioning"],
        "gin_decision": perf["decision"]["gin"],
        "limitation": "Les 10 M lignes de charge servent aux plans/stockage ; la chaîne HMAC réelle est mesurée sur 1 000 traces dédiées, sans présenter les lignes synthétiques comme des preuves HMAC."},
       ["evidence/performance/performance-results.json", "logs/performance-load.log",
        "logs/performance-measure.log", "logs/performance-cleanup.log"])
refresh(RES)
assert len(RES["results"]) == 30 and RES["counts"] == {"PASS": 30}, RES["counts"]

upsert(DYN, "D-AUD-04", "PASS", "Protocole RES-22 complet : 30/30 cas dynamiques PASS",
       {"res22_counts": RES["counts"], "pitr": "PASS", "performance": "PASS",
        "independent_verification": "PASS"}, ["evidence/res22-results.json", "logs/res22-core-run.log"])
upsert(DYN, "D-PERF-01", "PASS", "Volumétrie RES-10 exécutée et plans mesurés",
       {"audit_rows": perf["model"]["audit_rows"], "outbox_rows": perf["model"]["outbox_rows"],
        "storage_bytes": perf["audit_storage"]["total_bytes"],
        "audit_insert_seconds": perf["load"]["audit_insert_seconds"],
        "p95_sql_ms": {k: v["p95_ms"] for k, v in perf["queries"].items()},
        "write_p95_ms": perf["writes"]["outbox_probe_insert"]["p95_ms"],
        "gin_with_ms": perf["decision"]["gin_with_ms"],
        "gin_without_ms": perf["decision"]["gin_without_ms"],
        "partitioning": perf["decision"]["partitioning"],
        "api_slo_claim": False}, ["evidence/performance/performance-results.json",
                                    "logs/performance-load.log", "logs/performance-measure.log"])
upsert(DYN, "D-BAK-01", "PASS", "Restauration logique isolée de chaque base et privilèges vérifiés",
       {"fingerprints": {k: v["fingerprint"] for k, v in restore["databases"].items()},
        "rto_seconds": backup_state["restore_rto_seconds"],
        "rpo_conservative_seconds": restore["rpo_observed_conservative_seconds"],
        "dumps": backup_state["dumps"],
        "cross_schema_fk": {k: v["cross_schema_fk"] for k, v in restore["databases"].items()}},
       ["evidence/backup-restore/restore-verification.json", "logs/backup-restore-backup.log",
        "logs/backup-restore-restore.log", "logs/backup-restore-verify.log"])
upsert(DYN, "D-BAK-02", "PASS", "PITR UTC des deux bases, marqueurs et rapprochement RES-22",
       {"target": pit["recovery_target_utc"], "rpo_seconds": pit["rpo_observed_seconds"],
        "rto_seconds": pit["rto_observed_seconds"],
        "pre": {k: v["pre_target_marker"] for k, v in pit["databases"].items()},
        "post": {k: v["post_target_marker"] for k, v in pit["databases"].items()},
        "replay_timestamps": {k: v["last_replay_timestamp"] for k, v in pit["databases"].items()},
        "integrity_checks": pit["integrity_checks"],
        "independent_anchor": pit["independent_anchor"]["status"]},
       ["evidence/pitr/pitr-verification.json", "logs/pitr-prepare.log", "logs/pitr-run.log"])
upsert(DYN, "D-HA-01", "PASS", "Bascule physique avec fencing, RPO/RTO mesurés",
       ha["ha01"], ["evidence/ha-failover/ha-verification.json", "logs/ha-failover.log"])
upsert(DYN, "D-HA-02", "PASS", "Ancien primaire isolé/lecture seule, double écriture refusée",
       ha["ha02"], ["evidence/ha-failover/ha-verification.json", "logs/ha-splitbrain.log"])
upsert(DYN, "D-RES-01", "PASS", "Panne Redis SIGKILL, reprise AOF et absence de double effet",
       redis, ["evidence/redis-rb01/redis-rb01-verification.json", "logs/redis-rb01-prepare.log",
               "logs/redis-rb01-crash.log", "logs/redis-rb01-restart.log", "logs/redis-rb01-verify.log"])
upsert(DYN, "D-RES-03", "PASS", "Bascule PostgreSQL RB-04 et reconstruction de l'ancien primaire",
       ha["res03_rb04"], ["evidence/ha-failover/ha-verification.json", "logs/ha-rebuild-rb04.log"])
# Enrichit les trois scénarios audit avec les preuves RES-22 effectivement exécutées.
upsert(DYN, "D-AUD-01", "PASS", "RECORD avec FK, HMAC et chaîne vérifiés",
       {"scope": "RECORD", "res22_case": "AUD-T12 PASS", "hmac_chain": "AUD-T12 et vérification indépendante"},
       ["evidence/res22-results.json"])
upsert(DYN, "D-AUD-02", "PASS", "BATCH sans enregistrement créé et accepté",
       {"scope": "BATCH", "audit_record_id": None, "res22_case": "AUD-T13 PASS"},
       ["evidence/res22-results.json"])
upsert(DYN, "D-AUD-03", "PASS", "BATCH avec enregistrement rejeté par contrainte",
       {"constraint": "ck_audit_integrity_check_scope_strict", "sqlstate": "23514", "res22_case": "AUD-T14 PASS"},
       ["evidence/res22-results.json"])
refresh(DYN)
assert len(DYN["results"]) == 33 and DYN["counts"] == {"PASS": 33}, DYN["counts"]

write_json(DYN_PATH, DYN)
write_json(RES_PATH, RES)
summary = {"reference": "AGRIKONNECT-CORE-ETAPE-D-EXECUTION-SUMMARY-001",
           "status": "TESTED", "generated_at": iso6(now_utc()),
           "transverse": {"expected": 33, "PASS": DYN["counts"].get("PASS", 0), "counts": DYN["counts"]},
           "res22": {"expected": 30, "PASS": RES["counts"].get("PASS", 0), "counts": RES["counts"]},
           "measures": {"logical_restore_rto_seconds": backup_state["restore_rto_seconds"],
                        "pitr_rpo_seconds": pit["rpo_observed_seconds"],
                        "pitr_rto_seconds": pit["rto_observed_seconds"],
                        "ha_rpo_seconds": ha["ha01"]["rpo_seconds"],
                        "ha_rto_seconds": ha["ha01"]["rto_seconds"],
                        "rb04_rebuild_seconds": ha["res03_rb04"]["rebuild_rto_seconds"],
                        "redis_restart_seconds": redis["redis_restart_seconds"],
                        "hmac_ingestion_eps": perf["hmac_real"]["ingestion_eps"]},
           "gate_f": "BLOCKED", "production_values_arbitrated": False}
write_json(EVIDENCE / "execution-summary.json", summary)
print(json.dumps(summary, ensure_ascii=False))
