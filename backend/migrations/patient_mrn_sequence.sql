-- ============================================================
-- Patients: MRN sequence
-- Run once on databases created before schema.sql had this sequence.
-- Safe to re-run. Run it before starting the updated backend.
-- ============================================================

BEGIN;

CREATE SEQUENCE IF NOT EXISTS patient_mrn_seq;

-- Continue from the number of patients; never move backwards.
-- Older MRNs end in 4 random digits and new ones in at least 5, so they cannot match.
SELECT setval('patient_mrn_seq', GREATEST(
  (SELECT COUNT(*) + 1 FROM patients),
  (SELECT last_value + is_called::int FROM patient_mrn_seq)
), false);

COMMIT;
