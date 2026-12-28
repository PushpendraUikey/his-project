import { Router } from 'express';
import pool from '../db.js';
import { sendLabResultMessage } from '../services/fhir-messaging.js';

const router = Router();

// Orders waiting for verification, then those verified in the last 7 days
router.get('/orders', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT lo.lab_order_id, lo.order_number, lo.ordered_at, lo.priority,
              lo.order_status, lo.specimen_type, lo.collected_at, lo.results_received_at,
              lm.name AS machine_name,
              p.first_name || ' ' || p.last_name AS patient_name, p.mrn,
              a.admission_number, b.bed_number, w.ward_name,
              pr.full_name AS ordering_doctor,
              json_agg(json_build_object(
                'order_test_id', lot.order_test_id,
                'test_code', COALESCE(ltd.loinc_code, lot.loinc_code),
                'test_name', COALESCE(ltd.test_name, lot.test_name),
                'status', lot.individual_status,
                'result_id', lr.result_id,
                'result_status', lr.result_status,
                'result_numeric', lr.numeric_value,
                'result_text', lr.text_value,
                'unit', lr.unit,
                'ref_low', lr.reference_range_low,
                'ref_high', lr.reference_range_high,
                'flag', lr.abnormal_flag
              ) ORDER BY COALESCE(ltd.test_name, lot.test_name)) AS tests
       FROM lab_orders lo
       JOIN patients p ON p.patient_id = lo.patient_id
       JOIN admissions a ON a.admission_id = lo.admission_id
       LEFT JOIN beds b ON b.bed_id = a.bed_id
       LEFT JOIN wards w ON w.ward_id = b.ward_id
       LEFT JOIN lab_machines lm ON lm.id = lo.machine_id
       JOIN providers pr ON pr.provider_id = lo.ordering_provider_id
       JOIN lab_order_tests lot ON lot.lab_order_id = lo.lab_order_id
       LEFT JOIN lab_test_definitions ltd ON ltd.test_definition_id = lot.test_definition_id
       LEFT JOIN lab_results lr ON lr.order_test_id = lot.order_test_id AND lr.result_status <> 'cancelled'
       GROUP BY lo.lab_order_id, p.patient_id, a.admission_id, b.bed_id, w.ward_id, pr.provider_id, lm.id
       HAVING (lo.order_status = 'resulted' AND bool_or(lr.result_status = 'preliminary'))
           OR (lo.order_status = 'verified' AND lo.updated_at > NOW() - INTERVAL '7 days')
       ORDER BY
         (lo.order_status = 'verified'),
         CASE WHEN lo.order_status = 'verified' THEN 0
              WHEN lo.priority = 'critical' THEN 1
              WHEN lo.priority = 'stat' THEN 2 ELSE 3 END,
         CASE WHEN lo.order_status = 'resulted' THEN lo.results_received_at END ASC,
         lo.updated_at DESC`
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// Locks the order and returns the unverified results, or null if they are not
// exactly the ones the verifier saw (already handled, or processed again since)
async function lockReviewedResults(client, labOrderId, seenResultIds) {
  const { rows: [order] } = await client.query(
    `SELECT order_status FROM lab_orders WHERE lab_order_id=$1 FOR UPDATE`, [labOrderId]
  );
  if (order?.order_status !== 'resulted') return null;

  const { rows: waiting } = await client.query(
    `SELECT lr.result_id, lr.order_test_id FROM lab_results lr
     JOIN lab_order_tests lot ON lot.order_test_id = lr.order_test_id
     WHERE lot.lab_order_id=$1 AND lr.result_status='preliminary'`,
    [labOrderId]
  );
  const seen = new Set(Array.isArray(seenResultIds) ? seenResultIds : []);
  const same = waiting.length > 0 && waiting.length === seen.size && waiting.every(r => seen.has(r.result_id));
  return same ? waiting : null;
}

const CHANGED = 'These results have changed or were already checked. Please review the order again.';

// Approve: release the results to the doctor and send the lab message
router.post('/orders/:id/approve', async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lab_order_id = req.params.id;
    const results = await lockReviewedResults(client, lab_order_id, req.body.result_ids);
    if (!results) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: CHANGED });
    }

    await client.query(
      `UPDATE lab_results SET result_status='final', validated_by=$1, validated_at=NOW(), updated_at=NOW()
       WHERE result_id = ANY($2::uuid[])`,
      [req.user.provider_id, results.map(r => r.result_id)]
    );
    await client.query(
      `UPDATE lab_order_tests SET individual_status='verified', updated_at=NOW()
       WHERE order_test_id = ANY($1::uuid[])`,
      [results.map(r => r.order_test_id)]
    );
    await client.query(
      `UPDATE lab_orders SET order_status='verified', updated_at=NOW() WHERE lab_order_id=$1`,
      [lab_order_id]
    );
    await client.query('COMMIT');

    try {
      await sendLabResultMessage(client, lab_order_id, req.user.provider_id);
    } catch (fhirErr) {
      console.error('[FHIR] Failed to generate ORU_R01:', fhirErr.message);
    }

    res.json({ message: 'Results verified and released' });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally { client.release(); }
});

// Reject: keep the results as cancelled for the record and process the tests again
router.post('/orders/:id/reject', async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lab_order_id = req.params.id;
    const results = await lockReviewedResults(client, lab_order_id, req.body.result_ids);
    if (!results) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: CHANGED });
    }

    // validated_by and validated_at record who rejected them and when
    await client.query(
      `UPDATE lab_results SET result_status='cancelled', validated_by=$1, validated_at=NOW(), updated_at=NOW()
       WHERE result_id = ANY($2::uuid[])`,
      [req.user.provider_id, results.map(r => r.result_id)]
    );
    await client.query(
      `UPDATE lab_order_tests SET individual_status='collected', updated_at=NOW()
       WHERE order_test_id = ANY($1::uuid[])`,
      [results.map(r => r.order_test_id)]
    );
    await client.query(
      `UPDATE lab_orders SET order_status='collected', machine_id=NULL, results_received_at=NULL, updated_at=NOW()
       WHERE lab_order_id=$1`,
      [lab_order_id]
    );
    await client.query('COMMIT');
    res.json({ message: 'Results rejected. The order can be processed again.' });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally { client.release(); }
});

export default router;
