/*
 * db.js
 * One shared connection pool to the Supabase (PostgreSQL) database.
 *
 *   const db = require('../config/db');
 *   const { rows } = await db.query('select * from players where phone_number = $1', [phone]);
 *
 * Always pass values as $1, $2 ... and never glue them into the SQL text.
 *
 * Several changes that must succeed or fail together (for example taking two
 * stakes) go inside withTransaction:
 *   await db.withTransaction(async client => { await client.query(...); await client.query(...); });
 */
const { Pool } = require('pg');

if (!process.env.DATABASE_URL) {
  console.warn('DATABASE_URL is missing. Add it to backend/.env');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Supabase requires an encrypted connection. Set DATABASE_SSL=false only for a local test database.
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  max: 10
});

pool.on('error', err => console.error('Database connection error:', err.message));

async function withTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  query: (text, params) => pool.query(text, params),
  withTransaction,
  pool
};
