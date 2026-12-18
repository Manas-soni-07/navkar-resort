/**
 * Additive only (18 Dec 2026): organizations.trialMinutes + organizations.trialEndsAt (both NULL-able),
 * used by trial / demo organizations (see prisma/schema.prisma, Organization). Existing rows get NULL,
 * which means "permanent account", so nothing changes for anyone already using the app.
 * Adds a column only if it is missing; never drops or changes anything.
 *
 *   node --env-file=.env.local scripts/add-trial-columns-2026-12-18.mjs          # show what would run
 *   node --env-file=.env.local scripts/add-trial-columns-2026-12-18.mjs --apply  # run it
 */
import mysql from 'mysql2/promise';

const APPLY = process.argv.includes('--apply');
const url = new URL(process.env.DATABASE_URL.trim().replace(/^["']+|["']+$/g, ''));
const local = /^(127\.0\.0\.1|localhost)$/.test(url.hostname);
const c = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 4000), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: url.pathname.slice(1), connectTimeout: 30000, ...(local ? {} : { ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true } }) });

const WANT = [
  ['trialMinutes', 'ALTER TABLE organizations ADD COLUMN trialMinutes INT NULL'],
  ['trialEndsAt', 'ALTER TABLE organizations ADD COLUMN trialEndsAt DATETIME(3) NULL'],
];
const [cols] = await c.query('SHOW COLUMNS FROM organizations');
const have = new Set(cols.map((x) => x.Field));
const todo = WANT.filter(([name]) => !have.has(name));
console.log(`Database: ${url.pathname.slice(1)} (${local ? 'local' : 'remote'})`);
if (!todo.length) console.log('Nothing to do: both columns already exist.');
for (const [, sql] of todo) {
  console.log((APPLY ? 'RUN  ' : 'WOULD RUN  ') + sql);
  if (APPLY) await c.query(sql);
}
if (todo.length && !APPLY) console.log('Dry run. Re-run with --apply.');
await c.end();
