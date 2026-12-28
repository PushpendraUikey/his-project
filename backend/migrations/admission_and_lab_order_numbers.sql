-- ============================================================
-- Admissions and Lab Orders: number sequences
-- Run once on databases created before schema.sql had these sequences.
-- Safe to re-run. Stop the backend first and restart it afterwards.
-- ============================================================

BEGIN;

CREATE SEQUENCE IF NOT EXISTS admission_number_seq;
CREATE SEQUENCE IF NOT EXISTS lab_order_number_seq;

-- Continue after the highest number already used; never move backwards
SELECT setval('admission_number_seq', GREATEST(
  (SELECT COALESCE(MAX(substring(admission_number FROM '^ADM-\d+-(\d+)$')::bigint), 0) + 1 FROM admissions),
  (SELECT last_value + is_called::int FROM admission_number_seq)
), false);

SELECT setval('lab_order_number_seq', GREATEST(
  (SELECT COALESCE(MAX(substring(order_number FROM '^LAB-\d+-(\d+)$')::bigint), 0) + 1 FROM lab_orders),
  (SELECT last_value + is_called::int FROM lab_order_number_seq)
), false);

COMMIT;
