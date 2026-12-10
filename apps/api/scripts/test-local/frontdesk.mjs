// Front desk rules (v1.9.2). LOCAL COPY ONLY: refuses to run unless /health reports resortos_dev.
//   node apps/api/scripts/test-local/frontdesk.mjs        (BASE defaults to http://127.0.0.1:3100/api/m)
// Covers: amounts exactly as entered (GST included), walk-ins check in today only, a checked-in guest
// keeps the room until checked out, events book only their chosen rooms, editing a booking, moving a
// booking to another room, group check-in and check-out settlement (extras, discount, refund).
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
const brief = (r) => `${r.s} ${(r.j?.error || '').split('\n')[0]}`;

const h = await call('GET', '/health');
if (!JSON.stringify(h.j).includes('resortos_dev')) throw new Error('Refusing to run: the API is not using the local copy (resortos_dev).');
const A = (await call('POST', '/auth/login', null, { email: 'admin@resortos.com', password: PW, role: 'ADMIN' })).j?.token;
if (!A) throw new Error('admin login failed');

const H = 'h-navkar';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const plus = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const gstIn = (t) => Math.round(t - t / 1.05);
const created = [];
const book = async (body) => {
  const r = await call('POST', '/bookings', A, { hotelId: H, guestPhone: '9000033333', ...body });
  if (r.j?.id) created.push(r.j.id);
  return r;
};
const getBooking = async (id) => (await call('GET', `/bookings?hotelId=${H}`, A)).j.find((b) => b.id === id);
const getFolio = async (id) => (await call('GET', `/folios?hotelId=${H}`, A)).j.find((f) => f.bookingId === id);
const getRoom = async (id) => (await call('GET', `/rooms?hotelId=${H}`, A)).j.find((r) => r.id === id);

// Rooms nobody holds in [ci, co) by the app's rule (checked-in guests hold their room until checked out).
const rooms = (await call('GET', `/rooms?hotelId=${H}`, A)).j;
const allB = (await call('GET', `/bookings?hotelId=${H}`, A)).j;
const held = (b) => {
  if (b.status === 'confirmed' || b.status === 'pending') return [b.checkInDate, b.checkOutDate];
  if (b.status !== 'checked_in') return null;
  return [b.checkInDate < today ? b.checkInDate : today, b.checkOutDate > plus(1) ? b.checkOutDate : plus(1)];
};
const holdsRoom = (b, r) => b.roomId === r.id || (b.roomIds || []).includes(r.id);
const taken = new Set();
const freeFor = (ci, co, n) => {
  const out = rooms.filter(
    (r) => !taken.has(r.id) && !allB.some((b) => { const g = held(b); return g && holdsRoom(b, r) && ci < g[1] && co > g[0]; })
  ).slice(0, n);
  out.forEach((r) => taken.add(r.id));
  if (out.length < n) throw new Error(`not enough free rooms for ${ci}..${co}`);
  return out;
};
// A far-future window with no bookings at all, for the event tests.
let F = 150;
while (allB.some((b) => b.status !== 'cancelled' && b.status !== 'checked_out' && b.checkInDate < plus(F + 4) && b.checkOutDate > plus(F))) F += 5;

// ---------- 1. Walk-in: exactly what was typed, GST included, guests saved ----------
const [r1, r2, r3, r4, r5, r6, g1, g2, g3, g4] = freeFor(plus(-2), plus(8), 10);
const w1 = await book({ guestName: 'FD Walk-in', status: 'checked_in', checkInDate: today, checkOutDate: plus(2), roomId: r1.id, roomNumber: r1.roomNumber, totalAmount: 3000, depositPaid: 1000, numberOfGuests: 3 });
check('walk-in checked in today', w1.s === 201, brief(w1));
let b1 = await getBooking(w1.j.id);
check('amounts saved exactly as typed', b1.totalAmount === 3000 && b1.depositPaid === 1000 && b1.paymentStatus === 'partial', JSON.stringify({ t: b1.totalAmount, d: b1.depositPaid, p: b1.paymentStatus }));
check('number of guests saved', b1.numberOfGuests === 3, String(b1.numberOfGuests));
let f1 = await getFolio(w1.j.id);
check('bill = amount entered, GST inside it (nothing added)', f1.totalAmount === 3000 && f1.taxAmount === gstIn(3000) && f1.paidAmount === 1000 && f1.balanceDue === 2000 && f1.status === 'open', JSON.stringify({ t: f1.totalAmount, tax: f1.taxAmount, p: f1.paidAmount, bal: f1.balanceDue, st: f1.status }));
check('walk-in for a later date refused', (await book({ guestName: 'Future Walk', status: 'checked_in', checkInDate: plus(1), checkOutDate: plus(2), roomId: r5.id, totalAmount: 1 })).s === 400);
check('advance more than total refused', (await book({ guestName: 'Too Much', checkInDate: plus(30), checkOutDate: plus(31), roomId: r5.id, totalAmount: 1000, depositPaid: 2000 })).s === 400);
check('missing total amount refused', (await book({ guestName: 'No Total', checkInDate: plus(30), checkOutDate: plus(31), roomId: r5.id })).s === 400);

// ---------- 2. A checked-in guest keeps the room until checked out ----------
const over = await book({ guestName: 'FD Overstay', status: 'checked_in', checkInDate: plus(-2), checkOutDate: today, roomId: r2.id, roomNumber: r2.roomNumber, totalAmount: 2000, depositPaid: 0 });
check('checked-in stay whose check-out date is today', over.s === 201, brief(over));
const into = await book({ guestName: 'Next Walk-in', status: 'checked_in', checkInDate: today, checkOutDate: plus(1), roomId: r2.id, roomNumber: r2.roomNumber, totalAmount: 1 });
check('room still has the guest -> walk-in refused, guest named', into.s === 409 && /still has a guest: FD Overstay/.test(into.j?.error || ''), brief(into));
const advToday = await book({ guestName: 'Advance Today', checkInDate: today, checkOutDate: plus(1), roomId: r2.id, totalAmount: 1 });
check('advance booking for today on that room refused', advToday.s === 409, brief(advToday));
const advTomorrow = await book({ guestName: 'Advance Tomorrow', checkInDate: plus(1), checkOutDate: plus(2), roomId: r2.id, totalAmount: 1 });
check('booking from tomorrow on that room allowed', advTomorrow.s === 201, brief(advTomorrow));
await call('PATCH', `/bookings/${advTomorrow.j?.id}/cancel`, A);
const coOver = await call('PATCH', `/bookings/${over.j.id}/checkout`, A, { paymentMethod: 'cash' });
check('overstay checked out (collects the full 2000)', coOver.s === 200 && coOver.j.total === 2000 && coOver.j.collected === 2000, JSON.stringify(coOver.j));
const after = await book({ guestName: 'After Overstay', status: 'checked_in', checkInDate: today, checkOutDate: plus(1), roomId: r2.id, roomNumber: r2.roomNumber, totalAmount: 1500, depositPaid: 1500 });
check('room free once the guest is checked out', after.s === 201, brief(after));

// ---------- 3. Edit a booking ----------
const e1 = await call('PATCH', `/bookings/${w1.j.id}`, A, { totalAmount: 3500, depositPaid: 1500, guestName: 'FD Walk-in Edited', numberOfGuests: 2 });
check('edit amounts and name', e1.s === 200, brief(e1));
b1 = await getBooking(w1.j.id);
f1 = await getFolio(w1.j.id);
check('edit saved on the booking', b1.guestName === 'FD Walk-in Edited' && b1.totalAmount === 3500 && b1.depositPaid === 1500 && b1.numberOfGuests === 2, JSON.stringify({ n: b1.guestName, t: b1.totalAmount, d: b1.depositPaid, g: b1.numberOfGuests }));
check('open bill follows the edit', f1.totalAmount === 3500 && f1.paidAmount === 1500 && f1.balanceDue === 2000 && f1.taxAmount === gstIn(3500), JSON.stringify({ t: f1.totalAmount, p: f1.paidAmount, bal: f1.balanceDue, tax: f1.taxAmount }));
check('edit: advance more than total refused', (await call('PATCH', `/bookings/${w1.j.id}`, A, { totalAmount: 100, depositPaid: 500 })).s === 400);
check('edit: 0 guests refused', (await call('PATCH', `/bookings/${w1.j.id}`, A, { numberOfGuests: 0 })).s === 400);
check('edit: checked-in guest cannot move check-in to the future', (await call('PATCH', `/bookings/${w1.j.id}`, A, { checkInDate: plus(1), checkOutDate: plus(3) })).s === 400);
const blocker = await book({ guestName: 'FD Blocker', checkInDate: plus(2), checkOutDate: plus(3), roomId: r1.id, roomNumber: r1.roomNumber, totalAmount: 1 });
check('booking right after the stay allowed', blocker.s === 201, brief(blocker));
const ext = await call('PATCH', `/bookings/${w1.j.id}`, A, { checkOutDate: plus(3) });
check('extending into another booking refused, booking named', ext.s === 409 && /FD Blocker/.test(ext.j?.error || ''), brief(ext));
await call('PATCH', `/bookings/${blocker.j.id}/cancel`, A);
const ext2 = await call('PATCH', `/bookings/${w1.j.id}`, A, { checkOutDate: plus(3) });
check('extending the stay once the room is free', ext2.s === 200 && (await getBooking(w1.j.id)).checkOutDate === plus(3), brief(ext2));

// ---------- 4. Move a booking to another room ----------
const x = await book({ guestName: 'FD Mover', checkInDate: plus(5), checkOutDate: plus(6), roomId: r3.id, roomNumber: r3.roomNumber, totalAmount: 1000 });
const y = await book({ guestName: 'FD Holder', checkInDate: plus(5), checkOutDate: plus(6), roomId: r5.id, roomNumber: r5.roomNumber, totalAmount: 1000 });
check('two advance bookings saved', x.s === 201 && y.s === 201, `${brief(x)} | ${brief(y)}`);
const mv = await call('PATCH', `/bookings/${x.j.id}/reassign`, A, { newRoomId: r4.id, newRoomNumber: r4.roomNumber });
check('move to a free room', mv.s === 200 && (await getBooking(x.j.id)).roomId === r4.id, brief(mv));
const mvClash = await call('PATCH', `/bookings/${x.j.id}/reassign`, A, { newRoomId: r5.id, newRoomNumber: r5.roomNumber });
check('move to a booked room refused, booking named', mvClash.s === 409 && /FD Holder/.test(mvClash.j?.error || ''), brief(mvClash));
const villaRoom = (await call('GET', '/rooms?hotelId=h-villa', A)).j[0];
check('move to another hotel\'s room refused', (await call('PATCH', `/bookings/${x.j.id}/reassign`, A, { newRoomId: villaRoom.id, newRoomNumber: villaRoom.roomNumber })).s === 400);
const mvIn = await call('PATCH', `/bookings/${w1.j.id}/reassign`, A, { newRoomId: r6.id, newRoomNumber: r6.roomNumber });
f1 = await getFolio(w1.j.id);
const r6now = await getRoom(r6.id);
check('guest in house moved: bill and room follow', mvIn.s === 200 && f1.roomNumber === r6.roomNumber && r6now.status === 'occupied', `${brief(mvIn)} bill=${f1.roomNumber} room=${r6now.status}`);
const intoOld = await book({ guestName: 'Old Room Walk-in', status: 'checked_in', checkInDate: today, checkOutDate: plus(1), roomId: r1.id, roomNumber: r1.roomNumber, totalAmount: 1, depositPaid: 1 });
check('the old room is free after the move', intoOld.s === 201, brief(intoOld));

// ---------- 5. Events book only their chosen rooms ----------
const [e1r, e2r, e3r, n1] = freeFor(plus(F), plus(F + 2), 4);
const ev = await book({ bookingType: 'event', eventName: 'FD Wedding', guestName: 'FD Host', checkInDate: plus(F), checkOutDate: plus(F + 2), roomIds: [e1r.id, e2r.id, e3r.id], totalAmount: 250000, depositPaid: 50000 });
check('event books 3 chosen rooms', ev.s === 201 && ev.j.roomIds?.length === 3, brief(ev));
const evb = await getBooking(ev.j.id);
check('event amount and advance as typed', evb.totalAmount === 250000 && evb.depositPaid === 50000 && evb.bookingType === 'event', JSON.stringify({ t: evb.totalAmount, d: evb.depositPaid }));
const normal = await book({ guestName: 'FD Normal Same Days', checkInDate: plus(F), checkOutDate: plus(F + 1), roomId: n1.id, roomNumber: n1.roomNumber, totalAmount: 2000 });
check('other rooms still bookable on the event days', normal.s === 201, brief(normal));
const auto = await book({ guestName: 'FD Auto Same Days', checkInDate: plus(F), checkOutDate: plus(F + 1), autoAssignRooms: 5, totalAmount: 5000 });
check('5 more rooms auto-booked on the event days', auto.s === 201 && auto.j.roomIds?.length === 5 && !auto.j.roomIds.some((id) => [e1r.id, e2r.id, e3r.id].includes(id)), brief(auto));
const onEvent = await book({ guestName: 'FD Clash', checkInDate: plus(F + 1), checkOutDate: plus(F + 2), roomId: e2r.id, roomNumber: e2r.roomNumber, totalAmount: 1 });
check('an event room is refused, event named', onEvent.s === 409 && /FD Wedding \(event\)/.test(onEvent.j?.error || ''), brief(onEvent));
check('event with no rooms refused', (await book({ bookingType: 'event', eventName: 'No Rooms', guestName: 'H', checkInDate: plus(F + 10), checkOutDate: plus(F + 11), totalAmount: 1 })).s === 400);
const evAuto = await book({ bookingType: 'event', eventName: 'FD Party', guestName: 'H2', checkInDate: plus(F + 10), checkOutDate: plus(F + 11), autoAssignRooms: 2, totalAmount: 9000 });
check('event with "2 rooms" gets 2 rooms', evAuto.s === 201 && evAuto.j.roomIds?.length === 2, brief(evAuto));
check('"Book Whole Hotel" is gone', (await call('PATCH', `/bookings/${ev.j.id}/block-hotel`, A)).s === 400);
const chg = await call('PUT', `/bookings/${ev.j.id}/rooms`, A, { roomIds: [e1r.id, e2r.id] });
check('event rooms changed to 2', chg.s === 200 && chg.j.roomIds?.length === 2, brief(chg));
const freed = await book({ guestName: 'FD Freed Room', checkInDate: plus(F), checkOutDate: plus(F + 1), roomId: e3r.id, roomNumber: e3r.roomNumber, totalAmount: 1 });
check('the room taken off the event is free again', freed.s === 201, brief(freed));

// ---------- 6. Group check-in ----------
const grp = await book({ guestName: 'FD Group', checkInDate: today, checkOutDate: plus(1), roomIds: [g1.id, g2.id], totalAmount: 6000, depositPaid: 2000 });
check('group booking for today (2 rooms)', grp.s === 201 && grp.j.roomIds?.length === 2, brief(grp));
const gci = await call('PATCH', `/bookings/${grp.j.id}/checkin`, A, {});
const gb = await getBooking(grp.j.id);
const gf = await getFolio(grp.j.id);
const [g1now, g2now] = [await getRoom(g1.id), await getRoom(g2.id)];
check('group checked in: both rooms occupied', gci.s === 200 && gb.status === 'checked_in' && g1now.status === 'occupied' && g2now.status === 'occupied', `${brief(gci)} ${gb?.status} ${g1now.status}/${g2now.status}`);
check('group bill: one bill, GST inside, advance paid', gf && gf.totalAmount === 6000 && gf.taxAmount === gstIn(6000) && gf.paidAmount === 2000, JSON.stringify({ t: gf?.totalAmount, tax: gf?.taxAmount, p: gf?.paidAmount, rooms: gf?.roomNumber }));
check('checking in twice is harmless', (await call('PATCH', `/bookings/${grp.j.id}/checkin`, A, {})).s === 200);

// ---------- 7. Check-out settles the bill ----------
const co1 = await call('PATCH', `/bookings/${w1.j.id}/checkout`, A, { extras: [{ description: 'Lunch', amount: 500 }], discount: 200, paymentMethod: 'Cash' });
check('check-out: total = 3500 + 500 - 200, collect 3800 - 1500', co1.s === 200 && co1.j.total === 3800 && co1.j.advance === 1500 && co1.j.collected === 2300 && co1.j.refund === 0, JSON.stringify(co1.j));
f1 = await getFolio(w1.j.id);
b1 = await getBooking(w1.j.id);
check('bill settled: paid in full, GST inside', f1.status === 'settled' && f1.totalAmount === 3800 && f1.paidAmount === 3800 && f1.balanceDue === 0 && f1.taxAmount === gstIn(3800) && f1.discountAmount === 200 && f1.paymentMethod === 'Cash', JSON.stringify({ st: f1.status, t: f1.totalAmount, p: f1.paidAmount, tax: f1.taxAmount, disc: f1.discountAmount, m: f1.paymentMethod }));
check('booking closed: checked out today, paid', b1.status === 'checked_out' && b1.checkOutDate === today && b1.paymentStatus === 'paid', JSON.stringify({ st: b1.status, co: b1.checkOutDate, p: b1.paymentStatus }));
check('check-out twice refused', (await call('PATCH', `/bookings/${w1.j.id}/checkout`, A, {})).s === 400);
check('check-out of a booking not checked in refused', (await call('PATCH', `/bookings/${x.j.id}/checkout`, A, {})).s === 400);
check('closed booking cannot be edited', (await call('PATCH', `/bookings/${w1.j.id}`, A, { totalAmount: 1 })).s === 400);
const co2 = await call('PATCH', `/bookings/${after.j.id}/checkout`, A, { discount: 300, paymentMethod: 'UPI' });
check('discount after full advance -> refund', co2.s === 200 && co2.j.total === 1200 && co2.j.refund === 300 && co2.j.collected === 0, JSON.stringify(co2.j));
const co3 = await call('PATCH', `/bookings/${grp.j.id}/checkout`, A, { paymentMethod: 'card' });
const [g1after, g2after] = [await getRoom(g1.id), await getRoom(g2.id)];
check('group check-out frees both rooms', co3.s === 200 && co3.j.collected === 4000 && g1after.status === 'available' && g2after.status === 'available', `${JSON.stringify(co3.j)} ${g1after.status}/${g2after.status}`);

// ---------- 8. Money: what was received ----------
const mine = new Set(created);
const folios = (await call('GET', `/folios?hotelId=${H}`, A)).j.filter((f) => mine.has(f.bookingId));
const received = folios.reduce((s, f) => s + (f.paidAmount || 0), 0);
// w1 3800 + overstay 2000 + after 1200 + group 6000 + old-room 1 = 13001 (settled or advance on open bills)
check('collections = money actually received', received === 13001, String(received));

// ---------- 9. Cancel: only bookings not checked in yet (money received never drops out) ----------
const cIn = await call('PATCH', `/bookings/${intoOld.j.id}/cancel`, A);
check('guest in house cannot be cancelled (check out instead)', cIn.s === 400 && /checked in/.test(cIn.j?.error || '') && (await getBooking(intoOld.j.id)).status === 'checked_in', brief(cIn));
const cOut = await call('PATCH', `/bookings/${w1.j.id}/cancel`, A);
check('checked-out stay cannot be cancelled, its bill stays', cOut.s === 400 && (await getBooking(w1.j.id)).status === 'checked_out' && !!(await getFolio(w1.j.id)), brief(cOut));
const adv9 = await book({ guestName: 'FD Cancel Me', checkInDate: plus(30), checkOutDate: plus(31), autoAssignRooms: 1, totalAmount: 1000, depositPaid: 500 });
const c9 = await call('PATCH', `/bookings/${adv9.j?.id}/cancel`, A);
check('advance booking cancelled', adv9.s === 201 && c9.s === 200 && (await getBooking(adv9.j.id)).status === 'cancelled', `${adv9.s} ${brief(c9)}`);
check('cancelling twice is harmless', (await call('PATCH', `/bookings/${adv9.j?.id}/cancel`, A)).s === 200);

// ---------- clean up (local copy) ----------
for (const id of created) {
  const b = await getBooking(id);
  if (!b) continue;
  if (b.status === 'checked_in') await call('PATCH', `/bookings/${id}/checkout`, A, {});
  else if (b.status === 'confirmed' || b.status === 'pending') await call('PATCH', `/bookings/${id}/cancel`, A);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
