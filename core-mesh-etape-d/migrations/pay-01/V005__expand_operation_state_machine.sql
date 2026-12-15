-- V005 — Migration ADDITIVE : machine d'états des opérations de paiement en DDL
-- Lève la réserve R2 du PV-LOT6-001 (« CHECK DDL de machine d'états non ajouté,
-- Étape D gelée — additif à prévoir »). Directive STABILISATION UNIFIÉE
-- CORE-MESH, étape 3 (« CHECK operationStatus »), 2026-12-15.
--
-- OBJET : la base refuse désormais, indépendamment du code applicatif,
--   1. tout statut hors du catalogue B1 arbitré (REQUESTED, SUCCEEDED, FAILED,
--      UNKNOWN, RECONCILED — services/core-pay-01/src/domain/operation-status.ts) ;
--   2. toute naissance d'opération dans un autre statut que REQUESTED ;
--   3. toute transition non exprimable par un événement du catalogue
--      (mêmes arêtes que TRANSITIONS dans operation-status.ts).
-- La règle vit ainsi à deux niveaux : le service la vérifie sous verrou de
-- ligne, la base la garantit même face à un accès SQL direct.
--
-- PORTÉE : additive uniquement. Aucune colonne existante n'est modifiée,
-- renommée ni supprimée. V001..V004 restent intactes et scellées.
-- La contrainte est posée NOT VALID puis validée : aucune réécriture de table,
-- verrou court, et échec explicite si une ligne existante viole le catalogue.

SET ROLE core_pay_01_owner;

-- 1. Catalogue des statuts (valeurs) — contrainte de domaine.
ALTER TABLE core_payment_connector.payment_provider_operation
    ADD CONSTRAINT ck_payment_provider_operation_status
        CHECK (operation_status IN ('REQUESTED','SUCCEEDED','FAILED','UNKNOWN','RECONCILED')) NOT VALID;
ALTER TABLE core_payment_connector.payment_provider_operation
    VALIDATE CONSTRAINT ck_payment_provider_operation_status;

-- 2. Statut initial et transitions — fonction de garde (déclencheur BEFORE).
CREATE OR REPLACE FUNCTION core_payment_connector.fn_payment_provider_operation_state_machine()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = core_payment_connector, pg_catalog
AS $fn$
BEGIN
    IF TG_OP = 'INSERT' THEN
        -- Une opération naît REQUESTED et n'y revient jamais.
        IF NEW.operation_status <> 'REQUESTED' THEN
            RAISE EXCEPTION 'Statut initial % interdit : une opération naît REQUESTED.', NEW.operation_status
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;

    -- Mise à jour sans changement de statut : rien à contrôler ici.
    IF NEW.operation_status = OLD.operation_status THEN
        RETURN NEW;
    END IF;

    -- Arêtes autorisées : chacune correspond à un événement payment.operation.*.v1.
    IF (OLD.operation_status, NEW.operation_status) IN (
        ('REQUESTED','SUCCEEDED'), ('REQUESTED','FAILED'), ('REQUESTED','UNKNOWN'),
        ('UNKNOWN','SUCCEEDED'),   ('UNKNOWN','FAILED'),   ('UNKNOWN','RECONCILED'),
        ('SUCCEEDED','RECONCILED'),
        ('FAILED','RECONCILED')
    ) THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Transition % → % non autorisée par le catalogue d''événements.',
        OLD.operation_status, NEW.operation_status
        USING ERRCODE = 'check_violation';
END;
$fn$;

COMMENT ON FUNCTION core_payment_connector.fn_payment_provider_operation_state_machine() IS
    'Garde DDL de la machine d''états B1 (réserve R2 PV-LOT6-001). Miroir de operation-status.ts.';

-- Le runtime doit pouvoir exécuter la fonction appelée par son déclencheur.
GRANT EXECUTE ON FUNCTION core_payment_connector.fn_payment_provider_operation_state_machine()
    TO core_pay_01_runtime, core_pay_01_migrator;

-- Déclencheur limité aux INSERT et aux UPDATE de la colonne de statut.
CREATE TRIGGER trg_payment_provider_operation_state_machine
    BEFORE INSERT OR UPDATE OF operation_status
    ON core_payment_connector.payment_provider_operation
    FOR EACH ROW
    EXECUTE FUNCTION core_payment_connector.fn_payment_provider_operation_state_machine();

RESET ROLE;
