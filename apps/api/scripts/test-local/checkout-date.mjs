// Check-out records the day the guest really left. LOCAL COPY ONLY (see core.mjs for setup).
//   node apps/api/scripts/test-local/checkout-date.mjs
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
const V = (await call('POST', '/auth/login', null, { email: 'manager.villa@resortos.com', password: PW, role: 'MANAGER' })).j?.token;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const plus = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// A room free from today for 3 nights
const rooms = (await call('GET', '/rooms?hotelId=h-villa', V)).j;
let stay = null;
for (const r of rooms) {
  const res = await call('POST', '/bookings', V, { hotelId: 'h-villa', guestName: 'Early Leaver', guestPhone: '9000022222', checkInDate: today, checkOutDate: plus(3), roomId: r.id, roomNumber: r.roomNumber, status: 'checked_in', totalAmount: 3000, depositPaid: 3000 });
  if (res.s === 201) { stay = res.j; break; }
}
check('checked-in stay for 3 nights', !!stay);
const co = await call('PATCH', `/bookings/${stay.id}/checkout`, V);
const after = (await call('GET', '/bookings?hotelId=h-villa', V)).j.find((b) => b.id === stay.id);
check('early check-out: check-out date becomes today', co.s === 200 && after?.checkOutDate === today && after?.status === 'checked_out', JSON.stringify({ s: co.s, d: after?.checkOutDate, st: after?.status }));
check('nights never shown as 0', after?.nightsCount >= 1, String(after?.nightsCount));

// Only a checked-in guest can be checked out: a future booking is refused and keeps its dates.
const fut = await call('POST', '/bookings', V, { hotelId: 'h-villa', guestName: 'Future Guest', checkInDate: plus(200), checkOutDate: plus(201), roomId: rooms[0].id, roomNumber: rooms[0].roomNumber, totalAmount: 1 });
const futCo = await call('PATCH', `/bookings/${fut.j?.id}/checkout`, V);
const fut2 = (await call('GET', '/bookings?hotelId=h-villa', V)).j.find((b) => b.id === fut.j?.id);
check('check-out of a future booking refused, dates kept', futCo.s === 400 && fut2?.status === 'confirmed' && fut2?.checkOutDate === plus(201), `${futCo.s} ${fut2?.status} ${fut2?.checkOutDate}`);
await call('PATCH', `/bookings/${fut.j?.id}/cancel`, V);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
