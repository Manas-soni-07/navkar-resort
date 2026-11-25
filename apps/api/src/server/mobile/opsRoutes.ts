/**
 * Day-to-day fixes that replace ported handlers (registered before legacyRoutes, so they win).
 *
 *   GET  /attendance?hotelId=&date=YYYY-MM-DD   marks for one day (default: today in India)
 *   POST /attendance { staffId, status, date?, checkInTime? }
 *     - the hotel comes from the staff record, never from the client;
 *     - any past day can be marked; future days cannot;
 *     - staff.status (the "current status") only changes when marking today.
 *   POST  /salary-advances { staffId, amount, advanceDate?, reason?, paymentMethod? }
 *     - staffId is required so payroll can deduct it (the old form saved a free-text name only).
 *   PATCH /salary-advances/:id/link { staffId }   attach an old, unlinked advance to a staff member
 *   PATCH /bookings/:id/allocate { extraRooms }   allocate more rooms to an event/group booking
 *
 * Access rules (admin-only paths, hotel ownership of :id and staffId) are enforced in policy.ts.
 */
import pool from './db';
import { MobileRouter } from './router';
import type { MobileContext } from './context';

const STATUSES = new Set(['present', 'late', 'half_day', 'absent', 'on_leave']);

/** Today's date in India as YYYY-MM-DD. */
export function istToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date()
  );
}

const isDate = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

export function registerOpsRoutes(router: MobileRouter, ctx: MobileContext) {
  // ---------------- Attendance ----------------
  router.get('/attendance', async (req, res) => {
    const date = req.query.date ? String(req.query.date) : istToday();
    if (!isDate(date)) return res.status(400).json({ error: 'date must be YYYY-MM-DD.' });
    const hotelId = req.query.hotelId;
    const hotels = hotelId && hotelId !== 'all' ? [String(hotelId)] : ctx.allowedHotelIds;
    if (!hotels.length) return res.json([]);
    const [rows] = (await pool.query(
      `SELECT a.id, a.staffId, a.hotelId, a.status, a.checkInTime, s.fullName, s.role, s.department, s.employeeCode
         FROM attendances a JOIN staff s ON a.staffId = s.id
        WHERE DATE(a.date) = ? AND a.hotelId IN (${hotels.map(() => '?').join(',')})`,
      [date, ...hotels]
    )) as any;
    res.json(
      rows.map((r: any) => ({ ...r, status: String(r.status || '').toLowerCase(), date }))
    );
  });

  router.post('/attendance', async (req, res) => {
    const { staffId, status, checkInTime } = req.body || {};
    const date = req.body?.date ? String(req.body.date) : istToday();
    const st = String(status || '').toLowerCase();
    if (!staffId) return res.status(400).json({ error: 'staffId is required.' });
    if (!STATUSES.has(st)) return res.status(400).json({ error: 'Invalid attendance status.' });
    if (!isDate(date)) return res.status(400).json({ error: 'date must be YYYY-MM-DD.' });
    const today = istToday();
    if (date > today) return res.status(400).json({ error: 'Attendance cannot be marked for a future date.' });

    const [staff] = (await pool.query('SELECT id, hotelId FROM staff WHERE id = ? LIMIT 1', [staffId])) as any;
    if (!staff.length) return res.status(404).json({ error: 'Staff member not found.' });
    const hotelId = staff[0].hotelId; // policy.ts already checked the caller may access this hotel
    const time = st === 'present' || st === 'late' ? checkInTime || '09:00 AM' : st === 'half_day' ? checkInTime || '01:00 PM' : null;

    await pool.query(
      `INSERT INTO attendances (id, staffId, hotelId, date, checkIn, checkInTime, status, createdAt)
       VALUES (?, ?, ?, ?, NOW(), ?, ?, NOW())
       ON DUPLICATE KEY UPDATE status = VALUES(status), checkInTime = VALUES(checkInTime)`,
      [`att-${staffId}-${date}`, staffId, hotelId, date, time, st]
    );
    if (date === today) {
      await pool.query('UPDATE staff SET status = ?, checkInTime = ?, updatedAt = NOW() WHERE id = ?', [st, time, staffId]);
    }
    res.json({ success: true, staffId, status: st, date, checkInTime: time });
  });

  // ---------------- Salary advances ----------------
  router.post('/salary-advances', async (req, res) => {
    const { staffId, amount, reason, paymentMethod } = req.body || {};
    const advanceDate = req.body?.advanceDate ? String(req.body.advanceDate) : istToday();
    const amt = Number(amount);
    if (!staffId) return res.status(400).json({ error: 'Please choose the staff member who is taking the advance.' });
    if (!Number.isFinite(amt) || amt <= 0) return res.status(400).json({ error: 'Enter a valid advance amount.' });
    if (!isDate(advanceDate)) return res.status(400).json({ error: 'advanceDate must be YYYY-MM-DD.' });

    const [staff] = (await pool.query(
      'SELECT id, hotelId, fullName, firstName, lastName, role, designation FROM staff WHERE id = ? LIMIT 1',
      [staffId]
    )) as any;
    if (!staff.length) return res.status(404).json({ error: 'Staff member not found.' });
    const s = staff[0];
    const name = s.fullName || `${s.firstName || ''} ${s.lastName || ''}`.trim() || 'Staff Member';
    const id = `adv-${Date.now()}`;
    await pool.query(
      `INSERT INTO staff_advances
         (id, hotelId, staffId, staffName, staffRole, advanceDate, requestDate, approvedDate, amount, reason, paymentMethod, status, isDeducted, deductedMonth, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'APPROVED', FALSE, 'Pending', ?)`,
      [
        id,
        s.hotelId,
        s.id,
        name,
        s.role || s.designation || 'Staff',
        advanceDate,
        advanceDate,
        advanceDate,
        amt,
        reason || 'Salary advance',
        paymentMethod || 'Cash',
        `Advance of ₹${amt} recorded by ${ctx.user.email}`,
      ]
    );
    res.status(201).json({ success: true, id, staffId: s.id, staffName: name, amount: amt });
  });

  router.patch('/salary-advances/:id/link', async (req, res) => {
    const staffId = req.body?.staffId;
    if (!staffId) return res.status(400).json({ error: 'staffId is required.' });
    const [rows] = (await pool.query(
      `SELECT a.hotelId AS advHotel, s.hotelId AS staffHotel, s.fullName, s.role
         FROM staff_advances a, staff s WHERE a.id = ? AND s.id = ?`,
      [req.params.id, staffId]
    )) as any;
    if (!rows.length) return res.status(404).json({ error: 'Advance or staff member not found.' });
    if (rows[0].advHotel !== rows[0].staffHotel) {
      return res.status(400).json({ error: 'The staff member must belong to the same hotel as the advance.' });
    }
    await pool.query('UPDATE staff_advances SET staffId = ?, staffName = ?, staffRole = COALESCE(?, staffRole) WHERE id = ?', [
      staffId,
      rows[0].fullName,
      rows[0].role,
      req.params.id,
    ]);
    res.json({ success: true, id: req.params.id, staffId });
  });

  // ---------------- Group / event bookings ----------------
  router.patch('/bookings/:id/allocate', async (req, res) => {
    const extra = Number(req.body?.extraRooms);
    if (!Number.isInteger(extra) || extra <= 0) return res.status(400).json({ error: 'Enter how many rooms to add.' });
    const [rows] = (await pool.query(
      'SELECT requiredRooms, allocatedRooms, totalRooms FROM bookings WHERE id = ? LIMIT 1',
      [req.params.id]
    )) as any;
    if (!rows.length) return res.status(404).json({ error: 'Booking not found.' });
    const required = Number(rows[0].requiredRooms) || 0;
    const allocated = (Number(rows[0].allocatedRooms) || Number(rows[0].totalRooms) || 0) + extra;
    const remaining = Math.max(0, required - allocated);
    await pool.query(
      'UPDATE bookings SET allocatedRooms = ?, remainingRooms = ?, totalRooms = ?, updatedAt = NOW() WHERE id = ?',
      [allocated, remaining, allocated, req.params.id]
    );
    res.json({ success: true, id: req.params.id, requiredRooms: required, allocatedRooms: allocated, remainingRooms: remaining });
  });
}
