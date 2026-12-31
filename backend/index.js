import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';

import registrationRoutes  from './routes/registration.js';
import admissionRoutes     from './routes/admission.js';
import nurseRoutes         from './routes/nurse.js';
import doctorRoutes        from './routes/doctor.js';
import labRoutes           from './routes/lab.js';
import verifierRoutes      from './routes/verifier.js';
import authRoutes          from './routes/auth.js';
import hieRoutes           from './routes/hie.js';
import adminRoutes         from './routes/admin.js';
import loincRoutes         from './routes/loinc.js';
import icdRoutes           from './routes/icd.js';
import { authenticateToken, requireRole } from './routes/auth.js';

dotenv.config();
const app = express();

app.use(cors());
app.use(express.json({ type: ['application/json', 'application/fhir+json'] }));

// ── Module routes ──────────────────────────────────────────
app.use('/api/registration', authenticateToken, requireRole(['registration_desk', 'admission_desk']), registrationRoutes);
app.use('/api/admission',    authenticateToken, requireRole(['admission_desk', 'doctor']), admissionRoutes);
app.use('/api/nurse',        authenticateToken, requireRole(['nurse']), nurseRoutes);
app.use('/api/doctor',       authenticateToken, requireRole(['doctor']), doctorRoutes);
app.use('/api/lab',          authenticateToken, requireRole(['lab_technician']), labRoutes);
app.use('/api/verifier',     authenticateToken, requireRole(['verifier']), verifierRoutes);
app.use('/api/auth',         authRoutes);
app.use('/api/hie',          authenticateToken, hieRoutes);
app.use('/api/loinc',        authenticateToken, requireRole(['doctor']), loincRoutes);
app.use('/api/icd',          authenticateToken, requireRole(['doctor']), icdRoutes);
app.use('/api/admin',        authenticateToken, requireRole(['admin']), adminRoutes);

// ── Health check ───────────────────────────────────────────
app.get('/api/health', (_req, res) => res.json({ status: 'ok', version: '3.0.0' }));

// ── Global error handler ───────────────────────────────────
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

const PORT = process.env.PORT || 4000;
export const server = app.listen(PORT, () => console.log(`MediCore HIS v3.0 running on :${PORT}`));

export default app;
