// Core regression test for /api/m. LOCAL COPY ONLY: refuses to run unless /health reports the
// local database (resortos_dev). Start the API against the local MySQL copy first, e.g.
//   DATABASE_URL=<local copy> npx next dev -p 3100     then
//   node apps/api/scripts/test-local/core.mjs            (BASE defaults to http://127.0.0.1:3100/api/m)
// Test users must have the password in TEST_PASSWORD (default LocalTest#2026) in the local copy.
const BASE = process.env.BASE || 'http://127.0.0.1:3100/api/m';
// Unique per run, so stays left by earlier runs are never mistaken for this one.
const CORE_GUEST = `Core Walk-in ${Date.now().toString(36)}`;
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

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const plus = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const created = [];

// ---- Auth
const lg = (email, role, pw = PW) => call('POST', '/auth/login', null, { email, password: pw, role });
const la = await lg('admin@resortos.com', 'ADMIN');
const lv = await lg('manager.villa@resortos.com', 'MANAGER');
check('admin + manager log in', la.s === 200 && lv.s === 200);
const A = la.j?.token, V = lv.j?.token;
check('wrong role refused', (await lg('manager.villa@resortos.com', 'ADMIN')).s === 403);
check('wrong password refused', (await lg('admin@resortos.com', 'ADMIN', 'admin123')).s === 401);
check('no token -> 401', (await call('GET', '/rooms')).s === 401);
check('forged token -> 401', (await call('GET', '/rooms', null).then(() => call('GET', '/rooms', V + 'x'))).s === 401);
check('/auth/me is the caller', (await call('GET', '/auth/me', V)).j?.user?.email === 'manager.villa@resortos.com');

// ---- Hotel isolation / admin-only
const hotelsOf = (rows) => [...new Set((rows || []).map((r) => r.hotelId))].join(',');
check('manager "all" is pinned to own hotel', hotelsOf((await call('GET', '/rooms?hotelId=all', V)).j) === 'h-villa');
check('manager cannot read another hotel', (await call('GET', '/rooms?hotelId=h-navkar', V)).s === 403);
for (const [m, p] of [['GET', '/managers'], ['GET', '/salary-advances'], ['GET', '/salaries'], ['GET', '/reports/guests/fields'], ['POST', '/hotels']]) {
  check(`manager blocked: ${m} ${p}`, (await call(m, p, V, m === 'POST' ? {} : undefined)).s === 403);
}
check('admin sees both hotels', hotelsOf((await call('GET', '/rooms?hotelId=all', A)).j).split(',').length === 2);

// ---- Rooms: availability from bookings + dates only
const all = (await call('GET', '/bookings?hotelId=h-villa', A)).j.filter((b) => ['confirmed', 'pending', 'checked_in'].includes(b.status));
let d0 = 120;
while (all.some((b) => b.checkInDate < plus(d0 + 4) && b.checkOutDate > plus(d0))) d0 += 5;
const rooms = (await call('GET', '/rooms?hotelId=h-villa', V)).j;

// A walk-in checks in today, into a room nobody holds today (the server refuses held rooms).
let w = null, ra = null;
for (const r of rooms) {
  const res = await call('POST', '/bookings', V, { hotelId: 'h-villa', guestName: CORE_GUEST, guestPhone: '9000011111', checkInDate: today, checkOutDate: plus(2), roomId: r.id, roomNumber: r.roomNumber, status: 'checked_in', totalAmount: 3000, depositPaid: 1000 });
  if (res.s === 201) { w = res; ra = r; break; }
}
created.push(w?.j?.id);
check('single-room booking (checked in)', w?.s === 201, `${w?.s} ${w?.j?.error || ''}`);
const [rb, rc] = rooms.filter((r) => r.id !== ra?.id);
const folio = (await call('GET', '/folios?hotelId=h-villa', V)).j.find((f) => f.bookingId === w.j.id);
check('bill = amount entered, GST 5% inside it', folio?.taxAmount === Math.round(3000 - 3000 / 1.05) && folio?.totalAmount === 3000 && folio?.balanceDue === 2000, JSON.stringify({ t: folio?.taxAmount, tot: folio?.totalAmount, bal: folio?.balanceDue }));
check('room shows occupied', (await call('GET', '/rooms?hotelId=h-villa', V)).j.find((r) => r.id === ra.id)?.status === 'occupied');
const clash = await call('POST', '/bookings', V, { hotelId: 'h-villa', guestName: 'Clash', checkInDate: plus(1), checkOutDate: plus(3), roomId: ra.id, roomNumber: ra.roomNumber, totalAmount: 1 });
check('overlapping booking on the same room -> 409', clash.s === 409, `${clash.s}`);
const onCheckout = await call('POST', '/bookings', V, { hotelId: 'h-villa', guestName: 'Next Guest', checkInDate: plus(2), checkOutDate: plus(3), roomId: ra.id, roomNumber: ra.roomNumber, totalAmount: 1 });
created.push(onCheckout.j?.id);
check('same room free on the check-out date', onCheckout.s === 201, `${onCheckout.s} ${onCheckout.j?.error || ''}`);

const adv = await call('POST', '/bookings', V, { hotelId: 'h-villa', guestName: 'Core Advance', checkInDate: plus(d0), checkOutDate: plus(d0 + 1), roomIds: [rb.id, rc.id], totalAmount: 5000 });
created.push(adv.j?.id);
check('advance booking holds 2 chosen rooms', adv.s === 201 && adv.j.roomIds?.length === 2, `${adv.s} ${adv.j?.error || ''}`);
check('booking into a held room -> 409', (await call('POST', '/bookings', V, { hotelId: 'h-villa', guestName: 'X', checkInDate: plus(d0), checkOutDate: plus(d0 + 1), roomId: rb.id, roomNumber: rb.roomNumber, totalAmount: 1 })).s === 409);
await call('PATCH', `/bookings/${adv.j.id}/cancel`, V);
const freed = await call('POST', '/bookings', V, { hotelId: 'h-villa', guestName: 'After Cancel', checkInDate: plus(d0), checkOutDate: plus(d0 + 1), roomId: rb.id, roomNumber: rb.roomNumber, totalAmount: 1 });
created.push(freed.j?.id);
check('cancelling frees the rooms', freed.s === 201, `${freed.s} ${freed.j?.error || ''}`);

// Export the stay while the guest is in house (check-out sets the real departure day).
const ex = await call('GET', `/reports/guests/export?hotelId=h-villa&from=${today}&to=${today}&fields=guestName,roomNumber,rooms,nights&format=json`, A);
const exRow = ex.j?.records?.find((r) => r.guestName === CORE_GUEST);
check('export JSON has the stay', exRow?.roomNumber === ra.roomNumber && exRow?.nights === 2, JSON.stringify(exRow));

const co = await call('PATCH', `/bookings/${w.j.id}/checkout`, V);
const raAfter = (await call('GET', '/rooms?hotelId=h-villa', V)).j.find((r) => r.id === ra.id);
check('check-out -> room available (no cleaning step)', co.s === 200 && raAfter.status === 'available', raAfter.status);

// ---- Attendance
const staff = (await call('GET', '/staff?hotelId=h-villa', V)).j[0];
check('mark today present', (await call('POST', '/attendance', V, { staffId: staff.id, status: 'present' })).j?.date === today);
check('mark a past day absent', (await call('POST', '/attendance', V, { staffId: staff.id, status: 'absent', date: plus(-1) })).s === 200);
check('future attendance refused', (await call('POST', '/attendance', V, { staffId: staff.id, status: 'present', date: plus(2) })).s === 400);
check('attendance without staffId -> 400', (await call('POST', '/attendance', V, { status: 'present' })).s === 400);

// ---- Salary advances (admin)
const st = await call('POST', '/staff', A, { hotelId: 'h-villa', fullName: `Core Test Staff ${Date.now() % 10000}`, role: 'Helper', monthlySalary: 12000 });
check('advance without staff refused', (await call('POST', '/salary-advances', A, { amount: 500 })).s === 400);
let okAdv = 0;
for (let i = 1; i <= 3; i++) if ((await call('POST', '/salary-advances', A, { staffId: st.j.id, amount: 500, advanceDate: `${today.slice(0, 8)}0${i}` })).s === 201) okAdv++;
check('3 advances in a month allowed', okAdv === 3);
check('4th advance in the month refused', (await call('POST', '/salary-advances', A, { staffId: st.j.id, amount: 500, advanceDate: `${today.slice(0, 8)}05` })).s === 409);
const sal = (await call('GET', '/salaries?hotelId=h-villa', A)).j.find((r) => r.staffId === st.j.id);
check('payroll deducts the advances', sal?.advanceDeductions === 1500 && sal?.baseSalary === 12000, JSON.stringify({ d: sal?.advanceDeductions }));

// ---- Export
const fields = (await call('GET', '/reports/guests/fields', A)).j;
check('export fields: ID number yes, room type no', fields.some((f) => f.key === 'idNumber') && !fields.some((f) => f.key === 'roomType'));

for (const id of created.filter(Boolean)) await call('PATCH', `/bookings/${id}/cancel`, A);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
