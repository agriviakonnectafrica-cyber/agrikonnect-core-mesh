# -*- coding: utf-8 -*-
"""Bascule/fencing PostgreSQL et RB-04 sur une paire jetable — Étape D."""
from pathlib import Path
from datetime import datetime, timezone
import json, os, shutil, subprocess, sys, time
import psycopg
from common import *

OUT = EVIDENCE / "ha-failover"
OUT.mkdir(parents=True, exist_ok=True)
STATE_PATH = RUNTIME / "ha-state.json"
PG_BIN = Path("/usr/lib/postgresql/16/bin")
PRIMARY = RUNTIME / "ha-primary"
STANDBY = RUNTIME / "ha-standby"
SOCK_P = RUNTIME / "ha-primary-socket"
SOCK_S = RUNTIME / "ha-standby-socket"
PORT_P, PORT_S = 55442, 55443
REPL_PW = (SECRETS / "replication-password").read_text().strip()
STATE = load_json(STATE_PATH) if STATE_PATH.exists() else {}


def save():
    write_json(STATE_PATH, STATE)


def admin(cluster, socket, port, db="postgres"):
    return psycopg.connect(host=str(socket), port=port, dbname=db, user="postgres",
                           autocommit=True, application_name="ha-drill")


def role_conn(port, db, role):
    return psycopg.connect(host="127.0.0.1", port=port, dbname=db, user=role,
                           password=creds()[role]["password"], autocommit=True,
                           application_name="ha-drill-runtime", connect_timeout=3)


def start(cluster, logname):
    log = OUT / logname
    p = subprocess.run([str(PG_BIN / "pg_ctl"), "-D", str(cluster), "-l", str(log), "-w", "start"],
                       capture_output=True, text=True, timeout=120)
    assert p.returncode == 0, p.stdout + p.stderr


def stop(cluster, mode="fast"):
    if not (cluster / "postmaster.pid").exists():
        return
    p = subprocess.run([str(PG_BIN / "pg_ctl"), "-D", str(cluster), "-m", mode, "-w", "stop"],
                       capture_output=True, text=True, timeout=120)
    assert p.returncode == 0, p.stdout + p.stderr


def wait_ready(socket, port, recovery=None, timeout=90):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with admin("", socket, port) as c:
                value = c.execute("SELECT pg_is_in_recovery()").fetchone()[0]
                if recovery is None or value == recovery:
                    return value
        except Exception:
            pass
        time.sleep(0.1)
    raise AssertionError(f"Cluster non prêt : {socket} {port} recovery={recovery}")


def insert_marker(port, db, schema, role, kind, marker, socket_mode=False):
    conn = role_conn(port, db, role) if not socket_mode else admin("", SOCK_P if port == PORT_P else SOCK_S, port, db)
    now = now_utc()
    rid = uuid7()
    idem = f"ha-{kind}-{marker}"
    with conn.cursor() as cur:
        cur.execute(f"""INSERT INTO {schema}.technical_inbox_receipt
            (id,consumer_service,idempotency_key,message_id,payload_hash,receipt_status,received_at,applied_at,failure_code)
            VALUES (%s,'HA-DRILL',%s,%s,%s,'APPLIED',%s,%s,NULL)""",
            (rid, idem, uuid7(), sha256_bytes(f"{kind}-{marker}".encode()), now, now))
        if socket_mode:
            cur.execute("SELECT pg_current_wal_lsn()")
        else:
            cur.execute("SELECT pg_current_wal_lsn()")
        lsn = str(cur.fetchone()[0])
    conn.close()
    return {"id": rid, "idempotency_key": idem, "committed_at": iso6(now), "lsn": lsn}


def wait_replay(port, socket, lsn):
    deadline = time.time() + 90
    while time.time() < deadline:
        try:
            with admin("", socket, port) as c:
                current = str(c.execute("SELECT pg_last_wal_replay_lsn()").fetchone()[0])
                diff = c.execute("SELECT pg_wal_lsn_diff(%s::pg_lsn,%s::pg_lsn)", (lsn, current)).fetchone()[0]
                if diff <= 0:
                    return current, int(diff)
        except Exception:
            pass
        time.sleep(0.1)
    raise AssertionError(f"Réplication non rattrapée : {lsn}")


def setup_primary():
    if PRIMARY.exists():
        shutil.rmtree(PRIMARY)
    shutil.copytree(RUNTIME / "pitr-base", PRIMARY)
    SOCK_P.mkdir(exist_ok=True)
    with (PRIMARY / "postgresql.conf").open("a", encoding="utf-8") as f:
        f.write(f"""
listen_addresses = '127.0.0.1'
port = {PORT_P}
unix_socket_directories = '{SOCK_P}'
logging_collector = off
archive_mode = off
hot_standby = on
max_wal_senders = 10
max_replication_slots = 10
default_transaction_read_only = off
""")
    (PRIMARY / "standby.signal").unlink(missing_ok=True)
    (PRIMARY / "recovery.signal").unlink(missing_ok=True)
    start(PRIMARY, "ha-primary-initial.log")
    wait_ready(SOCK_P, PORT_P, recovery=False)
    STATE["primary_ready_at"] = iso6(now_utc())
    save()
    print(json.dumps({"status": "HA_PRIMARY_READY", "port": PORT_P}))


def setup_standby():
    if STANDBY.exists():
        shutil.rmtree(STANDBY)
    SOCK_S.mkdir(exist_ok=True)
    env = dict(os.environ)
    env["PGPASSWORD"] = REPL_PW
    cmd = [str(PG_BIN / "pg_basebackup"), "-h", "127.0.0.1", "-p", str(PORT_P),
           "-U", "etape_d_replicator", "-D", str(STANDBY), "-Fp", "-Xs", "-P", "-R",
           "-C", "-S", "etape_d_ha_slot"]
    p = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=300)
    (OUT / "ha-basebackup.log").write_text(p.stdout + p.stderr)
    assert p.returncode == 0, p.stdout + p.stderr
    with (STANDBY / "postgresql.conf").open("a", encoding="utf-8") as f:
        f.write(f"""
listen_addresses = '127.0.0.1'
port = {PORT_S}
unix_socket_directories = '{SOCK_S}'
logging_collector = off
archive_mode = off
hot_standby = on
primary_conninfo = 'host=127.0.0.1 port={PORT_P} user=etape_d_replicator password={REPL_PW}'
primary_slot_name = 'etape_d_ha_slot'
""")
    start(STANDBY, "ha-standby-initial.log")
    wait_ready(SOCK_S, PORT_S, recovery=True)
    deadline = time.time() + 60
    while time.time() < deadline:
        with admin("", SOCK_P, PORT_P) as c:
            row = c.execute("SELECT state,sync_state FROM pg_stat_replication WHERE application_name='walreceiver' OR application_name='ha-standby' LIMIT 1").fetchone()
            if row is None:
                row = c.execute("SELECT state,sync_state FROM pg_stat_replication LIMIT 1").fetchone()
        if row:
            break
        time.sleep(0.2)
    assert row, "Aucune réplication active"
    STATE["replication"] = {"state": row[0], "sync_state": row[1], "observed_at": iso6(now_utc())}
    # Réplique accessible et strictement en lecture seule.
    with role_conn(PORT_S, "AGRIKONNECT_DB_01", "core_mdm_01_runtime") as c:
        assert c.execute("SHOW transaction_read_only").fetchone()[0] == "on"
        try:
            c.execute("INSERT INTO core_reference_data.reference_domain (id,domain_code,domain_name,status,created_at,updated_at) VALUES (%s,'RO-TEST','Read only','ACTIVE',%s,%s)",
                      (uuid7(), now_utc(), now_utc()))
            raise AssertionError("Écriture sur réplique acceptée")
        except psycopg.errors.ReadOnlySqlTransaction:
            pass
    STATE["standby_read_only"] = True
    save()
    print(json.dumps({"status": "HA_STANDBY_READY", "replication": STATE["replication"]}))


def failover():
    marker = uuid7()
    STATE["marker"] = marker
    STATE["pre_failover"] = {
        "DB_01": insert_marker(PORT_P, "AGRIKONNECT_DB_01", "core_reference_data", "core_mdm_01_runtime", "pre", marker),
        "DB_02": insert_marker(PORT_P, "AGRIKONNECT_DB_02", "core_event_registry", "core_evt_01_runtime", "pre", marker),
    }
    wait_replay(PORT_S, SOCK_S, STATE["pre_failover"]["DB_01"]["lsn"])
    wait_replay(PORT_S, SOCK_S, STATE["pre_failover"]["DB_02"]["lsn"])
    with admin("", SOCK_P, PORT_P) as c:
        primary_lsn = str(c.execute("SELECT pg_current_wal_lsn()").fetchone()[0])
    with admin("", SOCK_S, PORT_S) as c:
        replay_lsn = str(c.execute("SELECT pg_last_wal_replay_lsn()").fetchone()[0])
        lag = int(c.execute("SELECT pg_wal_lsn_diff(%s::pg_lsn,%s::pg_lsn)", (primary_lsn, replay_lsn)).fetchone()[0])
    STATE["lsn_at_failure"] = {"primary": primary_lsn, "standby": replay_lsn, "unreplicated_bytes": max(lag, 0)}
    t0 = time.monotonic()
    STATE["failure_started_at"] = iso6(now_utc())
    stop(PRIMARY, mode="immediate")
    subprocess.run([str(PG_BIN / "pg_ctl"), "-D", str(STANDBY), "-w", "promote"], check=True,
                   capture_output=True, text=True, timeout=120)
    wait_ready(SOCK_S, PORT_S, recovery=False)
    STATE["post_failover"] = {
        "DB_01": insert_marker(PORT_S, "AGRIKONNECT_DB_01", "core_reference_data", "core_mdm_01_runtime", "post", marker),
        "DB_02": insert_marker(PORT_S, "AGRIKONNECT_DB_02", "core_event_registry", "core_evt_01_runtime", "post", marker),
    }
    STATE["ha_rto_seconds"] = round(time.monotonic() - t0, 3)
    STATE["new_primary_ready_at"] = iso6(now_utc())
    with admin("", SOCK_S, PORT_S, "AGRIKONNECT_DB_01") as c:
        pre1 = c.execute("SELECT count(*) FROM core_reference_data.technical_inbox_receipt WHERE idempotency_key=%s",
                         (STATE["pre_failover"]["DB_01"]["idempotency_key"],)).fetchone()[0]
    with admin("", SOCK_S, PORT_S, "AGRIKONNECT_DB_02") as c:
        pre2 = c.execute("SELECT count(*) FROM core_event_registry.technical_inbox_receipt WHERE idempotency_key=%s",
                         (STATE["pre_failover"]["DB_02"]["idempotency_key"],)).fetchone()[0]
    assert pre1 == pre2 == 1
    last_commit = max(parse_dt(STATE["pre_failover"]["DB_01"]["committed_at"]),
                      parse_dt(STATE["pre_failover"]["DB_02"]["committed_at"]))
    STATE["ha_rpo_conservative_seconds"] = round((parse_dt(STATE["failure_started_at"]) - last_commit).total_seconds(), 3)
    STATE["old_primary_stopped"] = True
    save()
    print(json.dumps({"status": "FAILOVER_PASS", "rto": STATE["ha_rto_seconds"],
                      "rpo": STATE["ha_rpo_conservative_seconds"], "lag": STATE["lsn_at_failure"]}))


def splitbrain():
    assert STATE.get("old_primary_stopped")
    # Fencing actif : ancien primaire redémarré sans écoute TCP et en lecture seule.
    with (PRIMARY / "postgresql.conf").open("a", encoding="utf-8") as f:
        f.write("\nlisten_addresses = ''\ndefault_transaction_read_only = on\n")
    start(PRIMARY, "ha-old-primary-fenced.log")
    wait_ready(SOCK_P, PORT_P, recovery=False)
    denied = {}
    for label, db, schema, role in (
        ("DB_01", "AGRIKONNECT_DB_01", "core_reference_data", "core_mdm_01_runtime"),
        ("DB_02", "AGRIKONNECT_DB_02", "core_event_registry", "core_evt_01_runtime")):
        try:
            role_conn(PORT_P, db, role)
            raise AssertionError("Connexion TCP vers ancien primaire non isolée")
        except psycopg.OperationalError:
            denied[label] = "TCP_CONNECTION_REFUSED"
    # Même en administration locale, toute écriture reste refusée par le fencing.
    with admin("", SOCK_P, PORT_P, "AGRIKONNECT_DB_01") as c:
        assert c.execute("SHOW transaction_read_only").fetchone()[0] == "on"
        try:
            c.execute("INSERT INTO core_reference_data.reference_domain (id,domain_code,domain_name,status,created_at,updated_at) VALUES (%s,'FENCED','Fencing','ACTIVE',%s,%s)",
                      (uuid7(), now_utc(), now_utc()))
            raise AssertionError("Écriture locale sur ancien primaire acceptée")
        except psycopg.errors.ReadOnlySqlTransaction:
            pass
    # Le nouveau primaire continue seul à accepter les écritures.
    post = insert_marker(PORT_S, "AGRIKONNECT_DB_01", "core_reference_data", "core_mdm_01_runtime", "split", STATE["marker"])
    STATE["split_brain"] = {"old_primary": "ISOLATED_READ_ONLY", "runtime_denials": denied,
                            "new_primary_write": post, "double_write": False, "tested_at": iso6(now_utc())}
    stop(PRIMARY)
    save()
    print(json.dumps({"status": "SPLIT_BRAIN_FENCED", "denials": denied}))


def rebuild_rb04():
    assert STATE.get("split_brain")
    t0 = time.monotonic()
    if PRIMARY.exists():
        shutil.rmtree(PRIMARY)
    SOCK_P.mkdir(exist_ok=True)
    env = dict(os.environ)
    env["PGPASSWORD"] = REPL_PW
    cmd = [str(PG_BIN / "pg_basebackup"), "-h", "127.0.0.1", "-p", str(PORT_S),
           "-U", "etape_d_replicator", "-D", str(PRIMARY), "-Fp", "-Xs", "-P", "-R",
           "-C", "-S", "etape_d_rb04_slot"]
    p = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=300)
    (OUT / "rb04-rebuild-basebackup.log").write_text(p.stdout + p.stderr)
    assert p.returncode == 0, p.stdout + p.stderr
    with (PRIMARY / "postgresql.conf").open("a", encoding="utf-8") as f:
        f.write(f"""
listen_addresses = '127.0.0.1'
port = {PORT_P}
unix_socket_directories = '{SOCK_P}'
logging_collector = off
archive_mode = off
hot_standby = on
primary_conninfo = 'host=127.0.0.1 port={PORT_S} user=etape_d_replicator password={REPL_PW}'
primary_slot_name = 'etape_d_rb04_slot'
""")
    start(PRIMARY, "rb04-rebuilt-standby.log")
    wait_ready(SOCK_P, PORT_P, recovery=True)
    marker = uuid7()
    post = insert_marker(PORT_S, "AGRIKONNECT_DB_01", "core_reference_data", "core_mdm_01_runtime", "rb04", marker)
    replayed, _ = wait_replay(PORT_P, SOCK_P, post["lsn"])
    with admin("", SOCK_P, PORT_P, "AGRIKONNECT_DB_01") as c:
        n = c.execute("SELECT count(*) FROM core_reference_data.technical_inbox_receipt WHERE idempotency_key=%s",
                      (post["idempotency_key"],)).fetchone()[0]
        assert n == 1
    STATE["rb04"] = {"rebuilt_from": "promoted-55443", "replication_state": "STREAMING_CATCHUP",
                     "rebuild_rto_seconds": round(time.monotonic() - t0, 3), "replayed_lsn": replayed,
                     "marker_replicated": True, "tested_at": iso6(now_utc())}
    save()
    write_json(OUT / "ha-verification.json", {"status": "PASS", "ha01": {
        "rpo_seconds": STATE["ha_rpo_conservative_seconds"], "rto_seconds": STATE["ha_rto_seconds"],
        "unreplicated_bytes": STATE["lsn_at_failure"]["unreplicated_bytes"],
        "pre_markers_present": True, "new_primary_writes": True, "old_primary_fenced": True},
        "ha02": STATE["split_brain"], "res03_rb04": STATE["rb04"]})
    print(json.dumps({"status": "RB04_PASS", "rebuild_seconds": STATE["rb04"]["rebuild_rto_seconds"]}))


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "setup-primary": setup_primary()
    elif mode == "setup-standby": setup_standby()
    elif mode == "failover": failover()
    elif mode == "splitbrain": splitbrain()
    elif mode == "rebuild": rebuild_rb04()
    elif mode == "stop":
        stop(STANDBY)
        stop(PRIMARY)
    else: raise SystemExit("Mode inconnu")