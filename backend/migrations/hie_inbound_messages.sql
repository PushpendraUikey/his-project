-- ============================================================
-- HIE Message Log: allow messages received from other systems
-- Run once on databases created before schema.sql had this change.
-- Safe to re-run.
-- ============================================================

BEGIN;

ALTER TABLE hie_message_log DROP CONSTRAINT IF EXISTS hie_message_log_message_type_check;
ALTER TABLE hie_message_log ADD CONSTRAINT hie_message_log_message_type_check
  CHECK (message_type IN ('ADT_A01', 'ADT_A02', 'ADT_A03', 'ORU_R01', 'INBOUND'));

ALTER TABLE hie_message_log DROP CONSTRAINT IF EXISTS hie_message_log_event_type_check;
ALTER TABLE hie_message_log ADD CONSTRAINT hie_message_log_event_type_check
  CHECK (event_type IN ('ADMIT', 'TRANSFER', 'DISCHARGE', 'LAB_RESULT', 'RECEIVED'));

COMMIT;
