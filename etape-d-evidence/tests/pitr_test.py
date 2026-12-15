# -*- coding: utf-8 -*-
"""PITR des deux bases à un instant UTC, restauration et rapprochement RES-22."""
from pathlib import Path
from datetime import datetime, timezone
import json, shutil, subprocess, sys, time
import psycopg
from common import *
from backup_restore_test import audit_verification

OUT = EVIDENCE / "pitr"
OUT.mkdir(parents=True, exist_ok=True)
STATE_PATH = RUNTIME / "pitr-state.json"
PG_BIN = Path("/usr/lib/postgresql/16/bin")
BASE = RUNTIME / "pitr-base"
TARGET = RUNTIME / "pitr-target"
SOCKET = RUNTIME / "pitr-target-socket"
PORT = 55436
STATE = load_json(STATE_PATH) if STATE_PATH.exists() else {}


def clean_row(cols, row):
    return {k: iso6(v) if isinstance(v, datetime) else v for k, v in zip(cols, row)}


def save():
    write_json(STATE_PATH, STATE)


def conn_target(db):
    return psycopg.connect(host=str(SOCKET), port=PORT, dbname=db, user="postgres",
                           autocommit=True, application_name="pitr-verify")


def insert_marker(db, schema, role, kind, marker):
    conn = connect(db, role)
    now = now_utc()
    rid = uuid7()
    idem = f"pitr-{kind}-{marker}"
    with conn.cursor() as cur:
        cur.execute(f"""INSERT INTO {schema}.technical_inbox_receipt
            (id,consumer_service,idempotency_key,message_id,payload_hash,receipt_status,received_at,applied_at,failure_code)
            VALUES (%s,'PITR-DRILL',%s,%s,%s,'APPLIED',%s,%s,NULL)""",
            (rid, idem, uuid7(), sha256_bytes(f"{kind}-{marker}".encode()), now, now))
    conn.commit()
    committed = iso6(now_utc())
    conn.close()
    return {"id": rid, "idempotency_key": idem, "committed_at": committed}


def prepare():
    assert BASE.exists()
    marker = uuid7()
    STATE.update({"marker": marker, "prepared_at": iso6(now_utc())})
    STATE["pre"] = {
        "DB_01": insert_marker("AGRIKONNECT_DB_01", "core_reference_data", "core_mdm_01_runtime", "pre", marker),
        "DB_02": insert_marker("AGRIKONNECT_DB_02", "core_event_registry", "core_evt_01_runtime", "pre", marker),
    }
    # Instant cible strictement postérieur aux deux témoins et antérieur aux écritures post-cible.
    time.sleep(1.1)
    STATE["recovery_target_utc"] = iso6(now_utc())
    time.sleep(1.1)
    STATE["post"] = {
        "DB_01": insert_marker("AGRIKONNECT_DB_01", "core_reference_data", "core_mdm_01_runtime", "post", marker),
        "DB_02": insert_marker("AGRIKONNECT_DB_02", "core_event_registry", "core_evt_01_runtime", "post", marker),
    }
    STATE["incident_simulated_at"] = iso6(now_utc())
    with connect("AGRIKONNECT_DB_01", "postgres") as c1:
        wal = c1.execute("SELECT pg_walfile_name(pg_switch_wal())").fetchone()[0]
        c1.commit()
        STATE["audit_before_restore"] = audit_verification(c1)
        with c1.cursor() as cur:
            cur.execute("""SELECT check_scope_type,scope_reference,check_type,check_status,actual_integrity_reference,
                                  checked_at,integrity_key_version,record_count,manifest_sha256,batch_root_hmac
                           FROM core_audit_event.audit_integrity_check ORDER BY checked_at,scope_reference,check_type""")
            cols = [d.name for d in cur.description]
            STATE["integrity_checks_before_restore"] = [clean_row(cols, row) for row in cur.fetchall()]
    STATE["switched_wal"] = wal
    archive = RUNTIME / "wal-archive" / wal
    for _ in range(100):
        if archive.exists():
            break
        time.sleep(0.1)
    assert archive.exists(), f"WAL non archivé : {wal}"
    STATE["wal_archived_at"] = iso6(now_utc())
    # Prépare une cible indépendante à partir de la sauvegarde physique antérieure aux marqueurs.
    if TARGET.exists():
        shutil.rmtree(TARGET)
    shutil.copytree(BASE, TARGET)
    SOCKET.mkdir(exist_ok=True)
    with (TARGET / "postgresql.conf").open("a", encoding="utf-8") as f:
        f.write(f"""
listen_addresses = '127.0.0.1'
port = {PORT}
unix_socket_directories = '{SOCKET}'
logging_collector = off
archive_mode = off
restore_command = 'cp {RUNTIME}/wal-archive/%f %p'
recovery_target_time = '{parse_dt(STATE['recovery_target_utc']).strftime('%Y-%m-%d %H:%M:%S.%f+00')}'
recovery_target_action = 'promote'
recovery_target_timeline = 'latest'
""")
    (TARGET / "recovery.signal").touch()
    save()
    print(json.dumps({"status": "PITR_PREPARED", "target": STATE["recovery_target_utc"],
                      "wal": wal, "post": STATE["post"]}, ensure_ascii=False))


def run_recovery():
    assert STATE.get("recovery_target_utc")
    if (TARGET / "postmaster.pid").exists():
        subprocess.run([str(PG_BIN / "pg_ctl"), "-D", str(TARGET), "-m", "fast", "-w", "stop"],
                       check=True, capture_output=True, text=True)
    t0 = time.monotonic()
    STATE["recovery_started_at"] = iso6(now_utc())
    log = (OUT / "pitr-recovery-server.log").open("w")
    proc = subprocess.run([str(PG_BIN / "pg_ctl"), "-D", str(TARGET), "-l", str(OUT / "pitr-recovery-server.log"),
                           "-w", "start"], capture_output=True, text=True)
    log.close()
    assert proc.returncode == 0, proc.stdout + proc.stderr
    deadline = time.time() + 120
    while time.time() < deadline:
        try:
            with conn_target("AGRIKONNECT_DB_01") as c1, conn_target("AGRIKONNECT_DB_02") as c2:
                r1 = c1.execute("SELECT pg_is_in_recovery()").fetchone()[0]
                r2 = c2.execute("SELECT pg_is_in_recovery()").fetchone()[0]
                if not r1 and not r2:
                    break
        except Exception:
            pass
        time.sleep(0.1)
    else:
        raise AssertionError("Promotion PITR non atteinte")
    STATE["recovery_rto_seconds"] = round(time.monotonic() - t0, 3)
    STATE["recovery_ready_at"] = iso6(now_utc())
    verify()


def verify():
    assert STATE.get("recovery_ready_at")
    result = {"recovery_target_utc": STATE["recovery_target_utc"], "databases": {}}
    for label, db in (("DB_01", "AGRIKONNECT_DB_01"), ("DB_02", "AGRIKONNECT_DB_02")):
        with conn_target(db) as conn:
            schema = "core_reference_data" if label == "DB_01" else "core_event_registry"
            with conn.cursor() as cur:
                cur.execute(f"SELECT count(*) FROM {schema}.technical_inbox_receipt WHERE idempotency_key=%s",
                            (STATE["pre"][label]["idempotency_key"],))
                pre = cur.fetchone()[0]
                cur.execute(f"SELECT count(*) FROM {schema}.technical_inbox_receipt WHERE idempotency_key=%s",
                            (STATE["post"][label]["idempotency_key"],))
                post = cur.fetchone()[0]
                cur.execute("SELECT pg_last_xact_replay_timestamp()")
                replay_ts = cur.fetchone()[0]
                cur.execute("SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE c.contype='f' AND n.nspname LIKE 'core\\_%'")
                fk = cur.fetchone()[0]
            assert pre == 1 and post == 0, (label, pre, post)
            assert replay_ts is not None and iso6(replay_ts) <= STATE["recovery_target_utc"]
            result["databases"][label] = {"pre_target_marker": pre, "post_target_marker": post,
                                          "last_replay_timestamp": iso6(replay_ts), "foreign_keys": fk}
    with conn_target("AGRIKONNECT_DB_01") as conn:
        audit = audit_verification(conn)
        assert audit == STATE["audit_before_restore"], (audit, STATE["audit_before_restore"])
        with conn.cursor() as cur:
            cur.execute("""SELECT check_scope_type,scope_reference,check_type,check_status,actual_integrity_reference,
                                  checked_at,integrity_key_version,record_count,manifest_sha256,batch_root_hmac
                           FROM core_audit_event.audit_integrity_check ORDER BY checked_at,scope_reference,check_type""")
            cols = [d.name for d in cur.description]
            checks = [clean_row(cols, row) for row in cur.fetchall()]
        # Comparaison insensible au type datetime/JSON entre snapshot source et cible.
        assert jcs_bytes(checks) == jcs_bytes(STATE["integrity_checks_before_restore"])
        result["audit_chains"] = audit["chains"]
        result["integrity_checks"] = audit["audit_integrity_checks"]
    # Vérification indépendante de la dernière ancre hors-ligne sur un processus distinct.
    anchor_state = load_json(RUNTIME / "res22-run-state.json")
    anchor_dir = Path(anchor_state["anchors"][-1]["directory"]) / "offline-B"
    proc = subprocess.run([sys.executable, str(ROOT / "tests/independent_verify.py"), str(anchor_dir)],
                          cwd=ROOT / "tests", capture_output=True, text=True, timeout=180)
    (OUT / "independent-anchor-verification.log").write_text(proc.stdout + proc.stderr, encoding="utf-8")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    result["independent_anchor"] = json.loads(proc.stdout.strip().splitlines()[-1])
    incident = parse_dt(STATE["incident_simulated_at"])
    target = parse_dt(STATE["recovery_target_utc"])
    result["rpo_observed_seconds"] = round((incident - target).total_seconds(), 3)
    result["rto_observed_seconds"] = STATE["recovery_rto_seconds"]
    result["recovery_started_at"] = STATE["recovery_started_at"]
    result["recovery_ready_at"] = STATE["recovery_ready_at"]
    result["status"] = "PASS"
    result["finished_at"] = iso6(now_utc())
    write_json(OUT / "pitr-verification.json", result)
    save()
    print(json.dumps({"status": "PASS", "rpo_seconds": result["rpo_observed_seconds"],
                      "rto_seconds": result["rto_observed_seconds"],
                      "pre": {k: v["pre_target_marker"] for k, v in result["databases"].items()},
                      "post": {k: v["post_target_marker"] for k, v in result["databases"].items()}}, ensure_ascii=False))


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "prepare": prepare()
    elif mode == "run": run_recovery()
    elif mode == "verify": verify()
    else: raise SystemExit("Mode inconnu")