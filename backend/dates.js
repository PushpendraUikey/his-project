import 'dotenv/config';

// The hospital's own time zone, so the date does not depend on where the server runs
export const HOSPITAL_TIME_ZONE = process.env.HOSPITAL_TIME_ZONE || 'Asia/Kolkata';

const hospitalDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: HOSPITAL_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});

// Today at the hospital as YYYY-MM-DD
export const today = () => hospitalDate.format(new Date());

// Today as YYYYMMDD, for patient, admission and lab order numbers
export const todayForNumber = () => today().replace(/\D/g, '');
