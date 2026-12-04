# OBMS — Final Release Security Verification & Checkpoint Report

**Branch:** `enhancement/obms-v2`  
**Firebase Project:** `obms-d42fd` (Project Number `303115891146`, Spark Plan)  
**Audit Date:** 2026-12-04  
**Related Historical Records (Preserved Untouched):**  
- [MILESTONE_1_BACKEND_STABILIZATION.md](file:///D:/Git-OBMS/OBMS/docs/enhancements/MILESTONE_1_BACKEND_STABILIZATION.md)  
- [MILESTONE_2_FIREBASE_AND_FRONTEND_COMPLETION.md](file:///D:/Git-OBMS/OBMS/docs/enhancements/MILESTONE_2_FIREBASE_AND_FRONTEND_COMPLETION.md)  
- [MILESTONE_3_LIVE_FIREBASE_AND_FINAL_TESTING.md](file:///D:/Git-OBMS/OBMS/docs/enhancements/MILESTONE_3_LIVE_FIREBASE_AND_FINAL_TESTING.md)  
- [PRODUCTION_DEPLOYMENT_AND_AUTH_READINESS.md](file:///D:/Git-OBMS/OBMS/docs/enhancements/PRODUCTION_DEPLOYMENT_AND_AUTH_READINESS.md)

---

## 1. Security Corrections Implemented

### Authentication `returnUrl` Open-Redirect Resolution ([Frontend/assets/js/auth.js](file:///D:/Git-OBMS/OBMS/Frontend/assets/js/auth.js))
- **Root Cause Fixed:** `redirectByRole()` previously relied on prefix checks (`startsWith('/') && !startsWith('//') && !startsWith('/\\')`), which could be bypassed by percent-encoded ASCII control characters (`%09`, `%0A`, `%0D`) decoded by `URLSearchParams.get()` (for example `"/\t/evil.com"`), causing WHATWG URL parsing to collapse the payload into `//evil.com` during `window.location.href` assignment.
- **Implemented Controls:**
  - Added `RETURN_URL_DESTINATION_ROLES` explicit destination allowlist and role-authorization map covering all legitimate OBMS public and portal pages (`/`, `/index.html`, `/pages/inventory.html`, `/pages/blood-banks.html`, `/pages/dashboard.html`, `/pages/admin.html`, `/pages/staff.html`, `/pages/donor.html`, `/pages/recipient.html`, `/pages/blood-request.html`, `/pages/donation.html`), while explicitly excluding auth/redirect pages (`/pages/login.html`, `/pages/register.html`, `/pages/forgot-password.html`, `/pages/index.html`) to prevent login redirect loops.
  - Added `validateReturnUrl(rawReturnUrl, role, expectedOrigin, options)` and `isValidPercentEncodingTree(value)` to reject:
    - External URLs, non-HTTP(S) schemes (`javascript:`, `data:`, `vbscript:`), and embedded userinfo credentials (`user@host`).
    - Protocol-relative URLs (`//...`), backslashes (`\`), ASCII control characters (`\u0000-\u001F`, `\u007F`), replacement chars (`\uFFFD`), leading/trailing whitespace, Unicode whitespace separators, malformed `%XX` sequences, and repeated/nested percent-encoding (`%252F`, `%2509`, etc.).
    - Same-origin double-slash paths (`//` anywhere in path), dot-segments (`/pages/../`), encoded path characters, unexpected routes, and unauthorized role destinations.
  - Updated `resolveRedirectDestination()` and `redirectByRole()` to resolve against `window.location.origin` via the `URL` constructor, navigate using the validated absolute same-origin URL (`parsed.href`) while preserving valid query strings and `#fragments`, and fall back to the authenticated user's role dashboard (`http(s)://<origin>/pages/<portal>.html`) whenever validation fails.
  - Updated `requireAuth()` to self-validate `window.location.pathname + window.location.search + window.location.hash` before constructing `?returnUrl=...`.

---

## 2. Git Hygiene & `.gitignore` Hardening ([.gitignore](file:///D:/Git-OBMS/OBMS/.gitignore))

- **Credential & Artifact Scan:** Verified zero genuine Firebase service account private keys, JWT secrets, OAuth/PAT/AWS tokens, Google Cloud ADC credentials, `.env` files, database dumps/backups, or screenshots exist in staged changes or the 22-commit Git history (`Backend/.env`, `firestore-debug.log`, and `Backend/firestore-debug.log` remain git-ignored on disk).
- **Deduplicated & Expanded Root [.gitignore](file:///D:/Git-OBMS/OBMS/.gitignore):**
  - Removed duplicate `.firebase/`, `firebase-debug.log*`, and `firestore-debug.log*` entries.
  - Added explicit ignores for `*firebase-adminsdk*.json`, `application_default_credentials.json`, `*.pem`, `*.p12`, `*.pfx`, `*.key`, `backups/`, `db-backups/`, `.obms-backups/`, `*.enc.json`, `*.bak`, `*.dump`, `obms-*backup*.json`, `firestore-export*`, `screenshots/`, `*-screenshot.*`, `*.screenshot.*`, `ui-debug.log*`, `pubsub-debug.log*`, `auth-debug.log*`, `database-debug.log*`, `emulator-data/`, `firestore-emulator-data/`, `tmp/`, and `*.tmp`.

---

## 3. Dependency Security Review (`Backend/package-lock.json`)

- **Audit Commands Observed:**
  - `cd Backend; npm audit --omit=dev --json` -> **7 moderate** transitive advisories (`0` critical, `0` high, `0` low).
  - `cd Backend; npm audit --json` -> **8 moderate** total (`nodemon` adds `1` dev-only advisory via `minimatch`).
  - `cd Backend; npm audit fix --dry-run --json` -> **0 non-breaking automatic changes** (`added: 0, changed: 0, removed: 0`). `Frontend/` has `0` dependencies.

| Package | Severity | Origin Tree | Practical OBMS Exposure & Mitigation | Upgrade Recommendation |
|---|---|---|---|---|
| `google-gax` (`5.0.8`) | Moderate | `firebase-admin` -> `@google-cloud/firestore` -> `@google-cloud/firestore-api` | Internal Firestore gRPC helper; `rimraf` cleanup helper not callable by HTTP inputs. | Upgrade `firebase-admin` / `@google-cloud/firestore` when `firestore-api` moves to `google-gax >= 6.x`. |
| `rimraf` (`5.0.10`) | Moderate | Transitive under `google-gax` (`5.0.8`) & `gaxios` (`7.1.3`) | Filesystem deletion CLI utility; `Backend/src/` & `Backend/scripts/` never import or invoke `rimraf`. | Resolved alongside upstream `google-gax` / `gaxios` update. |
| `glob` (`10.5.0`) | Moderate (`GHSA-3g3m-2fjr-6pw4`) | Transitive under `rimraf` (`5.0.10`) | AbortSignal traversal bypass not reachable; OBMS never imports `glob` or passes user patterns to it. | Resolved alongside upstream `rimraf` removal/upgrade. |
| `minimatch` (`9.0.9`, `10.2.6`) | Moderate (`GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`) | `glob` (`9.0.9`) and dev-only `nodemon` (`10.2.6`) | Not directly imported by OBMS; zero untrusted patterns evaluated at runtime. | Resolved via upstream `glob` & `nodemon` updates. |
| `gaxios` (`6.7.1`, `7.1.3`) | Moderate | `@google-cloud/storage` / `gcp-metadata` / `google-auth-library` | Bucket storage is unused in OBMS; metadata calls target fixed GCP endpoints only. | Resolved when `@google-cloud/storage` adopts `gaxios >= 7.x` cleanly. |
| `gcp-metadata` (`8.1.4`) | Moderate | `@google-cloud/firestore-api` -> `google-auth-library` -> `gcp-metadata` | Communicates solely with fixed metadata endpoints inside GCP environments. | Resolved with upstream Google SDK updates. |
| `uuid` (`9.0.1`) | Moderate (`GHSA-w5hq-g745-h8pq`) | `@google-cloud/storage` -> `gaxios` | Affects `v3`/`v5`/`v6` with user-supplied `buf`; OBMS uses Node `crypto.randomUUID()` natively. | Resolved when `@google-cloud/storage` moves off `gaxios@6.x`. |
| `nodemon` (`3.1.14`, dev-only) | Moderate | Dev dependency only (`minimatch`) | Not shipped in production Docker images (`npm ci --omit=dev`) or runtime paths. | Update `nodemon` when upstream pins fixed `minimatch`. |

---

## 4. Verified Targeted Test & Syntax Results

| Check | Scope / Conditions | Exact Observed Result |
|---|---|---|
| `node --check Frontend/assets/js/auth.js`, `Backend/tests/auth.test.js`, `Backend/tests/e2e/obmsBrowserE2E.mjs` | Syntax validation after final edits | **Exit code `0` on all 3 files** |
| `cd Backend; $env:NODE_ENV='test'; $env:DB_MODE='mock'; $env:FIREBASE_AUTH_ENABLED='false'; node --test tests/auth.test.js` | Auth API unit tests + 6 new `returnUrl` security test suites (`DB_MODE=mock`) | **18 passed, 0 failed, 0 skipped** (`12` existing + `6` new tests) |
| `cd Backend; node --test --test-name-pattern="Public Landing\|Login returnUrl security" tests/e2e/obmsBrowserE2E.mjs` | Headless Edge CDP + static `Frontend/` + `DB_MODE=mock` API (`PORT=0`) | **2 passed, 0 failed, 0 skipped** |
| **Pending Full Manual Regression Run** | Complete suites to be executed manually by operator (`npm test`, `npm run test:e2e`, `npm run test:emulator`) | **+7 new tests added** over prior `97`-test baseline (`104` total once full manual run executes) |

---

## 5. Remaining Pre-Deploy Production Requirements

1. Run complete manual regression suites (`npm test`, `npm run test:e2e`, `npm run test:emulator`) and stage final release files before committing.
2. Provision production runtime secrets exclusively via host Secret Manager (`JWT_SECRET`, `FIREBASE_SERVICE_ACCOUNT_KEY` or managed Cloud Run IAM — never commit `.env` or use personal developer ADC on production servers).
3. Publish default-deny Firestore security rules and composite indexes (`firebase deploy --only firestore:rules,firestore:indexes --project obms-d42fd`), run encrypted pre-migration backup (`Backend/scripts/firestoreBackup.js`), and execute production migration / admin bootstrap as documented in [MILESTONE_3_LIVE_FIREBASE_AND_FINAL_TESTING.md](file:///D:/Git-OBMS/OBMS/docs/enhancements/MILESTONE_3_LIVE_FIREBASE_AND_FINAL_TESTING.md).
4. Set `window.OBMS_API_BASE_URL` in [Frontend/assets/js/config.js](file:///D:/Git-OBMS/OBMS/Frontend/assets/js/config.js) before Firebase Hosting deployment if deploying split-hosted, and apply HTTP referrer restrictions to the public Firebase Web API key in Google Cloud Console (`obms-d42fd.web.app` / `obms-d42fd.firebaseapp.com`).
