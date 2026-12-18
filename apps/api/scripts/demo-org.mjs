/**
 * Trial / demo organizations (18 Dec 2026). A trial organization is fully separate from the real
 * client's: its own hotels, rooms and accounts, and the API only ever shows a user the hotels of their
 * own organization. Access lasts organizations.trialMinutes in real time from the first sign-in of any
 * of its accounts; after that no account of the organization can sign in or keep using a session.
 *
 * Usage (from apps/api):
 *   node --env-file=.env.local scripts/demo-org.mjs status
 *   node --env-file=.env.local scripts/demo-org.mjs create demo           # 10-day demo (admin@demo.com ...)
 *   node --env-file=.env.local scripts/demo-org.mjs create test5          # 5-minute trial, for testing
 *   node --env-file=.env.local scripts/demo-org.mjs restart-clock demo    # clock starts again at next sign-in
 *   node --env-file=.env.local scripts/demo-org.mjs revoke demo           # end access now (sessions + sign-in)
 *   node --env-file=.env.local scripts/demo-org.mjs extend demo 3         # add 3 days (from now if expired)
 *   node --env-file=.env.local scripts/demo-org.mjs delete test5          # remove a trial org and all its data
 * create prints each account's password once. Nothing here can touch an organization without a trial.
 * revoke is immediate: an open app is signed out at its next request (within about a minute).
 */
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import mysql from 'mysql2/promise';

const require = createRequire(import.meta.url);
const bcrypt = require('bcryptjs');

const MINUTES_PER_DAY = 24 * 60;

/** Rooms: [floor, from, to, category, type, rate]. */
const PRESETS = {
  demo: {
    org: { id: 'org-demo', name: 'Demo Hotels', slug: 'demo-hotels', contactEmail: 'admin@demo.com' },
    trialMinutes: 10 * MINUTES_PER_DAY,
    hotels: [
      { id: 'h-demo-1', name: 'DEMO HOTEL 1', code: 'DH-01', slug: 'demo-hotel-1', city: 'Jaipur',
        rooms: [[1, 101, 105, 'Deluxe Room', 'DELUXE', 2500], [1, 106, 110, 'Super Deluxe Room', 'DELUXE', 3500], [2, 201, 205, 'Executive Suite', 'EXECUTIVE_SUITE', 4500]] },
      { id: 'h-demo-2', name: 'DEMO HOTEL 2', code: 'DH-02', slug: 'demo-hotel-2', city: 'Udaipur',
        rooms: [[1, 101, 110, 'Standard Room', 'STANDARD', 1800], [2, 201, 208, 'Deluxe AC Room', 'DELUXE', 2800], [3, 301, 302, 'Family Suite', 'VILLA', 5500]] },
    ],
    users: [
      { email: 'admin@demo.com', fullName: 'Demo Admin', role: 'ADMIN', hotelId: null },
      { email: 'manager1@demo.com', fullName: 'Demo Manager 1', role: 'MANAGER', hotelId: 'h-demo-1' },
      { email: 'manager2@demo.com', fullName: 'Demo Manager 2', role: 'MANAGER', hotelId: 'h-demo-2' },
    ],
  },
  test5: {
    org: { id: 'org-trial-test', name: 'Trial Test', slug: 'trial-test', contactEmail: 'test5.admin@demo.com' },
    trialMinutes: 5,
    hotels: [
      { id: 'h-trial-test', name: 'TRIAL TEST HOTEL', code: 'TT-01', slug: 'trial-test-hotel', city: 'Jaipur',
        rooms: [[1, 101, 105, 'Deluxe Room', 'DELUXE', 2500]] },
    ],
    users: [
      { email: 'test5.admin@demo.com', fullName: 'Trial Test Admin', role: 'ADMIN', hotelId: null },
      { email: 'test5.manager@demo.com', fullName: 'Trial Test Manager', role: 'MANAGER', hotelId: 'h-trial-test' },
    ],
  },
};

const [cmd, presetName] = process.argv.slice(2);
const preset = PRESETS[presetName];
const extraDays = Number(process.argv[4]);
if (!['status', 'create', 'restart-clock', 'revoke', 'extend', 'delete'].includes(cmd) || (cmd !== 'status' && !preset)
    || (cmd === 'extend' && !(extraDays > 0))) {
  console.error(`Usage: demo-org.mjs status | create|restart-clock|revoke|delete <${Object.keys(PRESETS).join('|')}> | extend <preset> <days>`);
  process.exit(1);
}

const url = new URL(process.env.DATABASE_URL.trim().replace(/^["']+|["']+$/g, ''));
const local = /^(127\.0\.0\.1|localhost)$/.test(url.hostname);
const c = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 4000), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: url.pathname.slice(1), connectTimeout: 30000, timezone: 'Z', ...(local ? {} : { ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true } }) });
console.log(`Database: ${url.pathname.slice(1)} (${local ? 'local' : 'remote'})`);

const q = async (sql, params = []) => (await c.query(sql, params))[0];
const ist = (d) => (d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST' : '-');

/** Only organizations that have a trial may be changed by this script. */
async function trialOrg(id) {
  const [org] = await q('SELECT id, name, trialMinutes, trialEndsAt FROM organizations WHERE id = ?', [id]);
  if (org && org.trialMinutes == null) throw new Error(`REFUSING: ${id} is not a trial organization.`);
  return org ?? null;
}

function newPassword() {
  return `Demo@${crypto.randomInt(1000, 10000)}${crypto.randomBytes(2).toString('hex')}`;
}

async function status() {
  const orgs = await q('SELECT id, name, trialMinutes, trialEndsAt FROM organizations WHERE trialMinutes IS NOT NULL ORDER BY id');
  if (!orgs.length) return console.log('No trial organizations.');
  for (const o of orgs) {
    const users = await q('SELECT email, role, status, lastLoginAt FROM users WHERE organizationId = ? ORDER BY role, email', [o.id]);
    const hotels = await q('SELECT h.id, h.name, (SELECT COUNT(*) FROM rooms r WHERE r.hotelId = h.id) rooms FROM hotels h WHERE h.organizationId = ?', [o.id]);
    const ends = o.trialEndsAt ? new Date(o.trialEndsAt) : null;
    const state = !ends ? `not started (starts at first sign-in, lasts ${o.trialMinutes} min)`
      : ends <= new Date() ? `EXPIRED at ${ist(ends)}`
      : `active, ends ${ist(ends)} (${Math.round((ends - Date.now()) / 60000)} min left)`;
    console.log(`\n${o.id}  "${o.name}"  trial: ${state}`);
    for (const h of hotels) console.log(`  hotel ${h.id}  ${h.name}  (${h.rooms} rooms)`);
    for (const u of users) console.log(`  ${u.role.padEnd(8)} ${u.email}  ${u.status}  last sign-in: ${ist(u.lastLoginAt)}`);
  }
}

async function create() {
  if (await trialOrg(preset.org.id)) throw new Error(`${preset.org.id} already exists. Use delete first, or restart-clock.`);
  const emails = preset.users.map((u) => u.email);
  const taken = await q(`SELECT email FROM users WHERE email IN (${emails.map(() => '?').join(',')})`, emails);
  if (taken.length) throw new Error(`Email already in use: ${taken.map((t) => t.email).join(', ')}`);
  const ids = preset.hotels.map((h) => h.id);
  const clash = await q(`SELECT id FROM hotels WHERE id IN (${ids.map(() => '?').join(',')}) OR code IN (${ids.map(() => '?').join(',')})`, [...ids, ...preset.hotels.map((h) => h.code)]);
  if (clash.length) throw new Error(`Hotel id/code already in use: ${clash.map((x) => x.id).join(', ')}`);

  const passwords = [];
  await c.beginTransaction();
  try {
    const o = preset.org;
    await q('INSERT INTO organizations (id, name, slug, contactEmail, trialMinutes, trialEndsAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, NULL, NOW(3), NOW(3))',
      [o.id, o.name, o.slug, o.contactEmail, preset.trialMinutes]);
    for (const h of preset.hotels) {
      await q(`INSERT INTO hotels (id, organizationId, name, slug, code, status, starRating, address, city, state, country, postalCode, contactPhone, contactEmail, currency, timezone, checkInTime, checkOutTime, createdAt, updatedAt)
               VALUES (?, ?, ?, ?, ?, 'ACTIVE', 4, ?, ?, 'Rajasthan', 'India', '302001', '+91 90000 00000', ?, 'INR', 'Asia/Kolkata', '12:00', '11:00', NOW(3), NOW(3))`,
        [h.id, o.id, h.name, h.slug, h.code, `${h.name}, ${h.city}`, h.city, o.contactEmail]);
      for (const [floor, from, to, category, type, rate] of h.rooms) {
        for (let n = from; n <= to; n++) {
          await q(`INSERT INTO rooms (id, hotelId, roomNumber, floor, type, status, basePricePerNight, ratePerNight, defaultPrice, category, housekeepingStatus, capacity, maxOccupancy, bedCount, createdAt, updatedAt)
                   VALUES (?, ?, ?, ?, ?, 'AVAILABLE', ?, ?, ?, ?, 'clean', 2, 2, 1, NOW(3), NOW(3))`,
            [`rm-${h.id}-${n}`, h.id, String(n), floor, type, rate, rate, rate, category]);
        }
      }
    }
    for (const u of preset.users) {
      const id = `usr-${o.id}-${u.email.split('@')[0].replace(/[^a-z0-9]/gi, '')}`;
      const pw = newPassword();
      passwords.push([u.email, u.role, u.hotelId, pw]);
      await q(`INSERT INTO users (id, organizationId, hotelId, email, passwordHash, fullName, role, status, createdAt, updatedAt)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', NOW(3), NOW(3))`,
        [id, o.id, u.hotelId, u.email, await bcrypt.hash(pw, 12), u.fullName, u.role]);
      if (u.hotelId) {
        await q('INSERT INTO manager_assignments (id, userId, hotelId, isPrimary, assignedAt) VALUES (?, ?, ?, 1, NOW(3))', [`ma-${id}`, id, u.hotelId]);
      }
    }
    await c.commit();
  } catch (e) {
    await c.rollback();
    throw e;
  }
  console.log(`\nCreated ${preset.org.id}. Trial: ${preset.trialMinutes} minutes from the first sign-in.`);
  console.log('Accounts (passwords shown only now):');
  for (const [email, role, hotelId, pw] of passwords) console.log(`  ${role.padEnd(8)} ${email.padEnd(26)} ${pw}${hotelId ? `   (${hotelId})` : ''}`);
}

async function restartClock() {
  const org = await trialOrg(preset.org.id);
  if (!org) throw new Error(`${preset.org.id} does not exist.`);
  await q('UPDATE organizations SET trialEndsAt = NULL, updatedAt = NOW(3) WHERE id = ? AND trialMinutes IS NOT NULL', [org.id]);
  console.log(`${org.id}: clock cleared. ${org.trialMinutes} minutes start at the next sign-in.`);
}

/** Ends access immediately: open sessions are refused on their next request and sign-in is refused. */
async function revoke() {
  const org = await trialOrg(preset.org.id);
  if (!org) throw new Error(`${preset.org.id} does not exist.`);
  const now = new Date();
  await q('UPDATE organizations SET trialEndsAt = ?, updatedAt = NOW(3) WHERE id = ? AND trialMinutes IS NOT NULL', [now, org.id]);
  console.log(`${org.id}: access revoked at ${ist(now)}. Use extend or restart-clock to give it back.`);
}

/** Adds days to the end time; an expired or revoked trial gets them from now. */
async function extend() {
  const org = await trialOrg(preset.org.id);
  if (!org) throw new Error(`${preset.org.id} does not exist.`);
  const base = org.trialEndsAt && new Date(org.trialEndsAt) > new Date() ? new Date(org.trialEndsAt) : new Date();
  const ends = new Date(base.getTime() + extraDays * 24 * 60 * 60 * 1000);
  await q('UPDATE organizations SET trialEndsAt = ?, updatedAt = NOW(3) WHERE id = ? AND trialMinutes IS NOT NULL', [ends, org.id]);
  console.log(`${org.id}: access now ends ${ist(ends)}.`);
}

async function remove() {
  const org = await trialOrg(preset.org.id);
  if (!org) return console.log(`${preset.org.id} does not exist; nothing to delete.`);
  const hotelIds = (await q('SELECT id FROM hotels WHERE organizationId = ?', [org.id])).map((h) => h.id);
  if (hotelIds.some((id) => id === 'h-villa' || id === 'h-navkar')) throw new Error('REFUSING: organization owns a real hotel.');
  const userIds = (await q('SELECT id FROM users WHERE organizationId = ?', [org.id])).map((u) => u.id);
  const inList = (a) => (a.length ? a.map(() => '?').join(',') : 'NULL');
  const withHotel = (await q(`SELECT TABLE_NAME t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'hotelId' AND TABLE_NAME NOT IN ('hotels', 'users')`)).map((r) => r.t);
  await c.beginTransaction();
  try {
    const bookingIds = (await q(`SELECT id FROM bookings WHERE hotelId IN (${inList(hotelIds)})`, hotelIds)).map((b) => b.id);
    for (const t of ['booking_rooms', 'booking_extra_charges']) {
      const [has] = await q(`SELECT COUNT(*) n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'bookingId'`, [t]);
      if (has.n && bookingIds.length) await q(`DELETE FROM ${t} WHERE bookingId IN (${inList(bookingIds)})`, bookingIds);
    }
    // Children before parents (bookings last among the hotel tables).
    for (const t of withHotel.filter((x) => x !== 'bookings').concat('bookings')) {
      const r = await q(`DELETE FROM \`${t}\` WHERE hotelId IN (${inList(hotelIds)})`, hotelIds);
      if (r.affectedRows) console.log(`  ${t}: ${r.affectedRows}`);
    }
    await q(`DELETE FROM audit_logs WHERE userId IN (${inList(userIds)})`, userIds);
    await q(`DELETE FROM manager_assignments WHERE userId IN (${inList(userIds)})`, userIds);
    await q('DELETE FROM guests WHERE organizationId = ?', [org.id]);
    await q('DELETE FROM users WHERE organizationId = ?', [org.id]);
    await q('DELETE FROM hotels WHERE organizationId = ?', [org.id]);
    await q('DELETE FROM organizations WHERE id = ? AND trialMinutes IS NOT NULL', [org.id]);
    await c.commit();
  } catch (e) {
    await c.rollback();
    throw e;
  }
  console.log(`Deleted ${org.id}: ${hotelIds.length} hotel(s), ${userIds.length} account(s) and their records.`);
}

try {
  if (cmd === 'status') await status();
  if (cmd === 'create') await create();
  if (cmd === 'restart-clock') await restartClock();
  if (cmd === 'revoke') await revoke();
  if (cmd === 'extend') await extend();
  if (cmd === 'delete') await remove();
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await c.end();
}
