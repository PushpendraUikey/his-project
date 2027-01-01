# MediCore HIS

A hospital information system for patient registration, admissions, nursing, doctors and the laboratory.
It also records each admission, transfer, discharge and lab result as a FHIR R4 message.

The included patients and staff are sample data.

## Features

### Patients and Beds

- Register patients with a unique patient number
- Keep earlier versions of patient details
- Admit patients to a free bed
- Transfer patients to another bed or hospital
- Discharge patients after a doctor approves

### Clinical Work

- Record vital signs
- Write nursing notes
- Search ICD-11 codes for a diagnosis
- Order lab tests using LOINC codes

### Laboratory

- Record specimen collection
- Enter results with reference ranges
- Flag abnormal or critical results
- Hold machine results until a verifier approves them

### Messages and Administration

- Create a FHIR message for each patient event
- View messages from the admin account
- Receive FHIR bundles from other systems
- Create, deactivate and reset staff accounts
- Review the staff account history

## Tech Stack

Frontend:

- React 18
- Vite
- Tailwind CSS

Backend:

- Node.js
- Express
- JWT login

Database:

- PostgreSQL

## Project Structure

```text
his-project/
|-- schema.sql              Database tables
|-- seed_full.sql           Sample data
|-- loinc.csv               LOINC codes
|-- backend/
|   |-- index.js            Server start
|   |-- env.example         Example settings
|   |-- routes/             API routes
|   |-- services/           FHIR message creation
|   |-- migrations/         Updates for existing databases
|   |-- test/               Automated tests
|   `-- scripts/            ICD-11 and LOINC loaders
`-- frontend/
    `-- src/
        |-- pages/          One screen per role
        |-- components/     Shared layout
        |-- context/        Login state
        `-- lib/            API calls
```

## Core Workflow

1. The registration desk registers a patient
2. The admission desk admits the patient to a bed
3. A nurse records vital signs
4. A doctor orders lab tests
5. A lab technician enters the results or runs a machine
6. A verifier approves or rejects machine results
7. The doctor approves a discharge or transfer
8. The admission desk completes it

## Roles

Each role sees only its own screens.

- `doctor`: Doctor's View
- `nurse`: Nurse's Station
- `lab_technician`: Laboratory
- `verifier`: Result Verifier
- `registration_desk`: Registration
- `admission_desk`: Admission
- `admin`: Admin Panel, HIE messages

## Setup

You need:

- Node.js 20 or newer
- PostgreSQL 14 or newer

Start in the project folder.
Change `postgres` if your database user has another name.

### 1. Create the Database

```bash
createdb -h localhost -U postgres his_db
psql -h localhost -U postgres -d his_db -v ON_ERROR_STOP=1 -f schema.sql
psql -h localhost -U postgres -d his_db -v ON_ERROR_STOP=1 -f seed_full.sql
psql -h localhost -U postgres -d his_db -v ON_ERROR_STOP=1 -f backend/migrations/icd11_tables.sql
```

### 2. Add the Settings

```bash
cp backend/env.example backend/.env
openssl rand -hex 32
```

Edit `backend/.env`:

- Set `DB_PASSWORD` to your database password
- Set `JWT_SECRET` to the value printed above
- Change `HOSPITAL_TIME_ZONE` if the hospital is outside India

The backend does not start without `JWT_SECRET`.
Never commit `backend/.env`.

### 3. Load the Medical Codes

```bash
cd backend
npm install
node scripts/load_icd11.js
node scripts/seed_loinc.js
```

Without this step, diagnosis and lab test searches return nothing.

### 4. Start the Backend

Stay in the `backend` folder.

```bash
npm run dev
```

### 5. Start the Frontend

Open a second terminal in the project folder.

```bash
cd frontend
npm install
npm run dev
```

Open:

```text
http://localhost:3000
```

## Run the Tests

PostgreSQL must be running, and `backend/.env` must have your database password.

```bash
cd backend
npm test
```

- Each test file creates a temporary database named `his_test_...`
- Your own database is never opened
- Temporary databases are deleted at the end
- The database user must be allowed to create databases

GitHub runs the same tests on every pull request.
It also checks that the frontend builds.

## Demo Accounts

Every demo account uses the password `password123`.

- `DOC-001`: doctor
- `NRS-001`: nurse
- `LAB-001`: lab technician
- `VER-001`: result verifier
- `REG-001`: registration desk
- `ADT-001`: admission desk
- `ADM-001`: admin

## Before Real Use

**The demo password is public, so never use the demo accounts with real patient data.**

1. Log in as `ADM-001`
2. Create your own admin account
3. Log in with the new account
4. Deactivate every demo account, including `ADM-001`
5. Remove the demo account list from `frontend/src/pages/Login.jsx`

New accounts must change their password at first login.

## Update an Existing Database

A new database does not need this section.
It works for databases created from the 7 April 2026 version or later.

1. Back up the database
2. Stop the backend
3. Run the files you have not run yet, in the order below
4. Start the backend

Files in `backend/migrations/`:

1. `hie_tables.sql`
2. `icd11_tables.sql`
3. `lab_orders_machine_id.sql`
4. `lab_results_abnormal_flags.sql`
5. `hie_inbound_messages.sql`
6. `admission_and_lab_order_numbers.sql`
7. `patient_mrn_sequence.sql`
8. `lab_machine_results_unverified.sql`

Each file is safe to run again. For example:

```bash
psql -h localhost -U postgres -d his_db -v ON_ERROR_STOP=1 -f backend/migrations/patient_mrn_sequence.sql
```

## FHIR Messages

- `ADT_A01`: patient admitted
- `ADT_A02`: patient transferred
- `ADT_A03`: patient discharged
- `ORU_R01`: all results released for a lab order
- `INBOUND`: message received from another system

## API Routes

All routes except login need a token in the `Authorization: Bearer` header.

Login:

- `POST /api/auth/login`

Admission:

- `POST /api/admission/admit`
- `POST /api/admission/transfer`
- `POST /api/admission/external-transfer`
- `POST /api/admission/discharge`

Messages, admin only:

- `GET /api/hie/messages`
- `POST /api/hie/receive`
- `GET /api/hie/fhir/Patient/:id`
- `GET /api/hie/fhir/Encounter/:id`
- `GET /api/hie/fhir/DiagnosticReport/:id`

## Limitations

- Lab machine results are random values labelled `Simulated Result`
- Results typed by a technician are released without a second check
- Received messages do not update patient records
- Outgoing messages are stored, not sent to another hospital
- An outside system must log in as an admin to send messages
- The automated tests do not cover the browser screens
