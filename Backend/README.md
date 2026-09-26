# Online Blood Management System (OBMS) – Backend API

RESTful API backend for the Online Blood Management System (OBMS), built with Node.js, Express, Firebase Admin SDK, Cloud Firestore, and JWT.

---

## 1. Technologies & Architecture

- **Runtime**: Node.js (v18+)
- **Framework**: Express.js (v4.x)
- **Database**: Google Cloud Firestore (`firebase-admin` SDK v14)
- **Firebase Project**: `obms-d42fd`
- **Authentication**: Dual Architecture (Firebase Authentication ID Tokens & signed JWT Bearer Tokens with bcrypt)
- **Validation**: `express-validator`
- **CORS**: Configurable cross-origin resource sharing (`cors`)
- **Configuration**: `dotenv`
- **Testing**: Node.js native test runner (`node:test`) + `supertest`

### Architecture Pattern
```
Routes  -->  Controllers  -->  Services  -->  Firestore (Firebase Admin SDK)
  ↑                ↑
Validation     Authentication & Role Middleware (Firebase Admin / JWT)
```

---

## 2. Directory Structure

```
Backend/
├── scripts/
│   └── seed.js                  # Safe development seed script
├── src/
│   ├── config/
│   │   ├── firebase.js          # Firebase Admin SDK & Firestore initialization
│   │   └── database.js          # Legacy database stub (deprecated)
│   ├── controllers/
│   │   ├── adminController.js   # Admin stats and oversight
│   │   ├── appointmentController.js # Appointment scheduling
│   │   ├── authController.js    # Register, login, profile
│   │   ├── bloodBankController.js # Blood bank operations
│   │   ├── bloodRequestController.js # Blood request workflows
│   │   ├── donationController.js # Donation processing
│   │   ├── donorController.js   # Donor profile and eligibility
│   │   ├── inventoryController.js # Blood stock management
│   │   ├── notificationController.js # User notifications
│   │   ├── recipientController.js # Recipient profile and request tracking
│   │   └── userController.js    # User profile updates
│   ├── middleware/
│   │   ├── authMiddleware.js    # Dual Firebase ID token & JWT verification
│   │   ├── errorMiddleware.js   # Centralized error and 404 handlers
│   │   ├── roleMiddleware.js    # Role-based authorization (ADMIN, STAFF, DONOR, RECIPIENT)
│   │   └── validationMiddleware.js # express-validator error formatting
│   ├── routes/
│   │   ├── adminRoutes.js
│   │   ├── appointmentRoutes.js
│   │   ├── authRoutes.js
│   │   ├── bloodBankRoutes.js
│   │   ├── bloodRequestRoutes.js
│   │   ├── donationRoutes.js
│   │   ├── donorRoutes.js
│   │   ├── inventoryRoutes.js
│   │   ├── notificationRoutes.js
│   │   ├── recipientRoutes.js
│   │   └── userRoutes.js
│   ├── services/
│   │   ├── appointmentService.js # Appointment business logic
│   │   ├── auditService.js      # Audit log recorder
│   │   ├── authService.js       # User & Auth management in Firestore
│   │   ├── bloodRequestService.js # Atomic FEFO inventory allocation
│   │   ├── donationService.js   # Donation & atomic inventory addition
│   │   ├── inventoryService.js  # Inventory status & CRUD
│   │   └── notificationService.js # Notification dispatcher
│   ├── utils/
│   │   ├── jwt.js               # Token signing & verification
│   │   └── response.js          # Standardized API response wrappers
│   ├── validators/
│   │   ├── authValidator.js
│   │   ├── bloodRequestValidator.js
│   │   ├── donationValidator.js
│   │   └── donorValidator.js
│   └── app.js                   # Express application setup
├── tests/
│   ├── auth.test.js             # Auth and health check tests
│   ├── bloodRequest.test.js     # Request and donation validation tests
│   ├── donor.test.js            # Donor profile and eligibility tests
│   ├── inventory.test.js        # Inventory status and validation tests
│   └── firebaseIntegration.test.js # Integration suite
├── .env.example
├── .gitignore
├── package.json
└── README.md
```

---

## 3. Installation & Setup

### Prerequisites
- Node.js (v18 or higher)
- Firebase Project: `obms-d42fd`

### Step 1: Install Dependencies
```bash
npm install
```

### Step 2: Environment Configuration
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

Configure your `.env` variables:
```env
# Server
PORT=5000
NODE_ENV=development

# Firebase Admin SDK Configuration
FIREBASE_PROJECT_ID=obms-d42fd
FIREBASE_CLIENT_EMAIL=your-service-account@obms-d42fd.iam.gserviceaccount.com
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nYour\nPrivate\nKey\n-----END PRIVATE KEY-----\n"

# Optional: Firebase Local Emulator
# FIRESTORE_EMULATOR_HOST=localhost:8080
# FIREBASE_AUTH_EMULATOR_HOST=localhost:9099

# JWT Authentication (for local session tokens)
JWT_SECRET=your_super_secret_jwt_key_here
JWT_EXPIRES_IN=1d

# Frontend CORS
FRONTEND_URL=http://localhost:5500

# Business Rules
DONOR_ELIGIBILITY_DAYS=90
```

#### How to Obtain Firebase Service Account Credentials:
1. Open the [Firebase Console](https://console.firebase.google.com/) and select project `obms-d42fd`.
2. Go to **Project Settings** (gear icon) > **Service Accounts**.
3. Under **Firebase Admin SDK**, select **Node.js** and click **Generate new private key**.
4. Copy `client_email` to `FIREBASE_CLIENT_EMAIL` and `private_key` to `FIREBASE_PRIVATE_KEY`.
5. Ensure newline characters (`\n`) are preserved in the private key string.

> **CRITICAL**: Never commit `serviceAccountKey.json` or `.env` files. Both are ignored in `.gitignore`.

### Step 3: Run Seed Script (Optional Development Data)
```bash
npm run seed
```
This populates sample blood banks, initial admin (`admin@obms.org` / `Admin@123`), initial donor (`donor@obms.org` / `Donor@123`), and sample blood inventory batches without overwriting existing data.

### Step 4: Run the Server
```bash
# Production mode
npm start

# Development mode (with auto-reload)
npm run dev
```

### Step 5: Run Tests
```bash
npm test
```

---

## 4. Firestore Collections (Database Source of Truth)

Conforms strictly to `Database/firestore-schema.md`:

| Collection | Document ID | Purpose & Key Fields |
|---|---|---|
| `users` | Auth UID | `userId`, `name`, `email`, `phone`, `role` (`ADMIN`, `STAFF`, `DONOR`, `RECIPIENT`), `dateOfBirth`, `gender`, `address`, `isActive`, `createdAt`, `updatedAt` |
| `donors` | `userId` | `donorId`, `userId`, `bloodGroup`, `weightKg`, `isEligible`, `medicalNotes`, `lastDonationDate`, `totalDonations`, `preferredBloodBankId`, `isActive` |
| `bloodBanks` | Auto-ID | `bankId`, `name`, `address`, `city`, `state`, `contactNumber`, `email`, `operatingStatus` (`OPEN`, `CLOSED`), `operatingHours`, `isActive` |
| `bloodInventory` | Auto-ID | `inventoryId`, `bloodBankId`, `bloodGroup`, `componentType` (`Whole Blood`, `Plasma`, `Platelets`, `Red Blood Cells`), `quantity`, `donationId`, `collectedDate`, `expiryDate`, `status` (`AVAILABLE`, `RESERVED`, `USED`, `EXPIRED`, `DISCARDED`) |
| `bloodRequests` | Auto-ID | `requestId`, `requesterId`, `bloodGroup`, `componentType`, `requiredQuantity`, `bloodBankId`, `urgency` (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`), `requestStatus` (`PENDING`, `APPROVED`, `REJECTED`, `FULFILLED`, `CANCELLED`), `fulfilledByInventoryIds`, `requestedAt`, `approvedAt`, `fulfilledAt` |
| `donations` | Auto-ID | `donationId`, `donorId`, `bloodBankId`, `bloodGroup`, `componentType`, `quantity`, `donationDate`, `donationStatus` (`SCHEDULED`, `COMPLETED`, `DEFERRED`, `CANCELLED`), `appointmentId`, `screeningNotes` |
| `appointments` | Auto-ID | `appointmentId`, `donorId`, `bloodBankId`, `appointmentDate`, `appointmentTime`, `appointmentStatus` (`BOOKED`, `COMPLETED`, `CANCELLED`, `NO_SHOW`), `notes` |
| `notifications` | Auto-ID | `notificationId`, `userId`, `title`, `message`, `type`, `read`, `createdAt` |
| `auditLogs` | Auto-ID | `logId`, `userId`, `action`, `entity`, `entityId`, `metadata`, `timestamp` |

---

## 5. Workflows & Business Rules

### Inventory & First-Expiring, First-Out (FEFO) Allocation
When a blood request is approved or fulfilled (`PUT /api/blood-requests/:id`):
1. An atomic Firestore transaction (`db.runTransaction`) begins.
2. The request is locked and checked for `PENDING` status.
3. Available, unexpired inventory matching `bloodGroup` and `componentType` is fetched.
4. If available quantity < required quantity, the transaction aborts with **HTTP 409 Conflict** (`Insufficient blood inventory`).
5. Inventory batches are sorted by `expiryDate` ascending (FEFO) and deducted across batches.
6. The request's `fulfilledByInventoryIds`, `approvedAt`, and `fulfilledAt` are updated.
7. An audit record is logged, and the requester receives a notification.

### Donation Completion
When a donation is completed (`POST /api/donations` with `status: 'COMPLETED'` or `PUT /api/donations/:id`):
1. The donation status updates to `COMPLETED`.
2. A new `bloodInventory` record is created with auto-calculated expiry (Whole Blood/RBC: 42 days, Platelets: 5 days, Plasma: 365 days).
3. The donor's `lastDonationDate` is updated, and `totalDonations` increments.
4. Duplicate inventory generation on retry is prevented.

---

## 6. API Endpoints Reference

### Health Check
- `GET /api/health` — Returns status and Firestore connection state (`{ success: true, services: { firestore: "connected" } }`)

### Authentication (`/api/auth`)
- `POST /api/auth/register` — Register a new account (`ADMIN`, `DONOR`, `RECIPIENT`, `STAFF`)
- `POST /api/auth/login` — Authenticate and receive session token
- `GET /api/auth/profile` — (Auth required) Get current user profile

### Users (`/api/users`)
- `GET /api/users/profile` — (Auth required) Get user profile
- `PUT /api/users/profile` — (Auth required) Update name, phone, address, demographic data

### Donors (`/api/donors`)
- `GET /api/donors/profile` — (Auth required, DONOR or ADMIN) Get donor profile
- `PUT /api/donors/profile` — (Auth required, DONOR or ADMIN) Update donor information
- `GET /api/donors/donations` — (Auth required) Donor donation history
- `GET /api/donors/eligibility` — (Auth required) Next eligible date calculation based on `DONOR_ELIGIBILITY_DAYS`

### Recipients (`/api/recipients`)
- `GET /api/recipients/profile` — (Auth required, RECIPIENT or ADMIN) Get recipient profile
- `PUT /api/recipients/profile` — (Auth required, RECIPIENT or ADMIN) Update recipient profile
- `GET /api/recipients/requests` — (Auth required) View recipient's own requests

### Blood Banks (`/api/blood-banks`)
- `GET /api/blood-banks` — List blood banks (supports `city`, `state`, `status`, `search`)
- `GET /api/blood-banks/:id` — Blood bank details with available units
- `POST /api/blood-banks` — (ADMIN, STAFF) Register blood bank
- `PUT /api/blood-banks/:id` — (ADMIN, STAFF) Update blood bank

### Blood Inventory (`/api/blood/inventory`)
- `GET /api/blood/inventory` — View inventory (supports `bloodGroup`, `component`, `bloodBankId`, `excludeExpired`)
- `GET /api/blood/inventory/:bloodGroup` — Filter inventory by blood group
- `POST /api/blood/inventory` — (ADMIN, STAFF) Add inventory batch
- `PUT /api/blood/inventory/:id` — (ADMIN, STAFF) Update quantity/status
- `DELETE /api/blood/inventory/:id` — (ADMIN, STAFF) Remove/discard record

### Blood Donations (`/api/donations`)
- `POST /api/donations` — (DONOR, ADMIN, STAFF) Register donation
- `GET /api/donations` — List donations (donors see only their own)
- `GET /api/donations/:id` — Single donation details
- `PUT /api/donations/:id` — (ADMIN, STAFF) Update status (`COMPLETED` triggers atomic inventory addition)

### Appointments (`/api/appointments`)
- `POST /api/appointments` — (DONOR, ADMIN, STAFF) Book appointment
- `GET /api/appointments` — List appointments
- `GET /api/appointments/:id` — Appointment details
- `PUT /api/appointments/:id` — Update appointment time/status
- `DELETE /api/appointments/:id` — Cancel appointment

### Blood Requests (`/api/blood-requests`)
- `POST /api/blood-requests` — (RECIPIENT, ADMIN, STAFF) Create blood request
- `GET /api/blood-requests` — View requests (recipients see only their own)
- `GET /api/blood-requests/:id` — Single request details
- `PUT /api/blood-requests/:id` — Update status (`APPROVED`/`FULFILLED` executes atomic FEFO inventory deduction)
- `DELETE /api/blood-requests/:id` — Cancel request

### Notifications (`/api/notifications`)
- `GET /api/notifications` — (Auth required) Get user notifications
- `PUT /api/notifications/:id/read` — (Auth required) Mark notification as read

### Admin Operations (`/api/admin`)
- `GET /api/admin/dashboard` & `GET /api/admin/stats` — Firestore aggregation statistics
- `GET /api/admin/users` — User management directory
- `GET /api/admin/donations` — System-wide donations
- `GET /api/admin/blood-requests` — System-wide requests
- `GET /api/admin/inventory` — Complete inventory audit

---

## 7. Standard API Response Formats

### Success Response (`200 OK` / `201 Created`)
```json
{
  "success": true,
  "message": "Resource created successfully",
  "data": { ... }
}
```

### Conflict Response (`409 Conflict`)
```json
{
  "success": false,
  "message": "Insufficient blood inventory. Requested: 3 units of O+ (Whole Blood), but only 1 units available.",
  "errors": []
}
```

### Validation Error Response (`400 Bad Request`)
```json
{
  "success": false,
  "message": "Validation failed. Please verify your input.",
  "errors": [
    {
      "field": "blood_group",
      "message": "Invalid blood group specified",
      "value": "INVALID"
    }
  ]
}
```
