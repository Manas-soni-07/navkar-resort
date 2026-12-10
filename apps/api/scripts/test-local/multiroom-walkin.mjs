// LOCAL copy only (port 3100): one guest, several rooms, walk-in check-in + export.
const BASE = 'http://127.0.0.1:3100/api/m';
const call = async (m, p, t, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
let pass = 0, fail = 0;
const check = (n, ok, x = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  -> ' + x : ''}`); };
const h = await call('GET', '/health');
if (!JSON.stringify(h.j).includes('resortos_dev')) throw new Error('not local copy');
const login = async (e, role) => (await call('POST', '/auth/login', null, { email: e, password: 'LocalTest#2026', role })).j?.token;
const A = await login('admin@resortos.com', 'ADMIN');
const N = await login('manager.navkar@resortos.com', 'MANAGER');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const plus = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

const free = (await call('GET', '/rooms?hotelId=h-navkar', N)).j;
const bookings = (await call('GET', '/bookings?hotelId=h-navkar', N)).j;
// Rooms held from today to plus(2): advance bookings by their dates, checked-in guests until checked out.
const range = (b) =>
  b.status === 'confirmed' || b.status === 'pending'
    ? [b.checkInDate, b.checkOutDate]
    : b.status === 'checked_in'
    ? [b.checkInDate < today ? b.checkInDate : today, b.checkOutDate > plus(1) ? b.checkOutDate : plus(1)]
    : null;
const held = new Set(
  bookings
    .filter((b) => { const g = range(b); return g && g[0] < plus(2) && g[1] > today; })
    .flatMap((b) => [...(b.roomIds || []), ...(b.roomId ? [b.roomId] : [])])
);
// A name unique to this run: the export below lists every stay of today, earlier runs included.
const GUEST = 'Multi Room Family ' + Date.now().toString(36).slice(-5);
const two = free.filter((r) => !held.has(r.id)).slice(0, 2);
const wk = await call('POST', '/bookings', N, {
  hotelId: 'h-navkar', guestName: GUEST, guestPhone: '9755876669', guestEmail: '', roomCategory: two[0].category,
  roomIds: two.map((r) => r.id), totalRooms: 2, checkInDate: today, checkOutDate: plus(2), nightsCount: 2, numberOfGuests: 4,
  status: 'checked_in', totalAmount: 11200, depositPaid: 5000, paymentStatus: 'partial',
  guestKyc: { idType: 'Aadhaar Card', idNumber: 'XXXX XXXX 1234', cityOfOrigin: 'Sanawad' }, idType: 'Aadhaar Card', idNumber: 'XXXX XXXX 1234', city: 'Sanawad',
});
check('2-room walk-in accepted', wk.s === 201 && wk.j.roomIds?.length === 2 && !!wk.j.folioId, `${wk.s} ${wk.j?.error || wk.j?.roomNumbers?.join(',')} folio=${wk.j?.folioId}`);
const b = (await call('GET', '/bookings?hotelId=h-navkar', N)).j.find((x) => x.id === wk.j.id);
check('booking checked in with 2 rooms, 2 nights', b?.status === 'checked_in' && b.roomIds.length === 2 && b.totalRooms === 2 && b.nightsCount === 2, JSON.stringify({ s: b?.status, r: b?.roomNumbers, t: b?.totalRooms, n: b?.nightsCount }));
const rooms = (await call('GET', '/rooms?hotelId=h-navkar', N)).j.filter((r) => wk.j.roomIds.includes(r.id));
check('both rooms occupied by the guest', rooms.length === 2 && rooms.every((r) => r.status === 'occupied' && r.currentGuestName === GUEST), rooms.map((r) => `${r.roomNumber}:${r.status}`).join(' '));
const folio = (await call('GET', '/folios?hotelId=h-navkar', N)).j.find((f) => f.id === wk.j.folioId);
const expectNums = [...wk.j.roomNumbers].sort((x, y) => parseInt(x) - parseInt(y)).join(', ');
// GST is inside the amount entered (11200), not added on top.
check('one bill with both room numbers, GST inside, advance', folio && folio.roomNumber === expectNums && folio.totalAmount === 11200 && folio.taxAmount === Math.round(11200 - 11200 / 1.05) && folio.paidAmount === 5000, JSON.stringify({ room: folio?.roomNumber, tax: folio?.taxAmount, paid: folio?.paidAmount, total: folio?.totalAmount }));
const again = await call('POST', '/bookings', N, { hotelId: 'h-navkar', guestName: 'Clash', checkInDate: today, checkOutDate: plus(1), roomId: two[1].id, roomNumber: two[1].roomNumber, status: 'checked_in', totalAmount: 1 });
check('another walk-in into one of those rooms -> 409', again.s === 409, `${again.s} ${again.j?.error}`);

const ex = (await call('GET', `/reports/guests/export?hotelId=h-navkar&from=${today}&to=${today}&fields=guestName,roomNumber,rooms,nights&format=json`, A)).j.records.find((r) => r.guestName === GUEST);
check('export shows both rooms, 2 rooms, 2 nights', ex && ex.roomNumber === expectNums && ex.rooms === 2 && ex.nights === 2, JSON.stringify(ex));
const fields = (await call('GET', '/reports/guests/fields', A)).j;
check('No. of Rooms is on by default in export', fields.find((x) => x.key === 'rooms')?.default === true);

const co = await call('PATCH', `/bookings/${wk.j.id}/checkout`, N);
const after = (await call('GET', '/rooms?hotelId=h-navkar', N)).j.filter((r) => wk.j.roomIds.includes(r.id));
check('check-out leaves both rooms available', co.s === 200 && after.every((r) => r.status === 'available'), after.map((r) => r.status).join(','));
for (const r of after) await call('PATCH', `/rooms/${r.id}/status`, A, { status: 'available', housekeepingStatus: 'clean' });
console.log(`\n${pass} passed, ${fail} failed`);
