-- ============================================================================
-- CORE-OFFLINE-SYNC — V001 : socle du MÉCANISME de synchronisation hors-ligne.
--
-- Base : AGRIKONNECT_DB_02, schéma core_offline_sync (décision du fondateur).
-- Composant : COMP-05 (CORE-COM), moteur canonique @agrikonnect/offline-core.
--
-- Séparation mécanisme / métier (décision du fondateur) :
--   * ICI : le journal des opérations reçues (reçus), les conflits, les curseurs
--     de tirage et le registre des entités synchronisables. AUCUNE donnée
--     métier, AUCUN contenu : seule l'empreinte SHA-256 du payload est gardée,
--     pour reconnaître un rejeu légitime d'un identifiant réutilisé.
--   * CHEZ LE PROPRIÉTAIRE : l'entité elle-même (ex. le message chez CORE-COM),
--     appliquée de façon idempotente sur le même identifiant (clientOpId).
--
-- Zéro confiance multi-organisation : le rôle runtime n'a AUCUN droit sur les
-- tables. Il n'appelle que les fonctions ci-dessous (SECURITY DEFINER), qui
-- exigent l'organisation et l'utilisateur VÉRIFIÉS par l'appelant et ne
-- renvoient jamais une ligne d'une autre organisation.
--
-- Migration ADDITIVE uniquement : aucun DROP, aucun ALTER destructif.
-- Les rôles et le schéma sont créés par infra/scripts/provision-test-postgres-offline-sync.sh.
-- ============================================================================
SET ROLE core_offline_sync_owner;
SET search_path = core_offline_sync, pg_catalog;

-- ---------------------------------------------------------------------------
-- 1. Journal des migrations (append-only), même forme que les autres services.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS technical_schema_migration (
  id               uuid PRIMARY KEY,
  version          text NOT NULL UNIQUE,
  checksum_sha256  text NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  description      text NOT NULL,
  success          boolean NOT NULL,
  applied_at       timestamptz NOT NULL DEFAULT now(),
  applied_by       text NOT NULL
);

-- ---------------------------------------------------------------------------
-- 2. Registre des entités synchronisables : qui en est propriétaire et comment
--    on résout une divergence (stratégies du moteur offline-core).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_entity_registry (
  entity         text PRIMARY KEY CHECK (entity ~ '^[a-z][a-z0-9_.]{2,63}$'),
  owner_service  text NOT NULL CHECK (owner_service ~ '^[a-z][a-z0-9-]{2,63}$'),
  strategy       text NOT NULL CHECK (strategy IN ('append', 'versioned')),
  active         boolean NOT NULL DEFAULT true,
  registered_at  timestamptz NOT NULL DEFAULT now()
);

-- Seule entité active à ce jour : le message de CORE-COM (ajout seul : un
-- message envoyé ne se réécrit pas, une correction est un nouveau message).
INSERT INTO sync_entity_registry (entity, owner_service, strategy)
VALUES ('comm.message', 'core-com-01', 'append')
ON CONFLICT (entity) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. Reçus d'opérations : une ligne par clientOpId, jamais supprimée.
--    RECEIVED -> APPLIED | CONFLICT | REJECTED (états finaux).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_operation_receipt (
  client_op_id     uuid PRIMARY KEY,
  organization_id  uuid NOT NULL,
  user_id          uuid NOT NULL,
  device_id        text CHECK (device_id IS NULL OR length(device_id) BETWEEN 1 AND 128),
  entity           text NOT NULL REFERENCES sync_entity_registry(entity),
  entity_id        text NOT NULL CHECK (length(entity_id) BETWEEN 1 AND 128),
  kind             text NOT NULL CHECK (kind IN ('create', 'update')),
  base_version     integer CHECK (base_version IS NULL OR base_version >= 0),
  payload_sha256   text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  status           text NOT NULL DEFAULT 'RECEIVED'
                   CHECK (status IN ('RECEIVED', 'APPLIED', 'CONFLICT', 'REJECTED')),
  reason           text CHECK (reason IS NULL OR reason ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  server_version   integer,
  correlation_id   text CHECK (correlation_id IS NULL OR length(correlation_id) <= 128),
  received_at      timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz,
  CONSTRAINT ck_receipt_completion CHECK ((status = 'RECEIVED') = (completed_at IS NULL))
);

CREATE INDEX IF NOT EXISTS ix_receipt_org_user_received
  ON sync_operation_receipt (organization_id, user_id, received_at DESC);
CREATE INDEX IF NOT EXISTS ix_receipt_pending
  ON sync_operation_receipt (received_at) WHERE status = 'RECEIVED';

-- ---------------------------------------------------------------------------
-- 4. Conflits : jamais d'écrasement silencieux, chaque divergence est tracée.
--    Le contenu n'est PAS gardé ici (il reste sur l'appareil et chez le
--    propriétaire) : seules les versions et la raison.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_conflict (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_op_id     uuid NOT NULL UNIQUE REFERENCES sync_operation_receipt(client_op_id),
  organization_id  uuid NOT NULL,
  reason           text NOT NULL CHECK (reason IN ('VERSION_MISMATCH', 'ALREADY_EXISTS', 'APPEND_ONLY', 'FORBIDDEN')),
  base_version     integer,
  server_version   integer,
  status           text NOT NULL DEFAULT 'OPEN'
                   CHECK (status IN ('OPEN', 'RESOLVED_CLIENT', 'RESOLVED_SERVER', 'RESOLVED_MERGED')),
  resolved_by      uuid,
  detected_at      timestamptz NOT NULL DEFAULT now(),
  resolved_at      timestamptz,
  CONSTRAINT ck_conflict_resolution CHECK ((status = 'OPEN') = (resolved_at IS NULL))
);

CREATE INDEX IF NOT EXISTS ix_conflict_org_open
  ON sync_conflict (organization_id, detected_at DESC) WHERE status = 'OPEN';

-- ---------------------------------------------------------------------------
-- 5. Curseurs de tirage, par organisation, utilisateur et appareil.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_pull_cursor (
  organization_id  uuid NOT NULL,
  user_id          uuid NOT NULL,
  device_id        text NOT NULL CHECK (length(device_id) BETWEEN 1 AND 128),
  entity           text NOT NULL REFERENCES sync_entity_registry(entity),
  last_pulled_at   timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id, device_id, entity)
);

-- ---------------------------------------------------------------------------
-- 6. Gardes d'intégrité (triggers) : journal en ajout seul, états finaux.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_receipt_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sync_operation_receipt est en ajout seul' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'RECEIVED' THEN
      RAISE EXCEPTION 'un reçu naît RECEIVED' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE : seule la clôture d'un reçu RECEIVED est permise, une seule fois,
  -- et aucune colonne d'identité ne bouge.
  IF OLD.status <> 'RECEIVED' THEN
    RAISE EXCEPTION 'reçu déjà clos (%)', OLD.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.client_op_id <> OLD.client_op_id OR NEW.organization_id <> OLD.organization_id
     OR NEW.user_id <> OLD.user_id OR NEW.entity <> OLD.entity OR NEW.entity_id <> OLD.entity_id
     OR NEW.kind <> OLD.kind OR NEW.payload_sha256 <> OLD.payload_sha256
     OR NEW.received_at <> OLD.received_at THEN
    RAISE EXCEPTION 'colonnes d''identité d''un reçu immuables' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_receipt_guard ON sync_operation_receipt;
CREATE TRIGGER trg_receipt_guard
  BEFORE INSERT OR UPDATE OR DELETE ON sync_operation_receipt
  FOR EACH ROW EXECUTE FUNCTION fn_receipt_guard();

CREATE OR REPLACE FUNCTION fn_conflict_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sync_conflict est en ajout seul' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'OPEN' THEN
    RAISE EXCEPTION 'conflit déjà résolu' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_conflict_guard ON sync_conflict;
CREATE TRIGGER trg_conflict_guard
  BEFORE UPDATE OR DELETE ON sync_conflict
  FOR EACH ROW EXECUTE FUNCTION fn_conflict_guard();

-- ---------------------------------------------------------------------------
-- 7. API SQL du mécanisme (seule surface accessible au runtime).
-- ---------------------------------------------------------------------------

-- 7.a Enregistrer une opération reçue. Renvoie la décision pour l'appelant :
--   NEW          : premier passage, appliquer chez le propriétaire puis clore ;
--   RETRY        : reçu RECEIVED d'un passage interrompu, réappliquer (le
--                  propriétaire est idempotent sur le même identifiant) ;
--   DUPLICATE    : déjà clos, renvoyer le résultat d'origine sans réappliquer ;
--   REJECTED     : identifiant réutilisé (autre organisation, autre
--                  utilisateur ou autre contenu) ou entité inconnue/inactive.
-- Une autre organisation n'apprend RIEN sur le reçu existant (raison unique).
CREATE OR REPLACE FUNCTION register_operation(
  p_client_op_id uuid, p_organization_id uuid, p_user_id uuid, p_device_id text,
  p_entity text, p_entity_id text, p_kind text, p_base_version integer,
  p_payload_sha256 text, p_correlation_id text
) RETURNS TABLE (decision text, status text, reason text, server_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = core_offline_sync, pg_catalog AS $$
DECLARE
  v_reg  sync_entity_registry%ROWTYPE;
  v_rec  sync_operation_receipt%ROWTYPE;
BEGIN
  IF p_client_op_id IS NULL OR p_organization_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'identité incomplète' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_reg FROM sync_entity_registry r WHERE r.entity = p_entity;
  IF NOT FOUND OR NOT v_reg.active THEN
    RETURN QUERY SELECT 'REJECTED'::text, NULL::text, 'UNKNOWN_ENTITY'::text, NULL::integer;
    RETURN;
  END IF;
  IF v_reg.strategy = 'append' AND p_kind = 'update' THEN
    RETURN QUERY SELECT 'REJECTED'::text, NULL::text, 'APPEND_ONLY'::text, NULL::integer;
    RETURN;
  END IF;

  INSERT INTO sync_operation_receipt (client_op_id, organization_id, user_id, device_id,
    entity, entity_id, kind, base_version, payload_sha256, correlation_id)
  VALUES (p_client_op_id, p_organization_id, p_user_id, p_device_id,
    p_entity, p_entity_id, p_kind, p_base_version, p_payload_sha256, p_correlation_id)
  ON CONFLICT (client_op_id) DO NOTHING;

  IF FOUND THEN
    RETURN QUERY SELECT 'NEW'::text, 'RECEIVED'::text, NULL::text, NULL::integer;
    RETURN;
  END IF;

  -- Identifiant déjà connu : verrou de ligne pour sérialiser deux rejeux.
  SELECT * INTO v_rec FROM sync_operation_receipt s WHERE s.client_op_id = p_client_op_id FOR UPDATE;
  IF v_rec.organization_id <> p_organization_id OR v_rec.user_id <> p_user_id
     OR v_rec.entity <> p_entity OR v_rec.entity_id <> p_entity_id
     OR v_rec.payload_sha256 <> p_payload_sha256 THEN
    RETURN QUERY SELECT 'REJECTED'::text, NULL::text, 'OP_ID_REUSED'::text, NULL::integer;
    RETURN;
  END IF;
  IF v_rec.status = 'RECEIVED' THEN
    RETURN QUERY SELECT 'RETRY'::text, v_rec.status, NULL::text, NULL::integer;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'DUPLICATE'::text, v_rec.status, v_rec.reason, v_rec.server_version;
END $$;

-- 7.b Clore un reçu après la décision du propriétaire. Idempotent : clore
-- deux fois avec le même résultat ne fait rien ; un résultat différent échoue.
CREATE OR REPLACE FUNCTION complete_operation(
  p_client_op_id uuid, p_organization_id uuid, p_status text, p_reason text,
  p_server_version integer, p_conflict_reason text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = core_offline_sync, pg_catalog AS $$
DECLARE
  v_rec sync_operation_receipt%ROWTYPE;
BEGIN
  IF p_status NOT IN ('APPLIED', 'CONFLICT', 'REJECTED') THEN
    RAISE EXCEPTION 'statut final invalide: %', p_status USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO v_rec FROM sync_operation_receipt s
   WHERE s.client_op_id = p_client_op_id AND s.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN
    -- Même réponse qu'un reçu inexistant : rien n'est révélé hors organisation.
    RAISE EXCEPTION 'reçu introuvable' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_rec.status <> 'RECEIVED' THEN
    IF v_rec.status = p_status THEN
      RETURN v_rec.status;
    END IF;
    RAISE EXCEPTION 'reçu déjà clos (%)', v_rec.status USING ERRCODE = 'check_violation';
  END IF;

  UPDATE sync_operation_receipt
     SET status = p_status, reason = p_reason, server_version = p_server_version, completed_at = now()
   WHERE client_op_id = p_client_op_id;

  IF p_status = 'CONFLICT' THEN
    INSERT INTO sync_conflict (client_op_id, organization_id, reason, base_version, server_version)
    VALUES (p_client_op_id, p_organization_id, coalesce(p_conflict_reason, 'VERSION_MISMATCH'),
            v_rec.base_version, p_server_version);
  END IF;
  RETURN p_status;
END $$;

-- 7.c Curseur de tirage : lecture et avancée (jamais de recul).
CREATE OR REPLACE FUNCTION get_pull_cursor(
  p_organization_id uuid, p_user_id uuid, p_device_id text, p_entity text
) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = core_offline_sync, pg_catalog AS $$
  SELECT c.last_pulled_at FROM sync_pull_cursor c
   WHERE c.organization_id = p_organization_id AND c.user_id = p_user_id
     AND c.device_id = p_device_id AND c.entity = p_entity;
$$;

CREATE OR REPLACE FUNCTION advance_pull_cursor(
  p_organization_id uuid, p_user_id uuid, p_device_id text, p_entity text, p_server_time timestamptz
) RETURNS timestamptz
LANGUAGE sql SECURITY DEFINER SET search_path = core_offline_sync, pg_catalog AS $$
  INSERT INTO sync_pull_cursor (organization_id, user_id, device_id, entity, last_pulled_at)
  VALUES (p_organization_id, p_user_id, p_device_id, p_entity, p_server_time)
  ON CONFLICT (organization_id, user_id, device_id, entity) DO UPDATE
    SET last_pulled_at = greatest(sync_pull_cursor.last_pulled_at, excluded.last_pulled_at),
        updated_at = now()
  RETURNING last_pulled_at;
$$;

-- 7.d Vue d'exploitation par organisation (conflits ouverts, reçus bloqués).
CREATE OR REPLACE FUNCTION organization_sync_health(p_organization_id uuid)
RETURNS TABLE (pending_receipts bigint, open_conflicts bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = core_offline_sync, pg_catalog AS $$
  SELECT
    (SELECT count(*) FROM sync_operation_receipt r WHERE r.organization_id = p_organization_id AND r.status = 'RECEIVED'),
    (SELECT count(*) FROM sync_conflict c WHERE c.organization_id = p_organization_id AND c.status = 'OPEN');
$$;

-- ---------------------------------------------------------------------------
-- 8. Droits : le runtime n'a que EXECUTE sur l'API, rien sur les tables.
-- ---------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA core_offline_sync FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA core_offline_sync FROM PUBLIC;
GRANT USAGE ON SCHEMA core_offline_sync TO core_offline_sync_runtime, core_offline_sync_readonly;
GRANT EXECUTE ON FUNCTION
  register_operation(uuid, uuid, uuid, text, text, text, text, integer, text, text),
  complete_operation(uuid, uuid, text, text, integer, text),
  get_pull_cursor(uuid, uuid, text, text),
  advance_pull_cursor(uuid, uuid, text, text, timestamptz),
  organization_sync_health(uuid)
TO core_offline_sync_runtime;
GRANT SELECT ON sync_entity_registry, sync_operation_receipt, sync_conflict, sync_pull_cursor,
  technical_schema_migration TO core_offline_sync_readonly;

RESET search_path;
RESET ROLE;
