# OBMS — Milestone 3: Live Firebase Integration and Final System Verification Report

**Project:** Online Blood Management System (OBMS)  
**Repository Branch:** `enhancement/obms-v2` (checkpoint commit baseline: `90e39b4`; `main` untouched; not pushed)  
**Target Firebase Project:** `obms-d42fd` (Project Number `303115891146`, Spark billing plan, Firestore region `asia-south2`)  
**Date:** 2026-12-02  
**Prior Reports:** [MILESTONE_1_BACKEND_STABILIZATION.md](file:///d:/Git-OBMS/OBMS/docs/enhancements/MILESTONE_1_BACKEND_STABILIZATION.md), [MILESTONE_2_FIREBASE_AND_FRONTEND_COMPLETION.md](file:///d:/Git-OBMS/OBMS/docs/enhancements/MILESTONE_2_FIREBASE_AND_FRONTEND_COMPLETION.md)

> **Clinical & Operational Safety Disclaimer:**  
> OBMS is **not** clinically validated, medically certified, or approved for unattended emergency blood supply dispatch. All blood donor screening, Transfusion-Transmitted Infection (TTI) laboratory testing, ABO/Rh cross-matching, inventory quarantine release, and blood product dispatch require authorized human medical verification and regulatory oversight.

---

## 1. Credential Security Verification

- **Scanned Documents & Git History:** Inspected [README.md](file:///d:/Git-OBMS/OBMS/README.md) (line 149), [Backend/README.md](file:///d:/Git-OBMS/OBMS/Backend/README.md) (line 124), and [Backend/.env.example](file:///d:/Git-OBMS/OBMS/Backend/.env.example), and scanned Git history and working-tree files for private keys, Google API keys (`AIza...`), GitHub PATs, and AWS keys without printing any secret values.
- **Finding:** **Zero genuine secrets or private keys are committed in the working tree or Git history.** All `BEGIN PRIVATE KEY` matches flagged in `README.md` (`YourKeyHere`), `Backend/README.md` (`Your\nPrivate\nKey`), and `.env.example` are sanitized documentation placeholders.
- **Ignore-Rule Hardening Applied:**
  - Verified [Backend/.gitignore](file:///d:/Git-OBMS/OBMS/Backend/.gitignore) excludes `.env`, `.env.local`, `.env.*.local`, `*serviceAccount*.json`, `serviceAccountKey.json`, and Firebase debug logs.
  - Updated root [.gitignore](file:///d:/Git-OBMS/OBMS/.gitignore) to also exclude `*serviceAccount*.json`, `*.pem`, `*.p12`, and `.firebase/` globally.
- **Local `.env` Audit (Keys Only, Values Redacted):** `Backend/.env` defines `PORT`, `NODE_ENV`, `FIREBASE_PROJECT_ID`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `FRONTEND_URL`, and `DONOR_ELIGIBILITY_DAYS`; `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY` are empty, and no local `serviceAccountKey.json` or ADC credential file exists on disk.

---

## 2. Actual Firebase Connectivity Status

- **Firebase MCP (`firebase_get_environment`, `firebase_get_project`, `firebase_list_apps`):** **Connected and Verified (Read-Only)**.
  - Project `obms-d42fd` (`OBMS`, project number `303115891146`) is `ACTIVE` in `asia-south2`, Spark plan (`Billing Enabled: No`), `0` registered apps (`[]`).
- **Local CLI & IAM Runtime Tools Status:**
  - `gcloud` CLI: **Not installed** on this machine.
  - `firebase` CLI (`firebase-tools`): **Not installed** globally or locally on this machine.
  - Application Default Credentials (`%APPDATA%\gcloud\application_default_credentials.json` and `GOOGLE_APPLICATION_CREDENTIALS`): **Not present**.
- **Backend `DB_MODE=cloud` Runtime Check (`cd Backend; node scripts/verifyCloudConnection.js`):**
  - Exited cleanly with status code `1` failing closed: `"Cloud Firestore credentials are missing. Provide service account credentials (FIREBASE_CLIENT_EMAIL/FIREBASE_PRIVATE_KEY, FIREBASE_SERVICE_ACCOUNT_KEY, or serviceAccountKey.json), set FIREBASE_USE_ADC=true, or explicitly set DB_MODE=mock in non-production."`
  - Confirmed **zero silent fallback to `MockFirestore`**.
- **Required Human Step for Cloud Connection:** Prefer setting up Application Default Credentials via `gcloud auth application-default login` with `FIREBASE_USE_ADC=true` (or managed cloud service identity in deployment). If running on a non-GCP Spark host without ADC, supply a restricted service account secret strictly via the runtime secret manager (`FIREBASE_SERVICE_ACCOUNT_KEY`), then run `node scripts/verifyCloudConnection.js` as a read-only check.

---

## 3. Authentication Status

- **Firebase Auth Project State (`auth_get_users` via MCP):** **Not initialized** on `obms-d42fd` (`HTTP 400 CONFIGURATION_NOT_FOUND`), and `0` Firebase Web Apps are registered (`firebase_list_apps -> []`).
- **Implemented Dual-Mode Auth Readiness:**
  - **Active Mode Today:** Hardened backend HS256 JWT + `bcrypt` (`passwordHash`, `tokenVersion` revocation on logout/suspension, public registration strictly restricted to `DONOR`/`RECIPIENT`).
  - **Firebase Auth Readiness & Milestone 3 Hardening:**
    - Updated [authMiddleware.js](file:///d:/Git-OBMS/OBMS/Backend/src/middleware/authMiddleware.js) so Firebase ID token verification (`verifyIdToken(token, true)`) works cleanly for both Cloud credentials and `FIREBASE_AUTH_EMULATOR_HOST`, rejects revoked (`auth/id-token-revoked`) and expired (`auth/id-token-expired`) Firebase ID tokens explicitly with HTTP `401`, and resolves linked legacy users by `firebaseUid`.
    - Hardened `syncFirebaseAuthUser` in [authService.js](file:///d:/Git-OBMS/OBMS/Backend/src/services/authService.js) so legacy users with matching email addresses are **never overwritten or duplicated**; unverified Firebase sign-ins cannot claim legacy accounts (`409`), suspended legacy accounts stay blocked (`403`), and verified sign-ins safely bind `firebaseUid` while preserving existing roles (`ADMIN`/`STAFF`/`BLOOD_BANK`) and `bloodBankId`.
    - Updated [login.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/login.html) to enforce `emailVerified` when `firebaseAuthEnabled === true` (resending verification and signing out unverified sessions with clear instructions).
    - Verified [register.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/register.html) and [forgot-password.html](file:///d:/Git-OBMS/OBMS/Frontend/pages/forgot-password.html) support both modes without falling back silently or faking email delivery.

---

## 4. Database Compatibility Findings

- **Legacy Inventory Safety Fix Applied:**
  - Previously, `inventoryService.formatInventory()` inferred `'CLEARED'` for `AVAILABLE` inventory missing `screeningStatus`, and `bloodRequestService.js`, `adminController.js`, `bloodBankController.js`, and `/api/public/stats` only excluded `screeningStatus === 'PENDING_SCREENING'`.
  - Updated all 5 runtime code paths ([inventoryService.js](file:///d:/Git-OBMS/OBMS/Backend/src/services/inventoryService.js), [bloodRequestService.js](file:///d:/Git-OBMS/OBMS/Backend/src/services/bloodRequestService.js), [adminController.js](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/adminController.js), [bloodBankController.js](file:///d:/Git-OBMS/OBMS/Backend/src/controllers/bloodBankController.js), and [app.js](file:///d:/Git-OBMS/OBMS/Backend/src/app.js)) to require **`screeningStatus === 'CLEARED'`** strictly before inventory is visible publicly, counted in public/admin availability metrics, or eligible for FEFO allocation.
  - Verified with an automated test in [milestone3FinalVerification.test.js](file:///d:/Git-OBMS/OBMS/Backend/tests/milestone3FinalVerification.test.js) that legacy inventory docs missing `screeningStatus` return `0` public units and fail FEFO allocation with `409 Conflict`.
- **Other Schema Compatibility Status:** Address subfields (`line1`/`postalCode` vs `street`/`pincode`), missing `isVerified` on legacy blood banks (treated safely as `UNVERIFIED`), and missing `allocatedBatches` on legacy blood requests are handled cleanly in controllers and [migrateFirestore.js](file:///d:/Git-OBMS/OBMS/Backend/scripts/migrateFirestore.js).

---

## 5. Backup and Migration Status

- **Spark Plan Backup Strategy:**
  - Cloud Firestore managed `gcloud firestore export` requires a Cloud Storage bucket (not included on the billing-free Spark plan unless paid GCS/Blaze is enabled).
  - Recommended Spark-compatible pre-migration backup strategy without enabling billing: export read-only JSON snapshots of all existing collections (`users`, `donors`, `bloodBanks`, `bloodInventory`, `bloodRequests`, `donations`, `appointments`) via an operator-run Admin SDK backup script into an encrypted, git-ignored local directory outside the repository before any live write or migration.
- **Migration Script Hardening ([migrateFirestore.js](file:///d:/Git-OBMS/OBMS/Backend/scripts/migrateFirestore.js)):**
  - Updated Step 3 (`bloodInventory` backfill): never marks legacy batches missing `screeningStatus` as `'CLEARED'`; instead sets `screeningStatus: 'PENDING_SCREENING'` and transitions `AVAILABLE` unscreened records to `status: 'QUARANTINE'` (preserving `legacyStatus`) unless explicit `ttiStatus: 'NEGATIVE'` is already present.
  - Confirmed syntax check passes (`node --check scripts/migrateFirestore.js`) and confirms fail-closed exit (`code 1`) when live cloud credentials are missing (`--apply --confirm=obms-d42fd` remains unexecuted; **0 live documents modified**).

---

## 6. Security Rules and Indexes Status

- **Architecture Verification:** Scanned all files under `Frontend/` (`index.html`, `pages/*.html`, `assets/js/*.js`). Confirmed **zero** direct browser Firestore SDK calls; all data reads/writes go exclusively through the Express API (`Backend/`).
- **Live vs Local Rules Discrepancy:**
  - **Live `obms-d42fd` (`firebase_get_security_rules`):** Still runs permissive legacy rules allowing any signed-in user to read/write `donors` and create/update/delete `bloodBanks`, plus unauthenticated `allow read: if true` on `bloodBanks`. **Must be replaced before go-live.**
  - **Local [firestore.rules](file:///d:/Git-OBMS/OBMS/Database/firestore.rules):** Denies all direct client reads and writes (`allow read, write: if false;`) across all 9 collections (`users`, `donors`, `bloodBanks`, `bloodInventory`, `bloodRequests`, `donations`, `appointments`, `notifications`, `auditLogs`).
  - **Documentation Consistency Fix Applied:** Updated [Database/README.md](file:///d:/Git-OBMS/OBMS/Database/README.md) so its documented rules architecture matches the actual strict default-deny `firestore.rules` + Express Admin SDK design.
- **Composite Indexes Audit ([firestore.indexes.json](file:///d:/Git-OBMS/OBMS/Database/firestore.indexes.json)):**
  - Audited every `.where(...)` / `.orderBy(...)` query in `Backend/src/`. Added 2 missing composite indexes on `bloodInventory` (`bloodBankId + status` for `bloodBankController.getAvailableUnitsForBank`, and `bloodBankId + bloodGroup` for filtered inventory queries), bringing the total local index set to **20 composite indexes** (preserving all 11 live indexes and Milestone 1 additions).
- **Approval Required for Deployment:** Neither rules nor indexes were published to `obms-d42fd`. Exact deploy commands for operator approval:
  ```bash
  firebase deploy --only firestore:rules --project obms-d42fd
  firebase deploy --only firestore:indexes --project obms-d42fd
  ```

---

## 7. Administrator Provisioning Status

- **Script Upgraded ([provisionAdmin.js](file:///d:/Git-OBMS/OBMS/Backend/scripts/provisionAdmin.js)):**
  - Supports **both** JWT mode (`createUserAccount` with strong 10+ char password and `bcrypt`) and Firebase Auth mode (`FIREBASE_AUTH_ENABLED=true`: creates/links the Firebase Auth user with `emailVerified: true`, sets custom claims `{ role: 'ADMIN' }`, and writes the `users` profile keyed by UID).
  - Requires `--confirm-project=obms-d42fd`, reads secrets only from env/stdin (zero hardcoded passwords), does **not** verify any existing blood banks automatically, and logs `PROVISION_ADMIN_FIREBASE` / account audit events.
- **Execution Status:** Not yet executed against live `obms-d42fd` (requires live credentials and explicit operator approval).

---

## 8. Exact Automated Test Results (Post-Final-Edit)

| Check / Suite | Command Executed | Environment / Isolation | Exact Result |
|---|---|---|---|
| **Backend Automated Test Suite** | `cd Backend; npm test` (`node --test tests/**/*.test.js`) | `NODE_ENV=test`, `DB_MODE=mock` (9 suites total) | **72 passed, 0 failed, 0 skipped** (`5596.53ms`) |
| **Headless Browser E2E + Mobile Suite** | `cd Backend; node --test tests/e2e/obmsBrowserE2E.mjs` | Edge Headless Chromium CDP + local static `Frontend/` + isolated `DB_MODE=mock` Express API (`PORT=0`) | **6 passed, 0 failed, 0 skipped** (`15475.67ms`), `0` runtime exceptions, `0` `console.error` calls, `0` horizontal overflow at `390x844` |
| **Operational Scripts Syntax Check** | `node --check scripts/verifyCloudConnection.js; migrateFirestore.js; provisionAdmin.js` | Node.js `v24.12.0` | **Exit code 0** on all 3 scripts |
| **Dependency Security Audit** | `cd Backend; npm audit --omit=dev` | Local `Backend/package-lock.json` | **14 production advisories** (9 moderate, 2 high, 3 critical; 15 total including devDependencies) |

### Task 7 Requirement Mapping (Verified in `securityAndWorkflows.test.js`, `milestone2SecurityAndApi.test.js`, `milestone3FinalVerification.test.js`, and `obmsBrowserE2E.mjs`)
- Registration, authentication, email verification UI gate, logout `tokenVersion` revocation, suspended accounts, expired tokens: **Mock-tested & E2E-tested**.
- Donor profile updates, appointment booking & cancellation, staff transitions: **Mock-tested & E2E-tested**.
- Recipient requisitions, XSS escaping, cancellation with atomic restoration: **Mock-tested & E2E-tested**.
- Staff quarantine creation & TTI screening release gate (`PUT /release` + bypass blocking): **Mock-tested & E2E-tested**.
- Admin provisioning, bank creation/verification, oversight metrics, audit logs: **Mock-tested & E2E-tested**.
- Concurrent FEFO inventory allocation race & atomic transaction rollback: **Mock-tested (passed: `200` + `409`, zero over-allocation, intact rollback)**.
- Duplicate identical `PENDING` blood request prevention: **Mock-tested (passed: `409 Conflict`)**.
- Database failure handling (`503` unconfigured / `verifyCloudConnection.js` fail-closed) & production config safety (`DB_MODE=mock` blocked, weak `JWT_SECRET` blocked): **Mock-tested & CLI-verified**.
- Mobile responsiveness (`390x844`) & zero JS exceptions / `console.error`: **Headless Edge E2E-verified (passed)**.

---

## 9. Emulator and Live Verification Results

- **Firebase Local Emulator Suite:** **Not executed (host blocker).** Both `firebase` CLI (`firebase-tools`) and a Java JDK/JRE (`java`) runtime are absent on this host (`Get-Command firebase, java` returned empty; no Java installation in standard Windows paths). Local emulator-backed Firestore rules and Auth Emulator integration tests cannot run until Java 11+ and `firebase-tools` are installed.
- **Live Cloud (`obms-d42fd`) Verification:** Read-only metadata inspection succeeded via Firebase MCP (`obms-d42fd` active, Spark plan, `asia-south2`, `0` Web Apps, Firebase Auth uninitialized, permissive legacy Firestore rules active). Node.js Admin SDK `DB_MODE=cloud` verification (`verifyCloudConnection.js`) failed closed cleanly as expected due to absent runtime credentials.

---

## 10. Bugs Discovered and Fixed in Milestone 3

1. **`bloodRequestService.js` Duplicate Request Protection & Legacy Screening Bypass:**
   - Added identical `PENDING` duplicate submission guard returning HTTP `409 Conflict` (fixing temporal initialization ordering of `dateInput` caught by our test run).
   - Tightened FEFO allocation, `inventoryService.js`, `adminController.js`, `bloodBankController.js`, and `/api/public/stats` to require `screeningStatus === 'CLEARED'` strictly instead of assuming missing `screeningStatus` meant cleared.
2. **`migrateFirestore.js` Legacy Inventory Backfill Unsafe Inference:**
   - Prevented backfilling missing `screeningStatus` as `'CLEARED'`; unscreened legacy batches now backfill to `'PENDING_SCREENING'` and `QUARANTINE`.
3. **`authMiddleware.js` & `authService.js` Firebase Emulator & Legacy Account Compatibility:**
   - Enabled Strategy 1 verification under `FIREBASE_AUTH_EMULATOR_HOST`, added explicit `401` responses for `auth/id-token-revoked` and `auth/id-token-expired`, and added safe email-verified `firebaseUid` linking in `syncFirebaseAuthUser` without overwriting existing roles/profiles or duplicating records.
4. **`login.html` Email Verification Enforcement:**
   - Enforced `cred.user.emailVerified` during Firebase Auth sign-in before synchronizing with the backend.
5. **`provisionAdmin.js` Dual Auth Support:**
   - Added Firebase Auth Admin account creation + custom claim assignment when `FIREBASE_AUTH_ENABLED=true`.
6. **`app.js` Production CORS & `Frontend/assets/js/config.js` Split-Hosting Readiness:**
   - Added comma-separated, normalized `FRONTEND_URL` origin matching in `NODE_ENV=production`, and added [config.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/config.js) loaded prior to `api.js` across all 13 frontend HTML pages.
7. **`Database/README.md`, `Database/firestore.indexes.json`, `.gitignore`, `Backend/package.json`:**
   - Aligned database README rules documentation with strict default-deny `firestore.rules`, added 2 missing `bloodInventory` composite indexes, expanded root `.gitignore` secret globs, and declared `"engines": { "node": ">=18.0.0" }`.

---

## 11. Deployment Readiness & Hosting Strategy

- **Verified Artifacts:** [Backend/Dockerfile](file:///d:/Git-OBMS/OBMS/Backend/Dockerfile), [Backend/.dockerignore](file:///d:/Git-OBMS/OBMS/Backend/.dockerignore), [Backend/render.yaml](file:///d:/Git-OBMS/OBMS/Backend/render.yaml), [firebase.json](file:///d:/Git-OBMS/OBMS/firebase.json), [Frontend/assets/js/config.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/config.js) across all 13 HTML entry points, and updated comma-separated CORS support in [app.js](file:///d:/Git-OBMS/OBMS/Backend/src/app.js).
- **Spark-Compatible Split Architecture (Zero Firebase Billing):**
  - Host `Frontend/` statically on Firebase Hosting (`https://obms-d42fd.web.app`, `https://obms-d42fd.firebaseapp.com`), set `window.OBMS_API_BASE_URL` in [config.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/config.js) to the HTTPS backend URL, and host `Backend/` on Render (`render.yaml` free/starter web service) or Railway/Fly.io with `FRONTEND_URL=https://obms-d42fd.web.app,https://obms-d42fd.firebaseapp.com`.
  - **Known Free-Tier Limitation:** Render free web services sleep after ~15 minutes of inactivity (causing ~30–50s cold starts on first API request) and restrict outbound/SLA guarantees; upgrade to an always-on instance or Blaze + Cloud Run for production SLAs.
- **Deployment Blockers Remaining:**
  1. Missing backend Firebase runtime credentials (`ADC` or `FIREBASE_SERVICE_ACCOUNT_KEY`).
  2. Live `obms-d42fd` still running permissive legacy Firestore rules (`firebase deploy --only firestore:rules,firestore:indexes` pending approval).
  3. Missing live pre-migration backup snapshot & operator execution of migration (`--apply --confirm=obms-d42fd`) + initial admin provisioning (`provisionAdmin.js --confirm-project=obms-d42fd`).
  4. `14` production npm advisories reported by `npm audit --omit=dev` (e.g., `body-parser <1.20.9`, `tar`, `cross-spawn`, `websocket-driver`, `fast-xml-parser`, `qs`, `glob`, `uuid`) should be patched/reviewed via a controlled `npm audit fix` + full test re-run prior to public launch.
  5. Java JDK + `firebase-tools` needed locally or in CI to execute Firestore Emulator rules/transaction verification.

---

## 12. Required Human Actions (Step-by-Step)

1. **Install Operator Tooling (Optional Locally / Required for CLI & Emulator):** Install Java JDK 11+, Google Cloud CLI (`gcloud`), and Firebase CLI (`npm install -g firebase-tools`).
2. **Run Controlled Emulator Suite Tests:** After installing Java + `firebase-tools`, run:
   ```bash
   firebase emulators:exec --project obms-d42fd --only firestore,auth "cd Backend && DB_MODE=emulator npm test"
   ```
3. **Configure Live Credentials & Verify Read-Only Access:** Obtain ADC (`gcloud auth application-default login` with `FIREBASE_USE_ADC=true`) or inject restricted service account JSON via secret manager into `Backend/.env` (`DB_MODE=cloud`), then run:
   ```bash
   cd Backend && node scripts/verifyCloudConnection.js
   ```
4. **Take Read-Only Pre-Migration Backup (Spark Safe):** Export all 7 live collections using an external backup script into an encrypted, git-ignored location before making any live writes.
5. **Review & Publish Firestore Security Rules and Indexes:**
   ```bash
   firebase deploy --only firestore:rules --project obms-d42fd
   firebase deploy --only firestore:indexes --project obms-d42fd
   ```
6. **Run Schema Migration Dry-Run, Review, then Apply:**
   ```bash
   cd Backend
   node scripts/migrateFirestore.js
   node scripts/migrateFirestore.js --apply --confirm=obms-d42fd
   ```
7. *(Optional if Enabling Firebase Auth Sign-In)* Enable **Email/Password** in Firebase Console -> Authentication, register a Web App for `obms-d42fd`, and configure `FIREBASE_AUTH_ENABLED=true` + `FIREBASE_WEB_*` env vars on the backend.
8. **Bootstrap Live Admin & Verify Legitimate Facilities:**
   ```bash
   cd Backend && node scripts/provisionAdmin.js --confirm-project=obms-d42fd
   ```
   Sign into `admin.html`, review legacy `bloodBanks` (`isVerified` defaults to `false`), and explicitly verify approved centers.

---

## 13. Decisions Made Without Explicit Guidance

- Implemented default-deny `Database/firestore.rules` with zero direct client Firestore access (`Backend/` Admin SDK exclusively), aligning [Database/README.md](file:///d:/Git-OBMS/OBMS/Database/README.md) with this choice.
- Added [Frontend/assets/js/config.js](file:///d:/Git-OBMS/OBMS/Frontend/assets/js/config.js) across all 13 HTML pages so split Firebase Hosting deployments require editing only a single JS line rather than 13 HTML files.
- Used `msedge.exe` DevTools CDP headless automation for full-stack browser E2E testing (`obmsBrowserE2E.mjs`) instead of installing Playwright/Chromium packages into `package.json`, keeping production/repo dependencies lightweight.
- Rejected unscreened legacy `bloodInventory` (missing `screeningStatus`) from public views and FEFO allocation unless explicitly cleared, prioritizing medical/operational safety over backward-compatibility exposure of unverified sample stock.

---

## 14. Known Limitations

- Password recovery emails in JWT mode (`POST /api/auth/forgot-password`) return HTTP `501` unless SMTP or Firebase Authentication is enabled.
- Rate limiting (`rateLimitMiddleware.js`) is per-process in-memory; horizontal multi-instance deployments require an external store (e.g., Redis).
- Real email/SMS alerting, automated donor-recipient matching workflows, laboratory analyzer integrations, clinical compliance audits, and high-concurrency Cloud Firestore load tests have not been conducted.
- Headless browser E2E and backend security suites ran exclusively against isolated `DB_MODE=mock` (`MockTransaction`) rather than live Cloud Firestore or the Java-backed Firebase Local Emulator Suite.
