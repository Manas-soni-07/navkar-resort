/**
 * Bookings: rooms, check-in, check-out and edits (registered before legacyRoutes, so these win).
 *
 * ONE rule decides whether a room is taken, here and in the app (hotelService.heldRange):
 *   - an advance / event booking (confirmed, pending) holds its rooms for [check-in, check-out);
 *   - a checked-in guest holds their rooms until they are checked out: from check-in (or today)
 *     to check-out (or at least through today). A guest whose check-out date has come but who has
 *     not been checked out is still in the room, so the room is not offered to anyone else.
 *
 * A booking's rooms are its `booking_rooms` rows (2+ rooms) or its `roomId` (1 room).
 *   POST  /bookings                walk-in (status checked_in, today), advance or event booking;
 *                                  roomIds[] (picked in the app) or autoAssignRooms: N.
 *                                  An event books only the rooms chosen for it (client, 10 Dec 2026);
 *                                  the other rooms stay free for normal bookings.
 *   PATCH /bookings/:id            edit guest details, dates and amounts
 *   PUT   /bookings/:id/rooms      change a booking's rooms
 *   PATCH /bookings/:id/reassign   move a one-room booking to another free room
 *   PATCH /bookings/:id/allocate   add N more free rooms (older app versions)
 *   PATCH /bookings/:id/checkin    check a guest / group in
 *   PATCH /bookings/:id/checkout   check out and settle the bill (extras, discount, payment mode)
 *
 * Amounts are exactly what staff enter (GST included, see money.ts); nothing comes from room rates.
 * Hotel ownership of :id / roomId is enforced in policy.ts; rooms in roomIds are checked here.
 */
import pool from './db';
import legacyRoutes from './legacyRoutes';
import { MobileRouter, createResponse, type MobileRequest, type MobileResponse } from './router';
import type { MobileContext } from './context';
import { istToday } from './opsRoutes';
import { gstIncluded, itemsTotal, parseItems, paymentMethodOf, round2, istStamp, type BillItem } from './money';

interface FreeRoom {
  id: string;
  roomNumber: string;
  floor: number;
  category: string | null;
  rate: number;
}

/** 'YYYY-MM-DD' from a date string, or null. */
function ymd(v: unknown): string | null {
  const s = String(v ?? '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) ? s : null;
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const minDate = (a: string, b: string) => (a < b ? a : b);
const maxDate = (a: string, b: string) => (a > b ? a : b);

/** Run the ported handler for this route (used when we only add checks around it). */
async function runLegacy(method: string, path: string, req: MobileRequest, res: MobileResponse) {
  const m = legacyRoutes.match(method, path);
  if (!m) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  req.params = { ...req.params, ...m.params };
  await m.handler(req, res);
}

/**
 * SQL: booking `b` holds its rooms on some day of [ci, co). Bind with holdParams(ci, co).
 * Checked-in stays are stretched to cover today (see the rule at the top of this file).
 */
function holdsSql(b = 'b') {
  return `((UPPER(${b}.status) IN ('CONFIRMED','PENDING') AND ${b}.checkInDate < ? AND ${b}.checkOutDate > ?)
     OR (UPPER(${b}.status) = 'CHECKED_IN' AND LEAST(DATE(${b}.checkInDate), DATE(?)) < ? AND GREATEST(DATE(${b}.checkOutDate), DATE(?)) > ?))`;
}
function holdParams(ci: string, co: string) {
  const today = istToday();
  return [co, ci, today, co, addDays(today, 1), ci];
}
/** SQL: booking `b` holds room `r` (its single roomId or one of its booking_rooms). */
const holdsRoomSql = (b = 'b', r = 'r') =>
  `(${b}.roomId = ${r}.id OR EXISTS (SELECT 1 FROM booking_rooms brx WHERE brx.bookingId = ${b}.id AND brx.roomId = ${r}.id))`;

/** The dates a booking holds its rooms for: checked-in stays always cover today. */
function stayRange(b: { status: string; ci: string; co: string }): [string, string] {
  if (String(b.status).toUpperCase() !== 'CHECKED_IN') return [b.ci, b.co];
  const today = istToday();
  return [minDate(b.ci, today), maxDate(b.co, addDays(today, 1))];
}

/** Rooms of the hotel that nobody else holds on any day of [checkIn, checkOut). */
async function freeRooms(hotelId: string, checkIn: string, checkOut: string, excludeBookingId = ''): Promise<FreeRoom[]> {
  const [rows] = (await pool.query(
    `SELECT r.id, r.roomNumber, r.floor, r.category,
            COALESCE(r.ratePerNight, r.defaultPrice, r.basePricePerNight, 0) AS rate
       FROM rooms r
      WHERE r.hotelId = ?
        AND NOT EXISTS (
          SELECT 1 FROM bookings b
           WHERE b.hotelId = r.hotelId AND b.id <> ? AND ${holdsSql('b')} AND ${holdsRoomSql('b', 'r')}
        )
      ORDER BY r.floor ASC, CAST(r.roomNumber AS UNSIGNED) ASC, r.roomNumber ASC`,
    [hotelId, excludeBookingId, ...holdParams(checkIn, checkOut)]
  )) as any;
  return rows.map((r: any) => ({ ...r, rate: Number(r.rate) || 0 }));
}

interface Clash {
  roomNumber: string;
  guestName: string | null;
  eventName: string | null;
  bookingType: string | null;
  status: string;
  ci: string;
  co: string;
}

/** Which of these rooms other bookings hold on some day of [ci, co), and who holds them. */
async function clashes(roomIds: string[], ci: string, co: string, excludeBookingId = ''): Promise<Clash[]> {
  if (!roomIds.length) return [];
  const [rows] = (await pool.query(
    `SELECT DISTINCT r.roomNumber, b.guestName, b.eventName, b.bookingType, b.status,
            DATE_FORMAT(b.checkInDate, '%Y-%m-%d') AS ci, DATE_FORMAT(b.checkOutDate, '%Y-%m-%d') AS co
       FROM bookings b JOIN rooms r ON r.id IN (${roomIds.map(() => '?').join(',')})
      WHERE ${holdsRoomSql('b', 'r')} AND b.id <> ? AND b.hotelId = r.hotelId AND ${holdsSql('b')}
      ORDER BY CAST(r.roomNumber AS UNSIGNED), r.roomNumber`,
    [...roomIds, excludeBookingId, ...holdParams(ci, co)]
  )) as any;
  return rows;
}

const whoOf = (c: { bookingType?: string | null; eventName?: string | null; guestName?: string | null }) =>
  c.bookingType === 'event' && c.eventName ? `${c.eventName} (event)` : c.guestName || 'another guest';

/** "Room 8 still has a guest: Ravi (checked in, check-out 2026-12-10)." */
function clashLine(c: Clash) {
  if (String(c.status).toUpperCase() === 'CHECKED_IN') {
    return `Room ${c.roomNumber} still has a guest: ${whoOf(c)} (checked in, check-out ${c.co}).`;
  }
  return `Room ${c.roomNumber} is booked for ${whoOf(c)} (${c.ci} to ${c.co}).`;
}

function clashMessage(list: Clash[], advice: string) {
  const lines = list.slice(0, 8).map(clashLine);
  if (list.length > 8) lines.push(`…and ${list.length - 8} more.`);
  return `${lines.join('\n')}\n${advice}`;
}

/** Current rooms of a booking: booking_rooms rows, else its single roomId. */
async function bookingRoomIds(bookingId: string, singleRoomId: string | null): Promise<string[]> {
  const [rows] = (await pool.query('SELECT roomId FROM booking_rooms WHERE bookingId = ?', [bookingId])) as any;
  if (rows.length) return rows.map((r: any) => r.roomId);
  return singleRoomId ? [singleRoomId] : [];
}

/**
 * Store the rooms of a booking. One room -> bookings.roomId (the classic single-room path that
 * check-in, reassign and check-out already use). Two or more -> booking_rooms rows.
 */
async function saveBookingRooms(b: any, rooms: FreeRoom[] | { id: string; roomNumber: string; rate: number }[]) {
  const ids = rooms.map((r) => r.id);
  const n = ids.length;
  await pool.query('DELETE FROM booking_rooms WHERE bookingId = ?', [b.id]);
  const required = b.bookingType === 'event' ? n : 0;
  if (n === 1) {
    await pool.query(
      'UPDATE bookings SET roomId = ?, roomNumber = ?, totalRooms = 1, allocatedRooms = 1, requiredRooms = ?, remainingRooms = 0, updatedAt = NOW() WHERE id = ?',
      [rooms[0].id, rooms[0].roomNumber, required, b.id]
    );
  } else {
    const values = rooms.map((r, i) => [`br-${b.id}-${i}-${Date.now().toString(36)}`, b.id, r.id, Number(r.rate) || 0]);
    if (values.length) await pool.query('INSERT INTO booking_rooms (id, bookingId, roomId, nightlyRate) VALUES ?', [values]);
    await pool.query(
      'UPDATE bookings SET roomId = NULL, roomNumber = NULL, totalRooms = ?, allocatedRooms = ?, requiredRooms = ?, remainingRooms = 0, updatedAt = NOW() WHERE id = ?',
      [n, n, required, b.id]
    );
  }
  return ids;
}

/** Mark every room of a checked-in group booking occupied and put the room numbers on its bill. */
async function occupyGroupRooms(b: any, rooms: { id: string; roomNumber: string }[]) {
  if (!rooms.length) return;
  const name = b.bookingType === 'event' && b.eventName ? b.eventName : b.guestName;
  await pool.query(
    `UPDATE rooms SET status = 'OCCUPIED', housekeepingStatus = 'clean', currentGuestName = ?, currentBookingId = ?, updatedAt = NOW()
      WHERE id IN (${rooms.map(() => '?').join(',')})`,
    [name, b.id, ...rooms.map((r) => r.id)]
  );
  const numbers = rooms
    .map((r) => String(r.roomNumber))
    .sort((x, y) => (parseInt(x, 10) || 0) - (parseInt(y, 10) || 0) || x.localeCompare(y));
  await pool.query(`UPDATE invoices SET roomNumber = ? WHERE bookingId = ? AND (roomNumber IS NULL OR roomNumber = '')`, [
    numbers.join(', '),
    b.id,
  ]);
}

async function loadBooking(id: string) {
  const [rows] = (await pool.query(
    `SELECT id, hotelId, status, bookingType, guestName, guestPhone, guestEmail, eventName, roomId, roomNumber,
            roomCategory, roomType, requiredRooms, allocatedRooms, totalRooms, totalGuests, totalAmount, depositPaid, notes,
            DATE_FORMAT(checkInDate, '%Y-%m-%d') AS ci, DATE_FORMAT(checkOutDate, '%Y-%m-%d') AS co
       FROM bookings WHERE id = ? LIMIT 1`,
    [id]
  )) as any;
  return rows[0] || null;
}

/** Validate and apply a full room list for an existing booking. */
async function setRooms(b: any, wanted: string[]) {
  const current = await bookingRoomIds(b.id, b.roomId);
  const [from, to] = stayRange(b);
  const free = await freeRooms(b.hotelId, from, to, b.id);
  const freeById = new Map(free.map((r) => [r.id, r]));
  const [currentRows] = current.length
    ? ((await pool.query(
        `SELECT id, roomNumber, COALESCE(ratePerNight, defaultPrice, basePricePerNight, 0) AS rate FROM rooms WHERE id IN (${current
          .map(() => '?')
          .join(',')}) AND hotelId = ?`,
        [...current, b.hotelId]
      )) as any)
    : [[]];
  const currentById = new Map((currentRows as any[]).map((r) => [r.id, { ...r, rate: Number(r.rate) || 0 }]));

  const chosen: { id: string; roomNumber: string; rate: number }[] = [];
  const blocked: string[] = [];
  for (const id of wanted) {
    const r = freeById.get(id) || currentById.get(id);
    if (r) chosen.push(r);
    else blocked.push(id);
  }
  if (blocked.length) {
    const list = await clashes(blocked, from, to, b.id);
    if (list.length) return { error: clashMessage(list, 'Please choose other rooms.') };
    return { error: 'Some of these rooms are not part of this hotel. Please choose again.' };
  }

  chosen.sort((x, y) => (parseInt(x.roomNumber, 10) || 0) - (parseInt(y.roomNumber, 10) || 0));
  const ids = await saveBookingRooms(b, chosen);

  if (String(b.status).toUpperCase() === 'CHECKED_IN') {
    const added = ids.filter((id) => !current.includes(id));
    const removed = current.filter((id) => !ids.includes(id));
    const name = b.bookingType === 'event' && b.eventName ? b.eventName : b.guestName;
    if (added.length) {
      await pool.query(
        `UPDATE rooms SET status = 'OCCUPIED', housekeepingStatus = 'clean', currentGuestName = ?, currentBookingId = ?, updatedAt = NOW()
          WHERE id IN (${added.map(() => '?').join(',')})`,
        [name, b.id, ...added]
      );
    }
    if (removed.length) {
      await pool.query(
        `UPDATE rooms SET status = 'AVAILABLE', housekeepingStatus = 'clean', currentGuestName = NULL, currentBookingId = NULL, updatedAt = NOW()
          WHERE id IN (${removed.map(() => '?').join(',')}) AND (currentBookingId = ? OR currentBookingId IS NULL)`,
        [...removed, b.id]
      );
    }
    const numbers = chosen.map((r) => r.roomNumber).join(', ');
    await pool.query('UPDATE invoices SET roomNumber = ? WHERE bookingId = ?', [numbers, b.id]);
  }
  return { ids, roomNumbers: chosen.map((r) => r.roomNumber) };
}

/** Amount fields of a create / edit request: what staff typed, checked. */
function readAmounts(body: any, fallbackTotal?: number, fallbackAdvance?: number) {
  const has = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== '';
  const total = has(body.totalAmount) ? Number(body.totalAmount) : fallbackTotal;
  const advance = has(body.depositPaid)
    ? Number(body.depositPaid)
    : has(body.advanceAmount)
    ? Number(body.advanceAmount)
    : fallbackAdvance ?? 0;
  if (total === undefined || !Number.isFinite(total) || total < 0) return { error: 'Enter the total amount.' };
  if (!Number.isFinite(advance) || advance < 0) return { error: 'Enter a valid advance amount.' };
  if (advance > total) return { error: 'The advance cannot be more than the total amount.' };
  const t = round2(total);
  const a = round2(advance);
  return { total: t, advance: a, paymentStatus: a >= t ? 'paid' : a > 0 ? 'partial' : 'unpaid' };
}

/** The open bill of a checked-in booking follows its amounts: room charge = total, paid = advance. */
async function syncOpenBill(bookingId: string, guestName: string, roomTotal: number, advance: number) {
  const [rows] = (await pool.query('SELECT id, itemsJson, discountAmount, status FROM invoices WHERE bookingId = ? ORDER BY issuedAt ASC LIMIT 1', [
    bookingId,
  ])) as any;
  const inv = rows[0];
  if (!inv) return;
  if (String(inv.status).toUpperCase() === 'PAID') {
    await pool.query('UPDATE invoices SET guestName = ? WHERE id = ?', [guestName, inv.id]);
    return;
  }
  const items = parseItems(inv.itemsJson);
  const roomIdx = items.findIndex((it) => /room|event/i.test(`${it.category || ''} ${it.description || ''}`));
  if (roomIdx >= 0) items[roomIdx] = { ...items[roomIdx], amount: roomTotal };
  else items.unshift({ id: `ch-${Date.now()}`, description: 'Room Rent', category: 'room', amount: roomTotal, date: istToday() });
  const total = Math.max(0, round2(itemsTotal(items) - (Number(inv.discountAmount) || 0)));
  const tax = gstIncluded(total);
  await pool.query(
    'UPDATE invoices SET itemsJson = ?, subtotal = ?, taxAmount = ?, totalAmount = ?, paidAmount = ?, balanceDue = ?, guestName = ? WHERE id = ?',
    [JSON.stringify(items), round2(total - tax), tax, total, advance, Math.max(0, round2(total - advance)), guestName, inv.id]
  );
}

/** Check-out: close the bill (extras, discount) and record what was collected now. */
async function settleBill(b: any, extras: BillItem[], discount: number, method: { label: string; code: string }) {
  const [bkRows] = (await pool.query('SELECT totalAmount, depositPaid, guestName, roomNumber FROM bookings WHERE id = ?', [b.id])) as any;
  const bk = bkRows[0] || {};
  let [rows] = (await pool.query('SELECT * FROM invoices WHERE bookingId = ? ORDER BY issuedAt ASC LIMIT 1', [b.id])) as any;
  if (!rows.length) {
    // Every checked-in stay should already have a bill; make one if an old record has none.
    const total = Number(bk.totalAmount) || 0;
    const tax = gstIncluded(total);
    await pool.query(
      `INSERT INTO invoices (id, hotelId, bookingId, invoiceNumber, subtotal, taxAmount, totalAmount, paidAmount, balanceDue, status, guestName, roomNumber, itemsJson, issuedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ISSUED', ?, ?, ?, NOW())`,
      [
        `fol-${Date.now()}`,
        b.hotelId,
        b.id,
        `INV-2026-${Math.floor(10000 + Math.random() * 90000)}`,
        round2(total - tax),
        tax,
        total,
        Number(bk.depositPaid) || 0,
        Math.max(0, total - (Number(bk.depositPaid) || 0)),
        bk.guestName || b.guestName,
        bk.roomNumber || null,
        JSON.stringify([{ id: `ch-${Date.now()}`, description: 'Room Rent', category: 'room', amount: total, date: istToday() }]),
      ]
    );
    [rows] = (await pool.query('SELECT * FROM invoices WHERE bookingId = ? ORDER BY issuedAt ASC LIMIT 1', [b.id])) as any;
  }
  const inv = rows[0];
  const items = parseItems(inv.itemsJson);
  const today = istToday();
  extras.forEach((x, i) =>
    items.push({ id: `ch-${Date.now()}-${i}`, description: x.description || 'Extra', category: 'extra', amount: round2(x.amount), date: today })
  );
  // Before check-out a bill is never discounted, so this check-out's discount is the bill's discount.
  const total = Math.max(0, round2(itemsTotal(items) - discount));
  const tax = gstIncluded(total);
  const paidBefore = Number(inv.paidAmount) || 0;
  const collected = round2(total - paidBefore);
  await pool.query(
    `UPDATE invoices SET itemsJson = ?, subtotal = ?, taxAmount = ?, discountAmount = ?, totalAmount = ?, paidAmount = ?, balanceDue = 0,
            status = 'PAID', paymentMethod = ?, settledAt = ? WHERE id = ?`,
    [JSON.stringify(items), round2(total - tax), tax, round2(discount), total, total, method.label, `${istStamp()} (Checkout)`, inv.id]
  );
  if (collected !== 0) {
    await pool.query(
      `INSERT INTO payments (id, hotelId, bookingId, invoiceId, transactionReference, amount, currency, paymentMethod, status, paidAt)
       VALUES (?, ?, ?, ?, ?, ?, 'INR', ?, ?, NOW())`,
      [
        `pmt-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        b.hotelId,
        b.id,
        inv.id,
        `TXN-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`,
        Math.abs(collected),
        method.code,
        collected > 0 ? 'COMPLETED' : 'REFUNDED',
      ]
    );
  }
  return { total, advance: paidBefore, collected: Math.max(0, collected), refund: Math.max(0, -collected), folioId: inv.id };
}

export function registerRoomAllocationRoutes(router: MobileRouter, _ctx: MobileContext) {
  // ---- Create booking (walk-in, advance, event) ----
  router.post('/bookings', async (req, res) => {
    const body = req.body || {};
    const ci = ymd(body.checkInDate);
    const co = ymd(body.checkOutDate);
    const roomIds: string[] | null = Array.isArray(body.roomIds) ? [...new Set<string>(body.roomIds.map(String))] : null;
    const autoCount = Number(body.autoAssignRooms) || 0;
    const isEvent = String(body.bookingType || '') === 'event';
    const wantsCheckIn = String(body.status || '').toLowerCase() === 'checked_in';
    const today = istToday();

    if (!body.hotelId) return res.status(400).json({ error: 'hotelId is required.' });
    if (!String(body.guestName || '').trim()) return res.status(400).json({ error: 'Enter the guest name.' });
    if (!ci || !co || co <= ci) return res.status(400).json({ error: 'Check-out must be at least one day after check-in.' });
    if (wantsCheckIn && ci > today) {
      return res.status(400).json({ error: 'A walk-in checks in today. For a later date, make an Advance Booking.' });
    }
    if (isEvent && !String(body.eventName || '').trim()) return res.status(400).json({ error: 'Enter the event name.' });
    const money = readAmounts(body);
    if ('error' in money) return res.status(400).json({ error: money.error });
    body.totalAmount = money.total;
    body.depositPaid = money.advance;
    body.advanceAmount = money.advance;
    body.paymentStatus = money.paymentStatus;
    // A walk-in is checked in at once, so its rooms must be free from today as a checked-in stay.
    const [from, to] = wantsCheckIn ? stayRange({ status: 'CHECKED_IN', ci, co }) : [ci, co];

    // Single room (walk-in or one-room booking): refuse a room someone else holds on these dates.
    if (!isEvent && !roomIds && !autoCount) {
      if (!body.roomId) {
        if (wantsCheckIn) return res.status(400).json({ error: 'Choose a room for the guest.' });
        return res.status(400).json({ error: 'Choose a room, or enter the number of rooms.' });
      }
      const list = await clashes([String(body.roomId)], from, to);
      if (list.length) return res.status(409).json({ error: clashMessage(list, 'Please choose another room.') });
      return runLegacy('POST', '/bookings', req, res);
    }

    if (isEvent && !roomIds && autoCount < 1) {
      return res.status(400).json({ error: 'Choose the rooms for this event, or enter how many rooms it needs.' });
    }

    let picked: FreeRoom[];
    const free = await freeRooms(String(body.hotelId), from, to, '');
    if (roomIds) {
      if (!roomIds.length) return res.status(400).json({ error: 'Choose at least one room.' });
      const byId = new Map(free.map((r) => [r.id, r]));
      const missing = roomIds.filter((id) => !byId.has(id));
      if (missing.length) {
        const list = await clashes(missing, from, to);
        return res.status(409).json({
          error: list.length
            ? clashMessage(list, 'Please choose other rooms.')
            : 'Some of these rooms are not part of this hotel. Please choose again.',
        });
      }
      picked = roomIds.map((id) => byId.get(id)!);
    } else {
      if (free.length < autoCount) {
        return res.status(409).json({
          error: `Only ${free.length} ${free.length === 1 ? 'room is' : 'rooms are'} free from ${ci} to ${co}. You asked for ${autoCount}.`,
        });
      }
      picked = free.slice(0, autoCount);
    }
    if (isEvent) {
      body.requiredRooms = picked.length;
      body.roomCategory = 'Event';
      body.roomType = 'Event';
      body.roomPrice = 0;
    }

    // Let the ported handler create the booking (guest record, codes, amounts), then attach rooms.
    // A walk-in for several rooms is created as confirmed and then checked in through the same
    // path as the Check-In screen, so it gets one bill and every room becomes occupied.
    const n = picked.length;
    req.body = {
      ...body,
      roomIds: undefined,
      autoAssignRooms: undefined,
      status: n > 1 && wantsCheckIn ? 'confirmed' : body.status,
      roomId: n === 1 ? picked[0].id : undefined,
      roomNumber: n === 1 ? picked[0].roomNumber : undefined,
      totalRooms: n,
      allocatedRooms: n,
      remainingRooms: 0,
    };
    await runLegacy('POST', '/bookings', req, res);
    const created: any = res.body;
    if (res.statusCode >= 300 || !created?.id) return;

    let folioId: string | undefined = created.folioId;
    const b = await loadBooking(created.id);
    if (b) await saveBookingRooms(b, picked);
    if (n > 1 && b && wantsCheckIn) {
      const ciPath = `/bookings/${created.id}/checkin`;
      const ciReq: MobileRequest = { ...req, method: 'PATCH', path: ciPath, params: { id: created.id }, body: {} };
      const ciRes = createResponse();
      await runLegacy('PATCH', ciPath, ciReq, ciRes);
      if (ciRes.statusCode >= 300) {
        // Not a 500: production hides 500 messages, and staff must know the booking exists
        // (retrying would only be refused because these rooms are now held by it).
        console.error(`[walk-in] group check-in of ${created.id} failed:`, ciRes.statusCode, ciRes.body);
        return res.status(409).json({
          error: 'The booking was saved but check-in did not finish. Open Check-In & Check-Out and tap Check-In for this guest.',
          id: created.id,
        });
      }
      await occupyGroupRooms(b, picked);
    }
    if (wantsCheckIn) {
      const [inv] = (await pool.query('SELECT id FROM invoices WHERE bookingId = ? LIMIT 1', [created.id])) as any;
      folioId = inv[0]?.id || folioId;
    }
    res.status(201).json({ ...created, folioId, roomIds: picked.map((r) => r.id), roomNumbers: picked.map((r) => r.roomNumber) });
  });

  router.post('/bookings/walk-in', async (req, res) => {
    const body = req.body || {};
    const ci = ymd(body.checkInDate);
    const co = ymd(body.checkOutDate);
    if (!ci || !co || co <= ci) return res.status(400).json({ error: 'Check-out must be at least one day after check-in.' });
    if (ci > istToday()) return res.status(400).json({ error: 'A walk-in checks in today. For a later date, make an Advance Booking.' });
    if (!body.roomId) return res.status(400).json({ error: 'Choose a room for the guest.' });
    const money = readAmounts(body);
    if ('error' in money) return res.status(400).json({ error: money.error });
    body.totalAmount = money.total;
    body.depositPaid = money.advance;
    const [from, to] = stayRange({ status: 'CHECKED_IN', ci, co });
    const list = await clashes([String(body.roomId)], from, to);
    if (list.length) return res.status(409).json({ error: clashMessage(list, 'Please choose another room.') });
    return runLegacy('POST', '/bookings/walk-in', req, res);
  });

  // ---- Edit a booking (guest details, dates, amounts) ----
  router.patch('/bookings/:id', async (req, res) => {
    const body = req.body || {};
    const b = await loadBooking(req.params.id);
    if (!b) return res.status(404).json({ error: 'Booking not found.' });
    const st = String(b.status).toUpperCase();
    if (st === 'CANCELLED' || st === 'CHECKED_OUT') {
      return res.status(400).json({ error: 'This booking is closed (checked out or cancelled) and cannot be edited.' });
    }
    const text = (v: unknown, fallback: string | null) => (v === undefined ? fallback : String(v ?? '').trim());
    const guestName = text(body.guestName, b.guestName) || '';
    if (!guestName) return res.status(400).json({ error: 'Enter the guest name.' });
    const guestPhone = text(body.guestPhone, b.guestPhone) || '';
    const guestEmail = text(body.guestEmail, b.guestEmail) || '';
    const guests = body.numberOfGuests === undefined ? Number(b.totalGuests) || 1 : parseInt(String(body.numberOfGuests), 10);
    if (!Number.isInteger(guests) || guests < 1) return res.status(400).json({ error: 'Enter the number of guests (1 or more).' });
    const ci = body.checkInDate === undefined ? b.ci : ymd(body.checkInDate);
    const co = body.checkOutDate === undefined ? b.co : ymd(body.checkOutDate);
    if (!ci || !co || co <= ci) return res.status(400).json({ error: 'Check-out must be at least one day after check-in (dates as YYYY-MM-DD).' });
    if (st === 'CHECKED_IN' && ci > istToday()) {
      return res.status(400).json({ error: 'This guest is already checked in, so the check-in date cannot be after today.' });
    }
    const money = readAmounts(body, Number(b.totalAmount) || 0, Number(b.depositPaid) || 0);
    if ('error' in money) return res.status(400).json({ error: money.error });
    const isEvent = b.bookingType === 'event';
    const eventName = isEvent && body.eventName !== undefined ? String(body.eventName).trim() || b.eventName : b.eventName;
    const notes = body.notes === undefined ? b.notes : String(body.notes ?? '');

    // New dates: the booking's rooms must be free for them.
    if (ci !== b.ci || co !== b.co) {
      const ids = await bookingRoomIds(b.id, b.roomId);
      const [from, to] = stayRange({ status: st, ci, co });
      const list = await clashes(ids, from, to, b.id);
      if (list.length) {
        return res.status(409).json({ error: clashMessage(list, 'Change this booking\'s rooms first, or choose other dates.') });
      }
    }

    await pool.query(
      `UPDATE bookings SET guestName = ?, guestPhone = ?, guestEmail = ?, totalGuests = ?, checkInDate = ?, checkOutDate = ?,
              totalAmount = ?, depositPaid = ?, advanceAmount = ?, paymentStatus = ?, notes = ?, eventName = ?, updatedAt = NOW()
        WHERE id = ?`,
      [guestName, guestPhone, guestEmail, guests, ci, co, money.total, money.advance, money.advance, money.paymentStatus, notes, eventName, b.id]
    );
    if (st === 'CHECKED_IN') {
      await syncOpenBill(b.id, isEvent && eventName ? eventName : guestName, money.total, money.advance);
      await pool.query(
        `UPDATE rooms SET currentGuestName = ? WHERE currentBookingId = ?`,
        [isEvent && eventName ? eventName : guestName, b.id]
      );
    }
    res.json({ success: true, id: b.id, checkInDate: ci, checkOutDate: co, totalAmount: money.total, depositPaid: money.advance, paymentStatus: money.paymentStatus });
  });

  // ---- Change a booking's rooms ----
  router.put('/bookings/:id/rooms', async (req, res) => {
    const wanted: string[] = Array.isArray(req.body?.roomIds) ? [...new Set<string>(req.body.roomIds.map(String))] : [];
    if (!wanted.length) return res.status(400).json({ error: 'Choose at least one room. To release every room, cancel the booking.' });
    const b = await loadBooking(req.params.id);
    if (!b) return res.status(404).json({ error: 'Booking not found.' });
    if (['CANCELLED', 'CHECKED_OUT'].includes(String(b.status).toUpperCase())) {
      return res.status(400).json({ error: 'This booking is closed; its rooms cannot be changed.' });
    }
    const result = await setRooms(b, wanted);
    if ('error' in result) return res.status(409).json({ error: result.error });
    res.json({
      success: true,
      id: b.id,
      roomIds: result.ids,
      roomNumbers: result.roomNumbers,
      allocatedRooms: result.ids.length,
      requiredRooms: b.bookingType === 'event' ? result.ids.length : 0,
      remainingRooms: 0,
    });
  });

  // ---- Allocate N more rooms (older app versions send only a count) ----
  router.patch('/bookings/:id/allocate', async (req, res) => {
    const extra = Number(req.body?.extraRooms);
    if (!Number.isInteger(extra) || extra <= 0) return res.status(400).json({ error: 'Enter how many rooms to add.' });
    const b = await loadBooking(req.params.id);
    if (!b) return res.status(404).json({ error: 'Booking not found.' });
    const current = await bookingRoomIds(b.id, b.roomId);
    const [from, to] = stayRange(b);
    const free = (await freeRooms(b.hotelId, from, to, b.id)).filter((r) => !current.includes(r.id));
    if (free.length < extra) {
      return res.status(409).json({ error: `Only ${free.length} more rooms are free from ${b.ci} to ${b.co}.` });
    }
    const result = await setRooms(b, [...current, ...free.slice(0, extra).map((r) => r.id)]);
    if ('error' in result) return res.status(409).json({ error: result.error });
    res.json({
      success: true,
      id: b.id,
      roomIds: result.ids,
      roomNumbers: result.roomNumbers,
      requiredRooms: result.ids.length,
      allocatedRooms: result.ids.length,
      remainingRooms: 0,
    });
  });

  // ---- Move a one-room booking to another room (refused if someone else holds that room) ----
  router.patch('/bookings/:id/reassign', async (req, res) => {
    const b = await loadBooking(req.params.id);
    if (!b) return res.status(404).json({ error: 'Booking not found.' });
    const st = String(b.status).toUpperCase();
    if (st === 'CANCELLED' || st === 'CHECKED_OUT') {
      return res.status(400).json({ error: 'This booking is closed; its room cannot be changed.' });
    }
    const [groupRows] = (await pool.query('SELECT COUNT(*) AS n FROM booking_rooms WHERE bookingId = ?', [b.id])) as any;
    if (Number(groupRows[0]?.n) > 0) {
      return res.status(400).json({ error: 'This booking has several rooms. Use "Change Rooms" instead.' });
    }
    const newRoomId = String(req.body?.newRoomId || '');
    const [roomRows] = (await pool.query('SELECT id, roomNumber, category FROM rooms WHERE id = ? AND hotelId = ? LIMIT 1', [
      newRoomId,
      b.hotelId,
    ])) as any;
    const room = roomRows[0];
    if (!room) return res.status(400).json({ error: 'Choose a room of this hotel.' });
    if (room.id === b.roomId) return res.json({ success: true, bookingId: b.id, newRoomNumber: room.roomNumber });
    const [from, to] = stayRange(b);
    const list = await clashes([room.id], from, to, b.id);
    if (list.length) return res.status(409).json({ error: clashMessage(list, 'Please choose another room.') });

    if (st === 'CHECKED_IN') {
      const name = b.bookingType === 'event' && b.eventName ? b.eventName : b.guestName;
      if (b.roomId) {
        await pool.query(
          `UPDATE rooms SET status = 'AVAILABLE', currentGuestName = NULL, currentBookingId = NULL, updatedAt = NOW()
            WHERE id = ? AND (currentBookingId = ? OR currentBookingId IS NULL)`,
          [b.roomId, b.id]
        );
      }
      await pool.query(
        `UPDATE rooms SET status = 'OCCUPIED', housekeepingStatus = 'clean', currentGuestName = ?, currentBookingId = ?, updatedAt = NOW() WHERE id = ?`,
        [name, b.id, room.id]
      );
      await pool.query('UPDATE invoices SET roomNumber = ? WHERE bookingId = ?', [room.roomNumber, b.id]);
    }
    await pool.query(
      `UPDATE bookings SET roomId = ?, roomNumber = ?, roomCategory = IF(bookingType = 'event', roomCategory, COALESCE(?, roomCategory)),
              updatedAt = NOW() WHERE id = ?`,
      [room.id, room.roomNumber, room.category || null, b.id]
    );
    res.json({ success: true, bookingId: b.id, newRoomNumber: room.roomNumber });
  });

  // ---- Older app versions: "Book Whole Hotel" for an event. Events now hold only their chosen rooms. ----
  router.patch('/bookings/:id/block-hotel', async (_req, res) => {
    res.status(400).json({
      error: 'Events now book only the rooms you choose. Update the app, then use "Change Rooms" on the event.',
    });
  });

  // ---- Check-in (single room or group) ----
  // ---- Cancel: only a booking that has not checked in yet. A guest in house is checked out instead
  // (their bill is settled), and a closed stay stays closed, so money received never drops out of the
  // totals. (Older app versions listed guests in house under Advance Bookings with a Cancel button.)
  router.patch('/bookings/:id/cancel', async (req, res) => {
    const b = await loadBooking(req.params.id);
    if (!b) return res.status(404).json({ error: 'Booking not found.' });
    const st = String(b.status).toUpperCase();
    if (st === 'CANCELLED') return res.json({ success: true, bookingId: b.id });
    if (st === 'CHECKED_IN') {
      return res.status(400).json({
        error: 'This guest is checked in, so the booking cannot be cancelled. Check the guest out from Check-In & Check-Out (use Edit first to correct the amount if needed).',
      });
    }
    if (st === 'CHECKED_OUT') {
      return res.status(400).json({ error: 'This guest has already checked out, so the booking is closed.' });
    }
    await runLegacy('PATCH', req.path, req, res);
  });

  router.patch('/bookings/:id/checkin', async (req, res) => {
    const b = await loadBooking(req.params.id);
    if (!b) return res.status(404).json({ error: 'Booking not found' });
    const st = String(b.status).toUpperCase();
    if (st === 'CANCELLED') return res.status(400).json({ error: 'This booking was cancelled.' });
    if (st === 'CHECKED_OUT') return res.status(400).json({ error: 'This guest has already checked out.' });
    // Checked in, the stay holds its rooms from today (or its check-in) to its check-out.
    const [from, to] = stayRange({ status: 'CHECKED_IN', ci: b.ci, co: b.co });
    const [group] = (await pool.query(
      `SELECT r.id, r.roomNumber
         FROM booking_rooms br JOIN rooms r ON r.id = br.roomId WHERE br.bookingId = ?`,
      [b.id]
    )) as any;
    if (group.length) {
      const list = await clashes(
        group.map((r: any) => r.id),
        from,
        to,
        b.id
      );
      if (list.length) {
        return res.status(409).json({ error: clashMessage(list, 'Check those guests out first, or change this booking\'s rooms.') });
      }
      // A group has no single room: don't let an empty roomId overwrite the booking.
      req.body = { ...(req.body || {}), roomId: undefined, roomNumber: undefined };
    } else {
      const roomId = String(req.body?.roomId || b.roomId || '');
      if (!roomId) return res.status(400).json({ error: 'Choose a room for this guest first.' });
      const list = await clashes([roomId], from, to, b.id);
      if (list.length) {
        return res.status(409).json({ error: clashMessage(list, 'Check that guest out first, or choose another room.') });
      }
      if (!req.body?.roomId) req.body = { ...(req.body || {}), roomId, roomNumber: b.roomNumber || undefined };
    }
    await runLegacy('PATCH', req.path, req, res);
    if (res.statusCode < 300 && group.length) await occupyGroupRooms(b, group);
  });

  // ---- Check-out: free the rooms, record the real departure day and settle the bill ----
  router.patch('/bookings/:id/checkout', async (req, res) => {
    const body = req.body || {};
    const b = await loadBooking(req.params.id);
    if (!b) return res.status(404).json({ error: 'Booking not found' });
    const st = String(b.status).toUpperCase();
    if (st !== 'CHECKED_IN') {
      return res.status(400).json({
        error: st === 'CHECKED_OUT' ? 'This guest has already checked out.' : 'Only a guest who is checked in can be checked out.',
      });
    }
    const extras: BillItem[] = (Array.isArray(body.extras) ? body.extras : [])
      .map((x: any) => ({ description: String(x?.description ?? x?.name ?? '').trim() || 'Extra', amount: Number(x?.amount) }))
      .filter((x: BillItem) => Number.isFinite(x.amount) && x.amount > 0);
    const discount = Math.max(0, Number(body.discount) || 0);
    const method = paymentMethodOf(body.paymentMethod);

    await runLegacy('PATCH', req.path, req, res);
    if (res.statusCode >= 300) return;

    // The stay's dates become the real ones: it ended today (early or late), and a stay entered
    // with a future check-in date started today at the latest.
    const today = istToday();
    await pool.query(
      `UPDATE bookings SET checkInDate = IF(DATE(checkInDate) > ?, ?, checkInDate), checkOutDate = ?, paymentStatus = 'paid', updatedAt = NOW()
        WHERE id = ?`,
      [today, today, today, b.id]
    );
    await pool.query(
      `UPDATE rooms r JOIN booking_rooms br ON br.roomId = r.id
          SET r.status = 'AVAILABLE', r.housekeepingStatus = 'clean', r.currentGuestName = NULL, r.currentBookingId = NULL, r.updatedAt = NOW()
        WHERE br.bookingId = ? AND (r.currentBookingId = ? OR r.currentBookingId IS NULL)`,
      [b.id, b.id]
    );
    const bill = await settleBill(b, extras, discount, method);
    res.status(200).json({ success: true, bookingId: b.id, ...bill });
  });
}
