-- ============================================================
-- Lab Machine Results: send earlier simulated results to the verifier
-- Run once on databases created before the verifier was connected.
-- Safe to re-run.
-- ============================================================

BEGIN;

-- The simulator used to save its random values as final results.
-- Results that someone has checked have validated_by or validated_at set.
UPDATE lab_results
SET result_status = 'preliminary', updated_at = NOW()
WHERE text_value = 'Simulated Result'
  AND result_status = 'final'
  AND validated_by IS NULL
  AND validated_at IS NULL;

COMMIT;
