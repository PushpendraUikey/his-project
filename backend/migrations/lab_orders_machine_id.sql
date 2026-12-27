-- ============================================================
-- Lab Orders: machine_id Migration
-- Run once on databases created before schema.sql had this column.
-- Safe to re-run.
-- ============================================================

BEGIN;

-- Referenced by lab_orders.machine_id below
CREATE TABLE IF NOT EXISTS lab_machines (
  id   SERIAL PRIMARY KEY,
  name TEXT,
  type TEXT
);

-- Machine that processed the order; cleared if the machine is removed
ALTER TABLE lab_orders
  ADD COLUMN IF NOT EXISTS machine_id INTEGER REFERENCES lab_machines(id) ON DELETE SET NULL;

COMMIT;
