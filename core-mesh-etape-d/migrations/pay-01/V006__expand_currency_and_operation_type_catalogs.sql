-- V006 — Migration ADDITIVE : catalogues des devises et des types d'opération
-- Lève les réserves R4 (RES-17, précision métier) et R5 (PAY-01-D05,
-- operationType en texte libre) du PV-LOT6-001.
-- Décisions du fondateur, 2026-12-15 :
--   - devises acceptées : CDF et USD (ISO 4217), précision technique NUMERIC(19,4)
--     inchangée, montant contrôlé selon les décimales officielles de sa devise ;
--   - types d'opération : PAYMENT_COLLECTION (encaissement) et PAYOUT (versement),
--     montant obligatoire pour les deux ; le remboursement reste hors contrat.
--
-- CONCEPTION : deux tables de référence LOCALES au schéma (aucune clé
-- inter-schéma, aucune jointure inter-base). Ajouter une devise ou un type
-- = une nouvelle migration additive INSERT, jamais une modification de code.
--
-- PORTÉE : additive uniquement. Aucune colonne existante n'est modifiée,
-- renommée ni supprimée. V001..V005 restent intactes. Les clés étrangères sont
-- posées NOT VALID puis validées : verrou court, échec explicite si une ligne
-- existante sort du catalogue.

SET ROLE core_pay_01_owner;

-- 1. Catalogue des devises (ISO 4217).
CREATE TABLE core_payment_connector.payment_currency_reference (
    code text NOT NULL,
    numeric_code text NOT NULL,
    minor_unit smallint NOT NULL,
    label text NOT NULL,
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT pk_payment_currency_reference PRIMARY KEY (code),
    CONSTRAINT uq_payment_currency_reference_numeric UNIQUE (numeric_code),
    CONSTRAINT ck_payment_currency_reference_code CHECK (code ~ '^[A-Z]{3}$'),
    CONSTRAINT ck_payment_currency_reference_numeric CHECK (numeric_code ~ '^[0-9]{3}$'),
    -- NUMERIC(19,4) ne porte que 4 décimales : une devise à 5+ décimales est inadmissible.
    CONSTRAINT ck_payment_currency_reference_minor_unit CHECK (minor_unit BETWEEN 0 AND 4)
);
COMMENT ON TABLE core_payment_connector.payment_currency_reference IS
    'Devises acceptées par CORE-PAY-01 (ISO 4217). Réserve R4 — décision fondateur 2026-12-15 : CDF + USD.';

INSERT INTO core_payment_connector.payment_currency_reference (code, numeric_code, minor_unit, label) VALUES
    ('CDF', '976', 2, 'Franc congolais'),
    ('USD', '840', 2, 'Dollar des États-Unis');

-- 2. Catalogue des types d'opération.
CREATE TABLE core_payment_connector.payment_operation_type_reference (
    code text NOT NULL,
    label text NOT NULL,
    amount_required boolean NOT NULL,
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT pk_payment_operation_type_reference PRIMARY KEY (code),
    CONSTRAINT ck_payment_operation_type_reference_code CHECK (code ~ '^[A-Z][A-Z0-9_]{2,63}$')
);
COMMENT ON TABLE core_payment_connector.payment_operation_type_reference IS
    'Types d''opération acceptés (PAY-01-D05). Réserve R5 — décision fondateur 2026-12-15 : encaissement + versement.';

INSERT INTO core_payment_connector.payment_operation_type_reference (code, label, amount_required) VALUES
    ('PAYMENT_COLLECTION', 'Encaissement : un acheteur paie', true),
    ('PAYOUT', 'Versement : paiement vers un producteur ou un prestataire', true);

-- 3. Clés étrangères locales (même schéma) — NOT VALID puis VALIDATE.
ALTER TABLE core_payment_connector.payment_provider_operation
    ADD CONSTRAINT fk_payment_provider_operation_currency
        FOREIGN KEY (currency) REFERENCES core_payment_connector.payment_currency_reference (code)
        ON UPDATE RESTRICT ON DELETE RESTRICT NOT VALID,
    ADD CONSTRAINT fk_payment_provider_operation_type
        FOREIGN KEY (operation_type) REFERENCES core_payment_connector.payment_operation_type_reference (code)
        ON UPDATE RESTRICT ON DELETE RESTRICT NOT VALID;
ALTER TABLE core_payment_connector.payment_provider_operation VALIDATE CONSTRAINT fk_payment_provider_operation_currency;
ALTER TABLE core_payment_connector.payment_provider_operation VALIDATE CONSTRAINT fk_payment_provider_operation_type;

-- 4. Règles métier dépendant du catalogue (une CHECK ne peut pas lire une autre table).
CREATE OR REPLACE FUNCTION core_payment_connector.fn_payment_provider_operation_amount_rules()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = core_payment_connector, pg_catalog
AS $fn$
DECLARE
    v_minor_unit smallint;
    v_currency_active boolean;
    v_amount_required boolean;
    v_type_active boolean;
BEGIN
    SELECT amount_required, active INTO v_amount_required, v_type_active
      FROM core_payment_connector.payment_operation_type_reference WHERE code = NEW.operation_type;
    -- Type inconnu : la clé étrangère le signalera avec son propre message.
    IF FOUND THEN
        IF NOT v_type_active THEN
            RAISE EXCEPTION 'Type d''opération % désactivé.', NEW.operation_type USING ERRCODE = 'check_violation';
        END IF;
        IF v_amount_required AND NEW.amount IS NULL THEN
            RAISE EXCEPTION 'Le type % exige un montant.', NEW.operation_type USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    IF NEW.currency IS NOT NULL THEN
        SELECT minor_unit, active INTO v_minor_unit, v_currency_active
          FROM core_payment_connector.payment_currency_reference WHERE code = NEW.currency;
        IF FOUND THEN
            IF NOT v_currency_active THEN
                RAISE EXCEPTION 'Devise % désactivée.', NEW.currency USING ERRCODE = 'check_violation';
            END IF;
            -- Précision métier ISO 4217 : 150.75 USD admis, 150.755 USD refusé.
            IF NEW.amount IS NOT NULL AND NEW.amount <> round(NEW.amount, v_minor_unit) THEN
                RAISE EXCEPTION 'Montant % : au plus % décimale(s) pour %.', NEW.amount, v_minor_unit, NEW.currency
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$fn$;

COMMENT ON FUNCTION core_payment_connector.fn_payment_provider_operation_amount_rules() IS
    'R4/R5 : décimales ISO 4217 par devise, montant obligatoire par type, catalogues actifs.';

CREATE TRIGGER trg_payment_provider_operation_amount_rules
    BEFORE INSERT OR UPDATE OF amount, currency, operation_type
    ON core_payment_connector.payment_provider_operation
    FOR EACH ROW
    EXECUTE FUNCTION core_payment_connector.fn_payment_provider_operation_amount_rules();

-- 5. Droits : lecture des catalogues pour le runtime et la lecture seule ;
--    aucune écriture runtime (un catalogue évolue par migration, pas par l'API).
GRANT SELECT ON TABLE core_payment_connector.payment_currency_reference TO core_pay_01_runtime, core_pay_01_readonly;
GRANT SELECT ON TABLE core_payment_connector.payment_operation_type_reference TO core_pay_01_runtime, core_pay_01_readonly;
GRANT EXECUTE ON FUNCTION core_payment_connector.fn_payment_provider_operation_amount_rules()
    TO core_pay_01_runtime, core_pay_01_migrator;

RESET ROLE;
