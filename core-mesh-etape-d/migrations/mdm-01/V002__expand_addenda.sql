-- Addenda approuvés en append
SET ROLE core_mdm_01_owner;

-- ADD-PHY-03 : enveloppe contractuelle, idempotence REST et inbox durable.
ALTER TABLE core_reference_data.technical_outbox_event
    ADD COLUMN schema_version text,
    ADD COLUMN partition_key text,
    ADD COLUMN data_classification text,
    ADD COLUMN producer_instance text,
    ADD COLUMN traceparent text;
ALTER TABLE core_reference_data.technical_outbox_event
    ADD CONSTRAINT ck_outbox_data_classification CHECK (data_classification IS NULL OR data_classification IN ('PUBLIC','INTERNE','CONFIDENTIEL','SECRET')),
    ADD CONSTRAINT ck_outbox_traceparent CHECK (traceparent IS NULL OR traceparent ~ '^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$');

CREATE TABLE core_reference_data.technical_idempotency_record (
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
    CONSTRAINT ck_technical_idempotency_record_hash CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_technical_idempotency_record_state CHECK (record_state IN ('IN_PROGRESS','SUCCEEDED','FAILED')),
    CONSTRAINT ck_technical_idempotency_record_response CHECK (response_status IS NULL OR response_status BETWEEN 100 AND 599),
    CONSTRAINT ck_technical_idempotency_record_terminal CHECK ((record_state = 'IN_PROGRESS' AND completed_at IS NULL) OR (record_state <> 'IN_PROGRESS' AND completed_at IS NOT NULL)),
    CONSTRAINT ck_technical_idempotency_record_expiry CHECK (expires_at > created_at)
);
CREATE INDEX idx_technical_idempotency_record_expiry ON core_reference_data.technical_idempotency_record (expires_at);
CREATE INDEX idx_technical_idempotency_record_lock ON core_reference_data.technical_idempotency_record (record_state, locked_until);

CREATE TABLE core_reference_data.technical_inbox_receipt (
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
    CONSTRAINT ck_technical_inbox_receipt_hash CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_technical_inbox_receipt_status CHECK (receipt_status IN ('PROCESSING','APPLIED','FAILED')),
    CONSTRAINT ck_technical_inbox_receipt_application CHECK ((receipt_status = 'APPLIED' AND applied_at IS NOT NULL) OR (receipt_status <> 'APPLIED')),
    CONSTRAINT ck_technical_inbox_receipt_completion CHECK (applied_at IS NULL OR applied_at >= received_at)
);
CREATE INDEX idx_technical_inbox_receipt_received ON core_reference_data.technical_inbox_receipt (received_at);

REVOKE ALL ON TABLE core_reference_data.technical_idempotency_record FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_reference_data.technical_idempotency_record TO core_mdm_01_runtime;
GRANT SELECT ON TABLE core_reference_data.technical_idempotency_record TO core_mdm_01_readonly;
REVOKE ALL ON TABLE core_reference_data.technical_inbox_receipt FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_reference_data.technical_inbox_receipt TO core_mdm_01_runtime;
GRANT SELECT ON TABLE core_reference_data.technical_inbox_receipt TO core_mdm_01_readonly;

-- ADD-ERD-01 / MDM-01-D03 : lignée stable entre versions.
CREATE TABLE core_reference_data.reference_item_lineage (
    id uuid NOT NULL,
    domain_id uuid NOT NULL,
    item_code text NOT NULL,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_reference_item_lineage PRIMARY KEY (id),
    CONSTRAINT uq_reference_item_lineage_domain_code UNIQUE (domain_id, item_code),
    CONSTRAINT uq_reference_item_lineage_id_domain UNIQUE (id, domain_id),
    CONSTRAINT fk_reference_item_lineage_domain FOREIGN KEY (domain_id) REFERENCES core_reference_data.reference_domain (id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
ALTER TABLE core_reference_data.reference_item ADD COLUMN item_lineage_id uuid;
ALTER TABLE core_reference_data.reference_item
    ADD CONSTRAINT fk_reference_item_lineage_domain FOREIGN KEY (item_lineage_id, domain_id) REFERENCES core_reference_data.reference_item_lineage (id, domain_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    ADD CONSTRAINT uq_reference_item_version_lineage UNIQUE (reference_version_id, item_lineage_id);
CREATE INDEX idx_reference_item_lineage ON core_reference_data.reference_item (item_lineage_id, reference_version_id);

CREATE FUNCTION core_reference_data.fn_reference_item_code_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $function$
BEGIN
    IF NEW.item_code IS DISTINCT FROM OLD.item_code THEN
        RAISE EXCEPTION 'item_code immuable : créer une nouvelle lignée historisée' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$function$;
CREATE TRIGGER trg_reference_item_code_guard BEFORE UPDATE OF item_code ON core_reference_data.reference_item
FOR EACH ROW EXECUTE FUNCTION core_reference_data.fn_reference_item_code_guard();

CREATE FUNCTION core_reference_data.fn_reference_version_temporal_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $function$
BEGIN
    IF NEW.version_status = 'PUBLISHED' AND NEW.effective_from IS NOT NULL THEN
        IF current_setting('app.mdm_allow_temporal_overlap', true) IS DISTINCT FROM 'on' AND EXISTS (
            SELECT 1 FROM core_reference_data.reference_version v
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
CREATE TRIGGER trg_reference_version_temporal_guard BEFORE INSERT OR UPDATE ON core_reference_data.reference_version
FOR EACH ROW EXECUTE FUNCTION core_reference_data.fn_reference_version_temporal_guard();

CREATE FUNCTION core_reference_data.fn_reference_item_hierarchy_guard()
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
        FROM core_reference_data.reference_item i WHERE i.id = NEW.parent_item_id
        UNION ALL
        SELECT i.id, i.parent_item_id, a.depth + 1, a.path || i.id
        FROM core_reference_data.reference_item i JOIN ancestors a ON i.id = a.parent_item_id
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
CREATE TRIGGER trg_reference_item_hierarchy_guard BEFORE INSERT OR UPDATE OF parent_item_id ON core_reference_data.reference_item
FOR EACH ROW EXECUTE FUNCTION core_reference_data.fn_reference_item_hierarchy_guard();

REVOKE ALL ON TABLE core_reference_data.reference_item_lineage FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE core_reference_data.reference_item_lineage TO core_mdm_01_runtime;
GRANT SELECT ON TABLE core_reference_data.reference_item_lineage TO core_mdm_01_readonly;
REVOKE ALL ON FUNCTION core_reference_data.fn_reference_item_code_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_reference_data.fn_reference_item_code_guard() TO core_mdm_01_runtime, core_mdm_01_migrator;
REVOKE ALL ON FUNCTION core_reference_data.fn_reference_version_temporal_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_reference_data.fn_reference_version_temporal_guard() TO core_mdm_01_runtime, core_mdm_01_migrator;
REVOKE ALL ON FUNCTION core_reference_data.fn_reference_item_hierarchy_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_reference_data.fn_reference_item_hierarchy_guard() TO core_mdm_01_runtime, core_mdm_01_migrator;

RESET ROLE;
