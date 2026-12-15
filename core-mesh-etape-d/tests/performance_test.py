# -*- coding: utf-8 -*-
"""Volumétrie RES-10 : 1 M Outbox + 10 M audit, plans et mesures SQL/HMAC."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib, json, math, statistics, sys, threading, time, uuid
import psycopg
from psycopg.types.json import Jsonb
from common import *
import res22_tests as R

OUT = EVIDENCE / "performance"
PLANS = OUT / "plans"
PLANS.mkdir(parents=True, exist_ok=True)
STATE_PATH = RUNTIME / "performance-state.json"
STATE = load_json(STATE_PATH) if STATE_PATH.exists() else {}
AUDIT_ROWS = 10_000_000
OUTBOX_ROWS = 1_000_000


def save():
    write_json(STATE_PATH, STATE)


def mig_conn(db):
    short, service, dbname, schema, prefix = next(s for s in SERVICES if s[2] == db and
        ((db == "AGRIKONNECT_DB_01" and s[3] == "core_audit_event") or (db == "AGRIKONNECT_DB_02" and s[3] == "core_event_registry")))
    role = f"{prefix}_migrator"
    return psycopg.connect(host=DB_HOST, port=DB_PORT, dbname=db, user=role,
                           password=creds()[role]["password"], autocommit=True,
                           application_name="res10-performance")


def admin(db):
    return connect(db, "postgres", autocommit=True, application_name="res10-performance-admin")


def timed(conn, sql, params=(), repeats=30):
    values = []
    with conn.cursor() as cur:
        cur.execute("SET statement_timeout = '120s'")
        for _ in range(repeats):
            t0 = time.perf_counter()
            cur.execute(sql, params)
            cur.fetchall()
            values.append((time.perf_counter() - t0) * 1000)
    values.sort()
    return {"runs": repeats, "min_ms": round(values[0], 3),
            "p50_ms": round(values[len(values)//2], 3),
            "p95_ms": round(values[math.ceil(len(values)*0.95)-1], 3),
            "max_ms": round(values[-1], 3), "mean_ms": round(statistics.mean(values), 3)}


def pg_uuid(text):
    return str(uuid.UUID(hashlib.md5(text.encode()).hexdigest()))


def explain(conn, name, sql):
    with conn.cursor() as cur:
        cur.execute("SET statement_timeout = '300s'")
        cur.execute("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + sql)
        plan = cur.fetchone()[0]
    write_json(PLANS / f"{name}.json", plan)
    return {"plan_file": str((PLANS / f"{name}.json").relative_to(ROOT)),
            "execution_ms": round(plan[0]["Execution Time"], 3),
            "planning_ms": round(plan[0]["Planning Time"], 3)}


def create_and_load():
    STATE["started_at"] = iso6(now_utc())
    STATE["model"] = {"audit_rows": AUDIT_ROWS, "outbox_rows": OUTBOX_ROWS,
                      "partition_row_trigger": 50_000_000, "partition_size_trigger_gb": 100,
                      "note": "Tables de charge temporaires dans les schémas approuvés ; aucune trace synthétique n'est présentée comme une chaîne HMAC valide."}
    # Outbox 1 M.
    with admin("AGRIKONNECT_DB_02") as c:
        c.execute("DROP TABLE IF EXISTS core_event_registry.benchmark_outbox_1m CASCADE")
        c.execute("DROP TABLE IF EXISTS core_event_registry.benchmark_write_probe CASCADE")
        c.execute("""CREATE TABLE core_event_registry.benchmark_outbox_1m (
            id uuid PRIMARY KEY, event_type text NOT NULL, event_version integer NOT NULL,
            aggregate_type text NOT NULL, aggregate_id uuid NOT NULL, payload jsonb NOT NULL,
            correlation_id uuid NOT NULL, idempotency_key text NOT NULL UNIQUE,
            publication_status text NOT NULL, attempt_count integer NOT NULL,
            occurred_at timestamptz NOT NULL, available_at timestamptz NOT NULL,
            published_at timestamptz, created_at timestamptz NOT NULL)""")
        c.execute("""CREATE TABLE core_event_registry.benchmark_write_probe (
            id uuid PRIMARY KEY, idem text NOT NULL UNIQUE, payload jsonb NOT NULL, created_at timestamptz NOT NULL)""")
        c.execute("ALTER TABLE core_event_registry.benchmark_outbox_1m OWNER TO core_evt_01_migrator")
        c.execute("ALTER TABLE core_event_registry.benchmark_write_probe OWNER TO core_evt_01_migrator")
    load = {}
    with mig_conn("AGRIKONNECT_DB_02") as c, c.cursor() as cur:
        cur.execute("SET work_mem='32MB'")
        t0 = time.monotonic()
        for start in range(1, OUTBOX_ROWS + 1, 250_000):
            end = min(start + 249_999, OUTBOX_ROWS)
            cur.execute("""
                INSERT INTO core_event_registry.benchmark_outbox_1m
                SELECT md5('perf-outbox-'||g)::uuid, 'perf.outbox.recorded', 1, 'SYNTHETIC_AGGREGATE',
                       md5('aggregate-'||g)::uuid,
                       jsonb_build_object('kind',(ARRAY['SECURITY','CONFIG','PAYMENT','REFERENCE','OTHER'])[g%%5+1],
                                          'index',g,'payload',repeat('x',80)),
                       md5('outbox-correlation-'||g)::uuid, 'perf-outbox-idem-'||g,
                       CASE WHEN g%%10=0 THEN 'PENDING' ELSE 'PUBLISHED' END, 0,
                       TIMESTAMPTZ '2026-11-01 00:00:00+00' + (g%%864000)*interval '1 second',
                       TIMESTAMPTZ '2026-11-01 00:00:00+00' + (g%%864000)*interval '1 second',
                       CASE WHEN g%%10=0 THEN NULL ELSE TIMESTAMPTZ '2026-11-01 00:00:00+00' + (g%%864000)*interval '1 second' END,
                       TIMESTAMPTZ '2026-11-01 00:00:00+00' + (g%%864000)*interval '1 second'
                FROM generate_series(%s,%s) g""", (start, end))
        load["outbox_insert_seconds"] = round(time.monotonic() - t0, 3)
        t0 = time.monotonic()
        cur.execute("CREATE INDEX idx_perf_outbox_ready ON core_event_registry.benchmark_outbox_1m (publication_status,available_at,occurred_at) WHERE published_at IS NULL")
        cur.execute("CREATE INDEX idx_perf_outbox_aggregate ON core_event_registry.benchmark_outbox_1m (aggregate_type,aggregate_id,occurred_at)")
        cur.execute("CREATE INDEX idx_perf_outbox_correlation ON core_event_registry.benchmark_outbox_1m (correlation_id)")
        cur.execute("CREATE INDEX idx_perf_outbox_payload_gin ON core_event_registry.benchmark_outbox_1m USING gin (payload)")
        load["outbox_secondary_index_seconds"] = round(time.monotonic() - t0, 3)
        cur.execute("ANALYZE core_event_registry.benchmark_outbox_1m")
    STATE["load"] = load
    save()
    print(json.dumps({"status": "OUTBOX_LOADED", "load": load}))
    # Audit 10 M.
    with admin("AGRIKONNECT_DB_01") as c:
        c.execute("DROP TABLE IF EXISTS core_audit_event.benchmark_audit_10m CASCADE")
        c.execute("""CREATE TABLE core_audit_event.benchmark_audit_10m (
            id uuid PRIMARY KEY, audit_event_code text NOT NULL, event_version text NOT NULL,
            source_service_code text NOT NULL, source_system_code text NOT NULL,
            actor_type text NOT NULL, actor_reference text NOT NULL,
            action_code text NOT NULL, resource_type text NOT NULL, resource_reference text NOT NULL,
            result text NOT NULL, correlation_id uuid NOT NULL, event_data jsonb,
            occurred_at timestamptz NOT NULL, recorded_at timestamptz NOT NULL,
            integrity_hash text NOT NULL, chain_partition text NOT NULL,
            chain_sequence bigint NOT NULL, previous_integrity_hash text,
            integrity_algorithm text NOT NULL, canonicalization_version text NOT NULL,
            integrity_key_version integer NOT NULL,
            UNIQUE(chain_partition,chain_sequence))""")
        c.execute("ALTER TABLE core_audit_event.benchmark_audit_10m OWNER TO core_obs_01_migrator")
    with mig_conn("AGRIKONNECT_DB_01") as c, c.cursor() as cur:
        cur.execute("SET work_mem='32MB'")
        t0 = time.monotonic()
        for start in range(1, AUDIT_ROWS + 1, 1_000_000):
            end = min(start + 999_999, AUDIT_ROWS)
            cur.execute("""
                INSERT INTO core_audit_event.benchmark_audit_10m
                SELECT md5('perf-audit-'||g)::uuid, 'core.audit.test.recorded', '1.0.0',
                       (ARRAY['CORE-MDM-01','CORE-PAY-01','CORE-INT-01'])[g%%3+1],
                       'AGRIKONNECT-CORE-MESH-TEST','TECHNICAL_TEST','actor-hmac-ref-'||g,
                       'RECORD_TEST','SYNTHETIC_RESOURCE','resource-hmac-ref-'||g,'SUCCESS',
                       md5('audit-correlation-'||g)::uuid,
                       jsonb_build_object('kind',(ARRAY['SECURITY','CONFIG','PAYMENT','REFERENCE','WEBHOOK','AUDIT','IDENTITY','CATALOG','RELAY','OTHER'])[g%%10+1],
                                          'index',g,'reviewed',g%%2=0,'nested',jsonb_build_object('value',g%%1000)),
                       TIMESTAMPTZ '2026-08-01 00:00:00+00' + (g%%9999999)*interval '1 second',
                       TIMESTAMPTZ '2026-08-01 00:00:00.000125+00' + (g%%9999999)*interval '1 second',
                       left(encode(sha256(convert_to('perf-audit-hmac-'||g,'UTF8')),'base64'),43),
                       'PERF-'||lpad((g%%100)::text,3,'0'), (g/100)+1,
                       left(encode(sha256(convert_to('perf-audit-prev-'||g,'UTF8')),'base64'),43),
                       'HMAC-SHA256','AGRIKONNECT-AUDIT-JCS-1',1
                FROM generate_series(%s,%s) g""", (start, end))
            print(f"AUDIT_BATCH {start}-{end} elapsed={round(time.monotonic()-t0,2)}", flush=True)
        load["audit_insert_seconds"] = round(time.monotonic() - t0, 3)
        t0 = time.monotonic()
        cur.execute("CREATE INDEX idx_perf_audit_occurred ON core_audit_event.benchmark_audit_10m (occurred_at)")
        cur.execute("CREATE INDEX idx_perf_audit_recorded ON core_audit_event.benchmark_audit_10m (recorded_at)")
        cur.execute("CREATE INDEX idx_perf_audit_source_action ON core_audit_event.benchmark_audit_10m (source_service_code,action_code,occurred_at)")
        cur.execute("CREATE INDEX idx_perf_audit_resource ON core_audit_event.benchmark_audit_10m (resource_type,resource_reference,occurred_at)")
        cur.execute("CREATE INDEX idx_perf_audit_actor ON core_audit_event.benchmark_audit_10m (actor_type,actor_reference,occurred_at)")
        cur.execute("CREATE INDEX idx_perf_audit_correlation ON core_audit_event.benchmark_audit_10m (correlation_id)")
        cur.execute("CREATE INDEX idx_perf_audit_event_data_gin ON core_audit_event.benchmark_audit_10m USING gin (event_data)")
        load["audit_secondary_index_seconds"] = round(time.monotonic() - t0, 3)
        cur.execute("ANALYZE core_audit_event.benchmark_audit_10m")
    STATE["load"] = load
    save()
    print(json.dumps({"status": "AUDIT_LOADED", "load": load}))


def measure():
    assert STATE.get("load", {}).get("audit_insert_seconds")
    results = {"model": STATE["model"], "load": STATE["load"], "queries": {}, "writes": {}}
    with admin("AGRIKONNECT_DB_01") as c:
        sizes = c.execute("""
            SELECT pg_total_relation_size('core_audit_event.benchmark_audit_10m'),
                   pg_relation_size('core_audit_event.benchmark_audit_10m'),
                   pg_indexes_size('core_audit_event.benchmark_audit_10m'),
                   pg_size_pretty(pg_total_relation_size('core_audit_event.benchmark_audit_10m'))""").fetchone()
        results["audit_storage"] = {"total_bytes": sizes[0], "heap_bytes": sizes[1],
                                    "indexes_bytes": sizes[2], "total_pretty": sizes[3]}
        g = 5_000_000
        point_sql = f"SELECT * FROM core_audit_event.benchmark_audit_10m WHERE id='{pg_uuid('perf-audit-'+str(g))}'::uuid"
        results["queries"]["audit_pk_point"] = timed(c, point_sql, repeats=50)
        corr_sql = f"SELECT * FROM core_audit_event.benchmark_audit_10m WHERE correlation_id='{pg_uuid('audit-correlation-'+str(g))}'::uuid"
        results["queries"]["audit_correlation"] = timed(c, corr_sql, repeats=50)
        range_sql = """SELECT id,occurred_at FROM core_audit_event.benchmark_audit_10m
            WHERE source_service_code='CORE-MDM-01' AND action_code='RECORD_TEST'
              AND occurred_at >= TIMESTAMPTZ '2026-11-20 00:00:00+00'
              AND occurred_at < TIMESTAMPTZ '2026-11-25 00:00:00+00'
            ORDER BY occurred_at DESC LIMIT 50"""
        results["queries"]["audit_source_time_page"] = timed(c, range_sql, repeats=50)
        page_sql = """SELECT id,occurred_at FROM core_audit_event.benchmark_audit_10m
            WHERE occurred_at < TIMESTAMPTZ '2026-11-24 00:00:00+00'
            ORDER BY occurred_at DESC LIMIT 50"""
        results["queries"]["audit_keyset_50"] = timed(c, page_sql, repeats=50)
        results["plans"] = {
            "audit_pk_point": explain(c, "audit-pk-point", point_sql),
            "audit_correlation": explain(c, "audit-correlation", corr_sql),
            "audit_source_time": explain(c, "audit-source-time", range_sql),
            "audit_keyset": explain(c, "audit-keyset", page_sql),
            "audit_gin_with_index": explain(c, "audit-gin-with-index",
                "SELECT count(*) FROM core_audit_event.benchmark_audit_10m WHERE event_data @> '{\"kind\":\"SECURITY\"}'"),
        }
        # Comparaison GIN à volumétrie réelle : le plan sans index est conservé.
        c.execute("DROP INDEX core_audit_event.idx_perf_audit_event_data_gin")
        c.execute("ANALYZE core_audit_event.benchmark_audit_10m")
        results["plans"]["audit_gin_without_index"] = explain(c, "audit-gin-without-index",
            "SELECT count(*) FROM core_audit_event.benchmark_audit_10m WHERE event_data @> '{\"kind\":\"SECURITY\"}'")
        c.execute("CREATE INDEX idx_perf_audit_event_data_gin ON core_audit_event.benchmark_audit_10m USING gin (event_data)")
        c.execute("ANALYZE core_audit_event.benchmark_audit_10m")
    with admin("AGRIKONNECT_DB_02") as c:
        outbox_sizes = c.execute("SELECT pg_total_relation_size('core_event_registry.benchmark_outbox_1m'),pg_indexes_size('core_event_registry.benchmark_outbox_1m')").fetchone()
        results["outbox_storage"] = {"total_bytes": outbox_sizes[0], "indexes_bytes": outbox_sizes[1]}
        ready_sql = """SELECT id,available_at FROM core_event_registry.benchmark_outbox_1m
            WHERE publication_status='PENDING' AND published_at IS NULL
              AND available_at <= TIMESTAMPTZ '2026-11-02 00:00:00+00'
            ORDER BY available_at,occurred_at LIMIT 50"""
        results["queries"]["outbox_ready_50"] = timed(c, ready_sql, repeats=50)
        results["plans"]["outbox_ready"] = explain(c, "outbox-ready", ready_sql)
        results["plans"]["outbox_gin"] = explain(c, "outbox-gin",
            "SELECT count(*) FROM core_event_registry.benchmark_outbox_1m WHERE payload @> '{\"kind\":\"PAYMENT\"}'")
        # Latence d'écriture unitaire avec index actifs.
        values = []
        with c.cursor() as cur:
            for i in range(250):
                t0 = time.perf_counter()
                cur.execute("INSERT INTO core_event_registry.benchmark_write_probe VALUES (%s,%s,%s,%s)",
                            (uuid7(), f"write-{uuid7()}", Jsonb({"i": i}), now_utc()))
                values.append((time.perf_counter() - t0) * 1000)
        values.sort()
        results["writes"]["outbox_probe_insert"] = {"runs": len(values), "p50_ms": round(values[len(values)//2], 3),
                                                     "p95_ms": round(values[math.ceil(len(values)*.95)-1], 3),
                                                     "mean_ms": round(statistics.mean(values), 3)}
    # Ingestion/vérification HMAC réelles sur partition dédiée.
    R.ensure_chain(R.db(), "CORE-PERF-HMAC")
    errors = []
    started = time.monotonic()
    def worker(w):
        try:
            conn = R.db()
            base = datetime(2026, 12, 8, 18, 0, tzinfo=timezone.utc)
            for i in range(250):
                R.insert_audit("CORE-PERF-HMAC", base, {"worker": w, "i": i, "kind": "PERFORMANCE"}, f"perf-{w}-{i}", conn=conn)
            conn.close()
        except Exception as e:
            errors.append(str(e))
    threads = [threading.Thread(target=worker, args=(w,)) for w in range(4)]
    for t in threads: t.start()
    for t in threads: t.join()
    hmac_seconds = time.monotonic() - started
    assert not errors, errors
    verify_start = time.monotonic()
    verification = R.verify_chain("CORE-PERF-HMAC")
    verify_seconds = time.monotonic() - verify_start
    assert verification["valid"] and verification["records"] == 1000, verification
    results["hmac_real"] = {"records": 1000, "workers": 4, "ingestion_seconds": round(hmac_seconds, 3),
                            "ingestion_eps": round(1000/hmac_seconds, 2),
                            "verification_seconds": round(verify_seconds, 3),
                            "verification_eps": round(1000/verify_seconds, 2),
                            "chain_valid": True}
    gin_with = results["plans"]["audit_gin_with_index"]["execution_ms"]
    gin_without = results["plans"]["audit_gin_without_index"]["execution_ms"]
    results["decision"] = {
        "partitioning": "AUCUN partitionnement initial : 10 000 000 lignes < 50 000 000 et taille mesurée < 100 Go ; réévaluation sur seuil durable ou dégradation",
        "audit_rows_below_trigger": True, "audit_size_below_trigger": results["audit_storage"]["total_bytes"] < 100*1024**3,
        "gin": "CONSERVÉ pour les requêtes de containment mesurées" if gin_with < gin_without else "RÉEXAMEN REQUIS : le plan sans GIN est plus rapide sur ce jeu",
        "gin_with_ms": gin_with, "gin_without_ms": gin_without,
        "api_slo_claim": False, "note": "Latences SQL uniquement ; aucune API NestJS de production n'est implémentée avant GATE-F."}
    STATE["results"] = results
    save()
    write_json(OUT / "performance-results.json", results)
    print(json.dumps({"status": "MEASURED", "audit_bytes": results["audit_storage"]["total_bytes"],
                      "hmac_eps": results["hmac_real"]["ingestion_eps"],
                      "gin_with_ms": gin_with, "gin_without_ms": gin_without}, ensure_ascii=False))


def cleanup():
    with admin("AGRIKONNECT_DB_01") as c:
        c.execute("DROP TABLE IF EXISTS core_audit_event.benchmark_audit_10m CASCADE")
        c.execute("DROP TABLE IF EXISTS core_audit_event.benchmark_write_probe CASCADE")
    with admin("AGRIKONNECT_DB_02") as c:
        c.execute("DROP TABLE IF EXISTS core_event_registry.benchmark_outbox_1m CASCADE")
        c.execute("DROP TABLE IF EXISTS core_event_registry.benchmark_write_probe CASCADE")
    STATE["cleaned_at"] = iso6(now_utc())
    save()
    print(json.dumps({"status": "BENCHMARK_TABLES_DROPPED", "at": STATE["cleaned_at"]}))


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "load": create_and_load()
    elif mode == "measure": measure()
    elif mode == "cleanup": cleanup()
    else: raise SystemExit("Mode inconnu")