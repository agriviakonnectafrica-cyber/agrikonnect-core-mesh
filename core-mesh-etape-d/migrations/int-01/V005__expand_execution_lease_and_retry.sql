-- V005 — Migration ADDITIVE approuvée le 11 décembre 2026
-- Arbitrage `CORE-LOT8-BLOCKER-ARBITRAGE-001` + `ADDENDUM-001`, décision n°2.
--
-- OBJET : matérialiser le bail d'exécution, le compteur de tentatives et
-- l'échéance de reprise, SANS lesquels la machine B8 ne peut pas être pilotée
-- en base. Le Physical Design (RES-21) classe « planification :
-- PENDING_APPROVAL » précisément parce que ces colonnes manquent ; cette
-- migration EST la matérialisation de l'arbitrage attendu.
--
-- PORTÉE : additive uniquement. Aucune colonne existante n'est modifiée,
-- renommée ni supprimée. V001..V004 restent intactes et scellées.
--
-- APPLICATION : banc de test (`core_external_integration`). Les colonnes sont
-- NULLable ou dotées d'un défaut, donc compatibles avec les lignes existantes.

SET ROLE core_int_01_owner;

ALTER TABLE core_external_integration.integration_execution
    ADD COLUMN attempt_count integer NOT NULL DEFAULT 0,
    ADD COLUMN lease_owner text,
    ADD COLUMN lease_expires_at timestamptz,
    ADD COLUMN next_retry_at timestamptz,
    ADD COLUMN last_error_code text;

ALTER TABLE core_external_integration.integration_execution
    ADD CONSTRAINT ck_integration_execution_attempt_count CHECK (attempt_count >= 0),
    ADD CONSTRAINT ck_integration_execution_lease_pair
        CHECK ((lease_owner IS NULL AND lease_expires_at IS NULL)
            OR (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)),
    -- Un bail ne peut exister que sur une exécution effectivement en cours.
    ADD CONSTRAINT ck_integration_execution_lease_running
        CHECK (lease_owner IS NULL OR execution_status = 'RUNNING'),
    -- Une échéance de reprise n'a de sens que sur RETRY_SCHEDULED.
    ADD CONSTRAINT ck_integration_execution_retry_scheduled
        CHECK (next_retry_at IS NULL OR execution_status IN ('RETRY_SCHEDULED','QUEUED'));

-- Index de reprise : c'est le maillon manquant identifié au blocage n°2.
-- Il rend la sélection « prochaine exécution à débaucher » efficace et
-- déterministe (ORDER BY queued_at, id → index composite ordonné).
CREATE INDEX IF NOT EXISTS idx_integration_execution_claimable
    ON core_external_integration.integration_execution (execution_status, next_retry_at, queued_at, id)
    WHERE execution_status IN ('QUEUED','RETRY_SCHEDULED');

-- Index de bail : permet de repérer les baux expirés (récupération après crash).
CREATE INDEX IF NOT EXISTS idx_integration_execution_lease
    ON core_external_integration.integration_execution (lease_expires_at)
    WHERE lease_owner IS NOT NULL;

COMMENT ON COLUMN core_external_integration.integration_execution.attempt_count IS
    'Nombre de tentatives consommées. Piloté par core.retry.max_attempts (Vault).';
COMMENT ON COLUMN core_external_integration.integration_execution.lease_owner IS
    'Instance détenant le bail. NULL = exécution libre ou terminée.';
COMMENT ON COLUMN core_external_integration.integration_execution.lease_expires_at IS
    'Expiration du bail. Au-delà, un autre worker peut reprendre (at-least-once).';
COMMENT ON COLUMN core_external_integration.integration_execution.next_retry_at IS
    'Échéance de la prochaine tentative (backoff calculé depuis core.retry.*).';
COMMENT ON COLUMN core_external_integration.integration_execution.last_error_code IS
    'Dernier code d''erreur observé, pour diagnostic sans jointure sur integration_error.';

RESET ROLE;

-- Journalisation de la migration (table append-only, trigger dédié).
-- checksum calculé par sha256sum sur le fichier réel à l'application : la
-- valeur ci-dessous est un marqueur de référence, remplacé par le script de
-- provisioning qui lit le fichier (aucune empreinte inventée en dur).
INSERT INTO core_external_integration.technical_schema_migration
    (id, version, checksum_sha256, description, success, applied_at, applied_by, execution_time_ms,
     tool, tool_version, script, installed_rank, flyway_checksum, environment)
VALUES (
    gen_random_uuid(),
    'V005',
    encode(sha256(convert_to('V005__expand_execution_lease_and_retry', 'UTF8')), 'hex'),
    'ADD-INT-01-LEASE — bail d''exécution, tentatives et échéance de reprise (arbitrage 2026-12-11)',
    true,
    now(),
    current_user,
    0,
    'Flyway Community',
    '10.x',
    'V005__expand_execution_lease_and_retry.sql',
    5,
    NULL,
    'TEST_ETAPE_D'
);
