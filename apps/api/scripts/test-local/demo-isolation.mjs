// Demo / trial organizations: nothing of one organization is visible to another, and a trial ends on
// time. LOCAL COPY ONLY (refuses unless /health and DATABASE_URL are the local resortos_dev copy).
// Needs the orgs from `scripts/demo-org.mjs create demo` and `create test5` in the local copy.
//   node --env-file=apps/api/.env.mysql.local apps/api/scripts/test-local/demo-isolation.mjs
// Sets the local demo accounts' passwords to TEST_PASSWORD (default LocalTest#2026).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

const BASE = process.env.BASE || 'http://127.0.0.1:3100/api/m';
const PW = process.env.TEST_PASSWORD || 'LocalTest#2026';
const call = async (m, p, t, b) => {
  const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined });
  let j = null;
  try { j = await r.json(); } catch {}
  return { s: r.status, j };
};
let pass = 0, fail = 0;
const check = (n, ok, x = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  -> ' + x : ''}`); };

const h = await call('GET', '/health');
if (!JSON.stringify(h.j).includes('resortos_dev')) throw new Error('Refusing to run: the API is not using the local copy (resortos_dev).');
const url = new URL(process.env.DATABASE_URL);
if (!/^(127\.0\.0\.1|localhost)$/.test(url.hostname) || url.pathname !== '/resortos_dev') throw new Error('Refusing to run: DATABASE_URL is not the local copy.');
const db = await mysql.createConnection({ host: url.hostname, port: Number(url.port), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: 'resortos_dev' });
const q = async (sql, p = []) => (await db.query(sql, p))[0];

const DEMO = ['h-demo-1', 'h-demo-2'];
const REAL = ['h-villa', 'h-navkar'];
const hash = await bcrypt.hash(PW, 10);
await q(`UPDATE users SET passwordHash = ? WHERE organizationId IN ('org-demo', 'org-trial-test')`, [hash]);
await q(`UPDATE organizations SET trialEndsAt = NULL WHERE id IN ('org-demo', 'org-trial-test')`);

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const plus = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const lg = (email, role) => call('POST', '/auth/login', null, { email, password: PW, role });
const only = (rows, allowed) => Array.isArray(rows) && rows.every((r) => allowed.includes(r.hotelId));
const created = [];

// ---- Sign-in and the trial clock
const before = Date.now();
const ld = await lg('admin@demo.com', 'ADMIN');
const D = ld.j?.token;
const ends = Date.parse(ld.j?.user?.trialEndsAt ?? '');
check('demo admin signs in', ld.s === 200 && !!D, `${ld.s} ${ld.j?.error || ''}`);
check('first sign-in starts a 10-day clock', Math.abs(ends - (before + 10 * 864e5)) < 60_000, ld.j?.user?.trialEndsAt);
const ld2 = await lg('admin@demo.com', 'ADMIN');
check('a later sign-in keeps the same end time', ld2.j?.user?.trialEndsAt === ld.j?.user?.trialEndsAt);
const M1 = (await lg('manager1@demo.com', 'MANAGER')).j?.token;
check('manager1 signs in, same organization clock', !!M1 && (await call('GET', '/auth/me', M1)).j?.user?.trialEndsAt === ld.j?.user?.trialEndsAt);
const A = (await lg('admin@resortos.com', 'ADMIN')).j?.token;
check('real admin signs in, no trial', !!A && (await call('GET', '/auth/me', A)).j?.user?.trialEndsAt === null);

// ---- What the demo admin sees: only the demo hotels, for every list, with and without "all".
const hotels = (await call('GET', '/hotels', D)).j;
check('demo admin: hotel list is the two demo hotels', JSON.stringify((hotels || []).map((x) => x.id).sort()) === JSON.stringify(DEMO), JSON.stringify(hotels?.map((x) => x.name)));
for (const p of ['/rooms', '/bookings', '/staff', '/expenses', '/folios', '/salary-advances', '/salaries', '/leave', '/attendance', '/banquets', '/dining/orders', '/housekeeping/tickets', '/spa/bookings', '/concierge/bookings', '/shift-handovers']) {
  for (const qs of ['', '?hotelId=all']) {
    const r = await call('GET', p + qs, D);
    check(`demo admin: GET ${p}${qs} only demo hotels`, r.s === 200 && only(r.j, DEMO), `${r.s} ${JSON.stringify(r.j).slice(0, 120)}`);
  }
}
const rooms = (await call('GET', '/rooms?hotelId=all', D)).j;
check('demo admin: 35 demo rooms', rooms?.length === 35, rooms?.length);
const mgrs = (await call('GET', '/managers', D)).j;
check('demo admin: managers are the demo managers only', Array.isArray(mgrs) && mgrs.length === 2 && mgrs.every((m) => m.email.endsWith('@demo.com')), JSON.stringify(mgrs?.map((m) => m.email)));
const kpi = (await call('GET', '/dashboard/kpis?hotelId=all', D)).j;
check('demo admin: dashboard totals are demo rooms only', kpi?.totalRooms === 35, kpi?.totalRooms);
const ds = (await call('GET', '/dashboard/daily-summary?hotelId=all', D)).j;
check('demo admin: daily summary is demo rooms only', ds?.totalRooms === 35, ds?.totalRooms);
const sync = (await call('GET', '/sync/summary', D)).j;
check('demo admin: sync counts are demo only', sync?.counts?.hotels === 2 && sync?.counts?.rooms === 35, JSON.stringify(sync?.counts));

// ---- Reaching into the real hotels by id is refused.
const realBooking = (await call('GET', '/bookings?hotelId=h-villa', A)).j?.[0];
const realRoom = (await call('GET', '/rooms?hotelId=h-villa', A)).j?.[0];
const realMgr = (await call('GET', '/managers', A)).j?.[0];
for (const [m, p, b] of [
  ['GET', '/rooms?hotelId=h-villa'], ['GET', '/bookings?hotelId=h-navkar'], ['GET', '/staff?hotelId=h-villa'],
  ['GET', '/reports/guests/export?hotelId=h-villa&format=json'], ['PUT', '/hotels/h-villa', { name: 'x' }],
  ['PATCH', `/bookings/${realBooking?.id}/cancel`, {}], ['PATCH', `/rooms/${realRoom?.id}/status`, { status: 'MAINTENANCE' }],
  ['PUT', `/managers/${realMgr?.id}`, { fullName: 'x', email: 'x@x.com', hotelId: 'h-demo-1' }],
  ['POST', '/bookings', { hotelId: 'h-villa', guestName: 'X', checkInDate: plus(200), checkOutDate: plus(201) }],
  ['POST', '/bookings', { hotelId: 'h-demo-1', guestName: 'X', checkInDate: plus(200), checkOutDate: plus(201), roomId: realRoom?.id }],
]) {
  const r = await call(m, p, D, b);
  check(`demo admin refused: ${m} ${p.split('?')[0].replace(/\/(b|rm)-[^/]+/, '/<real>')}${b?.hotelId ? ' ' + b.hotelId : ''}${b?.roomId ? ' (real room)' : ''}`, r.s === 403 || r.s === 404, `${r.s} ${r.j?.error || ''}`);
}

// ---- A demo booking with the phone number of a real guest gets its own guest record.
const PHONE = `98${String(Date.now()).slice(-8)}`;
const realRoomFree = (await call('GET', '/rooms?hotelId=h-villa', A)).j?.at(-1);
const rb = await call('POST', '/bookings', A, { hotelId: 'h-villa', guestName: 'Real Guest', guestPhone: PHONE, idType: 'AADHAAR', idNumber: 'REAL-1111', checkInDate: plus(300), checkOutDate: plus(301), roomId: realRoomFree?.id, roomNumber: realRoomFree?.roomNumber, totalAmount: 1000 });
created.push(rb.j?.id);
const demoRoom = rooms.find((r) => r.hotelId === 'h-demo-1');
const dbk = await call('POST', '/bookings', D, { hotelId: 'h-demo-1', guestName: 'Demo Guest', guestPhone: PHONE, idType: 'PASSPORT', idNumber: 'DEMO-2222', checkInDate: plus(300), checkOutDate: plus(301), roomId: demoRoom.id, roomNumber: demoRoom.roomNumber, totalAmount: 1000 });
created.push(dbk.j?.id);
check('real + demo bookings with the same phone created', rb.s === 201 && dbk.s === 201, `${rb.s} ${rb.j?.error || ''} / ${dbk.s} ${dbk.j?.error || ''}`);
const g = await q(`SELECT g.organizationId, g.idNumber FROM bookings b JOIN guests g ON g.id = b.guestId WHERE b.id IN (?, ?) ORDER BY b.hotelId`, [dbk.j?.id, rb.j?.id]);
check('two separate guest records, one per organization', g.length === 2 && g[0].organizationId === 'org-demo' && g[1].organizationId === 'org-resortos', JSON.stringify(g));
check("real guest's ID details untouched by the demo booking", g[1]?.idNumber === 'REAL-1111', g[1]?.idNumber);

// ---- What the real admin sees: nothing of the demo.
const rh = (await call('GET', '/hotels', A)).j;
check('real admin: hotel list is the two real hotels', JSON.stringify((rh || []).map((x) => x.id).sort()) === JSON.stringify(['h-navkar', 'h-villa']), JSON.stringify(rh?.map((x) => x.id)));
for (const p of ['/rooms?hotelId=all', '/bookings?hotelId=all', '/staff', '/expenses', '/folios']) {
  const r = await call('GET', p, A);
  check(`real admin: GET ${p} has no demo rows`, r.s === 200 && only(r.j, REAL), `${r.s}`);
}
check('real admin: managers list has no demo managers', ((await call('GET', '/managers', A)).j || []).every((m) => !m.email.endsWith('@demo.com')));
check('real admin cannot open a demo hotel', (await call('GET', '/rooms?hotelId=h-demo-1', A)).s === 403);

// ---- Demo manager: pinned to their own demo hotel.
const m1rooms = (await call('GET', '/rooms?hotelId=all', M1)).j;
check('manager1 "all" is only Demo Hotel 1', only(m1rooms, ['h-demo-1']) && m1rooms.length === 15, m1rooms?.length);
check('manager1 cannot open Demo Hotel 2', (await call('GET', '/rooms?hotelId=h-demo-2', M1)).s === 403);
check('manager1 cannot open a real hotel', (await call('GET', '/rooms?hotelId=h-villa', M1)).s === 403);

// ---- Expiry: when the end time passes, the session stops and sign-in is refused.
const T = (await lg('test5.admin@demo.com', 'ADMIN')).j;
check('test5 starts a 5-minute clock', Math.abs(Date.parse(T?.user?.trialEndsAt) - Date.now() - 5 * 60_000) < 30_000, T?.user?.trialEndsAt);
check('test5 works before the end', (await call('GET', '/rooms', T?.token)).s === 200);
await q(`UPDATE organizations SET trialEndsAt = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND) WHERE id = 'org-trial-test'`);
const after = await call('GET', '/rooms', T?.token);
check('after the end: open session gets 401 TRIAL_EXPIRED', after.s === 401 && after.j?.code === 'TRIAL_EXPIRED', `${after.s} ${JSON.stringify(after.j)}`);
const relog = await lg('test5.admin@demo.com', 'ADMIN');
check('after the end: sign-in refused with the expiry message', relog.s === 403 && /expired/i.test(relog.j?.error || ''), `${relog.s} ${relog.j?.error}`);
const relogM = await lg('test5.manager@demo.com', 'MANAGER');
check('after the end: every account of the org refused', relogM.s === 403, `${relogM.s}`);
check('other organizations unaffected', (await call('GET', '/rooms', D)).s === 200 && (await call('GET', '/rooms', A)).s === 200);

// ---- Clean up this run's bookings (and their guests).
for (const id of created.filter(Boolean)) {
  const [b] = await q('SELECT guestId FROM bookings WHERE id = ?', [id]);
  await q('DELETE FROM booking_rooms WHERE bookingId = ?', [id]);
  await q('DELETE FROM payments WHERE bookingId = ?', [id]);
  await q('DELETE FROM invoices WHERE bookingId = ?', [id]);
  await q('DELETE FROM bookings WHERE id = ?', [id]);
  if (b?.guestId) await q('DELETE FROM guests WHERE id = ? AND NOT EXISTS (SELECT 1 FROM bookings WHERE guestId = ?)', [b.guestId, b.guestId]);
}
await q(`UPDATE organizations SET trialEndsAt = NULL WHERE id IN ('org-demo', 'org-trial-test')`);
await db.end();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
