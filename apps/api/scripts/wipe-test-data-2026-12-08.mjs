/**
 * One-off (requested 8 Dec 2026): wipe all testing / dummy data on the live app for fresh testing.
 * KEEPS: organizations, hotels h-navkar + h-villa, their rooms (rates), users, manager_assignments,
 *        spa_treatments, excursion_packages.
 * DELETES: bookings, booking_rooms, guests, invoices, payments, documents, attendances, staff_advances,
 *          staff, expenses, audit_logs, and the test hotel "Illegal Hotel". Frees every room.
 * Writes a full JSON backup of every table to backups/ first. Dry run unless --apply.
 */
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';

const APPLY = process.argv.includes('--apply');
const url = new URL(process.env.DATABASE_URL.trim().replace(/^["']+|["']+$/g, ''));
const local = /^(127\.0\.0\.1|localhost)$/.test(url.hostname);
const c = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 4000), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: url.pathname.slice(1), connectTimeout: 30000, ...(local ? {} : { ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true } }) });

const WIPE = ['booking_rooms', 'payments', 'documents', 'invoices', 'bookings', 'guests', 'attendances', 'staff_advances', 'staff', 'expenses', 'audit_logs'];
const KEEP_HOTELS = ['h-navkar', 'h-villa'];

const [tables] = await c.query('SHOW TABLES');
const backup = {};
for (const r of tables) { const t = Object.values(r)[0]; backup[t] = (await c.query(`SELECT * FROM \`${t}\``))[0]; }
fs.mkdirSync(path.resolve('backups'), { recursive: true });
const file = path.resolve('backups', `full-backup-before-wipe-${Date.now()}.json`);
fs.writeFileSync(file, JSON.stringify(backup, null, 1));
console.log(`Backup of ${Object.keys(backup).length} tables: ${file}`);

for (const t of WIPE) console.log(`${String(backup[t]?.length ?? 0).padStart(5)}  ${t}  -> delete all`);
const extraHotels = (backup.hotels || []).filter((h) => !KEEP_HOTELS.includes(h.id));
console.log(`hotels to delete: ${extraHotels.map((h) => h.name).join(', ') || 'none'}`);

if (!APPLY) { console.log('\nDry run. Re-run with --apply.'); await c.end(); process.exit(0); }

await c.beginTransaction();
try {
  for (const t of WIPE) if (backup[t]) await c.query(`DELETE FROM \`${t}\``);
  for (const h of extraHotels) {
    await c.query('DELETE FROM manager_assignments WHERE hotelId = ?', [h.id]);
    await c.query('DELETE FROM rooms WHERE hotelId = ?', [h.id]);
    await c.query('DELETE FROM hotels WHERE id = ?', [h.id]);
  }
  await c.query(`UPDATE rooms SET status = 'AVAILABLE', housekeepingStatus = 'clean', currentGuestName = NULL, currentBookingId = NULL, updatedAt = NOW()`);
  await c.commit();
} catch (e) { await c.rollback(); throw e; }

const [t2] = await c.query('SHOW TABLES');
for (const r of t2) { const t = Object.values(r)[0]; const [[x]] = await c.query(`SELECT COUNT(*) n FROM \`${t}\``); if (x.n) console.log(`after: ${String(x.n).padStart(5)} ${t}`); }
await c.end();
