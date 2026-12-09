/**
 * Real room allocation for advance / event bookings (registered before legacyRoutes, so these win).
 *
 * Until now an advance or event booking only stored a room COUNT, so nothing stopped the same
 * rooms being given to walk-ins and dashboards still showed them as available. Now:
 *
 *   - A booking's rooms are its `booking_rooms` rows (2+ rooms) or its `roomId` (1 room).
 *   - POST /bookings accepts roomIds[] (rooms picked in the app) or autoAssignRooms: N
 *     (the server picks N free rooms, preferring the requested room type).
 *   - PUT  /bookings/:id/rooms { roomIds }   change a booking's rooms (add / release)
 *   - PATCH /bookings/:id/allocate { extraRooms }  add N more free rooms (event bookings)
 *   - A room can't be booked for dates where another active booking holds it (single-room
 *     bookings and walk-ins included); the server answers 409 with the room and guest/event.
 *   - Checking a group booking in marks all its rooms occupied; checking out sends them all
 *     to cleaning.
 *
 * Hotel ownership of :id / roomId is enforced in policy.ts; rooms in roomIds are checked here.
 */
import pool from './db';
import legacyRoutes from './legacyRoutes';
import { MobileRouter, createResponse, type MobileRequest, type MobileResponse } from './router';
import type { MobileContext } from './context';
import { istToday } from './opsRoutes';

const ACTIVE_STATUSES = "('CONFIRMED','PENDING','CHECKED_IN')";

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
 * Rooms of the hotel that are free for [checkIn, checkOut).
 * Availability comes ONLY from bookings and dates (client decision 8 Dec 2026): there is no
 * cleaning / maintenance state, and a room is free again on its guest's check-out date
 * (check-out 11 AM, check-in 12 PM) even if nobody pressed Check-Out.
 */
async function freeRooms(hotelId: string, checkIn: string, checkOut: string, excludeBookingId = ''): Promise<FreeRoom[]> {
  const [rows] = (await pool.query(
    `SELECT r.id, r.roomNumber, r.floor, r.category,
            COALESCE(r.ratePerNight, r.defaultPrice, r.basePricePerNight, 0) AS rate
       FROM rooms r
      WHERE r.hotelId = ?
        AND NOT EXISTS (
          SELECT 1 FROM bookings b
           WHERE b.hotelId = r.hotelId AND b.id <> ?
             AND UPPER(b.status) IN ${ACTIVE_STATUSES}
             AND b.checkInDate < ? AND b.checkOutDate > ?
             AND (b.roomId = r.id OR EXISTS (SELECT 1 FROM booking_rooms br WHERE br.bookingId = b.id AND br.roomId = r.id))
        )
      ORDER BY r.floor ASC, CAST(r.roomNumber AS UNSIGNED) ASC, r.roomNumber ASC`,
    [hotelId, excludeBookingId, checkOut, checkIn]
  )) as any;
  return rows.map((r: any) => ({ ...r, rate: Number(r.rate) || 0 }));
}

/** Every room of a hotel. */
async function allRooms(hotelId: string): Promise<FreeRoom[]> {
  const [rows] = (await pool.query(
    `SELECT id, roomNumber, floor, category, COALESCE(ratePerNight, defaultPrice, basePricePerNight, 0) AS rate
       FROM rooms WHERE hotelId = ? ORDER BY floor ASC, CAST(roomNumber AS UNSIGNED) ASC, roomNumber ASC`,
    [hotelId]
  )) as any;
  return rows.map((r: any) => ({ ...r, rate: Number(r.rate) || 0 }));
}

/** Active bookings overlapping [checkIn, checkOut) in a hotel, as short text for messages. */
async function overlappingBookings(hotelId: string, checkIn: string, checkOut: string, excludeBookingId = '') {
  const [rows] = (await pool.query(
    `SELECT b.id, b.guestName, b.eventName, b.bookingType, b.roomNumber,
            DATE_FORMAT(b.checkInDate, '%Y-%m-%d') AS ci, DATE_FORMAT(b.checkOutDate, '%Y-%m-%d') AS co,
            (SELECT GROUP_CONCAT(r.roomNumber ORDER BY CAST(r.roomNumber AS UNSIGNED) SEPARATOR ', ')
               FROM booking_rooms br JOIN rooms r ON r.id = br.roomId WHERE br.bookingId = b.id) AS groupRooms
       FROM bookings b
      WHERE b.hotelId = ? AND b.id <> ?
        AND UPPER(b.status) IN ${ACTIVE_STATUSES}
        AND b.checkInDate < ? AND b.checkOutDate > ?
      ORDER BY b.checkInDate ASC
      LIMIT 10`,
    [hotelId, excludeBookingId, checkOut, checkIn]
  )) as any;
  return rows.map((b: any) => {
    const who = b.bookingType === 'event' && b.eventName ? `${b.eventName} (event)` : b.guestName || 'Guest';
    const rooms = b.groupRooms ? `Rooms ${b.groupRooms}` : b.roomNumber ? `Room ${b.roomNumber}` : '';
    return `${who}${rooms ? ` - ${rooms}` : ''} (${b.ci} to ${b.co})`;
  });
}

/** Another active booking holding this room on overlapping dates, if any. */
async function roomConflict(roomId: string, checkIn: string, checkOut: string, excludeBookingId = '') {
  const [rows] = (await pool.query(
    `SELECT b.id, b.guestName, b.eventName, b.bookingType, r.roomNumber,
            DATE_FORMAT(b.checkInDate, '%Y-%m-%d') AS ci, DATE_FORMAT(b.checkOutDate, '%Y-%m-%d') AS co
       FROM bookings b JOIN rooms r ON r.id = ?
      WHERE b.id <> ? AND b.hotelId = r.hotelId
        AND UPPER(b.status) IN ${ACTIVE_STATUSES}
        AND b.checkInDate < ? AND b.checkOutDate > ?
        AND (b.roomId = r.id OR EXISTS (SELECT 1 FROM booking_rooms br WHERE br.bookingId = b.id AND br.roomId = r.id))
      LIMIT 1`,
    [roomId, excludeBookingId, checkOut, checkIn]
  )) as any;
  if (!rows.length) return null;
  const c = rows[0];
  const who = c.bookingType === 'event' && c.eventName ? `${c.eventName} (event)` : c.guestName || 'another guest';
  return `Room ${c.roomNumber} is reserved for ${who} from ${c.ci} to ${c.co}. Please choose another room.`;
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
  const required = Number(b.requiredRooms) || 0;
  const remaining = b.bookingType === 'event' ? Math.max(0, required - n) : 0;
  await pool.query('DELETE FROM booking_rooms WHERE bookingId = ?', [b.id]);
  if (n === 1) {
    await pool.query(
      'UPDATE bookings SET roomId = ?, roomNumber = ?, totalRooms = 1, allocatedRooms = 1, remainingRooms = ?, updatedAt = NOW() WHERE id = ?',
      [rooms[0].id, rooms[0].roomNumber, remaining, b.id]
    );
  } else {
    const values = rooms.map((r, i) => [`br-${b.id}-${i}-${Date.now().toString(36)}`, b.id, r.id, Number(r.rate) || 0]);
    if (values.length) await pool.query('INSERT INTO booking_rooms (id, bookingId, roomId, nightlyRate) VALUES ?', [values]);
    await pool.query(
      'UPDATE bookings SET roomId = NULL, roomNumber = NULL, totalRooms = ?, allocatedRooms = ?, remainingRooms = ?, updatedAt = NOW() WHERE id = ?',
      [n, n, remaining, b.id]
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
    `SELECT id, hotelId, status, bookingType, guestName, eventName, roomId, roomNumber, roomCategory, roomType,
            requiredRooms, allocatedRooms, totalRooms,
            DATE_FORMAT(checkInDate, '%Y-%m-%d') AS ci, DATE_FORMAT(checkOutDate, '%Y-%m-%d') AS co
       FROM bookings WHERE id = ? LIMIT 1`,
    [id]
  )) as any;
  return rows[0] || null;
}

/** Validate and apply a full room list for an existing booking. */
async function setRooms(b: any, wanted: string[]) {
  const current = await bookingRoomIds(b.id, b.roomId);
  const free = await freeRooms(b.hotelId, b.ci, b.co, b.id);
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
    const [names] = (await pool.query(`SELECT roomNumber FROM rooms WHERE id IN (${blocked.map(() => '?').join(',')})`, blocked)) as any;
    const label = names.map((x: any) => x.roomNumber).join(', ') || 'Some rooms';
    return { error: `Room ${label} is not free for ${b.ci} to ${b.co} (already booked, occupied or under maintenance).` };
  }

  // Sort for a tidy list: floor/number order follows the free-room ordering, current rooms first.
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
  }
  return { ids, roomNumbers: chosen.map((r) => r.roomNumber) };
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

    // Single-room booking (walk-in / one room): refuse a room someone else holds on these dates.
    if (!isEvent && !roomIds && !autoCount) {
      if (body.roomId && ci && co) {
        const conflict = await roomConflict(String(body.roomId), ci, co);
        if (conflict) return res.status(409).json({ error: conflict });
      }
      return runLegacy('POST', '/bookings', req, res);
    }

    if (!body.hotelId) return res.status(400).json({ error: 'hotelId is required.' });
    if (!ci || !co || co <= ci) return res.status(400).json({ error: 'Check-out must be at least one day after check-in.' });

    let picked: FreeRoom[];
    const free = await freeRooms(String(body.hotelId), ci, co, '');
    if (isEvent) {
      // An event books the WHOLE hotel for its dates (client decision 8 Dec 2026): it must not
      // overlap any other booking, and afterwards those dates are sold out.
      const clashes = await overlappingBookings(String(body.hotelId), ci, co);
      if (clashes.length) {
        return res.status(409).json({
          error: `An event books the whole hotel, but ${ci} to ${co} already has bookings:\n- ${clashes.join('\n- ')}\nChoose other dates or move these bookings first.`,
        });
      }
      picked = await allRooms(String(body.hotelId));
      if (!picked.length) return res.status(400).json({ error: 'This hotel has no rooms yet.' });
      body.requiredRooms = picked.length;
      body.roomCategory = 'Event';
      body.roomType = 'Event';
      body.roomPrice = 0;
    } else if (roomIds) {
      if (!roomIds.length) return res.status(400).json({ error: 'Choose at least one room.' });
      const byId = new Map(free.map((r) => [r.id, r]));
      const missing = roomIds.filter((id) => !byId.has(id));
      if (missing.length) {
        const [names] = (await pool.query(`SELECT roomNumber FROM rooms WHERE id IN (${missing.map(() => '?').join(',')})`, missing)) as any;
        return res.status(409).json({
          error: `Room ${names.map((x: any) => x.roomNumber).join(', ') || ''} is no longer free for ${ci} to ${co}. Please choose again.`,
        });
      }
      picked = roomIds.map((id) => byId.get(id)!);
    } else {
      if (autoCount < 1) return res.status(400).json({ error: 'Enter the number of rooms.' });
      if (free.length < autoCount) {
        return res.status(409).json({ error: `Only ${free.length} rooms are free from ${ci} to ${co}. You asked for ${autoCount}.` });
      }
      picked = free.slice(0, autoCount);
    }

    // Let the ported handler create the booking (guest record, codes, amounts), then attach rooms.
    // A walk-in for several rooms is created as confirmed and then checked in through the same
    // path as the Arrivals screen, so it gets one bill and every room becomes occupied.
    const n = picked.length;
    const wantsCheckIn = String(body.status || '').toLowerCase() === 'checked_in';
    req.body = {
      ...body,
      roomIds: undefined,
      autoAssignRooms: undefined,
      status: n > 1 && wantsCheckIn ? 'confirmed' : body.status,
      roomId: n === 1 ? picked[0].id : undefined,
      roomNumber: n === 1 ? picked[0].roomNumber : undefined,
      totalRooms: n,
      allocatedRooms: n,
      remainingRooms: body.bookingType === 'event' ? Math.max(0, (Number(body.requiredRooms) || 0) - n) : 0,
    };
    await runLegacy('POST', '/bookings', req, res);
    const created: any = res.body;
    if (res.statusCode >= 300 || !created?.id) return;

    let folioId: string | undefined = created.folioId;
    if (n > 1) {
      const b = await loadBooking(created.id);
      if (b) await saveBookingRooms(b, picked);
      if (b && wantsCheckIn) {
        const ciPath = `/bookings/${created.id}/checkin`;
        const ciReq: MobileRequest = { ...req, method: 'PATCH', path: ciPath, params: { id: created.id }, body: {} };
        const ciRes = createResponse();
        await runLegacy('PATCH', ciPath, ciReq, ciRes);
        if (ciRes.statusCode >= 300) {
          return res.status(500).json({
            error: 'The booking was saved but check-in did not finish. Open Arrivals and tap Check-In for this guest.',
            id: created.id,
          });
        }
        await occupyGroupRooms(b, picked);
        const [inv] = (await pool.query('SELECT id FROM invoices WHERE bookingId = ? LIMIT 1', [created.id])) as any;
        folioId = inv[0]?.id;
      }
    }
    res.status(201).json({ ...created, folioId, roomIds: picked.map((r) => r.id), roomNumbers: picked.map((r) => r.roomNumber) });
  });

  router.post('/bookings/walk-in', async (req, res) => {
    const body = req.body || {};
    const ci = ymd(body.checkInDate);
    const co = ymd(body.checkOutDate);
    if (body.roomId && ci && co) {
      const conflict = await roomConflict(String(body.roomId), ci, co);
      if (conflict) return res.status(409).json({ error: conflict });
    }
    return runLegacy('POST', '/bookings/walk-in', req, res);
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
    const required = Number(b.requiredRooms) || 0;
    res.json({
      success: true,
      id: b.id,
      roomIds: result.ids,
      roomNumbers: result.roomNumbers,
      allocatedRooms: result.ids.length,
      requiredRooms: required,
      remainingRooms: b.bookingType === 'event' ? Math.max(0, required - result.ids.length) : 0,
    });
  });

  // ---- Allocate N more rooms (event bookings; older app versions send only a count) ----
  router.patch('/bookings/:id/allocate', async (req, res) => {
    const extra = Number(req.body?.extraRooms);
    if (!Number.isInteger(extra) || extra <= 0) return res.status(400).json({ error: 'Enter how many rooms to add.' });
    const b = await loadBooking(req.params.id);
    if (!b) return res.status(404).json({ error: 'Booking not found.' });
    const current = await bookingRoomIds(b.id, b.roomId);
    // Older bookings stored only a count (no rooms): top up to that count plus the extra rooms.
    const toAdd = current.length ? extra : (Number(b.allocatedRooms) || 0) + extra;
    const free = (await freeRooms(b.hotelId, b.ci, b.co, b.id)).filter(
      (r) => !current.includes(r.id)
    );
    if (free.length < toAdd) {
      return res.status(409).json({ error: `Only ${free.length} more rooms are free from ${b.ci} to ${b.co}.` });
    }
    const result = await setRooms(b, [...current, ...free.slice(0, toAdd).map((r) => r.id)]);
    if ('error' in result) return res.status(409).json({ error: result.error });
    const required = Number(b.requiredRooms) || result.ids.length;
    res.json({
      success: true,
      id: b.id,
      roomIds: result.ids,
      roomNumbers: result.roomNumbers,
      requiredRooms: required,
      allocatedRooms: result.ids.length,
      remainingRooms: Math.max(0, required - result.ids.length),
    });
  });

  // ---- Event: take the whole hotel (older events held only some rooms) ----
  router.patch('/bookings/:id/block-hotel', async (req, res) => {
    const b = await loadBooking(req.params.id);
    if (!b) return res.status(404).json({ error: 'Booking not found.' });
    if (['CANCELLED', 'CHECKED_OUT'].includes(String(b.status).toUpperCase())) {
      return res.status(400).json({ error: 'This booking is closed.' });
    }
    const clashes = await overlappingBookings(b.hotelId, b.ci, b.co, b.id);
    if (clashes.length) {
      return res.status(409).json({
        error: `Can't book the whole hotel for ${b.ci} to ${b.co}. These bookings overlap:\n- ${clashes.join('\n- ')}`,
      });
    }
    const rooms = await allRooms(b.hotelId);
    const result = await setRooms(b, rooms.map((r) => r.id));
    if ('error' in result) return res.status(409).json({ error: result.error });
    await pool.query('UPDATE bookings SET requiredRooms = ?, remainingRooms = 0, updatedAt = NOW() WHERE id = ?', [rooms.length, b.id]);
    res.json({ success: true, id: b.id, allocatedRooms: result.ids.length, roomIds: result.ids, roomNumbers: result.roomNumbers });
  });

  // ---- Group check-in / check-out ----
  router.patch('/bookings/:id/checkin', async (req, res) => {
    const b = await loadBooking(req.params.id);
    if (!b) return res.status(404).json({ error: 'Booking not found' });
    const [group] = (await pool.query(
      `SELECT r.id, r.roomNumber
         FROM booking_rooms br JOIN rooms r ON r.id = br.roomId WHERE br.bookingId = ?`,
      [b.id]
    )) as any;
    if (group.length) {
      // A room is still taken only if another checked-in stay covers these dates
      // (a guest whose check-out date has come no longer holds the room).
      const ids = group.map((r: any) => r.id);
      const [busy] = (await pool.query(
        `SELECT DISTINCT r.roomNumber
           FROM bookings o JOIN rooms r ON r.id IN (${ids.map(() => '?').join(',')})
            AND (o.roomId = r.id OR EXISTS (SELECT 1 FROM booking_rooms x WHERE x.bookingId = o.id AND x.roomId = r.id))
          WHERE o.id <> ? AND UPPER(o.status) = 'CHECKED_IN' AND o.checkInDate < ? AND o.checkOutDate > ?`,
        [...ids, b.id, b.co, b.ci]
      )) as any;
      if (busy.length) {
        return res.status(409).json({
          error: `Room ${busy.map((r: any) => r.roomNumber).join(', ')} still has a guest. Check them out or change this booking's rooms first.`,
        });
      }
      // A group has no single room: don't let an empty roomId overwrite the booking.
      req.body = { ...(req.body || {}), roomId: undefined, roomNumber: undefined };
    } else if (req.body?.roomId && b.ci && b.co) {
      const conflict = await roomConflict(String(req.body.roomId), b.ci, b.co, b.id);
      if (conflict) return res.status(409).json({ error: conflict });
    }
    await runLegacy('PATCH', req.path, req, res);
    if (res.statusCode < 300 && group.length) await occupyGroupRooms(b, group);
  });

  router.patch('/bookings/:id/checkout', async (req, res) => {
    await runLegacy('PATCH', req.path, req, res);
    if (res.statusCode >= 300) return;
    // The check-out date becomes the day the guest really left (early or late), so
    // "Today's Check-outs" and the records show the real departure day.
    const today = istToday();
    await pool.query(
      `UPDATE bookings SET checkOutDate = ?, updatedAt = NOW()
        WHERE id = ? AND DATE(checkOutDate) <> ? AND DATE(checkInDate) <= ?`,
      [today, req.params.id, today, today]
    );
    await pool.query(
      `UPDATE rooms r JOIN booking_rooms br ON br.roomId = r.id
          SET r.status = 'AVAILABLE', r.housekeepingStatus = 'clean', r.currentGuestName = NULL, r.currentBookingId = NULL, r.updatedAt = NOW()
        WHERE br.bookingId = ? AND (r.currentBookingId = ? OR r.currentBookingId IS NULL)`,
      [req.params.id, req.params.id]
    );
  });
}
