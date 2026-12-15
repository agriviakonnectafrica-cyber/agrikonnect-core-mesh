# -*- coding: utf-8 -*-
"""RB-01 : panne Redis Streams, reprise AOF et idempotence PostgreSQL."""
from pathlib import Path
from datetime import datetime, timezone
import json, os, signal, subprocess, sys, time
import psycopg
from common import *

OUT = EVIDENCE / "redis-rb01"
OUT.mkdir(parents=True, exist_ok=True)
STATE_PATH = RUNTIME / "redis-rb01-state.json"
PORT = 56380
DIR = RUNTIME / "redis-rb01"
STATE = load_json(STATE_PATH) if STATE_PATH.exists() else {}


def save():
    write_json(STATE_PATH, STATE)


def redis(*args, check=True):
    p = subprocess.run(["redis-cli", "-p", str(PORT), "--json", *map(str, args)], capture_output=True, text=True)
    if check and p.returncode:
        raise RuntimeError(p.stdout + p.stderr)
    if not p.stdout.strip():
        return None
    try:
        return json.loads(p.stdout)
    except json.JSONDecodeError:
        return p.stdout.strip()


def db():
    return connect("AGRIKONNECT_DB_02", "core_evt_02_runtime", application_name="rb01-redis-drill")


def apply_message(msg, consumer):
    """Effet métier + reçu inbox dans une seule transaction PostgreSQL."""
    conn = db()
    now = now_utc()
    try:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute("""INSERT INTO core_event_relay.technical_inbox_receipt
                    (id,consumer_service,idempotency_key,message_id,payload_hash,receipt_status,received_at,applied_at,failure_code)
                    VALUES (%s,%s,%s,%s,%s,'APPLIED',%s,%s,NULL)""",
                    (uuid7(), consumer, msg["idempotency_key"], msg["message_id"], msg["payload_hash"], now, now))
                cur.execute("""UPDATE core_event_relay.event_relay_job
                               SET delivery_status='DELIVERED',delivered_at=%s
                               WHERE id=%s AND delivery_status <> 'DELIVERED'""", (now, msg["job_id"]))
        return "APPLIED"
    except psycopg.errors.UniqueViolation:
        conn.rollback()
        return "DEDUPLICATED"
    finally:
        conn.close()


def read_group(consumer, stream, ident=">", count=100):
    raw = redis("XREADGROUP", "GROUP", "rb01-group", consumer, "COUNT", count, "STREAMS", stream, ident)
    if not raw:
        return []
    entries = raw.get(stream, []) if isinstance(raw, dict) else []
    result = []
    for entry in entries:
        fields = entry[1]
        values = dict(zip(fields[::2], fields[1::2]))
        result.append({"redis_id": entry[0], **values})
    return result


def ack(stream, ids):
    if ids:
        redis("XACK", stream, "rb01-group", *ids)


def prepare():
    assert redis("PING") == "PONG"
    redis("FLUSHALL")
    marker = uuid7()
    stream = f"rb01:stream:{marker}"
    consumer = "rb01-relay"
    messages = []
    now = now_utc()
    conn = db()
    with conn.transaction():
        with conn.cursor() as cur:
            for i in range(100):
                rid, jid, mid = uuid7(), uuid7(), uuid7()
                idem = f"rb01-{marker}-{i}"
                payload_hash = sha256_bytes(f"payload-{marker}-{i}".encode())
                msg = {"message_id": mid, "job_id": jid, "idempotency_key": idem,
                       "payload_hash": payload_hash, "index": i}
                messages.append(msg)
                cur.execute("""INSERT INTO core_event_relay.event_relay_job
                    (id,event_id,event_code,schema_version,producer_service,destination_service,
                     delivery_key,idempotency_key,event_payload,delivery_status,correlation_id,
                     occurred_at,available_at,created_at)
                    VALUES (%s,%s,'rb01.event','1.0.0','CORE-EVT-02','CORE-MDM-01',%s,%s,'{}','PENDING',%s,%s,%s,%s)""",
                    (jid, uuid7(), f"rb01-delivery-{marker}-{i}", idem, uuid7(), now, now, now))
    conn.close()
    redis("XGROUP", "CREATE", stream, "rb01-group", "0", "MKSTREAM")
    for msg in messages:
        rid = redis("XADD", stream, "*", "message_id", msg["message_id"], "job_id", msg["job_id"],
                    "idempotency_key", msg["idempotency_key"], "payload_hash", msg["payload_hash"])
        msg["redis_id"] = rid
    first = read_group(consumer, stream, ">", 40)
    assert len(first) == 40
    applied_pre = []
    for msg in first[:20]:
        assert apply_message(msg, consumer) == "APPLIED"
        applied_pre.append(msg["redis_id"])
    ack(stream, applied_pre)
    pending = redis("XPENDING", stream, "rb01-group")
    STATE.update({"marker": marker, "stream": stream, "consumer": consumer, "messages": messages,
                  "pre_applied_ids": applied_pre, "prepared_at": iso6(now_utc()),
                  "pending_after_prepare": int(pending[0]), "stream_length": int(redis("XLEN", stream)),
                  "aof": redis("CONFIG", "GET", "appendfsync")})
    save()
    print(json.dumps({"status": "PREPARED", "stream": stream, "messages": 100,
                      "pre_applied": len(applied_pre), "pending": pending[0]}))


def crash():
    info = redis("INFO", "server")
    text = subprocess.run(["redis-cli", "-p", str(PORT), "INFO", "server"], capture_output=True, text=True).stdout
    pid = int(next(line.split(":", 1)[1] for line in text.splitlines() if line.startswith("process_id:")))
    # Les dernières écritures AOF ont eu le temps d'être synchronisées.
    time.sleep(1.3)
    os.kill(pid, signal.SIGKILL)
    STATE["crashed_at"] = iso6(now_utc())
    STATE["crash_signal"] = "SIGKILL"
    deadline = time.time() + 10
    while time.time() < deadline:
        p = subprocess.run(["redis-cli", "-p", str(PORT), "PING"], capture_output=True, text=True)
        if p.returncode:
            break
        time.sleep(0.1)
    failed = subprocess.run(["redis-cli", "-p", str(PORT), "--json", "XADD", STATE["stream"], "*", "message_id", "down"],
                            capture_output=True, text=True)
    assert failed.returncode != 0
    STATE["producer_during_outage"] = {"accepted": False, "error": (failed.stderr or failed.stdout).strip()[:240]}
    save()
    print(json.dumps({"status": "CRASHED", "pid": pid, "producer_accepted": False}))


def start_recovered():
    t0 = time.monotonic()
    STATE["restart_started_at"] = iso6(now_utc())
    log = (OUT / "redis-rb01-restart.log").open("ab")
    proc = subprocess.Popen(["redis-server", "--bind", "0.0.0.0", "--protected-mode", "yes", "--port", str(PORT),
                             "--save", "", "--appendonly", "yes", "--appendfsync", "everysec", "--dir", str(DIR),
                             "--dbfilename", "dump.rdb", "--appenddirname", "appendonlydir", "--daemonize", "no"],
                            stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    (RUNTIME / "redis-rb01-recovered.pid").write_text(str(proc.pid))
    deadline = time.time() + 30
    while time.time() < deadline:
        p = subprocess.run(["redis-cli", "-p", str(PORT), "PING"], capture_output=True, text=True)
        if p.returncode == 0 and "PONG" in p.stdout:
            break
        time.sleep(0.02)
    else:
        raise AssertionError("Redis non redémarré")
    STATE["redis_restart_seconds"] = round(time.monotonic() - t0, 3)
    STATE["recovered_at"] = iso6(now_utc())
    save()
    print(json.dumps({"status": "REDIS_RESTARTED", "seconds": STATE["redis_restart_seconds"]}))


def recover_verify():
    assert STATE.get("recovered_at")
    stream = STATE["stream"]
    assert int(redis("XLEN", stream)) == 100
    pending = redis("XPENDING", stream, "rb01-group")
    assert int(pending[0]) == 20, pending
    unacked = read_group(STATE["consumer"], stream, "0", 100)
    assert len(unacked) == 20, len(unacked)
    unread = read_group(STATE["consumer"], stream, ">", 100)
    assert len(unread) == 60, len(unread)
    applied = duplicates = 0
    for msg in unacked + unread:
        outcome = apply_message(msg, STATE["consumer"])
        applied += outcome == "APPLIED"
        duplicates += outcome == "DEDUPLICATED"
        ack(stream, [msg["redis_id"]])
    assert applied == 80 and duplicates == 0, (applied, duplicates)
    assert int(redis("XPENDING", stream, "rb01-group")[0]) == 0
    # Rejeu volontaire des 100 mêmes messages : aucun second effet.
    replay_duplicates = 0
    for msg in STATE["messages"]:
        outcome = apply_message(msg, STATE["consumer"])
        assert outcome == "DEDUPLICATED", (msg["index"], outcome)
        replay_duplicates += 1
    conn = db()
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM core_event_relay.technical_inbox_receipt WHERE consumer_service=%s AND idempotency_key LIKE %s",
                    (STATE["consumer"], f"rb01-{STATE['marker']}-%"))
        receipts = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM core_event_relay.event_relay_job WHERE delivery_key LIKE %s AND delivery_status='DELIVERED' AND delivered_at IS NOT NULL",
                    (f"rb01-delivery-{STATE['marker']}-%",))
        delivered = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM core_event_relay.event_relay_job WHERE delivery_key LIKE %s",
                    (f"rb01-delivery-{STATE['marker']}-%",))
        jobs = cur.fetchone()[0]
    conn.close()
    assert receipts == delivered == jobs == 100, (receipts, delivered, jobs)
    result = {"status": "PASS", "messages": 100, "pre_crash_applied": 20,
              "pending_preserved_after_sigkill": 20, "unread_after_restart": 60,
              "post_recovery_applied": applied, "recovery_duplicates": duplicates,
              "intentional_replay_deduplicated": replay_duplicates,
              "inbox_receipts": receipts, "delivered_jobs": delivered,
              "lost_messages": 0, "double_effects": 0,
              "producer_during_outage": STATE["producer_during_outage"],
              "redis_restart_seconds": STATE["redis_restart_seconds"],
              "aof": STATE["aof"], "crashed_at": STATE["crashed_at"],
              "recovered_at": STATE["recovered_at"], "finished_at": iso6(now_utc())}
    write_json(OUT / "redis-rb01-verification.json", result)
    save()
    print(json.dumps({k: result[k] for k in ("status", "pending_preserved_after_sigkill", "post_recovery_applied",
                                               "intentional_replay_deduplicated", "lost_messages", "double_effects")}, ensure_ascii=False))


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "prepare": prepare()
    elif mode == "crash": crash()
    elif mode == "restart": start_recovered()
    elif mode == "verify": recover_verify()
    else: raise SystemExit("Mode inconnu")