# Guest Book (ResortOS) - Project Handover Guide

_Hotel check-in software for THE VILLA and NAVKAR PALACE & RESORT_

_Prepared 27 Nov 2026, updated 3 Dec 2026 - app version 1.8.2 - for Manas Soni (and his AI assistant)_


## 0. Read this first

This document hands the whole Guest Book project to Manas. It is written so that it can be pasted into an AI assistant (Gemini) as project context. Section 15 has a ready-made prompt. Everything here describes the code as of version 1.8.2 (3 Dec 2026).

> **Note:** No passwords, API keys or secrets are written in this document. Section 9 lists which secrets exist and where they live; get the values from Srinjay or from the Vercel project settings, never from chat or from Git.


#### The ten facts that matter most

1. **Two apps in one repo** (pnpm monorepo): `apps/mobile` = the Android app (Expo SDK 52, React Native 0.76.9). `apps/api` = the server (Next.js 15 on Vercel) that talks to the database.
2. **The app only talks to `/api/m/*`** on the server (production: `https://navkar-resort.vercel.app/api/m`). The app never connects to the database directly.
3. **Database = TiDB Cloud Serverless** (MySQL compatible, AWS Tokyo `ap-northeast-1`). The mobile API uses raw SQL through `mysql2`; Prisma is used for login/auth and as the schema reference.
4. **Files (guest ID photos, receipts) = Cloudflare R2**, private bucket, uploaded with 5-minute signed links.
5. **Server code for new features goes in the `apps/api/src/server/mobile/*Routes.ts` files**, which are registered before the old ported routes in `legacyRoutes.ts` and therefore win.
6. **Security is central**: `policy.ts` decides who may call what. Managers are locked to their own hotel, and some screens and routes are admin only.
7. **Push to `main` = deploy.** Vercel builds `apps/api` automatically. The APK is built locally (Section 8), and the phone app only works fully when the server is deployed.
8. **The APK uses the OLD React Native renderer** (`newArchEnabled: false`), but Expo Go always uses the new one. A layout bug can look fine in Expo Go and still happen on the phone (Section 13).
9. **Dates are Indian dates (IST, Asia/Kolkata)** as `YYYY-MM-DD` strings. Never use `new Date().toISOString()` for 'today' (that is UTC).
10. **Never reset, drop or overwrite production data.** Back up first (`scripts/backup-db.mjs`) and make only additive schema changes (Section 10).


## 1. What the product does

Guest Book is a front-desk and back-office app for two hotels owned by one organisation:

| Hotel | Id | Rooms (live data) |
|---|---|---|
| THE VILLA | `h-villa` | 15 rooms: 1, 2, 3 (Ground floor), 101-106 (First floor), 201-206 (Second floor) |
| NAVKAR PALACE & RESORT | `h-navkar` | 70 rooms numbered 1-70 |

**Roles.** There are two roles: **ADMIN**, the owner, sees every hotel and every module. **MANAGER** is locked to one hotel and sees operational modules only. The login screen asks for the role, and a mismatch is refused (403).

| Module | Admin | Manager | Notes |
|---|---|---|---|
| Hotels management (settings, check-in/out times) | yes | no | Names, address, phone, times are read everywhere from here |
| Room management / Rooms & Status grid | yes | yes | Grouped by floor; RESERVED badge for rooms held today |
| Advance booking (room + event/group) | yes | yes | Bookings hold real rooms (room picker / auto-pick) |
| Check-in & check-out, walk-in | yes | yes | Walk-in with ID type + ID photo upload; group check-in |
| Billing & folios (GST 18%) | yes | yes | Folio = row in `invoices` table |
| Staff management | yes | yes | Admin also sees advance to deduct |
| Staff attendance (by date, calendar) | yes | yes | Instant taps; any past date; no future dates |
| Salary advances + payroll | yes | no | Max 3 advances per staff per month; deducted at payroll |
| Daily summary / reports | yes | no |  |
| Guest register Excel export | yes | no | Hotel + period + field checklist (police list) |
| Managers management, cloud sync | yes | no |  |
| Daily expenses (with receipt upload) | yes | yes |  |

Login accounts in the live database are `admin@resortos.com`, `manager.villa@resortos.com` and `manager.navkar@resortos.com`. Passwords are bcrypt hashes and are set with `scripts/set-password.mjs` (Section 10). There is no master password.


## 2. Architecture

```
  Android phone (Guest Book APK, Expo / React Native, old architecture)
        |  HTTPS + JWT (Authorization: Bearer ...)
        v
  Vercel  ->  Next.js 15 app  apps/api   (region hnd1 Tokyo)
        route: src/app/api/m/[...path]/route.ts   (the mobile dispatcher)
        |                         |
        | mysql2 (TLS)            | S3 API (presigned URLs)
        v                         v
  TiDB Cloud Serverless      Cloudflare R2 bucket  resortos-guest-docs (private)
  (MySQL, ap-northeast-1)    phone uploads/downloads directly with 5-min links
```

The phone keeps the login session in `expo-secure-store`. On start it validates the session with `GET /auth/me`. Any 401 logs the user out.


## 3. Repository layout

GitHub: `Manas-soni-07/navkar-resort`, branch `main`. Package manager: pnpm 12.18.0 (`nodeLinker: hoisted`). The corepack in Node 23 cannot run pnpm 12, so use `npx -y pnpm@12.18.0 ...`.

```
navkar-resort/
  apps/
    api/                      Next.js server (deployed to Vercel, root dir = apps/api)
      prisma/schema.prisma    schema aligned with the LIVE TiDB database (reference)
      scripts/                database + ops scripts (Section 10)
      vercel.json             installCommand filter + region
      src/app/api/m/[...path]/route.ts   mobile API dispatcher
      src/app/api/(auth|health|hotels|rooms)  older web REST API (not used by the app)
      src/lib/                prisma.ts, auth.ts (JWT), storage.ts (R2), env, errors
      src/server/mobile/      ALL mobile API logic (Section 4)
    mobile/                   the Android app (Expo SDK 52, RN 0.76.9, React 18.3.1)
      app.json                name, version, versionCode, plugins, permissions
      .env.production         EXPO_PUBLIC_API_URL for release builds (committed)
      assets/                 icon, splash, logo (Guest Book)
      index.ts                registerRootComponent(App)
      src/app/                one file per screen + index.tsx (screen switch + guards)
      src/components/         common/ (Button, Input, Icon, MiniCalendarModal,
                              RoomPickerModal...), documents/ (camera, uploads, export),
                              dashboard/, modals/
      src/context/HotelContext.tsx   global state: user, hotels, rooms, bookings...
      src/services/           apiClient.ts (all API calls), hotelService.ts
                              (availability + KPI rules), documentService.ts,
                              sessionStore.ts
      src/hooks/              useHotel, useNavigation (custom stack navigation)
      src/theme/              colors, typography, spacing
      src/types/hotel.ts      shared TypeScript types (Booking, Room, Staff...)
      android/                GENERATED by expo prebuild, git-ignored
  packages/shared, packages/config   shared types / config
  docs/                       older design docs + AUDIT_REPORT.md + this guide
  dist/                       built APKs (git-ignored)
  backups/                    JSON DB backups (git-ignored, contain hashes)
```


## 4. Server (apps/api) in detail


### 4.1 Request flow for /api/m/*

1. `route.ts` parses the path and body. Public routes are `POST /auth/login` and `GET /health`, plus the signed Excel download link.
2. `requireAuthUser` verifies the JWT (HS256, `JWT_SECRET`) and re-reads the user from the database.
3. `policy.ts` (`enforcePolicy`) checks the route against the rules: admin-only routes, hotel pinning for managers, ownership of `:id` routes, and body references such as `staffId`, `roomId`, `newRoomId` and `guestId`.
4. The router first tries `buildSecureRoutes(ctx)` (secureRoutes.ts and the files it registers), then `legacyRoutes.ts`. **The first match wins.** New or replacement behaviour therefore goes in a secure route file.
5. Errors: a `PolicyError` becomes its status code. Other errors become 500, and the message is hidden in production.


### 4.2 Files in src/server/mobile

| File | What it does |
|---|---|
| `router.ts` | Tiny Express-like router (`get/post/put/patch/delete`, `:params`, `res.status().json()`) |
| `db.ts` | mysql2 pool from `DATABASE_URL` (strips quotes/whitespace, TLS for TiDB) |
| `context.ts` | `MobileContext`: user, isAdmin, allowedHotelIds, origin |
| `policy.ts` | Access rules (ADMIN_ONLY list, ID_TABLES ownership, BODY_REFS, manager hotel pinning) |
| `secureRoutes.ts` | Login, /auth/me, managers create/password, export link; registers the files below |
| `opsRoutes.ts` | Attendance by date (IST), salary advances (must name a staff member; max 3 per month), link old advances to staff |
| `roomAllocationRoutes.ts` | Rooms held by bookings: create with roomIds or autoAssignRooms, PUT rooms, allocate more, double-booking guard (409), group check-in/out |
| `salaryRoutes.ts` | Payroll for any month (IST), advance deductions, pay (marks advances deducted) |
| `reportRoutes.ts` | Guest register: field catalog, JSON/XLSX export (hotel, period, chosen fields) |
| `documentRoutes.ts` | R2 upload URL, complete, list (5-min view links), delete; booking + expense documents |
| `downloadLink.ts` | Signed 5-minute JWT for opening the Excel file in the phone browser |
| `legacyRoutes.ts` | Ported handlers from Manas's original Express server (rooms, bookings, folios, staff, expenses, spa, dining, etc.). Some were patched (e.g. GET /bookings adds roomIds/roomNumbers, totalRooms, nights from dates; rooms keep floor 0) |


### 4.3 Mobile API routes

Admin-only (policy.ts): `POST /hotels`, `PUT /hotels/:id`, `/managers/*`, `GET /sync/summary`, `GET /dashboard/daily-summary`, `/salary-advances/*`, `/salaries/*`, `/reports/guests/*`.

| Area | Routes |
|---|---|
| Auth | POST /auth/login, GET /auth/me, GET /health |
| Hotels / managers | GET/POST /hotels, PUT /hotels/:id, GET/POST /managers, PUT /managers/:id, PATCH /managers/:id/password, PATCH /managers/:id/status |
| Rooms | GET /rooms (?hotelId, ?status), POST /rooms, PATCH /rooms/:id/status |
| Bookings | GET /bookings, POST /bookings (roomIds \| autoAssignRooms \| roomId), POST /bookings/walk-in, PUT /bookings/:id/rooms, PATCH /bookings/:id/(allocate\|checkin\|checkout\|reassign\|cancel) |
| Billing | GET /folios, POST /folios/:id/items, POST /folios/:id/settle |
| Staff / attendance | GET/POST /staff, PUT /staff/:id, GET /attendance?date=, POST /attendance {staffId,status,date} |
| Salary | GET/POST /salary-advances, PATCH /salary-advances/:id/link, PATCH /salary-advances/:id/toggle-deducted, GET /salaries?month&year, POST /salaries/pay |
| Reports / dashboard | GET /reports/guests/fields, /reports/guests/export, /reports/guests/export-link, GET /dashboard/kpis, /dashboard/daily-summary, GET /sync/summary |
| Documents | POST /documents/upload-url, POST /documents/:id/complete, GET /documents, DELETE /documents/:id |
| Other modules | expenses, banquets, dining/orders, housekeeping/tickets, spa/treatments + bookings, concierge/excursions + bookings, shift-handovers (GET/POST each) |


## 5. Data model (TiDB / MySQL)

`apps/api/prisma/schema.prisma` matches the live database, including legacy columns. The mobile API writes raw SQL, so check the real columns (`SHOW COLUMNS FROM x`) before writing a query.

| Table | Purpose / key columns |
|---|---|
| hotels | id, name, code, address, city, contactPhone, checkInTime, checkOutTime, status |
| rooms | id, hotelId, roomNumber, floor (0 = ground), category, status (AVAILABLE/OCCUPIED/CLEANING/MAINTENANCE...), ratePerNight, currentGuestName, currentBookingId |
| bookings | id, hotelId, guestId, bookingReference, bookingType (normal\|event), status (PENDING/CONFIRMED/CHECKED_IN/CHECKED_OUT/CANCELLED), checkInDate, checkOutDate, roomId/roomNumber (single room), totalRooms, requiredRooms, allocatedRooms, remainingRooms, amounts |
| booking_rooms | bookingId, roomId, nightlyRate - the rooms of a booking with 2+ rooms |
| guests | KYC: idType, idNumber, city, address, phone (matched by last 10 digits) |
| invoices | the 'folios': subtotal, taxAmount (18%), totalAmount, paidAmount, balanceDue, itemsJson, status |
| staff / attendances | staff master; one attendance row per staff per date (id `att-<staffId>-<date>`) |
| staff_advances | staffId (must be a real staff id), amount, advanceDate, isDeducted, deductedMonth |
| salary_payments | one row per staff per month when paid |
| documents | R2 objects: entityType (booking\|expense), entityId, docType, objectKey, status |
| users / manager_assignments | login accounts (bcrypt), role, hotelId for managers |
| expenses, audit_logs, banquets, ... | other modules; audit_logs records logins, uploads, password resets |


#### Conventions

- Dates are stored as midnight DATETIME and compared with `'YYYY-MM-DD'` strings. Use `DATE_FORMAT(col,'%Y-%m-%d')` when you need a date string back. Do not rely on JavaScript `Date` objects coming from mysql2, because the server time zone differs between Vercel (UTC) and a local PC (IST).
- Status values are UPPERCASE in the database and lowercase in API responses to the app.
- IDs are strings such as `b-<timestamp>`, `stf-...`, `adv-...`, `rm-v-101`, `rm-n-12`.
- A booking's rooms: **one room** is stored in `bookings.roomId`; **two or more** go in `booking_rooms` (and `roomId` is NULL). GET /bookings returns `roomIds` and `roomNumbers` for both cases.


## 6. Business rules already built (do not break)

- **Room availability**: a room is free for [checkIn, checkOut) if it is not under maintenance, has no overlapping active booking holding it (via `roomId` or `booking_rooms`), and, when the stay starts today or earlier, is not occupied or being cleaned. The same rule exists on the server (`freeRooms` in roomAllocationRoutes.ts) and in the app (`hotelService.isRoomAvailable`). Keep them in sync.
- **Advance and event bookings hold real rooms.** The server auto-picks them (preferring the chosen room type), or staff pick them in `RoomPickerModal`. Those rooms are blocked for the dates. A walk-in into a held room gets 409. Cancelling releases them.
- **Dashboard**: 'Available' = free now minus rooms reserved today. 'Reserved Today' counts held rooms, plus rooms of old bookings that have a count but no rooms yet.
- **Group check-in** marks all of a booking's rooms OCCUPIED with the event or guest name. Check-out sends them all to CLEANING.
- **Walk-in for several rooms**: when 'Number of Rooms' is N > 1, staff pick N rooms (or tap Auto-pick). The app sends `roomIds`. The server holds all of them, checks them all in, and makes one bill listing every room number.
- **Showing a booking's rooms**: always use `bookingRoomsLabel()` from `utils/formatters.ts` ('Room 6', '2 Rooms: 6, 7', '60 Rooms (not chosen yet)'), never `booking.roomNumber` alone. Use `roomNoLabel()` for bills.
- **Attendance** is per date (IST). Today plus any past day can be marked; future days cannot. Taps update instantly and save in the background. `staff.status` changes only for today.
- **Salary advances**: each must name a staff member. At most **3 per staff member per calendar month**. Unpaid advances are deducted in that month's payroll. Payroll counts unmarked attendance days as present.
- **Check-in 12:00 PM / check-out 11:00 AM** come from hotel settings (`checkInTime`/`checkOutTime`) and are shown on stays and bookings.
- **Hotel names, cities and room counts** always come from the `hotels`/`rooms` data. Never hard-code 'THE VILLA', '15 rooms', 'Jaipur', etc.
- **Guest register export**: admin only. Choose the hotel, a period (month picker or custom range) and the fields. It downloads through a signed 5-minute link.
- **Uploads**: the in-app camera (`CameraCaptureModal`, expo-camera) is used instead of the system camera, because the system camera made the app restart on low-memory phones. Files are selected first, then uploaded with an explicit Upload button. Photos are compressed to 1600 px JPEG.


## 7. Mobile app (apps/mobile) in detail

- **Navigation** is custom: `useNavigation()` gives `navigate(screen, params)` and `goBack()`. `src/app/index.tsx` maps screen names to components. It sends logged-out users to login and blocks `ADMIN_ONLY_SCREENS` (admin-dashboard, hotels, managers, cloud-sync, salary-advances, salaries, daily-summary) for managers.
- **State**: `HotelContext` holds currentUser, hotels, selectedHotelId and the selected hotel's rooms, bookings, staff, folios and expenses. `loadDatabaseData()` and `refresh()` reload them. Screens that need all hotels (attendance, staff, salary, daily summary) load their own data through `apiClient`.
- **API calls**: only through `src/services/apiClient.ts`. The base URL comes from `EXPO_PUBLIC_API_URL`: `.env` (dev) or `.env.production` (release); see `src/config/apiConfig.ts`.
- **Rules shared by screens** live in `src/services/hotelService.ts`: availability, `getReservations`, `getUpcomingByRoom`, `getRoomCountsToday`, KPIs.
- **UI kit**: `components/common` (Button, Input, Card, Badge, Header, Icon = lucide icons, MiniCalendarModal, RoomPickerModal). Theme tokens are in `src/theme`.
- **Dates in the app**: use `istToday()`, `addDays()` and `formatDayLabel()` from `components/common/MiniCalendarModal.tsx`. Use `formatClock`, `floorLabel` and `formatCurrency` from `utils/formatters.ts`.
- **Popups (Modal) on the APK**: size cards from `useWindowDimensions().height` (not '%' of the modal), anchor them to the top, and re-layout on `onShow`. See the walk-in modal in CheckInRoomsScreen.tsx and RoomPickerModal.tsx.


## 8. Local development and building the APK


### 8.1 Prerequisites (Windows setup that works)

- Node 23, Git, Docker Desktop (optional local MySQL), Android Studio (SDK + emulator `Pixel_9a`).
- Java: use **Android Studio's bundled JBR (JDK 21)**: `C:\Program Files\Android\Android Studio\jbr`. Java 25 is too new for Gradle.
- Never set `JAVA_TOOL_OPTIONS`. Its startup notice breaks the native (CMake) build with 'No compatible library found'.
- Install: `npx -y pnpm@12.18.0 install` at the repo root.


### 8.2 Run the server locally

```
cd apps/api
# .env.local holds DATABASE_URL + JWT_SECRET (+ R2_* for uploads). Never commit it.
npx next dev -p 3000 -H 0.0.0.0      # use another port (e.g. 3100) if 3000 is busy
curl http://127.0.0.1:3000/api/m/health
```

To test without touching real data, run a local MySQL 8 in Docker (the README has the commands) and point `DATABASE_URL` at it. Uploads can be tested with the `adobe/s3mock` image (set `R2_ENDPOINT`). Test scripts must refuse to run unless `/health` reports the local database.


### 8.3 Run the app in development

```
cd apps/mobile
# .env: EXPO_PUBLIC_API_URL=http://10.0.2.2:3000/api/m   (10.0.2.2 = PC from the emulator)
set EXPO_NO_METRO_WORKSPACE_ROOT=1
npx expo start --go
# Expo Go is fine for logic, BUT it uses the new architecture: re-check layout in an APK.
```


### 8.4 Build the release APK

1. Bump the version in `apps/mobile/app.json` (`version`, `android.versionCode` +1) and in `android/app/build.gradle` (`versionCode`, `versionName`). Also update the footer text in `LoginScreen.tsx` if wanted.
2. If native modules or `app.json` plugins changed: `npx expo prebuild --platform android --no-install` (from apps/mobile).
3. PowerShell: `$env:JAVA_HOME='C:\Program Files\Android\Android Studio\jbr'`, `$env:GRADLE_USER_HOME='C:\gradle-home'`, `$env:EXPO_NO_METRO_WORKSPACE_ROOT='1'`, `$env:NODE_ENV='production'`. Make sure `EXPO_PUBLIC_API_URL` is NOT set in the shell (otherwise it overrides .env.production).
4. Delete `%TEMP%\metro-cache` and `apps/mobile/android/app/build/generated`. If you skip this, the bundle can keep an old API URL.
5. `cd apps/mobile/android` then `./gradlew.bat assembleRelease --no-daemon`. The output is `android/app/build/outputs/apk/release/app-release.apk` (about 86 MB). Copy it to `dist/GuestBook-vX.Y.Z.apk`.
6. Verify: `aapt dump badging` shows the right versionCode, and the bundle contains `https://navkar-resort.vercel.app/api/m` and no `10.0.2.2`.

> **Note:** Signing: release builds are signed with the standard React Native debug keystore that expo prebuild generates (SHA-256 starts FA:C6:17:45). This is why every APK installs over the previous one. A different key forces users to uninstall first. For the Play Store, create a real upload key and keep it safe.


## 9. Deployment and environment variables

- **Vercel project**: Git import of this repo with root directory `apps/api`. Each push to `main` deploys. `apps/api/vercel.json` sets `installCommand: pnpm install --filter "api..." --frozen-lockfile` (this avoids a React 18/19 clash with the mobile app) and region `hnd1`.
- **Health check**: `https://navkar-resort.vercel.app/api/health` should show the database as connected.
- **The APK depends on the server**: deploy the server first, then send the APK.

| Variable | Where | Notes |
|---|---|---|
| DATABASE_URL | Vercel + apps/api/.env.local | mysql://user:password@host:4000/db (TiDB). In Vercel, no quotes |
| JWT_SECRET | Vercel + .env.local | long random string; changing it logs everyone out |
| JWT_EXPIRES_IN | optional | token lifetime |
| R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET | Vercel + .env.local | Cloudflare R2 (bucket resortos-guest-docs). Mark secrets as Sensitive |
| R2_ENDPOINT | local only | only for testing with an S3 mock |
| EXPO_PUBLIC_API_URL | apps/mobile/.env(.production) | public, compiled into the APK |

Local secret files (all git-ignored): `apps/api/.env.local` (main), `.env.tidb.local` (source of the TiDB URL), `.env.vercel.local` (unquoted copy for pasting into Vercel), `.env.mysql.local` (local Docker DB). `scripts/sync-db-url.mjs` tests the TiDB URL and rewrites the others.


## 10. Database operations and safety rules

| Script (apps/api/scripts) | Use |
|---|---|
| backup-db.mjs | JSON backup of all tables into backups/ - run before any data change |
| check-tidb-schema.mjs | read-only diff between schema.prisma and the live database |
| apply-additive-tidb.mjs | applies only CREATE TABLE / CREATE INDEX changes (dry run unless --apply) |
| db-push-local.mjs | prisma db push for the LOCAL database only (refuses TiDB) |
| set-password.mjs <email> | sets a user's password (hidden prompt, bcrypt cost 12, audit log) |
| sync-db-url.mjs | after a TiDB password change: tests and updates the local .env files |
| renumber-villa-rooms-2026-11-25.mjs | example of a safe one-off data change (backup, checks, dry run, --apply) |
| restore-backup-local.mjs, smoke-test.mjs | local restore; quick API smoke test |

- Never run `prisma db push`, `migrate reset` or seed against TiDB. The seed refuses TiDB URLs.
- Schema changes must be additive (new tables or columns). Anything destructive needs the owner's explicit approval and a backup first.
- One-off data fixes follow the pattern: backup, then safety checks, then a dry run, then `--apply`.
- TiDB Serverless sometimes times out on the first connection (cold start). Retry before debugging.


## 11. Security rules to keep

- The hotel always comes from the logged-in account. Never trust a `hotelId` sent by a manager's phone: `policy.ts` overwrites it.
- Every new `:id` route must be covered by `ID_TABLES` in policy.ts, and every new body field that references another table by `BODY_REFS`. Otherwise a manager could touch another hotel's data.
- Admin-only features need both the server rule (`ADMIN_ONLY` in policy.ts) and the screen guard (`ADMIN_ONLY_SCREENS` in app/index.tsx).
- Passwords: bcrypt only, minimum 8 characters, no master password, generic login error messages.
- Never commit .env files, backups/, APKs or android/. Never paste secrets into chat or AI tools.
- Guest ID documents are personal data. Keep the bucket private, keep the 5-minute links, and ask staff to upload the masked Aadhaar.


## 12. Testing approach

- Type-check before every build: `npx tsc --noEmit -p .` in apps/api and apps/mobile.
- API tests are small Node scripts that call `/api/m` on a LOCAL server with a local database copy, log in, act and assert (pass/fail lines). Keep them local-only by checking `/health` first. Suites used so far cover security and policy, writes, attendance, salary, export, uploads and room allocation.
- UI checks: emulator plus Expo Go for flows. For layout or popup problems reported from the APK, test a release build (Section 13).
- After deploying, check `/api/health` and try the changed screens on a real phone.


## 13. Known gotchas (learned the hard way)

| Symptom | Cause / fix |
|---|---|
| Popup cannot scroll to the bottom on the phone, fine in Expo Go | Old architecture lays out a transparent Modal taller than the screen at first. Size it from useWindowDimensions, anchor it to the top, and re-layout on onShow |
| App restarts after taking a photo | The system camera app got the app killed on low-memory phones. Use the in-app CameraCaptureModal |
| APK still calls an old server URL | Metro cache / generated bundle. Delete %TEMP%\metro-cache and android/app/build/generated, and make sure EXPO_PUBLIC_API_URL is not set in the shell |
| Vercel build fails with useContext null during prerender | React 18 (mobile) vs 19 (api). Keep the filtered installCommand in vercel.json |
| Prisma init error on Vercel | Quotes or stray characters in the env value. Paste values without quotes (prisma.ts and db.ts also strip them) |
| Wrong 'today' between midnight and 5:30 AM | Something used UTC. Use istToday() and Intl with Asia/Kolkata |
| Gradle / CMake 'No compatible library found' | JAVA_TOOL_OPTIONS is set. Unset it |
| Edit scripts fail on some files | Files use CRLF line endings. Normalise to \n, edit, then restore CRLF |
| Port 3000 busy on the dev PC | Another project uses it. Run the API on 3100 and point the emulator at 10.0.2.2:3100 |


## 14. Current status and open items (27 Nov 2026)

- **Unpushed commits**: as of 3 Dec 2026 GitHub (and so the live server) was still at the 24 Nov version (v1.5.0 server), while the app had moved on to v1.8.2. Push `main` so Vercel serves the matching server; until then room counts, room blocking, attendance by date and staff-linked advances do not work on phones. The latest APK is `dist/GuestBook-v1.8.2.apk`.
- **Existing advance or event bookings made before v1.8.0** (for example 'Soni family', 20 rooms) have no rooms yet. Open each one and use Choose Rooms, then Auto-pick, then Save.
- **4 old salary advances are not linked to staff** (Deepesh, two 'Ramesh', one 'Staff Member'). Use 'Link to Staff' or payroll will never deduct them.
- **Test data in the live database**: hotel 'Illegal Hotel', staff 'Illegal Staff' (x2), 'Tt5tt', and several test bookings. Clean up only with the owner's OK (backup first).
- **Passwords**: set the three accounts with set-password.mjs if not done. Rotate the TiDB password, since it was shared in chat earlier, and update Vercel plus the local env files.
- **Decisions still open with the client**: full vs masked Aadhaar storage; whether unmarked attendance days should count as present (current rule) or absent.
- **Cleanup**: remove guest-record .xlsx files from the old mobile-nav repo (personal data); remove the unused CORS_ORIGINS variable in Vercel; mark secrets as Sensitive.
- **Not yet built**: Play Store release (needs a real signing key), offline mode, push notifications, automated CI tests.


## 15. Working with an AI assistant (Gemini) on this repo

Give the assistant this guide plus the files it needs for the task. Good context files for most tasks: `apps/mobile/src/types/hotel.ts`, `apps/mobile/src/services/apiClient.ts`, `apps/mobile/src/services/hotelService.ts`, `apps/mobile/src/context/HotelContext.tsx`, `apps/api/src/server/mobile/policy.ts`, the relevant `*Routes.ts` file and the screen you are changing.


#### Starter prompt

```
You are helping me maintain 'Guest Book', a hotel app (pnpm monorepo).
apps/mobile = Expo SDK 52 / React Native 0.76.9 Android app (OLD architecture,
newArchEnabled=false). apps/api = Next.js 15 on Vercel; the app only calls /api/m/*,
handled by src/app/api/m/[...path]/route.ts -> policy.ts -> secure routes
(src/server/mobile/*Routes.ts, matched first) -> legacyRoutes.ts. Database: TiDB
(MySQL) via raw mysql2 SQL; files: Cloudflare R2. Two hotels: h-villa, h-navkar.
Rules: (1) never hard-code hotel names/rooms; (2) dates are IST 'YYYY-MM-DD'
(use istToday()); (3) managers are locked to their hotel - every new :id route or
body reference must be covered in policy.ts; admin-only features need the server
rule AND the screen guard; (4) no destructive DB changes, additive only, backup
first; (5) keep room-availability rules identical in hotelService.ts and
roomAllocationRoutes.ts; (6) for Modals size from useWindowDimensions, not '%';
(7) all API calls go through apiClient.ts; (8) TypeScript must pass tsc --noEmit.
Task: <describe the requirement>. First tell me which files you will change and
why, then give complete code for each changed part.
```


#### Checklist for every new requirement

1. Clarify the rule with the client (period? who can do it? admin or manager?).
2. Server: add or override the route in a `*Routes.ts` file, then update `policy.ts` (admin-only, ID_TABLES, BODY_REFS).
3. App: add the call to `apiClient.ts`, add types to `types/hotel.ts`, then the screen/UI. Shared rules go in `hotelService.ts`.
4. Run `tsc` in both apps. Test the API against a LOCAL database copy and click through the flow in Expo Go.
5. For layout changes, check a release APK on a phone (old architecture).
6. Commit, push (deploys the server), check /health, bump the app version, build the APK, then send it.


## 16. Version history (recent)

| Version | Main changes |
|---|---|
| 1.5.0 | Guest Book branding and logo, admin/manager access split, guest register Excel export, payroll month fixes, daily summary rewrite |
| 1.6.0 | In-app camera (fixes restart), select-then-upload flow with status, ID upload in the walk-in form, walk-in scroll fix (first attempt) |
| 1.7.0 | Attendance by date with calendar and instant taps, advances linked to staff with salary/payable shown, advance booking room counts and nights, floor grouping, Villa renumbered, hotel settings used everywhere |
| 1.7.1 | Walk-in popup sized from the screen height (old-architecture scroll bug) |
| 1.8.0 | Advance/event bookings hold real rooms (picker, auto-pick, double-booking guard, Reserved Today, RESERVED badges, group check-in/out) |
| 1.8.1 | Maximum 3 salary advances per staff member per month |
| 1.8.2 | Walk-in for several rooms (pick or auto-pick N rooms, all checked in, one bill). Room count and room numbers on the calendar card, dashboard lists, bills and ID-document titles. Export: room numbers for multi-room bookings, No. of Rooms on by default, nights from the dates. Walk-in no longer pre-selects a reserved room |

Older design documents (docs/PROJECT_ARCHITECTURE.md, API_STRUCTURE.md, DATABASE_DESIGN.md, AUDIT_REPORT.md) describe the earlier web API and the first audit. Where they disagree with this guide, this guide and the code win. The README's 'Run locally' section still shows the old mobile API path `/api`; the correct path is `/api/m`.
