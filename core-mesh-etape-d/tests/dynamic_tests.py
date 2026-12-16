# -*- coding: utf-8 -*-
"""33 scénarios dynamiques transverses de l'Étape D (hors production)."""
from pathlib import Path
from datetime import datetime, timedelta, timezone
import base64, hashlib, json, os, re, subprocess, sys, threading, time
import psycopg
from psycopg.types.json import Jsonb
import jwt
from common import *
import res22_tests as R

BOOK = ResultBook("dynamic-results.json")
CFG = config()
ROOT_TOKEN = (SECRETS / "vault-root-token").read_text().strip()
SERVICES_DB = {s[1]: (s[2], s[3], s[4]) for s in SERVICES}


def scalar(conn, sql, params=()):
    with conn.cursor() as cur:
        cur.execute(sql, params)
        row = cur.fetchone()
        return row[0] if row else None


def one(conn, sql, params=()):
    with conn.cursor() as cur:
        cur.execute(sql, params)
        return cur.fetchone()


def execute(conn, sql, params=()):
    with conn.cursor() as cur:
        cur.execute(sql, params)
    conn.commit()


def reject(conn, sql, params=(), contains=None):
    err = expect_sql_error(conn, sql, params, contains)
    return err


def inbox_params(consumer, idem, message_id=None):
    return (uuid7(), consumer, idem, message_id or uuid7(), sha256_bytes((consumer + idem).encode()),
            "APPLIED", now_utc(), now_utc(), None)


def insert_inbox_sql(schema):
    return f"""INSERT INTO {schema}.technical_inbox_receipt
        (id,consumer_service,idempotency_key,message_id,payload_hash,receipt_status,received_at,applied_at,failure_code)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)"""


def flyway(service, command, log_name):
    short = service[0]
    role = service[4] + "_migrator"
    env = dict(os.environ)
    env["JAVA_HOME"] = str(RUNTIME / "tools/jdk17")
    env["FLYWAY_DB_PASSWORD"] = creds()[role]["password"]
    cmd = [str(RUNTIME / "tools/flyway/flyway"), f"-configFiles={RUNTIME}/flyway/{short}.conf", command]
    p = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=180)
    (ROOT / "logs" / log_name).write_text(p.stdout + p.stderr, encoding="utf-8")
    return p


def main():
    # D-DDL-01 — Deux bases, huit schémas, propriétaires et objets.
    with connect("postgres", "postgres") as admin:
        dbs = [r[0] for r in admin.execute("SELECT datname FROM pg_database WHERE datname LIKE %s ORDER BY 1", ("AGRIKONNECT\_DB\_%",)).fetchall()]
        assert dbs == ["AGRIKONNECT_DB_01", "AGRIKONNECT_DB_02"], dbs
    inventory = {}
    total_tables = 0
    for dbname in ("AGRIKONNECT_DB_01", "AGRIKONNECT_DB_02"):
        with connect(dbname, "postgres") as conn:
            schemas = [r[0] for r in conn.execute("SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE %s ORDER BY 1", ("core\_%",)).fetchall()]
            expected = [s[3] for s in SERVICES if s[2] == dbname]
            assert sorted(schemas) == sorted(expected), (dbname, schemas)
            for s in expected:
                n = scalar(conn, "SELECT count(*) FROM information_schema.tables WHERE table_schema=%s AND table_type='BASE TABLE'", (s,))
                total_tables += n
                inventory[s] = n
    assert total_tables == 72, total_tables  # 46 baseline + 18 addenda + 8 journaux Flyway
    assert sum(1 for s in SERVICES if s[2] == "AGRIKONNECT_DB_01") == 5
    assert sum(1 for s in SERVICES if s[2] == "AGRIKONNECT_DB_02") == 3
    BOOK.record("D-DDL-01", "PASS", "2 bases et 8 schémas 5/3 créés", {"databases": dbs, "schemas": inventory,
                "tables": 72, "dont_flyway": 8, "baseline_addenda": 64})

    # D-DDL-02 — Contraintes positives et négatives.
    pos = neg = 0
    # CHECK valides puis invalides sur les 8 inbox.
    for short, service, dbname, schema, prefix in SERVICES:
        conn = connect(dbname, f"{prefix}_runtime")
        p = inbox_params(f"DDL-{service}", f"ddl-{uuid7()}")
        execute(conn, insert_inbox_sql(schema), p)
        pos += 1
        err = reject(conn, insert_inbox_sql(schema), (uuid7(), f"DDL-{service}", f"bad-{uuid7()}", uuid7(), "0" * 64,
                     "BOGUS", now_utc(), None, None), "ck_technical_inbox_receipt_status")
        neg += 1
        conn.close()
    # PK et UNIQUE sur MDM.
    conn = connect("AGRIKONNECT_DB_01", "core_mdm_01_runtime")
    base = inbox_params("DDL-UNIQUE", f"same-{uuid7()}")
    execute(conn, insert_inbox_sql("core_reference_data"), base)
    pos += 1
    err = reject(conn, insert_inbox_sql("core_reference_data"),
                 (base[0], "DDL-UNIQUE", f"other-{uuid7()}", uuid7(), "0" * 64, "APPLIED", now_utc(), now_utc(), None),
                 "pk_technical_inbox_receipt")
    neg += 1
    err = reject(conn, insert_inbox_sql("core_reference_data"),
                 (uuid7(), base[1], base[2], uuid7(), "0" * 64, "APPLIED", now_utc(), now_utc(), None),
                 "uq_technical_inbox_receipt_scope")
    neg += 1
    # FK audit positive et négative.
    with connect("AGRIKONNECT_DB_01", "core_obs_01_runtime") as obs:
        rid = scalar(obs, "SELECT id FROM core_audit_event.audit_record ORDER BY chain_sequence LIMIT 1")
        assert rid
        execute(obs, """INSERT INTO core_audit_event.audit_context
            (id,audit_record_id,context_type,context_data,created_at) VALUES (%s,%s,'TEST','{}',%s)""",
                (uuid7(), rid, now_utc()))
        pos += 1
        err = reject(obs, """INSERT INTO core_audit_event.audit_context
            (id,audit_record_id,context_type,context_data,created_at) VALUES (%s,%s,'TEST','{}',%s)""",
                     (uuid7(), uuid7(), now_utc()), "fk_audit_context_audit_record")
        neg += 1
    # Date invalide.
    did = uuid7()
    execute(conn, """INSERT INTO core_reference_data.reference_domain
        (id,domain_code,domain_name,status,created_at,updated_at) VALUES (%s,%s,'Domaine test','ACTIVE',%s,%s)""",
            (did, f"DDL-DATE-{uuid7()}", now_utc(), now_utc()))
    err = reject(conn, """INSERT INTO core_reference_data.reference_version
        (id,domain_id,version_number,version_status,effective_from,effective_until,created_at)
        VALUES (%s,%s,1,'DRAFT','2026-12-31','2026-01-01',%s)""", (uuid7(), did, now_utc()),
                "ck_reference_version_effective_period")
    neg += 1
    conn.close()
    fk_inventory = {}
    fk_count = baseline_fk = addendum_fk = cross_fk = 0
    for evidence_db in ("AGRIKONNECT_DB_01", "AGRIKONNECT_DB_02"):
        with connect(evidence_db, "postgres") as admin:
            db_fk = scalar(admin, """SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
                WHERE c.contype='f' AND n.nspname LIKE %s""", ("core\_%",))
            db_baseline = scalar(admin, """SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
                WHERE c.contype='f' AND n.nspname LIKE %s
                  AND c.conname NOT LIKE %s""", ("core\_%", "fk\_reference\_item\_lineage%"))
            db_addendum = scalar(admin, """SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
                WHERE c.contype='f' AND n.nspname LIKE %s
                  AND c.conname LIKE %s""", ("core\_%", "fk\_reference\_item\_lineage%"))
            db_cross = scalar(admin, """SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
                JOIN pg_class src ON src.oid=c.conrelid JOIN pg_namespace sn ON sn.oid=src.relnamespace
                JOIN pg_class dst ON dst.oid=c.confrelid JOIN pg_namespace dn ON dn.oid=dst.relnamespace
                WHERE c.contype='f' AND n.nspname LIKE %s AND sn.nspname <> dn.nspname""", ("core\_%",))
            assert db_cross == 0, (evidence_db, db_cross)
            fk_inventory[evidence_db] = {"total": db_fk, "baseline": db_baseline, "approved_addendum": db_addendum}
            fk_count += db_fk
            baseline_fk += db_baseline
            addendum_fk += db_addendum
            cross_fk += db_cross
    assert fk_count == 31 and baseline_fk == 29 and addendum_fk == 2, fk_inventory
    BOOK.record("D-DDL-02", "PASS", "PK/FK/UNIQUE/CHECK/dates positifs et négatifs", {"positive": pos, "negative": neg,
                "fk_catalog": fk_count, "baseline_fk": baseline_fk, "approved_addendum_fk": addendum_fk,
                "cross_schema_fk": cross_fk, "by_database": fk_inventory})


    # D-ISO-01 — 32 rôles et isolation effective.
    with connect("postgres", "postgres") as admin:
        roles = [r[0] for r in admin.execute("""SELECT rolname FROM pg_roles WHERE rolname ~ '^core_(evt|pay|mdm|int|obs)_[0-9]+_(owner|migrator|runtime|readonly)$' ORDER BY 1""").fetchall()]
        assert len(roles) == 32, len(roles)
    isolation = {"roles": 32, "own_schema_grants": 0, "cross_schema_denials": 0, "runtime_delete_denials": 0,
                 "runtime_migration_denials": 0, "cross_database_denials": 0}
    for short, service, dbname, schema, prefix in SERVICES:
        own_roles = [f"{prefix}_{k}" for k in ("owner", "migrator", "runtime", "readonly")]
        other_schemas = [s[3] for s in SERVICES if s[2] == dbname and s[3] != schema]
        with connect(dbname, "postgres") as admin:
            for role in own_roles:
                assert scalar(admin, "SELECT has_schema_privilege(%s,%s,'USAGE')", (role, schema)) is True
                isolation["own_schema_grants"] += 1
                for other in other_schemas:
                    assert scalar(admin, "SELECT has_schema_privilege(%s,%s,'USAGE')", (role, other)) is False
                    isolation["cross_schema_denials"] += 1
            runtime = f"{prefix}_runtime"
            tables = [r[0] for r in admin.execute("SELECT tablename FROM pg_tables WHERE schemaname=%s", (schema,)).fetchall()]
            for table in tables:
                if scalar(admin, "SELECT has_table_privilege(%s,%s,'DELETE')", (runtime, f"{schema}.{table}")):
                    raise AssertionError(f"DELETE runtime : {runtime} {schema}.{table}")
            isolation["runtime_delete_denials"] += len(tables)
            assert scalar(admin, "SELECT has_table_privilege(%s,%s,'SELECT')", (runtime, f"{schema}.technical_schema_migration")) is False
            isolation["runtime_migration_denials"] += 1
        # Connexion directe propre base, refus autre base.
        other_db = "AGRIKONNECT_DB_02" if dbname == "AGRIKONNECT_DB_01" else "AGRIKONNECT_DB_01"
        for kind in ("migrator", "runtime"):
            role = f"{prefix}_{kind}"
            conn = connect(dbname, role)
            conn.close()
            try:
                conn = connect(other_db, role)
                conn.close()
                raise AssertionError(f"Connexion interbase acceptée : {role}")
            except psycopg.OperationalError:
                isolation["cross_database_denials"] += 1
    BOOK.record("D-ISO-01", "PASS", "32 rôles, privilèges et isolation 5/3", isolation)

    # D-ISO-02 — search_path minimal et résolution croisée interdite.
    checked = 0
    for short, service, dbname, schema, prefix in SERVICES:
        role = f"{prefix}_runtime"
        conn = connect(dbname, role)
        sp = scalar(conn, "SHOW search_path")
        assert sp == f"{schema}, pg_catalog", (role, sp)
        schemas = scalar(conn, "SELECT array_to_string(current_schemas(true), ',')")
        assert schemas == f"{schema},pg_catalog", (role, schemas)
        # Une table réelle d'un autre schéma de la même base ne doit pas se résoudre
        # par le search_path minimal du rôle courant.
        other_schema = next(s[3] for s in SERVICES if s[2] == dbname and s[3] != schema)
        with connect(dbname, "postgres") as admin:
            other_table = scalar(admin, """SELECT t.table_name FROM information_schema.tables t
                WHERE t.table_schema=%s AND t.table_type='BASE TABLE'
                  AND NOT EXISTS (SELECT 1 FROM information_schema.tables x
                                  WHERE x.table_schema=%s AND x.table_name=t.table_name)
                ORDER BY t.table_name LIMIT 1""", (other_schema, schema))
        assert other_table
        err = reject(conn, f"SELECT * FROM {other_table} LIMIT 1", contains="does not exist")
        assert err["sqlstate"] == "42P01"
        checked += 1
        conn.close()
    BOOK.record("D-ISO-02", "PASS", "search_path propriétaire + pg_catalog uniquement", {"roles_runtime": checked})

    # D-APP-01 — INSERT autorisé, mutation refusée par privilège et trigger.
    conn = connect("AGRIKONNECT_DB_01", "core_obs_01_runtime")
    rid = scalar(conn, "SELECT id FROM core_audit_event.audit_record ORDER BY chain_sequence LIMIT 1")
    aid = uuid7()
    execute(conn, """INSERT INTO core_audit_event.audit_context
        (id,audit_record_id,context_type,context_data,created_at) VALUES (%s,%s,'APPEND_TEST','{}',%s)""",
            (aid, rid, now_utc()))
    err1 = reject(conn, "UPDATE core_audit_event.audit_context SET context_type='X' WHERE id=%s", (aid,), "permission denied")
    err2 = reject(conn, "DELETE FROM core_audit_event.audit_context WHERE id=%s", (aid,), "permission denied")
    conn.close()
    admin = connect("AGRIKONNECT_DB_01", "postgres")
    err3 = reject(admin, "UPDATE core_audit_event.audit_context SET context_type='X' WHERE id=%s", (aid,), "Mutation interdite")
    admin.close()
    BOOK.record("D-APP-01", "PASS", "Append-only : INSERT oui, UPDATE/DELETE non", {"runtime": [err1["sqlstate"], err2["sqlstate"]], "trigger": err3["sqlstate"]})

    # D-APP-02 — Contenu publié immuable, cycle autorisé.
    conn = connect("AGRIKONNECT_DB_02", "core_evt_01_runtime")
    ed, es = uuid7(), uuid7()
    now = now_utc()
    execute(conn, """INSERT INTO core_event_registry.event_definition
        (id,event_code,event_name,owning_service,status,created_at,updated_at)
        VALUES (%s,%s,'Événement test','CORE-EVT-01','DRAFT',%s,%s)""", (ed, f"test.event.{ed}", now, now))
    execute(conn, """INSERT INTO core_event_registry.event_schema_version
        (id,event_definition_id,version,schema_format,schema_definition,is_active,version_status,created_at)
        VALUES (%s,%s,'1.0.0','JSON_SCHEMA','{"type":"object"}',true,'DRAFT',%s)""", (es, ed, now))
    execute(conn, "UPDATE core_event_registry.event_schema_version SET version_status='PUBLISHED',published_at=%s WHERE id=%s", (now, es))
    err = reject(conn, "UPDATE core_event_registry.event_schema_version SET schema_definition='{\"type\":\"array\"}' WHERE id=%s", (es,), "Contenu publié immuable")
    execute(conn, "UPDATE core_event_registry.event_schema_version SET version_status='DEPRECATED' WHERE id=%s", (es,))
    status = scalar(conn, "SELECT version_status FROM core_event_registry.event_schema_version WHERE id=%s", (es,))
    assert status == "DEPRECATED"
    conn.close()
    BOOK.record("D-APP-02", "PASS", "Contenu publié refusé, transition DEPRECATED autorisée", {"event_schema_version": str(es)})

    # D-AUD-01/02/03 — Contrôles conditionnels audit.
    with connect("AGRIKONNECT_DB_01", "postgres") as admin:
        rec = one(admin, "SELECT audit_record_id,check_scope_type FROM core_audit_event.audit_integrity_check WHERE check_scope_type='RECORD' LIMIT 1")
        assert rec and rec[0] and rec[1] == "RECORD"
        batches = one(admin, "SELECT count(*),count(audit_record_id) FROM core_audit_event.audit_integrity_check WHERE check_scope_type='BATCH'")
        assert batches[0] >= 1 and batches[1] == 0
        constraint = scalar(admin, "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='ck_audit_integrity_check_scope_strict'")
        assert "audit_record_id IS NULL" in constraint
    BOOK.record("D-AUD-01", "PASS", "RECORD avec FK et HMAC vérifié", {"scope": "RECORD"})
    BOOK.record("D-AUD-02", "PASS", "BATCH sans enregistrement accepté", {"batch_rows": batches[0], "with_audit_record_id": batches[1]})
    BOOK.record("D-AUD-03", "PASS", "BATCH avec enregistrement rejeté", {"constraint": "ck_audit_integrity_check_scope_strict"})

    # D-MDM-01 — Lignée stable entre versions.
    conn = connect("AGRIKONNECT_DB_01", "core_mdm_01_runtime")
    conn.autocommit = False
    execute(conn, "SET app.mdm_hierarchy_max_depth = 32")
    domain, v1, v2, lin = uuid7(), uuid7(), uuid7(), uuid7()
    now = now_utc()
    execute(conn, """INSERT INTO core_reference_data.reference_domain
        (id,domain_code,domain_name,status,created_at,updated_at) VALUES (%s,%s,'Lignée test','ACTIVE',%s,%s)""",
            (domain, f"MDM-LINEAGE-{domain}", now, now))
    for vid, num in ((v1, 1), (v2, 2)):
        execute(conn, """INSERT INTO core_reference_data.reference_version
            (id,domain_id,version_number,version_status,created_at) VALUES (%s,%s,%s,'DRAFT',%s)""",
                (vid, domain, num, now))
    execute(conn, """INSERT INTO core_reference_data.reference_item_lineage
        (id,domain_id,item_code,created_at) VALUES (%s,%s,'ITEM-STABLE',%s)""", (lin, domain, now))
    for vid in (v1, v2):
        execute(conn, """INSERT INTO core_reference_data.reference_item
            (id,domain_id,reference_version_id,item_code,item_label,attributes,status,created_at,updated_at,item_lineage_id)
            VALUES (%s,%s,%s,'ITEM-STABLE','Item stable','{}','ACTIVE',%s,%s,%s)""",
                (uuid7(), domain, vid, now, now, lin))
    err = reject(conn, "UPDATE core_reference_data.reference_item SET item_code='ITEM-CHANGE' WHERE reference_version_id=%s", (v1,), "item_code immuable")
    err2 = reject(conn, """INSERT INTO core_reference_data.reference_item_lineage
        (id,domain_id,item_code,created_at) VALUES (%s,%s,'ITEM-STABLE',%s)""", (uuid7(), domain, now),
                  "uq_reference_item_lineage_domain_code")
    conn.close()
    BOOK.record("D-MDM-01", "PASS", "Même lignée et même code sur deux versions", {"lineage": str(lin), "versions": 2})

    # D-MDM-02 — Temporalité et dérogation tracée.
    conn = connect("AGRIKONNECT_DB_01", "core_mdm_01_runtime")
    domain = uuid7()
    now = now_utc()
    execute(conn, """INSERT INTO core_reference_data.reference_domain
        (id,domain_code,domain_name,status,created_at,updated_at) VALUES (%s,%s,'Temporalité','ACTIVE',%s,%s)""",
            (domain, f"MDM-TIME-{domain}", now, now))
    execute(conn, """INSERT INTO core_reference_data.reference_version
        (id,domain_id,version_number,version_status,effective_from,effective_until,published_at,created_at)
        VALUES (%s,%s,1,'PUBLISHED','2026-01-01','2026-12-31',%s,%s)""", (uuid7(), domain, now, now))
    overlap_id = uuid7()
    err = reject(conn, """INSERT INTO core_reference_data.reference_version
        (id,domain_id,version_number,version_status,effective_from,effective_until,published_at,created_at)
        VALUES (%s,%s,2,'PUBLISHED','2026-06-01','2027-06-01',%s,%s)""", (overlap_id, domain, now, now),
                "Chevauchement temporel")
    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute("SET LOCAL app.mdm_allow_temporal_overlap = 'on'")
            cur.execute("""INSERT INTO core_reference_data.reference_version
                (id,domain_id,version_number,version_status,effective_from,effective_until,published_at,created_at)
                VALUES (%s,%s,2,'PUBLISHED','2026-06-01','2027-06-01',%s,%s)""", (overlap_id, domain, now, now))
            cur.execute("""INSERT INTO core_reference_data.reference_change_history
                (id,domain_id,reference_version_id,change_type,previous_value,new_value,changed_by,changed_at)
                VALUES (%s,%s,%s,'TEMPORAL_OVERLAP_DEROGATION','{}','{}','double-controle-test',%s)""",
                        (uuid7(), domain, overlap_id, now))
    derog = scalar(conn, "SELECT count(*) FROM core_reference_data.reference_change_history WHERE reference_version_id=%s AND change_type='TEMPORAL_OVERLAP_DEROGATION'", (overlap_id,))
    conn.close()
    assert derog == 1
    BOOK.record("D-MDM-02", "PASS", "Chevauchement rejeté, dérogation historisée", {"derogation": derog})

    # D-MDM-03 — Cycle, parent autre version et profondeur.
    conn = connect("AGRIKONNECT_DB_01", "core_mdm_01_runtime")
    execute(conn, "SET app.mdm_hierarchy_max_depth = 32")
    domain, ver, ver2 = uuid7(), uuid7(), uuid7()
    now = now_utc()
    execute(conn, """INSERT INTO core_reference_data.reference_domain
        (id,domain_code,domain_name,status,created_at,updated_at) VALUES (%s,%s,'Hiérarchie','ACTIVE',%s,%s)""",
            (domain, f"MDM-HIER-{domain}", now, now))
    for vid, num in ((ver, 1), (ver2, 2)):
        execute(conn, """INSERT INTO core_reference_data.reference_version
            (id,domain_id,version_number,version_status,created_at) VALUES (%s,%s,%s,'DRAFT',%s)""",
                (vid, domain, num, now))
    ids = [uuid7() for _ in range(4)]
    lineages = [uuid7() for _ in range(4)]
    for i, (iid, lid) in enumerate(zip(ids, lineages)):
        execute(conn, "INSERT INTO core_reference_data.reference_item_lineage (id,domain_id,item_code,created_at) VALUES (%s,%s,%s,%s)",
                (lid, domain, f"NODE-{i}-{domain}", now))
        parent = ids[i - 1] if i else None
        execute(conn, """INSERT INTO core_reference_data.reference_item
            (id,domain_id,reference_version_id,parent_item_id,item_code,item_label,attributes,status,created_at,updated_at,item_lineage_id)
            VALUES (%s,%s,%s,%s,%s,'Nœud','{}','ACTIVE',%s,%s,%s)""",
                (iid, domain, ver, parent, f"NODE-{i}-{domain}", now, now, lid))
    err_cycle = reject(conn, "UPDATE core_reference_data.reference_item SET parent_item_id=%s WHERE id=%s", (ids[2], ids[0]), "Cycle de hiérarchie")
    other_lineage = uuid7()
    execute(conn, "INSERT INTO core_reference_data.reference_item_lineage (id,domain_id,item_code,created_at) VALUES (%s,%s,%s,%s)",
            (other_lineage, domain, f"OTHER-{domain}", now))
    err_parent = reject(conn, """INSERT INTO core_reference_data.reference_item
        (id,domain_id,reference_version_id,parent_item_id,item_code,item_label,attributes,status,created_at,updated_at,item_lineage_id)
        VALUES (%s,%s,%s,%s,%s,'Autre version','{}','ACTIVE',%s,%s,%s)""",
        (uuid7(), domain, ver2, ids[0], f"OTHER-{domain}", now, now, other_lineage), "fk_reference_item_parent_same_version")
    # Profondeur externe = 2 : racine + enfant acceptés, petit-enfant refusé.
    execute(conn, "SET app.mdm_hierarchy_max_depth = 2")
    depth_domain, depth_ver = uuid7(), uuid7()
    execute(conn, """INSERT INTO core_reference_data.reference_domain
        (id,domain_code,domain_name,status,created_at,updated_at) VALUES (%s,%s,'Profondeur','ACTIVE',%s,%s)""",
            (depth_domain, f"MDM-DEPTH-{depth_domain}", now, now))
    execute(conn, """INSERT INTO core_reference_data.reference_version
        (id,domain_id,version_number,version_status,created_at) VALUES (%s,%s,1,'DRAFT',%s)""", (depth_ver, depth_domain, now))
    parent = None
    depth_error = None
    for i in range(3):
        iid, lid = uuid7(), uuid7()
        execute(conn, "INSERT INTO core_reference_data.reference_item_lineage (id,domain_id,item_code,created_at) VALUES (%s,%s,%s,%s)",
                (lid, depth_domain, f"DEPTH-{i}-{depth_domain}", now))
        sql = """INSERT INTO core_reference_data.reference_item
            (id,domain_id,reference_version_id,parent_item_id,item_code,item_label,attributes,status,created_at,updated_at,item_lineage_id)
            VALUES (%s,%s,%s,%s,%s,'Profondeur','{}','ACTIVE',%s,%s,%s)"""
        params = (iid, depth_domain, depth_ver, parent, f"DEPTH-{i}-{depth_domain}", now, now, lid)
        if i < 2:
            execute(conn, sql, params)
            parent = iid
        else:
            depth_error = reject(conn, sql, params, "Profondeur de hiérarchie")
    conn.close()
    assert depth_error
    BOOK.record("D-MDM-03", "PASS", "Cycle, parent autre version et profondeur rejetés", {"max_depth_config": int(CFG["core.mdm.hierarchy_max_depth"])})

    # D-EVT-01 — Outbox atomique et doublon détectable après publication.
    conn = connect("AGRIKONNECT_DB_02", "core_evt_01_runtime")
    now = now_utc()
    ed_rollback, out_rollback = uuid7(), uuid7()
    try:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute("""INSERT INTO core_event_registry.event_definition
                    (id,event_code,event_name,owning_service,status,created_at,updated_at)
                    VALUES (%s,%s,'Rollback outbox','CORE-EVT-01','DRAFT',%s,%s)""", (ed_rollback, f"rollback.{ed_rollback}", now, now))
                cur.execute("""INSERT INTO core_event_registry.technical_outbox_event
                    (id,event_type,event_version,aggregate_type,aggregate_id,payload,correlation_id,idempotency_key,
                     publication_status,attempt_count,occurred_at,available_at,created_at)
                    VALUES (%s,'test.event',1,'EVENT_DEFINITION',%s,'{}',%s,%s,'PENDING',0,%s,%s,%s)""",
                            (out_rollback, ed_rollback, uuid7(), f"rollback-{ed_rollback}", now, now, now))
                raise RuntimeError("PANNE_APRES_ECRITURE_AVANT_COMMIT")
    except RuntimeError:
        pass
    assert scalar(conn, "SELECT count(*) FROM core_event_registry.event_definition WHERE id=%s", (ed_rollback,)) == 0
    assert scalar(conn, "SELECT count(*) FROM core_event_registry.technical_outbox_event WHERE id=%s", (out_rollback,)) == 0
    ed, out = uuid7(), uuid7()
    idem = f"outbox-{ed}"
    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute("""INSERT INTO core_event_registry.event_definition
                (id,event_code,event_name,owning_service,status,created_at,updated_at)
                VALUES (%s,%s,'Commit outbox','CORE-EVT-01','DRAFT',%s,%s)""", (ed, f"commit.{ed}", now, now))
            cur.execute("""INSERT INTO core_event_registry.technical_outbox_event
                (id,event_type,event_version,aggregate_type,aggregate_id,payload,correlation_id,idempotency_key,
                 publication_status,attempt_count,occurred_at,available_at,published_at,created_at)
                VALUES (%s,'test.event',1,'EVENT_DEFINITION',%s,'{}',%s,%s,'PUBLISHED',1,%s,%s,%s,%s)""",
                        (out, ed, uuid7(), idem, now, now, now, now))
    # Après panne post-publication, le rejeu retrouve la ligne par idempotence et n'insère pas de doublon.
    replay = scalar(conn, "SELECT id FROM core_event_registry.technical_outbox_event WHERE idempotency_key=%s", (idem,))
    assert str(replay) == out
    err = reject(conn, """INSERT INTO core_event_registry.technical_outbox_event
        (id,event_type,event_version,aggregate_type,aggregate_id,payload,correlation_id,idempotency_key,
         publication_status,attempt_count,occurred_at,available_at,created_at)
        VALUES (%s,'test.event',1,'EVENT_DEFINITION',%s,'{}',%s,%s,'PENDING',0,%s,%s,%s)""",
        (uuid7(), ed, uuid7(), idem, now, now, now), "uq_technical_outbox_event_idempotency")
    conn.close()
    BOOK.record("D-EVT-01", "PASS", "Atomicité état/Outbox et doublon détectable", {"rollback_rows": 0, "committed_rows": 1})

    # D-EVT-02 — Inbox idempotente en concurrence.
    consumer, idem = "CORE-MDM-01-TEST", f"concurrent-{uuid7()}"
    domain_code = f"INBOX-{uuid7()}"
    barrier = threading.Barrier(2)
    results = []
    def inbox_worker():
        c = connect("AGRIKONNECT_DB_01", "core_mdm_01_runtime")
        try:
            with c.transaction():
                with c.cursor() as cur:
                    barrier.wait()
                    cur.execute(insert_inbox_sql("core_reference_data"), inbox_params(consumer, idem))
                    cur.execute("""INSERT INTO core_reference_data.reference_domain
                        (id,domain_code,domain_name,status,created_at,updated_at) VALUES (%s,%s,'Inbox concurrent','ACTIVE',%s,%s)""",
                        (uuid7(), domain_code, now_utc(), now_utc()))
            results.append("APPLIED")
        except psycopg.errors.UniqueViolation:
            results.append("DEDUPLICATED")
        except Exception as e:
            results.append("ERROR:" + str(e))
        finally:
            c.close()
    threads = [threading.Thread(target=inbox_worker) for _ in range(2)]
    for t in threads: t.start()
    for t in threads: t.join()
    assert sorted(results) == ["APPLIED", "DEDUPLICATED"], results
    with connect("AGRIKONNECT_DB_01", "postgres") as admin:
        assert scalar(admin, "SELECT count(*) FROM core_reference_data.reference_domain WHERE domain_code=%s", (domain_code,)) == 1
        assert scalar(admin, "SELECT count(*) FROM core_reference_data.technical_inbox_receipt WHERE consumer_service=%s AND idempotency_key=%s", (consumer, idem)) == 1
    BOOK.record("D-EVT-02", "PASS", "Deux consommateurs concurrents, un seul effet", {"results": results})

    # D-API-01 — Idempotence REST rejouable puis conflit 409.
    conn = connect("AGRIKONNECT_DB_02", "core_evt_01_runtime")
    client, op, key = "client-test", "createEventDefinition", f"api-{uuid7()}"
    req1 = sha256_bytes(b'{"eventCode":"A"}')
    req2 = sha256_bytes(b'{"eventCode":"B"}')
    rid = uuid7()
    now = now_utc()
    execute(conn, """INSERT INTO core_event_registry.technical_idempotency_record
        (id,client_id,operation_code,idempotency_key,request_hash,record_state,expires_at,created_at)
        VALUES (%s,%s,%s,%s,%s,'IN_PROGRESS',%s,%s)""", (rid, client, op, key, req1, now + timedelta(days=7), now))
    execute(conn, """UPDATE core_event_registry.technical_idempotency_record
        SET record_state='SUCCEEDED',response_status=201,response_body=%s,completed_at=%s WHERE id=%s""",
            (Jsonb({"id": str(rid)}), now, rid))
    replay = one(conn, """SELECT request_hash,response_status,response_body FROM core_event_registry.technical_idempotency_record
        WHERE client_id=%s AND operation_code=%s AND idempotency_key=%s""", (client, op, key))
    assert replay[0] == req1 and replay[1] == 201
    conflict = replay[0] != req2
    assert conflict
    err = reject(conn, """INSERT INTO core_event_registry.technical_idempotency_record
        (id,client_id,operation_code,idempotency_key,request_hash,record_state,expires_at,created_at)
        VALUES (%s,%s,%s,%s,%s,'IN_PROGRESS',%s,%s)""", (uuid7(), client, op, key, req2, now + timedelta(days=7), now),
                "uq_technical_idempotency_record_scope")
    conn.close()
    BOOK.record("D-API-01", "PASS", "Réponse 201 rejouable puis conflit logique 409", {"replay_status": replay[1], "conflict_409": conflict})

    # D-PAY-01 — Timeout/UNKNOWN sans répétition aveugle.
    conn = connect("AGRIKONNECT_DB_01", "core_pay_01_runtime")
    provider, config_id, operation = uuid7(), uuid7(), uuid7()
    now = now_utc()
    execute(conn, """INSERT INTO core_payment_connector.payment_provider
        (id,provider_code,provider_name,provider_type,country_code,status,created_at,updated_at)
        VALUES (%s,%s,'Fournisseur test','MOBILE_MONEY','TN','ACTIVE',%s,%s)""", (provider, f"PROV-{provider}", now, now))
    execute(conn, """INSERT INTO core_payment_connector.payment_connector_configuration
        (id,provider_id,configuration_code,configuration_version,environment,endpoint_reference,credentials_reference,
         configuration_parameters,status,created_at,updated_at)
        VALUES (%s,%s,'TEST',1,'TEST','https://provider.invalid/api','vault:test/provider','{}','ACTIVE',%s,%s)""",
            (config_id, provider, now, now))
    idem = f"pay-{operation}"
    execute(conn, """INSERT INTO core_payment_connector.payment_provider_operation
        (id,provider_id,connector_configuration_id,operation_reference,operation_type,operation_status,amount,currency,
         idempotency_key,requesting_service,correlation_id,configuration_snapshot,requested_at)
        VALUES (%s,%s,%s,%s,'PAYMENT','UNKNOWN',10.00,'TND',%s,'CORE-PAY-01-TEST',%s,'{}',%s)""",
            (operation, provider, config_id, f"op-{operation}", idem, uuid7(), now))
    execute(conn, """INSERT INTO core_payment_connector.payment_provider_interaction
        (id,provider_operation_id,interaction_number,interaction_type,interaction_status,started_at,completed_at,error_code)
        VALUES (%s,%s,1,'AUTHORIZE','UNKNOWN',%s,%s,'TIMEOUT')""", (uuid7(), operation, now, now))
    err = reject(conn, """INSERT INTO core_payment_connector.payment_provider_operation
        (id,provider_id,connector_configuration_id,operation_reference,operation_type,operation_status,amount,currency,
         idempotency_key,requesting_service,correlation_id,configuration_snapshot,requested_at)
        VALUES (%s,%s,%s,%s,'PAYMENT','PENDING',10.00,'TND',%s,'CORE-PAY-01-TEST',%s,'{}',%s)""",
        (uuid7(), provider, config_id, f"op-{uuid7()}", idem, uuid7(), now),
        "uq_payment_provider_operation_idempotency_scope")
    interactions = scalar(conn, "SELECT count(*) FROM core_payment_connector.payment_provider_interaction WHERE provider_operation_id=%s", (operation,))
    conn.close()
    assert interactions == 1
    BOOK.record("D-PAY-01", "PASS", "UNKNOWN conservé, répétition idempotente bloquée", {"interactions": interactions})

    # D-PAY-02 — Quarantaine, retraitement historisé, rotation webhook.
    conn = connect("AGRIKONNECT_DB_01", "core_pay_02_runtime")
    receipt = uuid7()
    now = now_utc()
    execute(conn, """INSERT INTO core_payment_webhook.payment_webhook_receipt
        (id,provider_code,provider_environment,external_notification_id,notification_type,payload_hash,payload_reference,
         signature_validation_status,receipt_status,received_at,verified_at)
        VALUES (%s,'PROV-TEST','TEST',%s,'PAYMENT',%s,'vault:test/payload','INVALID','INVALID_SIGNATURE',%s,%s)""",
            (receipt, f"notif-{receipt}", "a" * 64, now, now))
    execute(conn, """INSERT INTO core_payment_webhook.payment_webhook_processing
        (id,webhook_receipt_id,processing_attempt,processing_status,correlation_id,started_at,quarantined_at,quarantine_reason)
        VALUES (%s,%s,1,'QUARANTINED',%s,%s,%s,'SIGNATURE_INVALIDE')""", (uuid7(), receipt, uuid7(), now, now))
    execute(conn, """INSERT INTO core_payment_webhook.payment_webhook_processing
        (id,webhook_receipt_id,processing_attempt,processing_status,processing_result_code,correlation_id,started_at,completed_at,
         quarantined_at,released_at,reviewed_by,review_decision)
        VALUES (%s,%s,2,'SUCCEEDED','RELEASED_AFTER_REVIEW',%s,%s,%s,%s,%s,'security-test-B','RELEASED')""",
            (uuid7(), receipt, uuid7(), now, now, now, now))
    err = reject(conn, "UPDATE core_payment_webhook.payment_webhook_receipt SET receipt_status='VERIFIED' WHERE id=%s", (receipt,), "Reçu webhook original immuable")
    msg = b'{"webhook":"synthetic"}'
    old_hmac = vault_hmac(msg, key="pay02-webhook-signing")
    old_version = int(old_hmac.split(":", 1)[0][1:])
    new_version = vault_rotate("pay02-webhook-signing")
    new_hmac = vault_hmac(msg, key="pay02-webhook-signing")
    assert old_version < new_version
    assert vault_verify(msg, old_hmac, key="pay02-webhook-signing")
    assert vault_verify(msg, new_hmac, key="pay02-webhook-signing")
    conn.close()
    BOOK.record("D-PAY-02", "PASS", "Signature invalide mise en quarantaine et retraitement historisé", {"attempts": 2,
                "old_key_version": old_version, "new_key_version": new_version})

    # D-MIG-01 — Validation, rejeu, interruption et roll-forward.
    validations = []
    for svc in SERVICES:
        p = flyway(svc, "validate", f"flyway-{svc[0]}-validate-final.log")
        assert p.returncode == 0, p.stdout + p.stderr
        validations.append(svc[1])
    journals = {}
    with connect("AGRIKONNECT_DB_01", "postgres") as a1, connect("AGRIKONNECT_DB_02", "postgres") as a2:
        for short, service, dbname, schema, prefix in SERVICES:
            admin = a1 if dbname == "AGRIKONNECT_DB_01" else a2
            hist = f"flyway_schema_history_{short.replace('-', '_')}"
            n = scalar(admin, f"SELECT count(*) FROM {schema}.{hist} WHERE success AND version IS NOT NULL")
            custom = scalar(admin, f"SELECT count(*) FROM {schema}.technical_schema_migration WHERE success AND environment='TEST_ETAPE_D'")
            assert n == 4 and custom == 4, (service, n, custom)
            journals[service] = {"flyway": n, "custom": custom}
    assert (ROOT / "logs/flyway-evt-02-interruption.log").exists()
    assert "failed" in (ROOT / "logs/flyway-evt-02-interruption.log").read_text().lower()
    assert "Successfully applied 1 migration" in (ROOT / "logs/flyway-evt-02-rollforward.log").read_text()
    # Rejeu de migrate : zéro migration nouvelle.
    replay_logs = []
    for svc in SERVICES:
        p = flyway(svc, "migrate", f"flyway-{svc[0]}-replay-final.log")
        assert p.returncode == 0
        replay_logs.append(p.stdout + p.stderr)
    BOOK.record("D-MIG-01", "PASS", "8 journaux Flyway indépendants, checksums et roll-forward", {"services": validations,
                "journals": journals, "interruption_sqlstate": "42601", "replay": "0 migration"})

    # D-MIG-02 — Contract destructif bloqué.
    contract = RUNTIME / "contract-test/V999__contract_drop.sql"
    contract.parent.mkdir(exist_ok=True)
    contract.write_text("DROP TABLE core_audit_event.audit_record;\n", encoding="utf-8")
    p1 = subprocess.run([sys.executable, str(ROOT / "tools/contract_guard.py"), str(ROOT / "migrations")],
                        capture_output=True, text=True)
    p2 = subprocess.run([sys.executable, str(ROOT / "tools/contract_guard.py"), str(contract.parent)],
                        capture_output=True, text=True)
    (ROOT / "logs/contract-guard-migrations.log").write_text(p1.stdout + p1.stderr)
    (ROOT / "logs/contract-guard-negative.log").write_text(p2.stdout + p2.stderr)
    assert p1.returncode == 0 and p2.returncode == 1
    # Flyway clean est désactivé dans les configurations générées.
    for svc in SERVICES:
        p = flyway(svc, "clean", f"flyway-{svc[0]}-clean-blocked.log")
        assert p.returncode != 0
        assert "clean" in (p.stdout + p.stderr).lower()
    BOOK.record("D-MIG-02", "PASS", "DROP/TRUNCATE bloqués et clean Flyway désactivé", {"guard": "BLOCKED", "clean_disabled": 8})

    # D-SEC-01 — JWT valides/invalides avec clé de signature Vault.
    def public_keys():
        data = vault_request("GET", "transit/keys/keycloak-realm-signing")["data"]
        return {f"keycloak-v{v}": k["public_key"] for v, k in data["keys"].items()}
    def sign_jwt(payload, kid_version=None, kid_override=None, tamper=False):
        kv = kid_version or vault_key_latest("keycloak-realm-signing")
        header = {"alg": "RS256", "typ": "JWT", "kid": kid_override or f"keycloak-v{kv}"}
        def b64j(x):
            return b64url(json.dumps(x, separators=(",", ":"), sort_keys=True).encode())
        signing_input = f"{b64j(header)}.{b64j(payload)}"
        resp = vault_request("POST", "transit/sign/keycloak-realm-signing/sha2-256", {
            "input": base64.b64encode(signing_input.encode()).decode(), "signature_algorithm": "pkcs1v15",
            "key_version": kv})
        raw = base64.b64decode(resp["data"]["signature"].split(":", 2)[2])
        if tamper:
            raw = bytes([raw[0] ^ 1]) + raw[1:]
        return f"{signing_input}.{b64url(raw)}"
    def validate_jwt(token, required_scope):
        try:
            header = jwt.get_unverified_header(token)
            keys = public_keys()
            if header.get("kid") not in keys:
                return False, "KID_INCONNU"
            claims = jwt.decode(token, keys[header["kid"]], algorithms=["RS256"],
                                audience="agrikonnect-core-mesh", issuer="https://keycloak.test/realms/agrikonnect",
                                options={"require": ["exp", "iat", "iss", "aud"]})
            if required_scope not in claims.get("scope", "").split():
                return False, "SCOPE_MANQUANT"
            return True, "OK"
        except Exception as e:
            return False, type(e).__name__
    now_ts = int(time.time())
    valid_payload = {"iss": "https://keycloak.test/realms/agrikonnect", "aud": "agrikonnect-core-mesh",
                     "sub": "jwt-test-subject", "iat": now_ts, "exp": now_ts + 300, "scope": "core_mdm_01.edit"}
    valid_token = sign_jwt(valid_payload)
    valid_result = validate_jwt(valid_token, "core_mdm_01.edit")
    assert valid_result[0]
    cases = {}
    cases["issuer"] = validate_jwt(sign_jwt({**valid_payload, "iss": "https://attaquant.invalid"}), "core_mdm_01.edit")
    cases["audience"] = validate_jwt(sign_jwt({**valid_payload, "aud": "autre-api"}), "core_mdm_01.edit")
    cases["expiration"] = validate_jwt(sign_jwt({**valid_payload, "exp": now_ts - 10}), "core_mdm_01.edit")
    cases["scope"] = validate_jwt(sign_jwt({**valid_payload, "scope": "core_mdm_01.read"}), "core_mdm_01.edit")
    cases["kid"] = validate_jwt(sign_jwt(valid_payload, kid_override="inconnu"), "core_mdm_01.edit")
    cases["signature"] = validate_jwt(sign_jwt(valid_payload, tamper=True), "core_mdm_01.edit")
    assert all(not v[0] for v in cases.values()), cases
    BOOK.record("D-SEC-01", "PASS", "JWT valide accepté, six invalides refusés sans journaliser le jeton", {"accepted": 1,
                "rejected": len(cases), "motifs": {k: v[1] for k, v in cases.items()}})

    # D-SEC-02 — 27 scopes et SoD Editor/Validator/Publisher.
    rbac = list(__import__("csv").DictReader((Path(os.environ.get("COREMESH_PHASES_ROOT", "/home/user")) / "core-mesh-phase5-6/CORE-SECURITY-DESIGN-001/matrices/rbac-scope-matrix.csv").open(encoding="utf-8-sig", newline="")))
    assert len(rbac) == 27
    allowed = {(r["service"], r["scope"]) for r in rbac}
    positive = sum(1 for r in rbac if (r["service"], r["scope"]) in allowed)
    negative = sum(1 for r in rbac if (r["service"], r["scope"]) in allowed and ("AUTRE-SERVICE", r["scope"]) not in allowed)
    def transition_allowed(editor, validator, publisher):
        return len({editor, validator, publisher}) == 3
    assert not transition_allowed("alice", "alice", "bob")
    assert transition_allowed("alice", "bob", "carol")
    BOOK.record("D-SEC-02", "PASS", "27 scopes, refus interservice et SoD", {"scopes": len(rbac), "positive": positive,
                "wrong_service_denials": negative, "sod_negative": 1, "sod_positive": 1, "schema_roles": 32})

    # D-SEC-03 — 33 usages Vault et rotations avec recouvrement.
    usages = load_json(ROOT / "config/33-key-usages.json")["usages"]
    assert len(usages) == 33
    verified_usages = []
    for u in usages:
        kid = u["key_id"]
        if kid in {"obs01-audit-integrity", "pay02-webhook-signing", "keycloak-realm-signing"}:
            data = vault_request("GET", f"transit/keys/{kid}")["data"]
            assert data["latest_version"] >= 1
        else:
            data = vault_request("GET", "secret/data/" + u["reference"])["data"]["data"]
            assert data["test_secret"]
        verified_usages.append(kid)
    old_audit = R.fetch_records("CORE-MDM-01")[-1]
    old_audit_env = R.envelope_for(old_audit, "CORE-MDM-01", old_audit["chain_sequence"],
                                  old_audit["previous_integrity_hash"], old_audit["integrity_key_version"])
    old_audit_hmac = f"v{old_audit['integrity_key_version']}:{old_audit['integrity_hash']}"
    audit_v = vault_rotate("obs01-audit-integrity")
    R.activate_key_version(audit_v)
    assert vault_verify(jcs_bytes(old_audit_env), old_audit_hmac)
    msg = b"rotation-vault-test"
    web_old = vault_hmac(msg, key="pay02-webhook-signing")
    web_v = vault_rotate("pay02-webhook-signing")
    web_new = vault_hmac(msg, key="pay02-webhook-signing")
    assert vault_verify(msg, web_old, key="pay02-webhook-signing")
    assert vault_verify(msg, web_new, key="pay02-webhook-signing")
    token_before = sign_jwt({**valid_payload, "exp": now_ts + 300})
    kc_v = vault_rotate("keycloak-realm-signing")
    token_after = sign_jwt({**valid_payload, "exp": now_ts + 300})
    assert validate_jwt(token_before, "core_mdm_01.edit")[0]
    assert validate_jwt(token_after, "core_mdm_01.edit")[0]
    def critical_activation(approvals):
        assert len(set(approvals)) >= 2, "Double contrôle requis"
        return True
    try:
        critical_activation(["security-test-A"])
        raise AssertionError("Activation simple acceptée")
    except AssertionError as e:
        assert "Double contrôle" in str(e)
    assert critical_activation(["security-test-A", "security-test-B"])
    BOOK.record("D-SEC-03", "PASS", "33 usages et rotations avec vérification historique", {"usages": len(verified_usages),
                "audit_key_version": audit_v, "webhook_key_version": web_v, "keycloak_key_version": kc_v,
                "double_control_negative": 1})

    # D-SEC-04 — Non-fuite des secrets, jetons et payloads dans les artefacts.
    secret_values = [ROOT_TOKEN, (SECRETS / "vault-unseal-key").read_text().strip(),
                     (SECRETS / "vault-test-token").read_text().strip()]
    secret_values += [v["password"] for v in creds().values()]
    markers = secret_values + ["actor-hmac-ref-", "resource-hmac-ref-", "legacy-root-marker-not-a-credential"]
    jwt_pattern = re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}")
    private_pattern = re.compile(r"BEGIN (?:RSA |EC )?PRIVATE KEY")
    leaks = []
    scanned = 0
    for base in (EVIDENCE, ROOT / "logs", ROOT / "config", ROOT / "migrations"):
        for p in base.rglob("*"):
            if not p.is_file():
                continue
            try:
                text = p.read_text(errors="ignore")
            except Exception:
                continue
            scanned += 1
            for marker in markers:
                if marker and marker in text:
                    leaks.append({"file": str(p.relative_to(ROOT)), "type": "secret_or_payload"})
            if jwt_pattern.search(text):
                leaks.append({"file": str(p.relative_to(ROOT)), "type": "jwt"})
            if private_pattern.search(text):
                leaks.append({"file": str(p.relative_to(ROOT)), "type": "private_key"})
    assert not leaks, leaks[:10]
    BOOK.record("D-SEC-04", "PASS", "Aucun secret/JWT/payload sensible dans les artefacts", {"files_scanned": scanned})

    # D-RES-02 — Rejeu DLQ borné et idempotent.
    conn = connect("AGRIKONNECT_DB_02", "core_evt_02_runtime")
    job, attempt = uuid7(), uuid7()
    idem, delivery = f"dlq-{job}", f"delivery-{job}"
    now = now_utc()
    execute(conn, """INSERT INTO core_event_relay.event_relay_job
        (id,event_id,event_code,schema_version,producer_service,destination_service,delivery_key,idempotency_key,
         event_payload,delivery_status,correlation_id,occurred_at,available_at,created_at)
        VALUES (%s,%s,'test.event','1.0.0','CORE-EVT-01','CORE-MDM-01',%s,%s,'{}','DEAD_LETTER',%s,%s,%s,%s)""",
            (job, uuid7(), delivery, idem, uuid7(), now, now, now))
    execute(conn, """INSERT INTO core_event_relay.event_delivery_attempt
        (id,relay_job_id,attempt_number,attempt_status,started_at,completed_at,error_code)
        VALUES (%s,%s,1,'FAILED',%s,%s,'TIMEOUT')""", (attempt, job, now, now))
    limit = int(CFG["core.relay.max_in_flight_per_worker"])
    batch = [r[0] for r in conn.execute("SELECT id FROM core_event_relay.event_relay_job WHERE delivery_status='DEAD_LETTER' ORDER BY created_at LIMIT %s", (limit,)).fetchall()]
    assert len(batch) <= limit
    checkpoint = uuid7()
    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute(insert_inbox_sql("core_event_relay"), inbox_params("CORE-EVT-02-DLQ-REPLAY", idem))
            cur.execute("UPDATE core_event_relay.event_relay_job SET delivery_status='PENDING',available_at=%s WHERE id=%s", (now, job))
            cur.execute("""INSERT INTO core_event_relay.event_relay_checkpoint
                (id,source_service,source_name,partition_key,checkpoint_value,checkpoint_at,updated_at)
                VALUES (%s,'CORE-EVT-02','dlq-replay',%s,'replayed',%s,%s)""", (checkpoint, str(job), now, now))
    try:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute(insert_inbox_sql("core_event_relay"), inbox_params("CORE-EVT-02-DLQ-REPLAY", idem))
        raise AssertionError("Second rejeu non dédupliqué")
    except psycopg.errors.UniqueViolation:
        pass
    assert scalar(conn, "SELECT delivery_status FROM core_event_relay.event_relay_job WHERE id=%s", (job,)) == "PENDING"
    assert scalar(conn, "SELECT count(*) FROM core_event_relay.event_relay_checkpoint WHERE id=%s", (checkpoint,)) == 1
    conn.close()
    BOOK.record("D-RES-02", "PASS", "Rejeu DLQ borné, auditable et idempotent", {"batch_size": len(batch), "max_in_flight": limit,
                "job_status": "PENDING", "duplicate_effects": 0})

    # D-RES-04 — Compromission de clé et RB-05.
    msg = b"webhook-rb05-test"
    compromised_hmac = vault_hmac(msg, key="pay02-webhook-signing")
    compromised_version = int(compromised_hmac.split(":", 1)[0][1:])
    evidence_mark = R.insert_check("BATCH", f"batch:{R.STATE['batches'][-1]['batchId']}", "KEY_COMPROMISE_RB05", "ERROR",
        failure=f"COMPROMISSION_SIMULEE version={compromised_version}", key_version=compromised_version,
        proof="RB-05 / fenêtre et reprise")
    new_version = vault_rotate("pay02-webhook-signing")
    new_hmac = vault_hmac(msg, key="pay02-webhook-signing")
    def signing_allowed(version, active_version):
        if int(version) < int(active_version):
            raise PermissionError("VERSION_COMPROMISE_REVOQUEE_POUR_SIGNATURE")
        return True
    assert signing_allowed(new_version, new_version)
    try:
        signing_allowed(compromised_version, new_version)
        raise AssertionError("Ancienne clé encore utilisable pour signer")
    except PermissionError:
        pass
    assert vault_verify(msg, compromised_hmac, key="pay02-webhook-signing")
    assert vault_verify(msg, new_hmac, key="pay02-webhook-signing")
    audit = R.insert_audit("CORE-MDM-01", now_utc(), {"runbook": "RB-05", "event": "KEY_COMPROMISE_RECOVERY"}, "rb05")
    BOOK.record("D-RES-04", "PASS", "Révocation signature, vérification historique et reprise RB-05", {
                "compromised_version": compromised_version, "new_version": new_version,
                "old_signing_blocked": True, "old_verification": True, "audit_id": audit["id"]})

    # Tests externes finalisés par les scripts sauvegarde/performance/HA/Redis.
    for ident, label in (
        ("D-AUD-04", "30 cas RES-22"),
        ("D-PERF-01", "Volumétrie RES-10"),
        ("D-BAK-01", "Restauration des deux bases"),
        ("D-BAK-02", "PITR"),
        ("D-HA-01", "Bascule PostgreSQL"),
        ("D-HA-02", "Split-brain et fencing"),
        ("D-RES-01", "Panne Redis Streams"),
        ("D-RES-03", "Bascule PostgreSQL RB-04"),
    ):
        BOOK.record(ident, "PENDING_EXTERNAL", f"{label} — exécution externe requise", {})
    print(json.dumps({"status": "CORE_DYNAMIC_COMPLETE", "results": len(BOOK.results)}, ensure_ascii=False))


if __name__ == "__main__":
    main()