/**
 * One-off (requested 8 Dec 2026): GST goes from 18% to 5% "on all payments".
 * New bills already use 5% (legacyRoutes GST_RATE). This script moves the bills that are still
 * OPEN (not paid, balance due) from 18% to 5%. Paid / settled bills are never touched.
 * Only bills whose tax is exactly 18% of the subtotal (+-1) are changed.
 *
 * Writes a JSON backup of the affected bills to backups/ first. Dry run unless --apply.
 *   node --env-file=.env.local scripts/gst-5-open-bills-2026-12-08.mjs [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';

const APPLY = process.argv.includes('--apply');
const url = new URL(process.env.DATABASE_URL.trim().replace(/^["']+|["']+$/g, ''));
const local = /^(127\.0\.0\.1|localhost)$/.test(url.hostname);
const conn = await mysql.createConnection({
  host: url.hostname, port: Number(url.port || 4000),
  user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
  database: url.pathname.slice(1), connectTimeout: 30000,
  ...(local ? {} : { ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true } }),
});

const [rows] = await conn.query(
  `SELECT id, hotelId, invoiceNumber, guestName, subtotal, taxAmount, totalAmount, paidAmount, balanceDue, status
     FROM invoices
    WHERE UPPER(COALESCE(status, '')) <> 'PAID' AND balanceDue > 0`
);
const todo = rows.filter((r) => Math.abs(Number(r.taxAmount) - Math.round(Number(r.subtotal) * 0.18)) <= 1);
console.log(`Open bills: ${rows.length}; charged at 18% (will change): ${todo.length}`);

const dir = path.resolve('backups');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `open-bills-before-gst5-${Date.now()}.json`);
fs.writeFileSync(file, JSON.stringify(todo, null, 2));
console.log(`Backup: ${file}`);

for (const r of todo) {
  const sub = Number(r.subtotal) || 0;
  const tax = Math.round(sub * 0.05);
  const total = sub + tax;
  const bal = Math.max(0, total - (Number(r.paidAmount) || 0));
  console.log(`${r.invoiceNumber} ${r.guestName}: tax ${r.taxAmount} -> ${tax}, total ${r.totalAmount} -> ${total}, due ${r.balanceDue} -> ${bal}`);
  if (APPLY) {
    await conn.query('UPDATE invoices SET taxAmount = ?, totalAmount = ?, balanceDue = ? WHERE id = ? AND UPPER(COALESCE(status, \'\')) <> \'PAID\'', [tax, total, bal, r.id]);
  }
}
console.log(APPLY ? `\nUpdated ${todo.length} bills.` : '\nDry run. Re-run with --apply to write.');
await conn.end();
