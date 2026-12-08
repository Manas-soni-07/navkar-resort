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
 *   (Room allocation for bookings lives in roomAllocationRoutes.ts.)
 *
 * Access rules (admin-only paths, hotel ownership of :id and staffId) are enforced in policy.ts.
 */
import pool from './db';
import { MobileRouter } from './router';
import type { MobileContext } from './context';

const STATUSES = new Set(['present', 'late', 'half_day', 'absent', 'on_leave']);

/** A staff member can take at most this many salary advances in one month. */
export const MAX_ADVANCES_PER_MONTH = 3;

/** Today's date in India as YYYY-MM-DD. */
export function istToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date()
  );
}

/** 'YYYY-MM-DD' plus n days. */
const addDaysIso = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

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

  // ---------------- Planned leave ----------------
  // Leave days are attendance marks with status on_leave, so on that day the staff member already
  // shows "On Leave" (until someone marks them differently). Unlike other marks, future dates are
  // allowed here. Payroll counts leave like an absence.
  router.get('/leave', async (req, res) => {
    const from = req.query.from ? String(req.query.from) : istToday();
    const to = req.query.to ? String(req.query.to) : addDaysIso(from, 90);
    if (!isDate(from) || !isDate(to) || to < from) return res.status(400).json({ error: 'from/to must be YYYY-MM-DD.' });
    const hotelId = req.query.hotelId;
    const hotels = hotelId && hotelId !== 'all' ? [String(hotelId)] : ctx.allowedHotelIds;
    if (!hotels.length) return res.json([]);
    const [rows] = (await pool.query(
      `SELECT staffId, DATE_FORMAT(date, '%Y-%m-%d') AS date
         FROM attendances
        WHERE hotelId IN (${hotels.map(() => '?').join(',')}) AND LOWER(status) = 'on_leave'
          AND DATE(date) BETWEEN ? AND ?
        ORDER BY date ASC`,
      [...hotels, from, to]
    )) as any;
    res.json(rows);
  });

  router.put('/staff/:id/leave', async (req, res) => {
    const today = istToday();
    const from = req.body?.from ? String(req.body.from) : today;
    const to = req.body?.to ? String(req.body.to) : addDaysIso(from, 365);
    const dates: string[] = Array.isArray(req.body?.dates) ? [...new Set<string>(req.body.dates.map(String))].sort() : [];
    if (!isDate(from) || !isDate(to) || to < from) return res.status(400).json({ error: 'from/to must be YYYY-MM-DD.' });
    if (dates.length > 200) return res.status(400).json({ error: 'Too many leave days in one go.' });
    if (dates.some((d) => !isDate(d) || d < from || d > to)) {
      return res.status(400).json({ error: `Leave days must be between ${from} and ${to}.` });
    }
    const [staff] = (await pool.query('SELECT id, hotelId FROM staff WHERE id = ? LIMIT 1', [req.params.id])) as any;
    if (!staff.length) return res.status(404).json({ error: 'Staff member not found.' });
    const s = staff[0];

    // Remove planned leave in the window that is no longer wanted (other marks are kept).
    await pool.query(
      `DELETE FROM attendances
        WHERE staffId = ? AND LOWER(status) = 'on_leave' AND DATE(date) BETWEEN ? AND ?
          ${dates.length ? `AND DATE_FORMAT(date, '%Y-%m-%d') NOT IN (${dates.map(() => '?').join(',')})` : ''}`,
      [s.id, from, to, ...dates]
    );
    if (dates.length) {
      const now = new Date();
      await pool.query(
        `INSERT INTO attendances (id, staffId, hotelId, date, checkIn, checkInTime, status, createdAt) VALUES ?
         ON DUPLICATE KEY UPDATE status = VALUES(status), checkInTime = VALUES(checkInTime)`,
        [dates.map((d) => [`att-${s.id}-${d}`, s.id, s.hotelId, d, now, null, 'on_leave', now])]
      );
    }
    if (dates.includes(today)) {
      await pool.query("UPDATE staff SET status = 'on_leave', checkInTime = NULL, updatedAt = NOW() WHERE id = ?", [s.id]);
    }
    res.json({ success: true, staffId: s.id, dates });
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

    // Client rule (26 Nov 2026): at most MAX_ADVANCES_PER_MONTH advances per staff member per month.
    const month = advanceDate.slice(0, 7);
    const [taken] = (await pool.query(
      `SELECT COUNT(*) AS n FROM staff_advances
        WHERE staffId = ? AND DATE_FORMAT(COALESCE(advanceDate, requestDate), '%Y-%m') = ?`,
      [s.id, month]
    )) as any;
    if (Number(taken[0]?.n || 0) >= MAX_ADVANCES_PER_MONTH) {
      const label = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(
        new Date(`${month}-01T00:00:00Z`)
      );
      return res.status(409).json({
        error: `${name} has already taken ${MAX_ADVANCES_PER_MONTH} advances in ${label}. No more than ${MAX_ADVANCES_PER_MONTH} advances are allowed in a month.`,
      });
    }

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
}
