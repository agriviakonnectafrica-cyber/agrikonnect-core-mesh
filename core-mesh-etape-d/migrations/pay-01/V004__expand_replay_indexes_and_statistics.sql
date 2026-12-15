-- V004 roll-forward non destructive : index de reprise et statistiques.
SET ROLE core_pay_01_owner;
CREATE INDEX IF NOT EXISTS idx_technical_inbox_receipt_status_received ON core_payment_connector.technical_inbox_receipt (receipt_status, received_at);
CREATE INDEX IF NOT EXISTS idx_technical_idempotency_record_state_created ON core_payment_connector.technical_idempotency_record (record_state, created_at);
ANALYZE core_payment_connector.technical_inbox_receipt;
ANALYZE core_payment_connector.technical_idempotency_record;
RESET ROLE;
