# OBMS — Milestone 1: Backend Stabilization, Firebase Integration Preparation and Security Enhancement

**Branch:** `enhancement/obms-v2` (uncommitted working tree; `main` untouched)  
**Target Firebase Project:** `obms-d42fd` (Cloud Firestore `asia-south2`; no live cloud resources, rules, indexes, or data were modified)  
**Date:** 2026-12-02  
**Baseline Report:** [OBMS_PROJECT_DISCOVERY_REPORT.md](file:///d:/Git-OBMS/OBMS/docs/audit/OBMS_PROJECT_DISCOVERY_REPORT.md)

---

## A. Executive Summary

Milestone 1 stabilized and security-hardened the OBMS Node.js/Express backend, prepared explicit database modes and production safeguards for Firebase Cloud Firestore (`obms-d42fd`), locked down local Firestore security rules, and expanded automated regression testing from **44** to **62** passing tests (0 failures, 0 skipped).

Key outcomes:
- **Eliminated critical security vulnerabilities:** Closed public `ADMIN`/`STAFF`/`BLOOD_BANK`/`HOSPITAL` self-registration privilege escalation, eliminated cross-role IDOR and PII leaks across blood requests, donations, donor profiles, and appointments, added blood-bank-scoped staff isolation, added zero-dependency rate limiting and security headers, and added `tokenVersion` session revocation on logout/suspension.
- **Fixed critical functional blockers:** Fixed the `chosenDonorId` `ReferenceError` crash on `POST /api/donations`, enforced a `QUARANTINE` / `PENDING_SCREENING` state for completed donations until explicitly cleared via `PUT /api/blood/inventory/:id/release`, enforced blood request/donation/appointment state machines, and added atomic inventory restoration when an `APPROVED` blood request is cancelled.
- **Hardened Firebase configuration:** Replaced silent mock fallback with explicit `mock`, `emulator`, and `cloud` modes (`DB_MODE`), strictly prohibiting `mock`/`emulator` in `NODE_ENV=production`, preventing accidental live `obms-d42fd` access during automated tests, and ensuring `/api/health` accurately reports `databaseMode` and returns HTTP `503` when cloud/emulator connectivity is unavailable.
- **Clinical & Deployment Caveat:** OBMS is **not** clinically validated or ready for emergency blood supply. Real medical screening protocols, TTI laboratory integration, blood bank credential verification, Firebase Auth activation, live Cloud Firestore testing, and frontend API alignment remain required before any controlled pilot.

---

## B. Files Created and Modified

### Newly Created Files (Milestone 1)
| File | Purpose |
| :--- | :--- |
| [Backend/src/middleware/rateLimitMiddleware.js](file:///d:/Git-OBMS/OBMS/Backend/src/middleware/rateLimitMiddleware.js) | Zero-dependency security headers (`securityHeaders`) and fixed-window rate limiters (`authRateLimiter`, `apiRateLimiter`) |
| [Backend/src/validators/inventoryValidator.js](file:///d:/Git-OBMS/OBMS/Backend/src/validators/inventoryValidator.js) | `express-validator` schemas for inventory creation, updates, and medical quarantine release |
| [Backend/src/validators/appointmentValidator.js](file:///d:/Git-OBMS/OBMS/Backend/src/validators/appointmentValidator.js) | `express-validator` schemas for appointment booking and status updates |
| [Backend/src/validators/bloodBankValidator.js](file:///d:/Git-OBMS/OBMS/Backend/src/validators/bloodBankValidator.js) | `express-validator` schemas for blood bank creation and updates |
| [Backend/tests/securityAndWorkflows.test.js](file:///d:/Git-OBMS/OBMS/Backend/tests/securityAndWorkflows.test.js) | 18 regression tests covering Firebase config guards, RBAC, IDORs, quarantine release, FEFO cancellation restoration, and privacy |
| [docs/enhancements/MILESTONE_1_BACKEND_STABILIZATION.md](file:///d:/Git-OBMS/OBMS/docs/enhancements/MILESTONE_1_BACKEND_STABILIZATION.md) | This Milestone 1 implementation report |

*(Pre-existing untracked file preserved: [Backend/src/config/mockFirestore.js](file:///d:/Git-OBMS/OBMS/Backend/src/config/mockFirestore.js), updated for schema alignment and rollback-safe `MockTransaction`.)*

### Modified Files (Milestone 1)
| File | Purpose of Changes |
| :--- | :--- |
| [Backend/.env.example](file:///d:/Git-OBMS/OBMS/Backend/.env.example) | Documented `DB_MODE` (`mock`/`emulator`/`cloud`), `FIREBASE_USE_ADC`, rate-limit tuning, and removed legacy MySQL placeholders |
| [Backend/src/config/firebase.js](file:///d:/Git-OBMS/OBMS/Backend/src/config/firebase.js) | Explicit database modes, production mock prohibition, project ID validation, test-mode live-DB block, accurate health status |
| [Backend/src/config/mockFirestore.js](file:///d:/Git-OBMS/OBMS/Backend/src/config/mockFirestore.js) | Removed `alternativePasswordHashes`, aligned `don-201`/`inv-2`/`inv-6` seed schemas, added `isVerified`/`tokenVersion`, buffered `MockTransaction` writes |
| [Backend/src/app.js](file:///d:/Git-OBMS/OBMS/Backend/src/app.js) | Added `securityHeaders`, `x-powered-by` disable, `apiRateLimiter`, accurate `/api/health` (`503` when unconfigured/disconnected), production startup fail-fast |
| [Backend/src/utils/jwt.js](file:///d:/Git-OBMS/OBMS/Backend/src/utils/jwt.js) | Removed hardcoded dev fallback secret (uses ephemeral CSPRNG secret in dev), enforced 32+ char non-placeholder `JWT_SECRET` in production, explicit HS256 |
| [Backend/src/middleware/authMiddleware.js](file:///d:/Git-OBMS/OBMS/Backend/src/middleware/authMiddleware.js) | Authoritative Firestore user lookup (`role`, `isActive`, `isVerified`, `bloodBankId`, `tokenVersion`), production rejection of missing user docs |
| [Backend/src/middleware/roleMiddleware.js](file:///d:/Git-OBMS/OBMS/Backend/src/middleware/roleMiddleware.js) | Canonical `ROLES`, `PUBLIC_REGISTER_ROLES`, `BLOOD_BANK_OPERATORS`, `isAuthorizedForBloodBank()`, and `requireVerifiedPrivilege` |
| [Backend/src/middleware/errorMiddleware.js](file:///d:/Git-OBMS/OBMS/Backend/src/middleware/errorMiddleware.js) | Masked 5xx error messages in production (`'Internal Server Error'`) and ensured stack traces are omitted outside `development` |
| [Backend/src/validators/authValidator.js](file:///d:/Git-OBMS/OBMS/Backend/src/validators/authValidator.js) | Added `PUBLIC_REGISTER_ROLES`, `forgotPasswordValidator`, and `dateOfBirth`/`gender` validation |
| [Backend/src/services/authService.js](file:///d:/Git-OBMS/OBMS/Backend/src/services/authService.js) | Restricted public registration to `DONOR`/`RECIPIENT`, removed `alternativePasswordHashes`, rejected inactive users, added `logoutUser` revocation, honest `501` forgot-password, `createUserAccount`, `sanitizeUserOutput` |
| [Backend/src/controllers/authController.js](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/authController.js) | Wired token revocation on `/logout` and updated registration/forgot-password handling |
| [Backend/src/routes/authRoutes.js](file:///d:/Git-OBMS/OBMS/Backend/src/routes/authRoutes.js) | Applied `authRateLimiter` and `forgotPasswordValidator` |
| [Backend/src/services/auditService.js](file:///d:/Git-OBMS/OBMS/Backend/src/services/auditService.js) | Added recursive `sanitizeMetadata` redaction (`password`, `token`, `secret`, `privateKey`, etc.) and `getAuditLogs` query helper |
| [Backend/src/services/inventoryService.js](file:///d:/Git-OBMS/OBMS/Backend/src/services/inventoryService.js) | Enforced `QUARANTINE`/`PENDING_SCREENING` isolation, medical screening release gate, blood bank existence/ownership checks, audit logging |
| [Backend/src/controllers/inventoryController.js](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/inventoryController.js) | Passed `req.user` for bank scoping and added `releaseInventory` handler |
| [Backend/src/routes/inventoryRoutes.js](file:///d:/Git-OBMS/OBMS/Backend/src/routes/inventoryRoutes.js) | Added `PUT /:id/release`, `requireVerifiedPrivilege`, and `inventoryValidator` middleware |
| [Backend/src/validators/donationValidator.js](file:///d:/Git-OBMS/OBMS/Backend/src/validators/donationValidator.js) | Added `COLLECTED`, `PENDING_SCREENING`, `DEFERRED` statuses and bounded units (`1..5`) |
| [Backend/src/services/donationService.js](file:///d:/Git-OBMS/OBMS/Backend/src/services/donationService.js) | Fixed undefined `chosenDonorId`, validated donor/bank existence, blocked duplicate `SCHEDULED` donations, quarantined completed donation inventory (`QUARANTINE`), enforced state transitions and bank scoping |
| [Backend/src/controllers/donationController.js](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/donationController.js) | Scoped `STAFF`/`BLOOD_BANK` queries/reads to `req.user.bloodBankId` |
| [Backend/src/routes/donationRoutes.js](file:///d:/Git-OBMS/OBMS/Backend/src/routes/donationRoutes.js) | Restricted `GET` endpoints to `[DONOR, ADMIN, STAFF, BLOOD_BANK]` (blocking `RECIPIENT`/`HOSPITAL`) and enforced `requireVerifiedPrivilege` |
| [Backend/src/validators/bloodRequestValidator.js](file:///d:/Git-OBMS/OBMS/Backend/src/validators/bloodRequestValidator.js) | Validated `urgency` on `POST`, bounded units (`1..50`), validated `bloodBankId` and `requestStatus` |
| [Backend/src/services/bloodRequestService.js](file:///d:/Git-OBMS/OBMS/Backend/src/services/bloodRequestService.js) | Validated `bloodBankId`, enforced state transitions, blocked requester IDORs, prevented duplicate/quarantined allocations, restored inventory on `APPROVED` -> `CANCELLED`, added `urgencyLabel` |
| [Backend/src/controllers/bloodRequestController.js](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/bloodRequestController.js) | Enforced `HOSPITAL` ownership and `STAFF`/`BLOOD_BANK` `bloodBankId` scoping |
| [Backend/src/routes/bloodRequestRoutes.js](file:///d:/Git-OBMS/OBMS/Backend/src/routes/bloodRequestRoutes.js) | Blocked `DONOR` from `GET` endpoints and enforced `requireVerifiedPrivilege` |
| [Backend/src/validators/donorValidator.js](file:///d:/Git-OBMS/OBMS/Backend/src/validators/donorValidator.js) | Added validation for camelCase `bloodGroup`, `dateOfBirth`, `weightKg`, `preferredBloodBankId` |
| [Backend/src/controllers/donorController.js](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/donorController.js) | Enforced donor ownership, blocked donors from self-modifying `medicalNotes`/`isEligible`, scoped staff access |
| [Backend/src/routes/donorRoutes.js](file:///d:/Git-OBMS/OBMS/Backend/src/routes/donorRoutes.js) | Standardized roles with `BLOOD_BANK_OPERATORS` and `requireVerifiedPrivilege` |
| [Backend/src/services/appointmentService.js](file:///d:/Git-OBMS/OBMS/Backend/src/services/appointmentService.js) | Validated donor/bank existence, blocked duplicate bookings, enforced transitions, restricted staff-only statuses, added audit logs |
| [Backend/src/controllers/appointmentController.js](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/appointmentController.js) | Enforced blood-bank scoping and donor ownership |
| [Backend/src/routes/appointmentRoutes.js](file:///d:/Git-OBMS/OBMS/Backend/src/routes/appointmentRoutes.js) | Blocked `RECIPIENT`/`HOSPITAL`, added `appointmentValidator`, `requireVerifiedPrivilege` |
| [Backend/src/controllers/bloodBankController.js](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/bloodBankController.js) | Added `isVerified`/`verificationStatus`, restricted `PUT` by `isAuthorizedForBloodBank`, blocked non-admin `isVerified`/`isActive` changes, hid inactive banks |
| [Backend/src/routes/bloodBankRoutes.js](file:///d:/Git-OBMS/OBMS/Backend/src/routes/bloodBankRoutes.js) | Restricted `POST` to `ADMIN`, added `bloodBankValidator` and `requireVerifiedPrivilege` |
| [Backend/src/controllers/userController.js](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/userController.js) | Blocked tampering with `isActive`, `isVerified`, `bloodBankId`, `tokenVersion`, `passwordHash` |
| [Backend/src/routes/userRoutes.js](file:///d:/Git-OBMS/OBMS/Backend/src/routes/userRoutes.js) | Added `express-validator` input validation for `/api/users/profile` |
| [Backend/src/controllers/recipientController.js](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/recipientController.js) | Enforced recipient ownership and blocked role/status tampering |
| [Backend/src/routes/recipientRoutes.js](file:///d:/Git-OBMS/OBMS/Backend/src/routes/recipientRoutes.js) | Added `express-validator` validation and standardized `BLOOD_BANK_OPERATORS` |
| [Backend/src/services/notificationService.js](file:///d:/Git-OBMS/OBMS/Backend/src/services/notificationService.js) | Added `assertDatabaseAvailable()` guards |
| [Backend/src/routes/notificationRoutes.js](file:///d:/Git-OBMS/OBMS/Backend/src/routes/notificationRoutes.js) | Added `param('id')` validation on `PUT /:id/read` |
| [Backend/src/controllers/adminController.js](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/adminController.js) | Added `provisionUser`, `updateUserByAdmin`, `getAdminAuditLogs`; excluded `QUARANTINE` from `totalBloodUnits` and inactive banks from stats |
| [Backend/src/routes/adminRoutes.js](file:///d:/Git-OBMS/OBMS/Backend/src/routes/adminRoutes.js) | Added `POST /api/admin/users`, `PUT /api/admin/users/:id`, `GET /api/admin/audit-logs` |
| [Backend/tests/firebaseIntegration.test.js](file:///d:/Git-OBMS/OBMS/Backend/tests/firebaseIntegration.test.js) | Updated SDK/health assertions so mock mode is verified honestly without expecting a live Firebase App |
| [Database/firestore.rules](file:///d:/Git-OBMS/OBMS/Database/firestore.rules) | Replaced over-permissive `donors`/`bloodBanks` rules with strict default-deny (`allow read, write: if false;`) across all 9 collections |
| [Database/firestore.indexes.json](file:///d:/Git-OBMS/OBMS/Database/firestore.indexes.json) | Preserved all 11 existing indexes and added 7 composite indexes for inventory FEFO, duplicate checks, notifications, and audit logs |

*(Pre-existing uncommitted changes in [Frontend/assets/js/api.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/api.js), [Backend/tests/auth.test.js](file:///d:/Git-OBMS/OBMS/Backend/tests/auth.test.js), and [README.md](file:///d:/Git-OBMS/OBMS/README.md) were preserved intact.)*

---

## C. Implemented Enhancements

1. **Firebase & Database Lifecycle:** Explicit `DB_MODE` (`mock`, `emulator`, `cloud`) with strict production and test-runner guardrails, project ID validation, ADC support (`FIREBASE_USE_ADC=true`), and accurate `/api/health` diagnostics.
2. **Authentication & Rate Limiting:** Zero-dependency `securityHeaders` and `authRateLimiter`/`apiRateLimiter`, public registration locked to `DONOR`/`RECIPIENT`, admin-only privileged account provisioning (`POST /api/admin/users`), `tokenVersion`-based logout revocation, `isActive` enforcement, CSPRNG dev JWT fallback, and honest `501` response on unconfigured password reset.
3. **RBAC & Blood Bank Isolation:** Centralized `ROLES`, `isAuthorizedForBloodBank`, and `requireVerifiedPrivilege` checks across all protected controllers and routes.
4. **Donation & Quarantine Safety:** Fixed `chosenDonorId` `ReferenceError`; validated donor/bank references and duplicate scheduled bookings; transitioned completed donations into `QUARANTINE` (`PENDING_SCREENING`) inventory rather than `AVAILABLE`; added `PUT /api/blood/inventory/:id/release` requiring `screeningPassed: true` and `ttiStatus: 'NEGATIVE'`.
5. **Blood Requests & FEFO Integrity:** Enforced `PENDING` -> `APPROVED`/`FULFILLED`/`REJECTED`/`CANCELLED` and `APPROVED` -> `FULFILLED`/`CANCELLED` state machine; excluded `QUARANTINE`/`PENDING_SCREENING` units from FEFO allocation; added atomic inventory restoration when cancelling an `APPROVED` request.
6. **Donor, Appointment, Blood Bank, Notification & Audit Hardening:** Blocked donors from altering clinical `medicalNotes`/`isEligible`; locked appointments to donors and assigned bank staff; added `isVerified` on blood banks; added `sanitizeMetadata` redaction and `GET /api/admin/audit-logs`.

---

## D. Security Vulnerabilities Resolved

| Original Issue | Severity | Implemented Fix | Verification Method | Remaining Limitations |
| :--- | :--- | :--- | :--- | :--- |
| Public registration allowed self-assigning `ADMIN`, `STAFF`, `BLOOD_BANK`, `HOSPITAL` | **Critical** | `authService.registerUser` enforces `PUBLIC_REGISTER_ROLES` (`DONOR`, `RECIPIENT`), returning `403` for privileged roles; added `POST /api/admin/users` | Regression test in `securityAndWorkflows.test.js` (403 for all 4 privileged roles) | Initial bootstrap `ADMIN` in live Firestore must be created via `seed.js` or Admin SDK |
| Cross-role IDOR & PII leaks (`DONOR` reading all `bloodRequests`, `RECIPIENT` reading all `donations`/`appointments` and cancelling others' requests) | **Critical** | Restricted route role lists and added strict owner + `isAuthorizedForBloodBank` checks in `bloodRequestController`, `bloodRequestService`, `donationController`, `appointmentController`, `donorController` | Regression tests for cross-role `403` and cross-user `403` | Staff scoping relies on `user.bloodBankId` being populated when provisioning staff |
| `Backend/src/config/firebase.js` silently fell back to `MockFirestore` in `production` | **High** | `resolveDatabaseConfig` throws in `NODE_ENV=production` if `DB_MODE=mock`/`emulator`, defaults production to `cloud`, and fails safely with `503` if creds missing | Unit tests on `resolveDatabaseConfig` & `createFirebaseContext` | `app.js` `process.exit(1)` branch on direct CLI startup not executed in unit test |
| `Database/firestore.rules` allowed any signed-in user to read/write all `donors` and mutate `bloodBanks` | **High** | Updated local `Database/firestore.rules` to explicit default-deny (`allow read, write: if false;`) across all 9 collections | Static inspection of rules file | Rules are **not yet published** to live project `obms-d42fd` |
| `authService.js` supported `alternativePasswordHashes` backdoor and did not check `isActive` | **High** | Removed `alternativePasswordHashes` loop; rejected `isActive === false` on both `loginUser` and `authMiddleware` | Regression test (`403` on login and token use after suspension) | Passwords still stored as bcrypt hashes in Firestore `users` until Firebase Auth migration |
| Hardcoded insecure `JWT_SECRET` fallback in `jwt.js` & no logout revocation | **High** | Replaced static fallback with ephemeral CSPRNG secret in dev, enforced 32+ char non-placeholder secret in prod, added `tokenVersion` check & increment on `/logout` | Regression test verifying token revocation after `POST /api/auth/logout` | In-memory/Firestore `tokenVersion` check adds 1 Firestore read per authenticated request |
| Unverified `HOSPITAL`/`STAFF` privileges & donor self-editing `medicalNotes` | **High** | Added `requireVerifiedPrivilege` middleware; blocked `DONOR` edits to `medicalNotes`/`isEligible`/`totalDonations`/`lastDonationDate` | Regression test verifying `403` on donor `medicalNotes` edit | Verification workflow relies on `ADMIN` toggling `isVerified` |
| Missing rate limiting & security headers | **Medium** | Added `rateLimitMiddleware.js` (`authRateLimiter`, `apiRateLimiter`, `securityHeaders`) | Static inspection (test env bypasses limiter by default unless `x-test-rate-limit: enforce`) | Rate limiter is in-memory per process (use Redis store for multi-instance prod) |
| Simulated `forgot-password` falsely claimed email sent | **Medium** | Returns `501` when `SMTP_HOST`/`SMTP_USER`/`SMTP_PASS` are absent; preserves account enumeration protection | Regression test asserting `501` | Real email dispatch (SMTP/Firebase Auth) not yet implemented |
| Audit metadata & error stack leakage risks | **Medium** | Added `sanitizeMetadata` key redaction; masked 5xx messages in `NODE_ENV=production` | Unit test on `sanitizeMetadata` | Audit logs currently have no automated retention/archival policy |

---

## E. Authentication Architecture

- **Current Behavior:** Primary authentication uses Backend-issued HS256 JWTs (`jsonwebtoken`) backed by `bcrypt` password hashes in Firestore `users` (with `tokenVersion` revocation). `authMiddleware.js` also supports Firebase ID tokens (`auth.verifyIdToken(token, true)`) when `hasConfiguredCredentials()` is true.
- **Selected Direction:** Firebase Authentication should be the primary identity provider in production once enabled in `obms-d42fd`, eliminating `passwordHash` storage from Firestore `users`. Until Firebase Auth is enabled and the Frontend integrates the Firebase Web SDK, Backend HS256 JWT + `bcrypt` remains the active session mechanism (now hardened with `tokenVersion` revocation, `isActive` checks, and strict role/ownership enforcement).
- **Migration Requirements:**
  1. Enable Firebase Authentication (Email/Password) in `obms-d42fd` and register a Web App.
  2. Migrate existing users to Firebase Auth (`auth.importUsers` with `BCRYPT` hash config or `createUser`), assign custom claims (`role`, `bloodBankId`), and stop writing `passwordHash` to Firestore.
  3. Update Frontend `login.html`/`register.html`/`forgot-password.html` to authenticate via Firebase Auth Client SDK and send Firebase ID Tokens as `Bearer` tokens.

---

## F. Firebase Configuration

- **Database Modes (`DB_MODE`):**
  - `mock`: Uses `MockFirestore` in-memory store. Allowed **only** in `development` (explicit `DB_MODE=mock`) or `node --test` test runner. Strictly throws in `NODE_ENV=production`.
  - `emulator`: Connects `firebase-admin` to `FIRESTORE_EMULATOR_HOST`. Prohibited in `NODE_ENV=production`.
  - `cloud`: Connects to live Google Cloud Firestore (`obms-d42fd`). Default in `NODE_ENV=production`. Blocked in `node --test` unless `ALLOW_LIVE_FIREBASE_TESTS=true`.
- **Required Environment Variables (`Backend/.env`):** `PORT`, `NODE_ENV`, `DB_MODE`, `FIREBASE_PROJECT_ID`, `JWT_SECRET` (32+ random chars in production), `JWT_EXPIRES_IN`, `FRONTEND_URL`, `DONOR_ELIGIBILITY_DAYS`, plus credentials (`FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`, `FIREBASE_SERVICE_ACCOUNT_KEY`, `FIREBASE_SERVICE_ACCOUNT_PATH`/`GOOGLE_APPLICATION_CREDENTIALS`, `Backend/serviceAccountKey.json`, or `FIREBASE_USE_ADC=true`).
- **Production Startup & Health Check Behavior:**
  - If `NODE_ENV=production` and credentials are missing, `app.js` exits with code `1` on direct startup, and `assertDatabaseAvailable()` throws `503` on DB operations.
  - `GET /api/health` returns `{ success, message, services: { databaseMode, firestore } }`: returns HTTP `200` with `firestore: 'mock'` in local mock mode, HTTP `200` with `firestore: 'connected'` when live/emulator Firestore responds, and HTTP `503` with `firestore: 'unconfigured' | 'disconnected'` when unavailable.
- **Remaining Firebase Console Actions (Requires Human Approval):**
  1. Generate a least-privilege Service Account key for `obms-d42fd` and populate `Backend/.env` (never commit).
  2. Enable Firebase Authentication (Email/Password) and register a Web App if migrating client auth.
  3. Publish updated `Database/firestore.rules` and deploy `Database/firestore.indexes.json`.

---

## G. API Changes

- **`GET /api/health`:** Added `services.databaseMode`; returns `firestore: 'mock'` in mock mode and HTTP `503` when `cloud`/`emulator` DB is unavailable.
- **`POST /api/auth/register`:** Now returns `403` for `ADMIN`, `STAFF`, `BLOOD_BANK`, `HOSPITAL`. Only `DONOR` and `RECIPIENT` are permitted publicly.
- **`POST /api/auth/forgot-password`:** Now validates email and returns `501` when SMTP/email delivery is unconfigured instead of simulating success.
- **`POST /api/auth/logout`:** Increments `tokenVersion` when a valid Bearer token is passed, revoking the token (`data.tokenRevoked: true`).
- **`POST /api/donations`:** Fixed `chosenDonorId` crash; donors may only create `SCHEDULED` donations (`403` if `COMPLETED` attempted); duplicate `SCHEDULED` bookings on the same date/bank return `409`.
- **`GET /api/donations` & `/:id`:** Restricted to `DONOR`, `ADMIN`, `STAFF`, `BLOOD_BANK` (`RECIPIENT`/`HOSPITAL` receive `403`); `STAFF`/`BLOOD_BANK` scoped to `bloodBankId`.
- **`PUT /api/donations/:id`:** Marking `COMPLETED` now creates inventory in `QUARANTINE` (`PENDING_SCREENING`) instead of `AVAILABLE`.
- **`PUT /api/blood/inventory/:id/release` (New):** Requires `screeningPassed: true` and `ttiStatus: 'NEGATIVE'` to transition quarantined stock to `AVAILABLE`.
- **`GET /api/blood-requests` & `/:id`:** Restricted to `RECIPIENT`, `HOSPITAL`, `ADMIN`, `STAFF`, `BLOOD_BANK` (`DONOR` receives `403`); `STAFF`/`BLOOD_BANK` scoped to `bloodBankId`.
- **`PUT /api/blood-requests/:id`:** Enforces requester ownership and state transitions; cancels on `APPROVED` restore inventory atomically. Added `urgencyLabel` alongside `urgency` for frontend compatibility.
- **`/api/appointments/*`:** Restricted to `DONOR`, `ADMIN`, `STAFF`, `BLOOD_BANK` (`RECIPIENT` receives `403`); donors cannot set `CONFIRMED`/`COMPLETED`/`NO_SHOW`.
- **`POST /api/blood-banks` & `PUT /:id`:** Creation restricted to `ADMIN`; updates include `isVerified`/`verificationStatus` and staff bank scoping.
- **`POST /api/admin/users`, `PUT /api/admin/users/:id`, `GET /api/admin/audit-logs` (New):** `ADMIN`-only user provisioning, moderation, and audit log viewing.
- **Frontend Compatibility Concerns:** Existing frontend pages (`recipient.js`, `inventory.html`, `blood-request.html`, `donor.html`, `donation.html`, `admin.js`, `forgot-password.html`) still contain hardcoded mock UI blocks, `COMPLETED` vs `FULFILLED` status filter mismatches, `CRITICAL`/`HIGH` urgency badge mismatches, and `POST /api/donations` usage for appointment booking — these must be addressed in Milestone 2.

---

## H. Database Changes

- **Local Firestore Rules ([Database/firestore.rules](file:///d:/Git-OBMS/OBMS/Database/firestore.rules)):** Locked down all 9 collections (`users`, `donors`, `bloodBanks`, `bloodInventory`, `bloodRequests`, `donations`, `appointments`, `notifications`, `auditLogs`) with explicit `allow read, write: if false;` since all client traffic routes through the Express Admin SDK backend. *(Not published to `obms-d42fd`.)*
- **Local Composite Indexes ([Database/firestore.indexes.json](file:///d:/Git-OBMS/OBMS/Database/firestore.indexes.json)):** Preserved all 11 existing indexes and added 7 composite indexes:
  1. `bloodInventory`: `(bloodGroup, componentType, status, expiryDate)` — FEFO allocation without bank filter.
  2. `bloodInventory`: `(bloodBankId, bloodGroup, componentType, status, expiryDate)` — FEFO allocation with bank filter.
  3. `donations`: `(donorId, bloodBankId)` — duplicate `SCHEDULED` donation check.
  4. `appointments`: `(donorId, bloodBankId)` — duplicate active appointment check.
  5. `notifications`: `(userId, createdAt DESC)` — user notification ordering.
  6. `auditLogs`: `(entity, timestamp DESC)` and `(userId, timestamp DESC)` — admin audit queries.
- **Schema Additions (Backward-Compatible):** Added `tokenVersion` and `bloodBankId` on `users`; `isVerified` on `bloodBanks`; `screeningStatus`, `releasedBy`, `releasedAt` on `bloodInventory`; `inventoryId`, `inventoryStatus` on `donations`; `allocatedBatches` on `bloodRequests`.

---

## I. Testing Results

- **Previous Baseline:** 44 passing tests across 6 suites
- **Newly Added Tests:** 18 regression tests in [Backend/tests/securityAndWorkflows.test.js](file:///d:/Git-OBMS/OBMS/Backend/tests/securityAndWorkflows.test.js)
- **Updated Tests:** 2 assertions in [Backend/tests/firebaseIntegration.test.js](file:///d:/Git-OBMS/OBMS/Backend/tests/firebaseIntegration.test.js) (updated to verify isolated `mock` mode and `firestore: 'mock'` health status instead of asserting a live Firebase App without credentials)
- **Total Tests Executed:** **62** (across 7 suites)
- **Passed Tests:** **62**
- **Failed Tests:** **0**
- **Skipped Tests:** **0**
- **Execution Duration:** `4617.96 ms` (`npm test` via `node --test tests/**/*.test.js`)
- **Test Environment:** Local in-memory `MockFirestore` (`DB_MODE` resolved to `mock` under `NODE_TEST_CONTEXT`; zero live `obms-d42fd` connections).
- **Important Caveat:** Transaction concurrency and composite index behavior are **not** proven solely by `MockFirestore`; live Firestore Emulator Suite and cloud integration testing against `obms-d42fd` remain unverified until Milestone 2.

---

## J. Remaining Issues and Blockers

1. **Missing Live Firebase Credentials:** `Backend/.env` still has empty `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY`; live Cloud Firestore reads/writes and transactions have not been executed yet.
2. **Firebase Authentication Disabled on `obms-d42fd`:** `CONFIGURATION_NOT_FOUND` persists until Identity Toolkit / Email-Password sign-in is enabled in Firebase Console.
3. **Unpublished Security Rules & Indexes:** Hardened `Database/firestore.rules` and the 7 new composite indexes in `Database/firestore.indexes.json` exist locally only and must be deployed with human approval.
4. **Frontend Integration & UI Bugs (Out of Scope for Milestone 1):** `recipient.html` (`COMPLETED` vs `FULFILLED`), `main.js` (`CRITICAL`/`HIGH` urgency badges), `inventory.html` (component/status filter mismatch), `donation.html` (missing `requireAuth()` & hardcoded appointment card), `donor.html` (hardcoded bank list & fake certificate toast), `admin.js` (Chart.js canvas reuse on refresh & missing CRUD UIs), `login.html` (Quick Test Profiles buttons), and `index.html` (hardcoded national stats).
5. **Real-World Clinical & External Services Gaps:** No SMTP/SMS provider for password recovery or emergency alerts; no structured TTI lab result schema or medical officer license verification; `mysql2` and `Backend/src/config/database.js` legacy artifacts remain for cleanup.

---

## K. Next Milestone

Recommended sequence for **Milestone 2 (Live Firebase Connection, Frontend Alignment & End-to-End Verification)**:
1. **Live Firebase Backend Integration:** Add least-privilege service account credentials to `Backend/.env`, deploy `Database/firestore.rules` and `Database/firestore.indexes.json` to `obms-d42fd` (with owner approval), and verify all 9 collections + FEFO transactions in Cloud Firestore / Firebase Emulator.
2. **Authentication Completion:** Enable Firebase Authentication in `obms-d42fd`, register a Web App, configure SMTP/email recovery (or Firebase Client SDK `sendPasswordResetEmail`), and plan `passwordHash` retirement.
3. **Frontend API Integration:** Fix `recipient.js`, `main.js`, `inventory.js`, `blood-request.html`, `donor.js`, `donation.js`, and `admin.js` contract mismatches; wire `/api/appointments`, `/api/notifications`, `/api/users/profile`, and admin/staff inventory & quarantine-release UIs; remove hardcoded mock statistics and test-profile quick-fill buttons.
4. **End-to-End Testing & Deployment:** Run Firebase Emulator integration tests (specifically testing real Firestore transactions and composite indexes), add Playwright E2E tests for all 4 user roles (`DONOR`, `RECIPIENT`, `STAFF`, `ADMIN`), remove legacy `mysql2` artifacts, and prepare Cloud Run / Firebase Hosting deployment configs.
