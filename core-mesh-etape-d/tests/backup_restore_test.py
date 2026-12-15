# -*- coding: utf-8 -*-
"""Sauvegarde logique et restauration isolée des deux bases — Étape D."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib, json, os, subprocess, sys, time
import psycopg
from common import *
import res22_tests as R

OUT = EVIDENCE / "backup-restore"
OUT.mkdir(parents=True, exist_ok=True)
STATE_PATH = RUNTIME / "backup-restore-state.json"
PG_BIN = Path("/usr/lib/postgresql/16/bin")
SOCKET = RUNTIME / "restore-logical-socket"
PORT = 55435
STATE = load_json(STATE_PATH) if STATE_PATH.exists() else {}


def save():
    write_json(STATE_PATH, STATE)


def run(cmd, **kw):
    t0 = time.monotonic()
    p = subprocess.run(cmd, text=True, capture_output=True, **kw)
    (OUT / (Path(cmd[0]).name + "-" + str(int(time.time() * 1000)) + ".log")).write_text(p.stdout + p.stderr, encoding="utf-8")
    if p.returncode:
        raise RuntimeError(f"Commande en échec {cmd}: {p.stdout}\n{p.stderr}")
    return p, time.monotonic() - t0


def target_conn(db, role="postgres"):
    return psycopg.connect(host=str(SOCKET), port=PORT, dbname=db, user=role,
                           autocommit=True, application_name="backup-restore-verify")


def fingerprints(conn):
    result = {}
    with conn.cursor() as cur:
        cur.execute("SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE 'core\\_%' ORDER BY 1")
        schemas = [r[0] for r in cur.fetchall()]
        for schema in schemas:
            cur.execute("SELECT table_name FROM information_schema.tables WHERE table_schema=%s AND table_type='BASE TABLE' ORDER BY 1", (schema,))
            tables = [r[0] for r in cur.fetchall()]
            counts = {}
            for table in tables:
                cur.execute(f'SELECT count(*) FROM "{schema}"."{table}"')
                counts[table] = cur.fetchone()[0]
            cur.execute("""SELECT conname, contype, pg_get_constraintdef(oid) FROM pg_constraint
                           WHERE connamespace=%s::regnamespace ORDER BY conname""", (schema,))
            constraints = [list(r) for r in cur.fetchall()]
            cur.execute("""SELECT indexname, indexdef FROM pg_indexes WHERE schemaname=%s ORDER BY indexname""", (schema,))
            indexes = [list(r) for r in cur.fetchall()]
            cur.execute("""SELECT p.proname, pg_get_function_identity_arguments(p.oid)
                           FROM pg_proc p WHERE p.pronamespace=%s::regnamespace ORDER BY 1,2""", (schema,))
            functions = [list(r) for r in cur.fetchall()]
            cur.execute("""SELECT t.tgname, pg_get_triggerdef(t.oid) FROM pg_trigger t
                           JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace=%s::regnamespace
                           AND NOT t.tgisinternal ORDER BY 1""", (schema,))
            triggers = [list(r) for r in cur.fetchall()]
            cur.execute("""SELECT grantee, table_name, privilege_type, is_grantable FROM information_schema.role_table_grants
                           WHERE table_schema=%s ORDER BY 1,2,3,4""", (schema,))
            grants = [list(r) for r in cur.fetchall()]
            cur.execute("SELECT nspacl::text FROM pg_namespace WHERE nspname=%s", (schema,))
            acl = cur.fetchone()[0]
            hist = f"flyway_schema_history_{[s[0] for s in SERVICES if s[3] == schema][0].replace('-', '_')}"
            cur.execute(f'SELECT version, description, checksum, success FROM "{schema}"."{hist}" ORDER BY installed_rank')
            migrations = [list(r) for r in cur.fetchall()]
            result[schema] = {"tables": counts, "constraints": constraints, "indexes": indexes,
                              "functions": functions, "triggers": triggers, "grants": grants,
                              "schema_acl": acl, "migrations": migrations}
    return result


def audit_verification(conn):
    with conn.cursor() as cur:
        cur.execute("SELECT DISTINCT chain_partition FROM core_audit_event.audit_record WHERE chain_partition IS NOT NULL ORDER BY 1")
        partitions = [r[0] for r in cur.fetchall()]
    results = []
    for partition in partitions:
        with conn.cursor() as cur:
            cur.execute("""SELECT id,audit_event_code,event_version,source_service_code,source_system_code,actor_type,
                actor_reference,action_code,resource_type,resource_reference,result,reason_code,correlation_id,causation_id,
                event_data,occurred_at,recorded_at,integrity_hash,chain_partition,chain_sequence,previous_integrity_hash,
                integrity_key_reference,integrity_key_version FROM core_audit_event.audit_record
                WHERE chain_partition=%s ORDER BY chain_sequence""", (partition,))
            cols = [d.name for d in cur.description]
            rows = [dict(zip(cols, row)) for row in cur.fetchall()]
        check = R.verify_chain(partition, independent=True, simulated_rows=rows)
        assert check["valid"], check
        results.append(check)
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM core_audit_event.audit_integrity_check")
        checks = cur.fetchone()[0]
    return {"chains": results, "audit_integrity_checks": checks}


def heartbeat(db, schema, role, marker):
    conn = connect(db, role)
    now = now_utc()
    rid = uuid7()
    idem = f"backup-heartbeat-{marker}"
    with conn.cursor() as cur:
        cur.execute(f"""INSERT INTO {schema}.technical_inbox_receipt
            (id,consumer_service,idempotency_key,message_id,payload_hash,receipt_status,received_at,applied_at,failure_code)
            VALUES (%s,'BACKUP-RESTORE-DRILL',%s,%s,%s,'APPLIED',%s,%s,NULL)""",
            (rid, idem, uuid7(), sha256_bytes(marker.encode()), now, now))
    conn.commit()
    conn.close()
    return {"id": rid, "idempotency_key": idem, "committed_at": iso6(now)}


def backup():
    backup_dir = OUT / "dumps"
    backup_dir.mkdir(parents=True, exist_ok=True)
    STATE["started_at"] = iso6(now_utc())
    STATE["dumps"] = {}
    STATE["heartbeats"] = {
        "DB_01": heartbeat("AGRIKONNECT_DB_01", "core_reference_data", "core_mdm_01_runtime", "DB01"),
        "DB_02": heartbeat("AGRIKONNECT_DB_02", "core_event_registry", "core_evt_01_runtime", "DB02"),
    }
    for label, db in (("DB_01", "AGRIKONNECT_DB_01"), ("DB_02", "AGRIKONNECT_DB_02")):
        dump = backup_dir / f"{db}.dump"
        cmd = [str(PG_BIN / "pg_dump"), "-h", str(RUNTIME / "pg-primary-socket"), "-p", str(DB_PORT),
               "-U", "postgres", "-d", db, "-Fc", "--no-password", "-f", str(dump)]
        _, seconds = run(cmd)
        STATE["dumps"][label] = {"file": str(dump.relative_to(ROOT)), "size_bytes": dump.stat().st_size,
                                 "sha256": sha256_file(dump), "duration_seconds": round(seconds, 3),
                                 "finished_at": iso6(now_utc())}
    STATE["source_fingerprints"] = {}
    STATE["source_audit_verification"] = {}
    for label, db in (("DB_01", "AGRIKONNECT_DB_01"), ("DB_02", "AGRIKONNECT_DB_02")):
        with connect(db, "postgres") as conn:
            STATE["source_fingerprints"][label] = fingerprints(conn)
            if label == "DB_01":
                STATE["source_audit_verification"] = audit_verification(conn)
    save()
    print(json.dumps({"status": "BACKUP_COMPLETE", "dumps": STATE["dumps"]}, ensure_ascii=False))


def restore():
    assert STATE.get("dumps")
    STATE["restore_started_at"] = iso6(now_utc())
    t0 = time.monotonic()
    # Restauration idempotente dans une cible isolée : remise à zéro des deux seules bases.
    for _, db in (("DB_01", "AGRIKONNECT_DB_01"), ("DB_02", "AGRIKONNECT_DB_02")):
        subprocess.run([str(PG_BIN / "psql"), "-h", str(SOCKET), "-p", str(PORT), "-U", "postgres",
                        "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c",
                        f'DROP DATABASE IF EXISTS "{db}" WITH (FORCE)'], check=True, text=True, capture_output=True)
    role_names = [f"{s[4]}_{kind}" for s in SERVICES for kind in ("owner", "migrator", "runtime", "readonly")]
    subprocess.run([str(PG_BIN / "psql"), "-h", str(SOCKET), "-p", str(PORT), "-U", "postgres",
                    "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c",
                    " ".join(f'DROP ROLE IF EXISTS {r};' for r in role_names)], check=True, text=True, capture_output=True)
    # Les rôles sont restaurés depuis les globals, puis les privilèges de base sont réappliqués.
    roles_sql = SECRETS / "roles.sql"
    if not roles_sql.exists():
        run([str(PG_BIN / "pg_dumpall"), "-h", str(RUNTIME / "pg-primary-socket"), "-p", str(DB_PORT),
             "-U", "postgres", "--roles-only", "-f", str(roles_sql)])
        roles_sql.chmod(0o600)
    roles_restore = SECRETS / "roles-restore.sql"
    roles_restore.write_text("\n".join(line for line in roles_sql.read_text().splitlines()
                                      if line.strip() != "CREATE ROLE postgres;") + "\n")
    roles_restore.chmod(0o600)
    run([str(PG_BIN / "psql"), "-h", str(SOCKET), "-p", str(PORT), "-U", "postgres", "-d", "postgres",
         "-v", "ON_ERROR_STOP=1", "-f", str(roles_restore)])
    for label, db in (("DB_01", "AGRIKONNECT_DB_01"), ("DB_02", "AGRIKONNECT_DB_02")):
        exists = subprocess.run([str(PG_BIN / "psql"), "-h", str(SOCKET), "-p", str(PORT), "-U", "postgres",
                                 "-d", "postgres", "-tAc", f"SELECT 1 FROM pg_database WHERE datname='{db}'"],
                                text=True, capture_output=True).stdout.strip()
        if exists != "1":
            run([str(PG_BIN / "createdb"), "-h", str(SOCKET), "-p", str(PORT), "-U", "postgres", db])
        dump = ROOT / STATE["dumps"][label]["file"]
        _, sec = run([str(PG_BIN / "pg_restore"), "-h", str(SOCKET), "-p", str(PORT), "-U", "postgres",
                      "-d", db, "--exit-on-error", "--no-password", str(dump)])
        STATE["dumps"][label]["restore_seconds"] = round(sec, 3)
    # Réappliquer les frontières de connexion de chaque base restaurée.
    with target_conn("postgres") as admin:
        for label, db in (("DB_01", "AGRIKONNECT_DB_01"), ("DB_02", "AGRIKONNECT_DB_02")):
            admin.execute(f'REVOKE ALL ON DATABASE "{db}" FROM PUBLIC')
    STATE["restore_rto_seconds"] = round(time.monotonic() - t0, 3)
    STATE["restore_finished_at"] = iso6(now_utc())
    save()
    print(json.dumps({"status": "RESTORE_COMPLETE", "rto_seconds": STATE["restore_rto_seconds"]}))


def verify_restore():
    assert STATE.get("restore_finished_at")
    result = {"databases": {}, "started_at": iso6(now_utc())}
    for label, db in (("DB_01", "AGRIKONNECT_DB_01"), ("DB_02", "AGRIKONNECT_DB_02")):
        with target_conn(db) as conn:
            fp = fingerprints(conn)
            assert fp == STATE["source_fingerprints"][label], f"Empreinte différente pour {db}"
            hb = STATE["heartbeats"][label]
            with conn.cursor() as cur:
                schema = "core_reference_data" if label == "DB_01" else "core_event_registry"
                cur.execute(f"SELECT count(*) FROM {schema}.technical_inbox_receipt WHERE idempotency_key=%s", (hb["idempotency_key"],))
                assert cur.fetchone()[0] == 1
                cur.execute("SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE c.contype='f' AND n.nspname LIKE 'core\\_%'")
                fk = cur.fetchone()[0]
                cur.execute("""SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
                    JOIN pg_class src ON src.oid=c.conrelid JOIN pg_namespace sn ON sn.oid=src.relnamespace
                    JOIN pg_class dst ON dst.oid=c.confrelid JOIN pg_namespace dn ON dn.oid=dst.relnamespace
                    WHERE c.contype='f' AND n.nspname LIKE 'core\\_%' AND sn.nspname <> dn.nspname""")
                cross = cur.fetchone()[0]
                assert cross == 0
            audit = audit_verification(conn) if label == "DB_01" else None
            if audit:
                assert audit["chains"] == STATE["source_audit_verification"]["chains"]
                assert audit["audit_integrity_checks"] == STATE["source_audit_verification"]["audit_integrity_checks"]
            # Privilèges effectifs sur cible, pas seulement présence des GRANTs.
            with conn.cursor() as cur:
                roles = [s[4] for s in SERVICES if s[2] == db]
                checks = []
                for prefix in roles:
                    for kind in ("owner", "migrator", "runtime", "readonly"):
                        role = f"{prefix}_{kind}"
                        schema = next(s[3] for s in SERVICES if s[2] == db and s[4] == prefix)
                        cur.execute("SELECT has_schema_privilege(%s,%s,'USAGE')", (role, schema))
                        assert cur.fetchone()[0] is True
                        cur.execute("SELECT has_schema_privilege(%s,%s,'CREATE')", (role, schema))
                        create = cur.fetchone()[0]
                        cur.execute("SELECT has_table_privilege(%s,%s,'DELETE')", (role, f"{schema}.technical_inbox_receipt"))
                        delete = cur.fetchone()[0]
                        checks.append({"role": role, "usage": True, "create": create, "inbox_delete": delete})
                assert all(not x["inbox_delete"] for x in checks
                           if x["role"].endswith("_runtime") or x["role"].endswith("_readonly"))
            result["databases"][label] = {"fingerprint": "IDENTICAL", "foreign_keys": fk, "cross_schema_fk": cross,
                                          "heartbeat_restored": True, "audit_verification": audit,
                                          "privilege_checks": checks}
    # RPO conservateur du dernier témoin restauré au point d'incident simulé (fin de sauvegarde).
    rpo = {}
    for label, d in STATE["dumps"].items():
        hb = STATE["heartbeats"][label]
        rpo[label] = round((parse_dt(d["finished_at"]) - parse_dt(hb["committed_at"])).total_seconds(), 3)
    result["rpo_observed_conservative_seconds"] = rpo
    result["finished_at"] = iso6(now_utc())
    result["status"] = "PASS"
    write_json(OUT / "restore-verification.json", result)
    print(json.dumps({"status": "PASS", "rto_seconds": STATE["restore_rto_seconds"], "rpo": rpo}, ensure_ascii=False))


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "backup": backup()
    elif mode == "restore": restore()
    elif mode == "verify": verify_restore()
    else: raise SystemExit("Mode inconnu")