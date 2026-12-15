SET ROLE core_int_01_owner;

-- ADD-PHY-05 + validation Expand : aucune opération Contract destructive.
ALTER TABLE core_external_integration.technical_schema_migration
    ADD COLUMN tool text NOT NULL DEFAULT 'Flyway Community',
    ADD COLUMN tool_version text,
    ADD COLUMN script text,
    ADD COLUMN installed_rank integer,
    ADD COLUMN flyway_checksum integer,
    ADD COLUMN environment text;
ALTER TABLE core_external_integration.technical_schema_migration
    ADD CONSTRAINT ck_technical_schema_migration_environment CHECK (environment IS NULL OR environment = 'TEST_ETAPE_D'),
    ADD CONSTRAINT ck_technical_schema_migration_rank CHECK (installed_rank IS NULL OR installed_rank > 0);
COMMENT ON TABLE core_external_integration.technical_idempotency_record IS 'ADD-PHY-03 — magasin durable d''idempotence REST, rétention pilotée par configuration externe';
COMMENT ON TABLE core_external_integration.technical_inbox_receipt IS 'ADD-PHY-03 — déduplication consommateur dans la transaction locale';

RESET ROLE;
