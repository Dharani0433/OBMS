# OBMS — Production Readiness & Authentication Integration Guide

**Branch:** `enhancement/obms-v2`  
**Firebase Project:** `obms-d42fd` (`OBMS`, Project Number `303115891146`, Spark Plan)  
**Firebase Web App:** `OBMS Web` (`1:303115891146:web:cf6f8edaed4cb6f6911f33`)

---

## 1. Primary Firebase Authentication Architecture

When `FIREBASE_AUTH_ENABLED=true` is configured in production (`cloud` or `emulator`):

- **Primary Auth Mechanism:** All protected API requests require a valid Firebase Authentication RS256 ID Token checked with `auth.verifyIdToken(token, true)` (enforcing revocation).
- **Legacy JWT Bypass Prevention:** `authMiddleware.js` refuses HS256 fallback whenever `FIREBASE_AUTH_ENABLED=true` in production or when Firebase Auth runtime credentials are active, and `POST /api/auth/login` + `POST /api/auth/register` reject legacy password auth with HTTP `403`.
- **Server-Side Email Verification:** `authMiddleware.js` enforces `decodedFirebase.email_verified === true` on all protected routes (allowing unverified tokens only on initial brand-new self-registration `POST /api/auth/firebase-sync` and `POST /api/auth/logout`).
- **Role Restrictions:** Public self-registration & Firebase sync allow only `DONOR` and `RECIPIENT`. Privileged roles (`ADMIN`, `STAFF`, `BLOOD_BANK`, `HOSPITAL`) require explicit administrator provisioning.
- **Session Revocation:** `POST /api/auth/logout` invokes `auth.revokeRefreshTokens(uid)` on Firebase Auth and increments Firestore `users.tokenVersion`.

---

## 2. Legacy Account Compatibility (`users` Collection)

Two pre-existing non-privileged legacy `DONOR` documents exist on `obms-d42fd`:
1. `TEST_USER_001` (`role: DONOR`, `isActive: true`, `isVerified: false`, `hasFirebaseUid: false`, `hasPasswordHash: false`)
2. `usr_b09eb4a8ad344e98afbb4781ff4d6d53` (`role: DONOR`, `isActive: true`, `isVerified: false`, `hasFirebaseUid: false`, `hasPasswordHash: true`)

**Safe Recovery & Claiming Flow:**
- Legacy documents and IDs are preserved untouched; no automatic email verification, password overwrite, role elevation, or deletion occurs.
- When a legitimate donor registers/claims their email through Firebase Authentication (`pages/register.html`) and completes genuine email verification (`email_verified === true`), `POST /api/auth/firebase-sync` links `firebaseUid` onto the existing document ID while preserving `role`, `donors`, `donations`, and `appointments`.
- Any pre-existing privileged (`ADMIN`, `STAFF`, `BLOOD_BANK`, `HOSPITAL`) account cannot be auto-linked via matching email (`403 Forbidden`).

---

## 3. Dependency Vulnerability Audit (Production `--omit=dev`)

Updated `firebase-admin` safely to `14.5.1`. As verified via `npm audit --omit=dev`, **7 moderate transitive advisories** remain solely inside Google's official `firebase-admin@14.5.1` tree:

| Package | Advisory / Severity | Dependency Chain | Exposure & Mitigation |
|---|---|---|---|
| `google-gax` (`5.0.8`) | Moderate (`GHSA-3g3m-2fjr-6pw4` via `rimraf`) | `firebase-admin` -> `@google-cloud/firestore` -> `@google-cloud/firestore-api` -> `google-gax` | Transitive dependency; `rimraf`/`glob` filesystem deletion APIs are never invoked on user-supplied patterns at runtime. |
| `rimraf` (`5.0.10`) | Moderate (via `glob`) | Inside `google-gax@5.0.8` / `gaxios@6.7.1` | Build/CLI cleanup dependency only; not called by OBMS Express routes. |
| `glob` (`9.0.0 - 13.0.7`) | Moderate (`GHSA-3g3m-2fjr-6pw4`) | Inside `rimraf@5.0.10` | Never exposed to untrusted abort-signal filesystem globbing in OBMS. |
| `minimatch` (`7.0.0 - 11.0.7`) | Moderate (`GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`) | Inside `glob` (and dev-only `nodemon`) | ReDoS/escape edge case in `glob` matching; untrusted HTTP input is never passed to `glob`/`minimatch`. |
| `gaxios` (`6.7.1`) | Moderate (via `rimraf`, `uuid`) | `firebase-admin` -> `@google-cloud/storage` -> `gaxios` / `google-auth-library@9` | `@google-cloud/storage` bucket operations are unused on OBMS Spark backend. |
| `gcp-metadata` (`8.1.3-8.1.4`) | Moderate (via `gaxios`) | `@google-cloud/firestore-api/node_modules/gcp-metadata` | Communicates solely with fixed GCE metadata IP when hosted on GCP. |
| `uuid` (`9.0.1`) | Moderate (`GHSA-w5hq-g745-h8pq`) | `@google-cloud/storage` -> `gaxios@6.7.1` -> `uuid` | Affects `v3`/`v5`/`v6` with user-controlled byte `buf`; OBMS uses Node built-in `crypto.randomUUID()` exclusively and never passes user buffers to `uuid`. |

**Decision:** Do **not** run `npm audit fix --force`. Upgrade `@google-cloud/firestore` / `firebase-admin` once Google publishes `@google-cloud/firestore-api` with `google-gax >= 6.x`.

---

## 4. Production Deployment Configuration (Pre-Deploy Checklist)

### Backend Service (`Backend/Dockerfile`)
Required environment variables injected securely via host Secret Manager (Render / Railway / Cloud Run — **never commit `.env` or use personal developer ADC on production servers**):

```env
NODE_ENV=production
PORT=5000
DB_MODE=cloud
FIREBASE_PROJECT_ID=obms-d42fd
FIREBASE_SERVICE_ACCOUNT_KEY=<secret-manager-service-account-json-or-use-cloud-run-iam>
FIREBASE_AUTH_ENABLED=true
FIREBASE_REQUIRE_EMAIL_VERIFICATION=true
FIREBASE_WEB_API_KEY=AIzaSyDywzl9aMtmmihp4WXoFh-x7jXOZcBwhNY
FIREBASE_WEB_AUTH_DOMAIN=obms-d42fd.firebaseapp.com
FIREBASE_WEB_APP_ID=1:303115891146:web:cf6f8edaed4cb6f6911f33
FIREBASE_WEB_MESSAGING_SENDER_ID=303115891146
JWT_SECRET=<secret-manager-random-64-char-hex>
JWT_EXPIRES_IN=1d
FRONTEND_URL=https://obms-d42fd.web.app,https://obms-d42fd.firebaseapp.com
DONOR_ELIGIBILITY_DAYS=90
```

### Frontend Hosting ([firebase.json](file:///D:/Git-OBMS/OBMS/firebase.json))
- Security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`) and `Cache-Control: no-store` for `assets/js/config.js` are configured.
- Before running `firebase deploy --only hosting --project obms-d42fd`, set `window.OBMS_API_BASE_URL` in [Frontend/assets/js/config.js](file:///D:/Git-OBMS/OBMS/Frontend/assets/js/config.js) to the HTTPS production backend `/api` origin (unless using same-origin reverse proxy / Cloud Run Hosting rewrites).
