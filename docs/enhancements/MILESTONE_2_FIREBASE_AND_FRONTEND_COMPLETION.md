# OBMS — Milestone 2: Real Firebase Integration, Authentication, Frontend Completion & E2E Verification Report

**Project:** Online Blood Donation Management System (OBMS)  
**Repository Branch:** `enhancement/obms-v2` (`main` untouched; uncommitted working state preserved)  
**Firebase Project ID:** `obms-d42fd` (Cloud Firestore `asia-south2`, Spark plan)  
**Date:** 2026-12-02  

> **Clinical & Operational Disclaimer:**  
> This software has **not** undergone clinical validation, medical regulatory certification, or production load/penetration testing. It is **not** approved or ready for unattended emergency blood supply dispatch. All blood donor eligibility screening, TTI laboratory clearance, cross-matching, and emergency dispatch decisions must be executed and verified by authorized, licensed blood bank and clinical personnel.

---

## 1. Executive Summary

Milestone 2 completed the end-to-end technical integration across the Node.js/Express backend (`Backend/`), Cloud Firestore configuration (`Database/`, `Backend/src/config/firebase.js`), hybrid JWT + Firebase Auth verification readiness, and all public and role-scoped frontend portals (`Frontend/`), including creating the missing **Blood Bank & Staff Operations Portal** (`Frontend/pages/staff.html`, `Frontend/assets/js/staff.js`) and upgrading the **Admin Governance Console** (`Frontend/pages/admin.html`, `Frontend/assets/js/admin.js`).

All mock/hardcoded statistics, fabricated test profile autofill buttons, and silent `localStorage`/mock fallbacks have been removed. The automated verification baseline after final edits is:
- **Backend Unit & API Security Suites (`cd Backend; npm test`):** **67 passed, 0 failed, 0 skipped** across 8 suites (including 5 new Milestone 2 security & API regressions).
- **Headless Edge Chromium Full-Stack Browser E2E Suite (`cd Backend; node --test tests/e2e/obmsBrowserE2E.mjs`):** **5 passed, 0 failed, 0 skipped** across Public Landing/Directory/Inventory, Registration/Login/Donor Appointments, Recipient Request + XSS Check, Staff Quarantine Screening Release, and Admin Governance + Audit Logs.
- **Live Cloud Firestore Write Safety:** **0 mutations** were performed on `obms-d42fd`; live `DB_MODE=cloud` execution in automated tests is strictly blocked (`ALLOW_LIVE_FIREBASE_TESTS` bypass removed).

---

## 2. Milestone 1 Verification & Security Regression Findings

Milestone 1 security controls were verified and hardened in Milestone 2:
1. **Strict Test Isolation (`Backend/src/config/firebase.js`):** Removed the `ALLOW_LIVE_FIREBASE_TESTS` override inside `isTestEnvironment()` so `node --test` and `NODE_ENV=test` strictly throw if `DB_MODE=cloud` is requested. Production refuses `DB_MODE=mock` and fails closed (`503`) if Firebase credentials are absent.
2. **Quarantine Bypass Closure (`Backend/src/services/inventoryService.js`, `Backend/src/controllers/inventoryController.js`):**
   - `POST /api/blood/inventory` forces `QUARANTINE` unless all three conditions hold simultaneously: `!donationId`, `screeningPassed === true`, and `ttiStatus === 'NEGATIVE'`.
   - `PUT /api/blood/inventory/:id` rejects transitions from `QUARANTINE` or `PENDING_SCREENING` to `AVAILABLE` unless `screeningPassed === true` and `ttiStatus === 'NEGATIVE'`.
   - Fixed a Milestone 2 regression discovered by automated tests in `releaseQuarantinedInventory()`: it previously omitted `ttiStatus: 'NEGATIVE'` when delegating to `updateInventory()`, causing `400` failures; now forwards `ttiStatus: 'NEGATIVE'` and persists `ttiStatus` and `screeningNotes`.
   - Persisted optional `batchNumber` on inventory creation (`inventoryController.createInventory` -> `inventoryService.addInventory` -> `formatInventory`).
3. **Public Inventory & Staff Cross-Bank Isolation (`Backend/src/routes/inventoryRoutes.js`, `Backend/src/controllers/inventoryController.js`, `Backend/src/controllers/recipientController.js`):**
   - Attached `optionalAuthMiddleware` to `GET /api/blood/inventory` and `GET /api/blood/inventory/:bloodGroup`. Unauthenticated and non-operator callers (`DONOR`, `RECIPIENT`, `HOSPITAL`) are strictly forced to `publicOnly: true`, excluding `QUARANTINE`, `PENDING_SCREENING`, `DISCARDED`, `EXPIRED` batches and any stock belonging to unverified (`isVerified !== true`) or inactive blood banks.
   - `STAFF` and `BLOOD_BANK` callers are scoped to `req.user.bloodBankId` across inventory, appointments, donations, blood requests (`GET /api/blood-requests` and `GET /api/recipients/requests`).
4. **Appointment Lifecycle Alignment (`Backend/src/services/appointmentService.js`, `Frontend/assets/js/donor.js`, `Frontend/assets/js/donation.js`):**
   - Added `SCHEDULED` alongside `BOOKED` and `CONFIRMED` in `ALLOWED_APPOINTMENT_TRANSITIONS` and frontend cancel-action guards so both booking statuses remain cancellable.

---

## 3. Cloud Firestore (`obms-d42fd`) Read-Only Verification & Schema Compatibility

Read-only inspection of `obms-d42fd` via the authenticated Firebase MCP server verified:
- **Database Status:** Default Cloud Firestore database active in `asia-south2`; Spark (free) billing plan; `0` registered Web/Android/iOS apps (`firebase_list_apps`); Firebase Authentication not initialized (`HTTP 400 CONFIGURATION_NOT_FOUND`).
- **Existing Collections:** `users`, `donors`, `bloodBanks`, `bloodInventory`, `bloodRequests`, `donations`, `appointments`. Collections `notifications` and `auditLogs` do not yet exist in live `obms-d42fd` and will be created automatically on first backend write.
- **Observed Schema Differences (No PII Exposed):**
  1. `users`: Legacy documents lack `passwordHash`, `tokenVersion`, and `bloodBankId`, and use `address: { line1, city, state, postalCode }`, whereas newer documents use `address: { street, city, state, pincode }`.
  2. `bloodBanks`: Legacy sample documents lack `isVerified` (safely treated as `UNVERIFIED` until verified by an administrator), use `address: { line1, postalCode }`, and store `operatingHours: { open, close }`. Updated `bloodBankController.js` to accept and normalize both formats.
  3. `bloodInventory`: Legacy documents omit `screeningStatus`; `inventoryService.formatInventory()` treats missing `screeningStatus` on non-quarantined legacy records safely without crashing.
  4. `bloodRequests`: Legacy sample documents omit `hospital`, `location`, and `allocatedBatches`.

---

## 4. Authentication Architecture (Hybrid JWT + Firebase Auth Readiness)

- **Active Production/Local Default (`authProviderMode: "backend-jwt"`):**
  - `bcrypt` password hashing + HS256 JWT (`JWT_SECRET` required outside dev/test) + `tokenVersion` revocation incremented on `POST /api/auth/logout` and admin suspension (`PUT /api/admin/users/:id`).
  - Public `/api/auth/register` strictly restricts self-registration to `DONOR` and `RECIPIENT` (`403` for `ADMIN`, `STAFF`, `BLOOD_BANK`, `HOSPITAL`).
- **Firebase Auth Readiness (`authProviderMode: "firebase"` when enabled):**
  - `Backend/src/middleware/authMiddleware.js`: verifies Firebase ID tokens via Admin SDK `verifyIdToken()` when `FIREBASE_AUTH_ENABLED=true`, checks `tokenRevokedAt` / active status, and maps Firestore user records cleanly.
  - `Backend/src/controllers/authController.js`: `GET /api/auth/config` exposes non-secret public Firebase Web SDK configuration only when `FIREBASE_AUTH_ENABLED=true`; `POST /api/auth/firebase-sync` synchronizes verified Firebase Auth sign-ins with `users`/`donors` documents without allowing self-elevation to privileged roles.
  - `Frontend/assets/js/auth.js`: initializes the Firebase Web SDK compat adapter conditionally when `GET /api/auth/config` returns `firebaseAuthEnabled: true`, refreshes tokens via `getFreshToken()`, and safely signs out of both Firebase Auth and backend JWT revocation.
- **Operational Requirement:** Firebase Auth and Web App registration were **not** auto-enabled on `obms-d42fd` because human operator approval is required before modifying cloud project auth settings.

---

## 5. Secure Node.js Backend Connectivity & Operational Scripts

- **Recommended Authentication Strategy:**
  - Prefer Application Default Credentials (`GOOGLE_APPLICATION_CREDENTIALS` pointing to an out-of-repo credential file or managed runtime service identity) in production (`DB_MODE=cloud`, `FIREBASE_PROJECT_ID=obms-d42fd`).
  - Supported inline alternative: `FIREBASE_SERVICE_ACCOUNT_KEY` (JSON or base64, stored strictly in platform secret managers—never committed to Git).
- **Operational Scripts Added (`Backend/scripts/` — syntax verified via `node --check`, not run against live data):**
  1. `verifyCloudConnection.js`: Read-only verification across all 9 collections reporting document counts and field value *types* only (zero PII printed).
  2. `migrateFirestore.js`: Idempotent, non-destructive schema backfill (`users`, `bloodBanks`, `bloodInventory`, `bloodRequests`). **Defaults to `DRY-RUN`**; requires both `--apply` and `--confirm=obms-d42fd` to write, never deletes records, and documents `gcloud firestore export` backup steps before applying.
  3. `provisionAdmin.js`: Interactive / env-driven CLI bootstrapper requiring `--confirm-project=obms-d42fd` and a 10+ character password (zero hardcoded credentials).

---

## 6. Database Rules & Composite Indexes (`Database/`)

- `Database/firestore.rules` (updated Milestone 1, inspected Milestone 2): Strict default-deny security rules across all 9 collections enforcing owner/role/bloodBankId scoping, `isVerified` requirements, blocking client direct writes to audit/notification/verified status fields, and preventing unauthorized cross-tenant reads. **Not published to `obms-d42fd` yet** (awaits operator review and `firebase deploy --only firestore:rules`).
- `Database/firestore.indexes.json`: Defines **18 composite indexes** covering inventory, requests, donations, appointments, notifications, and audit logs. **Not published yet** (currently 11 composite indexes exist live on `obms-d42fd`).

---

## 7. Frontend Completion & Bug Fixes Summary

| File Path | Key Milestone 2 Updates |
|---|---|
| `Frontend/assets/js/api.js` | Environment-safe API base resolution (`window.OBMS_API_BASE_URL` -> `localhost:5000/api` on local hosts -> `/api` in production); removed fake `mockFallback`; 401 session-expired redirect; wrappers for all backend endpoints. |
| `Frontend/assets/js/config.example.js` | Template for configuring `window.OBMS_API_BASE_URL` when Firebase Hosting points to an external Node.js API host. |
| `Frontend/assets/js/auth.js` | Added `STAFF` role & `staff.html` routing, `returnUrl` preservation, token-revoking `logout()`, and conditional Firebase Web SDK adapter. |
| `Frontend/assets/js/main.js` | Added `escapeHtml()`, XSS-safe `showToast()`, role-scoped sidebar helper, `[data-obms-notifications]` hydration, and aligned status/urgency badges (`CRITICAL`, `HIGH`, `FULFILLED`, `QUARANTINE`, `VERIFIED`/`UNVERIFIED`). |
| `Frontend/index.html`, `Frontend/pages/index.html`, `Frontend/assets/js/landing.js` | Removed fabricated national metrics/claims; wired `GET /api/public/stats` displaying `Unavailable` when backend is unreachable. |
| `Frontend/pages/login.html`, `register.html`, `forgot-password.html` | Removed `Quick Test Profiles` & `TestPass@123`; attached submit listeners immediately (eliminating race condition with `/api/auth/config` fetch); added 18+ donor age check & honest password-reset messaging. |
| `Frontend/pages/donor.html`, `Frontend/assets/js/donor.js`, `donation.html`, `donation.js` | Connected donor profile, eligibility disclaimer, verified banks, `/api/appointments` booking & cancellation (`BOOKED`/`SCHEDULED`/`CONFIRMED`), donation history, and notifications. |
| `Frontend/pages/recipient.html`, `Frontend/assets/js/recipient.js`, `blood-request.html` | Fixed `FULFILLED` history filter, `CRITICAL`/`HIGH` urgency levels, `bankId` mapping, profile editing, request detail modal, `CANCELLED` transition, and XSS-safe rendering. |
| `Frontend/pages/inventory.html`, `inventory.js`, `blood-banks.html`, `blood-bank.js` | Aligned component & bank filters; strictly excluded quarantined, expired, and unverified-bank stock from public availability views; added `VERIFIED`/`UNVERIFIED` bank badges. |
| `Frontend/pages/staff.html`, `Frontend/assets/js/staff.js` | **New Portal:** Role-guarded (`STAFF`, `BLOOD_BANK`, `ADMIN`), verification/assignment alerts, appointment status actions, donation recording/completion, quarantined batch entry, controlled TTI screening-release modal with confirmation & disclaimer, blood request fulfillment, and notifications. |
| `Frontend/pages/admin.html`, `Frontend/assets/js/admin.js` | Replaced hardcoded `"Super Admin • Root"`, `"System Healthy"`, and fake toasts; fixed `/api/health` (`res.services.databaseMode`) + `/api/auth/config` health indicator; fixed Chart.js `destroy()` leak; added User Provisioning, User Moderation/Suspension, Blood Bank Registration & Verification, Request Oversight, Audit Logs (`GET /api/admin/audit-logs`), and Notifications. |

---

## 8. Feature Completion Matrix (7-Column Status)

| Feature / Workflow | Current Implementation Status | Backend & DB Persistence | Frontend Wiring | Automated Verification | Runtime Environment Tested | Remaining Gap / Blocker |
|---|---|---|---|---|---|---|
| **Public Registration, Login & Logout Revocation** | Complete (JWT active; Firebase Auth sync adapter ready) | `users`, `donors`, `auditLogs` via `authService.js` | `login.html`, `register.html`, `auth.js`, `api.js` | Backend unit/API tests + Browser E2E (Donor & Recipient register/login/logout) | `DB_MODE=mock` + Edge Headless Chromium | Live Firebase Auth requires operator enablement (`FIREBASE_AUTH_ENABLED`) + Web App registration; SMTP unconfigured for password reset emails |
| **Landing & Public Directory / Stock Views** | Complete (honest live aggregates; strict public safety filter) | `GET /api/public/stats`, `GET /api/blood-banks`, `GET /api/blood/inventory` | `index.html`, `landing.js`, `blood-banks.html`, `blood-bank.js`, `inventory.html`, `inventory.js` | `milestone2SecurityAndApi.test.js` + Browser E2E Test 1 | `DB_MODE=mock` + Edge Headless Chromium | Live Cloud Firestore verification awaiting operator credentials; existing live legacy bank lacks `isVerified: true` |
| **Donor Profile, Eligibility Info & Donation Appointments** | Complete | `donors`, `appointments`, `donations`, `notifications`, `auditLogs` | `donor.html`, `donor.js`, `donation.html`, `donation.js` | Backend RBAC/workflow suites + Browser E2E Test 2 | `DB_MODE=mock` + Edge Headless Chromium | Preliminary 90-day date eligibility check only; requires in-person clinical screening |
| **Recipient Requisitions, Tracking & Cancellation** | Complete | `bloodRequests`, `inventory`, `notifications`, `auditLogs` | `recipient.html`, `recipient.js`, `blood-request.html` | Backend IDOR/workflow suites + Browser E2E Test 3 (incl. XSS escaping test) | `DB_MODE=mock` + Edge Headless Chromium | Cross-bank matching/dispatch automation beyond manual staff approval/fulfillment not in MVP scope |
| **Staff Operations & Quarantine Screening Release Gate** | Complete | `inventoryService.js`, `donationService.js`, `appointmentService.js`, `bloodRequestService.js` | `staff.html`, `staff.js` | `milestone2SecurityAndApi.test.js` (quarantine bypass blocked) + Browser E2E Test 4 | `DB_MODE=mock` + Edge Headless Chromium | Requires admin-verified `STAFF` user provisioned with valid `bloodBankId` on live DB |
| **Admin Governance, Facility Verification, Chart & Audit Logs** | Complete | `adminController.js`, `bloodBankController.js`, `auditService.js` | `admin.html`, `admin.js` | `milestone2SecurityAndApi.test.js` + Browser E2E Test 5 | `DB_MODE=mock` + Edge Headless Chromium | First live Admin must be bootstrapped via `Backend/scripts/provisionAdmin.js` after live credentials setup |
| **Cloud Deployment, Rules & Indexes (`obms-d42fd`)** | Templates & rules prepared; **not deployed** | `Backend/Dockerfile`, `Backend/render.yaml`, `Database/firestore.rules`, `Database/firestore.indexes.json` | `Frontend/assets/js/config.example.js`, `firebase.json` | `node --check` on all 3 operational scripts | Local syntax + mock tests only | Awaiting human operator approval/deployment for backend host, Firebase Hosting, Rules/Indexes, and live migration |

---

## 9. Deployment Readiness & Spark vs Blaze Plan Architecture

### Prepared Deployment Artifacts (Not Deployed)
- `Backend/Dockerfile` & `Backend/.dockerignore`: Node 20 Alpine non-root container (`HEALTHCHECK` on `/api/health`).
- `Backend/render.yaml`: External Node.js deployment manifest configured for `DB_MODE=cloud`, `FIREBASE_PROJECT_ID=obms-d42fd`, `TRUST_PROXY=1`, secret placeholders (`JWT_SECRET`, `FRONTEND_URL`, `FIREBASE_SERVICE_ACCOUNT_KEY` / `GOOGLE_APPLICATION_CREDENTIALS`).
- `Frontend/assets/js/config.example.js` + `firebase.json`: Static Firebase Hosting (`Frontend/`).

### Cost & Architecture Options
- **Option A — Spark Plan (Zero Firebase Billing):** Deploy static `Frontend/` to Firebase Hosting (`obms-d42fd.web.app`), set `Frontend/assets/js/config.js` to point `window.OBMS_API_BASE_URL` to a free/low-cost Node.js host (Render / Railway / Fly.io), and configure `FRONTEND_URL=https://obms-d42fd.web.app` in backend CORS settings.
- **Option B — Blaze Plan (Single-Origin Google Cloud):** Host `Frontend/` on Firebase Hosting and container `Backend/Dockerfile` on Cloud Run (`asia-south2`), adding a `/api/**` Cloud Run rewrite in `firebase.json` so `/api` resolves same-origin without configuring CORS cross-origin headers.

---

## 10. Verification Run Ledger (Exact Post-Final-Edit Results)

1. **Backend Automated Test Suite:**
   - Command: `cd Backend; npm test` (`node --test tests/**/*.test.js`)
   - Result: **67 passed, 0 failed, 0 skipped** across **8 suites** (`4057.76ms`).
2. **Headless Browser E2E Test Suite:**
   - Command: `cd Backend; node --test tests/e2e/obmsBrowserE2E.mjs` (runs Microsoft Edge headless Chromium via CDP against isolated mock Express server + local static `Frontend/` server)
   - Result: **5 passed, 0 failed, 0 skipped** (`13643.82ms`), `0` uncaught browser runtime exceptions.
3. **Operational Script Syntax Validation:**
   - Commands: `node --check scripts/verifyCloudConnection.js`, `node --check scripts/migrateFirestore.js`, `node --check scripts/provisionAdmin.js`
   - Result: Exit code `0` for all three scripts.

---

## 11. Human Operator Pre-Deployment Checklist (Required Approvals)

Before switching from local `DB_MODE=mock` testing to live Cloud Firestore (`obms-d42fd`), the project owner/operator must explicitly execute/approve:
1. **Provide Backend Firebase Credentials:** Configure `GOOGLE_APPLICATION_CREDENTIALS` or `FIREBASE_SERVICE_ACCOUNT_KEY` + strong `JWT_SECRET` in the target runtime environment (never commit to Git).
2. **Verify Live Connectivity (Read-Only):** Run `cd Backend; node scripts/verifyCloudConnection.js` to confirm schema compatibility without modifying records.
3. **Export Firestore Backup:** Back up `obms-d42fd` prior to any schema changes (`gcloud firestore export ... --project=obms-d42fd`).
4. **Review & Apply Non-Destructive Schema Migration:** Run `node scripts/migrateFirestore.js` (dry-run), inspect planned counts, then run `node scripts/migrateFirestore.js --apply --confirm=obms-d42fd` if approved.
5. **Deploy Security Rules & Composite Indexes:** Review and run `firebase deploy --only firestore:rules,firestore:indexes --project obms-d42fd`.
6. **Bootstrap Initial Verified Admin & Verify Existing Blood Bank(s):** Run `node scripts/provisionAdmin.js --confirm-project=obms-d42fd`, log into `admin.html`, and verify legitimate blood bank facilities (`isVerified: true`) and staff accounts.
7. *(Optional)* **Enable Firebase Authentication & Web App:** Register Web App in Firebase Console if migrating from `backend-jwt` to Firebase Auth sign-in, enable Email/Password sign-in, and set `FIREBASE_AUTH_ENABLED=true` + Web SDK env vars.
8. **Deploy Backend + Firebase Hosting & Run Non-Destructive Smoke Tests:** Verify `GET /api/health` returns `databaseMode: "cloud"` and `firestore: "connected"`, then verify unauthenticated quarantine/PII protections manually.
