-- ============================================================
-- Lab Results: allow the A, POS and NEG flags
-- Run once on databases created before schema.sql had this change.
-- Safe to re-run.
-- ============================================================

BEGIN;

ALTER TABLE lab_results DROP CONSTRAINT IF EXISTS lab_results_abnormal_flag_check;
ALTER TABLE lab_results ADD CONSTRAINT lab_results_abnormal_flag_check
  CHECK (abnormal_flag IN ('L', 'H', 'LL', 'HH', 'N', 'A', 'POS', 'NEG'));

COMMIT;
