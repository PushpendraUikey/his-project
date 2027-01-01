import 'dotenv/config';

// The hospital's own time zone, so the date does not depend on where the server runs
const hospitalDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: process.env.HOSPITAL_TIME_ZONE || 'Asia/Kolkata',
  year: 'numeric', month: '2-digit', day: '2-digit',
});

// Today at the hospital as YYYYMMDD, for patient, admission and lab order numbers
export const todayForNumber = () => hospitalDate.format(new Date()).replace(/\D/g, '');
