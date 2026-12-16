# -*- coding: utf-8 -*-
"""Provisionnement de test Étape D et génération des migrations (hors production)."""
from pathlib import Path
import csv, hashlib, json, os, secrets, string, urllib.request, urllib.error

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / "runtime"
SECRETS = RUNTIME / "secrets"
VAULT_ADDR = "http://127.0.0.1:8200"
VAULT_TOKEN = os.environ.get("VAULT_TOKEN") or (SECRETS / "vault-root-token").read_text().strip()
# Dossiers des phases de conception (sources d'entrée, HORS dépôt) : racine réglable par
# COREMESH_PHASES_ROOT ; défaut historique /home/user conservé pour rejouer les preuves à l'identique.
PHASES_ROOT = Path(os.environ.get("COREMESH_PHASES_ROOT", "/home/user"))
CATALOG = PHASES_ROOT / "core-mesh-phase7/CORE-PHASE7-CLOSURE-001/03-ARBITRAGES/matrices/config-parameter-catalog.csv"
PHASE2 = PHASES_ROOT / "core-mesh-phase2/CORE-PHYSICAL-DESIGN-001"
SERVICES = [
    # ordre D3/D4 imposé
    ("obs-01", "CORE-OBS-01", "08-core-audit-event", "AGRIKONNECT_DB_01", "core_audit_event", "core_obs_01"),
    ("mdm-01", "CORE-MDM-01", "05-core-reference-data", "AGRIKONNECT_DB_01", "core_reference_data", "core_mdm_01"),
    ("mdm-02", "CORE-MDM-02", "06-core-identifier-mapping", "AGRIKONNECT_DB_01", "core_identifier_mapping", "core_mdm_02"),
    ("evt-01", "CORE-EVT-01", "01-core-event-registry", "AGRIKONNECT_DB_02", "core_event_registry", "core_evt_01"),
    ("evt-02", "CORE-EVT-02", "02-core-event-relay", "AGRIKONNECT_DB_02", "core_event_relay", "core_evt_02"),
    ("pay-01", "CORE-PAY-01", "03-core-payment-connector", "AGRIKONNECT_DB_01", "core_payment_connector", "core_pay_01"),
    ("pay-02", "CORE-PAY-02", "04-core-payment-webhook", "AGRIKONNECT_DB_01", "core_payment_webhook", "core_pay_02"),
    ("int-01", "CORE-INT-01", "07-core-external-integration", "AGRIKONNECT_DB_02", "core_external_integration", "core_int_01"),
]


def vault(method, path, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(VAULT_ADDR + "/v1/" + path, data=data, method=method,
                                 headers={"X-Vault-Token": VAULT_TOKEN, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        raw = r.read()
        return json.loads(raw) if raw else {}


def rand_password(n=32):
    alphabet = string.ascii_letters + string.digits
    return ''.join(secrets.choice(alphabet) for _ in range(n))


def sql_lit(s):
    return "'" + s.replace("'", "''") + "'"


def load_config():
    rows = list(csv.DictReader(CATALOG.open(encoding='utf-8-sig', newline='')))
    assert len(rows) == 81, len(rows)
    entries = []
    for r in rows:
        entries.append({
            "reserve": r["reserve"], "key": r["parameter_key"], "unit": r["unit"],
            "value": r["recommendation"], "externalization": r["externalization"],
            "status": "APPROVED_FOR_TEST"
        })
    cfg = {"reference": "AGRIKONNECT-CORE-ETAPE-D-CONFIG-001", "version": "1.0",
           "status": "APPROVED_FOR_TEST", "parameters": entries}
    (ROOT / "config").mkdir(exist_ok=True)
    (ROOT / "config/81-parameters.json").write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return entries


def provision_vault(entries):
    SECRETS.mkdir(parents=True, exist_ok=True)
    values = {e["key"]: e["value"] for e in entries}
    # KV v2 : configuration de test externe, aucune valeur applicative en dur dans les migrations.
    try:
        vault("POST", "sys/mounts/secret", {"type": "kv", "options": {"version": "2"}})
    except urllib.error.HTTPError as e:
        if e.code != 400:
            raise
    vault("POST", "secret/data/agrikonnect/test/core-mesh/config", {"data": values})
    try:
        vault("POST", "sys/mounts/transit", {"type": "transit"})
    except urllib.error.HTTPError as e:
        if e.code != 400:
            raise
    # Clé non exportable pour les opérations HMAC réelles.
    try:
        vault("POST", "transit/keys/obs01-audit-integrity", {"type": "hmac", "key_size": 32, "derived": False, "exportable": False})
    except urllib.error.HTTPError as e:
        if e.code != 400:
            raise
    try:
        vault("POST", "transit/keys/keycloak-realm-signing", {"type": "rsa-2048", "exportable": False})
    except urllib.error.HTTPError:
        pass
    try:
        vault("POST", "transit/keys/pay02-webhook-signing", {"type": "hmac", "key_size": 32, "exportable": False})
    except urllib.error.HTTPError:
        pass
    # Les 33 usages de clés sont matérialisés comme références de test, sans matière secrète dans les preuves.
    key_rows = list(csv.DictReader((PHASES_ROOT / "core-mesh-phase5-6/CORE-SECURITY-DESIGN-001/matrices/key-classification.csv").open(encoding='utf-8-sig', newline='')))
    assert len(key_rows) == 33, len(key_rows)
    key_usages = []
    for r in key_rows:
        kid = r["key_id"]
        ref = f"agrikonnect/test/key-usages/{kid}"
        if kid not in {"obs01-audit-integrity", "pay02-webhook-signing", "keycloak-realm-signing"}:
            vault("POST", "secret/data/" + ref, {"data": {
                "test_secret": rand_password(40), "classification": r["classification"],
                "usage": r["usage"], "rotation_mode": r["rotation_mode"]
            }})
        key_usages.append({"key_id": kid, "reference": ref, "storage": r["storage"], "rotation_mode": r["rotation_mode"]})
    (ROOT / "config/33-key-usages.json").write_text(json.dumps({"count": len(key_usages), "usages": key_usages}, indent=2) + "\n", encoding="utf-8")
    # Jeton d'exécution limité : lecture config + HMAC/signature/rotation des clés de test.
    policy = '''
path "secret/data/agrikonnect/test/core-mesh/config" { capabilities = ["read"] }
path "secret/data/agrikonnect/test/key-usages/*" { capabilities = ["read"] }
path "transit/hmac/obs01-audit-integrity" { capabilities = ["update"] }
path "transit/hmac/pay02-webhook-signing" { capabilities = ["update"] }
path "transit/sign/keycloak-realm-signing/sha2-256" { capabilities = ["update"] }
path "transit/verify/obs01-audit-integrity" { capabilities = ["update"] }
path "transit/verify/pay02-webhook-signing" { capabilities = ["update"] }
path "transit/keys/obs01-audit-integrity" { capabilities = ["read"] }
path "transit/keys/pay02-webhook-signing" { capabilities = ["read"] }
path "transit/keys/keycloak-realm-signing" { capabilities = ["read"] }
path "transit/keys/obs01-audit-integrity/rotate" { capabilities = ["update"] }
path "transit/keys/pay02-webhook-signing/rotate" { capabilities = ["update"] }
path "transit/keys/keycloak-realm-signing/rotate" { capabilities = ["update"] }
'''
    vault("PUT", "sys/policies/acl/core-etape-d-test", {"policy": policy})
    tok = vault("POST", "auth/token/create", {"policies": ["core-etape-d-test"], "ttl": "24h", "renewable": True})
    (SECRETS / "vault-test-token").write_text(tok["auth"]["client_token"], encoding="utf-8")
    (SECRETS / "vault-test-token").chmod(0o600)


def provision_roles():
    creds = {}
    sql = ["\\set ON_ERROR_STOP on", "BEGIN;"]
    for _, _, _, db, _, prefix in SERVICES:
        sql.append(f"REVOKE ALL ON DATABASE \"{db}\" FROM PUBLIC;")
        sql.append(f"GRANT CONNECT ON DATABASE \"{db}\" TO postgres;")
    for short, service, folder, db, schema, prefix in SERVICES:
        for kind, login in (("owner", False), ("migrator", True), ("runtime", True), ("readonly", False)):
            role = f"{prefix}_{kind}"
            pw = rand_password()
            creds[role] = {"password": pw, "login": login, "database": db}
            opts = "LOGIN" if login else "NOLOGIN"
            sql.append(f"DO $do$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname={sql_lit(role)}) THEN CREATE ROLE {role} {opts} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD {sql_lit(pw)}; ELSE ALTER ROLE {role} {opts} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD {sql_lit(pw)}; END IF; END $do$;")
        sql.append(f"GRANT {prefix}_owner TO {prefix}_migrator;")
        sql.append(f"GRANT CREATE ON DATABASE \"{db}\" TO {prefix}_migrator;")
        sql.append(f"GRANT CONNECT ON DATABASE \"{db}\" TO {prefix}_migrator, {prefix}_runtime;")
        for kind in ("migrator", "runtime", "readonly"):
            sql.append(f"ALTER ROLE {prefix}_{kind} IN DATABASE \"{db}\" SET search_path = {schema}, pg_catalog;")
    sql.append("COMMIT;")
    (SECRETS / "bootstrap-roles.sql").write_text("\n".join(sql) + "\n", encoding="utf-8")
    (SECRETS / "bootstrap-roles.sql").chmod(0o600)
    (SECRETS / "db-credentials.json").write_text(json.dumps(creds, indent=2) + "\n", encoding="utf-8")
    (SECRETS / "db-credentials.json").chmod(0o600)
    for short, service, folder, db, schema, prefix in SERVICES:
        vault("POST", f"secret/data/agrikonnect/test/{service}/db-credentials", {"data": {
            "migrator": creds[f"{prefix}_migrator"], "runtime": creds[f"{prefix}_runtime"],
            "database": db, "host": "127.0.0.1", "port": 55432
        }})


def common_addendum(schema, prefix):
    return f"""
-- ADD-PHY-03 : enveloppe contractuelle, idempotence REST et inbox durable.
ALTER TABLE {schema}.technical_outbox_event
    ADD COLUMN schema_version text,
    ADD COLUMN partition_key text,
    ADD COLUMN data_classification text,
    ADD COLUMN producer_instance text,
    ADD COLUMN traceparent text;
ALTER TABLE {schema}.technical_outbox_event
    ADD CONSTRAINT ck_outbox_data_classification CHECK (data_classification IS NULL OR data_classification IN ('PUBLIC','INTERNE','CONFIDENTIEL','SECRET')),
    ADD CONSTRAINT ck_outbox_traceparent CHECK (traceparent IS NULL OR traceparent ~ '^[0-9a-f]{{2}}-[0-9a-f]{{32}}-[0-9a-f]{{16}}-[0-9a-f]{{2}}$');

CREATE TABLE {schema}.technical_idempotency_record (
    id uuid NOT NULL,
    client_id text NOT NULL,
    operation_code text NOT NULL,
    idempotency_key text NOT NULL,
    request_hash text NOT NULL,
    record_state text NOT NULL,
    response_status integer,
    response_body jsonb,
    response_headers jsonb,
    locked_until timestamptz,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL,
    completed_at timestamptz,
    CONSTRAINT pk_technical_idempotency_record PRIMARY KEY (id),
    CONSTRAINT uq_technical_idempotency_record_scope UNIQUE (client_id, operation_code, idempotency_key),
    CONSTRAINT ck_technical_idempotency_record_hash CHECK (request_hash ~ '^[0-9a-f]{{64}}$'),
    CONSTRAINT ck_technical_idempotency_record_state CHECK (record_state IN ('IN_PROGRESS','SUCCEEDED','FAILED')),
    CONSTRAINT ck_technical_idempotency_record_response CHECK (response_status IS NULL OR response_status BETWEEN 100 AND 599),
    CONSTRAINT ck_technical_idempotency_record_terminal CHECK ((record_state = 'IN_PROGRESS' AND completed_at IS NULL) OR (record_state <> 'IN_PROGRESS' AND completed_at IS NOT NULL)),
    CONSTRAINT ck_technical_idempotency_record_expiry CHECK (expires_at > created_at)
);
CREATE INDEX idx_technical_idempotency_record_expiry ON {schema}.technical_idempotency_record (expires_at);
CREATE INDEX idx_technical_idempotency_record_lock ON {schema}.technical_idempotency_record (record_state, locked_until);

CREATE TABLE {schema}.technical_inbox_receipt (
    id uuid NOT NULL,
    consumer_service text NOT NULL,
    idempotency_key text NOT NULL,
    message_id uuid NOT NULL,
    payload_hash text NOT NULL,
    receipt_status text NOT NULL,
    received_at timestamptz NOT NULL,
    applied_at timestamptz,
    failure_code text,
    CONSTRAINT pk_technical_inbox_receipt PRIMARY KEY (id),
    CONSTRAINT uq_technical_inbox_receipt_scope UNIQUE (consumer_service, idempotency_key),
    CONSTRAINT uq_technical_inbox_receipt_message UNIQUE (consumer_service, message_id),
    CONSTRAINT ck_technical_inbox_receipt_hash CHECK (payload_hash ~ '^[0-9a-f]{{64}}$'),
    CONSTRAINT ck_technical_inbox_receipt_status CHECK (receipt_status IN ('PROCESSING','APPLIED','FAILED')),
    CONSTRAINT ck_technical_inbox_receipt_application CHECK ((receipt_status = 'APPLIED' AND applied_at IS NOT NULL) OR (receipt_status <> 'APPLIED')),
    CONSTRAINT ck_technical_inbox_receipt_completion CHECK (applied_at IS NULL OR applied_at >= received_at)
);
CREATE INDEX idx_technical_inbox_receipt_received ON {schema}.technical_inbox_receipt (received_at);

REVOKE ALL ON TABLE {schema}.technical_idempotency_record FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE {schema}.technical_idempotency_record TO {prefix}_runtime;
GRANT SELECT ON TABLE {schema}.technical_idempotency_record TO {prefix}_readonly;
REVOKE ALL ON TABLE {schema}.technical_inbox_receipt FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE {schema}.technical_inbox_receipt TO {prefix}_runtime;
GRANT SELECT ON TABLE {schema}.technical_inbox_receipt TO {prefix}_readonly;
"""


def audit_addendum():
    s = "core_audit_event"
    return f"""
-- ADD-PHY-02 : chaînage RES-22 et relation 1:N conditionnelle.
ALTER TABLE {s}.audit_record
    ADD COLUMN chain_partition text,
    ADD COLUMN chain_sequence bigint,
    ADD COLUMN previous_integrity_hash text,
    ADD COLUMN integrity_algorithm text,
    ADD COLUMN canonicalization_version text,
    ADD COLUMN integrity_key_reference text,
    ADD COLUMN integrity_key_version integer,
    ADD COLUMN anchored_at timestamptz;
ALTER TABLE {s}.audit_record
    ADD CONSTRAINT ck_audit_record_chain_sequence CHECK (chain_sequence IS NULL OR chain_sequence > 0),
    ADD CONSTRAINT ck_audit_record_key_version CHECK (integrity_key_version IS NULL OR integrity_key_version > 0),
    ADD CONSTRAINT ck_audit_record_chain_algorithm CHECK (integrity_algorithm IS NULL OR integrity_algorithm = 'HMAC-SHA256'),
    ADD CONSTRAINT ck_audit_record_canonicalization CHECK (canonicalization_version IS NULL OR canonicalization_version = 'AGRIKONNECT-AUDIT-JCS-1');
CREATE UNIQUE INDEX uq_audit_record_chain_position ON {s}.audit_record (chain_partition, chain_sequence) WHERE chain_partition IS NOT NULL AND chain_sequence IS NOT NULL;

ALTER TABLE {s}.audit_integrity_check
    ADD COLUMN proof_reference text,
    ADD COLUMN integrity_key_version integer,
    ADD COLUMN record_count bigint,
    ADD COLUMN from_sequence bigint,
    ADD COLUMN to_sequence bigint,
    ADD COLUMN manifest_sha256 text,
    ADD COLUMN anchor_reference text,
    ADD COLUMN previous_batch_id uuid,
    ADD COLUMN algorithm text,
    ADD COLUMN batch_root_hmac text;
ALTER TABLE {s}.audit_integrity_check DROP CONSTRAINT ck_audit_integrity_check_scope;
ALTER TABLE {s}.audit_integrity_check
    ADD CONSTRAINT ck_audit_integrity_check_scope_strict CHECK (
        (check_scope_type = 'RECORD' AND audit_record_id IS NOT NULL)
        OR (check_scope_type = 'BATCH' AND audit_record_id IS NULL AND scope_reference IS NOT NULL)
    ),
    ADD CONSTRAINT ck_audit_integrity_record_count CHECK (record_count IS NULL OR record_count >= 0),
    ADD CONSTRAINT ck_audit_integrity_sequences CHECK ((from_sequence IS NULL AND to_sequence IS NULL) OR (from_sequence > 0 AND to_sequence >= from_sequence)),
    ADD CONSTRAINT ck_audit_integrity_manifest_hash CHECK (manifest_sha256 IS NULL OR manifest_sha256 ~ '^[0-9a-f]{{64}}$'),
    ADD CONSTRAINT ck_audit_integrity_key_version CHECK (integrity_key_version IS NULL OR integrity_key_version > 0),
    ADD CONSTRAINT ck_audit_integrity_algorithm CHECK (algorithm IS NULL OR algorithm = 'HMAC-SHA256');

CREATE TABLE {s}.technical_audit_chain_state (
    chain_partition text NOT NULL,
    last_sequence bigint NOT NULL,
    last_integrity_hash text,
    active_key_reference text NOT NULL,
    active_key_version integer NOT NULL,
    updated_at timestamptz NOT NULL,
    state_version bigint NOT NULL,
    CONSTRAINT pk_technical_audit_chain_state PRIMARY KEY (chain_partition),
    CONSTRAINT ck_technical_audit_chain_state_sequence CHECK (last_sequence >= 0),
    CONSTRAINT ck_technical_audit_chain_state_key_version CHECK (active_key_version > 0),
    CONSTRAINT ck_technical_audit_chain_state_version CHECK (state_version >= 0),
    CONSTRAINT ck_technical_audit_chain_state_head CHECK ((last_sequence = 0 AND last_integrity_hash IS NULL) OR (last_sequence > 0 AND last_integrity_hash IS NOT NULL))
);
REVOKE ALL ON TABLE {s}.technical_audit_chain_state FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE {s}.technical_audit_chain_state TO core_obs_01_runtime;
GRANT SELECT ON TABLE {s}.technical_audit_chain_state TO core_obs_01_readonly;
"""


def mdm_addendum():
    s = "core_reference_data"
    return f"""
-- ADD-ERD-01 / MDM-01-D03 : lignée stable entre versions.
CREATE TABLE {s}.reference_item_lineage (
    id uuid NOT NULL,
    domain_id uuid NOT NULL,
    item_code text NOT NULL,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_reference_item_lineage PRIMARY KEY (id),
    CONSTRAINT uq_reference_item_lineage_domain_code UNIQUE (domain_id, item_code),
    CONSTRAINT uq_reference_item_lineage_id_domain UNIQUE (id, domain_id),
    CONSTRAINT fk_reference_item_lineage_domain FOREIGN KEY (domain_id) REFERENCES {s}.reference_domain (id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
ALTER TABLE {s}.reference_item ADD COLUMN item_lineage_id uuid;
ALTER TABLE {s}.reference_item
    ADD CONSTRAINT fk_reference_item_lineage_domain FOREIGN KEY (item_lineage_id, domain_id) REFERENCES {s}.reference_item_lineage (id, domain_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    ADD CONSTRAINT uq_reference_item_version_lineage UNIQUE (reference_version_id, item_lineage_id);
CREATE INDEX idx_reference_item_lineage ON {s}.reference_item (item_lineage_id, reference_version_id);

CREATE FUNCTION {s}.fn_reference_item_code_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $function$
BEGIN
    IF NEW.item_code IS DISTINCT FROM OLD.item_code THEN
        RAISE EXCEPTION 'item_code immuable : créer une nouvelle lignée historisée' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$function$;
CREATE TRIGGER trg_reference_item_code_guard BEFORE UPDATE OF item_code ON {s}.reference_item
FOR EACH ROW EXECUTE FUNCTION {s}.fn_reference_item_code_guard();

CREATE FUNCTION {s}.fn_reference_version_temporal_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $function$
BEGIN
    IF NEW.version_status = 'PUBLISHED' AND NEW.effective_from IS NOT NULL THEN
        IF current_setting('app.mdm_allow_temporal_overlap', true) IS DISTINCT FROM 'on' AND EXISTS (
            SELECT 1 FROM {s}.reference_version v
            WHERE v.domain_id = NEW.domain_id AND v.id <> NEW.id AND v.version_status = 'PUBLISHED'
              AND v.effective_from IS NOT NULL
              AND daterange(v.effective_from, v.effective_until, '[]') && daterange(NEW.effective_from, NEW.effective_until, '[]')
        ) THEN
            RAISE EXCEPTION 'Chevauchement temporel de versions publiées' USING ERRCODE = '23P01';
        END IF;
    END IF;
    RETURN NEW;
END;
$function$;
CREATE TRIGGER trg_reference_version_temporal_guard BEFORE INSERT OR UPDATE ON {s}.reference_version
FOR EACH ROW EXECUTE FUNCTION {s}.fn_reference_version_temporal_guard();

CREATE FUNCTION {s}.fn_reference_item_hierarchy_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $function$
DECLARE
    max_depth integer;
    found_cycle boolean;
    actual_depth integer;
BEGIN
    IF NEW.parent_item_id IS NULL THEN RETURN NEW; END IF;
    max_depth := current_setting('app.mdm_hierarchy_max_depth')::integer;
    WITH RECURSIVE ancestors(id, parent_item_id, depth, path) AS (
        SELECT i.id, i.parent_item_id, 1, ARRAY[i.id]
        FROM {s}.reference_item i WHERE i.id = NEW.parent_item_id
        UNION ALL
        SELECT i.id, i.parent_item_id, a.depth + 1, a.path || i.id
        FROM {s}.reference_item i JOIN ancestors a ON i.id = a.parent_item_id
        WHERE NOT i.id = ANY(a.path)
    )
    SELECT COALESCE(max(depth), 0), COALESCE(bool_or(id = NEW.id), false)
      INTO actual_depth, found_cycle FROM ancestors;
    IF found_cycle OR NEW.parent_item_id = NEW.id THEN
        RAISE EXCEPTION 'Cycle de hiérarchie MDM interdit' USING ERRCODE = '23514';
    END IF;
    IF actual_depth + 1 > max_depth THEN
        RAISE EXCEPTION 'Profondeur de hiérarchie MDM dépassée : %', actual_depth + 1 USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$function$;
CREATE TRIGGER trg_reference_item_hierarchy_guard BEFORE INSERT OR UPDATE OF parent_item_id ON {s}.reference_item
FOR EACH ROW EXECUTE FUNCTION {s}.fn_reference_item_hierarchy_guard();

REVOKE ALL ON TABLE {s}.reference_item_lineage FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE {s}.reference_item_lineage TO core_mdm_01_runtime;
GRANT SELECT ON TABLE {s}.reference_item_lineage TO core_mdm_01_readonly;
REVOKE ALL ON FUNCTION {s}.fn_reference_item_code_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION {s}.fn_reference_item_code_guard() TO core_mdm_01_runtime, core_mdm_01_migrator;
REVOKE ALL ON FUNCTION {s}.fn_reference_version_temporal_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION {s}.fn_reference_version_temporal_guard() TO core_mdm_01_runtime, core_mdm_01_migrator;
REVOKE ALL ON FUNCTION {s}.fn_reference_item_hierarchy_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION {s}.fn_reference_item_hierarchy_guard() TO core_mdm_01_runtime, core_mdm_01_migrator;
"""


def relay_addendum():
    s = "core_event_relay"
    return f"""
-- ADD-PHY-03 : enveloppe de transport du relayeur.
ALTER TABLE {s}.event_relay_job
    ADD COLUMN event_type text,
    ADD COLUMN partition_key text,
    ADD COLUMN data_classification text,
    ADD COLUMN causation_id uuid,
    ADD COLUMN producer_instance text;
ALTER TABLE {s}.event_relay_job
    ADD CONSTRAINT ck_event_relay_job_classification CHECK (data_classification IS NULL OR data_classification IN ('PUBLIC','INTERNE','CONFIDENTIEL','SECRET'));
"""


def webhook_addendum():
    s = "core_payment_webhook"
    return f"""
-- ADD-PHY-04 : quarantaine et retraitement historisé.
ALTER TABLE {s}.payment_webhook_processing
    ADD COLUMN quarantine_reason text,
    ADD COLUMN quarantined_at timestamptz,
    ADD COLUMN released_at timestamptz,
    ADD COLUMN reviewed_by text,
    ADD COLUMN review_decision text;
ALTER TABLE {s}.payment_webhook_processing DROP CONSTRAINT ck_payment_webhook_processing_status;
ALTER TABLE {s}.payment_webhook_processing
    ADD CONSTRAINT ck_payment_webhook_processing_status CHECK (processing_status IN ('PENDING','PROCESSING','SUCCEEDED','RETRY_SCHEDULED','FAILED','QUARANTINED')),
    ADD CONSTRAINT ck_payment_webhook_processing_quarantine CHECK (processing_status <> 'QUARANTINED' OR (quarantine_reason IS NOT NULL AND quarantined_at IS NOT NULL)),
    ADD CONSTRAINT ck_payment_webhook_processing_release CHECK (released_at IS NULL OR (quarantined_at IS NOT NULL AND released_at >= quarantined_at AND reviewed_by IS NOT NULL AND review_decision IS NOT NULL));
CREATE INDEX idx_payment_webhook_processing_quarantine ON {s}.payment_webhook_processing (processing_status, quarantined_at) WHERE processing_status = 'QUARANTINED';
CREATE FUNCTION {s}.fn_payment_webhook_receipt_immutable()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $function$
BEGIN
    RAISE EXCEPTION 'Reçu webhook original immuable' USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_payment_webhook_receipt_immutable BEFORE UPDATE OR DELETE ON {s}.payment_webhook_receipt
FOR EACH ROW EXECUTE FUNCTION {s}.fn_payment_webhook_receipt_immutable();
REVOKE ALL ON FUNCTION {s}.fn_payment_webhook_receipt_immutable() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION {s}.fn_payment_webhook_receipt_immutable() TO core_pay_02_runtime, core_pay_02_migrator;
"""


def v003(schema, prefix):
    return f"""
-- ADD-PHY-05 + validation Expand : aucune opération Contract destructive.
ALTER TABLE {schema}.technical_schema_migration
    ADD COLUMN tool text NOT NULL DEFAULT 'Flyway Community',
    ADD COLUMN tool_version text,
    ADD COLUMN script text,
    ADD COLUMN installed_rank integer,
    ADD COLUMN flyway_checksum integer,
    ADD COLUMN environment text;
ALTER TABLE {schema}.technical_schema_migration
    ADD CONSTRAINT ck_technical_schema_migration_environment CHECK (environment IS NULL OR environment = 'TEST_ETAPE_D'),
    ADD CONSTRAINT ck_technical_schema_migration_rank CHECK (installed_rank IS NULL OR installed_rank > 0);
COMMENT ON TABLE {schema}.technical_idempotency_record IS 'ADD-PHY-03 — magasin durable d''idempotence REST, rétention pilotée par configuration externe';
COMMENT ON TABLE {schema}.technical_inbox_receipt IS 'ADD-PHY-03 — déduplication consommateur dans la transaction locale';
"""


def generate_migrations():
    root = ROOT / "migrations"
    root.mkdir(exist_ok=True)
    manifest = []
    for short, service, folder, db, schema, prefix in SERVICES:
        d = root / short
        d.mkdir(exist_ok=True)
        src = PHASE2 / folder / "DDL_PROPOSITION.sql"
        raw = src.read_text(encoding="utf-8")
        lines = []
        for line in raw.splitlines():
            if line.startswith("CREATE ROLE "):
                continue
            if line.startswith("GRANT ") and line.endswith("_owner TO " + prefix + "_migrator;"):
                continue
            if line.startswith("CREATE SCHEMA "):
                continue
            if line.startswith("SET ROLE "):
                lines.append(f"ALTER SCHEMA {schema} OWNER TO {prefix}_owner;")
                lines.append(line)
                lines.append(f"GRANT USAGE, CREATE ON SCHEMA {schema} TO {prefix}_migrator;")
                continue
            if line.startswith("ALTER ROLE ") and " IN DATABASE " in line:
                continue
            lines.append(line)
        header = f"""-- Migration générée pour AGRIKONNECT-CORE-ETAPE-D-EVIDENCE-001
-- Source historique préservée : {src}
-- SHA-256 source : {hashlib.sha256(src.read_bytes()).hexdigest()}
-- Transformations de conditionnement uniquement : retrait du bootstrap DBA des rôles
-- (provisionné séparément) et remplacement de CREATE SCHEMA par ALTER SCHEMA OWNER,
-- le schéma étant créé par Flyway pour porter son journal indépendant.
-- Expand initial, aucun DROP destructif, GATE-F non franchie.
"""
        v1 = header + "\n".join(lines) + "\n"
        (d / "V001__expand_baseline.sql").write_text(v1, encoding="utf-8")
        add = common_addendum(schema, prefix)
        if short == "obs-01":
            add += audit_addendum()
        elif short == "mdm-01":
            add += mdm_addendum()
        elif short == "evt-02":
            add += relay_addendum()
        elif short == "pay-02":
            add += webhook_addendum()
        (d / "V002__expand_addenda.sql").write_text(f"-- Addenda approuvés en append\nSET ROLE {prefix}_owner;\n" + add + f"\nRESET ROLE;\n", encoding="utf-8")
        (d / "V003__expand_validation_and_migration_journal.sql").write_text(f"SET ROLE {prefix}_owner;\n" + v003(schema, prefix) + "\nRESET ROLE;\n", encoding="utf-8")
        v004 = f"""-- V004 roll-forward non destructive : index de reprise et statistiques.
SET ROLE {prefix}_owner;
CREATE INDEX IF NOT EXISTS idx_technical_inbox_receipt_status_received ON {schema}.technical_inbox_receipt (receipt_status, received_at);
CREATE INDEX IF NOT EXISTS idx_technical_idempotency_record_state_created ON {schema}.technical_idempotency_record (record_state, created_at);
ANALYZE {schema}.technical_inbox_receipt;
ANALYZE {schema}.technical_idempotency_record;
RESET ROLE;
"""
        (d / "V004__expand_replay_indexes_and_statistics.sql").write_text(v004, encoding="utf-8")
        for f in sorted(d.glob("V*.sql")):
            manifest.append({"service": service, "database": db, "schema": schema, "file": str(f.relative_to(ROOT)),
                             "sha256": hashlib.sha256(f.read_bytes()).hexdigest()})
    (ROOT / "evidence").mkdir(exist_ok=True)
    (ROOT / "evidence/migration-source-manifest.json").write_text(json.dumps({
        "status": "GENERATED_NOT_APPLIED", "flyway": "10.22.0 Community", "mode": "EXPAND_ONLY",
        "files": manifest}, indent=2) + "\n", encoding="utf-8")


def generate_flyway_configs(entries):
    vals = {e["key"]: e["value"] for e in entries}
    out = RUNTIME / "flyway"
    out.mkdir(exist_ok=True)
    for short, service, folder, db, schema, prefix in SERVICES:
        conf = f"""# Généré depuis Vault — TEST_ETAPE_D uniquement
flyway.url=jdbc:postgresql://127.0.0.1:55432/{db}
flyway.user={prefix}_migrator
flyway.password=${{env.FLYWAY_DB_PASSWORD}}
flyway.locations=filesystem:{ROOT}/migrations/{short}
flyway.schemas={schema}
flyway.table=flyway_schema_history_{short.replace('-','_')}
flyway.createSchemas=true
flyway.baselineOnMigrate=false
flyway.cleanDisabled={'false' if vals['core.migration.clean_enabled'].lower() == 'true' else 'true'}
flyway.validateOnMigrate={vals['core.migration.validate_on_migrate'].lower()}
flyway.outOfOrder={vals['core.migration.out_of_order'].lower()}
flyway.connectRetries=3
"""
        (out / f"{short}.conf").write_text(conf, encoding="utf-8")


def main():
    for d in (ROOT / "evidence", ROOT / "logs", ROOT / "tests", ROOT / "tools", ROOT / "config"):
        d.mkdir(exist_ok=True)
    entries = load_config()
    provision_vault(entries)
    provision_roles()
    generate_migrations()
    generate_flyway_configs(entries)
    (RUNTIME / "provisioning-state.json").write_text(json.dumps({
        "status": "READY_FOR_DB_BOOTSTRAP", "postgresql_port": 55432, "vault": "127.0.0.1:8200",
        "databases": ["AGRIKONNECT_DB_01", "AGRIKONNECT_DB_02"], "roles": 32, "parameters": 81,
        "key_usages": 33, "flyway": "10.22.0 Community"
    }, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"config": len(entries), "roles": 32, "services": len(SERVICES), "key_usages": 33}, ensure_ascii=False))


if __name__ == "__main__":
    main()