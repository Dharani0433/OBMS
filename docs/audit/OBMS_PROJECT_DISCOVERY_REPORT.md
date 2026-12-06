# OBMS — Comprehensive Technical Discovery and Audit Report

**Repository:** `ronaldov12-dot/OBMS`  
**Audited Branch:** `enhancement/obms-v2` (HEAD `e593d41`, synchronized with `main` / `origin/main`, plus 5 modified working-tree files and 1 untracked file)  
**Audit Date:** 2026-12-01  
**Audit Scope:** Read-only static code, configuration, schema, security, and test inspection. No application code, dependencies, Git state, or databases were modified, and no startup or external test commands were executed.

---

## Verification Legend

Throughout this report, findings are classified explicitly as:
- **[VERIFIED]:** Directly observed in source files, configuration files, documentation, or Git diff output inspected in this session.
- **[INFERRED]:** Architectural, behavioral, or operational consequence logically deduced from verified code paths without executing the runtime or connecting to live Firebase.
- **[UNVERIFIED]:** Functionality or runtime claim (e.g., passing tests, live Cloud Firestore connectivity, Firebase Hosting deployment, email delivery) that was not executed or could not be observed against live infrastructure during this read-only audit.

---

## 1. Project Overview

### 1.1 Original Objectives
Based on [README.md](file:///d:/Git-OBMS/OBMS/README.md#L14-L20), [Frontend/README.md](file:///d:/Git-OBMS/OBMS/Frontend/README.md#L7-L18), and [Backend/README.md](file:///d:/Git-OBMS/OBMS/Backend/README.md), OBMS (Online Blood Management System) was designed as a full-stack web platform to digitize blood supply coordination across donors, patients/recipients, hospitals, and blood banks:
- **Emergency Blood Requisitions:** Allow patients, caregivers, and hospitals to submit normal, urgent, or emergency blood requests and match them against available blood bank inventory.
- **Inventory & FEFO Allocation:** Track blood unit batches by blood group, component type, and expiry date, using atomic transactions and First-Expiring, First-Out (FEFO) deduction during request approval/fulfillment ([Backend/src/services/bloodRequestService.js](file:///d:/Git-OBMS/OBMS/Backend/src/services/bloodRequestService.js#L272-L398)).
- **Voluntary Donor Engagement:** Provide donor self-screening, donation scheduling, 90-day interval eligibility calculation, donation history tracking, and digital recognition ([Frontend/pages/donor.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/donor.html), [Frontend/pages/donation.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/donation.html)).
- **Administrative & Clinical Oversight:** Provide KPI telemetry, stock visualization charts, request approval/rejection controls, user registry listing, and basic audit logging ([Frontend/pages/admin.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/admin.html), [Backend/src/controllers/adminController.js](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/adminController.js)).

### 1.2 Intended Users & User Roles
Role definitions are inconsistent across layers **[VERIFIED]**:

| Role | Intended User | Recognized in Backend Validator ([authValidator.js](file:///d:/Git-OBMS/OBMS/Backend/src/validators/authValidator.js#L4)) | Recognized in Frontend ([auth.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/auth.js#L14-L20)) | Recognized in Firestore Schema ([firestore-schema.md](file:///d:/Git-OBMS/OBMS/Database/firestore-schema.md#L21)) |
| :--- | :--- | :--- | :--- | :--- |
| `DONOR` | Voluntary blood donor | Yes | Yes | Yes |
| `RECIPIENT` | Patient / caregiver requesting blood | Yes | Yes | Yes |
| `ADMIN` | System administrator | Yes | Yes | Yes |
| `STAFF` | Blood bank technician / staff | Yes | **No** (missing in `ROLES` enum; falls back to `dashboard.html`) | Yes |
| `BLOOD_BANK` | Blood bank operator | Yes | Yes | **No** |
| `HOSPITAL` | Hospital staff / requester | Yes | Yes | **No** |

### 1.3 System Scope & Business Workflows
Implemented or partially implemented workflows in the codebase **[VERIFIED]**:
1. **Account Onboarding & Session Auth:** User registers (`DONOR`, `RECIPIENT`, or—due to missing registration guard—any `VALID_ROLES` value) -> password hashed with `bcrypt` -> stored in `users` (and `donors` if `DONOR`) -> JWT issued -> client stores token and user JSON in `localStorage`.
2. **Public Discovery:** Visitors can view the landing page, browse blood availability ([Frontend/pages/inventory.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/inventory.html)), and search the blood bank directory ([Frontend/pages/blood-banks.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/blood-banks.html)).
3. **Donation & Inventory Addition:** A donor checks basic age/weight/health criteria client-side, submits a donation booking (`POST /api/donations`), and when staff/admin updates a donation to `COMPLETED` (`PUT /api/donations/:id`), a transaction creates a `bloodInventory` batch and updates the donor's `lastDonationDate` and `totalDonations`. *(Note: `POST /api/donations` currently has a runtime `ReferenceError` bug; see Section 8 & Section 16.)*
4. **Blood Request & FEFO Allocation:** A recipient/staff submits a blood request (`POST /api/blood-requests`) -> audit log + notification created -> Admin approves/fulfills via `PUT /api/blood-requests/:id` -> atomic transaction deducts unexpired `AVAILABLE` inventory ordered by earliest `expiryDate` -> updates request status and `fulfilledByInventoryIds`, logs audit event, and notifies requester.

### 1.4 Documentation Inspected
- [README.md](file:///d:/Git-OBMS/OBMS/README.md) (Master project overview, setup, tests, submission verification claims)
- [Backend/README.md](file:///d:/Git-OBMS/OBMS/Backend/README.md) (API architecture, collection summary, endpoint list)
- [Frontend/README.md](file:///d:/Git-OBMS/OBMS/Frontend/README.md) (Frontend structure, static serving, mock mode)
- [Database/README.md](file:///d:/Git-OBMS/OBMS/Database/README.md) (Firestore design intent and deployment notes)
- [Database/firestore-schema.md](file:///d:/Git-OBMS/OBMS/Database/firestore-schema.md) (7-collection schema specification)
- [conflict-demo.txt](file:///d:/Git-OBMS/OBMS/conflict-demo.txt) (1-line Git conflict exercise artifact)

---

## 2. Complete Technology Stack

### 2.1 Frontend Stack
- **Languages:** Semantic HTML5, CSS3 (custom properties, Flexbox, CSS Grid), Vanilla JavaScript (ES6+, global namespace pattern `window.OBMS_*`, no bundler/transpiler) **[VERIFIED]**.
- **UI & Visualization Libraries (CDN-loaded, unpinned integrity SRI hashes):**
  - Bootstrap `5.3.2` CSS (`https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css`) — loaded on all HTML pages **[VERIFIED]**.
  - Font Awesome `6.4.2` CSS (`https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.2/css/all.min.css`) — loaded on all HTML pages **[VERIFIED]**.
  - Google Fonts `Inter` (weights 400, 500, 600, 700, 800) — loaded on all HTML pages **[VERIFIED]**.
  - Chart.js `4.4.0` UMD (`https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js`) — loaded in [Frontend/pages/admin.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/admin.html#L19) **[VERIFIED]**.
- **Frontend Dependencies (`Frontend/package.json`):** Zero npm dependencies; `serve` is invoked dynamically via `npx -y serve . -p 3000` in [Frontend/package.json](file:///d:/Git-OBMS/OBMS/Frontend/package.json#L6-L10) **[VERIFIED]**.

### 2.2 Backend Stack
- **Runtime & Language:** Node.js (CommonJS modules), requires `v18+` per [README.md](file:///d:/Git-OBMS/OBMS/README.md#L110) (local environment has Node `v24.12.0` and npm `11.6.2` **[VERIFIED]**).
- **Web Framework:** Express `^4.21.2` (locked `4.22.3` in [Backend/package-lock.json](file:///d:/Git-OBMS/OBMS/Backend/package-lock.json)) **[VERIFIED]**.
- **Production Dependencies ([Backend/package.json](file:///d:/Git-OBMS/OBMS/Backend/package.json#L21-L30)):**
  - `bcrypt`: `^5.1.1` (locked `5.1.1`) — password hashing (10 salt rounds)
  - `cors`: `^2.8.5` (locked `2.8.6`) — CORS middleware
  - `dotenv`: `^16.4.7` (locked `16.6.1`) — `.env` loading
  - `express`: `^4.21.2` (locked `4.22.3`) — REST API server
  - `express-validator`: `^7.2.1` (locked `7.3.2`) — request validation
  - `firebase-admin`: `^14.5.0` (locked `14.5.0`) — Firebase Admin SDK (Firestore & Auth)
  - `jsonwebtoken`: `^9.0.2` (locked `9.0.3`) — HS256 JWT signing/verification
  - `mysql2`: `^3.12.0` (locked `3.24.4`) — **legacy unused MySQL dependency**
- **Development & Testing Dependencies ([Backend/package.json](file:///d:/Git-OBMS/OBMS/Backend/package.json#L31-L34)):**
  - `nodemon`: `^3.1.9` (locked `3.1.14`) — dev auto-reload
  - `supertest`: `^7.3.0` (locked `7.3.0`) — HTTP assertion testing
  - Native `node:test` & `node:assert` — test runner (`node --test tests/**/*.test.js`)

### 2.3 Database, Authentication & External Services
- **Primary Database (Designed):** Google Cloud Firestore (Firebase project `obms-d42fd`, region `asia-south2` per [firebase.json](file:///d:/Git-OBMS/OBMS/firebase.json#L4)) **[VERIFIED]**.
- **Active Local Database (Current Working Tree):** In-memory `MockFirestore` emulator ([Backend/src/config/mockFirestore.js](file:///d:/Git-OBMS/OBMS/Backend/src/config/mockFirestore.js)), automatically activated because `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY` are empty in `Backend/.env` and no `serviceAccountKey.json` is present **[VERIFIED]**.
- **Authentication Mechanisms:** Dual-path in [authMiddleware.js](file:///d:/Git-OBMS/OBMS/Backend/src/middleware/authMiddleware.js): (1) Firebase Admin `auth.verifyIdToken()`, falling back to (2) custom HS256 JWT verified via `jsonwebtoken`. Password login uses `bcrypt.compare` against `passwordHash` stored in Firestore `users` **[VERIFIED]**.
- **External Services:** Google Firebase (Firestore, Firebase Auth, Firebase Hosting) and public CDNs (Google Fonts, jsDelivr, Cloudflare cdnjs). No email provider (SMTP/SendGrid), SMS gateway (Twilio), or cloud storage service is configured **[VERIFIED]**.
- **Hosting & Deployment Config:** [firebase.json](file:///d:/Git-OBMS/OBMS/firebase.json) configures Firestore (`Database/firestore.rules`, `Database/firestore.indexes.json`) and Firebase Hosting (`public: "Frontend"`). **No backend deployment configuration** (Dockerfile, Cloud Run, App Engine, Render, PM2, or Cloud Functions wrapper) exists **[VERIFIED]**.

---

## 3. Project Folder Structure

```text
OBMS/
├── .firebaserc                              # Default Firebase project alias ("obms-d42fd")
├── .gitignore                               # Root Git ignore rules (node_modules, .env, serviceAccountKey.json)
├── conflict-demo.txt                        # [OBSOLETE] Merge conflict exercise file
├── firebase.json                            # Firebase Firestore & Hosting deployment configuration
├── README.md                                # [MODIFIED] Master repository documentation
├── Backend/
│   ├── .env                                 # Local env config (Firebase service account keys empty)
│   ├── .env.example                         # Environment template (includes legacy MySQL vars)
│   ├── .gitkeep                             # [OBSOLETE] Empty placeholder file
│   ├── .gitignore                           # Backend Git ignore rules
│   ├── package.json                         # Backend manifest, scripts, dependencies
│   ├── package-lock.json                    # Locked dependency tree
│   ├── README.md                            # Backend API documentation
│   ├── scripts/
│   │   └── seed.js                          # Idempotent Firestore seed script
│   ├── src/
│   │   ├── app.js                           # Express app setup, CORS, routes, health check, server bootstrap
│   │   ├── config/
│   │   │   ├── database.js                  # [OBSOLETE] Deprecated MySQL compatibility stub
│   │   │   ├── firebase.js                  # [MODIFIED] Firebase Admin SDK init & mock fallback switch
│   │   │   └── mockFirestore.js             # [UNTRACKED] In-memory Firestore emulator + seeded demo data
│   │   ├── controllers/                     # 11 HTTP request handlers
│   │   ├── middleware/                      # authMiddleware, roleMiddleware, errorMiddleware, validationMiddleware
│   │   ├── routes/                          # 11 Express route modules
│   │   ├── services/                        # 7 business logic / Firestore data-access services
│   │   │   └── authService.js               # [MODIFIED] Auth service gated on live creds + alt hash loop
│   │   ├── utils/                           # jwt.js, response.js
│   │   └── validators/                      # 4 express-validator schema files
│   └── tests/                               # 6 test files using node:test + supertest
│       └── auth.test.js                     # [MODIFIED] Added register & login tests against mock seed
├── Database/
│   ├── .gitkeep                             # [OBSOLETE] Empty placeholder file
│   ├── README.md                            # Database setup documentation
│   ├── firestore-schema.md                  # 7-collection schema specification
│   ├── firestore.rules                      # Incomplete Firestore security rules
│   └── firestore.indexes.json               # Composite index definitions
└── Frontend/
    ├── .gitkeep                             # [OBSOLETE] Empty placeholder file
    ├── index.html                           # Root landing page (duplicate of pages/index.html)
    ├── package.json                         # Static server ("npx -y serve . -p 3000") & dummy test script
    ├── package-lock.json                    # Minimal lockfile
    ├── README.md                            # Frontend documentation
    ├── assets/
    │   ├── css/                             # style.css, auth.css, dashboard.css, responsive.css
    │   ├── icons/.gitkeep                   # Empty icons folder (no custom icon assets)
    │   ├── images/.gitkeep                  # Empty images folder (no image assets)
    │   └── js/                              # 10 JS modules (api.js [MODIFIED], auth.js, main.js, 7 page controllers)
    ├── css/
    │   └── style.css                        # [LEGACY] CSS wrapper importing assets/css/style.css & responsive.css
    ├── js/
    │   └── script.js                        # [LEGACY] Unused 5-line console.log stub
    └── pages/                               # 12 HTML pages (including duplicate index.html)
```

### Duplicate, Obsolete, Unused, or Misplaced Files
1. **Duplicate Landing Page:** [Frontend/index.html](file:///d:/Git-OBMS/OBMS/Frontend/index.html) and [Frontend/pages/index.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/index.html) are duplicates differing only in relative asset/link paths (`assets/...` vs `../assets/...`).
2. **Obsolete Legacy MySQL Artifacts:** [Backend/src/config/database.js](file:///d:/Git-OBMS/OBMS/Backend/src/config/database.js) (deprecated stub), `mysql2` in [Backend/package.json](file:///d:/Git-OBMS/OBMS/Backend/package.json#L29), MySQL env vars in [Backend/.env.example](file:///d:/Git-OBMS/OBMS/Backend/.env.example#L32-L38), and MySQL error branch in [errorMiddleware.js](file:///d:/Git-OBMS/OBMS/Backend/src/middleware/errorMiddleware.js#L66-L78).
3. **Obsolete Frontend Legacy Files:** [Frontend/css/style.css](file:///d:/Git-OBMS/OBMS/Frontend/css/style.css) and [Frontend/js/script.js](file:///d:/Git-OBMS/OBMS/Frontend/js/script.js) are not referenced by any HTML page.
4. **Git Exercise & Placeholder Files:** [conflict-demo.txt](file:///d:/Git-OBMS/OBMS/conflict-demo.txt), plus `.gitkeep` files in populated directories (`Backend/.gitkeep`, `Database/.gitkeep`, `Frontend/.gitkeep`) and empty asset directories (`Frontend/assets/icons/`, `Frontend/assets/images/`).

---

## 4. Frontend Investigation

### 4.1 Frontend Architecture & Reusable Components
- **Architecture:** Multi-page static HTML application (`13` HTML files total, `12` distinct views). Scripts attach global singletons (`window.OBMS_API`, `window.OBMS_AUTH`, `window.OBMS_UI`) instead of ES modules (`import`/`export`).
- **Reusable JS Modules:**
  - [Frontend/assets/js/api.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/api.js): `fetch` wrapper with 8s timeout, `localStorage` Bearer token injection, envelope unwrapping, and mock fallback.
  - [Frontend/assets/js/auth.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/auth.js): `localStorage` session (`obms_token`, `obms_user`), `requireAuth(allowedRoles)`, `redirectByRole()`, `logout()`.
  - [Frontend/assets/js/main.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/main.js): Mobile navbar/sidebar toggles, user badge hydration (`initUserSessionBadges`), `showToast`, `ValidationUtils`, `UIState` (`renderLoading`, `renderEmpty`, `renderError`), badge helpers (`renderBloodBadge`, `renderStatusBadge`, `renderUrgencyBadge`), `openModal`/`closeModal`.
- **Reusable CSS:** Design tokens in [Frontend/assets/css/style.css](file:///d:/Git-OBMS/OBMS/Frontend/assets/css/style.css), auth layout in [auth.css](file:///d:/Git-OBMS/OBMS/Frontend/assets/css/auth.css), dashboard shell in [dashboard.css](file:///d:/Git-OBMS/OBMS/Frontend/assets/css/dashboard.css), and breakpoints (`1440px+`, `1200px`, `991px`, `767px`, `380px`) in [responsive.css](file:///d:/Git-OBMS/OBMS/Frontend/assets/css/responsive.css).
- **No Shared HTML Partials:** Sidebar, topbar, and navbar HTML are copy-pasted across every page, causing inconsistencies (e.g., `admin.html` has a different sidebar than `dashboard.html`; `inventory.html` and `blood-banks.html` omit the Account/Logout sidebar section).

### 4.2 Page-by-Page Audit

| Page | Path | Intended Role | Functionality & Forms | API Integration | Mock / Hardcoded Data | Missing Features & Potential Bugs |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Landing Page | [Frontend/index.html](file:///d:/Git-OBMS/OBMS/Frontend/index.html) & [pages/index.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/index.html) | Public | Mission info, feature cards, emergency CTA, dynamic Auth->Dashboard navbar swap via `main.js`. No forms. | None | Hardcoded hero urgency badges (`O- Critical`, `B- High Demand`), hardcoded stats (`12,450+` donors, `180+` banks, `4,820` units, `28,900+` donations), hotline `1800-626-7256`, dead `#` footer/social links. | Stats are never fetched from backend; duplicate file between root and `pages/`. |
| Login | [pages/login.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/login.html) | Public | Email/password login form, password visibility toggle, "Remember me" checkbox, Quick Test Profile autofill buttons. | `POST /api/auth/login` via `OBMS_API.login` | Autofill sets `TestPass@123` for `donor@obms.org`, `recipient@obms.org`, `admin@obms.org`; fallback role inference if response lacks `user`. | "Remember me" checkbox (`#rememberMe`) is never read by JS; `returnUrl` query param set by `requireAuth` is ignored after login; no `STAFF` autofill or handling; inline `@media` inside `style=""` attribute on line 41 is invalid HTML/CSS. |
| Register | [pages/register.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/register.html) | Public | Role selector (`DONOR`/`RECIPIENT`), personal details, blood group grid, address, password strength meter, consent checkbox. | `POST /api/auth/register` via `OBMS_API.register` | Blood group defaults to `A+` even for `RECIPIENT`. | Client requires min 8-char password while backend allows 6; sends `bloodGroup` even for `RECIPIENT`; no age `>=18` check despite error message `"date of birth (18+)"`; ignores `STAFF`/`BLOOD_BANK`/`HOSPITAL`. |
| Forgot Password | [pages/forgot-password.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/forgot-password.html) | Public | Email input form for password recovery link. | `POST /api/auth/forgot-password` | Hardcoded success message regardless of whether account exists or email was sent. | Backend never dispatches an actual email and has no reset-token confirmation page/endpoint. |
| Dashboard | [pages/dashboard.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/dashboard.html) + [dashboard.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/dashboard.js) | Any authenticated user (`requireAuth()`) | 4 KPI cards, Recent Activity table with search filter, static Profile modal, quick links. | `GET /api/blood-requests`, `GET /api/donations`, `GET /api/blood/inventory` | Hardcoded sidebar badges (`3` pending, `2` notifications), fake notification toast strings, static modal fields (`Rahul Sharma`, `O+`, `VERIFIED`). | **Bug:** Uses `user` endpoints on `dashboard.html` without `PUT /api/users/profile` edit; `activities` array is not sorted by date; XSS risk via unescaped `item.activity` and deprecated `escape()` in `onclick`; sidebar exposes all role portals regardless of role. |
| Donor Portal | [pages/donor.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/donor.html) + [donor.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/donor.js) | `DONOR`, `ADMIN` | Donor stats, last/next eligible dates, donation history table, quick donation modal. | `GET /api/donations`, `GET /api/donors/eligibility`, `POST /api/donations` | Hardcoded Registry ID `NDR-2026-9912`, hardcoded `Eligible Donor` badge, hardcoded blood bank `<option>` names in modal (not loaded from API!). | **Bugs:** Modal sends bank *name* rather than ID (backend tries name lookup); `donor.js` uses `donations[0]` even if `SCHEDULED`/`CANCELLED`; `downloadCertificate()` is a fake toast; `getDonorProfile()` is never called; `POST /api/donations` crashes on backend (`chosenDonorId` bug). |
| Recipient Portal | [pages/recipient.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/recipient.html) + [recipient.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/recipient.js) | `RECIPIENT`, `ADMIN` | Stock availability glance, active requests table, request history table. | `GET /api/blood-requests`, `GET /api/blood/inventory` | `trackLiveStatus()` displays hardcoded `"ETA: 45 mins"`; `downloadInvoice()` is a fake toast. | **Bugs:** Filters history by `status === 'COMPLETED'`, whereas backend sets `'FULFILLED'`, so fulfilled requests vanish; `renderUrgencyBadge` mislabels backend `'CRITICAL'`/`'HIGH'` as `'NORMAL'`; doesn't call `getRecipientRequests()`. |
| Blood Request | [pages/blood-request.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/blood-request.html) | `RECIPIENT`, `ADMIN`, `STAFF`, `HOSPITAL` | Requisition form with urgency, blood group, component, units (1–10), hospital, location, date, notes, doctor verification checkbox. | `POST /api/blood-requests` | Fallback tracking ID `'REQ-8099'` if missing. | **Bugs:** `bankId` URL param from `blood-banks.html` is **ignored** (not sent in payload!); `#reqDoctorVerified` checkbox is checked by default and not validated in JS; component `'Cryoprecipitate'` is silently normalized to `'Whole Blood'` by backend. |
| Donation & Booking | [pages/donation.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/donation.html) + [donation.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/donation.js) | **Unprotected!** (No `requireAuth()` call) | Self-screening eligibility calculator (age/weight/health), donation booking form, personal history table. | `GET /api/donations`, `GET /api/blood-banks`, `POST /api/donations` | Hardcoded "Upcoming Donation" panel (`Central Red Cross Blood Bank`, `Friday, October 16, 2026 • 10:30 AM`). | **Bugs:** Missing `requireAuth()`, so unauthenticated users hit 401; calls `/api/donations` instead of `/api/appointments` for booking; backend crashes on `POST /api/donations`; `form.reset()` clears default date without restoring `tomorrow` value. |
| Blood Inventory | [pages/inventory.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/inventory.html) + [inventory.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/inventory.js) | Public / Any | 8 blood group summary cards, search + group/component/status filters, detail table with "Request" CTA. | `GET /api/blood/inventory` | Client-side mock data in `api.js` when `?mock=true`. | **Bugs:** Filter dropdowns use `Packed Red Cells`, `Fresh Frozen Plasma`, `Cryoprecipitate` and `LOW` / `OUT OF STOCK`, which do not match backend values (`Red Blood Cells`, `Plasma`, `AVAILABLE`, `USED`, `EXPIRED`); no CRUD UI for `STAFF`/`ADMIN`; no Logout link in sidebar. |
| Blood Banks | [pages/blood-banks.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/blood-banks.html) + [blood-bank.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/blood-bank.js) | Public / Any | Search & city filter, blood bank cards, detail modal, "Request Blood" deep link. | `GET /api/blood-banks` | Client-side mock data in `api.js` when `?mock=true`. | No blood bank creation/editing UI for `ADMIN`/`STAFF`; no Logout link in sidebar; XSS risk if bank fields contain HTML. |
| Admin Console | [pages/admin.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/admin.html) + [admin.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/admin.js) | `ADMIN` | 8 KPI cards, Chart.js bar chart, recent requests (approve/reject), recent donations, registered users (top 5 each). | `GET /api/admin/stats`, `GET /api/blood-requests`, `PUT /api/blood-requests/:id`, `GET /api/donations`, `GET /api/admin/users`, `GET /api/blood/inventory` | Hardcoded `"System Healthy"` badge, hardcoded `"Super Admin • Root"` footer, fake `showToast` for Reports and Settings links. | **Bugs:** `initInventoryChart()` does not destroy previous Chart instance on Refresh/Approve/Reject (causes Chart.js canvas-in-use error); tables show only `.slice(0, 5)` with no pagination or search; no user management actions, no donation completion UI, no inventory CRUD UI, no `STAFF` portal access. |

---

## 5. Backend Investigation

### 5.1 Entry Point & Architecture
- **Entry Point:** [Backend/src/app.js](file:///d:/Git-OBMS/OBMS/Backend/src/app.js) configures Express, CORS, JSON/URL-encoded body parsers (`1mb` limit), `/api/health`, 11 route modules, `notFoundHandler`, `errorHandler`, and starts `app.listen(PORT)` when run directly (`require.main === module`).
- **Pattern:** Layered architecture (`Routes -> Validators -> Auth/Role Middleware -> Controllers -> Services -> Firebase/MockFirestore`).
- **Models:** No ORM/ODM model classes exist; documents are plain JS objects constructed inline inside services/controllers.
- **Validation:** `express-validator` schemas exist only in 4 files ([authValidator.js](file:///d:/Git-OBMS/OBMS/Backend/src/validators/authValidator.js), [bloodRequestValidator.js](file:///d:/Git-OBMS/OBMS/Backend/src/validators/bloodRequestValidator.js), [donationValidator.js](file:///d:/Git-OBMS/OBMS/Backend/src/validators/donationValidator.js), [donorValidator.js](file:///d:/Git-OBMS/OBMS/Backend/src/validators/donorValidator.js)), enforced by [validationMiddleware.js](file:///d:/Git-OBMS/OBMS/Backend/src/middleware/validationMiddleware.js). **7 of 11 route modules have zero `express-validator` schemas.**
- **Error Handling & Logging:** Centralized in [errorMiddleware.js](file:///d:/Git-OBMS/OBMS/Backend/src/middleware/errorMiddleware.js) using `console.error` for `statusCode >= 500` (includes stack traces in `development` response `errors` array) and `console.warn`/`console.info` elsewhere. No structured logger (`winston`/`pino`) or request logging (`morgan`).

### 5.2 Complete API Inventory

| Method | Endpoint | Purpose | Auth | Authorized Roles | Request Inputs | Response Structure | Implementation Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Health & Firestore status | No | Public | None | `{ success, message, services: { firestore } }` | Implemented (reports `'connected (in-memory)'` when unconfigured) |
| `POST` | `/api/auth/register` | Register user (+ donor doc) | No | Public | `name`/`fullName`, `email`, `phone`, `password`, `role`*, `bloodGroup`, `dateOfBirth`, `gender`, `address`/`city`/`state`/`pincode` | `201` `{ success, message, data: { token, user } }` | Implemented (security flaw: allows self-assigning `ADMIN`/`STAFF`) |
| `POST` | `/api/auth/login` | Email/password login | No | Public | `email`, `password` | `200` `{ success, message, data: { token, user } }` | Implemented (reads `passwordHash` from Firestore, supports `alternativePasswordHashes`) |
| `POST` | `/api/auth/forgot-password` | Password reset request | No | Public | `email` | `200` `{ success, message, data: { email, message } }` | **Incomplete/Simulated** (no email sent; no validation middleware) |
| `POST` | `/api/auth/logout` | Stateless logout ack | No | Public | None | `200` `{ success, message, data: { loggedOut: true } }` | **Simulated** (does not revoke JWT/session) |
| `GET` | `/api/auth/profile` | Current user profile | Yes | Any | Bearer token | `200` `{ success, message, data: user }` | Implemented |
| `GET` | `/api/users/profile` | Current user profile | Yes | Any | Bearer token | `200` `{ success, message, data: user }` | Implemented |
| `PUT` | `/api/users/profile` | Update user profile | Yes | Any | `name`, `phone`, `address`, `dateOfBirth`, `gender`, `profileImageUrl` (blocks `role`) | `200` `{ success, message, data: user }` | Implemented (no validator middleware; unused by UI) |
| `GET` | `/api/donors/profile` | Get donor + user profile | Yes | `DONOR`, `ADMIN` | Bearer token | `200` `{ success, message, data: donorProfile }` | Implemented (unused by UI) |
| `PUT` | `/api/donors/profile` | Update/upsert donor profile | Yes | `DONOR`, `ADMIN` | `name`, `phone`, `blood_group`/`bloodGroup`, `weightKg`, `medicalNotes`, `preferredBloodBankId`, `gender`, `date_of_birth`, `address` | `200` `{ success, message, data: donorProfile }` | Implemented (partial validation; unused by UI) |
| `GET` | `/api/donors/donations` | Donor's own donations | Yes | `DONOR`, `ADMIN`, `BLOOD_BANK` | Bearer token | `200` `{ success, message, data: [...] }` | Implemented (unused by UI) |
| `GET` | `/api/donors/eligibility` | 90-day interval check | Yes | `DONOR`, `ADMIN`, `BLOOD_BANK` | Bearer token | `200` `{ success, message, data: { isEligible, nextEligibleDate, ... } }` | Implemented (only checks date interval, not clinical rules) |
| `GET` | `/api/recipients/profile` | Recipient profile | Yes | `RECIPIENT`, `ADMIN` | Bearer token | `200` `{ success, message, data: profile }` | Implemented (unused by UI) |
| `PUT` | `/api/recipients/profile` | Update recipient profile | Yes | `RECIPIENT`, `ADMIN` | `name`, `phone`, `dateOfBirth`, `gender`, `address`/`city`/`state`/`pincode` | `200` `{ success, message, data: profile }` | Implemented (no validator; unused by UI) |
| `GET` | `/api/recipients/requests` | Recipient's blood requests | Yes | `RECIPIENT`, `ADMIN`, `BLOOD_BANK`, `HOSPITAL` | Bearer token | `200` `{ success, message, data: [...] }` | Implemented (unused by UI) |
| `GET` | `/api/blood-banks` | List blood banks + units | No | Public | Query: `city`, `state`, `status`, `search` | `200` `{ success, message, data: [...] }` | Implemented |
| `GET` | `/api/blood-banks/:id` | Single blood bank + units | No | Public | Param: `id` | `200` `{ success, message, data: bank }` | Implemented |
| `POST` | `/api/blood-banks` | Create blood bank | Yes | `ADMIN`, `STAFF`, `BLOOD_BANK` | `name`, `city`/`address`, `contactNumber`/`phone`, `state`, `email`, `operatingStatus`, `operatingHours` | `201` `{ success, message, data: bank }` | Implemented (unused by UI) |
| `PUT` | `/api/blood-banks/:id` | Update blood bank | Yes | `ADMIN`, `STAFF`, `BLOOD_BANK` | Param `id`; updatable bank fields | `200` `{ success, message, data: bank }` | Implemented (unused by UI) |
| `GET` | `/api/blood/inventory` | List inventory batches | No | Public | Query: `bloodGroup`, `component`, `bloodBankId`, `excludeExpired`, `status` | `200` `{ success, message, data: [...] }` | Implemented |
| `GET` | `/api/blood/inventory/:bloodGroup` | Inventory by blood group | No | Public | Param: `bloodGroup` | `200` `{ success, message, data: [...] }` | Implemented |
| `POST` | `/api/blood/inventory` | Add inventory batch | Yes | `ADMIN`, `STAFF`, `BLOOD_BANK` | `bloodGroup`, `quantity`/`units_available`, `bloodBankId`, `componentType`, `collectedDate`, `expiryDate`, `status` | `201` `{ success, message, data: item }` | Implemented (unused by UI) |
| `PUT` | `/api/blood/inventory/:id` | Update inventory batch | Yes | `ADMIN`, `STAFF`, `BLOOD_BANK` | Param `id`; `quantity`, `bloodGroup`, `componentType`, `bloodBankId`, `expiryDate`, `status` | `200` `{ success, message, data: item }` | Implemented (unused by UI) |
| `DELETE` | `/api/blood/inventory/:id` | Delete inventory batch | Yes | `ADMIN`, `STAFF`, `BLOOD_BANK` | Param: `id` | `200` `{ success, message }` | Implemented (unused by UI) |
| `POST` | `/api/donations` | Register/complete donation | Yes | `DONOR`, `ADMIN`, `STAFF`, `BLOOD_BANK` | `blood_bank_id`/`bloodBankId`, `blood_group`, `units`/`quantity`, `donation_date`, `component`, `status`, `notes` | `201` `{ success, message, data: donation }` | **BROKEN at runtime** (`ReferenceError: chosenDonorId is not defined` at [donationService.js:176](file:///d:/Git-OBMS/OBMS/Backend/src/services/donationService.js#L176)) |
| `GET` | `/api/donations` | List donations | Yes | Any authenticated (`DONOR` filtered to own) | Query: `donorId`, `bloodBankId`, `status` | `200` `{ success, message, data: [...] }` | Implemented (privacy leak: `RECIPIENT` can view all donors' PII) |
| `GET` | `/api/donations/:id` | Donation detail | Yes | Any authenticated (`DONOR` ownership checked) | Param: `id` | `200` `{ success, message, data: donation }` | Implemented (privacy leak: `RECIPIENT` can view any donor's donation) |
| `PUT` | `/api/donations/:id` | Update / complete donation | Yes | `ADMIN`, `STAFF`, `BLOOD_BANK` | Param `id`; `status`/`donationStatus`, `units`, `notes`, `bloodBankId`, `bloodGroup`, `componentType` | `200` `{ success, message, data: donation }` | Implemented (`COMPLETED` triggers inventory transaction; unused by UI) |
| `POST` | `/api/appointments` | Book appointment | Yes | **Any authenticated** (no `requireRole`) | `bloodBankId`, `appointmentDate`, `appointmentTime`, `notes`, `donorId` (if non-DONOR) | `201` `{ success, message, data: appt }` | Implemented (no validator; unused by UI) |
| `GET` | `/api/appointments` | List appointments | Yes | **Any authenticated** (`DONOR` filtered to own) | Query: `donorId`, `bloodBankId`, `status` | `200` `{ success, message, data: [...] }` | Implemented (privacy leak for `RECIPIENT`; unused by UI) |
| `GET` | `/api/appointments/:id` | Appointment detail | Yes | **Any authenticated** (`DONOR` ownership checked) | Param: `id` | `200` `{ success, message, data: appt }` | Implemented (unused by UI) |
| `PUT` | `/api/appointments/:id` | Update appointment | Yes | **Any authenticated** (`DONOR` ownership checked) | Param `id`; `appointmentStatus`/`status`, `appointmentDate`, `appointmentTime`, `notes` | `200` `{ success, message, data: appt }` | Implemented (unused by UI) |
| `DELETE` | `/api/appointments/:id` | Cancel appointment | Yes | **Any authenticated** (`DONOR` ownership checked) | Param: `id` | `200` `{ success, message, data: appt }` | Implemented (unused by UI) |
| `POST` | `/api/blood-requests` | Create blood request | Yes | `RECIPIENT`, `ADMIN`, `STAFF`, `HOSPITAL`, `BLOOD_BANK` | `blood_group`/`bloodGroup`, `units_required`/`units`, `hospital`, `required_date`, `component`, `location`, `urgency`, `notes` | `201` `{ success, message, data: request }` | Implemented |
| `GET` | `/api/blood-requests` | List blood requests | Yes | Any authenticated (`RECIPIENT` filtered to own) | Query: `requesterId`, `bloodGroup`, `bloodBankId`, `status`, `urgency` | `200` `{ success, message, data: [...] }` | Implemented (privacy leak: `DONOR` can view all recipient requests) |
| `GET` | `/api/blood-requests/:id` | Blood request detail | Yes | Any authenticated (`RECIPIENT` ownership checked) | Param: `id` | `200` `{ success, message, data: request }` | Implemented (privacy leak: `DONOR` can view any request) |
| `PUT` | `/api/blood-requests/:id` | Update / approve / fulfill request | Yes | `ADMIN`, `STAFF`, `BLOOD_BANK`, `HOSPITAL`, `RECIPIENT` | Param `id`; `status`, `units_required`, `urgency`, `notes` | `200` `{ success, message, data: request }` (`409` on low stock) | Implemented (IDOR flaw: `RECIPIENT` can reject/cancel/edit others' requests) |
| `DELETE` | `/api/blood-requests/:id` | Delete blood request | Yes | Any authenticated (`ADMIN` or owner) | Param: `id` | `200` `{ success, message }` | Implemented (unused by UI; hard-deletes audit target) |
| `GET` | `/api/notifications` | Get user notifications | Yes | Any authenticated | Bearer token | `200` `{ success, message, data: [...] }` | Implemented (unused by UI) |
| `PUT` | `/api/notifications/:id/read` | Mark notification read | Yes | Any authenticated (owner check) | Param: `id` | `200` `{ success, message, data: { id, read: true } }` | Implemented (unused by UI) |
| `GET` | `/api/admin/dashboard` & `/api/admin/stats` | System KPI counts | Yes | `ADMIN` | Bearer token | `200` `{ success, message, data: stats }` | Implemented |
| `GET` | `/api/admin/users` | List all users (+ bloodGroup) | Yes | `ADMIN` | Query: `role`, `search` | `200` `{ success, message, data: [...] }` | Implemented |
| `GET` | `/api/admin/donations` | All donations oversight | Yes | `ADMIN` | Same as `GET /api/donations` | `200` `{ success, message, data: [...] }` | Implemented (unused by UI) |
| `GET` | `/api/admin/blood-requests` | All blood requests oversight | Yes | `ADMIN` | Same as `GET /api/blood-requests` | `200` `{ success, message, data: [...] }` | Implemented (unused by UI) |
| `GET` | `/api/admin/inventory` | All inventory oversight | Yes | `ADMIN` | Same as `GET /api/blood/inventory` | `200` `{ success, message, data: [...] }` | Implemented (unused by UI) |

---

## 6. Database Investigation

### 6.1 Actual Implementation vs Intended Design
- **Intended Architecture:** Google Cloud Firestore (`obms-d42fd`), accessed exclusively by the Node.js Backend via `firebase-admin` SDK (`Frontend` never imports Firebase Client SDK and communicates solely via REST API).
- **Current Working-Tree Reality:** Because `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY` are empty in `Backend/.env`, [Backend/src/config/firebase.js](file:///d:/Git-OBMS/OBMS/Backend/src/config/firebase.js#L131-L137) initializes [mockFirestore.js](file:///d:/Git-OBMS/OBMS/Backend/src/config/mockFirestore.js) — an in-memory `Map`-backed Firestore emulator with pre-seeded data that resets on every server restart.
- **Legacy MySQL Leftovers:** `mysql2` in `Backend/package.json`, `DB_*` in `Backend/.env.example`, and `Backend/src/config/database.js` are unused remnants of an earlier MySQL design.

### 6.2 Collections, Fields, Relationships & Indexes
[Database/firestore-schema.md](file:///d:/Git-OBMS/OBMS/Database/firestore-schema.md) defines **7** collections, while the Backend actively reads/writes **9** collections (`notifications` and `auditLogs` are undocumented in `Database/`):

1. **`users`** (Doc ID: Auth UID or `usr_*`): `userId`, `name`, `email`, `phone`, `role`, `dateOfBirth`, `gender`, `address`, `profileImageUrl`, `isActive`, `isVerified`, `createdAt`, `updatedAt` — **plus `passwordHash` written by `authService.js`** (and `alternativePasswordHashes`, `bloodGroup`, `blood_group` in `mockFirestore.js`).
2. **`donors`** (Doc ID: `userId`): `donorId`, `userId`, `bloodGroup`, `weightKg`, `isEligible`, `medicalNotes`, `lastDonationDate`, `totalDonations`, `preferredBloodBankId`, `isActive`, `createdAt`, `updatedAt`.
3. **`bloodBanks`** (Auto-ID): `bankId`, `name`, `address`, `city`, `state`, `contactNumber`, `email`, `operatingStatus`, `operatingHours`, `isActive`, `createdAt`, `updatedAt`.
4. **`bloodInventory`** (Auto-ID): `inventoryId`, `bloodBankId`, `bloodGroup`, `componentType`, `quantity`, `donationId`, `collectedDate`, `expiryDate`, `status`, `createdAt`, `updatedAt`.
5. **`bloodRequests`** (Auto-ID): `requestId`, `requesterId`, `bloodGroup`, `componentType`, `requiredQuantity`, `bloodBankId`, `urgency`, `requestReason`, `requestStatus`, `fulfilledByInventoryIds`, `requestedAt`, `approvedAt`, `fulfilledAt`, `createdAt`, `updatedAt` — **plus `hospital` and `location` written by `bloodRequestService.js`**.
6. **`donations`** (Auto-ID): `donationId`, `donorId`, `bloodBankId`, `bloodGroup`, `componentType`, `quantity`, `donationDate`, `donationStatus`, `appointmentId`, `screeningNotes`, `createdAt`, `updatedAt`.
7. **`appointments`** (Auto-ID): `appointmentId`, `donorId`, `bloodBankId`, `appointmentDate`, `appointmentTime`, `appointmentStatus`, `notes`, `createdAt`, `updatedAt`.
8. **`notifications`** *(missing from `Database/`)*: `notificationId`, `userId`, `title`, `message`, `type`, `read`, `createdAt`, `updatedAt`.
9. **`auditLogs`** *(missing from `Database/`)*: `logId`, `userId`, `action`, `entity`, `entityId`, `metadata`, `timestamp`, `createdAt`.

- **Constraints:** Firestore enforces no foreign keys or uniqueness constraints; backend checks `email` uniqueness via `.where('email', '==', ...)` (vulnerable to race conditions on concurrent registrations) and does **not** verify referenced `bloodBankId`, `donorId`, or `appointmentId` existence before writing.
- **Indexes ([Database/firestore.indexes.json](file:///d:/Git-OBMS/OBMS/Database/firestore.indexes.json)):** 11 composite indexes defined. Missing composite index for `bloodInventory` on `(bloodGroup, componentType, status)` (+ `bloodBankId`) used in `bloodRequestService.js:312-319` **[INFERRED: will fail with Firestore `FAILED_PRECONDITION` in live Firestore if `componentType` filter is combined with `bloodGroup` and `status` without an index]**.
- **Security Rules ([Database/firestore.rules](file:///d:/Git-OBMS/OBMS/Database/firestore.rules)):** Default-deny catch-all exists, **but** `/donors/{donorId}` grants `read, write: if isSignedIn()` to *any* signed-in user across *all* donors, and `/bloodBanks/{bloodBankId}` grants `create, update, delete: if isSignedIn()` to *any* signed-in user. No RBAC rules (`ADMIN`, `STAFF`) exist, contradicting [Database/README.md](file:///d:/Git-OBMS/OBMS/Database/README.md#L13).
- **Seed Data:** [Backend/scripts/seed.js](file:///d:/Git-OBMS/OBMS/Backend/scripts/seed.js) is idempotent (only seeds if empty, never stores `passwordHash` in Firestore, creates Auth users only if `FIREBASE_CLIENT_EMAIL` is set). By contrast, [mockFirestore.js](file:///d:/Git-OBMS/OBMS/Backend/src/config/mockFirestore.js#L529-L725) auto-seeds 3 banks, 3 users (with `passwordHash` + `alternativePasswordHashes`), 1 donor, 8 inventory batches, 1 request, and 1 donation on startup.

### 6.3 Schema Inconsistencies
1. `mockFirestore.js` donation seed `don-201` ([lines 713-724](file:///d:/Git-OBMS/OBMS/Backend/src/config/mockFirestore.js#L713-L724)) uses `units` and `status` instead of `quantity` and `donationStatus`, and omits `componentType`.
2. `mockFirestore.js` inventory seeds `inv-2` and `inv-6` use `'Packed Red Blood Cells'` and `'Fresh Frozen Plasma'` instead of schema's `'Red Blood Cells'` and `'Plasma'`.
3. `mockFirestore.js` `usr_donor_1` includes `bloodGroup`/`blood_group` on `users` document, unlike `firestore-schema.md`.
4. `authService.js` stores `passwordHash` in Firestore `users` and allows `dateOfBirth: null` / `gender: null`, violating `firestore-schema.md` (`Required: Yes`, no `passwordHash`).
5. `bloodRequestService.js` writes `hospital` and `location`, which are absent from `firestore-schema.md`.

---

## 7. Authentication and Authorization

| Mechanism | Implementation Status | Details & Gaps |
| :--- | :--- | :--- |
| **Registration** | Implemented (Flawed) | `POST /api/auth/register` hashes password with `bcrypt` (10 rounds), writes `users` (+ `donors` if `DONOR`), optionally calls `auth.createUser` (errors silently swallowed). **Critical flaw:** Allows public callers to pass `role: 'ADMIN'` or `'STAFF'`. |
| **Login** | Implemented | `POST /api/auth/login` verifies `bcrypt` against Firestore `passwordHash` (and `alternativePasswordHashes`). Issues HS256 JWT. Does **not** check `userData.isActive === false`! |
| **Logout** | Simulated | Frontend clears `localStorage` (`obms_token`, `obms_user`). Backend `POST /api/auth/logout` does nothing to invalidate tokens (no blacklist/tokenVersion). |
| **Password Management** | Incomplete / Simulated | `POST /api/auth/forgot-password` calls `auth.generatePasswordResetLink()` only when live creds exist, then discards the generated link without emailing it. No reset-password or change-password endpoint exists. |
| **Session / Token Management** | Implemented (Weak Dev Fallback) | Dual verification in `authMiddleware.js` (Firebase ID token -> fallback HS256 JWT). `jwt.js` defaults to `'obms_dev_insecure_jwt_secret_key_change_me_in_production'` if `JWT_SECRET` is missing outside `NODE_ENV=production`. |
| **RBAC & Protected Routes** | Partial / Inconsistent | `requireRole` enforces roles on `admin`, `donor`, `recipient`, `bloodBanks` write, `inventory` write, `donations` POST/PUT, `bloodRequests` POST/PUT. **Missing `requireRole`** on all `appointments` routes, `GET /donations`, `GET /blood-requests`, `DELETE /blood-requests`. Frontend `requireAuth` checks `localStorage` presence and role (client-side only; bypassed on `donation.html`). |
| **Account Verification** | Missing | `users.isVerified` is set to `false` on registration and never checked or updated anywhere. |

---

## 8. Functional Module Investigation

1. **Donor Management:** *Partially implemented.* Backend provides `/api/donors/*` (profile, donations, 90-day eligibility interval). Frontend `donor.html` renders stats/history and a quick modal, **but** never calls `getDonorProfile()`, hardcodes bank names in the modal, and `POST /api/donations` crashes due to `chosenDonorId` `ReferenceError`.
2. **Blood Donation Camps:** *Missing.* Zero routes, services, collections, or UI pages exist.
3. **Medical Screening:** *Mock/Superficial only.* `donation.html` has a client-side JS calculator checking `age >= 18 && age <= 65 && weight >= 45 && healthy`. Backend stores free-text `medicalNotes` and `screeningNotes` without validation, vitals, TTI infectious disease test results, or medical officer approval gates.
4. **Blood Inventory Management:** *Backend implemented (unverified in live DB); Frontend read-only & mismatched.* Backend supports full CRUD and auto-expiry status (`EXPIRED`, `USED`, `AVAILABLE`, `RESERVED`, `DISCARDED`). Frontend `inventory.html` is read-only and uses incompatible filter labels (`LOW`, `OUT OF STOCK`, `Packed Red Cells`, `Cryoprecipitate`).
5. **Blood Request Management:** *Partially integrated with major status/IDOR bugs.* Frontend `blood-request.html` submits `POST /api/blood-requests` (ignoring `bankId` URL param). Admin can approve/reject via `admin.html`, triggering atomic FEFO deduction in `bloodRequestService.js`. Recipient history breaks because frontend filters for `'COMPLETED'` instead of `'FULFILLED'`, and `renderUrgencyBadge` drops `'CRITICAL'`/`'HIGH'` to `'NORMAL'`.
6. **Appointments:** *Backend-only (unused by Frontend).* Full CRUD exists at `/api/appointments`, but `Frontend` has zero API wrappers or UI integration; `donation.html` displays a hardcoded upcoming appointment instead.
7. **Administration & Reporting:** *Partially implemented.* `admin.html` loads KPIs, a Chart.js bar chart, and top-5 tables. Missing: chart instance cleanup on refresh, pagination/filtering, user activation/deactivation/role moderation, inventory/blood-bank CRUD UI, donation completion UI, and real PDF/CSV reports (Reports/Settings links only trigger toasts).
8. **Notifications:** *Backend-only (unused by Frontend).* `bloodRequestService.js` writes notifications and `/api/notifications` exposes read/mark-read endpoints, but Frontend never calls them and shows hardcoded toast messages on `dashboard.html`.
9. **Audit Logging:** *Backend-only (partial).* `auditService.js` records blood request create/approve/fulfill/reject/cancel events, but no other modules log actions and no API/UI exists to inspect `auditLogs`.

---

## 9. Mock Data Investigation

| File & Line(s) | Purpose | Activation Mechanism | Affects Normal Execution? | Restricted to Testing? | Real Integration Required |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [Backend/src/config/mockFirestore.js](file:///d:/Git-OBMS/OBMS/Backend/src/config/mockFirestore.js#L1-L735) (lines 529–725 seed data) | Full in-memory Firestore emulator with pre-seeded banks, users (`TestPass@123`, `Admin@123`, `Donor@123`, `Recipient@123`, `Password123`), donor, inventory, request, donation | Automatic when Firebase credentials are missing/placeholder in [firebase.js](file:///d:/Git-OBMS/OBMS/Backend/src/config/firebase.js#L131-L137) | **Yes** — currently the active database in `Backend/.env` | **No** — active in normal backend `npm start` | Configure real Firebase Admin service account & disable mock fallback in production |
| [Frontend/assets/js/api.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/api.js#L310-L468) | Client-side mock REST API responses for all portals | `?mock=true`, `window.OBMS_USE_MOCK = true`, or HTTP 503 with `'Firebase database credentials'` | Only when explicitly enabled | Intended for standalone UI demo | Keep strictly dev-only or remove for production builds |
| [Frontend/pages/login.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/login.html#L126-L161) | Quick Test Profile autofill buttons (`TestPass@123`) | Always visible in Login UI | **Yes** — exposed to all users | **No** | Remove from production login page |
| [Frontend/index.html](file:///d:/Git-OBMS/OBMS/Frontend/index.html#L97-L140) & [pages/index.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/index.html#L97-L140) | Hardcoded hero urgency badges & national stats (`12,450+`, `180+`, `4,820`, `28,900+`) | Always displayed | **Yes** | **No** | Fetch public aggregated stats from backend API |
| [Frontend/pages/dashboard.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/dashboard.html#L77,L117,L122,L148-L149,L171,L318-L324) | Hardcoded sidebar badges (`3`, `2`), notification toasts, default `Rahul Sharma` / `VERIFIED` text | Always displayed (user name overwritten only if logged in) | **Yes** | **No** | Wire `/api/notifications`, `/api/users/profile`, real pending counts |
| [Frontend/pages/donor.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/donor.html#L131-L134,L164,L176,L212-L215) & [donor.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/donor.js#L125-L130) | Hardcoded `NDR-2026-9912`, `Eligible Donor`, modal bank list, fake certificate download toast | Always displayed | **Yes** | **No** | Load banks from `/api/blood-banks`; real PDF certificate generation |
| [Frontend/pages/donation.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/donation.html#L234-L243) | Hardcoded upcoming appointment (`Central Red Cross Blood Bank`, `Oct 16, 2026`) | Always displayed | **Yes** | **No** | Integrate `/api/appointments` |
| [Frontend/assets/js/recipient.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/recipient.js#L164-L170) | Fake tracking toast (`ETA: 45 mins`) & receipt download toast | Clicking Track or Receipt | **Yes** | **No** | Real dispatch tracking & PDF receipt generation |
| [Frontend/pages/admin.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/admin.html#L94-L101,L115-L116,L132) | Fake Reports/Settings toasts, hardcoded `"Super Admin • Root"` and `"System Healthy"` | Always displayed | **Yes** | **No** | Implement real reporting, system health check, user profile display |

---

## 10. Existing Uncommitted Changes

| File | Git Status | Summary of Changes & Purpose | Dependencies & Potential Risks | Recommendation |
| :--- | :--- | :--- | :--- | :--- |
| [Backend/src/config/firebase.js](file:///d:/Git-OBMS/OBMS/Backend/src/config/firebase.js) | Modified | Adds `isPlaceholderCredential()`, instantiates `createMockFirestore()` when unconfigured, returns `true` / `'connected (in-memory)'` from health checks. | Depends on `mockFirestore.js`. **High Risk:** Silently activates volatile in-memory mock DB even in `NODE_ENV=production` if credentials are missing; masks misconfigured deployments. | **Revise:** Disallow `mockFirestore` when `NODE_ENV === 'production'` (fail fast) and report `'mock (in-memory)'` distinctly in `/api/health`. |
| [Backend/src/config/mockFirestore.js](file:///d:/Git-OBMS/OBMS/Backend/src/config/mockFirestore.js) | Untracked | 735-line in-memory Firestore emulator + pre-seeded dataset with multiple password hashes per test user. | Depends on `bcrypt`, `crypto`, `firebase-admin/firestore`. **Risks:** `MockTransaction` has no rollback or isolation; does not enforce Firestore composite indexes; seeds schema-divergent `don-201` and `inv-2`/`inv-6` records. | **Revise:** Restrict strictly to `test` / explicit local dev flag, fix seed schemas to match `firestore-schema.md`, and remove `alternativePasswordHashes`. |
| [Backend/src/services/authService.js](file:///d:/Git-OBMS/OBMS/Backend/src/services/authService.js) | Modified | Gates `auth.createUser` and `auth.generatePasswordResetLink` on `hasConfiguredCredentials()`, adds `alternativePasswordHashes` comparison loop in `loginUser`. | Depends on `firebase.js`. **Risks:** Embeds test-only multi-password backdoor logic into production auth service; silently swallows Firebase Auth creation errors. | **Revise:** Remove `alternativePasswordHashes` loop; keep `hasConfiguredCredentials()` guard but surface real Firebase Auth failures instead of swallowing them. |
| [Backend/tests/auth.test.js](file:///d:/Git-OBMS/OBMS/Backend/tests/auth.test.js) | Modified | Adds 2 tests (`POST /api/auth/register` for `suresh.raina@example.com`, `POST /api/auth/login` for `donor@obms.org` / `TestPass@123`). | Tightly coupled to `mockFirestore.js` pre-seeded data. **Risk:** Will fail or mutate live Firestore if run with live credentials; non-idempotent on repeated runs against persistent DB. | **Revise:** Isolate test setup/teardown or mock DB explicitly for tests rather than relying on global in-memory seed state. |
| [Frontend/assets/js/api.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/api.js) | Modified | Falls back to `handleMockFallback` on HTTP `503` when error mentions `'Firebase database credentials'` and `USE_MOCK_FALLBACK` is enabled. | Low risk since `USE_MOCK_FALLBACK` defaults to `false` unless `?mock=true`. | **Retain (with caution)** or remove once backend never serves mock fallback implicitly. |
| [README.md](file:///d:/Git-OBMS/OBMS/README.md) | Modified | Updates "Offline & Local Development" note to document automatic in-memory Firestore mode. | Documentation only; overstates production readiness (`READY TO SUBMIT`, `42 passed` without noting mock mode). | **Revise:** Clarify local mock vs live Firestore behavior and avoid overstating production readiness. |

---

## 11. Testing Investigation

- **Test Framework & Configuration:** Node.js native test runner (`node --test tests/**/*.test.js`) + `supertest` (`^7.3.0`). No coverage threshold or `c8`/`nyc` configuration exists. `Frontend/package.json` `test` script is a placeholder `console.log` (`exit(0)`).
- **Existing Test Suites (44 test cases counted by inspection across 6 files, vs `42` claimed in [README.md](file:///d:/Git-OBMS/OBMS/README.md#L230) — *note: 2 new tests were added in uncommitted `auth.test.js`*):**
  - [Backend/tests/auditFixes.test.js](file:///d:/Git-OBMS/OBMS/Backend/tests/auditFixes.test.js) (7 tests): `VALID_ROLES` check, invalid role 400, health check, JWT round-trip, 401/403 guards.
  - [Backend/tests/auth.test.js](file:///d:/Git-OBMS/OBMS/Backend/tests/auth.test.js) (12 tests): Health check, register validation, login validation, profile 401s, JWT utility, admin 403, plus 2 uncommitted register/login tests against `mockFirestore`.
  - [Backend/tests/bloodRequest.test.js](file:///d:/Git-OBMS/OBMS/Backend/tests/bloodRequest.test.js) (6 tests): Validation error checks for `POST /api/blood-requests` and `POST /api/donations`.
  - [Backend/tests/donor.test.js](file:///d:/Git-OBMS/OBMS/Backend/tests/donor.test.js) (5 tests): Donor profile 401/403, invalid blood group/DOB 400, pure JS 90-day math check (does not call `checkDonorEligibility()`!).
  - [Backend/tests/firebaseIntegration.test.js](file:///d:/Git-OBMS/OBMS/Backend/tests/firebaseIntegration.test.js) (8 tests): Admin SDK init check, health check, blood bank 400/403, appointments 401/400, notifications 401, admin dashboard 403.
  - [Backend/tests/inventory.test.js](file:///d:/Git-OBMS/OBMS/Backend/tests/inventory.test.js) (6 tests): Unit tests for `computeInventoryStatus`, `normalizeComponentType`, negative units 400, unauthorized 403.
- **Execution Status:** **UNVERIFIED in this audit** (tests were not executed per strict audit rules).
- **Critical Missing Test Scenarios:**
  - Zero frontend unit tests or E2E browser tests (Playwright/Cypress).
  - Zero tests for `POST /api/donations` success path (which is why the `chosenDonorId` `ReferenceError` went undetected!).
  - Zero tests for `PUT /api/donations/:id` (`COMPLETED` atomic inventory creation + donor stats increment + duplicate retry guard).
  - Zero tests for `PUT /api/blood-requests/:id` (`APPROVED`/`FULFILLED` FEFO deduction, multi-batch deduction, 409 conflict, IDOR rejection).
  - Zero tests against real Cloud Firestore or Firebase Local Emulator Suite.
  - Zero tests for `/api/users/*`, `/api/recipients/*`, `/api/notifications/*`, `/api/admin/users`, `/api/admin/stats` success paths.

---

## 12. Security and Privacy Audit

| Category | Severity | Verified Finding | File / Location |
| :--- | :--- | :--- | :--- |
| **Role Escalation via Public Registration** | **Critical** | `POST /api/auth/register` accepts `role` from request body (`ADMIN`, `STAFF`, `BLOOD_BANK`, `HOSPITAL`, `DONOR`, `RECIPIENT`). Any unauthenticated attacker can register an `ADMIN` account. | [authValidator.js#L4,L40-L44](file:///d:/Git-OBMS/OBMS/Backend/src/validators/authValidator.js#L4), [authService.js#L45](file:///d:/Git-OBMS/OBMS/Backend/src/services/authService.js#L45) |
| **Insecure Direct Object Reference (IDOR) & PII Leaks** | **Critical** | `GET /api/blood-requests` & `/:id` only restrict `RECIPIENT` (allowing `DONOR` to read all patient hospital/contact details). `GET /api/donations` & `/:id` only restrict `DONOR` (allowing `RECIPIENT` to read all donor PII & `screeningNotes`). `GET /api/appointments` only restricts `DONOR`. `PUT /api/blood-requests/:id` allows any `RECIPIENT` to cancel/reject/edit *another* recipient's blood request! | [bloodRequestController.js#L37,L57,L80](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/bloodRequestController.js#L37), [donationController.js#L37,L57](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/donationController.js#L37), [appointmentController.js#L36](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/appointmentController.js#L36) |
| **Broken Firestore Security Rules** | **High** | `/donors/{donorId}` allows any signed-in Firebase user to read & overwrite *any* donor's medical notes/profile; `/bloodBanks/{id}` allows any signed-in user to create/update/delete blood banks; no role checks exist. | [Database/firestore.rules#L52-L71](file:///d:/Git-OBMS/OBMS/Database/firestore.rules#L52-L71) |
| **Hardcoded JWT Fallback & Stateless Logout** | **High** | `jwt.js` uses a hardcoded secret outside `production`; `logout` does not revoke JWTs; `loginUser` does not block deactivated accounts (`isActive === false`). | [jwt.js#L9](file:///d:/Git-OBMS/OBMS/Backend/src/utils/jwt.js#L9), [authService.js#L170-L246](file:///d:/Git-OBMS/OBMS/Backend/src/services/authService.js#L170-L246) |
| **Unvalidated Endpoints & Mass Assignment** | **High** | 7 of 11 route modules lack `express-validator`. `updateDonorProfile` allows donors to overwrite their own `medicalNotes` and omits validation on camelCase fields (`bloodGroup`, `weightKg`, `dateOfBirth`). | [donorController.js#L63-L120](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/donorController.js#L63-L120), [appointmentRoutes.js](file:///d:/Git-OBMS/OBMS/Backend/src/routes/appointmentRoutes.js) |
| **No Rate Limiting or Security Headers** | **Medium** | Despite `README.md` claiming `"Rate Protection"`, no rate-limiter (`express-rate-limit`) or `helmet` middleware is installed. Brute-force attacks against `/api/auth/login` and `/api/auth/register` are unrestricted. | [Backend/package.json](file:///d:/Git-OBMS/OBMS/Backend/package.json), [Backend/src/app.js](file:///d:/Git-OBMS/OBMS/Backend/src/app.js) |
| **DOM XSS Risks & Weak Client Token Storage** | **Medium** | JWTs are stored in `localStorage` (accessible to JS). Multiple frontend renderers inject API strings directly into `.innerHTML` without escaping (`admin.js`, `dashboard.js`, `donor.js`, `recipient.js`, `blood-bank.js`, `inventory.js`). | [auth.js#L45](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/auth.js#L45), [dashboard.js#L95-L99](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/dashboard.js#L95-L99) |
| **Production Mock Fallback Risk** | **High** | Uncommitted `firebase.js` falls back to `mockFirestore` in all environments (including `production`) whenever credentials are missing/placeholder, risking silent data loss. | [firebase.js#L131-L137](file:///d:/Git-OBMS/OBMS/Backend/src/config/firebase.js#L131-L137) |
| **Exposed Credentials Check** | **Low (Clean)** | No live service account private keys or API secrets were found in Git-tracked files or `Backend/.env` (`FIREBASE_CLIENT_EMAIL` & `FIREBASE_PRIVATE_KEY` are empty; `JWT_SECRET` is set locally in git-ignored `.env`). However, test passwords (`TestPass@123`, `Admin@123`, `Donor@123`, `Recipient@123`, `Password123`) are hardcoded in `login.html`, `seed.js`, and `mockFirestore.js`. | [login.html#L159](file:///d:/Git-OBMS/OBMS/Frontend/pages/login.html#L159), [mockFirestore.js#L533-L537](file:///d:/Git-OBMS/OBMS/Backend/src/config/mockFirestore.js#L533-L537) |
| **CORS & Error Logging** | **Low/Medium** | CORS dev mode allows `origin === 'null'` and any `localhost`/`127.0.0.1` port; production allows only a single `FRONTEND_URL`. Stack traces are returned in HTTP 500 JSON responses when `NODE_ENV=development`. | [app.js#L28-L43](file:///d:/Git-OBMS/OBMS/Backend/src/app.js#L28-L43), [errorMiddleware.js#L94](file:///d:/Git-OBMS/OBMS/Backend/src/middleware/errorMiddleware.js#L94) |

---

## 13. Real-World Readiness Assessment

**Verdict: NOT READY for real-world clinical or production use.** Beyond software bugs, critical medical, operational, and compliance gaps exist:
1. **Unverified Blood Inventory & Missing Lab/TTI Quarantine Gate:** Donations marked `COMPLETED` immediately enter `bloodInventory` with `status: 'AVAILABLE'`. There is no quarantine state, infectious disease screening (HIV, Hepatitis B/C, Syphilis, Malaria) sign-off, blood typing confirmation, or cross-matching workflow before units are issued.
2. **Self-Reported Medical Screening Only:** Eligibility is limited to a client-side age/weight/checkbox widget and a 90-day date check. Donors can edit their own `medicalNotes` and `bloodGroup` via API. No authorized clinician vitals (hemoglobin, blood pressure, deferral codes) or temporary/permanent deferral enforcement exists.
3. **Unverified Request & Hospital Authenticity:** Anyone can register as a `RECIPIENT` (or `HOSPITAL`!) without license, physician order, or ID verification, and submit `EMERGENCY` blood requests.
4. **Data Integrity & Concurrency Risks:** Inventory deduction queries (`where(...).get()`) in `bloodRequestService.js:321` run *before* `transaction.get` on individual docs, while `completeDonationTransaction` checks duplicate `donationId` outside `transaction.get` (`donationService.js:250`). Inventory state transitions on request cancellation/rejection after approval do not restore reserved/deducted units.
5. **Incomplete Audit Trail & Compliance:** `auditLogs` only capture blood request actions—not logins, role changes, donor deferrals, inventory additions/deletions/discards, or donation completions. No donor informed-consent versioning, data retention/deletion policy, or HIPAA/regional health-data privacy controls exist.
6. **Volatile / Unbacked Persistence:** Current local setup runs entirely in volatile RAM (`mockFirestore.js`), and live Firebase connectivity is unverified.

---

## 14. Application Execution Guide (Windows — Reference Only)

> **Note:** Per strict audit instructions, none of these commands were executed during this investigation.

- **Prerequisites:** Node.js `v18+` (local machine has `v24.12.0`), npm `v8+` (local `11.6.2`), modern browser, and (for live DB mode) Firebase service account credentials for project `obms-d42fd`.
- **Required Environment Variable Names (`Backend/.env`):**
  - Server: `PORT` (default `5000`), `NODE_ENV` (`development` | `production`), `FRONTEND_URL` (e.g., `http://localhost:3000` or `http://localhost:5500`)
  - Auth & Business Rules: `JWT_SECRET`, `JWT_EXPIRES_IN` (`1d`), `DONOR_ELIGIBILITY_DAYS` (`90`)
  - Firebase (live mode): `FIREBASE_PROJECT_ID`, plus one of: (`FIREBASE_CLIENT_EMAIL` & `FIREBASE_PRIVATE_KEY`), `FIREBASE_SERVICE_ACCOUNT_PATH` / `GOOGLE_APPLICATION_CREDENTIALS`, `FIREBASE_SERVICE_ACCOUNT_KEY`, or `Backend/serviceAccountKey.json`
  - Optional Emulators: `FIRESTORE_EMULATOR_HOST`, `FIREBASE_AUTH_EMULATOR_HOST`
- **Current Mode:** **Local In-Memory Mock Mode** (`FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY` are empty in `Backend/.env`). Live Cloud Firestore mode requires valid service account credentials.
- **Backend Startup Commands (from `Backend/`):**
  - `npm start` (`node src/app.js`) or `npm run dev` (`nodemon src/app.js`) — runs on **port `5000`**.
  - Seed (live Firestore only): `npm run seed` (`node scripts/seed.js`).
- **Frontend Startup Commands (from `Frontend/`):**
  - `npm start` (`npx -y serve . -p 3000`) — runs on **port `3000`** (ensure `FRONTEND_URL` matches if `NODE_ENV=production`, or use port `5500` via Python `python -m http.server 5500`).
- **Test Commands (from `Backend/`):**
  - `npm test` (`node --test tests/**/*.test.js`).
- **Known Startup / Runtime Blockers:**
  1. `Backend/src/services/donationService.js:176` throws `ReferenceError: chosenDonorId is not defined` on `POST /api/donations`.
  2. `Backend/.env` has `FRONTEND_URL` set to a 21-char URL (default `http://localhost:5500`), while `Frontend/package.json` serves on port `3000` (allowed in dev CORS, blocked if switched to `NODE_ENV=production`).
  3. In live Firestore mode without deploying `Database/firestore.indexes.json` (plus missing `componentType` index), composite queries will fail with `FAILED_PRECONDITION`.

---

## 15. Feature Completion Matrix

| Module | Feature | Frontend Status | Backend Status | Database Integration | Testing Status | Issues | Priority |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Auth** | Registration | Implemented (unverified) | Implemented (flawed) | Mock-based (in-memory) / Unverified live | Automated tests exist (unverified run) | Allows self-assigning `ADMIN`/`STAFF`; password length mismatch (8 vs 6); stores `passwordHash` in Firestore | **P0** |
| **Auth** | Login & Session | Implemented (unverified) | Implemented (unverified) | Mock-based (in-memory) / Unverified live | Automated tests exist (unverified run) | Hardcoded quick-fill test creds in `login.html`; `isActive` not checked; weak dev JWT fallback; `alternativePasswordHashes` backdoor | **P0** |
| **Auth** | Forgot / Reset Password | Mock/Incomplete | Simulated | None / Firebase Auth only | Missing | No email sent; generated reset link discarded; no reset confirmation flow | **P1** |
| **Auth** | Logout & Token Revocation | Implemented (client clear) | Simulated | None | Missing | Stateless JWTs remain valid until expiry after logout | **P1** |
| **Users** | User Profile View & Edit | Partially implemented (read-only modal) | Implemented (unverified) | Mock-based / Unverified live | Missing | Static hardcoded modal text on `dashboard.html`; `PUT /api/users/profile` unvalidated and unused | **P2** |
| **Donors** | Donor Profile & Eligibility | Partially implemented | Implemented (unverified) | Mock-based / Unverified live | Partial unit/RBAC tests | `donor.html` uses hardcoded bank list; `getDonorProfile()` unused; donor can edit `medicalNotes`; eligibility is 90-day math only | **P1** |
| **Donations** | Schedule / Create Donation | Implemented (broken) | **Broken** (`ReferenceError`) | Mock-based / Unverified live | Validation-only tests (no success test!) | `chosenDonorId` undefined crashes `POST /api/donations`; `donation.html` lacks `requireAuth()` | **P0** |
| **Donations** | Complete Donation & Certificates | Mock-based (toast only) | Implemented (unverified) | Mock-based (transaction) / Unverified live | Missing | No UI for staff to mark `COMPLETED`; certificate download is fake toast; non-transactional duplicate check | **P1** |
| **Appointments** | Appointment Booking & Management | Missing (hardcoded card) | Implemented (unverified) | Mock-based / Unverified live | Basic 401/400 tests only | No Frontend integration; no `requireRole`; privacy leak for `RECIPIENT`; no validator | **P1** |
| **Medical Screening** | Clinical Screening & TTI Testing | Mock-based (self-check) | Missing | Missing | Missing | No vitals, TTI lab gates, quarantine status, or clinician sign-off | **P0** |
| **Blood Camps** | Donation Camp Management | Missing | Missing | Missing | Missing | Not implemented anywhere | **P2** |
| **Inventory** | Public Stock Search & View | Implemented (buggy filters) | Implemented (unverified) | Mock-based / Unverified live | Unit + 400/403 tests | Component/status filter mismatch (`Packed Red Cells`, `LOW`, `OUT OF STOCK`); `mockFirestore` seed mismatches | **P1** |
| **Inventory** | Staff Inventory CRUD | Missing | Implemented (unverified) | Mock-based / Unverified live | Basic 400/403 tests | No Frontend UI to add/update/discard batches | **P1** |
| **Blood Banks** | Directory & Management | Directory implemented; CRUD missing | Implemented (unverified) | Mock-based / Unverified live | Basic 400/403 tests | `bloodBanks` rules allow any signed-in user to write; no UI for `ADMIN`/`STAFF` CRUD | **P1** |
| **Blood Requests** | Create & Track Requests | Implemented (buggy history) | Implemented (unverified) | Mock-based / Unverified live | Validation-only tests | History hides `FULFILLED` requests; urgency badge drops `CRITICAL`/`HIGH`; `bankId` param ignored; `DONOR` can read all requests | **P0** |
| **Blood Requests** | Approval & FEFO Allocation | Implemented (admin actions) | Implemented (unverified) | Mock-based (transaction) / Unverified live | Missing | `RECIPIENT` can `PUT` other users' requests (IDOR); no unit restoration on post-approval cancel; missing composite index | **P0** |
| **Admin** | Dashboard, Charts & Moderation | Partially implemented | Implemented (unverified) | Mock-based / Unverified live | 401/403 tests only | Chart.js canvas crash on refresh; 5-row slice; no user/inventory/donation actions; fake Reports/Settings toasts | **P1** |
| **Notifications** | In-App Notifications | Mock-based (fake toasts) | Implemented (unverified) | Mock-based / Undocumented collection | 401 test only | Frontend never calls `/api/notifications`; missing from `Database/` schema & rules | **P2** |
| **Audit & Governance** | Audit Logs | Missing | Partially implemented | Mock-based / Undocumented collection | Missing | Only blood requests logged; no viewer API/UI; missing from `Database/` schema & rules | **P1** |

---

## 16. Preliminary Recommendations

### 16.1 Critical Blockers & High-Priority Bugs
1. **Fix `POST /api/donations` Runtime Crash:** Define `chosenDonorId` in [donationService.js:134-176](file:///d:/Git-OBMS/OBMS/Backend/src/services/donationService.js#L134-L176).
2. **Close Privilege Escalation on Registration:** Restrict `POST /api/auth/register` to `DONOR` and `RECIPIENT` only; require `ADMIN` provisioning for `ADMIN`/`STAFF`/`BLOOD_BANK`/`HOSPITAL` accounts.
3. **Fix Cross-Role IDOR & PII Leaks:** Enforce ownership and role restrictions on `GET/PUT /api/blood-requests`, `GET /api/donations`, and `GET/PUT/DELETE /api/appointments`.
4. **Fix Request Status/Urgency & Inventory Filter Mismatches:** Align `FULFILLED` vs `COMPLETED`, `CRITICAL`/`HIGH` vs `EMERGENCY`/`URGENT`, and inventory component/status enums across `Frontend`, `Backend`, and `Database`.
5. **Prevent Production Mock Fallback:** Fail fast in `firebase.js` when `NODE_ENV === 'production'` and credentials are absent.
6. **Add `requireAuth()` to `donation.html` & Fix `admin.html` Chart Refresh Crash:** Destroy existing Chart.js instance before re-rendering.

### 16.2 Architectural & Security Hardening
- Choose **one authoritative auth architecture** (either Firebase Auth Client SDK + ID Tokens without `passwordHash` in Firestore, OR server-issued JWTs with proper refresh/revocation, `isActive` checks, and real SMTP password reset).
- Rewrite [Database/firestore.rules](file:///d:/Git-OBMS/OBMS/Database/firestore.rules) to lock down all 9 collections (explicitly deny client reads/writes to PII/medical/audit collections if all access goes through the Backend Admin SDK, or implement strict UID + custom-claim RBAC).
- Add `helmet`, `express-rate-limit` (especially on `/api/auth/*`), `express-validator` on all 11 route modules, HTML escaping on Frontend DOM rendering, and remove `Quick Test Profiles` / `alternativePasswordHashes` outside dev/test.
- Remove legacy MySQL remnants (`mysql2`, `database.js`, MySQL env vars & error handlers) and duplicate `Frontend/index.html` vs `Frontend/pages/index.html`.
- Implement real clinical workflows (quarantine/TTI lab clearance before inventory becomes `AVAILABLE`, clinician-only deferral/screening updates, hospital/requester verification, full audit logging).

### 16.3 Recommended Development Sequence
1. **Phase 1 — Security & Stability Triage:** Fix `chosenDonorId` crash, lock registration roles, fix IDORs, fix `firebase.js` production guard, remove `alternativePasswordHashes`, add `express-rate-limit` + `helmet`, and deploy strict `firestore.rules`.
2. **Phase 2 — Data & Contract Alignment:** Unify enums/schemas across `Database/firestore-schema.md`, `Backend`, `mockFirestore.js`, and `Frontend`; add missing Firestore composite indexes; clean up legacy MySQL files.
3. **Phase 3 — Core Clinical & Workflow Completion:** Wire `/api/appointments`, `/api/notifications`, `/api/users/profile`, and admin CRUD panels; introduce blood unit quarantine/TTI lab verification and real email/password-reset flows.
4. **Phase 4 — Verification & Testing:** Build isolated unit + Firestore Emulator integration tests (covering FEFO transactions, donation completion, RBAC/IDORs) and Playwright E2E tests before any real-world pilot.

### 16.4 Questions Requiring Clarification from the Project Owner
1. **Authentication Direction:** Should OBMS standardize on **Firebase Authentication** (eliminating `passwordHash` from Firestore `users`) or **Backend-managed JWT + bcrypt** (with Firebase used solely for Firestore storage)?
2. **User Roles Canonical Set:** Which exact roles should exist in production (`ADMIN`, `STAFF`, `DONOR`, `RECIPIENT`, `BLOOD_BANK`, `HOSPITAL`), and how should `STAFF` / `BLOOD_BANK` / `HOSPITAL` accounts be onboarded and verified?
3. **Clinical Workflow Scope:** Will the platform manage **post-donation laboratory TTI testing & quarantine** before units become `AVAILABLE`, or only track pre-tested inventory at licensed blood banks?
4. **Target Hosting & Deployment:** Where is the Express backend intended to be hosted (e.g., Cloud Run, Firebase Functions, Render/Railway), and is Firebase Hosting intended for `Frontend/`?
5. **Uncommitted Changes Disposition:** Should the uncommitted `mockFirestore.js` and `firebase.js` fallback remain as a strict local-development-only mode (behind an explicit env flag like `USE_MOCK_FIRESTORE=true`)?
6. **External Services:** What email/SMS providers (e.g., Nodemailer/SMTP, SendGrid, Twilio) are approved for password resets, account verification, and emergency alerts?
