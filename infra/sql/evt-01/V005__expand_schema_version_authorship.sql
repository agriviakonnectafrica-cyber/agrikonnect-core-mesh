-- V005 — EXPAND ADDITIF : colonnes de PATERNITÉ et de compatibilité.
--
-- Justification : les arbitrages EVT-01 D06/D07 (séparation des tâches sur la
-- paternité du contenu) et D03/D04 (compatibilité BACKWARD par défaut) exigent
-- de savoir QUI a créé, validé et publié une version, et QUEL mode de
-- compatibilité a été appliqué. Les tables Étape D V001–V004 (figées) ne
-- portent aucune de ces informations.
--
-- Discipline Expand/Contract : la migration est PUREMENT ADDITIVE —
--   * aucune colonne existante modifiée ni supprimée ;
--   * aucune contrainte existante retirée ;
--   * toutes les nouvelles colonnes sont NULLABLES (les lignes antérieures
--     restent valides) ;
--   * les valeurs de `compatibility_mode` sont alignées sur `COMPATIBILITY_MODES`.
-- Aucun DROP, aucun ALTER destructif, aucune donnée réécrite.

SET ROLE core_evt_01_owner;

ALTER TABLE core_event_registry.event_schema_version
    ADD COLUMN IF NOT EXISTS created_by text,
    ADD COLUMN IF NOT EXISTS validated_by text,
    ADD COLUMN IF NOT EXISTS published_by text,
    ADD COLUMN IF NOT EXISTS compatibility_mode text;

ALTER TABLE core_event_registry.event_schema_version
    ADD CONSTRAINT ck_event_schema_version_compatibility_mode
    CHECK (compatibility_mode IS NULL OR compatibility_mode IN ('BACKWARD','FORWARD','FULL','NONE'));

-- Le contrôle de séparation des tâches est aussi porté par le moteur : une
-- version ne peut pas être validée par son auteur, ni publiée par son auteur
-- ou son validateur. Le service applique déjà la règle en amont ; ce CHECK la
-- rend non contournable par un autre chemin d'écriture.
ALTER TABLE core_event_registry.event_schema_version
    ADD CONSTRAINT ck_event_schema_version_sod_validate
    CHECK (validated_by IS NULL OR created_by IS NULL OR validated_by <> created_by),
    ADD CONSTRAINT ck_event_schema_version_sod_publish
    CHECK (published_by IS NULL OR ((created_by IS NULL OR published_by <> created_by)
                                AND (validated_by IS NULL OR published_by <> validated_by)));

-- Index de lecture du journal de paternité (audit de gouvernance).
CREATE INDEX IF NOT EXISTS idx_event_schema_version_created_by
    ON core_event_registry.event_schema_version (created_by);
CREATE INDEX IF NOT EXISTS idx_event_schema_version_published_by
    ON core_event_registry.event_schema_version (published_by);

-- Privilèges : le runtime écrit ces colonnes dans le flux normal.
GRANT SELECT, INSERT, UPDATE ON TABLE core_event_registry.event_schema_version TO core_evt_01_runtime;

RESET ROLE;

-- FIN V005 — EXPAND ADDITIF UNIQUEMENT. Aucune table figée n'est altérée dans ses
-- colonnes existantes ; le contrat de rollback est un simple DROP des colonnes
-- ajoutées (aucune dépendance métier ne les référence en dehors de ce service).
