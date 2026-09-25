# OBMS – Online Blood Management System (Frontend)

Production-grade, responsive frontend application for the **Online Blood Management System (OBMS)**. Designed for voluntary blood donors, patients/recipients, medical officers, blood bank coordinators, and system administrators.

---

## 1. Project Overview

OBMS coordinates blood donations, component inventory, and urgent transfusion requisitions across regional healthcare networks in real-time.

### Key Capabilities:
- **Public Portal:** Clean healthcare presentation highlighting mission statistics, process workflows, emergency hotlines, and inventory lookup.
- **Authentication & Security:** Client-side form validation, role management, password strength scoring, and JWT session handling without storing passwords.
- **Donor Portal:** Eligibility self-screening quiz, donation history ledger, countdown to next eligible donation date, and digital certificate downloads.
- **Recipient & Hospital Portal:** Patient blood requisition submissions with urgency classification (`NORMAL`, `URGENT`, `EMERGENCY`), active order live-tracking, and digital receipt generation.
- **Blood Availability & Inventory:** Live stock view across 8 blood groups (`A+`, `A-`, `B+`, `B-`, `AB+`, `AB-`, `O+`, `O-`) and components (Whole Blood, PRBC, Platelets, FFP, Cryoprecipitate).
- **Blood Bank Locator:** Directory of accredited collection centers with opening hours, contact details, and direct requisition routing.
- **Executive Administration Dashboard:** Real-time KPI counters, Chart.js stock distribution visuals, pending request authorization, and user registry oversight.

---

## 2. Directory Structure

```text
Frontend/
│
├── assets/
│   ├── css/
│   │   ├── style.css           # Global theme tokens, typography, navbar, hero, cards, footer, UI states
│   │   ├── auth.css            # Authentication cards, form controls, role selector, password meter
│   │   ├── dashboard.css       # Sidebar, topbar, KPI metrics, healthcare tables, modal dialogs
│   │   └── responsive.css      # Breakpoints for 320px, 768px, 1024px, 1440px+, mobile navigation
│   │
│   ├── js/
│   │   ├── main.js             # Navigation drawers, toast alerts, form validation utilities, badge renderers
│   │   ├── api.js              # Standardized API client (fetch wrapper, JWT headers, mock fallback)
│   │   ├── auth.js             # Token & user session handling, role-based route guards
│   │   ├── dashboard.js        # User dashboard controller (metrics, recent activities)
│   │   ├── donor.js            # Donor portal controller (metrics, eligibility, certificates)
│   │   ├── recipient.js        # Recipient controller (active requests, history, stock glance)
│   │   ├── blood-bank.js       # Blood bank directory controller (search, city filter, details modal)
│   │   ├── inventory.js        # Inventory controller (group cards, multi-criteria filtering)
│   │   ├── donation.js         # Donation appointment booking & clinical eligibility checker
│   │   └── admin.js            # Admin dashboard controller (KPI telemetry, Chart.js, moderation)
│   │
│   ├── images/                 # Image assets
│   └── icons/                  # Icon assets
│
├── pages/
│   ├── index.html              # Public landing page
│   ├── login.html              # Sign-in portal with test profile autofill
│   ├── register.html           # Full registration form (Donor / Recipient)
│   ├── forgot-password.html    # Password recovery dispatch
│   ├── dashboard.html          # Centralized user overview
│   ├── donor.html              # Donor management dashboard
│   ├── recipient.html          # Recipient order & tracking dashboard
│   ├── blood-banks.html        # Blood bank directory & locator
│   ├── blood-request.html      # Official blood requisition form
│   ├── donation.html           # Voluntary donation booking & screening
│   ├── inventory.html          # Real-time blood stock ledger
│   └── admin.html              # Executive administrator dashboard
│
├── css/
│   └── style.css               # Legacy compatibility stylesheet
├── js/
│   └── script.js               # Legacy compatibility script
├── index.html                  # Root landing page (links to pages and assets)
└── README.md                   # Frontend documentation
```

---

## 3. Technology Stack

- **HTML5:** Semantic, accessible markup conforming to modern W3C standards.
- **CSS3:** Custom healthcare design system with native CSS variables, flexbox, CSS grid, and responsive media queries.
- **JavaScript (ES6+):** Pure vanilla modular JavaScript without bulky framework dependencies.
- **Bootstrap 5 (CDN):** Grid and utility classes for bulletproof responsiveness.
- **Font Awesome 6 (CDN):** Medical, healthcare, and directional iconography.
- **Chart.js (CDN):** Lightweight canvas chart visualization for the admin dashboard.

---

## 4. How to Run Locally

The frontend is completely static and can be served using any local web server or opened directly in a web browser.

### Option A: VS Code Live Server / Static Web Server
1. In VS Code, right-click `Frontend/index.html` or `Frontend/pages/index.html` and select **"Open with Live Server"**.
2. Or use Python's built-in HTTP server:
   ```bash
   cd Frontend
   python -m http.server 3000
   ```
3. Open your browser and navigate to `http://localhost:3000`.

### Option B: Node.js (npx serve or http-server)
```bash
npx -y serve Frontend -p 3000
```

### Option C: Direct File Opening
You can double-click `Frontend/index.html` directly to open it in Chrome, Edge, Firefox, or Safari.

---

## 5. Backend REST API Integration

### Base URL Configuration
The API layer is centralized in `assets/js/api.js`. The default configuration is:

```javascript
const API_CONFIG = {
  BASE_URL: window.OBMS_API_BASE_URL || "http://localhost:5000/api",
  TIMEOUT_MS: 8000,
  USE_MOCK_FALLBACK: true
};
```

### How to Change the Backend URL
You can change the backend URL in one of two ways:
1. **Via Window Global Variable (No code edit required):**
   Add a `<script>` tag before `api.js` in your HTML:
   ```html
   <script>
     window.OBMS_API_BASE_URL = "https://your-production-domain.com/api";
   </script>
   ```
2. **Directly in `assets/js/api.js`:**
   Modify line 12:
   ```javascript
   BASE_URL: "https://your-backend-api.com/api",
   ```

### API Endpoints Used

| Method | Endpoint | Description | Frontend Handler |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/login` | Authenticate user & return JWT token | `OBMS_API.login(credentials)` |
| `POST` | `/api/auth/register` | Register new Donor or Recipient | `OBMS_API.register(userData)` |
| `POST` | `/api/auth/forgot-password` | Send password reset email | `OBMS_API.forgotPassword(email)` |
| `GET` | `/api/users/profile` | Retrieve authenticated profile | `OBMS_API.getProfile()` |
| `GET` | `/api/blood/inventory` | Retrieve stock levels by group & component | `OBMS_API.getBloodInventory(filters)` |
| `GET` | `/api/blood-banks` | Retrieve directory of blood centers | `OBMS_API.getBloodBanks(filters)` |
| `POST` | `/api/blood-requests` | Create urgent or scheduled blood request | `OBMS_API.createBloodRequest(data)` |
| `GET` | `/api/blood-requests` | List blood requests with filter params | `OBMS_API.getBloodRequests(params)` |
| `POST` | `/api/donations` | Book voluntary donation appointment | `OBMS_API.createDonation(data)` |
| `GET` | `/api/donations` | List donation history & sessions | `OBMS_API.getDonations(params)` |
| `GET` | `/api/admin/stats` | Executive operational telemetry | `OBMS_API.getAdminStats()` |
| `GET` | `/api/admin/users` | Platform users directory | `OBMS_API.getAdminUsers()` |

### Seamless Offline / Development Fallback:
To allow the frontend team and QA to test all pages, modals, filters, and forms immediately without waiting for the backend to start up, `assets/js/api.js` automatically falls back to structured mock data if the backend server at `http://localhost:5000/api` is unreachable. When the backend goes live, requests connect to the real REST API automatically!

---

## 6. Browser Requirements

Tested and fully supported on:
- Google Chrome (v90+)
- Mozilla Firefox (v88+)
- Microsoft Edge (v90+)
- Apple Safari (v14+)
- Mobile browsers (Chrome for Android, iOS Safari)

---

## 7. Security & Accessibility

- **No Stored Passwords:** Client state only caches non-sensitive profile info and JWT tokens. Passwords and credentials are never stored in `localStorage` or `sessionStorage`.
- **Accessible UI:** High-contrast color ratios, semantic HTML tags (`<header>`, `<nav>`, `<main>`, `<section>`, `<aside>`, `<footer>`, `<article>`), explicit form `<label>` associations, and ARIA attributes.
- **Client Validation for UX:** Input validation is applied on the client for instant user guidance. The frontend is built knowing the backend will perform independent authoritative security validation.
