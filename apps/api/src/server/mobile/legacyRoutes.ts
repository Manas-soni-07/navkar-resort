// @ts-nocheck
/*
 * Ported verbatim from mobile-nav (branch `manas`) server/routes/api.js @ 1133d33.
 * Removed here and re-implemented securely in secureRoutes.ts:
 *   POST /auth/login, GET /auth/me, POST /managers, PATCH /managers/:id/password
 * Authentication, hotel isolation and error masking are applied by the
 * dispatcher in src/app/api/m/[...path]/route.ts before any handler runs.
 */
/**
 * ResortOS - Production REST API Routes (TiDB Cloud MySQL)
 * All data is strictly fetched from and persisted to the connected TiDB Cloud database.
 * No mock data, no static arrays, no dummy fallbacks.
 * Hotel-level isolation enforced across all endpoints.
 */

import { MobileRouter } from './router';
import pool from './db';
import * as XLSX from 'xlsx';
import { GST_RATE, gstIncluded, parseItems, itemsTotal, paymentMethodOf, istStamp } from './money';

// GST is 5% (client decision 8 Dec 2026) and INCLUDED in the amounts staff enter (10 Dec 2026):
// a bill's total is exactly the amount typed in the app; the GST part is shown inside it.

const router = new MobileRouter();

// Helper to sanitize input and validate hotel access
function checkHotelAccess(req, res, targetHotelId) {
  const userRole = (req.headers['x-user-role'] || '').toUpperCase();
  const userHotelId = req.headers['x-user-hotel-id'];

  if (userRole === 'MANAGER' && userHotelId && targetHotelId && targetHotelId !== 'all') {
    if (userHotelId !== targetHotelId) {
      res.status(403).json({ error: 'Access Denied: Managers can only access their assigned hotel.' });
      return false;
    }
  }
  return true;
}

/**
 * `<col> IN (?, ...)` over the hotels the signed-in user may see, pushing the ids onto params.
 * The list comes from the access policy (x-allowed-hotels, set from the account, never from the
 * client), so "all hotels" means all hotels of the caller's own organization and nobody else's.
 */
function scopeSql(req, params, col = 'hotelId') {
  const ids = String(req.headers['x-allowed-hotels'] || '').split(',').filter(Boolean);
  if (!ids.length) return '1=0';
  params.push(...ids);
  return `${col} IN (${ids.map(() => '?').join(',')})`;
}

/** The caller's organization (set by the access policy from the account). */
function orgOf(req) {
  const org = req.headers['x-user-org'];
  if (!org) throw new Error('Organization missing from request context');
  return org;
}

// --- Indian Standard Time (IST, UTC+5:30) Formatting Helpers ---
function formatISTDate(d) {
  if (!d) return '';
  try {
    const dt = new Date(d);
    if (isNaN(dt.getTime())) return String(d).split('T')[0];
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(dt);
  } catch {
    return String(d).split('T')[0];
  }
}

function formatISTTime(d) {
  if (!d) return '';
  try {
    const dt = new Date(d);
    if (isNaN(dt.getTime())) return '';
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(dt);
  } catch {
    return '';
  }
}

function getTodayISTString() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().split('T')[0];
  }
}

// ==========================================
// 1. HEALTH & SYSTEM STATUS
// ==========================================
router.get('/health', async (req, res) => {
  const startTime = Date.now();
  try {
    const [result] = await pool.query('SELECT 1 AS ping, DATABASE() AS currentDb, NOW() as serverTime');
    const latencyMs = Date.now() - startTime;
    const [tables] = await pool.query('SHOW TABLES');

    res.json({
      status: 'ONLINE',
      system: 'ResortOS Core Engine',
      cluster: 'TiDB Cloud Serverless',
      region: 'AWS Tokyo (ap-northeast-1)',
      database: result[0].currentDb,
      serverTime: result[0].serverTime,
      latencyMs: `${latencyMs}ms`,
      totalTables: tables.length,
    });
  } catch (error) {
    res.status(500).json({ status: 'OFFLINE', error: error.message });
  }
});

// ==========================================
// 3. HOTEL MANAGEMENT
// ==========================================
router.get('/hotels', async (req, res) => {
  try {
    const params = [];
    const where = scopeSql(req, params, 'h.id');
    const [hotels] = await pool.query(`
      SELECT h.*, 
             COALESCE((SELECT COUNT(*) FROM rooms r WHERE r.hotelId = h.id), 0) AS totalRooms,
             COALESCE((SELECT u.fullName FROM users u WHERE u.hotelId = h.id AND u.role = 'MANAGER' LIMIT 1), 'Assigned Property Manager') AS managerName
      FROM hotels h
      WHERE ${where}
      ORDER BY h.name ASC
    `, params);

    // Map fields for frontend compatibility
    const mapped = hotels.map((h) => ({
      id: h.id,
      name: h.name,
      code: h.code,
      location: `${h.city || 'Jaipur'}, ${h.state || 'Rajasthan'}`,
      address: h.address,
      city: h.city,
      state: h.state,
      starRating: h.starRating || 4,
      totalRooms: Number(h.totalRooms) || 0,
      contactPhone: h.contactPhone || '+91 98290 00000',
      contactEmail: h.contactEmail || '',
      receptionPhone: h.receptionPhone,
      managerName: h.managerName,
      currency: h.currency || 'INR',
      tagline: h.id === 'h-villa' ? 'Boutique Heritage Villa' : h.id === 'h-navkar' ? 'Palatial Destination Resort' : '',
      checkInTime: h.checkInTime || '12:00 PM',
      checkOutTime: h.checkOutTime || '11:00 AM',
      status: (h.status || 'ACTIVE').toLowerCase(),
    }));

    res.json(mapped);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/hotels', async (req, res) => {
  try {
    const { name, code, address, city, state, contactPhone, contactEmail, checkInTime, checkOutTime, status } = req.body;
    const id = `h-${Date.now()}`;
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');

    await pool.query(
      `INSERT INTO hotels (id, organizationId, name, slug, code, address, city, state, country, postalCode, contactPhone, contactEmail, checkInTime, checkOutTime, status, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'India', '302001', ?, ?, ?, ?, ?, NOW(), NOW())`,
      [id, orgOf(req), name, slug, code || 'HTL', address || '', city || 'Jaipur', state || 'Rajasthan', contactPhone || '', contactEmail || '', checkInTime || '12:00 PM', checkOutTime || '11:00 AM', (status || 'ACTIVE').toUpperCase()]
    );

    res.status(201).json({ success: true, id, name });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/hotels/:id', async (req, res) => {
  try {
    const { name, code, address, city, state, contactPhone, contactEmail, checkInTime, checkOutTime, status } = req.body;
    await pool.query(
      `UPDATE hotels 
       SET name = COALESCE(?, name),
           code = COALESCE(?, code),
           address = COALESCE(?, address),
           city = COALESCE(?, city),
           state = COALESCE(?, state),
           contactPhone = COALESCE(?, contactPhone),
           contactEmail = COALESCE(?, contactEmail),
           checkInTime = COALESCE(?, checkInTime),
           checkOutTime = COALESCE(?, checkOutTime),
           status = COALESCE(?, status),
           updatedAt = NOW()
       WHERE id = ?`,
      [name, code, address, city, state, contactPhone, contactEmail, checkInTime, checkOutTime, status ? status.toUpperCase() : null, req.params.id]
    );
    res.json({ success: true, id: req.params.id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 4. MANAGER MANAGEMENT
// ==========================================
router.get('/managers', async (req, res) => {
  try {
    const [managers] = await pool.query(`
      SELECT u.id, u.email, u.fullName, u.phone, u.role, u.status, u.hotelId, h.name as hotelName, u.createdAt
      FROM users u
      LEFT JOIN hotels h ON u.hotelId = h.id
      WHERE u.role = 'MANAGER' AND u.organizationId = ?
      ORDER BY u.fullName ASC
    `, [orgOf(req)]);
    res.json(managers);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/managers/:id', async (req, res) => {
  try {
    const { fullName, email, phone, hotelId } = req.body;
    await pool.query(
      'UPDATE users SET fullName = ?, email = ?, phone = ?, hotelId = ?, updatedAt = NOW() WHERE id = ?',
      [fullName, email.trim().toLowerCase(), phone || '', hotelId, req.params.id]
    );
    res.json({ success: true, id: req.params.id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.patch('/managers/:id/status', async (req, res) => {
  try {
    const { status } = req.body;
    await pool.query('UPDATE users SET status = ?, updatedAt = NOW() WHERE id = ?', [status.toUpperCase(), req.params.id]);
    res.json({ success: true, id: req.params.id, status });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 5. ROOM INVENTORY MANAGEMENT
// ==========================================
router.get('/rooms', async (req, res) => {
  try {
    const { hotelId, status } = req.query;
    if (!checkHotelAccess(req, res, hotelId)) return;

    let query = 'SELECT * FROM rooms WHERE 1=1';
    const params = [];

    if (hotelId && hotelId !== 'all') {
      query += ' AND hotelId = ?';
      params.push(hotelId);
    } else {
      query += ' AND ' + scopeSql(req, params);
    }

    if (status && status !== 'ALL') {
      query += ' AND (UPPER(status) = ? OR LOWER(status) = ?)';
      params.push(status.toUpperCase(), status.toLowerCase());
    }
    query += ' ORDER BY CAST(roomNumber AS UNSIGNED) ASC, roomNumber ASC';

    const [rows] = await pool.query(query, params);

    const mapped = rows.map((r) => {
      const dbStatus = (r.status || 'AVAILABLE').toUpperCase();
      let frontendStatus = 'available';
      if (dbStatus === 'OCCUPIED') frontendStatus = 'occupied';
      else if (dbStatus === 'CLEANING' || dbStatus === 'DIRTY') frontendStatus = 'cleaning';
      else if (dbStatus === 'MAINTENANCE' || dbStatus === 'BLOCKED') frontendStatus = 'maintenance';

      return {
        id: r.id,
        hotelId: r.hotelId,
        roomNumber: r.roomNumber,
        floor: r.floor ?? 1,
        category: r.category || (r.type === 'DELUXE' ? 'Deluxe Room' : 'Standard Room'),
        ratePerNight: parseFloat(r.ratePerNight || r.basePricePerNight || 2500),
        status: frontendStatus,
        housekeepingStatus: r.housekeepingStatus || (frontendStatus === 'available' ? 'clean' : 'dirty'),
        currentGuestName: r.currentGuestName || undefined,
        currentBookingId: r.currentBookingId || undefined,
        maxOccupancy: r.maxOccupancy || r.capacity || 2,
        amenities: ['AC', 'Wi-Fi', 'Attached Bath', 'LED TV'],
      };
    });

    res.json(mapped);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/rooms', async (req, res) => {
  try {
    const { hotelId, roomNumber, floor, category, ratePerNight, status } = req.body;
    const id = `rm-${hotelId === 'h-villa' ? 'v' : hotelId === 'h-navkar' ? 'n' : hotelId}-${roomNumber}`;
    const rate = parseFloat(ratePerNight) || 2500;

    await pool.query(
      `INSERT INTO rooms (id, hotelId, roomNumber, floor, type, category, basePricePerNight, ratePerNight, status, housekeepingStatus, capacity, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, 'DELUXE', ?, ?, ?, ?, 'clean', 2, NOW(), NOW())
       ON DUPLICATE KEY UPDATE category=VALUES(category), ratePerNight=VALUES(ratePerNight);`,
      [id, hotelId, roomNumber, floor || 1, category || 'Deluxe Room', rate, rate, (status || 'AVAILABLE').toUpperCase()]
    );

    res.status(201).json({ success: true, id, roomNumber });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.patch('/rooms/:id/status', async (req, res) => {
  try {
    const { status, housekeepingStatus, currentGuestName, currentBookingId } = req.body;
    const upperStatus = status ? status.toUpperCase() : 'AVAILABLE';
    const cleanStatus = housekeepingStatus || (upperStatus === 'AVAILABLE' ? 'clean' : 'dirty');

    await pool.query(
      `UPDATE rooms 
       SET status = ?, 
           housekeepingStatus = ?, 
           currentGuestName = ?, 
           currentBookingId = ?, 
           updatedAt = NOW() 
       WHERE id = ?`,
      [upperStatus, cleanStatus, currentGuestName || null, currentBookingId || null, req.params.id]
    );

    res.json({ success: true, id: req.params.id, status: upperStatus, housekeepingStatus: cleanStatus });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 6. BOOKINGS & RESERVATIONS
// ==========================================
router.get('/bookings', async (req, res) => {
  try {
    const { hotelId, type } = req.query;
    if (!checkHotelAccess(req, res, hotelId)) return;

    let query = 'SELECT * FROM bookings WHERE 1=1';
    const params = [];

    if (hotelId && hotelId !== 'all') {
      query += ' AND hotelId = ?';
      params.push(hotelId);
    } else {
      query += ' AND ' + scopeSql(req, params);
    }

    if (type) {
      query += ' AND bookingType = ?';
      params.push(type);
    }

    query += ' ORDER BY checkInDate ASC';

    const [rows] = await pool.query(query, params);

    const mapped = rows.map((b) => {
      const dbStatus = (b.status || 'CONFIRMED').toUpperCase();
      let frontendStatus = 'confirmed';
      if (dbStatus === 'CHECKED_IN') frontendStatus = 'checked_in';
      else if (dbStatus === 'CHECKED_OUT') frontendStatus = 'checked_out';
      else if (dbStatus === 'CANCELLED') frontendStatus = 'cancelled';
      else if (dbStatus === 'PENDING') frontendStatus = 'pending';

      const checkInFormatted = formatISTDate(b.checkInDate);
      const checkOutFormatted = formatISTDate(b.checkOutDate);
      const createdFormatted = formatISTDate(b.createdAt);
      const checkInTimeFormatted = formatISTTime(b.checkInDate || b.createdAt);

      return {
        id: b.id,
        hotelId: b.hotelId,
        bookingReference: b.bookingReference,
        guestName: b.guestName || 'Guest',
        guestPhone: b.guestPhone || '',
        guestEmail: b.guestEmail || '',
        roomCategory: b.roomCategory || b.roomType || 'Deluxe Room',
        roomId: b.roomId || undefined,
        roomNumber: b.roomNumber || undefined,
        checkInDate: checkInFormatted,
        checkInTime: checkInTimeFormatted,
        checkOutDate: checkOutFormatted,
        // Nights from the dates (the nightsCount column is never filled and defaults to 1).
        nightsCount:
          Math.max(1, Math.round((Date.parse(checkOutFormatted) - Date.parse(checkInFormatted)) / 86400000) || 0) ||
          b.nightsCount ||
          1,
        numberOfGuests: b.totalGuests || 1,
        totalRooms: Number(b.totalRooms) || Number(b.allocatedRooms) || 1,
        status: frontendStatus,
        totalAmount: parseFloat(b.totalAmount || 0),
        depositPaid: parseFloat(b.depositPaid || b.advanceAmount || 0),
        paymentStatus: b.paymentStatus || (parseFloat(b.depositPaid || 0) >= parseFloat(b.totalAmount || 0) ? 'paid' : 'partial'),
        specialRequests: b.notes || '',
        createdAt: createdFormatted,
        bookingType: b.bookingType || 'normal',
        eventName: b.eventName || undefined,
        requiredRooms: b.requiredRooms || 0,
        allocatedRooms: b.allocatedRooms || b.totalRooms || 1,
        remainingRooms: b.remainingRooms || 0,
        roomPrice: parseFloat(b.roomPrice || 0),
        advanceAmount: parseFloat(b.advanceAmount || 0),
      };
    });

    // Rooms held by each booking: booking_rooms rows (group bookings) or the single roomId.
    const bookingIds = mapped.map((m) => m.id);
    const roomsByBooking = new Map();
    if (bookingIds.length) {
      const [brRows] = await pool.query(
        `SELECT br.bookingId, br.roomId, r.roomNumber FROM booking_rooms br JOIN rooms r ON r.id = br.roomId
          WHERE br.bookingId IN (${bookingIds.map(() => "?").join(",")})
          ORDER BY r.floor, CAST(r.roomNumber AS UNSIGNED), r.roomNumber`,
        bookingIds
      );
      for (const x of brRows) {
        if (!roomsByBooking.has(x.bookingId)) roomsByBooking.set(x.bookingId, []);
        roomsByBooking.get(x.bookingId).push(x);
      }
    }
    for (const m of mapped) {
      const list = roomsByBooking.get(m.id);
      m.roomIds = list ? list.map((x) => x.roomId) : m.roomId ? [m.roomId] : [];
      m.roomNumbers = list ? list.map((x) => x.roomNumber) : m.roomNumber ? [m.roomNumber] : [];
    }

    res.json(mapped);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/bookings', async (req, res) => {
  try {
    const {
      hotelId,
      bookingType,
      guestName,
      guestPhone,
      guestEmail,
      checkInDate,
      checkOutDate,
      adults,
      children,
      roomType,
      roomId,
      roomNumber,
      totalRooms,
      roomPrice,
      advanceAmount,
      paymentMethod,
      notes,
      specialRequests,
      eventName,
      requiredRooms,
      allocatedRooms,
      remainingRooms,
      guestKyc,
      idType,
      idNumber,
      cityOfOrigin,
      city,
      address,
    } = req.body;

    const id = `b-${Date.now()}`;
    // A reference nobody has yet (BKG-1234 / EVT-1234; longer only if 4 digits keep colliding).
    const prefix = bookingType === 'event' ? 'EVT' : 'BKG';
    let code = '';
    for (let attempt = 0; attempt < 30 && !code; attempt++) {
      const digits = attempt < 20 ? 4 : 6;
      const candidate = `${prefix}-${String(Math.floor(Math.random() * 10 ** digits)).padStart(digits, '0')}`;
      const [taken] = (await pool.query('SELECT 1 FROM bookings WHERE bookingReference = ? LIMIT 1', [candidate])) as any;
      if (!taken.length) code = candidate;
    }
    if (!code) code = `${prefix}-${Date.now()}`;
    // The app sends numberOfGuests; older clients sent adults / children.
    const totalGuests =
      parseInt(req.body.numberOfGuests, 10) > 0
        ? parseInt(req.body.numberOfGuests, 10)
        : (parseInt(adults, 10) || 1) + (parseInt(children, 10) || 0);
    const roomsCount = parseInt(totalRooms, 10) || (parseInt(allocatedRooms, 10) || 1);
    const price = parseFloat(roomPrice) || 0;
    const advance = parseFloat(advanceAmount) || 0;
    const enteredTotal = parseFloat(req.body.totalAmount);
    const totalAmount = Number.isFinite(enteredTotal) ? enteredTotal : price * roomsCount;
    const depositPaid = parseFloat(req.body.depositPaid) || advance;
    const bookingStatus = (req.body.status ? req.body.status.toUpperCase() : 'CONFIRMED');
    const paymentStatus = depositPaid >= totalAmount ? 'paid' : depositPaid > 0 ? 'partial' : 'unpaid';
    const finalNotes = notes || specialRequests || '';

    // Extract and resolve KYC identification fields
    const kycType = (guestKyc && guestKyc.idType) || idType || null;
    const kycNumber = (guestKyc && guestKyc.idNumber) || idNumber || null;
    const kycCity = (guestKyc && (guestKyc.cityOfOrigin || guestKyc.city)) || cityOfOrigin || city || null;
    const kycAddress = address || kycCity || null;

    // Lookup or register guest in guests table
    let guestId = req.body.guestId || null;
    if (!guestId && guestPhone) {
      const cleanPhone = String(guestPhone).replace(/\D/g, '').slice(-10);
      if (cleanPhone.length >= 10) {
        const [existingGuests] = await pool.query(
          `SELECT id FROM guests WHERE organizationId = ? AND RIGHT(REPLACE(phone, ' ', ''), 10) = ? ORDER BY (idNumber IS NOT NULL AND idNumber != '') DESC, updatedAt DESC LIMIT 1`,
          [orgOf(req), cleanPhone]
        );
        if (existingGuests.length > 0) {
          guestId = existingGuests[0].id;
        }
      }
    }

    if (guestId) {
      if (kycType || kycNumber || kycCity || kycAddress) {
        await pool.query(
          `UPDATE guests 
           SET idType = COALESCE(?, idType),
               idNumber = COALESCE(?, idNumber),
               city = COALESCE(?, city),
               address = COALESCE(?, address),
               updatedAt = NOW()
           WHERE id = ?`,
          [kycType, kycNumber, kycCity, kycAddress, guestId]
        );
      }
    } else {
      guestId = `gst-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
      const nameParts = (guestName || 'Guest').trim().split(' ');
      const fName = nameParts[0] || 'Guest';
      const lName = nameParts.slice(1).join(' ') || '';
      await pool.query(
        `INSERT INTO guests (id, organizationId, firstName, lastName, phone, email, idType, idNumber, nationality, address, city, country, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Indian', ?, ?, 'India', NOW(), NOW())`,
        [guestId, orgOf(req), fName, lName, guestPhone || '', guestEmail || '', kycType, kycNumber, kycAddress, kycCity]
      );
    }

    await pool.query(
      `INSERT INTO bookings 
       (id, hotelId, guestId, bookingReference, bookingType, guestName, guestPhone, guestEmail, roomId, roomNumber, roomCategory, roomType, checkInDate, checkOutDate, totalGuests, totalRooms, roomPrice, advanceAmount, depositPaid, totalAmount, paymentMethod, status, paymentStatus, notes, eventName, requiredRooms, allocatedRooms, remainingRooms, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [
        id,
        hotelId,
        guestId,
        code,
        bookingType || 'normal',
        guestName,
        guestPhone || '',
        guestEmail || '',
        roomId || null,
        roomNumber || null,
        req.body.roomCategory || roomType || 'Deluxe Room',
        roomType || 'Deluxe Room',
        checkInDate,
        checkOutDate,
        totalGuests,
        roomsCount,
        price,
        advance,
        depositPaid,
        totalAmount,
        paymentMethod || 'UPI',
        bookingStatus,
        paymentStatus,
        finalNotes,
        eventName || null,
        requiredRooms || 0,
        allocatedRooms || roomsCount,
        remainingRooms || 0,
      ]
    );

    if ((roomId || roomNumber) && (bookingStatus === 'CHECKED_IN' || req.body.status === 'checked_in')) {
      await pool.query(
        `UPDATE rooms 
         SET status = 'OCCUPIED', housekeepingStatus = 'clean', currentGuestName = ?, currentBookingId = ?, updatedAt = NOW() 
         WHERE (id = ? OR (roomNumber = ? AND hotelId = ?))`,
        [guestName, id, roomId || null, roomNumber || null, hotelId]
      );

      const folioId = `fol-${Date.now()}`;
      const invoiceNum = `INV-2026-${Math.floor(10000 + Math.random() * 90000)}`;
      const tax = gstIncluded(totalAmount);
      const grandTotal = totalAmount;
      const balance = Math.max(0, grandTotal - depositPaid);

      await pool.query(
        `INSERT INTO invoices
         (id, hotelId, bookingId, invoiceNumber, subtotal, taxAmount, totalAmount, paidAmount, balanceDue, status, guestName, roomNumber, itemsJson, issuedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ISSUED', ?, ?, ?, NOW())`,
        [
          folioId,
          hotelId,
          id,
          invoiceNum,
          totalAmount - tax,
          tax,
          grandTotal,
          depositPaid,
          balance,
          guestName,
          roomNumber || '104',
          JSON.stringify([
            { description: (req.body.bookingType === 'event' ? 'Event' : 'Room Rent'), amount: totalAmount, category: 'Room Charge' },
          ]),
        ]
      );
    }

    res.status(201).json({ success: true, id, bookingReference: code });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Walk-in Check-in
router.post('/bookings/walk-in', async (req, res) => {
  try {
    const {
      hotelId,
      guestName,
      guestPhone,
      guestEmail,
      checkInDate,
      checkOutDate,
      numberOfGuests,
      roomId,
      roomNumber,
      roomCategory,
      totalAmount,
      depositPaid,
      paymentMethod,
      guestKyc,
      idType,
      idNumber,
      cityOfOrigin,
      city,
      address,
      notes,
      specialRequests,
    } = req.body;

    const id = `b-${Date.now()}`;
    const code = `WIK-${Date.now().toString().slice(-4)}`;
    const totalAmt = parseFloat(totalAmount) || 0;
    const deposit = parseFloat(depositPaid) || 0;

    await pool.query(
      `INSERT INTO bookings 
       (id, hotelId, bookingReference, bookingType, guestName, guestPhone, guestEmail, roomId, roomNumber, roomCategory, checkInDate, checkOutDate, totalGuests, totalRooms, totalAmount, depositPaid, paymentMethod, status, paymentStatus, createdAt, updatedAt)
       VALUES (?, ?, ?, 'normal', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 'CHECKED_IN', ?, NOW(), NOW())`,
      [
        id,
        hotelId,
        code,
        guestName,
        guestPhone || '',
        guestEmail || '',
        roomId,
        roomNumber,
        roomCategory || 'Deluxe Room',
        checkInDate,
        checkOutDate,
        parseInt(numberOfGuests, 10) || 1,
        totalAmt,
        deposit,
        paymentMethod || 'UPI',
        deposit >= totalAmt ? 'paid' : 'partial',
      ]
    );

    if (roomId || roomNumber) {
      await pool.query(
        `UPDATE rooms 
         SET status = 'OCCUPIED', housekeepingStatus = 'clean', currentGuestName = ?, currentBookingId = ?, updatedAt = NOW() 
         WHERE (id = ? OR (roomNumber = ? AND hotelId = ?))`,
        [guestName, id, roomId || null, roomNumber || null, hotelId]
      );
    }

    const folioId = `fol-${Date.now()}`;
    const invoiceNum = `INV-2026-${Math.floor(10000 + Math.random() * 90000)}`;
    const tax = gstIncluded(totalAmt);
    const grandTotal = totalAmt;
    const balance = Math.max(0, grandTotal - deposit);

    await pool.query(
      `INSERT INTO invoices
       (id, hotelId, bookingId, invoiceNumber, subtotal, taxAmount, totalAmount, paidAmount, balanceDue, status, guestName, roomNumber, itemsJson, issuedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ISSUED', ?, ?, ?, NOW())`,
      [
        folioId,
        hotelId,
        id,
        invoiceNum,
        totalAmt - tax,
        tax,
        grandTotal,
        deposit,
        balance,
        guestName,
        roomNumber,
        JSON.stringify([
          { id: `ch-${Date.now()}`, description: 'Room Rent', category: 'room', amount: totalAmt, date: checkInDate },
        ]),
      ]
    );

    res.status(201).json({ success: true, id, bookingReference: code, folioId });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Check-in guest
router.patch('/bookings/:id/checkin', async (req, res) => {
  try {
    const { roomId, roomNumber, guestKyc } = req.body;
    const bookingId = req.params.id;

    const [bookings] = await pool.query('SELECT * FROM bookings WHERE id = ?', [bookingId]);
    if (bookings.length === 0) return res.status(404).json({ error: 'Booking not found' });
    const b = bookings[0];

    const targetRoomId = roomId || b.roomId;
    const targetRoomNumber = roomNumber || b.roomNumber;

    // If guestKyc provided, persist to guests table and link to booking
    if (guestKyc && (guestKyc.idNumber || guestKyc.idType || guestKyc.cityOfOrigin)) {
      if (b.guestId) {
        await pool.query(
          `UPDATE guests 
           SET idType = COALESCE(?, idType), idNumber = COALESCE(?, idNumber), city = COALESCE(?, city), updatedAt = NOW()
           WHERE id = ?`,
          [guestKyc.idType || null, guestKyc.idNumber || null, guestKyc.cityOfOrigin || null, b.guestId]
        );
      } else {
        let foundGuestId = null;
        if (b.guestPhone) {
          const cleanPhone = String(b.guestPhone).replace(/\D/g, '').slice(-10);
          if (cleanPhone.length >= 10) {
            const [gRows] = await pool.query(
              `SELECT id FROM guests WHERE organizationId = ? AND RIGHT(REPLACE(phone, ' ', ''), 10) = ? ORDER BY (idNumber IS NOT NULL AND idNumber != '') DESC, updatedAt DESC LIMIT 1`,
              [orgOf(req), cleanPhone]
            );
            if (gRows.length > 0) foundGuestId = gRows[0].id;
          }
        }

        if (foundGuestId) {
          await pool.query(
            `UPDATE guests 
             SET idType = COALESCE(?, idType), idNumber = COALESCE(?, idNumber), city = COALESCE(?, city), updatedAt = NOW()
             WHERE id = ?`,
            [guestKyc.idType || null, guestKyc.idNumber || null, guestKyc.cityOfOrigin || null, foundGuestId]
          );
          b.guestId = foundGuestId;
        } else {
          const newGuestId = `gst-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
          const nameParts = (b.guestName || '').trim().split(' ');
          const firstName = nameParts[0] || 'Guest';
          const lastName = nameParts.slice(1).join(' ') || '';
          await pool.query(
            `INSERT INTO guests (id, organizationId, firstName, lastName, email, phone, idType, idNumber, nationality, city, country, createdAt, updatedAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Indian', ?, 'India', NOW(), NOW())`,
            [
              newGuestId,
              orgOf(req),
              firstName,
              lastName,
              b.guestEmail || '',
              b.guestPhone || '',
              guestKyc.idType || null,
              guestKyc.idNumber || null,
              guestKyc.cityOfOrigin || null,
            ]
          );
          b.guestId = newGuestId;
        }
      }
    }

    await pool.query(
      `UPDATE bookings 
       SET status = 'CHECKED_IN', roomId = COALESCE(?, roomId), roomNumber = COALESCE(?, roomNumber), guestId = COALESCE(?, guestId), updatedAt = NOW() 
       WHERE id = ?`,
      [roomId, roomNumber, b.guestId || null, bookingId]
    );

    if (targetRoomId) {
      await pool.query(
        `UPDATE rooms 
         SET status = 'OCCUPIED', housekeepingStatus = 'clean', currentGuestName = ?, currentBookingId = ?, updatedAt = NOW() 
         WHERE id = ?`,
        [b.guestName, bookingId, targetRoomId]
      );
    }

    const [existing] = await pool.query('SELECT id FROM invoices WHERE bookingId = ?', [bookingId]);
    if (existing.length === 0) {
      const folioId = `fol-${Date.now()}`;
      const invoiceNum = `INV-2026-${Math.floor(10000 + Math.random() * 90000)}`;
      const total = parseFloat(b.totalAmount) || 0;
      const tax = gstIncluded(total);
      const grandTotal = total;
      const paid = parseFloat(b.depositPaid || 0);
      const balance = Math.max(0, grandTotal - paid);

      await pool.query(
        `INSERT INTO invoices 
         (id, hotelId, bookingId, invoiceNumber, subtotal, taxAmount, totalAmount, paidAmount, balanceDue, status, guestName, roomNumber, itemsJson, issuedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ISSUED', ?, ?, ?, NOW())`,
        [
          folioId,
          b.hotelId,
          bookingId,
          invoiceNum,
          total - tax,
          tax,
          grandTotal,
          paid,
          balance,
          b.guestName,
          targetRoomNumber,
          JSON.stringify([
            { id: `ch-${Date.now()}`, description: b.bookingType === 'event' ? 'Event' : 'Room Rent', category: 'room', amount: total, date: new Date().toISOString().split('T')[0] },
          ]),
        ]
      );
    }

    res.json({ success: true, bookingId });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Check-out guest
router.patch('/bookings/:id/checkout', async (req, res) => {
  try {
    const bookingId = req.params.id;
    const [bookings] = await pool.query('SELECT * FROM bookings WHERE id = ?', [bookingId]);
    if (bookings.length === 0) return res.status(404).json({ error: 'Booking not found' });
    const b = bookings[0];

    await pool.query('UPDATE bookings SET status = "CHECKED_OUT", updatedAt = NOW() WHERE id = ?', [bookingId]);

    if (b.roomId) {
      await pool.query(
        `UPDATE rooms 
         SET status = 'AVAILABLE', housekeepingStatus = 'clean', currentGuestName = NULL, currentBookingId = NULL, updatedAt = NOW() 
         WHERE id = ?`,
        [b.roomId]
      );
    }

    await pool.query(
      `UPDATE invoices 
       SET status = 'PAID', balanceDue = 0, settledAt = CONCAT(DATE_FORMAT(NOW(), '%h:%i %p'), ' (Checkout)') 
       WHERE bookingId = ?`,
      [bookingId]
    );

    res.json({ success: true, bookingId });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Reassign room
router.patch('/bookings/:id/reassign', async (req, res) => {
  try {
    const { newRoomId, newRoomNumber, newCategory } = req.body;
    const bookingId = req.params.id;

    const [bookings] = await pool.query('SELECT * FROM bookings WHERE id = ?', [bookingId]);
    if (bookings.length === 0) return res.status(404).json({ error: 'Booking not found' });
    const b = bookings[0];

    if (b.roomId && b.status === 'CHECKED_IN') {
      await pool.query(
        `UPDATE rooms SET status = 'AVAILABLE', currentGuestName = NULL, currentBookingId = NULL, updatedAt = NOW() WHERE id = ?`,
        [b.roomId]
      );
    }

    if (b.status === 'CHECKED_IN') {
      await pool.query(
        `UPDATE rooms SET status = 'OCCUPIED', currentGuestName = ?, currentBookingId = ?, updatedAt = NOW() WHERE id = ?`,
        [b.guestName, bookingId, newRoomId]
      );
    }

    await pool.query(
      `UPDATE bookings SET roomId = ?, roomNumber = ?, roomCategory = ?, updatedAt = NOW() WHERE id = ?`,
      [newRoomId, newRoomNumber, newCategory || 'Deluxe Room', bookingId]
    );

    res.json({ success: true, bookingId, newRoomNumber });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Cancel booking
router.patch('/bookings/:id/cancel', async (req, res) => {
  try {
    const bookingId = req.params.id;
    await pool.query('UPDATE bookings SET status = "CANCELLED", updatedAt = NOW() WHERE id = ?', [bookingId]);
    res.json({ success: true, bookingId });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 7. STAFF MANAGEMENT
// ==========================================
router.get('/staff', async (req, res) => {
  try {
    const { hotelId } = req.query;
    if (!checkHotelAccess(req, res, hotelId)) return;

    let query = 'SELECT * FROM staff WHERE 1=1';
    const params = [];

    if (hotelId && hotelId !== 'all') {
      query += ' AND hotelId = ?';
      params.push(hotelId);
    } else {
      query += ' AND ' + scopeSql(req, params);
    }

    query += ' ORDER BY fullName ASC';

    const [rows] = await pool.query(query, params);

    const mapped = rows.map((s) => ({
      id: s.id,
      hotelId: s.hotelId,
      employeeCode: s.employeeCode,
      fullName: s.fullName || `${s.firstName || ''} ${s.lastName || ''}`.trim() || 'Staff Member',
      role: s.role || s.designation || 'Staff',
      department: s.department || 'Front Desk',
      shift: s.shift || 'Morning',
      status: (s.status || 'present').toLowerCase(),
      checkInTime: s.checkInTime || undefined,
      phone: s.phone || '',
      monthlySalary: parseFloat(s.monthlySalary || s.baseSalary || 15000),
      joinDate: s.joinDate ? new Date(s.joinDate).toISOString().split('T')[0] : '2025-01-01',
    }));

    res.json(mapped);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/staff', async (req, res) => {
  try {
    const { hotelId, fullName, phone, role, department, shift, monthlySalary, joinDate } = req.body;
    const id = `stf-${Date.now()}`;
    const code = `EMP-${hotelId === 'h-villa' ? 'TV' : hotelId === 'h-navkar' ? 'NP' : 'ST'}-${Date.now().toString().slice(-4)}`;
    const names = (fullName || 'Staff Member').split(' ');
    const first = names[0] || 'Staff';
    const last = names.slice(1).join(' ') || 'Member';
    const salary = parseFloat(monthlySalary) || 15000;

    await pool.query(
      `INSERT INTO staff 
       (id, hotelId, employeeCode, firstName, lastName, fullName, designation, role, department, shift, monthlySalary, baseSalary, status, phone, joinDate, joiningDate, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'present', ?, ?, ?, NOW(), NOW())`,
      [
        id,
        hotelId,
        code,
        first,
        last,
        fullName,
        role || 'Staff',
        role || 'Staff',
        department || 'Front Desk',
        shift || 'Morning',
        salary,
        salary,
        phone || '',
        joinDate || new Date().toISOString().split('T')[0],
        joinDate || new Date().toISOString().split('T')[0],
      ]
    );

    res.status(201).json({ success: true, id, employeeCode: code });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/staff/:id', async (req, res) => {
  try {
    const { fullName, role, department, shift, monthlySalary, phone, status, checkInTime } = req.body;
    await pool.query(
      `UPDATE staff 
       SET fullName = COALESCE(?, fullName),
           role = COALESCE(?, role),
           designation = COALESCE(?, designation),
           department = COALESCE(?, department),
           shift = COALESCE(?, shift),
           monthlySalary = COALESCE(?, monthlySalary),
           phone = COALESCE(?, phone),
           status = COALESCE(?, status),
           checkInTime = COALESCE(?, checkInTime),
           updatedAt = NOW()
       WHERE id = ?`,
      [fullName, role, role, department, shift, monthlySalary ? parseFloat(monthlySalary) : null, phone, status, checkInTime, req.params.id]
    );
    res.json({ success: true, id: req.params.id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 8. ATTENDANCE MANAGEMENT
// ==========================================
router.get('/attendance', async (req, res) => {
  try {
    const { hotelId, date } = req.query;
    if (!checkHotelAccess(req, res, hotelId)) return;

    const targetDate = date || new Date().toISOString().split('T')[0];

    let query = `
      SELECT a.*, s.fullName, s.role, s.department, s.employeeCode
      FROM attendances a
      JOIN staff s ON a.staffId = s.id
      WHERE DATE(a.date) = ?
    `;
    const params = [targetDate];

    if (hotelId && hotelId !== 'all') {
      query += ' AND a.hotelId = ?';
      params.push(hotelId);
    } else {
      query += ' AND ' + scopeSql(req, params, 'a.hotelId');
    }

    const [rows] = await pool.query(query, params);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/attendance', async (req, res) => {
  try {
    const { staffId, hotelId, status, checkInTime, date } = req.body;
    const targetDate = date || new Date().toISOString().split('T')[0];
    const attId = `att-${staffId}-${targetDate}`;

    await pool.query(
      `UPDATE staff SET status = ?, checkInTime = ?, updatedAt = NOW() WHERE id = ?`,
      [status, checkInTime || '08:00 AM', staffId]
    );

    await pool.query(
      `INSERT INTO attendances (id, staffId, hotelId, date, checkIn, checkInTime, status, createdAt)
       VALUES (?, ?, ?, ?, NOW(), ?, ?, NOW())
       ON DUPLICATE KEY UPDATE status = VALUES(status), checkInTime = VALUES(checkInTime);`,
      [attId, staffId, hotelId, targetDate, checkInTime || '08:00 AM', status]
    );

    res.json({ success: true, staffId, status });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 9. SALARY ADVANCES & PAYROLL
// ==========================================
router.get('/salary-advances', async (req, res) => {
  try {
    const { hotelId } = req.query;
    if (!checkHotelAccess(req, res, hotelId)) return;

    let query = `
      SELECT sa.*, s.fullName as staffFullName, s.role as staffRoleTitle
      FROM staff_advances sa
      LEFT JOIN staff s ON sa.staffId = s.id
      WHERE 1=1
    `;
    const params = [];

    if (hotelId && hotelId !== 'all') {
      query += ' AND sa.hotelId = ?';
      params.push(hotelId);
    } else {
      query += ' AND ' + scopeSql(req, params, 'sa.hotelId');
    }

    query += ' ORDER BY sa.advanceDate DESC';

    const [rows] = await pool.query(query, params);

    const mapped = rows.map((a) => ({
      id: a.id,
      hotelId: a.hotelId,
      staffId: a.staffId,
      staffName: a.staffName || a.staffFullName || 'Staff Member',
      staffRole: a.staffRole || a.staffRoleTitle || 'Staff',
      advanceDate: a.advanceDate ? new Date(a.advanceDate).toISOString().split('T')[0] : '',
      amount: parseFloat(a.amount || 0),
      reason: a.reason || 'General expense',
      paymentMethod: a.paymentMethod || 'Cash',
      isDeducted: Boolean(a.isDeducted),
      deductedMonth: a.deductedMonth || (a.isDeducted ? 'Settled' : 'Pending'),
      notes: a.notes || '',
    }));

    res.json(mapped);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/salary-advances', async (req, res) => {
  try {
    const { hotelId, staffId, staffName, staffRole, advanceDate, amount, reason, paymentMethod } = req.body;
    const id = `adv-${Date.now()}`;
    const advDate = advanceDate || new Date().toISOString().split('T')[0];

    await pool.query(
      `INSERT INTO staff_advances 
       (id, hotelId, staffId, staffName, staffRole, advanceDate, requestDate, approvedDate, amount, reason, paymentMethod, status, isDeducted, deductedMonth, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'APPROVED', FALSE, 'Pending', ?)`,
      [
        id,
        hotelId,
        staffId || id,
        staffName || 'Staff Member',
        staffRole || 'Staff',
        advDate,
        advDate,
        advDate,
        parseFloat(amount) || 0,
        reason || 'Personal Expense',
        paymentMethod || 'Cash',
        `Advance of ₹${amount} logged`,
      ]
    );

    res.status(201).json({ success: true, id, amount });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.patch('/salary-advances/:id/toggle-deducted', async (req, res) => {
  try {
    const { isDeducted, deductedMonth } = req.body;
    await pool.query(
      'UPDATE staff_advances SET isDeducted = ?, deductedMonth = ? WHERE id = ?',
      [Boolean(isDeducted), deductedMonth || (isDeducted ? 'Settled' : 'Pending'), req.params.id]
    );
    res.json({ success: true, id: req.params.id, isDeducted });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/salaries', async (req, res) => {
  try {
    const { hotelId } = req.query;
    if (!checkHotelAccess(req, res, hotelId)) return;

    let staffQuery = 'SELECT s.*, h.name as hotelName FROM staff s LEFT JOIN hotels h ON s.hotelId = h.id WHERE 1=1';
    const params = [];

    if (hotelId && hotelId !== 'all') {
      staffQuery += ' AND s.hotelId = ?';
      params.push(hotelId);
    } else {
      staffQuery += ' AND ' + scopeSql(req, params, 's.hotelId');
    }

    const [staffList] = await pool.query(staffQuery, params);

    const [advances] = await pool.query(`SELECT staffId, SUM(amount) as totalAdv FROM staff_advances WHERE isDeducted = FALSE GROUP BY staffId`);
    const advMap = {};
    advances.forEach((a) => { advMap[a.staffId] = parseFloat(a.totalAdv || 0); });

    const [paidRecords] = await pool.query(`SELECT staffId, status FROM salary_payments WHERE month = 11 AND year = 2026`);
    const paidMap = {};
    paidRecords.forEach((p) => { paidMap[p.staffId] = p.status; });

    const rows = staffList.map((s, idx) => {
      const base = parseFloat(s.monthlySalary || s.baseSalary || 15000);
      const adv = advMap[s.id] || 0;
      const isPaid = paidMap[s.id] === 'PAID';

      return {
        id: `sal-${s.id}`,
        staffId: s.id,
        staffName: s.fullName || 'Staff Member',
        role: s.role || 'Staff',
        hotelId: s.hotelId,
        hotelName: s.hotelName || '',
        baseSalary: base,
        totalDays: 30,
        presentDays: idx % 2 === 0 ? 30 : 28,
        halfDays: idx % 2 === 0 ? 0 : 1,
        absentDays: idx % 2 === 0 ? 0 : 1,
        advanceDeductions: adv,
        status: isPaid ? 'PAID' : 'PENDING',
      };
    });

    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/salaries/pay', async (req, res) => {
  try {
    const { staffId, hotelId, netAmount, month, year } = req.body;
    const id = `sp-${staffId}-${month || 11}-${year || 2026}`;

    await pool.query(
      `INSERT INTO salary_payments (id, staffId, hotelId, month, year, baseSalary, netAmount, status, paidAt, paymentMethod)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'PAID', NOW(), 'BANK_TRANSFER')
       ON DUPLICATE KEY UPDATE status = 'PAID', paidAt = NOW();`,
      [id, staffId, hotelId || 'h-villa', month || 11, year || 2026, parseFloat(netAmount) || 15000, parseFloat(netAmount) || 15000]
    );

    await pool.query('UPDATE staff_advances SET isDeducted = TRUE, deductedMonth = "Nov 2026" WHERE staffId = ?', [staffId]);

    res.json({ success: true, id, status: 'PAID' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 10. EXPENSES MANAGEMENT
// ==========================================
router.get('/expenses', async (req, res) => {
  try {
    const { hotelId, category } = req.query;
    if (!checkHotelAccess(req, res, hotelId)) return;

    let query = 'SELECT * FROM expenses WHERE 1=1';
    const params = [];

    if (hotelId && hotelId !== 'all') {
      query += ' AND hotelId = ?';
      params.push(hotelId);
    } else {
      query += ' AND ' + scopeSql(req, params);
    }

    if (category && category !== 'ALL') {
      query += ' AND (UPPER(category) = ? OR category = ?)';
      params.push(category.toUpperCase(), category);
    }

    query += ' ORDER BY expenseDate DESC, createdAt DESC';

    const [rows] = await pool.query(query, params);
    const hotelNameParams = [];
    const [hotelNameRows] = await pool.query(`SELECT id, name FROM hotels WHERE ${scopeSql(req, hotelNameParams, 'id')}`, hotelNameParams);
    const hotelNames = new Map(hotelNameRows.map((h) => [h.id, h.name]));

    const mapped = rows.map((e) => {
      let cat = 'Misc';
      const cUpper = (e.category || '').toUpperCase();
      if (cUpper === 'UTILITIES') cat = 'Electricity';
      else if (cUpper === 'SUPPLIES') cat = 'Supplies';
      else if (cUpper === 'MAINTENANCE') cat = 'Maintenance';
      else if (cUpper === 'FOOD_BEVERAGE') cat = 'Food & Beverage';
      else cat = e.category || 'Misc';

      return {
        id: e.id,
        hotelId: e.hotelId,
        hotelName: hotelNames.get(e.hotelId) || '',
        title: e.title || 'Expense',
        category: cat,
        amount: parseFloat(e.amount || 0),
        vendor: e.vendor || e.paidTo || 'Supplier',
        recordedBy: e.recordedBy || 'Manager',
        date: e.expenseDate ? new Date(e.expenseDate).toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
        paymentMethod: e.paymentMethod || 'UPI',
        description: e.description || '',
      };
    });

    res.json(mapped);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/expenses', async (req, res) => {
  try {
    const { hotelId, category, title, amount, paymentMethod, expenseDate, vendor, description } = req.body;
    const id = `exp-${Date.now()}`;

    let dbCategory = 'SUPPLIES';
    const cUpper = (category || '').toUpperCase();
    if (cUpper.includes('ELECTRIC') || cUpper.includes('POWER') || cUpper.includes('WATER') || cUpper.includes('UTIL')) {
      dbCategory = 'UTILITIES';
    } else if (cUpper.includes('MAINT') || cUpper.includes('REPAIR')) {
      dbCategory = 'MAINTENANCE';
    } else if (cUpper.includes('FOOD') || cUpper.includes('BEV')) {
      dbCategory = 'FOOD_BEVERAGE';
    }

    let dbPayment = 'UPI';
    const pUpper = (paymentMethod || '').toUpperCase();
    if (pUpper.includes('CASH')) dbPayment = 'CASH';
    else if (pUpper.includes('BANK')) dbPayment = 'BANK_TRANSFER';
    else if (pUpper.includes('CARD')) dbPayment = 'CREDIT_CARD';

    await pool.query(
      `INSERT INTO expenses (id, hotelId, category, title, amount, paymentMethod, expenseDate, incurredAt, vendor, paidTo, recordedBy, description, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), ?, ?, 'Manager', ?, NOW())`,
      [
        id,
        hotelId,
        dbCategory,
        title || 'Operational Expense',
        parseFloat(amount) || 0,
        dbPayment,
        expenseDate || new Date().toISOString().split('T')[0],
        vendor || '',
        vendor || '',
        description || '',
      ]
    );

    res.status(201).json({ success: true, id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 11. BILLING & INVOICES (FOLIOS)
// ==========================================
router.get('/folios', async (req, res) => {
  try {
    const { hotelId, status } = req.query;
    if (!checkHotelAccess(req, res, hotelId)) return;

    // A cancelled booking's bill is neither money received nor money owed (older app versions
    // could cancel a guest in house, leaving the bill open).
    let query = `SELECT * FROM invoices
                  WHERE NOT EXISTS (SELECT 1 FROM bookings bk WHERE bk.id = invoices.bookingId AND UPPER(bk.status) = 'CANCELLED')`;
    const params = [];

    if (hotelId && hotelId !== 'all') {
      query += ' AND hotelId = ?';
      params.push(hotelId);
    } else {
      query += ' AND ' + scopeSql(req, params);
    }

    if (status && status !== 'ALL') {
      const dbStatus = status.toLowerCase() === 'settled' ? 'PAID' : 'ISSUED';
      query += ' AND status = ?';
      params.push(dbStatus);
    }

    query += ' ORDER BY issuedAt DESC';

    const [rows] = await pool.query(query, params);

    const mapped = rows.map((inv) => {
      let items = [];
      try {
        items = typeof inv.itemsJson === 'string' ? JSON.parse(inv.itemsJson) : (inv.itemsJson || []);
      } catch (e) {
        items = [];
      }

      const discount = parseFloat(inv.discountAmount || 0) || 0;
      const total = items.length ? Math.max(0, itemsTotal(items) - discount) : parseFloat(inv.totalAmount || 0);
      const storedPaid = parseFloat(inv.paidAmount || 0);
      const isSettled = inv.status === 'PAID' || total - storedPaid <= 0;
      const paid = isSettled ? total : storedPaid;
      const balance = isSettled ? 0 : Math.max(0, total - storedPaid);
      const tax = gstIncluded(total);

      return {
        id: inv.id,
        hotelId: inv.hotelId,
        invoiceNumber: inv.invoiceNumber,
        bookingId: inv.bookingId,
        guestName: inv.guestName || 'Guest',
        roomNumber: inv.roomNumber || '-',
        status: isSettled ? 'settled' : 'open',
        items,
        subtotal: total - tax,
        taxAmount: tax,
        discountAmount: discount,
        totalAmount: total,
        paidAmount: paid,
        balanceDue: balance,
        createdAt: inv.issuedAt ? new Date(inv.issuedAt).toISOString().split('T')[0] : '',
        settledAt: inv.settledAt || undefined,
        paymentMethod: inv.paymentMethod || undefined,
      };
    });

    res.json(mapped);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/folios/:id/items', async (req, res) => {
  try {
    const { description, category, amount, date } = req.body;
    const folioId = req.params.id;

    const [invoices] = await pool.query('SELECT * FROM invoices WHERE id = ?', [folioId]);
    if (invoices.length === 0) return res.status(404).json({ error: 'Folio not found' });
    const inv = invoices[0];

    let items = [];
    try {
      items = typeof inv.itemsJson === 'string' ? JSON.parse(inv.itemsJson) : (inv.itemsJson || []);
    } catch (e) {}

    const newItem = {
      id: `ch-${Date.now()}`,
      description,
      category,
      amount: parseFloat(amount) || 0,
      date: date || new Date().toISOString().split('T')[0],
    };

    items.push(newItem);
    const total = Math.max(0, itemsTotal(items) - (parseFloat(inv.discountAmount || 0) || 0));
    const tax = gstIncluded(total);
    const subtotal = total - tax;
    const balance = Math.max(0, total - parseFloat(inv.paidAmount || 0));

    await pool.query(
      `UPDATE invoices 
       SET itemsJson = ?, subtotal = ?, taxAmount = ?, totalAmount = ?, balanceDue = ? 
       WHERE id = ?`,
      [JSON.stringify(items), subtotal, tax, total, balance, folioId]
    );

    res.json({ success: true, folioId, newItem, totalAmount: total, balanceDue: balance });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/folios/:id/settle', async (req, res) => {
  try {
    const { paymentMethod } = req.body;
    const folioId = req.params.id;

    const [invoices] = await pool.query('SELECT * FROM invoices WHERE id = ?', [folioId]);
    if (invoices.length === 0) return res.status(404).json({ error: 'Folio not found' });
    const inv = invoices[0];

    const timeStr = istStamp();
    const method = paymentMethodOf(paymentMethod);
    const items = parseItems(inv.itemsJson);
    const total = items.length
      ? Math.max(0, itemsTotal(items) - (parseFloat(inv.discountAmount || 0) || 0))
      : parseFloat(inv.totalAmount || 0);
    const tax = gstIncluded(total);
    const collected = Math.round((total - parseFloat(inv.paidAmount || 0)) * 100) / 100;

    await pool.query(
      `UPDATE invoices
       SET status = 'PAID', subtotal = ?, taxAmount = ?, totalAmount = ?, paidAmount = ?, balanceDue = 0, settledAt = ?, paymentMethod = ?
       WHERE id = ?`,
      [total - tax, tax, total, total, timeStr, method.label, folioId]
    );

    if (collected > 0) {
      const paymentId = `pmt-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      const txRef = `TXN-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;
      await pool.query(
        `INSERT INTO payments (id, hotelId, bookingId, invoiceId, transactionReference, amount, currency, paymentMethod, status, paidAt)
         VALUES (?, ?, ?, ?, ?, ?, 'INR', ?, 'COMPLETED', NOW())`,
        [paymentId, inv.hotelId, inv.bookingId, folioId, txRef, collected, method.code]
      );
    }

    res.json({ success: true, folioId, status: 'settled', paidAmount: total, collected: Math.max(0, collected), settledAt: timeStr });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 12. BANQUETS, DINING, HOUSEKEEPING, SPA, CONCIERGE, HANDOVER
// ==========================================
router.get('/banquets', async (req, res) => {
  try {
    const { hotelId } = req.query;
    let query = 'SELECT * FROM banquet_events WHERE 1=1';
    const params = [];
    if (hotelId && hotelId !== 'all') { query += ' AND hotelId = ?'; params.push(hotelId); } else { query += ' AND ' + scopeSql(req, params); }
    query += ' ORDER BY eventDate ASC';
    const [rows] = await pool.query(query, params);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/banquets', async (req, res) => {
  try {
    const { hotelId, eventName, eventType, clientName, clientPhone, venueName, eventDate, guestCount, perPlateRate, cateringType, totalAmount, depositPaid } = req.body;
    const id = `ev-${Date.now()}`;
    await pool.query(
      `INSERT INTO banquet_events (id, hotelId, eventName, eventType, clientName, clientPhone, venueName, eventDate, guestCount, perPlateRate, cateringType, totalAmount, depositPaid, status, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', NOW())`,
      [id, hotelId, eventName, eventType, clientName, clientPhone, venueName, eventDate, guestCount, perPlateRate, cateringType, totalAmount, depositPaid]
    );
    res.status(201).json({ success: true, id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/dining/orders', async (req, res) => {
  try {
    const { hotelId } = req.query;
    let query = 'SELECT * FROM dining_orders WHERE 1=1';
    const params = [];
    if (hotelId && hotelId !== 'all') { query += ' AND hotelId = ?'; params.push(hotelId); } else { query += ' AND ' + scopeSql(req, params); }
    query += ' ORDER BY createdAt DESC';
    const [rows] = await pool.query(query, params);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/dining/orders', async (req, res) => {
  try {
    const { hotelId, roomNumber, guestName, items, subtotal, gstAmount, totalAmount, dietaryNote } = req.body;
    const id = `ord-${Date.now()}`;
    const orderNum = `KOT-2026-${Math.floor(100 + Math.random() * 900)}`;
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    await pool.query(
      `INSERT INTO dining_orders (id, hotelId, orderNumber, roomNumber, guestName, itemsJson, subtotal, gstAmount, totalAmount, status, dietaryNote, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?)`,
      [id, hotelId, orderNum, roomNumber, guestName, JSON.stringify(items || []), subtotal, gstAmount, totalAmount, dietaryNote || '', timeStr]
    );
    res.status(201).json({ success: true, id, orderNumber: orderNum });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/housekeeping/tickets', async (req, res) => {
  try {
    const { hotelId } = req.query;
    let query = 'SELECT * FROM housekeeping_tickets WHERE 1=1';
    const params = [];
    if (hotelId && hotelId !== 'all') { query += ' AND hotelId = ?'; params.push(hotelId); } else { query += ' AND ' + scopeSql(req, params); }
    query += ' ORDER BY createdAt DESC';
    const [rows] = await pool.query(query, params);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/housekeeping/tickets', async (req, res) => {
  try {
    const { hotelId, roomNumber, ticketType, priority, assignedStaffName, notes } = req.body;
    const id = `tkt-${Date.now()}`;
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    await pool.query(
      `INSERT INTO housekeeping_tickets (id, hotelId, roomNumber, ticketType, priority, assignedStaffName, status, requestedTime, notes, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, NOW())`,
      [id, hotelId, roomNumber, ticketType, priority || 'normal', assignedStaffName, timeStr, notes || '']
    );
    res.status(201).json({ success: true, id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/spa/treatments', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM spa_treatments');
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/spa/bookings', async (req, res) => {
  try {
    const { hotelId } = req.query;
    let query = 'SELECT * FROM spa_bookings WHERE 1=1';
    const params = [];
    if (hotelId && hotelId !== 'all') { query += ' AND hotelId = ?'; params.push(hotelId); } else { query += ' AND ' + scopeSql(req, params); }
    query += ' ORDER BY date DESC, timeSlot ASC';
    const [rows] = await pool.query(query, params);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/spa/bookings', async (req, res) => {
  try {
    const { hotelId, roomNumber, guestName, treatmentName, therapistName, treatmentRoom, timeSlot, date, price, healthNotes } = req.body;
    const id = `sb-${Date.now()}`;
    const ref = `SPA-2026-${Math.floor(100 + Math.random() * 900)}`;
    const cost = parseFloat(price) || 4500;
    const gst = Math.round(cost * GST_RATE);
    const total = cost + gst;

    await pool.query(
      `INSERT INTO spa_bookings (id, hotelId, bookingRef, roomNumber, guestName, treatmentName, therapistName, treatmentRoom, timeSlot, date, price, gstAmount, totalAmount, status, healthNotes, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, NOW())`,
      [id, hotelId, ref, roomNumber, guestName, treatmentName, therapistName, treatmentRoom, timeSlot, date, cost, gst, total, healthNotes || '']
    );
    res.status(201).json({ success: true, id, bookingRef: ref });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/concierge/excursions', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM excursion_packages');
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/concierge/bookings', async (req, res) => {
  try {
    const { hotelId } = req.query;
    let query = 'SELECT * FROM concierge_bookings WHERE 1=1';
    const params = [];
    if (hotelId && hotelId !== 'all') { query += ' AND hotelId = ?'; params.push(hotelId); } else { query += ' AND ' + scopeSql(req, params); }
    query += ' ORDER BY date DESC';
    const [rows] = await pool.query(query, params);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/concierge/bookings', async (req, res) => {
  try {
    const { hotelId, roomNumber, guestName, serviceTitle, category, driverOrGuideName, vehicleOrVesselNumber, pickupTime, date, numberOfGuests, totalAmount, notes } = req.body;
    const id = `cb-${Date.now()}`;
    const ref = `CON-2026-${Math.floor(100 + Math.random() * 900)}`;
    const total = parseFloat(totalAmount) || 3200;
    const gst = Math.round(total * GST_RATE);

    await pool.query(
      `INSERT INTO concierge_bookings (id, hotelId, bookingRef, roomNumber, guestName, serviceTitle, category, driverOrGuideName, vehicleOrVesselNumber, pickupTime, date, numberOfGuests, totalAmount, gstAmount, status, notes, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, NOW())`,
      [id, hotelId, ref, roomNumber, guestName, serviceTitle, category || 'Excursion', driverOrGuideName, vehicleOrVesselNumber, pickupTime, date, numberOfGuests || 1, total, gst, notes || '']
    );
    res.status(201).json({ success: true, id, bookingRef: ref });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/shift-handovers', async (req, res) => {
  try {
    const { hotelId } = req.query;
    let query = 'SELECT * FROM shift_handovers WHERE 1=1';
    const params = [];
    if (hotelId && hotelId !== 'all') { query += ' AND hotelId = ?'; params.push(hotelId); } else { query += ' AND ' + scopeSql(req, params); }
    query += ' ORDER BY createdAt DESC';
    const [rows] = await pool.query(query, params);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/shift-handovers', async (req, res) => {
  try {
    const { hotelId, outgoingManagerName, incomingManagerName, shiftFrom, shiftTo, frontDeskCashCollected, upiSettlementsCount, upiSettlementsAmount, pendingGuestRequestsCount, vipGuestsInHouse, keyHandoversNotes } = req.body;
    const id = `sh-${Date.now()}`;
    const timeFormatted = `${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (${new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })})`;

    await pool.query(
      `INSERT INTO shift_handovers (id, hotelId, outgoingManagerName, incomingManagerName, shiftFrom, shiftTo, timestamp, frontDeskCashCollected, upiSettlementsCount, upiSettlementsAmount, pendingGuestRequestsCount, vipGuestsInHouse, keyHandoversNotes, status, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', NOW())`,
      [
        id,
        hotelId,
        outgoingManagerName,
        incomingManagerName,
        shiftFrom,
        shiftTo,
        timeFormatted,
        parseFloat(frontDeskCashCollected) || 0,
        parseInt(upiSettlementsCount, 10) || 0,
        parseFloat(upiSettlementsAmount) || 0,
        parseInt(pendingGuestRequestsCount, 10) || 0,
        JSON.stringify(vipGuestsInHouse || []),
        keyHandoversNotes || '',
      ]
    );
    res.status(201).json({ success: true, id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 13. REAL-TIME DASHBOARD KPIS & DAILY SUMMARY
// ==========================================
router.get('/dashboard/kpis', async (req, res) => {
  try {
    const { hotelId } = req.query;
    if (!checkHotelAccess(req, res, hotelId)) return;

    const params = [];
    let roomWhere;
    if (hotelId && hotelId !== 'all') {
      roomWhere = 'hotelId = ?';
      params.push(hotelId);
    } else {
      roomWhere = scopeSql(req, params);
    }
    const bookWhere = roomWhere;

    const [roomCounts] = await pool.query(
      `SELECT 
         COUNT(*) as totalRooms,
         SUM(CASE WHEN UPPER(status) = 'OCCUPIED' THEN 1 ELSE 0 END) as occupiedRooms,
         SUM(CASE WHEN UPPER(status) IN ('CLEANING', 'DIRTY') THEN 1 ELSE 0 END) as cleaningRooms,
         SUM(CASE WHEN UPPER(status) IN ('MAINTENANCE', 'BLOCKED') THEN 1 ELSE 0 END) as maintenanceRooms,
         SUM(CASE WHEN UPPER(status) = 'AVAILABLE' THEN 1 ELSE 0 END) as availableRooms
       FROM rooms 
       WHERE ${roomWhere}`,
      params
    );

    const rc = roomCounts[0] || {};
    const totalRooms = parseInt(rc.totalRooms || 0, 10);
    const occupiedRooms = parseInt(rc.occupiedRooms || 0, 10);
    const cleaningRooms = parseInt(rc.cleaningRooms || 0, 10);
    const maintenanceRooms = parseInt(rc.maintenanceRooms || 0, 10);
    const availableRooms = parseInt(rc.availableRooms || 0, 10);
    const occupancyPercentage = totalRooms > 0 ? Math.round((occupiedRooms / totalRooms) * 100) : 0;

    const todayStr = new Date().toISOString().split('T')[0];
    const [bookingCounts] = await pool.query(
      `SELECT 
         SUM(CASE WHEN DATE(checkInDate) = ? AND UPPER(status) != 'CANCELLED' THEN 1 ELSE 0 END) as todayCheckIns,
         SUM(CASE WHEN DATE(checkOutDate) = ? AND UPPER(status) != 'CANCELLED' THEN 1 ELSE 0 END) as todayCheckOuts,
         SUM(CASE WHEN (DATE(createdAt) = ? OR DATE(checkInDate) = ?) AND UPPER(status) != 'CANCELLED' THEN 1 ELSE 0 END) as todayBookings
       FROM bookings 
       WHERE ${bookWhere}`,
      [todayStr, todayStr, todayStr, todayStr, ...params]
    );

    const bc = bookingCounts[0] || {};

    res.json({
      totalRooms,
      availableRooms,
      occupiedRooms,
      cleaningRooms,
      maintenanceRooms,
      todayCheckIns: parseInt(bc.todayCheckIns || 0, 10),
      todayCheckOuts: parseInt(bc.todayCheckOuts || 0, 10),
      todayBookings: parseInt(bc.todayBookings || 0, 10),
      occupancyPercentage,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/dashboard/daily-summary', async (req, res) => {
  try {
    const { hotelId } = req.query;
    if (!checkHotelAccess(req, res, hotelId)) return;

    const params = [];
    let filter;
    if (hotelId && hotelId !== 'all') {
      filter = 'hotelId = ?';
      params.push(hotelId);
    } else {
      filter = scopeSql(req, params);
    }

    const [invoiceAgg] = await pool.query(
      `SELECT 
         SUM(CASE WHEN status = 'PAID' THEN totalAmount ELSE 0 END) as settledRevenue,
         SUM(paidAmount) as totalCollections,
         SUM(balanceDue) as pendingPayments
       FROM invoices 
       WHERE ${filter}`,
      params
    );

    const [expenseAgg] = await pool.query(
      `SELECT SUM(amount) as totalExpenses FROM expenses WHERE ${filter}`,
      params
    );

    const [roomRevenueAgg] = await pool.query(
      `SELECT SUM(ratePerNight) as roomRev, COUNT(*) as totalRooms, SUM(CASE WHEN UPPER(status) = 'OCCUPIED' THEN 1 ELSE 0 END) as occRooms FROM rooms WHERE ${filter}`,
      params
    );

    const settledRevenue = parseFloat(invoiceAgg[0]?.settledRevenue || 0);
    const collections = parseFloat(invoiceAgg[0]?.totalCollections || 0);
    const outstanding = parseFloat(invoiceAgg[0]?.pendingPayments || 0);
    const expensesTotal = parseFloat(expenseAgg[0]?.totalExpenses || 0);
    const roomRev = parseFloat(roomRevenueAgg[0]?.roomRev || 0);
    const totalRooms = parseInt(roomRevenueAgg[0]?.totalRooms || 0, 10);
    const occRooms = parseInt(roomRevenueAgg[0]?.occRooms || 0, 10);

    const grossRevenue = roomRev + settledRevenue;
    const netIncome = Math.max(0, collections - expensesTotal);
    const adr = occRooms > 0 ? Math.round(grossRevenue / occRooms) : 0;
    const revPar = totalRooms > 0 ? Math.round(grossRevenue / totalRooms) : 0;
    const occupancyRate = totalRooms > 0 ? `${((occRooms / totalRooms) * 100).toFixed(1)}%` : '0.0%';

    res.json({
      totalRooms,
      occupiedRooms: occRooms,
      availableRooms: Math.max(0, totalRooms - occRooms),
      grossRevenue,
      actualCollections: collections,
      outstandingPayments: outstanding,
      totalExpenses: expensesTotal,
      netOperatingIncome: netIncome,
      adr,
      revPar,
      occupancyRate,
      occupancyPercentage: totalRooms > 0 ? Math.round((occRooms / totalRooms) * 100) : 0,
      rawGrossRevenue: grossRevenue,
      rawNetIncome: netIncome,
      rawExpenses: expensesTotal,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 14. CLOUD SYNC LIVE SUMMARY
// ==========================================
router.get('/sync/summary', async (req, res) => {
  try {
    const count = async (table, col = 'hotelId') => {
      const p = [];
      const [r] = await pool.query(`SELECT COUNT(*) as c FROM ${table} WHERE ${scopeSql(req, p, col)}`, p);
      return r;
    };
    const hotels = await count('hotels', 'id');
    const rooms = await count('rooms');
    const bookings = await count('bookings');
    const staff = await count('staff');
    const advances = await count('staff_advances');
    const expenses = await count('expenses');
    const banquets = await count('banquet_events');
    const dining = await count('dining_orders');
    const housekeeping = await count('housekeeping_tickets');
    const spa = await count('spa_bookings');
    const concierge = await count('concierge_bookings');
    const shift = await count('shift_handovers');

    res.json({
      status: 'SYNCHRONIZED',
      system: 'ResortOS Production',
      timestamp: new Date().toISOString(),
      counts: {
        hotels: hotels[0].c,
        rooms: rooms[0].c,
        bookings: bookings[0].c,
        staff: staff[0].c,
        staffAdvances: advances[0].c,
        expenses: expenses[0].c,
        banquets: banquets[0].c,
        diningOrders: dining[0].c,
        housekeepingTickets: housekeeping[0].c,
        spaBookings: spa[0].c,
        conciergeBookings: concierge[0].c,
        shiftHandovers: shift[0].c,
      },
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 15. COMPLETE HISTORICAL GUEST EXPORT (EXCEL / XLSX)
// ==========================================
router.get('/reports/guests/export', async (req, res) => {
  try {
    const { hotelId, format } = req.query;

    if (!hotelId || (hotelId !== 'h-villa' && hotelId !== 'h-navkar')) {
      return res.status(400).json({
        error: "Missing or invalid hotelId. Please specify 'h-villa' or 'h-navkar'.",
      });
    }

    if (!checkHotelAccess(req, res, hotelId)) return;

    // Retrieve ALL existing guest records for the hotel:
    // 1. All historical and current bookings from `bookings` (joined with `guests`, `rooms`, `invoices`, `hotels`)
    // 2. UNION ALL any active in-house room check-ins from `rooms` not yet present in `bookings`
    const query = `
      SELECT 
        b.id AS bookingId,
        b.hotelId,
        h.name AS hotelName,
        COALESCE(b.bookingReference, b.id) AS bookingReference,
        b.guestName,
        COALESCE(b.guestPhone, g.phone, '') AS guestPhone,
        COALESCE(b.guestEmail, g.email, '') AS guestEmail,
        COALESCE(b.roomNumber, r.roomNumber, '') AS roomNumber,
        COALESCE(b.roomCategory, b.roomType, r.category, '') AS roomCategory,
        DATE_FORMAT(b.checkInDate, '%Y-%m-%d') AS checkInDate,
        DATE_FORMAT(b.checkOutDate, '%Y-%m-%d') AS checkOutDate,
        COALESCE(b.nightsCount, DATEDIFF(b.checkOutDate, b.checkInDate), 1) AS nightsCount,
        COALESCE(b.totalGuests, 1) AS numberOfGuests,
        b.status AS bookingStatus,
        CAST(COALESCE(b.totalAmount, 0) AS DECIMAL(12,2)) AS totalAmount,
        CAST(COALESCE(b.depositPaid, b.advanceAmount, 0) AS DECIMAL(12,2)) AS depositPaid,
        COALESCE(b.paymentStatus, CASE WHEN b.depositPaid >= b.totalAmount THEN 'paid' ELSE 'partial' END) AS paymentStatus,
        COALESCE(b.paymentMethod, 'UPI') AS paymentMethod,
        COALESCE(b.bookingType, 'normal') AS bookingType,
        COALESCE(g.idType, '') AS idType,
        COALESCE(g.idNumber, '') AS idNumber,
        COALESCE(g.city, '') AS cityOfOrigin,
        COALESCE(b.notes, g.specialRequests, '') AS notes,
        DATE_FORMAT(b.createdAt, '%Y-%m-%d %H:%i') AS createdAt
      FROM bookings b
      JOIN hotels h ON b.hotelId = h.id
      LEFT JOIN guests g ON b.guestId = g.id
      LEFT JOIN rooms r ON b.roomId = r.id
      WHERE b.hotelId = ?

      UNION ALL

      SELECT 
        COALESCE(r.currentBookingId, CONCAT('rm-stay-', r.roomNumber)) AS bookingId,
        r.hotelId,
        h.name AS hotelName,
        CONCAT(h.code, '-ROOM-', r.roomNumber) AS bookingReference,
        r.currentGuestName AS guestName,
        '' AS guestPhone,
        '' AS guestEmail,
        r.roomNumber,
        r.category AS roomCategory,
        DATE_FORMAT(r.updatedAt, '%Y-%m-%d') AS checkInDate,
        DATE_FORMAT(DATE_ADD(r.updatedAt, INTERVAL 3 DAY), '%Y-%m-%d') AS checkOutDate,
        3 AS nightsCount,
        2 AS numberOfGuests,
        'CHECKED_IN' AS bookingStatus,
        CAST(COALESCE(r.ratePerNight * 3, 0) AS DECIMAL(12,2)) AS totalAmount,
        CAST(COALESCE(r.ratePerNight * 3, 0) AS DECIMAL(12,2)) AS depositPaid,
        'paid' AS paymentStatus,
        'UPI' AS paymentMethod,
        'normal' AS bookingType,
        '' AS idType,
        '' AS idNumber,
        '' AS cityOfOrigin,
        'In-house occupied room check-in' AS notes,
        DATE_FORMAT(r.updatedAt, '%Y-%m-%d %H:%i') AS createdAt
      FROM rooms r
      JOIN hotels h ON r.hotelId = h.id
      WHERE r.hotelId = ?
        AND r.status IN ('OCCUPIED', 'CLEANING')
        AND r.currentGuestName IS NOT NULL 
        AND r.currentGuestName != ''
        AND r.currentGuestName NOT IN (SELECT guestName FROM bookings WHERE hotelId = r.hotelId)
        AND (r.currentBookingId IS NULL OR r.currentBookingId NOT IN (SELECT id FROM bookings WHERE hotelId = r.hotelId))

      ORDER BY createdAt ASC, checkInDate ASC
    `;

    const [rows] = await pool.query(query, [hotelId, hotelId]);

    // Fetch all guests in organization to resolve phone-based linkages for historical records
    const [allGuests] = await pool.query(
      `SELECT id, phone, idType, idNumber, city, address, specialRequests FROM guests WHERE phone IS NOT NULL AND phone != ''`
    );
    const guestByPhone = new Map();
    for (const g of allGuests) {
      if (g.phone) {
        const clean = String(g.phone).replace(/\D/g, '').slice(-10);
        if (clean.length >= 10) {
          const existing = guestByPhone.get(clean);
          if (!existing || (!existing.idNumber && g.idNumber)) {
            guestByPhone.set(clean, g);
          }
        }
      }
    }

    const hotelName = hotelId === 'h-villa' ? 'THE VILLA' : 'NAVKAR PALACE & RESORT';
    const hotelCode = hotelId === 'h-villa' ? 'The_Villa' : 'Navkar_Palace';
    const today = new Date().toISOString().split('T')[0];

    // Helper to resolve KYC info with fallback extraction from phone mapping and notes/specialRequests
    const resolveKycInfo = (row) => {
      let idType = (row.idType || '').trim();
      let idNumber = (row.idNumber || '').trim();
      let city = (row.cityOfOrigin || '').trim();

      // If missing from direct b.guestId = g.id join, check guestByPhone fallback
      if ((!idType || !idNumber) && row.guestPhone) {
        const cleanPhone = String(row.guestPhone).replace(/\D/g, '').slice(-10);
        if (cleanPhone.length >= 10 && guestByPhone.has(cleanPhone)) {
          const matched = guestByPhone.get(cleanPhone);
          if (!idType && matched.idType) idType = matched.idType.trim();
          if (!idNumber && matched.idNumber) idNumber = matched.idNumber.trim();
          if (!city && (matched.city || matched.address)) city = (matched.city || matched.address).trim();
        }
      }

      // If either idType or idNumber is still missing, try parsing from notes / specialRequests
      if (!idType || !idNumber) {
        const text = row.notes || '';
        // Pattern 1: "Walk-in Guest. ID: Aadhaar Card (4821 9920 1120)." or "ID: Passport (Z1234567)"
        const m1 = text.match(/ID:\s*([A-Za-z\s]+?)\s*\(([^)]+)\)/i);
        if (m1) {
          if (!idType) idType = m1[1].trim();
          if (!idNumber) idNumber = m1[2].trim();
        } else {
          // Pattern 2: "Govt ID: Aadhaar Card - 1234 5678 9012"
          const m2 = text.match(/(?:Govt\s*ID|ID\s*Proof):\s*([A-Za-z\s]+?)\s*[-:]\s*([A-Za-z0-9\s-]+)/i);
          if (m2) {
            if (!idType) idType = m2[1].trim();
            if (!idNumber) idNumber = m2[2].trim();
          } else {
            // Pattern 3: "Aadhaar Card: 1234..." or "Passport: ..."
            const m3 = text.match(/(Aadhaar(?: Card)?|Passport|Driving License|Voter ID)[\s:-]+([A-Za-z0-9\s-]+)/i);
            if (m3) {
              if (!idType) idType = m3[1].trim();
              if (!idNumber) idNumber = m3[2].trim();
            }
          }
        }
      }

      // Check notes for city/origin if not set
      if (!city) {
        const text = row.notes || '';
        const cityMatch = text.match(/(?:City|Origin|From|Address):\s*([A-Za-z\s,]+?)(?:\.|$|\n)/i);
        if (cityMatch) {
          city = cityMatch[1].trim();
        }
      }

      return {
        idType: idType || 'N/A',
        idNumber: idNumber || 'N/A',
        city: city || 'N/A',
      };
    };

    const resolvedRecords = rows.map((r) => {
      const kyc = resolveKycInfo(r);
      const total = Number(r.totalAmount) || 0;
      const deposit = Number(r.depositPaid) || 0;
      return {
        ...r,
        idType: kyc.idType,
        idNumber: kyc.idNumber,
        cityOfOrigin: kyc.city,
        balanceDue: Math.max(0, total - deposit),
      };
    });

    if (format === 'json') {
      return res.json({
        success: true,
        hotelId,
        hotelName,
        totalRecords: resolvedRecords.length,
        exportedAt: new Date().toISOString(),
        records: resolvedRecords,
      });
    }

    // Build Excel Workbook via xlsx
    

    const excelData = rows.map((r, index) => {
      const kyc = resolveKycInfo(r);
      const total = Number(r.totalAmount) || 0;
      const deposit = Number(r.depositPaid) || 0;
      const balance = Math.max(0, total - deposit);

      return {
        'S.No': index + 1,
        'Booking Reference': r.bookingReference,
        'Guest Name': r.guestName,
        'Phone Number': r.guestPhone || 'N/A',
        'Email Address': r.guestEmail || 'N/A',
        'Property': r.hotelName,
        'Room Number': r.roomNumber || 'Unassigned',
        'Room Category': r.roomCategory || 'N/A',
        'Check-In Date': r.checkInDate,
        'Check-Out Date': r.checkOutDate,
        'Nights': Number(r.nightsCount),
        'Guests': Number(r.numberOfGuests),
        'Status': r.bookingStatus,
        'Total Amount (₹)': total,
        'Deposit Paid (₹)': deposit,
        'Balance Due (₹)': balance,
        'Payment Status': r.paymentStatus,
        'Payment Method': r.paymentMethod,
        'Booking Type': r.bookingType,
        'Govt ID Type': kyc.idType,
        'Govt ID Number': kyc.idNumber,
        'City of Origin': kyc.city,
        'Special Notes': r.notes || 'None',
        'Created At': r.createdAt,
      };
    });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(excelData);

    const colWidths = Object.keys(excelData[0] || {}).map((key) => {
      let maxLen = key.length;
      excelData.forEach((row) => {
        const val = row[key] ? String(row[key]) : '';
        if (val.length > maxLen) maxLen = val.length;
      });
      return { wch: Math.min(Math.max(maxLen + 2, 10), 45) };
    });
    ws['!cols'] = colWidths;

    const sheetName = hotelId === 'h-villa' ? 'The Villa - Guests' : 'Navkar Palace - Guests';
    XLSX.utils.book_append_sheet(wb, ws, sheetName);

    const excelBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const fileName = `${hotelCode}_Complete_Guest_History_${today}.xlsx`;

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Length', excelBuffer.length);
    res.send(excelBuffer);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
