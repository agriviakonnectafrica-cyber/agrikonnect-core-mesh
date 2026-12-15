# -*- coding: utf-8 -*-
"""Utilitaires de test dynamique Étape D — aucun code applicatif de production."""
from pathlib import Path
from datetime import datetime, timezone
import base64, hashlib, json, os, secrets, time, uuid
import psycopg
import rfc8785

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / "runtime"
EVIDENCE = ROOT / "evidence"
SECRETS = RUNTIME / "secrets"
DB_HOST = "127.0.0.1"
DB_PORT = 55432
VAULT_ADDR = "http://127.0.0.1:8200"

SERVICES = [
    ("obs-01", "CORE-OBS-01", "AGRIKONNECT_DB_01", "core_audit_event", "core_obs_01"),
    ("mdm-01", "CORE-MDM-01", "AGRIKONNECT_DB_01", "core_reference_data", "core_mdm_01"),
    ("mdm-02", "CORE-MDM-02", "AGRIKONNECT_DB_01", "core_identifier_mapping", "core_mdm_02"),
    ("evt-01", "CORE-EVT-01", "AGRIKONNECT_DB_02", "core_event_registry", "core_evt_01"),
    ("evt-02", "CORE-EVT-02", "AGRIKONNECT_DB_02", "core_event_relay", "core_evt_02"),
    ("pay-01", "CORE-PAY-01", "AGRIKONNECT_DB_01", "core_payment_connector", "core_pay_01"),
    ("pay-02", "CORE-PAY-02", "AGRIKONNECT_DB_01", "core_payment_webhook", "core_pay_02"),
    ("int-01", "CORE-INT-01", "AGRIKONNECT_DB_02", "core_external_integration", "core_int_01"),
]
SCHEMA_BY_SERVICE = {s[1]: s[3] for s in SERVICES}
DB_BY_SERVICE = {s[1]: s[2] for s in SERVICES}
PREFIX_BY_SERVICE = {s[1]: s[4] for s in SERVICES}


def now_utc():
    return datetime.now(timezone.utc)


def iso6(dt):
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def parse_dt(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def uuid7():
    ms = int(time.time() * 1000)
    rand = secrets.randbits(74)
    value = (ms & ((1 << 48) - 1)) << 80
    value |= 0x7 << 76
    value |= ((rand >> 62) & 0xFFF) << 64
    value |= 0x8 << 60
    value |= rand & ((1 << 60) - 1)
    return str(uuid.UUID(int=value))


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha256_file(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for b in iter(lambda: f.read(1024 * 1024), b""):
            h.update(b)
    return h.hexdigest()


def b64url(raw):
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def b64url_decode(value):
    return base64.urlsafe_b64decode(value + "=" * ((4 - len(value) % 4) % 4))


def load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def config():
    cfg = load_json(ROOT / "config/81-parameters.json")
    return {p["key"]: p["value"] for p in cfg["parameters"]}


def creds():
    return load_json(SECRETS / "db-credentials.json")


def vault_token(independent=False):
    if independent and (SECRETS / "vault-independent-token").exists():
        return (SECRETS / "vault-independent-token").read_text().strip()
    return (SECRETS / "vault-test-token").read_text().strip()


def vault_request(method, path, payload=None, token=None, timeout=15):
    import urllib.request, urllib.error
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(VAULT_ADDR + "/v1/" + path, data=data, method=method,
                                 headers={"X-Vault-Token": token or vault_token(), "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
        return json.loads(raw) if raw else {}


def vault_config_check():
    data = vault_request("GET", "secret/data/agrikonnect/test/core-mesh/config")["data"]["data"]
    expected = config()
    assert len(expected) == 81
    assert set(data) == set(expected), (set(expected) - set(data), set(data) - set(expected))
    mismatches = [k for k in expected if str(data[k]) != str(expected[k])]
    assert not mismatches, mismatches
    return {"count": len(expected), "status": "VERIFIED", "source": "Vault KV v2"}


def vault_hmac(message, key="obs01-audit-integrity", version=None, independent=False):
    payload = {"input": base64.b64encode(message).decode(), "algorithm": "sha2-256"}
    if version is not None:
        payload["key_version"] = int(version)
    result = vault_request("POST", f"transit/hmac/{key}", payload, token=vault_token(independent))
    value = result["data"]["hmac"]
    _, v, raw = value.split(":", 2)
    return f"{v}:" + b64url(base64.b64decode(raw))


def vault_verify(message, stored, key="obs01-audit-integrity", independent=False):
    version, encoded = stored.split(":", 1)
    vault_hmac_value = f"vault:v{int(version[1:])}:" + base64.b64encode(b64url_decode(encoded)).decode()
    payload = {"input": base64.b64encode(message).decode(), "algorithm": "sha2-256", "hmac": vault_hmac_value}
    return bool(vault_request("POST", f"transit/verify/{key}", payload, token=vault_token(independent))["data"]["valid"])


def vault_rotate(key):
    vault_request("POST", f"transit/keys/{key}/rotate", {})
    return int(vault_request("GET", f"transit/keys/{key}")["data"]["latest_version"])


def vault_key_latest(key):
    return int(vault_request("GET", f"transit/keys/{key}")["data"]["latest_version"])


def connect(db="AGRIKONNECT_DB_01", role="postgres", autocommit=False, application_name="etape-d-test"):
    c = creds()
    if role == "postgres":
        return psycopg.connect(host=str(RUNTIME / "pg-primary-socket"), port=DB_PORT, dbname=db,
                               user="postgres", autocommit=autocommit, application_name=application_name)
    return psycopg.connect(host=DB_HOST, port=DB_PORT, dbname=db, user=role,
                           password=c[role]["password"], autocommit=autocommit,
                           application_name=application_name)


def jcs_bytes(value):
    return rfc8785.dumps(value)


def jcs_text(value):
    return jcs_bytes(value).decode("utf-8")


def assert_nfc(value, path="record"):
    import unicodedata
    if isinstance(value, str):
        assert unicodedata.is_normalized("NFC", value), f"Texte non NFC : {path}"
    elif isinstance(value, list):
        for i, v in enumerate(value):
            assert_nfc(v, f"{path}[{i}]")
    elif isinstance(value, dict):
        for k, v in value.items():
            assert_nfc(k, f"{path}.<key>")
            assert_nfc(v, f"{path}.{k}")


class ResultBook:
    def __init__(self, name):
        self.name = name
        self.path = EVIDENCE / name
        self.results = []
        self.started_at = iso6(now_utc())

    def record(self, ident, status, summary, details=None, started=None, evidence=None):
        item = {
            "id": ident, "status": status, "summary": summary,
            "started_at": started or self.started_at, "finished_at": iso6(now_utc()),
            "details": details or {}, "evidence": evidence or []
        }
        self.results = [r for r in self.results if r["id"] != ident]
        self.results.append(item)
        self.results.sort(key=lambda r: r["id"])
        self.flush()
        print(f"[{status}] {ident} — {summary}", flush=True)
        return item

    def flush(self):
        EVIDENCE.mkdir(exist_ok=True)
        counts = {}
        for r in self.results:
            counts[r["status"]] = counts.get(r["status"], 0) + 1
        self.path.write_text(json.dumps({
            "reference": self.name, "started_at": self.started_at, "updated_at": iso6(now_utc()),
            "counts": counts, "results": self.results
        }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def expect_sql_error(conn, sql, params=(), contains=None):
    try:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute(sql, params)
    except psycopg.Error as e:
        conn.rollback()
        text = str(e)
        if contains:
            assert contains.lower() in text.lower(), (contains, text)
        return {"sqlstate": e.sqlstate, "message": text.splitlines()[0][:240]}
    raise AssertionError("Erreur SQL attendue non survenue")


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path