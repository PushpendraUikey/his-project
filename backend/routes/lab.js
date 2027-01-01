import { Router } from 'express';
import pool from '../db.js';
import { sendLabResultMessage } from '../services/fhir-messaging.js';

const router = Router();

// Blank form fields are stored as NULL; 0 is a real value and must be kept
const blankToNull = (value) => (value === '' || value === undefined ? null : value);

// Pending / in-progress lab orders
router.get('/orders', async (req, res, next) => {
  try {
    const { status } = req.query;
    const statusFilter = status || 'pending';
    const { rows } = await pool.query(
      `SELECT lo.lab_order_id, lo.order_number, lo.ordered_at, lo.priority,
              lo.order_status, lo.specimen_type, lo.collected_at, lo.lis_accession_number,
              lo.machine_id,
              lm.name  AS machine_name,
              lm.type  AS machine_type,
              p.first_name || ' ' || p.last_name AS patient_name, p.mrn, p.dob,
              p.gender, p.blood_group,
              a.admission_number, a.chief_complaint,
              b.bed_number, w.ward_name,
              pr.full_name AS ordering_doctor,
              json_agg(json_build_object(
                'order_test_id',     lot.order_test_id,
                'test_code',         COALESCE(ltd.loinc_code,  lot.loinc_code),
                'test_name',         COALESCE(ltd.test_name,   lot.test_name),
                'category',          ltd.category,
                'specimen_required', ltd.specimen_required,
                'status',            lot.individual_status
              ) ORDER BY COALESCE(ltd.test_name, lot.test_name)) AS tests
       FROM lab_orders lo
       JOIN patients p ON p.patient_id = lo.patient_id
       JOIN admissions a ON a.admission_id = lo.admission_id
       LEFT JOIN beds b ON b.bed_id = a.bed_id
       LEFT JOIN wards w ON w.ward_id = b.ward_id
       JOIN providers pr ON pr.provider_id = lo.ordering_provider_id
       JOIN lab_order_tests lot ON lot.lab_order_id = lo.lab_order_id
       LEFT JOIN lab_test_definitions ltd ON ltd.test_definition_id = lot.test_definition_id
       LEFT JOIN lab_machines lm ON lm.id = lo.machine_id
       WHERE lo.order_status = $1
       GROUP BY lo.lab_order_id, p.patient_id, a.admission_id, b.bed_id, w.ward_id, pr.provider_id, lm.id
       ORDER BY
         CASE lo.priority WHEN 'critical' THEN 1 WHEN 'stat' THEN 2 ELSE 3 END,
         lo.ordered_at ASC`,
      [statusFilter]
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// Mark specimen collected
router.patch('/orders/:id/collect', async (req, res, next) => {
  try {
    const { specimen_type } = req.body;
    await pool.query(
      `UPDATE lab_orders SET
         order_status='collected', collected_at=NOW(),
         collected_by=$1, specimen_type=$2, updated_at=NOW()
       WHERE lab_order_id=$3`,
      [req.user.full_name, specimen_type, req.params.id]
    );
    res.json({ message: 'Specimen marked collected' });
  } catch (err) { next(err); }
});

// Trigger Machine Simulation. The results stay unverified until a verifier approves them.
router.post('/orders/:id/process', async (req, res, next) => {
  const { machine_id } = req.body;
  const lab_order_id = req.params.id;

  try {
    // Set to processing and record which machine
    const { rowCount: started } = await pool.query(
      `UPDATE lab_orders SET order_status='processing', machine_id=$1, updated_at=NOW()
       WHERE lab_order_id=$2 AND order_status='collected'`,
      [machine_id || null, lab_order_id]
    );
    if (!started) return res.status(409).json({ error: 'This order is not waiting to be processed' });

    // Run simulation asynchronously
    setTimeout(async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        
        // Lock the order, then take the tests a technician has not already entered
        await client.query(`SELECT 1 FROM lab_orders WHERE lab_order_id=$1 FOR UPDATE`, [lab_order_id]);
        const { rows: tests } = await client.query(
          `SELECT order_test_id FROM lab_order_tests
           WHERE lab_order_id=$1 AND individual_status NOT IN ('resulted','verified')`,
          [lab_order_id]
        );
        if (!tests.length) {
          await client.query('ROLLBACK');
          return;
        }

        for (const test of tests) {
          const val = (Math.random() * 100).toFixed(2);
          const flag = val < 10 ? 'L' : val > 90 ? 'H' : 'N';

          await client.query(
            `INSERT INTO lab_results
               (order_test_id, validated_by, numeric_value, text_value, unit,
                reference_range_low, reference_range_high, abnormal_flag, result_status)
             VALUES ($1, NULL, $2, 'Simulated Result', 'U/L', '10.00', '90.00', $3, 'preliminary')`,
            [test.order_test_id, val, flag]
          );

          await client.query(
            `UPDATE lab_order_tests SET individual_status='resulted', updated_at=NOW() WHERE order_test_id=$1`,
            [test.order_test_id]
          );
        }

        await client.query(
          `UPDATE lab_orders SET order_status='resulted', results_received_at=NOW(), updated_at=NOW() WHERE lab_order_id=$1`,
          [lab_order_id]
        );

        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        console.error('Machine simulation failed:', e);
      } finally {
        client.release();
      }
    }, 3000); // 3 second processing simulate

    res.json({ message: 'Order sent to machine for processing' });
  } catch (err) { next(err); }
});

// The database keeps 6 decimals. Saving more would change the result, a very small one to 0.
const fitsSixDecimals = (value) => Number(Number(value).toFixed(6)) === Number(value);

// Enter results for a test
router.post('/results', async (req, res, next) => {
  if (!fitsSixDecimals(req.body.numeric_value ?? 0)) {
    return res.status(400).json({
      error: 'The numeric value must be a number with at most 6 decimal places. Round it or use a smaller unit.',
    });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { order_test_id, lab_order_id, numeric_value, text_value,
            unit, reference_range_low, reference_range_high, abnormal_flag, is_critical } = req.body;
    const validated_by = req.user.provider_id;

    // Lock the order, then claim the test: each test has one current result
    await client.query(`SELECT 1 FROM lab_orders WHERE lab_order_id=$1 FOR UPDATE`, [lab_order_id]);
    const { rowCount: claimed } = await client.query(
      `UPDATE lab_order_tests SET individual_status='resulted', updated_at=NOW()
       WHERE order_test_id=$1 AND lab_order_id=$2 AND individual_status NOT IN ('resulted','verified')`,
      [order_test_id, lab_order_id]
    );
    if (!claimed) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This test already has a result' });
    }

    // Insert result
    const { rows: [result] } = await client.query(
      `INSERT INTO lab_results
         (order_test_id, validated_by, numeric_value, text_value, unit,
          reference_range_low, reference_range_high, abnormal_flag, result_status, is_critical)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'final',$9)
       RETURNING *`,
      [order_test_id, validated_by, blankToNull(numeric_value), text_value || null,
       unit || null, blankToNull(reference_range_low), blankToNull(reference_range_high),
       abnormal_flag || null, is_critical || false]
    );

    // Check if all tests for this order are resulted
    const { rows: [{ pending }] } = await client.query(
      `SELECT COUNT(*) AS pending FROM lab_order_tests
       WHERE lab_order_id=$1 AND individual_status != 'resulted'`,
      [lab_order_id]
    );

    if (parseInt(pending) === 0) {
      await client.query(
        `UPDATE lab_orders SET order_status='resulted', results_received_at=NOW(), updated_at=NOW()
         WHERE lab_order_id=$1`,
        [lab_order_id]
      );

      await client.query('COMMIT');

      // FHIR: All tests complete — generate ORU_R01 (Lab Result) message
      try {
        await sendLabResultMessage(client, lab_order_id, validated_by);
      } catch (fhirErr) {
        console.error('[FHIR] Failed to generate ORU_R01:', fhirErr.message);
      }
    } else {
      await client.query(
        `UPDATE lab_orders SET order_status='processing', updated_at=NOW() WHERE lab_order_id=$1`,
        [lab_order_id]
      );

      await client.query('COMMIT');
    }

    res.status(201).json(result);
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally { client.release(); }
});

// Stats across ALL statuses (for dashboard cards — independent of tab filter)
router.get('/stats', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE order_status='pending')    AS pending,
         COUNT(*) FILTER (WHERE order_status='collected')  AS collected,
         COUNT(*) FILTER (WHERE order_status='processing') AS processing,
         COUNT(*) FILTER (WHERE order_status='resulted')   AS resulted,
         COUNT(*) FILTER (WHERE priority IN ('critical','stat')) AS urgent
       FROM lab_orders`
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// All lab technicians
router.get('/technicians', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT provider_id, full_name, provider_code FROM providers
       WHERE role='lab_technician' AND is_active=true ORDER BY full_name`
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// Default lab machines seeded on first boot
const DEFAULT_MACHINES = [
  { name: 'Beckman Coulter AU5800',            type: 'Autoanalyzer' },
  { name: 'Sysmex XN-1000',                   type: 'Hematology Analyzer' },
  { name: 'Abbott ARCHITECT i2000SR',          type: 'Immunoassay Analyzer' },
  { name: 'Siemens ADVIA 1800',               type: 'Chemistry Analyzer' },
  { name: 'Roche cobas 6000',                 type: 'Automated Analyzer' },
  { name: 'BD BACTEC FX',                     type: 'Blood Culture System' },
  { name: 'Stago STA-R Max',                  type: 'Coagulation Analyzer' },
  { name: 'Radiometer ABL90 FLEX',            type: 'Blood Gas Analyzer' },
];

// Available machines — auto-seeds defaults if the table is empty
router.get('/machines', async (_req, res, next) => {
  try {
    let { rows } = await pool.query(`SELECT * FROM lab_machines ORDER BY id`);
    if (rows.length === 0) {
      for (const m of DEFAULT_MACHINES) {
        await pool.query(`INSERT INTO lab_machines (name, type) VALUES ($1, $2)`, [m.name, m.type]);
      }
      ({ rows } = await pool.query(`SELECT * FROM lab_machines ORDER BY id`));
    }
    res.json(rows);
  } catch (err) { next(err); }
});

// Add a new lab machine (admin / dynamic management)
router.post('/machines', async (req, res, next) => {
  try {
    const { name, type } = req.body;
    if (!name || !type) return res.status(400).json({ error: 'name and type are required' });
    const { rows: [machine] } = await pool.query(
      `INSERT INTO lab_machines (name, type) VALUES ($1, $2) RETURNING *`,
      [name, type]
    );
    res.status(201).json(machine);
  } catch (err) { next(err); }
});

// Delete a lab machine
router.delete('/machines/:id', async (req, res, next) => {
  try {
    await pool.query(`DELETE FROM lab_machines WHERE id=$1`, [req.params.id]);
    res.json({ message: 'Machine removed' });
  } catch (err) { next(err); }
});

export default router;
