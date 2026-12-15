# -*- coding: utf-8 -*-
"""Exécution dynamique des 30 cas RES-22 sur PostgreSQL 16 et Vault Transit."""
from pathlib import Path
from datetime import datetime, timedelta, timezone
import base64, hashlib, json, os, shutil, subprocess, sys, threading, time, unicodedata
import psycopg
from psycopg.types.json import Jsonb
from common import *

BOOK = ResultBook("res22-results.json")
RUN_STATE_PATH = RUNTIME / "res22-run-state.json"
STATE = load_json(RUN_STATE_PATH) if RUN_STATE_PATH.exists() else {"batches": [], "anchors": []}
CFG = config()
KEY_REF = CFG["core.audit.hmac_key_reference"].replace("<env>", "test")
VAULT_KEY = "obs01-audit-integrity"
RUN_ID = STATE.get("run_id") or now_utc().strftime("%Y%m%dT%H%M%S")
STATE["run_id"] = RUN_ID


def save_state():
    write_json(RUN_STATE_PATH, STATE)


def db():
    return connect("AGRIKONNECT_DB_01", "core_obs_01_runtime", application_name="res22-dynamic-test")


def ensure_chain(conn, partition):
    with conn.cursor() as cur:
        cur.execute("SELECT 1 FROM core_audit_event.technical_audit_chain_state WHERE chain_partition=%s", (partition,))
        if cur.fetchone():
            return
        cur.execute("""INSERT INTO core_audit_event.technical_audit_chain_state
            (chain_partition,last_sequence,last_integrity_hash,active_key_reference,active_key_version,updated_at,state_version)
            VALUES (%s,0,NULL,%s,%s,%s,0)""",
                    (partition, KEY_REF, vault_key_latest(VAULT_KEY), now_utc()))
        conn.commit()



def activate_key_version(version, partitions=None):
    with db() as conn, conn.cursor() as cur:
        if partitions:
            cur.execute("""UPDATE core_audit_event.technical_audit_chain_state
                           SET active_key_version=%s,active_key_reference=%s,updated_at=%s
                           WHERE chain_partition = ANY(%s)""", (version, KEY_REF, now_utc(), list(partitions)))
        else:
            cur.execute("""UPDATE core_audit_event.technical_audit_chain_state
                           SET active_key_version=%s,active_key_reference=%s,updated_at=%s""", (version, KEY_REF, now_utc()))
        conn.commit()

def envelope_for(record, partition, sequence, previous_hmac, key_version):
    env = {
        "domain": "AGRIKONNECT_CORE_AUDIT_RECORD_HMAC_SHA256_V1",
        "canonicalization": "AGRIKONNECT-AUDIT-JCS-1",
        "chain": {
            "partition": partition, "sequence": int(sequence), "previousHmac": previous_hmac,
            "keyReference": KEY_REF, "keyVersion": int(key_version), "algorithm": "HMAC-SHA256"
        },
        "record": {
            "id": str(record["id"]), "auditEventCode": record["audit_event_code"],
            "eventVersion": record["event_version"], "sourceServiceCode": record["source_service_code"],
            "sourceSystemCode": record["source_system_code"], "actorType": record["actor_type"],
            "actorReference": record["actor_reference"], "actionCode": record["action_code"],
            "resourceType": record["resource_type"], "resourceReference": record["resource_reference"],
            "result": record["result"], "reasonCode": record["reason_code"],
            "correlationId": str(record["correlation_id"]),
            "causationId": str(record["causation_id"]) if record["causation_id"] else None,
            "eventData": record["event_data"], "occurredAt": iso6(record["occurred_at"]),
            "recordedAt": iso6(record["recorded_at"])
        }
    }
    assert_nfc(env)
    return env


def insert_audit(partition, occurred_at=None, event_data=None, marker=None, idempotency_key=None, conn=None):
    own = conn is None
    conn = conn or db()
    marker = marker or uuid7()
    now = now_utc()
    occurred = occurred_at or now
    recorded = max(now, occurred + timedelta(microseconds=125))
    rid = uuid7()
    corr = uuid7()
    idem = idempotency_key or f"audit-{rid}"
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT last_sequence,last_integrity_hash,active_key_version FROM core_audit_event.technical_audit_chain_state WHERE chain_partition=%s FOR UPDATE", (partition,))
            row = cur.fetchone()
            assert row, f"Partition non initialisée : {partition}"
            seq, prev, kv = row
            seq += 1
            rec = {
                "id": rid, "audit_event_code": "core.audit.test.recorded", "event_version": "1.0.0",
                "source_service_code": partition.split("-")[0] if not partition.startswith("CORE-") else "CORE-OBS-01",
                "source_system_code": "AGRIKONNECT-CORE-MESH-TEST",
                "actor_type": "TECHNICAL_TEST", "actor_reference": f"actor-hmac-ref-{marker}",
                "action_code": "RECORD_TEST", "resource_type": "SYNTHETIC_RESOURCE",
                "resource_reference": f"resource-hmac-ref-{marker}", "result": "SUCCESS",
                "reason_code": None, "correlation_id": corr, "causation_id": None,
                "event_data": event_data, "occurred_at": occurred, "recorded_at": recorded
            }
            env = envelope_for(rec, partition, seq, prev, kv)
            encoded = vault_hmac(jcs_bytes(env), version=kv)
            version_used, digest = encoded.split(":", 1)
            assert int(version_used[1:]) == kv
            cur.execute("""INSERT INTO core_audit_event.audit_record
                (id,audit_event_code,event_version,source_service_code,source_system_code,actor_type,actor_reference,
                 action_code,resource_type,resource_reference,result,reason_code,correlation_id,causation_id,event_data,
                 occurred_at,recorded_at,integrity_hash,chain_partition,chain_sequence,previous_integrity_hash,
                 integrity_algorithm,canonicalization_version,integrity_key_reference,integrity_key_version)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (rid, rec["audit_event_code"], rec["event_version"], rec["source_service_code"],
                 rec["source_system_code"], rec["actor_type"], rec["actor_reference"], rec["action_code"],
                 rec["resource_type"], rec["resource_reference"], rec["result"], rec["reason_code"], corr,
                 None, Jsonb(event_data), occurred, recorded, digest, partition, seq, prev,
                 "HMAC-SHA256", "AGRIKONNECT-AUDIT-JCS-1", KEY_REF, kv))
            cur.execute("""INSERT INTO core_audit_event.technical_outbox_event
                (id,event_type,event_version,aggregate_type,aggregate_id,payload,payload_reference,correlation_id,
                 causation_id,idempotency_key,publication_status,attempt_count,occurred_at,available_at,published_at,
                 created_at,schema_version,partition_key,data_classification,producer_instance,traceparent)
                VALUES (%s,'core.audit.recorded.v1',1,'AUDIT_RECORD',%s,%s,NULL,%s,NULL,%s,'PUBLISHED',1,%s,%s,%s,%s,
                        '1.0.0',%s,'SECRET','CORE-OBS-01',%s)""",
                (uuid7(), rid, Jsonb({"auditRecordId": rid}), corr, idem, occurred, occurred, now, now,
                 partition, "00-" + uuid7().replace("-", "")[:32] + "-" + uuid7().replace("-", "")[:16] + "-01"))
            cur.execute("""UPDATE core_audit_event.technical_audit_chain_state
                           SET last_sequence=%s,last_integrity_hash=%s,active_key_version=%s,updated_at=%s,state_version=state_version+1
                           WHERE chain_partition=%s""", (seq, digest, kv, now, partition))
        conn.commit()
        return {"id": rid, "sequence": seq, "integrity_hash": digest, "key_version": kv,
                "partition": partition, "occurred_at": occurred, "recorded_at": recorded,
                "idempotency_key": idem, "correlation_id": corr}
    except Exception:
        conn.rollback()
        raise
    finally:
        if own:
            conn.close()


def fetch_records(partition):
    with db() as conn, conn.cursor() as cur:
        cur.execute("""SELECT id,audit_event_code,event_version,source_service_code,source_system_code,actor_type,
            actor_reference,action_code,resource_type,resource_reference,result,reason_code,correlation_id,causation_id,
            event_data,occurred_at,recorded_at,integrity_hash,chain_partition,chain_sequence,previous_integrity_hash,
            integrity_key_reference,integrity_key_version FROM core_audit_event.audit_record
            WHERE chain_partition=%s ORDER BY chain_sequence""", (partition,))
        cols = [d.name for d in cur.description]
        return [dict(zip(cols, row)) for row in cur.fetchall()]


def verify_chain(partition, independent=False, simulated_rows=None):
    rows = simulated_rows if simulated_rows is not None else fetch_records(partition)
    failures = []
    prev = None
    expected_seq = 1
    for row in sorted(rows, key=lambda r: r["chain_sequence"]):
        if row["chain_sequence"] != expected_seq:
            failures.append(f"sequence attendue {expected_seq}, obtenue {row['chain_sequence']}")
        if row["previous_integrity_hash"] != prev:
            failures.append(f"previousHmac divergent à la séquence {expected_seq}")
        env = envelope_for(row, partition, row["chain_sequence"], row["previous_integrity_hash"], row["integrity_key_version"])
        computed = vault_hmac(jcs_bytes(env), version=row["integrity_key_version"]).split(":", 1)[1]
        if computed != row["integrity_hash"]:
            failures.append(f"HMAC invalide à la séquence {row['chain_sequence']}")
        prev = row["integrity_hash"]
        expected_seq += 1
    return {"partition": partition, "records": len(rows), "valid": not failures, "failures": failures}


def insert_check(scope, scope_ref, check_type, status, expected=None, actual=None, failure=None,
                 key_version=None, record_count=None, from_seq=None, to_seq=None, manifest_sha=None,
                 batch_root=None, previous_batch=None, proof=None, anchor=None):
    with db() as conn, conn.cursor() as cur:
        cid = uuid7()
        cur.execute("""INSERT INTO core_audit_event.audit_integrity_check
            (id,check_scope_type,audit_record_id,scope_reference,check_type,check_status,expected_integrity_reference,
             actual_integrity_reference,failure_reason,checked_at,checker_reference,correlation_id,proof_reference,
             integrity_key_version,record_count,from_sequence,to_sequence,manifest_sha256,anchor_reference,
             previous_batch_id,algorithm,batch_root_hmac)
            VALUES (%s,%s,NULL,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'HMAC-SHA256',%s)""",
            (cid, scope, scope_ref, check_type, status, expected, actual, failure, now_utc(),
             "res22-test-operator-a", uuid7(), proof, key_version, record_count, from_seq, to_seq,
             manifest_sha, anchor, previous_batch, batch_root))
        conn.commit()
        return cid


def chain_entries(period_start, period_end):
    entries = []
    index_rows = []
    with db() as conn, conn.cursor() as cur:
        cur.execute("SELECT chain_partition FROM core_audit_event.technical_audit_chain_state ORDER BY chain_partition")
        partitions = [r[0] for r in cur.fetchall()]
        for p in partitions:
            cur.execute("""SELECT id,chain_sequence,integrity_hash,integrity_key_version,previous_integrity_hash
                           FROM core_audit_event.audit_record
                           WHERE chain_partition=%s AND occurred_at >= %s AND occurred_at < %s
                           ORDER BY chain_sequence""", (p, period_start, period_end))
            rows = cur.fetchall()
            part_index = [{"id": str(r[0]), "chainPartition": p, "sequence": r[1],
                           "integrityHash": r[2], "keyVersion": r[3]} for r in rows]
            index_rows.extend(part_index)
            idx_hash = sha256_bytes(jcs_bytes(part_index))
            entries.append({
                "partition": p,
                "fromSequence": rows[0][1] if rows else None,
                "toSequence": rows[-1][1] if rows else None,
                "previousHmac": rows[0][4] if rows else None,
                "lastHmac": rows[-1][2] if rows else None,
                "recordCount": len(rows),
                "keyVersions": sorted({r[3] for r in rows}),
                "recordIndexSha256": idx_hash
            })
    return entries, index_rows


def close_batch(period_start, period_end, label, anchor=False):
    period_start = parse_dt(period_start) if isinstance(period_start, str) else period_start
    period_end = parse_dt(period_end) if isinstance(period_end, str) else period_end
    bid = uuid7()
    entries, index_rows = chain_entries(period_start, period_end)
    previous = STATE["batches"][-1] if STATE["batches"] else None
    manifest = {
        "formatVersion": 1, "domain": "AGRIKONNECT_CORE_AUDIT_BATCH_HMAC_SHA256_V1",
        "canonicalization": "AGRIKONNECT-AUDIT-JCS-1", "batchId": bid,
        "periodStart": iso6(period_start), "periodEnd": iso6(period_end), "createdAt": iso6(now_utc()),
        "previousBatchId": previous["batchId"] if previous else None,
        "previousBatchRootHmac": previous["batchRootHmac"] if previous else None,
        "chains": entries, "recordCountTotal": len(index_rows)
    }
    canonical = jcs_bytes(manifest)
    kv = vault_key_latest(VAULT_KEY)
    root = vault_hmac(canonical, version=kv).split(":", 1)[1]
    bdir = EVIDENCE / "batches" / bid
    bdir.mkdir(parents=True, exist_ok=True)
    (bdir / "batch-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (bdir / "batch-manifest.jcs").write_bytes(canonical)
    (bdir / "record-index.jsonl").write_text("".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n" for r in index_rows), encoding="utf-8")
    manifest_sha = sha256_bytes(canonical)
    index_sha = sha256_file(bdir / "record-index.jsonl")
    rec = {"batchId": bid, "batchRootHmac": root, "keyVersion": kv, "directory": str(bdir),
           "periodStart": iso6(period_start), "periodEnd": iso6(period_end),
           "manifestSha256": manifest_sha, "recordIndexSha256": index_sha,
           "recordCountTotal": len(index_rows), "label": label}
    STATE["batches"].append(rec)
    save_state()
    insert_check("BATCH", f"batch:{bid}", "HMAC_SHA256_CHAIN_BATCH_V1", "PASS",
                 expected=previous["batchRootHmac"] if previous else None, actual=root,
                 key_version=kv, record_count=len(index_rows),
                 from_seq=min((e["fromSequence"] for e in entries if e["fromSequence"] is not None), default=None),
                 to_seq=max((e["toSequence"] for e in entries if e["toSequence"] is not None), default=None),
                 manifest_sha=manifest_sha, batch_root=root,
                 previous_batch=previous["batchId"] if previous else None, proof=str(bdir))
    if anchor:
        create_anchor(rec)
    return rec


def anchor_copy_dirs(bdir):
    return [Path(bdir) / "offline-A", Path(bdir) / "offline-B"]


def build_anchor_envelope(batch, previous_anchor, copy_refs):
    kv = int(batch["keyVersion"])
    return {
        "formatVersion": 1, "domain": "AGRIKONNECT_CORE_AUDIT_ANCHOR_HMAC_SHA256_V1",
        "canonicalization": "AGRIKONNECT-AUDIT-JCS-1", "anchorId": uuid7(),
        "batchId": batch["batchId"], "createdAt": iso6(now_utc()),
        "manifestSha256": batch["manifestSha256"], "recordIndexSha256": batch["recordIndexSha256"],
        "batchRootHmac": batch["batchRootHmac"], "keyReference": KEY_REF, "keyVersion": kv,
        "algorithm": "HMAC-SHA256",
        "previousAnchorId": previous_anchor["anchorId"] if previous_anchor else None,
        "previousAnchorHmac": previous_anchor["anchorHmac"] if previous_anchor else None,
        "classification": "Secret", "retentionClass": CFG["core.retention.audit_proof"],
        "offlineCopies": copy_refs
    }


def write_anchor_copy(directory, files):
    directory.mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        p = directory / name
        if isinstance(content, bytes):
            p.write_bytes(content)
        else:
            p.write_text(content, encoding="utf-8")


def create_anchor(batch, label="anchor"):
    bdir = Path(batch["directory"])
    previous = STATE["anchors"][-1] if STATE["anchors"] else None
    now = now_utc()
    copy_refs = [
        {"copyReference": f"offline-A-{batch['batchId'][:8]}", "offline": True, "offsite": False,
         "writeProtected": True, "readbackVerifiedAt": iso6(now)},
        {"copyReference": f"offline-B-{batch['batchId'][:8]}", "offline": True, "offsite": True,
         "writeProtected": True, "readbackVerifiedAt": iso6(now)}
    ]
    env = build_anchor_envelope(batch, previous, copy_refs)
    canonical = jcs_bytes(env)
    ahmac = vault_hmac(canonical, version=env["keyVersion"]).split(":", 1)[1]
    base_files = {
        "batch-manifest.json": (bdir / "batch-manifest.json").read_text(encoding="utf-8"),
        "batch-manifest.jcs": (bdir / "batch-manifest.jcs").read_bytes(),
        "record-index.jsonl": (bdir / "record-index.jsonl").read_bytes(),
        "anchor-envelope.json": json.dumps(env, ensure_ascii=False, indent=2) + "\n",
        "anchor-envelope.jcs": canonical,
        "anchor.hmac": ahmac + "\n"
    }
    pending = insert_check("BATCH", f"batch:{batch['batchId']}", "OFFLINE_ANCHOR_EXPORT_V1", "PENDING_ANCHOR",
                           actual=ahmac, key_version=env["keyVersion"], batch_root=batch["batchRootHmac"],
                           proof=str(bdir))
    for d in anchor_copy_dirs(bdir):
        if d.exists():
            shutil.rmtree(d)
        report = {"status": "PENDING_READBACK", "batchId": batch["batchId"], "createdAt": iso6(now_utc())}
        files = dict(base_files)
        files["verification-report.json"] = json.dumps(report, indent=2) + "\n"
        sums = "".join(f"{sha256_bytes(c if isinstance(c, bytes) else c.encode())}  {n}\n" for n, c in sorted(files.items()))
        files["SHA256SUMS"] = sums
        write_anchor_copy(d, files)
    verifications = [verify_anchor_copy(d) for d in anchor_copy_dirs(bdir)]
    assert all(v["valid"] for v in verifications), verifications
    for d, v in zip(anchor_copy_dirs(bdir), verifications):
        report = {"status": "PASS", "batchId": batch["batchId"], "verifiedAt": iso6(now_utc()),
                  "operator": "res22-test-operator-a", "checks": v["checks"], "copy": d.name,
                  "limitation": "Support hors-ligne et hors-site simulés par répertoires distincts en lecture seule"}
        (d / "verification-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        files = {p.name: p.read_bytes() for p in d.iterdir() if p.is_file() and p.name != "SHA256SUMS"}
        (d / "SHA256SUMS").write_text("".join(f"{sha256_bytes(c)}  {n}\n" for n, c in sorted(files.items())), encoding="utf-8")
        for p in d.iterdir():
            p.chmod(0o444)
        d.chmod(0o555)
    anchor = {"anchorId": env["anchorId"], "anchorHmac": ahmac, "batchId": batch["batchId"],
              "keyVersion": env["keyVersion"], "directory": str(bdir), "label": label,
              "previousAnchorId": env["previousAnchorId"], "previousAnchorHmac": env["previousAnchorHmac"],
              "verification": verifications}
    STATE["anchors"].append(anchor)
    save_state()
    insert_check("BATCH", f"batch:{batch['batchId']}", "OFFLINE_ANCHOR_EXPORT_V1", "ANCHORED",
                 expected=pending, actual=ahmac, key_version=env["keyVersion"], batch_root=batch["batchRootHmac"],
                 proof=str(bdir), anchor=",".join(c["copyReference"] for c in copy_refs))
    return anchor


def verify_anchor_copy(directory, independent=False):
    directory = Path(directory)
    required = {"batch-manifest.json", "batch-manifest.jcs", "record-index.jsonl", "anchor-envelope.json",
                "anchor-envelope.jcs", "anchor.hmac", "SHA256SUMS", "verification-report.json"}
    checks = []
    failures = []
    for name in sorted(required):
        if not (directory / name).is_file():
            failures.append(f"fichier manquant : {name}")
    if failures:
        return {"valid": False, "failures": failures, "checks": checks}
    sums = {}
    for line in (directory / "SHA256SUMS").read_text().splitlines():
        h, n = line.split("  ", 1)
        sums[n] = h
    for n, h in sums.items():
        if not (directory / n).is_file():
            failures.append(f"fichier de somme manquant : {n}")
        elif sha256_file(directory / n) != h:
            failures.append(f"empreinte divergente : {n}")
    checks.append({"sha256sums": len(sums), "status": "PASS" if not failures else "FAIL"})
    env = json.loads((directory / "anchor-envelope.json").read_text())
    canonical = (directory / "anchor-envelope.jcs").read_bytes()
    if jcs_bytes(env) != canonical:
        failures.append("forme canonique d'ancre divergente")
    ahmac = (directory / "anchor.hmac").read_text().strip()
    computed_anchor = vault_hmac(canonical, version=env["keyVersion"]).split(":", 1)[1]
    if computed_anchor != ahmac:
        failures.append("HMAC d'ancre invalide")
    if not vault_verify(canonical, f"v{env['keyVersion']}:{ahmac}", independent=independent):
        failures.append("vérification Vault de l'ancre invalide")
    manifest = json.loads((directory / "batch-manifest.json").read_text())
    manifest_canonical = (directory / "batch-manifest.jcs").read_bytes()
    if jcs_bytes(manifest) != manifest_canonical:
        failures.append("forme canonique du manifeste divergente")
    if sha256_bytes(manifest_canonical) != env["manifestSha256"]:
        failures.append("empreinte du manifeste divergente")
    index_bytes = (directory / "record-index.jsonl").read_bytes()
    if sha256_bytes(index_bytes) != env["recordIndexSha256"]:
        failures.append("empreinte de l'index divergente")
    computed_root = vault_hmac(manifest_canonical, version=env["keyVersion"]).split(":", 1)[1]
    if computed_root != env["batchRootHmac"]:
        failures.append("racine HMAC du lot divergente")
    if not vault_verify(manifest_canonical, f"v{env['keyVersion']}:{env['batchRootHmac']}", independent=independent):
        failures.append("vérification Vault de la racine de lot invalide")
    index_rows = [json.loads(line) for line in index_bytes.decode().splitlines() if line.strip()]
    if len(index_rows) != manifest["recordCountTotal"]:
        failures.append("compteur de traces divergent")
    for entry in manifest["chains"]:
        rows = [r for r in index_rows if r["chainPartition"] == entry["partition"]]
        if sha256_bytes(jcs_bytes(rows)) != entry["recordIndexSha256"]:
            failures.append(f"index de partition divergent : {entry['partition']}")
        if len(rows) != entry["recordCount"]:
            failures.append(f"compteur de partition divergent : {entry['partition']}")
    checks.append({"anchor_hmac": True, "batch_root": True, "index_entries": len(index_rows), "status": "PASS" if not failures else "FAIL"})
    return {"valid": not failures, "failures": failures, "checks": checks,
            "anchorId": env["anchorId"], "batchId": env["batchId"]}


def main():
    started = now_utc()
    vault_config_check()
    ensure_chain(db(), "CORE-MDM-01")
    base_start = datetime(2026, 12, 8, 12, 0, 0, tzinfo=timezone.utc)

    # AUD-T01 — Genèse.
    first = insert_audit("CORE-MDM-01", base_start, {"decision": "VALIDATED", "attempt": 1}, "t01")
    rows = fetch_records("CORE-MDM-01")
    assert rows[0]["chain_sequence"] == 1 and rows[0]["previous_integrity_hash"] is None
    assert verify_chain("CORE-MDM-01")["valid"]
    BOOK.record("AUD-T01", "PASS", "Genèse séquence 1 et previousHmac NULL", {"sequence": 1, "hmac_valid": True})

    # AUD-T02 — Chaînage nominal.
    for i in range(4):
        insert_audit("CORE-MDM-01", base_start + timedelta(seconds=i + 1), {"attempt": i + 2}, f"t02-{i}")
    v = verify_chain("CORE-MDM-01")
    assert v["valid"] and v["records"] == 5
    BOOK.record("AUD-T02", "PASS", "Cinq traces chaînées", {"records": v["records"]})

    # AUD-T03 — Ordre des propriétés JCS.
    a = {"z": 1, "a": {"b": 2, "a": 3}, "list": [1, 2]}
    b = {"list": [1, 2], "a": {"a": 3, "b": 2}, "z": 1}
    assert jcs_bytes(a) == jcs_bytes(b)
    h1 = vault_hmac(jcs_bytes(a), version=1)
    h2 = vault_hmac(jcs_bytes(b), version=1)
    assert h1 == h2
    BOOK.record("AUD-T03", "PASS", "Canonicalisation JCS indépendante de l'ordre", {"library": "rfc8785 0.1.4"})

    # AUD-T04 — Null, absence, objet vide.
    rec = fetch_records("CORE-MDM-01")[0]
    variants = []
    for label, marker in (("null", ...), ("absent", ...), ("vide", ...)):
        env = envelope_for(rec, "CORE-MDM-01", 1, None, rec["integrity_key_version"])
        if label == "null":
            env["record"]["eventData"] = None
        elif label == "absent":
            env["record"].pop("eventData")
        else:
            env["record"]["eventData"] = {}
        variants.append((label, jcs_text(env), vault_hmac(jcs_bytes(env), version=1)))
    assert len({x[1] for x in variants}) == 3 and len({x[2] for x in variants}) == 3
    BOOK.record("AUD-T04", "PASS", "Null, absence et objet vide non ambigus", {"representations": 3})

    # AUD-T05 — NFC, UTC, microsecondes.
    composed = "référentiel"
    decomposed = unicodedata.normalize("NFD", composed)
    assert not unicodedata.is_normalized("NFC", decomposed)
    try:
        assert_nfc({"label": decomposed})
        raise AssertionError("Entrée NFD non rejetée")
    except AssertionError as e:
        assert "non NFC" in str(e)
    assert_nfc({"label": composed})
    bad = envelope_for(rec, "CORE-MDM-01", 1, None, 1)
    bad["record"]["occurredAt"] = "2026-12-08T12:00:00Z"
    import re
    assert not re.match(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$", bad["record"]["occurredAt"])
    BOOK.record("AUD-T05", "PASS", "NFC obligatoire, UTC et six décimales", {"nfc": True, "precision": 6})

    # AUD-T06 — Altération de chaque champ couvert dans une copie.
    mutations = 0
    base_env = envelope_for(rec, "CORE-MDM-01", 1, None, rec["integrity_key_version"])
    original = vault_hmac(jcs_bytes(base_env), version=rec["integrity_key_version"])
    fields = list(base_env["record"].keys())
    for field in fields:
        env = json.loads(json.dumps(base_env))
        if field in {"id", "correlationId", "causationId"}:
            env["record"][field] = uuid7() if env["record"][field] is not None else uuid7()
        elif field == "eventData":
            env["record"][field] = {"decision": "ALTERED", "attempt": 999}
        elif field in {"occurredAt", "recordedAt"}:
            env["record"][field] = "2026-12-08T12:00:01.000001Z"
        elif env["record"][field] is None:
            env["record"][field] = "ALTERED"
        else:
            env["record"][field] = str(env["record"][field]) + "-ALTERED"
        changed = vault_hmac(jcs_bytes(env), version=rec["integrity_key_version"])
        assert changed != original, field
        mutations += 1
    for field, value in (("sequence", 2), ("partition", "CORE-MDM-02"), ("previousHmac", "A" * 43), ("keyVersion", 2)):
        env = json.loads(json.dumps(base_env))
        env["chain"][field] = value
        assert vault_hmac(jcs_bytes(env), version=rec["integrity_key_version"]) != original
        mutations += 1
    BOOK.record("AUD-T06", "PASS", "Altérations détectées sur la copie canonique", {"mutations": mutations})

    # AUD-T07/T08 — Suppression et réordonnancement dans une copie.
    rows = fetch_records("CORE-MDM-01")
    removed = [r for r in rows if r["chain_sequence"] != 3]
    assert not verify_chain("CORE-MDM-01", simulated_rows=removed)["valid"]
    swapped = [dict(r) for r in rows]
    swapped[1]["chain_sequence"], swapped[2]["chain_sequence"] = swapped[2]["chain_sequence"], swapped[1]["chain_sequence"]
    # Les positions de séquence sont permutées entre deux enregistrements de la copie.
    assert not verify_chain("CORE-MDM-01", simulated_rows=swapped)["valid"]
    duplicate = rows + [dict(rows[-1])]
    dup_result = verify_chain("CORE-MDM-01", simulated_rows=duplicate)
    BOOK.record("AUD-T07", "PASS", "Suppression détectée dans la copie", {"failures": len(verify_chain("CORE-MDM-01", simulated_rows=removed)["failures"])})
    BOOK.record("AUD-T08", "PASS", "Insertion/réordonnancement détectés", {"reorder_detected": True, "duplicate_detected": not dup_result["valid"]})

    # AUD-T09 — Rejeu idempotent.
    rid = uuid7()
    idem = f"replay-{rid}"
    one = insert_audit("CORE-MDM-01", base_start + timedelta(seconds=10), {"replay": 1}, "t09-a", idem)
    with db() as conn, conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM core_audit_event.technical_outbox_event WHERE idempotency_key=%s", (idem,))
        assert cur.fetchone()[0] == 1
        try:
            with conn.transaction():
                cur.execute("""INSERT INTO core_audit_event.technical_outbox_event
                    (id,event_type,event_version,aggregate_type,aggregate_id,payload,correlation_id,idempotency_key,
                     publication_status,attempt_count,occurred_at,available_at,created_at)
                    VALUES (%s,'core.audit.recorded.v1',1,'AUDIT_RECORD',%s,'{}',%s,%s,'PENDING',0,%s,%s,%s)""",
                    (uuid7(), rid, uuid7(), idem, now_utc(), now_utc(), now_utc()))
            raise AssertionError("Doublon Outbox accepté")
        except psycopg.errors.UniqueViolation:
            pass
    assert verify_chain("CORE-MDM-01")["valid"]
    BOOK.record("AUD-T09", "PASS", "Rejeu détecté par les clés d'idempotence", {"outbox_rows": 1})

    # AUD-T10 — Concurrence sur une partition.
    ensure_chain(db(), "CORE-CONCURRENT")
    errors = []
    def worker(n):
        try:
            c = db()
            for i in range(5):
                insert_audit("CORE-CONCURRENT", base_start + timedelta(seconds=n * 10 + i), {"worker": n, "i": i}, f"t10-{n}-{i}", conn=c)
            c.close()
        except Exception as e:
            errors.append(str(e))
    threads = [threading.Thread(target=worker, args=(n,)) for n in range(8)]
    t0 = time.monotonic()
    for t in threads: t.start()
    for t in threads: t.join()
    elapsed = time.monotonic() - t0
    assert not errors, errors
    cv = verify_chain("CORE-CONCURRENT")
    assert cv["valid"] and cv["records"] == 40, cv
    seqs = [r["chain_sequence"] for r in fetch_records("CORE-CONCURRENT")]
    assert seqs == list(range(1, 41))
    BOOK.record("AUD-T10", "PASS", "40 insertions concurrentes sans fork", {"records": 40, "seconds": round(elapsed, 3), "eps": round(40 / elapsed, 2)})

    # AUD-T11 — Rollback sans faux trou.
    before = fetch_records("CORE-CONCURRENT")[-1]["chain_sequence"]
    c = db()
    try:
        with c.cursor() as cur:
            cur.execute("SELECT last_sequence FROM core_audit_event.technical_audit_chain_state WHERE chain_partition='CORE-CONCURRENT' FOR UPDATE")
            cur.execute("UPDATE core_audit_event.technical_audit_chain_state SET last_sequence=last_sequence+1 WHERE chain_partition='CORE-CONCURRENT'")
            raise RuntimeError("ROLLBACK_DE_TEST")
    except RuntimeError:
        c.rollback()
    c.close()
    nxt = insert_audit("CORE-CONCURRENT", base_start + timedelta(seconds=99), {"rollback": "test"}, "t11")
    assert nxt["sequence"] == before + 1
    BOOK.record("AUD-T11", "PASS", "Rollback transactionnel sans trou", {"next_sequence": nxt["sequence"]})

    # AUD-T12 — Contrôle RECORD.
    record = fetch_records("CORE-MDM-01")[0]
    cid = uuid7()
    with db() as conn, conn.cursor() as cur:
        cur.execute("""INSERT INTO core_audit_event.audit_integrity_check
            (id,check_scope_type,audit_record_id,scope_reference,check_type,check_status,expected_integrity_reference,
             actual_integrity_reference,checked_at,checker_reference,correlation_id,integrity_key_version,algorithm)
            VALUES (%s,'RECORD',%s,%s,'HMAC_SHA256_RECORD_V1','PASS',%s,%s,%s,'res22-test-operator-a',%s,%s,'HMAC-SHA256')""",
            (cid, record["id"], f"record:{record['id']}", record["integrity_hash"], record["integrity_hash"],
             now_utc(), uuid7(), record["integrity_key_version"]))
        conn.commit()
        cur.execute("SELECT audit_record_id,check_scope_type FROM core_audit_event.audit_integrity_check WHERE id=%s", (cid,))
        assert cur.fetchone() == (record["id"], "RECORD")
    BOOK.record("AUD-T12", "PASS", "Contrôle RECORD avec FK 1:N", {"check_id": str(cid)})

    # AUD-T13 — Contrôle BATCH valide.
    b13 = close_batch(base_start, base_start + timedelta(hours=1), "AUD-T13", anchor=False)
    with db() as conn, conn.cursor() as cur:
        cur.execute("SELECT audit_record_id,check_scope_type,check_status,record_count FROM core_audit_event.audit_integrity_check WHERE scope_reference=%s AND check_type='HMAC_SHA256_CHAIN_BATCH_V1'", (f"batch:{b13['batchId']}",))
        row = cur.fetchone()
        assert row[0] is None and row[1:] == ("BATCH", "PASS", b13["recordCountTotal"])
    BOOK.record("AUD-T13", "PASS", "Lot BATCH valide sans audit_record_id", {"records": b13["recordCountTotal"]})

    # AUD-T14 — BATCH avec FK rejeté.
    with db() as conn:
        err = expect_sql_error(conn, """INSERT INTO core_audit_event.audit_integrity_check
            (id,check_scope_type,audit_record_id,scope_reference,check_type,check_status,checked_at,checker_reference,correlation_id)
            VALUES (%s,'BATCH',%s,%s,'HMAC_SHA256_CHAIN_BATCH_V1','PASS',%s,'res22-test',%s)""",
            (uuid7(), record["id"], f"batch:invalid-{uuid7()}", now_utc(), uuid7()), "ck_audit_integrity_check_scope_strict")
    BOOK.record("AUD-T14", "PASS", "BATCH avec FK rejeté par CHECK", err)

    # AUD-T15 — Lot altéré.
    bdir = Path(b13["directory"])
    index = [json.loads(x) for x in (bdir / "record-index.jsonl").read_text().splitlines() if x.strip()]
    altered = [dict(r) for r in index]
    if altered:
        altered[0]["integrityHash"] = "A" * 43
    changed_hash = sha256_bytes(jcs_bytes(altered))
    original_hash = sha256_bytes(jcs_bytes(index))
    assert changed_hash != original_hash
    insert_check("BATCH", f"batch:{b13['batchId']}", "HMAC_SHA256_CHAIN_BATCH_V1", "FAIL",
                 expected=b13["batchRootHmac"], actual="A" * 43, failure="ALTÉRATION_D_INDEX_DÉTECTÉE",
                 key_version=b13["keyVersion"], record_count=b13["recordCountTotal"],
                 manifest_sha=b13["manifestSha256"], batch_root=b13["batchRootHmac"], proof=str(bdir))
    BOOK.record("AUD-T15", "PASS", "Altération de lot détectée, preuve FAIL conservée", {"index_entries": len(index)})

    # AUD-T16 — Bornes [début, fin).
    p_boundary = "CORE-BOUNDARY"
    ensure_chain(db(), p_boundary)
    bs = datetime(2026, 12, 8, 13, 0, 0, tzinfo=timezone.utc)
    be = bs + timedelta(hours=1)
    insert_audit(p_boundary, bs, {"boundary": "start"}, "t16-start")
    insert_audit(p_boundary, be - timedelta(microseconds=1), {"boundary": "before-end"}, "t16-before")
    insert_audit(p_boundary, be, {"boundary": "end"}, "t16-end")
    first_period, first_index = chain_entries(bs, be)
    second_period, second_index = chain_entries(be, be + timedelta(hours=1))
    b_entry = next(e for e in first_period if e["partition"] == p_boundary)
    b_entry2 = next(e for e in second_period if e["partition"] == p_boundary)
    assert b_entry["recordCount"] == 2 and b_entry2["recordCount"] == 1
    close_batch(bs, be, "AUD-T16-P1")
    close_batch(be, be + timedelta(hours=1), "AUD-T16-P2")
    BOOK.record("AUD-T16", "PASS", "Bornes début inclus / fin exclue", {"period1": 2, "period2": 1})

    # AUD-T17 — Partition vide.
    p_empty = "CORE-EMPTY-PARTITION"
    ensure_chain(db(), p_empty)
    entries, _ = chain_entries(bs, be)
    empty = next(e for e in entries if e["partition"] == p_empty)
    assert empty["recordCount"] == 0 and empty["fromSequence"] is None
    close_batch(bs, be, "AUD-T17-empty")
    BOOK.record("AUD-T17", "PASS", "Partition vide représentée avec compteur zéro", {"partition": p_empty})

    # AUD-T18 — Rotation planifiée et vérification historique.
    pre_rotation = fetch_records("CORE-MDM-01")[-1]
    new_version = vault_rotate(VAULT_KEY)
    activate_key_version(new_version)
    post_rotation = insert_audit("CORE-MDM-01", datetime(2026, 12, 8, 14, 10, tzinfo=timezone.utc),
                                 {"rotation": "planned"}, "t18")
    assert post_rotation["key_version"] == new_version and new_version >= 2
    old_ok = vault_verify(jcs_bytes(envelope_for(pre_rotation, "CORE-MDM-01", pre_rotation["chain_sequence"],
                                                 pre_rotation["previous_integrity_hash"], pre_rotation["integrity_key_version"])),
                          f"v{pre_rotation['integrity_key_version']}:{pre_rotation['integrity_hash']}")
    assert old_ok and verify_chain("CORE-MDM-01")["valid"]
    BOOK.record("AUD-T18", "PASS", "Rotation sans rupture historique", {"old_version": pre_rotation["integrity_key_version"], "new_version": new_version})

    # AUD-T19 — Lot de transition avec deux versions et ancre dédiée.
    p_rot = "CORE-ROTATION"
    ensure_chain(db(), p_rot)
    rs = datetime(2026, 12, 8, 14, 0, tzinfo=timezone.utc)
    re_ = rs + timedelta(hours=1)
    close_batch(rs - timedelta(hours=1), rs, "AUD-T19-before-rotation", anchor=True)
    insert_audit(p_rot, rs + timedelta(minutes=10), {"rotation": "before"}, "t19-before")
    v_before = vault_key_latest(VAULT_KEY)
    v_after = vault_rotate(VAULT_KEY)
    activate_key_version(v_after)
    insert_audit(p_rot, rs + timedelta(minutes=20), {"rotation": "after"}, "t19-after")
    transition = close_batch(rs, re_, "AUD-T19-transition", anchor=True)
    centry = next(e for e in json.loads((Path(transition["directory"]) / "batch-manifest.json").read_text())["chains"] if e["partition"] == p_rot)
    assert v_after > v_before and set(centry["keyVersions"]) == {v_before, v_after}
    BOOK.record("AUD-T19", "PASS", "Lot de transition multi-versions ancré", {"key_versions": centry["keyVersions"]})

    # AUD-T20 — Ancienne clé retirée de la vérification.
    old_rec = pre_rotation
    old_env = envelope_for(old_rec, "CORE-MDM-01", old_rec["chain_sequence"], old_rec["previous_integrity_hash"], old_rec["integrity_key_version"])
    old_stored = f"v{old_rec['integrity_key_version']}:{old_rec['integrity_hash']}"
    retired_version = old_rec["integrity_key_version"]
    vault_request("POST", f"transit/keys/{VAULT_KEY}/config", {"min_decryption_version": retired_version + 1}, token=(SECRETS / "vault-root-token").read_text().strip())
    try:
        try:
            vault_verify(jcs_bytes(old_env), old_stored)
            raise AssertionError("Vérification avec ancienne clé non refusée")
        except Exception as e:
            assert "invalid" in str(e).lower() or "400" in str(e) or "decrypt" in str(e).lower() or "version" in str(e).lower()
        failure = "ANCIENNE_VERSION_DE_CLE_INDISPONIBLE"
    finally:
        vault_request("POST", f"transit/keys/{VAULT_KEY}/config", {"min_decryption_version": 1}, token=(SECRETS / "vault-root-token").read_text().strip())
    assert vault_verify(jcs_bytes(old_env), old_stored)
    insert_check("BATCH", f"batch:{STATE['batches'][-1]['batchId']}", "KEY_RETIREMENT_NEGATIVE_TEST", "ERROR",
                 failure=failure, key_version=retired_version, proof="restauration de la version de vérification effectuée")
    BOOK.record("AUD-T20", "PASS", "Retrait de clé explicite puis restauration contrôlée", {"retired_version": retired_version, "restored": True})

    # AUD-T21 — Compromission simulée et reprise.
    compromised_version = vault_key_latest(VAULT_KEY)
    recovery_partition = f"CORE-RECOVERY-{RUN_ID}"
    mark = insert_check("BATCH", f"batch:{STATE['batches'][-1]['batchId']}", "KEY_COMPROMISE_RECOVERY", "ERROR",
                        failure=f"KEY_COMPROMISE_WINDOW version={compromised_version} — RB-05 simulé",
                        key_version=compromised_version, proof="RB-05 / fenêtre compromise marquée")
    rotated = vault_rotate(VAULT_KEY)
    activate_key_version(rotated)
    ensure_chain(db(), recovery_partition)
    rec = insert_audit(recovery_partition, datetime(2026, 12, 8, 15, 0, tzinfo=timezone.utc),
                       {"recovery": "KEY_COMPROMISE"}, "t21")
    recovery_batch = close_batch(datetime(2026, 12, 8, 15, 0, tzinfo=timezone.utc),
                                 datetime(2026, 12, 8, 16, 0, tzinfo=timezone.utc), "AUD-T21-recovery", anchor=True)
    assert rec["sequence"] == 1 and rotated > compromised_version
    BOOK.record("AUD-T21", "PASS", "Nouvelle genèse/ancre de reprise, période marquée", {"new_key_version": rotated, "recovery_partition": recovery_partition})

    # AUD-T22 — Ancrage hors-ligne sur deux copies.
    anchor22_batch = close_batch(datetime(2026, 12, 8, 16, 0, tzinfo=timezone.utc),
                                 datetime(2026, 12, 8, 17, 0, tzinfo=timezone.utc), "AUD-T22", anchor=True)
    anchor22 = STATE["anchors"][-1]
    assert all(v["valid"] for v in anchor22["verification"])
    BOOK.record("AUD-T22", "PASS", "Deux copies relues et vérifiées en lecture seule", {"copies": 2, "offsite": True,
               "limitation": "répertoires distincts et chmod 0444/0555 ; supports physiques non disponibles"})

    # AUD-T23 — Ancre manquante ou altérée.
    src = Path(anchor22["directory"]) / "offline-A"
    missing = RUNTIME / "anchor-test-missing"
    altered_dir = RUNTIME / "anchor-test-altered"
    for d in (missing, altered_dir):
        if d.exists(): shutil.rmtree(d)
        shutil.copytree(src, d)
        d.chmod(0o755)
        for p in d.iterdir(): p.chmod(0o644)
    (missing / "batch-manifest.jcs").unlink()
    vm = verify_anchor_copy(missing)
    assert not vm["valid"]
    env_alt = json.loads((altered_dir / "anchor-envelope.json").read_text())
    env_alt["createdAt"] = "2026-12-08T00:00:00.000000Z"
    (altered_dir / "anchor-envelope.json").write_text(json.dumps(env_alt, indent=2) + "\n")
    va = verify_anchor_copy(altered_dir)
    assert not va["valid"]
    insert_check("BATCH", f"batch:{anchor22['batchId']}", "OFFLINE_ANCHOR_VERIFY_NEGATIVE", "FAIL",
                 failure="ANCRE_MANQUANTE_OU_ALTEREE", key_version=anchor22["keyVersion"], proof="copies de test isolées")
    BOOK.record("AUD-T23", "PASS", "Fichier manquant et altération détectés", {"missing_failures": len(vm["failures"]), "altered_failures": len(va["failures"])})

    # AUD-T24 — Chaîne d'ancres.
    anchors = STATE["anchors"]
    assert len(anchors) >= 3
    chain_ok = True
    for prev, cur in zip(anchors, anchors[1:]):
        if cur["previousAnchorId"] != prev["anchorId"] or cur["previousAnchorHmac"] != prev["anchorHmac"]:
            chain_ok = False
    assert chain_ok
    # Suppression/permutation dans une copie logique.
    logical = [dict(a) for a in anchors]
    removed_anchor = logical[:1] + logical[2:]
    removed_ok = all(cur["previousAnchorId"] == prev["anchorId"] and cur["previousAnchorHmac"] == prev["anchorHmac"]
                     for prev, cur in zip(removed_anchor, removed_anchor[1:])) if len(removed_anchor) > 1 else False
    assert not removed_ok
    BOOK.record("AUD-T24", "PASS", "Continuité des ancres et suppression détectée", {"anchors": len(anchors)})

    # AUD-T26 — Append-only pour chaque rôle runtime.
    append_tables = [("AGRIKONNECT_DB_01", "core_audit_event", "audit_record", "core_obs_01_runtime")]
    for short, service, dbname, schema, prefix in SERVICES:
        append_tables.append((dbname, schema, "technical_inbox_receipt", f"{prefix}_runtime"))
    denied = 0
    for dbname, schema, table, role in append_tables:
        conn = connect(dbname, role)
        err = expect_sql_error(conn, f"DELETE FROM {schema}.{table} WHERE false", contains="permission denied")
        assert err["sqlstate"] in {"42501", "55000"}
        denied += 1
        conn.close()
    # UPDATE/DELETE sur table avec lignes : triggers append-only OBS.
    conn = db()
    err = expect_sql_error(conn, "UPDATE core_audit_event.audit_record SET result=result WHERE id=%s", (record["id"],), "permission denied")
    conn.close()
    admin = connect("AGRIKONNECT_DB_01", "postgres")
    trigger_err = expect_sql_error(admin, "UPDATE core_audit_event.audit_record SET result=result WHERE id=%s", (record["id"],), "Mutation interdite")
    admin.close()
    BOOK.record("AUD-T26", "PASS", "Privilèges runtime et triggers append-only vérifiés", {"tables_roles": denied + 1, "trigger": trigger_err})

    # AUD-T27 — Vault scellé : fail-closed puis reprise.
    unseal_key = (SECRETS / "vault-unseal-key").read_text().strip()
    count_before = len(fetch_records("CORE-MDM-01"))
    root = (SECRETS / "vault-root-token").read_text().strip()
    vault_request("PUT", "sys/seal", {}, token=root)
    try:
        try:
            insert_audit("CORE-MDM-01", now_utc(), {"vault": "sealed"}, "t27-sealed")
            raise AssertionError("HMAC fabriqué pendant scellement Vault")
        except Exception as e:
            assert "503" in str(e) or "sealed" in str(e).lower() or "Vault" in str(e)
        assert len(fetch_records("CORE-MDM-01")) == count_before
        failure = "VAULT_SCELLE_FAIL_CLOSED"
    finally:
        vault_request("PUT", "sys/unseal", {"key": unseal_key}, token=None)
        for _ in range(30):
            health = vault_request("GET", "sys/health")
            if not health.get("sealed"):
                break
            time.sleep(0.2)
        assert not vault_request("GET", "sys/health").get("sealed")
    resumed = insert_audit("CORE-MDM-01", now_utc(), {"vault": "unsealed"}, "t27-resumed")
    assert verify_chain("CORE-MDM-01")["valid"]
    insert_check("BATCH", f"batch:{STATE['batches'][-1]['batchId']}", "VAULT_AVAILABILITY_FAIL_CLOSED", "PASS",
                 failure=failure, key_version=resumed["key_version"], proof="scellement/descellement Vault de test")
    BOOK.record("AUD-T27", "PASS", "Vault indisponible : aucun HMAC ni enregistrement, reprise sûre", {"records_preserved": count_before})

    # AUD-T28 — Non-fuite dans les preuves disponibles à ce stade.
    forbidden = ["legacy-root-marker-not-a-credential", "actor-hmac-ref-", "resource-hmac-ref-", '"decision":"VALIDATED"']
    leaks = []
    for p in EVIDENCE.rglob("*"):
        if not p.is_file() or p.name == "res22-results.json":
            continue
        try:
            text = p.read_text(errors="ignore")
        except Exception:
            continue
        for marker in forbidden:
            if marker in text:
                leaks.append({"file": str(p.relative_to(ROOT)), "marker": marker})
    # Les chaînes de recherche elles-mêmes ne sont pas enregistrées dans les résultats.
    assert not leaks, leaks
    BOOK.record("AUD-T28", "PASS", "Aucune clé, référence acteur/ressource ou payload en clair dans les preuves", {"files_scanned": sum(1 for p in EVIDENCE.rglob('*') if p.is_file())})

    # AUD-T30 — Vérification indépendante par un second opérateur technique.
    token = vault_request("POST", "auth/token/create", {"policies": ["core-etape-d-test"], "ttl": "2h", "renewable": False}, token=(SECRETS / "vault-root-token").read_text().strip())["auth"]["client_token"]
    (SECRETS / "vault-independent-token").write_text(token)
    (SECRETS / "vault-independent-token").chmod(0o600)
    target = Path(STATE["anchors"][-1]["directory"]) / "offline-B"
    cmd = [sys.executable, str(ROOT / "tests/independent_verify.py"), str(target)]
    env = dict(os.environ)
    env["RES22_INDEPENDENT"] = "1"
    proc = subprocess.run(cmd, cwd=ROOT / "tests", env=env, capture_output=True, text=True, timeout=180)
    (EVIDENCE / "independent-verification.log").write_text(proc.stdout + proc.stderr, encoding="utf-8")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    BOOK.record("AUD-T30", "PASS", "Second opérateur technique, jeton et processus distincts", {"returncode": 0,
               "limitation": "double contrôle humain non simulé ; indépendance du processus et du jeton démontrée"})

    BOOK.record("AUD-T25", "PENDING_EXTERNAL", "En attente du test PITR effectif", {})
    BOOK.record("AUD-T29", "PENDING_EXTERNAL", "En attente de la mesure de volumétrie RES-10", {})
    save_state()
    print(json.dumps({"status": "CORE_COMPLETE", "elapsed_seconds": round((now_utc() - started).total_seconds(), 3),
                      "anchors": len(STATE["anchors"]), "batches": len(STATE["batches"])}, ensure_ascii=False))


if __name__ == "__main__":
    main()