# OBMS — Online Blood Management System (v4.0.2)

[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Express.js](https://img.shields.io/badge/Express-4.21%20(%204.22.3%20)-000000?style=flat-square&logo=express&logoColor=white)](https://expressjs.com/)
[![Firebase Auth](https://img.shields.io/badge/Firebase-Auth%20%26%20Hosting-FFCA28?style=flat-square&logo=firebase&logoColor=black)](https://firebase.google.com/)
[![Cloud Firestore](https://img.shields.io/badge/Database-Cloud%20Firestore-4285F4?style=flat-square&logo=googlecloud&logoColor=white)](https://cloud.google.com/firestore)
[![Automated Tests](https://img.shields.io/badge/Tests-151%20Passed-16A34A?style=flat-square)](#automated-testing-results)
[![Release Audit](https://img.shields.io/badge/Release-v4.0.2-C1121F?style=flat-square)](#production-deployment-architecture)

A full-stack blood coordination platform built for controlled production deployment, supporting voluntary donors, patients, administrators, and prospective blood bank and hospital organizations through role-scoped portals, atomic inventory allocation, and audited organizational governance.

- **Live Web Application (Firebase Hosting):** [https://obms-d42fd.web.app](https://obms-d42fd.web.app)
- **Production Backend Health API (Render):** [https://obms-backend-0k6j.onrender.com/api/health](https://obms-backend-0k6j.onrender.com/api/health)

![OBMS Public Landing Page](docs/screenshots/landing-hero.png)

---

## Table of Contents

- [Problem Statement & Solution](#problem-statement--solution)
- [Key Features & Supported User Roles](#key-features--supported-user-roles)
- [Technology Stack](#technology-stack)
- [System Architecture](#system-architecture)
- [Major Application Workflows](#major-application-workflows)
- [Application Screenshots](#application-screenshots)
- [Repository Structure](#repository-structure)
- [Local Installation & Setup](#local-installation--setup)
- [Environment Configuration](#environment-configuration)
- [API & Database Overview](#api--database-overview)
- [Authentication & Security Architecture](#authentication--security-architecture)
- [Automated Testing Results](#automated-testing-results)
- [Production Deployment Architecture](#production-deployment-architecture)
- [Known Limitations & External Dependencies](#known-limitations--external-dependencies)
- [Team Collaboration](#team-collaboration)

---

## Problem Statement & Solution

### Real-World Problem
Fragmented blood supply coordination creates delays across blood donation, component screening, inventory tracking, and emergency hospital requisitions:
- Donors and patients often interact through disconnected tools with inconsistent visibility into which facilities are verified or hold screening-cleared, unexpired units.
- Unstocked blood requests are frequently left without structured status updates, waitlisting, or inter-facility referrals.
- Accepting institutional staff without isolated organization scoping or independent license review introduces data-isolation and privilege-escalation risks.

### Proposed Solution
OBMS provides a unified public member experience alongside isolated operational portals backed by server-side RBAC, deny-all client Firestore security rules, and transactional inventory control:
- **Unified Public Account (`USER`):** Single registration flow allowing any verified member to both schedule voluntary donations and submit or track blood requests.
- **Independent Organization Onboarding & Scoped Access:** Blood banks and hospitals apply with license details, undergo independent administrator review, and invite staff via SHA-256 hashed, email-bound invitations scoped strictly to their approved organization.
- **Quarantine-to-Release & Atomic FEFO Allocation:** Newly logged blood batches enter `QUARANTINE` pending TTI screening clearance (`AVAILABLE`); blood request approval deducts cleared, unexpired units atomically via Firestore transactions (First-Expiring, First-Out) and restores stock upon cancellation.
- **Decoupled Request Coordination:** When matching stock is unavailable at a target centre, staff and administrators can acknowledge requests, mark them `WAITING_FOR_STOCK`, refer them to verified stocked centres, message requesters in-app, and track physical hospital receipt (`confirm-receipt`).

---

## Key Features & Supported User Roles

| Role | Default Portal | Core Capabilities & Boundaries |
| :--- | :--- | :--- |
| **`USER`** *(plus legacy `DONOR` & `RECIPIENT`)* | [dashboard.html](Frontend/pages/dashboard.html) | Unified portal for donor onboarding, donation appointment booking/cancellation, blood request submission & tracking, coordination messages, notifications, and pending staff invite acceptance. |
| **`STAFF` / `BLOOD_BANK`** | [staff.html](Frontend/pages/staff.html) | Facility-scoped blood bank operations: appointment confirmation/rescheduling/cancellation, donation logging, quarantine inventory release (`TTI` gate), atomic FEFO request approval/referral/fulfillment, donor ledger, CSV export, and manager team/invite controls. |
| **`HOSPITAL`** | [hospital.html](Frontend/pages/hospital.html) | Organization-scoped coordination portal: blood requisition submission (`requesterOrgId`), cleared regional stock & verified bank search, coordinator messaging, verified referral lookup, physical receipt confirmation, and hospital team management. |
| **`ADMIN`** | [admin.html](Frontend/pages/admin.html) | Platform governance console: user & role moderation, blood bank verification (blocking synthetic records like `TEST_BANK_001`), organization onboarding review queue (`VERIFY`, `REQUEST_CORRECTION`, `REJECT`, `SUSPEND`, `REACTIVATE`), **Organization Operations** oversight without facility impersonation, paginated & redacted audit logs, and system health telemetry. |

Additional public entry points: Landing page ([index.html](Frontend/index.html)), Verified Blood Availability ([inventory.html](Frontend/pages/inventory.html)), Blood Banks Directory ([blood-banks.html](Frontend/pages/blood-banks.html)), and Organization Onboarding ([organization-onboarding.html](Frontend/pages/organization-onboarding.html)).

---

## Technology Stack

- **Backend:** Node.js (`>=22.0.0`), Express (`^4.21.2` / `4.22.3`), `express-validator` (`^7.2.1` / `7.3.2`), `bcrypt` (`^6.0.0` / `6.0.0`), `jsonwebtoken` (`^9.0.2` / `9.0.3`), `cors` (`^2.8.5` / `2.8.6`), `dotenv` (`^16.4.7` / `16.6.1`), `firebase-admin` (`^14.5.0` / `14.5.1`)
- **Database & Auth:** Google Cloud Firestore (`asia-south2`), Firebase Authentication, Firebase Emulator Suite (Auth & Firestore)
- **Frontend:** Semantic HTML5, Vanilla ES6+ JavaScript, Bootstrap `5.3.2`, Chart.js `4.4.0`, Font Awesome `6.4.2`, Custom CSS Design System (`Plus Jakarta Sans`)
- **Hosting & Infrastructure:** Firebase Hosting (Frontend static CDN + security headers) and Render (Backend Node.js web service)
- **Testing:** Native Node.js test runner (`node:test`), `supertest` (`^7.3.0` / `7.3.0`), `nodemon` (`^3.1.9` / `3.1.14`, dev), Headless Microsoft Edge via Chrome DevTools Protocol (CDP), Firebase Local Emulator Suite

---

## System Architecture

```mermaid
flowchart LR
    U["Public User / Donor / Recipient"] --> FH["Firebase Hosting - Static Frontend (HTML, CSS, JS)"]
    S["Blood Bank Staff / Coordinator"] --> FH
    H["Hospital Coordinator"] --> FH
    A["System Administrator"] --> FH

    FH -->|"Firebase Web SDK Auth"| FA["Firebase Authentication (ID Tokens and Verification)"]
    FH -->|"HTTPS REST API + Bearer Token"| R["Render Node.js Backend (Express API and RBAC)"]

    R -->|"Verify ID Token / Revocation"| FA
    R -->|"Firebase Admin SDK (Server-Only)"| FS["Cloud Firestore (Deny-All Client Rules)"]
    R -.->|"Fails Closed Without SMTP"| EM["Email OTP Adapter / Verification Link Fallback"]
```

All browser clients are denied direct Cloud Firestore access (`allow read, write: if false;` in [firestore.rules](Database/firestore.rules)); every read, transaction, notification, and audit event passes exclusively through Express middleware and service-layer authorization checks.

---

## Major Application Workflows

1. **Unified Account Onboarding & Verification:**
   Public registration ([register.html](Frontend/pages/register.html)) creates a single `USER` identity with client validation and Firebase email verification ([verify-email.html](Frontend/pages/verify-email.html)), followed by idempotent server-side synchronization (`POST /api/auth/firebase-sync`) blocking self-assigned privileged roles.
2. **Organization Onboarding & Scoped Invitations:**
   Signed-in representatives submit facility details and license numbers ([organization-onboarding.html](Frontend/pages/organization-onboarding.html)). Administrators review, request corrections, reject, verify, suspend, or reactivate applications. Approved organization managers issue email-bound staff invitations (`tokenHash`), while `authMiddleware` enforces active verified organization status on every privileged request.
3. **Donation Appointment Lifecycle & Quarantine Screening:**
   Verified donors book future slots at verified open blood banks (`BOOKED`). Operators can confirm valid future slots, reschedule overdue slots (`RESCHEDULE_APPOINTMENT` notification + audit), log donations, store new inventory batches in `QUARANTINE`, and release units to `AVAILABLE` only after screening clearance.
4. **Blood Request Coordination & Atomic Allocation:**
   Hospitals and public requesters submit requests (`PENDING`). When cleared unexpired stock exists, operators execute atomic FEFO deduction (`APPROVED`) and fulfillment (`FULFILLED`), followed by optional hospital receipt confirmation (`confirm-receipt`). When stock is unavailable, operators coordinate via `ACKNOWLEDGE`, `WAITING_FOR_STOCK`, `REFER` (to stocked verified banks), and persistent `bloodRequestMessages` threads.

---

## Application Screenshots

All screenshots below use synthetic demonstration accounts and test data; zero personal user records or credentials are shown.

### Public Member Portal & Organization Onboarding
| Unified Member Dashboard | Organization Onboarding |
| :---: | :---: |
| ![Unified Member Dashboard](docs/screenshots/member-dashboard.png) | ![Organization Onboarding](docs/screenshots/organization-onboarding.png) |

### Blood Bank Staff & Hospital Coordination Portals
| Blood Bank Staff Portal | Hospital Coordination Portal |
| :---: | :---: |
| ![Staff Portal](docs/screenshots/staff-portal.png) | ![Hospital Portal](docs/screenshots/hospital-portal.png) |

### Administrator Console & Organization Operations Oversight
| Admin Console Overview | Admin Organization Operations |
| :---: | :---: |
| ![Admin Console Overview](docs/screenshots/admin-console.png) | ![Admin Organization Operations](docs/screenshots/admin-org-operations.png) |

---

## Repository Structure

```text
OBMS/
├── Backend/
│   ├── scripts/                   # Dry-run migration, backup/restore, test runner, seed utilities
│   ├── src/
│   │   ├── config/                # Firebase Admin init & local mock Firestore adapter
│   │   ├── controllers/           # Route controllers (auth, admin, org, request, inventory, etc.)
│   │   ├── middleware/            # Auth (Firebase/JWT), RBAC, rate-limiting, validation, errors
│   │   ├── routes/                # 12 modular Express route definitions
│   │   ├── services/              # Business logic, FEFO transactions, coordination, OTP, audits
│   │   ├── utils/                 # Facility safety guards, JWT, proxy validation, responses
│   │   └── validators/            # Authoritative express-validator request schemas
│   ├── tests/                     # 14 unit/API suites (11 files) + e2e/ (Edge CDP) + emulator/ (Firebase)
│   ├── .env.example               # Safe environment variable template
│   ├── package.json
│   └── render.yaml                # Production Render Web Service blueprint/config
├── Database/
│   ├── firestore.rules            # Deny-all direct client access security rules (14 collections)
│   ├── firestore.indexes.json     # 23 composite indexes for queries and FEFO sorting
│   └── firestore-schema.md        # Firestore collection & schema reference
├── Frontend/
│   ├── assets/
│   │   ├── css/                   # Custom design system (style, auth, dashboard, responsive)
│   │   └── js/                    # Config, API client, auth guards, portal controllers
│   ├── pages/                     # 16 portal & directory pages (admin, staff, hospital, user, org)
│   └── index.html                 # Public landing page
├── docs/
│   ├── screenshots/               # Curated portfolio UI captures
│   ├── audit/                     # Codebase discovery reports
│   ├── enhancements/              # Milestone implementation reports
│   └── product-redesign/          # OBMS v3.x acceptance & production release audit reports
└── firebase.json                  # Hosting, headers, cache-control, emulator & Firestore config
```

---

## Local Installation & Setup

### Prerequisites
- **Node.js** `>= 22.0.0` and **npm**
- *(Optional, for Emulator integration tests)* **Firebase CLI** (`firebase-tools`) & Java Runtime (required by Firestore Emulator)
- *(Optional, for browser E2E suites)* **Microsoft Edge** (used via Chrome DevTools Protocol in automated E2E tests)

### 1. Clone, Install & Configure Backend
```powershell
git clone https://github.com/ronaldov12-dot/OBMS.git
Set-Location OBMS\Backend
npm install
Copy-Item .env.example .env
```

### 2. Start Backend & Static Frontend
Run Backend from the `Backend/` directory (defaults to `DB_MODE=mock` when cloud credentials are omitted, or configure `DB_MODE=emulator` / `cloud`):
```powershell
npm start
```

From the repository root in a separate terminal, serve `Frontend/`:
```powershell
Set-Location ..
npx -y serve Frontend -p 5500
```
Open `http://127.0.0.1:5500` in your browser. Verify the API at `http://localhost:5000/api/health`.

---

## Environment Configuration

Configure `Backend/.env` using safe placeholders (never commit `.env` or service account keys). With `DB_MODE=mock` and `FIREBASE_AUTH_ENABLED=false`, OBMS runs locally without Firebase credentials using seeded in-memory mock data and HS256 JWT authentication:

```env
PORT=5000
NODE_ENV=development
DB_MODE=mock                              # mock | emulator | cloud
FIREBASE_AUTH_ENABLED=false               # Set true with Firebase Web/Admin config below for emulator or cloud

# Security, CORS & Rate Limiting
JWT_SECRET=replace-with-random-string-at-least-32-chars
JWT_EXPIRES_IN=1d
FRONTEND_URL=http://localhost:5500,http://127.0.0.1:5500
TRUST_PROXY=false                         # Set to 1 behind Render single edge proxy in production
DONOR_ELIGIBILITY_DAYS=90

# Optional Cloud Firestore & Firebase Auth (required only for DB_MODE=cloud or FIREBASE_AUTH_ENABLED=true)
# FIREBASE_PROJECT_ID=your-firebase-project-id
# FIREBASE_REQUIRE_EMAIL_VERIFICATION=true
# FIREBASE_CLIENT_EMAIL=firebase-adminsdk@your-project.iam.gserviceaccount.com
# FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nYOUR_PRIVATE_KEY\n-----END PRIVATE KEY-----\n"
# FIREBASE_WEB_API_KEY=your-firebase-web-api-key
# FIREBASE_WEB_AUTH_DOMAIN=your-project.firebaseapp.com
# FIREBASE_WEB_APP_ID=1:000000000000:web:exampleappid
# FIREBASE_WEB_MESSAGING_SENDER_ID=000000000000

# Optional Transactional Email Provider (for 6-digit Email OTP; fails closed if omitted)
# EMAIL_PROVIDER=resend
# EMAIL_FROM=no-reply@your-verified-domain.com
# RESEND_API_KEY=
```

See [Backend/.env.example](Backend/.env.example) for the complete annotated template.

---

## API & Database Overview

### REST API Endpoints (`Backend/src/routes/`)
| Route Group | Base Path | Responsibilities |
| :--- | :--- | :--- |
| **System & Stats** | `/api/health`, `/api/public/stats` | Health & DB connectivity probe; 30s cached PII-free `.count()` aggregates |
| **Auth & OTP** | `/api/auth` | `/config`, `/register`, `/login`, `/firebase-sync` (tombstone & orphaned admin guards), `/recovery-requests` (`POST`, `GET /me` for verified missing profiles), `/logout`, `/forgot-password`, `/otp/{send,verify,sync}` |
| **Users & Donors / Recipients** | `/api/users`, `/api/donors`, `/api/recipients` | Self-profile updates, self-service account deactivation (`/users/deactivate`), donor medical onboarding, 90-day & clinical deferral eligibility checks |
| **Organizations & Invites** | `/api/organizations` | `/apply`, `/my`, `/switch` (multi-org context), `/:id/resubmit`, `/:id/review` (Admin), `/:id/profile`, `/:id/reports`, `/:id/audit-logs`, `/:id/members`, `/:id/invitations/{,resend,accept,decline}` |
| **Blood Banks & Inventory** | `/api/blood-banks`, `/api/blood/inventory` | Verified listings, slot/blackout config (`/:id/slots`), quarantine creation, TTI clearance release, `/alerts` (expiring & low stock), expiry/discard tracking |
| **Donations & Appointments** | `/api/donations`, `/api/appointments` | Slot capacity & blackout booking, clinical deferral enforcement, future rescheduling, `POST /:id/acknowledge` (completed donations) |
| **Requests & Coordination** | `/api/blood-requests` | Requisitions, atomic FEFO deduction (`APPROVED`), `respond` (`ACKNOWLEDGE`/`WAITING_FOR_STOCK`/`REFER`/`READY_FOR_COLLECTION`/`REQUEST_INFO`), `messages`, `issue` (`bloodIssuances`), idempotent `confirm-receipt` |
| **Notifications & Governance** | `/api/notifications`, `/api/admin` | Preferences (`GET/PUT /preferences`), `PUT /read-all`, delivery failure tracking, account lifecycle (`/account-lifecycle`, `/recovery-requests/:uid/review`, `/users/:uid/restore-profile`, `DELETE /users/:id`), `/integrity-report`, redacted `auditLogs` |

### Cloud Firestore Collections ([firestore-schema.md](Database/firestore-schema.md))
- **Core:** `users`, `donors`, `bloodBanks`, `bloodInventory`, `bloodRequests`, `donations`, `appointments`, `notifications`, `auditLogs`
- **OBMS 3.x / 4.x Additions:** `organizations`, `organizationMembers`, `organizationInvitations`, `bloodRequestMessages`, `emailOtpChallenges`, `bloodIssuances`, `deletedAccounts`, `accountRecoveryRequests`, `notificationDeliveryLogs`
- **Indexes:** `25` composite indexes defined in [firestore.indexes.json](Database/firestore.indexes.json) supporting FEFO allocation, hospital organization queries, invitation lookups, request message threads, unread notifications, and issuance ledgers.

---

## Authentication & Security Architecture

- **Deny-All Client Firestore Rules:** All collections reject direct browser SDK reads/writes (`allow read, write: if false;`).
- **Fail-Closed Auth & Email Guard:** Production rejects legacy JWTs when Firebase Auth is primary, verifies email status server-side, validates `tokenVersion` & Firebase refresh token revocation on logout/suspension, enforces `deletedAccounts` tombstones, blocks silent re-downgrade of deleted privileged profiles (`PRIVILEGED_PROFILE_RECOVERY_REQUIRED`), and forces unverified status if a linked organization is pending, rejected, or suspended.
- **Least-Privilege Operator Recovery CLI:** [recoverAdmin.js](Backend/scripts/recoverAdmin.js) and [auditFirebaseIntegrity.js](Backend/scripts/auditFirebaseIntegrity.js) require verified human Google ADC identities matching `RECOVERY_OPERATOR_ALLOWLIST` (strictly rejecting shared service accounts), live Google Cloud IAM permission verification (`projects.testIamPermissions`), `--confirm-project`, client approval reference, and encrypted AES-256-GCM backup integrity checks before targeted single-admin restoration.

### Administrator Integrity & Recovery Runbook
1. **Read-Only Integrity Audit:** `Set-Location Backend; node scripts/auditFirebaseIntegrity.js` inspects Auth/Firestore parity with masked emails (`ab***@domain`), flagging missing profiles, downgraded provisioned admins, orphaned records, and synthetic `TEST_*` fixtures.
2. **Pre-Change Encrypted Backup:** `node scripts/firestoreBackup.js` exports an AES-256-GCM encrypted snapshot outside the repository (`~/.obms-backups/`) and validates integrity prior to any privileged intervention.
3. **Authorized Recovery (Dry-Run First):** Operators sign in via `gcloud auth application-default login` with verified project IAM permissions (`datastore.entities.*`, `firebaseauth.users.*`), set `$env:RECOVERY_OPERATOR_ALLOWLIST="<verified-operator-email>"`, run `node scripts/recoverAdmin.js --target-uid=<uid> --confirm-project=obms-d42fd --approval-ref=<ref> --reason="<audit-reason>"` to preview, and append `--execute --backup-file=<path>` only after explicit authorization.
4. **Password Reset:** Forgotten administrator passwords are reset out-of-band by the account owner through Firebase Authentication email reset links; no shared/hardcoded passwords or credential bypasses exist.
- **Open-Redirect Hardening:** Centralized `validateReturnUrl()` in [auth.js](Frontend/assets/js/auth.js) enforces a strict route/role allowlist and blocks external URLs, protocol-relative paths, backslashes, control characters, whitespace tricks, and nested percent encoding.
- **Audit Redaction & Anti-Fixture Safeguards:** [auditService.js](Backend/src/services/auditService.js) recursively redacts sensitive keys (`password`, `inviteCode`, `inviteToken`, `tokenHash`, `otp`, `codeHash`); [facilityUtils.js](Backend/src/utils/facilityUtils.js) blocks synthetic fixtures (`TEST_BANK_001`) from verification or public stock visibility; `TRUST_PROXY` rejects unrestricted proxy settings in production.

---

## Automated Testing Results

All 151 automated verification checks passed across backend, headless browser E2E, and live isolated Firebase Auth + Firestore Emulators:

| Suite | Command | Result | What Was Verified |
| :--- | :--- | :---: | :--- |
| **Backend Unit, Validation & Security** | `Set-Location Backend; npm test` | **130 / 130 Passed** | Role-specific registration validation & anti-donor-profile institutional enforcement, missing-profile recovery requests & admin review, permanent deletion tombstones, partial-failure reconciliation & safe re-registration policy, OTP lifecycle, open-redirect defenses, release-matched asset versioning (`v4.0.2`) & cache headers, FEFO transactions, `REQUEST_INFO` / `bloodIssuances`, org onboarding/invitations/multi-org switching, slot blackouts & clinical deferrals, notification prefs, live GCP IAM + allowlist CLI recovery, and audit redaction across 17 suites. |
| **Headless Browser E2E** | `Set-Location Backend; npm run test:e2e` | **10 / 10 Passed** | Landing assets, role-specific multi-step registration (`Individual`, `Hospital`, `Blood Bank`), preserved draft auto-submission across sign-in, multi-viewport responsiveness (`320px`–`1920px`, `100%`–`200%` zoom, increased text sizes, element-overlap checks, mobile drawer & authenticated nav), login `returnUrl` security, staff screening release, Admin Organization Operations & Hospital coordination UI. |
| **Firebase Emulator Suite** | `Set-Location Backend; npm run test:emulator` | **11 / 11 Passed** | Live Auth & Firestore Emulator rules denial, encrypted backup/restore, concurrent FEFO contention, production sync recovery, and full 14-step multi-user acceptance workflow. |
| **Total Automated Checks** | — | **151 / 151 Passed** | Zero failures, zero skipped assertions. |

---

## Production Deployment Architecture

- **Frontend CDN (`obms-d42fd.web.app`):** Deployed via Firebase Hosting serving `Frontend/` ([firebase.json](firebase.json)), with `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Cache-Control: no-cache, must-revalidate` for `/` and `**/*.html`, conservative `public, max-age=86400` caching for CSS/JS under `/assets/`, `Cache-Control: no-store, max-age=0` preserved on [config.js](Frontend/assets/js/config.js), and synchronized `?v=4.0.2` asset versioning (every future frontend release must update `?v=<release>` across all 17 HTML entry points, enforced by automated tests). Root-level `docs/` documentation and screenshots are outside Hosting's `public: "Frontend"` directory.
- **Backend Service (`obms-backend-0k6j.onrender.com`):** Deployed on Render ([render.yaml](Backend/render.yaml)) with `NODE_ENV=production`, `DB_MODE=cloud`, `TRUST_PROXY=1`, strict CORS allowlisting Firebase Hosting origins, and `/api/health` readiness probes.
- **Database Rules & Indexes:** Managed in [Database/firestore.rules](Database/firestore.rules) and [Database/firestore.indexes.json](Database/firestore.indexes.json); audited via non-mutating dry-run helper [migrateV33DryRun.js](Backend/scripts/migrateV33DryRun.js).

---

## Known Limitations & External Dependencies

- **Render Free-Tier Cold-Start Delays:** The production backend (`obms-backend-0k6j.onrender.com`) runs on Render's free plan and spins down during idle periods, introducing an initial wake-up delay (cold start) on the first request before normal response times resume; idempotent `GET` retries in [api.js](Frontend/assets/js/api.js) mitigate transient gateway timeouts during wake-up.
- **Transactional Email OTP Provider:** Custom 6-digit Email OTP delivery (`otpService.js` / `emailService.js`) requires configuring external transactional email credentials (`EMAIL_PROVIDER`, `EMAIL_FROM`, and provider API/SMTP keys). Without those credentials, custom OTP endpoints intentionally return `503`, and OBMS uses **Firebase Authentication verification links** as its active email verification mechanism.
- **Controlled Production Readiness vs Institutional Onboarding:** OBMS supports controlled production deployment workflows, but no real-world licensed blood bank or hospital institutions are currently onboarded or verified in live Firestore (`TEST_BANK_001` remains a non-promotable fixture). Real participating institutions must submit genuine credentials and undergo independent administrator verification, and OBMS does not substitute for laboratory cross-matching or regulatory clinical certification.
- **Deployment Prerequisites for Live `main`:** When deploying updated OBMS 3.3 features to `obms-d42fd`, ensure the 3 new composite indexes (`bloodRequests`, `organizationInvitations`, `bloodRequestMessages`) and updated Firestore rules in `Database/` are deployed ahead of backend/frontend traffic (documented in [OBMS_V3_3_PRODUCTION_RELEASE_AUDIT.md](docs/product-redesign/OBMS_V3_3_PRODUCTION_RELEASE_AUDIT.md)).

---

## Team Collaboration

OBMS was developed as a collaborative engineering effort across multiple contributors (`ronaldov12-dot`, `Dharanidharan0433`, `Dharnish-001`, and `pritheeshs043-spec`), covering backend APIs, Firestore data modeling and security rules, frontend user and institutional portals, security hardening, and automated regression & emulator E2E testing.
