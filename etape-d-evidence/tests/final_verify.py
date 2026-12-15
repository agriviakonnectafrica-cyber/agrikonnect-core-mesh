# -*- coding: utf-8 -*-
"""Vérification finale indépendante de l'Étape D, sans code de production."""
from pathlib import Path
from datetime import datetime, timezone
import base64, hashlib, json, re, subprocess, sys
import psycopg
from common import *
import res22_tests as R

OUT = EVIDENCE / "final-verification.json"
RESULTS = load_json(EVIDENCE / "dynamic-results.json")
RES22 = load_json(EVIDENCE / "res22-results.json")
checks = []


def check(ident, condition, details=None):
    assert condition, f"{ident}: {details}"
    checks.append({"id": ident, "status": "PASS", "details": details or {}})
    print(f"[PASS] {ident}", flush=True)


def scalar(conn, sql, params=()):
    with conn.cursor() as cur:
        cur.execute(sql, params)
        return cur.fetchone()[0]


def main():
    check("TRANSVERSE-33", len(RESULTS["results"]) == 33 and RESULTS["counts"] == {"PASS": 33}, RESULTS["counts"])
    check("RES22-30", len(RES22["results"]) == 30 and RES22["counts"] == {"PASS": 30}, RES22["counts"])
    for book in (RESULTS, RES22):
        for item in book["results"]:
            assert item["status"] == "PASS", item
            for path in item.get("evidence", []):
                assert (ROOT / path).is_file(), (item["id"], path)
    check("EVIDENCE-LINKS", True, {"transverse": 33, "res22": 30})
    with connect("postgres", "postgres") as c:
        dbs = [r[0] for r in c.execute("SELECT datname FROM pg_database WHERE datname LIKE 'AGRIKONNECT\\_DB\\_%%' ORDER BY 1").fetchall()]
        assert dbs == ["AGRIKONNECT_DB_01", "AGRIKONNECT_DB_02"], dbs
        roles = scalar(c, "SELECT count(*) FROM pg_roles WHERE rolname ~ '^core_(evt|pay|mdm|int|obs)_[0-9]+_(owner|migrator|runtime|readonly)$'")
        assert roles == 32
    check("TWO-DATABASES-32-ROLES", True, {"databases": dbs, "schema_roles": roles})
    fk_total = 0
    for db in dbs:
        with connect(db, "postgres") as c:
            expected = sorted(s[3] for s in SERVICES if s[2] == db)
            schemas = [r[0] for r in c.execute("SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE 'core\\_%%' ORDER BY 1").fetchall()]
            assert schemas == expected, (db, schemas)
            tables = scalar(c, "SELECT count(*) FROM information_schema.tables WHERE table_schema LIKE 'core\\_%%' AND table_type='BASE TABLE'")
            expected_tables = 45 if db == "AGRIKONNECT_DB_01" else 27
            assert tables == expected_tables, (db, tables)
            benchmark = scalar(c, "SELECT count(*) FROM information_schema.tables WHERE table_name LIKE 'benchmark\\_%%'")
            assert benchmark == 0
            fk_total += scalar(c, "SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE c.contype='f' AND n.nspname LIKE 'core\\_%%'")
            cross = scalar(c, """SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
                JOIN pg_class src ON src.oid=c.conrelid JOIN pg_namespace sn ON sn.oid=src.relnamespace
                JOIN pg_class dst ON dst.oid=c.confrelid JOIN pg_namespace dn ON dn.oid=dst.relnamespace
                WHERE c.contype='f' AND n.nspname LIKE 'core\\_%%' AND sn.nspname <> dn.nspname""")
            assert cross == 0
            tenant = scalar(c, "SELECT count(*) FROM information_schema.columns WHERE table_schema LIKE 'core\\_%%' AND column_name='tenant_id'")
            rls = scalar(c, "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname LIKE 'core\\_%%' AND c.relrowsecurity")
            assert tenant == rls == 0
            for short, service, dbname, schema, prefix in SERVICES:
                if dbname != db:
                    continue
                runtime = f"{prefix}_runtime"
                assert scalar(c, "SELECT has_schema_privilege(%s,%s,'CREATE')", (runtime, schema)) is False
                for (table,) in c.execute("SELECT tablename FROM pg_tables WHERE schemaname=%s", (schema,)).fetchall():
                    assert scalar(c, "SELECT has_table_privilege(%s,%s,'DELETE')", (runtime, f"{schema}.{table}")) is False
            check(f"SCHEMA-ISOLATION-{db[-2:]}", True, {"schemas": len(schemas), "tables": tables,
                                                        "cross_schema_fk": cross, "tenant_id": tenant, "rls": rls})
    check("FK-INTRA-SCHEMA", fk_total == 31, {"total": fk_total, "baseline": 29, "approved_addenda": 2})
    with connect("AGRIKONNECT_DB_01", "postgres") as c:
        audit_pk = scalar(c, """SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey)
            WHERE i.indrelid='core_audit_event.audit_record'::regclass AND i.indisprimary""")
        assert audit_pk == "id"
        constraint = scalar(c, "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='ck_audit_integrity_check_scope_strict'")
        assert "audit_record_id IS NULL" in constraint
        batches = c.execute("SELECT count(*),count(audit_record_id) FROM core_audit_event.audit_integrity_check WHERE check_scope_type='BATCH'").fetchone()
        assert batches[0] > 0 and batches[1] == 0
    check("AUDIT-PK-BATCH-INVARIANT", True, {"pk": audit_pk, "batch_rows": batches[0], "batch_with_record": batches[1]})
    # 8 journaux Flyway indépendants et 8 journaux techniques, 4 versions chacun.
    journals = {}
    for short, service, db, schema, prefix in SERVICES:
        hist = f"flyway_schema_history_{short.replace('-', '_')}"
        with connect(db, "postgres") as c:
            fly = scalar(c, f"SELECT count(*) FROM {schema}.{hist} WHERE success AND version IS NOT NULL")
            custom = scalar(c, f"SELECT count(*) FROM {schema}.technical_schema_migration WHERE success AND environment='TEST_ETAPE_D'")
            assert fly == custom == 4
            journals[service] = {"flyway": fly, "technical": custom}
    check("FLYWAY-8-INDEPENDENT-JOURNALS", True, journals)
    cfg = vault_config_check()
    assert cfg["count"] == 81
    usages = load_json(ROOT / "config/33-key-usages.json")
    assert usages["count"] == 33
    check("VAULT-81-PARAMETERS-33-USAGES", True, cfg)
    # Rejeu intégral des chaînes RES-22, y compris la partition de performance HMAC.
    with connect("AGRIKONNECT_DB_01", "postgres") as c:
        partitions = [r[0] for r in c.execute("SELECT DISTINCT chain_partition FROM core_audit_event.audit_record WHERE chain_partition IS NOT NULL ORDER BY 1").fetchall()]
    chain_results = [R.verify_chain(p, independent=True) for p in partitions]
    assert all(x["valid"] for x in chain_results)
    perf_chain = next(x for x in chain_results if x["partition"] == "CORE-PERF-HMAC")
    assert perf_chain["records"] == 1000
    check("RES22-CHAINS-REPLAY", True, {"partitions": len(chain_results),
                                         "records": sum(x["records"] for x in chain_results),
                                         "performance_records": perf_chain["records"]})
    # Manifeste des migrations réellement présentes.
    migration_files = sorted((ROOT / "migrations").glob("*/*.sql"))
    assert len(migration_files) == 32
    manifest = {str(p.relative_to(ROOT)): sha256_file(p) for p in migration_files}
    write_json(EVIDENCE / "migration-source-manifest.json", {"status": "VERIFIED", "count": len(manifest),
                                                               "files": manifest, "verified_at": iso6(now_utc())})
    check("MIGRATION-32-SHA256", True, {"count": len(manifest)})
    # Aucun marqueur de secret/jeton dans les artefacts destinés au dossier final.
    forbidden_values = [(SECRETS / "vault-root-token").read_text().strip(),
                        (SECRETS / "vault-unseal-key").read_text().strip(),
                        (SECRETS / "vault-test-token").read_text().strip()]
    forbidden_values += [v["password"] for v in creds().values()]
    patterns = {"jwt": re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"),
                "private_key": re.compile(r"BEGIN (?:RSA |EC )?PRIVATE KEY"),
                "scram_verifier": re.compile(r"SCRAM-SHA-256\$\d+:")}
    leaks = []
    scanned = 0
    for base in (EVIDENCE, ROOT / "logs", ROOT / "config", ROOT / "migrations"):
        for path in base.rglob("*"):
            if not path.is_file():
                continue
            text = path.read_text(errors="ignore")
            scanned += 1
            for marker in forbidden_values:
                if marker and marker in text:
                    leaks.append({"file": str(path), "type": "secret"})
            for name, pattern in patterns.items():
                if pattern.search(text):
                    leaks.append({"file": str(path), "type": name})
    # Les dumps binaires ne contiennent pas les secrets de rôles ; leurs empreintes sont consignées.
    assert not leaks, leaks[:20]
    check("NO-SECRET-IN-EVIDENCE", True, {"files_scanned": scanned})
    # Synthèse de tous les IDs dans un journal final lisible.
    with (ROOT / "logs/dynamic-final-consolidated.log").open("w", encoding="utf-8") as f:
        for r in RESULTS["results"]:
            f.write(f"[PASS] {r['id']} — {r['summary']}\n")
        for r in RES22["results"]:
            f.write(f"[PASS] {r['id']} — {r['summary']}\n")
    summary = {"status": "PASS", "verified_at": iso6(now_utc()), "checks": checks,
               "transverse": "33/33 PASS", "res22": "30/30 PASS",
               "schemas": 8, "tables": 72, "foreign_keys": fk_total,
               "parameters_externalized": 81, "key_usages": 33, "schema_roles": 32,
               "gate_f": "BLOCKED", "production_code": False}
    write_json(OUT, summary)
    print(json.dumps({"status": "PASS", "checks": len(checks), "transverse": "33/33", "res22": "30/30"}))


if __name__ == "__main__":
    main()