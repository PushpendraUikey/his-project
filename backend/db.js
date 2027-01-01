import pg from 'pg';
import dotenv from 'dotenv';
import { HOSPITAL_TIME_ZONE } from './dates.js';
dotenv.config();

const { Pool } = pg;

// Keep plain dates such as a birth date as 'YYYY-MM-DD'. As a Date object they become
// midnight on the server, which is the previous day in UTC and so in our JSON.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

const pool = new Pool({
  host:     process.env.DB_HOST     || 'localhost',
  port:     parseInt(process.env.DB_PORT || '5432'),
  database: process.env.DB_NAME     || 'his_db_3',
  user:     process.env.DB_USER     || 'postgres',
  password: process.env.DB_PASSWORD || '',
  options:  `-c timezone=${HOSPITAL_TIME_ZONE}`, // so CURRENT_DATE is the hospital's date
});

pool.on('error', (err) => {
  console.error('Unexpected DB error', err);
});

export default pool;
