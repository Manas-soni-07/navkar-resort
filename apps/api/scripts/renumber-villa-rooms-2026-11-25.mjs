/**
 * One-off (requested 25 Nov 2026): The Villa room numbers become
 *   Ground floor: 1, 2, 3        First floor: 101-106        Second floor: 201-206
 * Rooms 101-106 keep their numbers (floor 1). Rooms 107-112 become 201-206 (floor 2) and
 * 113-115 become 1-3 (floor 0). Room ids, categories and prices are unchanged.
 *
 * Writes a JSON backup of the Villa rooms to backups/ first. Dry run unless --apply.
 *   node --env-file=.env.local scripts/renumber-villa-rooms-2026-11-25.mjs [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';

const APPLY = process.argv.includes('--apply');
const MAP = [
  ['rm-v-107', '201', 2], ['rm-v-108', '202', 2], ['rm-v-109', '203', 2],
  ['rm-v-110', '204', 2], ['rm-v-111', '205', 2], ['rm-v-112', '206', 2],
  ['rm-v-113', '1', 0], ['rm-v-114', '2', 0], ['rm-v-115', '3', 0],
];

const url = new URL(process.env.DATABASE_URL.trim().replace(/^["']+|["']+$/g, ''));
const conn = await mysql.createConnection({
  host: url.hostname, port: Number(url.port || 4000),
  user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
  database: url.pathname.slice(1), ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true }, connectTimeout: 30000,
});

const [rooms] = await conn.query("SELECT * FROM rooms WHERE hotelId = 'h-villa' ORDER BY id");
const dir = path.resolve('backups');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `villa-rooms-before-renumber-${Date.now()}.json`);
fs.writeFileSync(file, JSON.stringify(rooms, null, 2));
console.log(`Backup: ${file} (${rooms.length} rooms)`);

// Safety: the target numbers must not already exist, and the moved rooms must have no bookings.
const ids = MAP.map((m) => m[0]);
const taken = rooms.filter((r) => !ids.includes(r.id) && MAP.some((m) => m[1] === String(r.roomNumber)));
if (taken.length) throw new Error('Target room numbers already used: ' + taken.map((r) => r.roomNumber).join(', '));
const [bk] = await conn.query(`SELECT roomId, COUNT(*) n FROM bookings WHERE roomId IN (${ids.map(() => '?').join(',')}) GROUP BY roomId`, ids);
if (bk.length) throw new Error('Rooms with bookings would be renumbered: ' + JSON.stringify(bk));

for (const [id, num, floor] of MAP) {
  const r = rooms.find((x) => x.id === id);
  console.log(`${id}: ${r?.roomNumber} (floor ${r?.floor}) -> ${num} (floor ${floor})`);
}
if (!APPLY) {
  console.log('\nDry run. Re-run with --apply to write.');
} else {
  await conn.beginTransaction();
  for (const [id, num, floor] of MAP) {
    await conn.query("UPDATE rooms SET roomNumber = ?, floor = ?, updatedAt = NOW(3) WHERE id = ? AND hotelId = 'h-villa'", [num, floor, id]);
  }
  await conn.query("UPDATE rooms SET floor = 1, updatedAt = NOW(3) WHERE hotelId = 'h-villa' AND id IN ('rm-v-101','rm-v-102','rm-v-103','rm-v-104','rm-v-105','rm-v-106')");
  await conn.commit();
  const [after] = await conn.query("SELECT roomNumber, floor, category FROM rooms WHERE hotelId = 'h-villa' ORDER BY floor, CAST(roomNumber AS UNSIGNED)");
  console.table(after);
}
await conn.end();
