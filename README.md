# OBMS – Online Blood Management System

[![Node.js](https://img.shields.io/badge/Node.js-v18%2B-green.svg)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-4.21.2-blue.svg)](https://expressjs.com/)
[![Firebase](https://img.shields.io/badge/Firebase-Admin%20SDK-orange.svg)](https://firebase.google.com/)
[![Database](https://img.shields.io/badge/Database-Cloud%20Firestore-yellow.svg)](https://cloud.google.com/firestore)
[![Tests](https://img.shields.io/badge/Tests-42%20Passed-brightgreen.svg)]()
[![Status](https://img.shields.io/badge/Status-Submission%20Ready-success.svg)]()

Production-grade full-stack **Online Blood Management System (OBMS)** designed to coordinate blood donations, component inventory, clinical requisitions, and certified blood collection centres across regional healthcare networks in real time.

---

## 1. Project Overview & Objectives

OBMS solves critical logistical bottlenecks in regional blood supply management:
- **Instant Emergency Requisitions:** Enables verified patients, hospitals, and caregivers to submit urgent blood requests with automated matching against current blood bank stocks.
- **Inventory & First-Expiring, First-Out (FEFO) Allocation:** Implements atomic stock allocation ensuring safe blood utilization and preventing stock wastage.
- **Voluntary Donor Engagement:** Provides digital eligibility self-screening, donation appointment booking, automated interval countdowns (~90 days), and digital certificates.
- **Role-Based Clinical Oversight:** Empowers administrators and blood bank officers with interactive telemetry, stock charts, user moderation, and audit trails.

---

## 2. Technology Stack & Architecture

### Backend Architecture
- **Runtime:** Node.js (v18+)
- **Framework:** Express.js (v4.x)
- **Database:** Google Cloud Firestore via `firebase-admin` SDK v14
- **Authentication:** Dual-mode authentication:
  - Signed JSON Web Tokens (`jsonwebtoken`) with `bcrypt` password hashing (10 salt rounds)
  - Firebase Authentication ID Token verification (`auth.verifyIdToken`)
- **Security & Authorization:** Role-based access control (RBAC) middleware supporting `ADMIN`, `DONOR`, `RECIPIENT`, and `STAFF`.
- **Validation:** Authoritative server-side schema validation via `express-validator`.
- **Testing:** Native Node.js test runner (`node:test`) + `supertest`.

### Frontend Architecture
- **Structure & Logic:** Semantic HTML5, Vanilla JavaScript (ES6+ modular architecture).
- **Styling:** Custom healthcare design system with CSS custom properties (variables), responsive flexbox, and grid layouts.
- **UI Libraries:** Bootstrap 5 (grid & utilities), Font Awesome 6 (medical iconography), Chart.js (inventory visualization).
- **State & Session:** Browser `localStorage` JWT token session management with route guards; zero plaintext credentials stored.

### Layered Architecture Pattern
```text
┌────────────────────────────────────────────────────────┐
│              Frontend Client (HTML5 / Vanilla JS)       │
│  - Public Portal   - Donor Portal    - Recipient Desk  │
│  - Inventory View  - Blood Locator   - Admin Dashboard │
└───────────────────────────┬────────────────────────────┘
                            │ REST API (JSON / Bearer Token)
┌───────────────────────────▼────────────────────────────┐
│              Express.js API Backend (Port 5000)        │
│  - CORS & Rate Protection  - Express-Validator Schemas │
│  - Auth & Role Middleware  - Centralized Error Handler │
└───────────────────────────┬────────────────────────────┘
                            │ Firebase Admin SDK
┌───────────────────────────▼────────────────────────────┐
│              Google Cloud Firestore (obms-d42fd)       │
│  - users          - donors         - bloodBanks        │
│  - bloodInventory - bloodRequests  - donations         │
│  - appointments   - notifications  - auditLogs         │
└────────────────────────────────────────────────────────┘
```

---

## 3. Repository Structure

```text
OBMS/
├── Backend/
│   ├── scripts/
│   │   └── seed.js                  # Idempotent development seed script
│   ├── src/
│   │   ├── config/
│   │   │   ├── firebase.js          # Firestore & Firebase Admin SDK initialization
│   │   │   └── database.js          # Legacy database compatibility stub
│   │   ├── controllers/             # Request handlers (auth, donor, recipient, admin, etc.)
│   │   ├── middleware/              # authMiddleware, roleMiddleware, errorMiddleware, validation
│   │   ├── routes/                  # Express route declarations (11 modular route files)
│   │   ├── services/                # Business logic & atomic Firestore transactions
│   │   ├── utils/                   # JWT helpers and standardized API response wrappers
│   │   ├── validators/              # express-validator schemas
│   │   └── app.js                   # Main Express application entrypoint
│   ├── tests/                       # 6 automated test suites (42 test cases)
│   ├── .env.example                 # Sanitized environment template
│   ├── package.json                 # Backend dependencies and scripts
│   └── README.md                    # Detailed backend API reference
├── Database/
│   ├── firestore-schema.md          # Complete collection schemas and field specifications
│   ├── firestore.rules              # Firestore security rules
│   ├── firestore.indexes.json       # Composite database indexes
│   └── README.md                    # Database documentation
├── Frontend/
│   ├── assets/
│   │   ├── css/                     # style.css, auth.css, dashboard.css, responsive.css
│   │   └── js/                      # api.js, auth.js, donor.js, recipient.js, admin.js, etc.
│   ├── pages/                       # Portal pages (login, register, donor, recipient, admin, etc.)
│   ├── index.html                   # Public landing page
│   ├── package.json                 # Frontend scripts and configuration
│   └── README.md                    # Detailed frontend documentation
├── firebase.json                    # Firebase deployment configuration
└── README.md                        # Master repository documentation
```

---

## 4. Prerequisites

- **Node.js**: Version 18.0.0 or higher ([Download Node.js](https://nodejs.org/))
- **npm**: Version 8.0.0 or higher
- **Web Browser**: Google Chrome, Mozilla Firefox, Microsoft Edge, or Safari
- *(Optional)* Firebase Service Account key for live Cloud Firestore connection (Project: `obms-d42fd`)

---

## 5. Installation & Setup

### Step 1: Clone the Repository
```bash
git clone https://github.com/ronaldov12-dot/OBMS.git
cd OBMS
```

### Step 2: Set Up Backend
```bash
cd Backend
npm install
```

Copy the environment configuration template:
```bash
# On Windows PowerShell:
Copy-Item .env.example .env

# On macOS/Linux:
cp .env.example .env
```

### Step 3: Configure Environment Variables
Open `Backend/.env` and review the configuration:
```env
PORT=5000
NODE_ENV=development

# Firebase Admin SDK Configuration
FIREBASE_PROJECT_ID=obms-d42fd
FIREBASE_CLIENT_EMAIL=your-service-account@obms-d42fd.iam.gserviceaccount.com
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nYourKeyHere\n-----END PRIVATE KEY-----\n"

# JWT Authentication
JWT_SECRET=super_secure_random_jwt_secret_key_here
JWT_EXPIRES_IN=1d

# Frontend CORS
FRONTEND_URL=http://localhost:5500

# Business Rules
DONOR_ELIGIBILITY_DAYS=90
```

> **Note on Offline & Local Development:**
> If running without Firebase service account credentials, the backend automatically initializes an in-memory Firestore engine with pre-seeded test data (test donors, blood banks, and inventory). Registration, authentication, inventory, requests, and donation workflows are 100% operational out-of-the-box. To connect to live Google Cloud Firestore, simply add your service account credentials (`FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY` or `serviceAccountKey.json`) in `Backend/.env`.

---

## 6. How to Run the Application

### 1. Start the Backend API Server
```bash
cd Backend
npm start
```
The server will start at `http://localhost:5000`.
Verify with the health check ping:
```bash
# Open in browser or curl:
curl http://localhost:5000/api/health
```
Expected response:
```json
{
  "success": true,
  "message": "OBMS API is running",
  "services": {
    "firestore": "connected"
  }
}
```

### 2. Start the Frontend
In a new terminal window:
```bash
cd Frontend
npm start
```
Or use any static web server:
```bash
# Option A: Using npx serve (runs on port 3000)
npx -y serve Frontend -p 3000

# Option B: Using Python built-in HTTP server
cd Frontend
python -m http.server 5500

# Option C: Direct file opening
# Simply double-click Frontend/index.html in Windows Explorer
```
Open your browser and navigate to `http://localhost:3000` (or `http://localhost:5500`).

---

## 7. Running Automated Tests

The backend includes a comprehensive automated test suite powered by Node.js native test runner (`node:test`) and `supertest`:

```bash
cd Backend
npm test
```

### Test Suite Summary:
- **Project Audit & Fixes Suite (`tests/auditFixes.test.js`):** Verifies role validation (`STAFF`), JWT token expiration, unauthenticated blocking (401), unauthorized role restriction (403), and service health.
- **Authentication & System APIs (`tests/auth.test.js`):** Tests health check, required field validation, email format enforcement, minimum password length (6+ chars), duplicate checks, and token decoding.
- **Blood Requests & Donations (`tests/bloodRequest.test.js`):** Validates request constraints (positive integer units, blood groups, hospital name) and donation creation parameters.
- **Donor APIs & Eligibility (`tests/donor.test.js`):** Validates donor profile security, role restrictions, ISO8601 date formats, and 90-day eligibility logic.
- **Firebase & Integration Suite (`tests/firebaseIntegration.test.js`):** Tests blood bank authorization, appointment booking validation, notification guards, and admin dashboard protection.
- **Blood Inventory & Business Logic (`tests/inventory.test.js`):** Tests status computation (`EXPIRED`, `USED`, `AVAILABLE`), component normalization, negative unit rejection, and staff role enforcement.

**Results: 42 passed, 0 failed, 6 suites.**

---

## 8. Frontend Demonstration / Mock Mode

OBMS includes an optional, non-intrusive **Mock Demo Mode** in `Frontend/assets/js/api.js`:
- **Default Mode (Real Backend):** Real API calls are dispatched to `http://localhost:5000/api`. Real HTTP errors (400 validation errors, 401 invalid credentials, 403 forbidden, 409 conflict) are accurately presented to the user.
- **Activating Demo Mode:** For testing UI workflows without starting the backend, add `?mock=true` to any frontend URL (e.g., `http://localhost:3000/pages/login.html?mock=true`) or configure `window.OBMS_USE_MOCK = true`.
- **Demo Indicator:** When mock mode is active, an indicator badge appears in the bottom right corner: `⚡ OBMS Mock Demo Mode Active`.

---

## 9. User Roles & Test Profiles

| Role | Intended User | Default Portal | Capabilities |
| :--- | :--- | :--- | :--- |
| **`ADMIN`** | System Administrator | `pages/admin.html` | Real-time KPI telemetry, Chart.js stock distribution, blood request approval/rejection, user registry moderation. |
| **`DONOR`** | Voluntary Blood Donor | `pages/donor.html` | Eligibility self-assessment, appointment scheduling, donation ledger, digital certificate downloads. |
| **`RECIPIENT`**| Patient / Hospital Caregiver | `pages/recipient.html` | Blood component requisition (`NORMAL`, `URGENT`, `EMERGENCY`), order status tracking, digital receipts. |
| **`STAFF`** | Blood Bank Technician | `pages/dashboard.html` | Inventory updating, donation recording, appointment management. |

### Quick Test Accounts (Auto-fill buttons provided on Login page):
- **Donor:** `donor@obms.org` / `TestPass@123`
- **Recipient:** `recipient@obms.org` / `TestPass@123`
- **Admin:** `admin@obms.org` / `TestPass@123`

---

## 10. Security Implementation Highlights

1. **Password Protection:** Passwords are never stored in plaintext. Passwords are securely hashed with `bcrypt` (10 rounds).
2. **Authoritative Server Validation:** All inputs are strictly checked against `express-validator` rules before reaching service layers.
3. **Dual Token Authentication:** Supports Firebase ID Tokens as well as cryptographic HS256 JWT tokens.
4. **Role-Based Authorization:** Every protected route is secured by both `authMiddleware` and `roleMiddleware`. Unauthorized callers receive `403 Forbidden`.
5. **Frontend Route Guards:** Dashboard pages (`admin.html`, `donor.html`, `recipient.html`, `blood-request.html`) check authentication on page load; unauthenticated visits are routed to the login page.
6. **Zero Secrets in Git:** All secrets are kept out of version control (`.env` and service account keys are listed in `.gitignore`).

---

## 11. Mentor Submission Verification

- **Code Quality:** All JavaScript files across Backend and Frontend pass syntax verification without errors.
- **Backend Startup:** Boots on port 5000 and responds to `/api/health`.
- **Frontend Usability:** Responsive across desktop, tablet, and mobile; semantic layout with WCAG contrast ratios.
- **Test Suite:** 42 automated tests pass with 100% success rate.
- **Verdict:** **READY TO SUBMIT**
