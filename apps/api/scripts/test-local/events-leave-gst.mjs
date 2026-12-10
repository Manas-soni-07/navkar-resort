// LOCAL copy only (port 3100): room on check-out date, overstay holds the room, GST inside the amount, events book only their rooms, leave.
const BASE = 'http://127.0.0.1:3100/api/m';
const call = async (m, p, t, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
let pass = 0, fail = 0;
const check = (n, ok, x = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  -> ' + x : ''}`); };
const h = await call('GET', '/health');
if (!JSON.stringify(h.j).includes('resortos_dev')) throw new Error('not local copy');
const login = async (e, role) => (await call('POST', '/auth/login', null, { email: e, password: 'LocalTest#2026', role })).j?.token;
const A = await login('admin@resortos.com', 'ADMIN');
const V = await login('manager.villa@resortos.com', 'MANAGER');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const plus = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const created = [];
const book = async (tok, body) => { const r = await call('POST', '/bookings', tok, body); if (r.j?.id) created.push(r.j.id); return r; };
const villaRooms = (await call('GET', '/rooms?hotelId=h-villa', A)).j;

// pick a date window far ahead that has no bookings at all in the Villa
const all = (await call('GET', '/bookings?hotelId=h-villa', A)).j.filter((b) => ['confirmed', 'pending', 'checked_in'].includes(b.status));
let d0 = 40;
while (all.some((b) => b.checkInDate < plus(d0 + 6) && b.checkOutDate > plus(d0))) d0 += 7;

// 1. Room free on the guest's check-out date (stay ending on d0+1, new walk-in starting d0+1)
const r1 = villaRooms[0];
const stay = await book(V, { hotelId: 'h-villa', guestName: 'Leaving Guest', checkInDate: plus(d0), checkOutDate: plus(d0 + 1), roomId: r1.id, roomNumber: r1.roomNumber, totalAmount: 1000 });
check('stay booked', stay.s === 201, `${stay.s} ${stay.j?.error || ''}`);
const next = await book(V, { hotelId: 'h-villa', guestName: 'Arriving Guest', checkInDate: plus(d0 + 1), checkOutDate: plus(d0 + 2), roomId: r1.id, roomNumber: r1.roomNumber, totalAmount: 1000 });
check('same room bookable on the check-out date', next.s === 201, `${next.s} ${next.j?.error || ''}`);

// 2. A checked-in guest keeps the room until checked out, even after the check-out date has come.
//    (The room is offered again as soon as Check-Out is pressed.) GST is inside the amount entered.
// rooms held on some day of [plus(-2), plus(1)) - checked-in stays always hold today (server rule)
const busyToday = new Set(
  all
    .filter((b) => b.status === 'checked_in' || (b.checkInDate < plus(1) && b.checkOutDate > plus(-2)))
    .flatMap((b) => [...(b.roomIds || []), ...(b.roomId ? [b.roomId] : [])])
);
const r2 = villaRooms.find((r) => r.id !== r1.id && !busyToday.has(r.id));
const past = await book(V, { hotelId: 'h-villa', guestName: 'Overstay Guest', checkInDate: plus(-2), checkOutDate: today, roomId: r2.id, roomNumber: r2.roomNumber, status: 'checked_in', totalAmount: 2000, depositPaid: 0 });
check('checked-in stay ending today', past.s === 201, `${past.s} ${past.j?.error || ''}`);
const folio2 = (await call('GET', '/folios?hotelId=h-villa', A)).j.find((f) => f.bookingId === past.j.id);
check('GST 5% is inside the amount entered', folio2 && folio2.taxAmount === Math.round(2000 - 2000 / 1.05) && folio2.totalAmount === 2000, JSON.stringify({ tax: folio2?.taxAmount, total: folio2?.totalAmount }));
const walk = await book(V, { hotelId: 'h-villa', guestName: 'Same Day Walk-in', checkInDate: today, checkOutDate: plus(1), roomId: r2.id, roomNumber: r2.roomNumber, status: 'checked_in', totalAmount: 1000, depositPaid: 0 });
check('room NOT offered while the guest is still checked in', walk.s === 409 && /Overstay Guest/.test(walk.j?.error || ''), `${walk.s} ${(walk.j?.error || '').split('\n')[0]}`);
await call('PATCH', `/bookings/${past.j.id}/checkout`, V);
const walk2 = await book(V, { hotelId: 'h-villa', guestName: 'Same Day Walk-in', checkInDate: today, checkOutDate: plus(1), roomId: r2.id, roomNumber: r2.roomNumber, status: 'checked_in', totalAmount: 1000, depositPaid: 0 });
check('room offered again once Check-Out is pressed', walk2.s === 201, `${walk2.s} ${walk2.j?.error || ''}`);
await call('PATCH', `/bookings/${walk2.j?.id}/checkout`, V);
const r2now = (await call('GET', '/rooms?hotelId=h-villa', A)).j.find((r) => r.id === r2.id);
check('check-out leaves the room available (no cleaning step)', r2now.status === 'available', r2now.status);

// 3. An event books only its chosen rooms; the rest of the hotel stays bookable
const ev = await book(V, { hotelId: 'h-villa', bookingType: 'event', eventName: 'Big Wedding', guestName: 'Host', guestPhone: '9000000077', checkInDate: plus(d0 + 3), checkOutDate: plus(d0 + 5), autoAssignRooms: 4, totalAmount: 250000, depositPaid: 50000, advanceAmount: 50000 });
check('event books only its 4 rooms', ev.s === 201 && ev.j.roomIds?.length === 4, `${ev.s} ${ev.j?.error || ev.j?.roomIds?.length}`);
const evb = (await call('GET', '/bookings?hotelId=h-villa', A)).j.find((b) => b.id === ev.j.id);
check('event amount is the lump sum', evb.totalAmount === 250000 && evb.depositPaid === 50000, JSON.stringify({ t: evb.totalAmount, d: evb.depositPaid }));
const rest = villaRooms.length - 4;
const others = await book(V, { hotelId: 'h-villa', guestName: 'Normal Guests', checkInDate: plus(d0 + 4), checkOutDate: plus(d0 + 5), autoAssignRooms: rest, totalAmount: 1 });
check(`the other ${rest} rooms are bookable on the event days`, others.s === 201 && others.j.roomIds?.length === rest, `${others.s} ${others.j?.error || others.j?.roomIds?.length}`);
const full = await book(V, { hotelId: 'h-villa', guestName: 'One Too Many', checkInDate: plus(d0 + 4), checkOutDate: plus(d0 + 5), autoAssignRooms: 1, totalAmount: 1 });
check('then the hotel is full for that night -> 409', full.s === 409, `${full.s} ${full.j?.error}`);
const evRoom = await book(V, { hotelId: 'h-villa', guestName: 'Event Room', checkInDate: plus(d0 + 3), checkOutDate: plus(d0 + 4), roomId: ev.j.roomIds[0], totalAmount: 1 });
check('an event room is refused, event named', evRoom.s === 409 && /Big Wedding \(event\)/.test(evRoom.j?.error || ''), `${evRoom.s} ${(evRoom.j?.error || '').split('\n')[0]}`);
const after = await book(V, { hotelId: 'h-villa', guestName: 'After Event', checkInDate: plus(d0 + 5), checkOutDate: plus(d0 + 6), autoAssignRooms: 2, totalAmount: 1 });
check('rooms free again from the event check-out date', after.s === 201, `${after.s} ${after.j?.error || ''}`);

// 4. "Book Whole Hotel" (older app versions) is refused with a clear message
const blk = await call('PATCH', `/bookings/${ev.j.id}/block-hotel`, V);
check('whole-hotel booking is gone', blk.s === 400 && /only the rooms you choose/.test(blk.j?.error || ''), `${blk.s} ${blk.j?.error || ''}`);

// 5. Planned leave
const staff = (await call('GET', '/staff?hotelId=h-villa', V)).j[0];
const lv = await call('PUT', `/staff/${staff.id}/leave`, V, { from: today, to: plus(365), dates: [plus(3), plus(4), plus(5)] });
check('plan 3 leave days', lv.s === 200 && lv.j.dates.length === 3, `${lv.s} ${lv.j?.error || ''}`);
const lvList = (await call('GET', `/leave?from=${today}&to=${plus(30)}`, V)).j.filter((r) => r.staffId === staff.id);
check('leave days listed', lvList.length === 3, JSON.stringify(lvList.map((r) => r.date)));
const att = (await call('GET', `/attendance?date=${plus(4)}`, V)).j.find((r) => r.staffId === staff.id);
check('on that day the staff member is On Leave by default', att?.status === 'on_leave', att?.status);
const lv2 = await call('PUT', `/staff/${staff.id}/leave`, V, { from: today, to: plus(365), dates: [plus(4)] });
const lvList2 = (await call('GET', `/leave?from=${today}&to=${plus(30)}`, V)).j.filter((r) => r.staffId === staff.id);
check('removing leave days works', lv2.s === 200 && lvList2.length === 1 && lvList2[0].date === plus(4), JSON.stringify(lvList2.map((r) => r.date)));
const navStaff = (await call('GET', '/staff?hotelId=all', A)).j.find((s) => s.hotelId === 'h-navkar');
check('villa manager cannot plan leave for navkar staff', (await call('PUT', `/staff/${navStaff.id}/leave`, V, { dates: [plus(3)] })).s === 403);
check('leave outside the window refused', (await call('PUT', `/staff/${staff.id}/leave`, V, { from: today, to: plus(10), dates: [plus(20)] })).s === 400);
await call('PUT', `/staff/${staff.id}/leave`, V, { from: today, to: plus(365), dates: [] });

// 6. Export no longer offers room type
const fields = (await call('GET', '/reports/guests/fields', A)).j;
check('export has no Room Type field', !fields.some((f) => f.key === 'roomType'));

for (const id of created) await call('PATCH', `/bookings/${id}/cancel`, A);
console.log(`\n${pass} passed, ${fail} failed`);
