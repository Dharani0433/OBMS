# Online Blood Management System (OBMS) – Backend API

RESTful API backend for the Online Blood Management System (OBMS), built with Node.js, Express, MySQL (`mysql2/promise`), JWT, and bcrypt.

---

## 1. Technologies & Architecture

- **Runtime**: Node.js (v18+)
- **Framework**: Express.js (v4.x)
- **Database Driver**: `mysql2/promise` (connection pooling, parameterized queries, and atomic transactions)
- **Authentication**: JSON Web Tokens (`jsonwebtoken`) & password hashing (`bcrypt`)
- **Validation**: `express-validator`
- **CORS**: Configurable cross-origin resource sharing (`cors`)
- **Configuration**: `dotenv`
- **Testing**: Node.js native test runner (`node:test`) + `supertest`

### Architecture Pattern
```
Routes  -->  Controllers  -->  Services  -->  Database Pool (MySQL)
  ↑                ↑
Validation     Authentication & Role Middleware
```

---

## 2. Directory Structure

```
Backend/
├── src/
│   ├── config/
│   │   └── database.js          # MySQL pool connection and transaction helper
│   ├── controllers/
│   │   ├── adminController.js   # Admin stats and oversight
│   │   ├── authController.js    # Register, login, profile
│   │   ├── bloodBankController.js # Blood bank operations
│   │   ├── bloodRequestController.js # Blood request workflows
│   │   ├── donationController.js # Donation appointment and processing
│   │   ├── donorController.js   # Donor profile and eligibility
│   │   ├── inventoryController.js # Blood stock management
│   │   ├── recipientController.js # Recipient profile and request tracking
│   │   └── userController.js    # User profile updates
│   ├── middleware/
│   │   ├── authMiddleware.js    # JWT Bearer token verification
│   │   ├── errorMiddleware.js   # Centralized error and 404 handlers
│   │   ├── roleMiddleware.js    # Role-based authorization
│   │   └── validationMiddleware.js # express-validator error formatting
│   ├── routes/
│   │   ├── adminRoutes.js
│   │   ├── authRoutes.js
│   │   ├── bloodBankRoutes.js
│   │   ├── bloodRequestRoutes.js
│   │   ├── donationRoutes.js
│   │   ├── donorRoutes.js
│   │   ├── inventoryRoutes.js
│   │   ├── recipientRoutes.js
│   │   └── userRoutes.js
│   ├── services/
│   │   ├── authService.js
│   │   ├── bloodRequestService.js
│   │   ├── donationService.js
│   │   └── inventoryService.js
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
│   └── inventory.test.js        # Inventory status and validation tests
├── .env.example
├── .gitignore
├── package.json
└── README.md
```

---

## 3. Installation & Setup

### Prerequisites
- Node.js (v18 or higher)
- MySQL Server (v8.0+ or MariaDB 10.4+)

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

# MySQL Database
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=your_password
DB_NAME=obms
DB_CONNECTION_LIMIT=10

# JWT Security
JWT_SECRET=your_super_secret_jwt_key_here
JWT_EXPIRES_IN=1d

# Frontend CORS
FRONTEND_URL=http://localhost:5500

# Business Rules
DONOR_ELIGIBILITY_DAYS=90
```

### Step 3: Run the Server
```bash
# Production mode
npm start

# Development mode (with auto-reload)
npm run dev
```

### Step 4: Run Tests
```bash
npm test
```

---

## 4. Expected Database Entities

The database schema is owned by the database team (`feature/database`). The backend expects the following logical tables:

| Entity Table | Key Columns Expected |
|---|---|
| `users` | `id`, `name`, `email`, `phone`, `password`, `role`, `created_at`, `updated_at` |
| `donors` | `id`, `user_id`, `blood_group`, `date_of_birth`, `gender`, `address`, `city`, `state`, `pincode`, `last_donation_date` |
| `recipients` | `id`, `user_id`, `blood_group`, `date_of_birth`, `gender`, `address`, `city`, `state`, `pincode` |
| `blood_banks` | `id`, `name`, `address`, `city`, `state`, `pincode`, `phone`, `email`, `operating_status` |
| `blood_inventory` | `id`, `blood_group`, `component`, `units_available`, `collection_date`, `expiry_date`, `status`, `blood_bank_id` |
| `donations` | `id`, `donor_id`, `blood_bank_id`, `blood_group`, `component`, `units`, `donation_date`, `status`, `notes` |
| `blood_requests` | `id`, `recipient_id`, `blood_group`, `component`, `units_required`, `hospital`, `location`, `required_date`, `urgency`, `status`, `notes` |

---

## 5. API Endpoints Reference

### Health Check
- `GET /api/health` — Public service ping

### Authentication (`/api/auth`)
- `POST /api/auth/register` — Register a new account (`ADMIN`, `DONOR`, `RECIPIENT`, `BLOOD_BANK`, `HOSPITAL`)
- `POST /api/auth/login` — Authenticate and receive JWT token
- `GET /api/auth/profile` — (Auth required) Get current user session

### Users (`/api/users`)
- `GET /api/users/profile` — (Auth required) Get user profile
- `PUT /api/users/profile` — (Auth required) Update name and phone (role cannot be altered)

### Donors (`/api/donors`)
- `GET /api/donors/profile` — (Auth required, DONOR or ADMIN) Get donor profile
- `PUT /api/donors/profile` — (Auth required, DONOR or ADMIN) Update donor demographic info
- `GET /api/donors/donations` — (Auth required) Donor donation history
- `GET /api/donors/eligibility` — (Auth required) Next eligible date calculation based on `DONOR_ELIGIBILITY_DAYS`

### Recipients (`/api/recipients`)
- `GET /api/recipients/profile` — (Auth required, RECIPIENT or ADMIN) Get recipient profile
- `PUT /api/recipients/profile` — (Auth required, RECIPIENT or ADMIN) Update recipient profile
- `GET /api/recipients/requests` — (Auth required) View recipient's own requests

### Blood Banks (`/api/blood-banks`)
- `GET /api/blood-banks` — List blood banks (query params: `city`, `state`, `status`, `search`)
- `GET /api/blood-banks/:id` — Blood bank details
- `POST /api/blood-banks` — (ADMIN, BLOOD_BANK) Register blood bank
- `PUT /api/blood-banks/:id` — (ADMIN, BLOOD_BANK) Update blood bank

### Blood Inventory (`/api/blood/inventory`)
- `GET /api/blood/inventory` — View inventory (supports `bloodGroup`, `component`, `bloodBankId`)
- `GET /api/blood/inventory/:bloodGroup` — Filter inventory by blood group
- `POST /api/blood/inventory` — (ADMIN, BLOOD_BANK) Add inventory batch
- `PUT /api/blood/inventory/:id` — (ADMIN, BLOOD_BANK) Update units/status
- `DELETE /api/blood/inventory/:id` — (ADMIN, BLOOD_BANK) Remove record

### Blood Donations (`/api/donations`)
- `POST /api/donations` — (DONOR, ADMIN, BLOOD_BANK) Schedule/record donation
- `GET /api/donations` — List donations (donors see only their own)
- `GET /api/donations/:id` — Single donation details
- `PUT /api/donations/:id` — (ADMIN, BLOOD_BANK) Update status (Transitioning to `COMPLETED` executes atomic inventory update)

### Blood Requests (`/api/blood-requests`)
- `POST /api/blood-requests` — (RECIPIENT, ADMIN, HOSPITAL) Create blood request
- `GET /api/blood-requests` — View requests (recipients see only their own)
- `GET /api/blood-requests/:id` — Single request details
- `PUT /api/blood-requests/:id` — Update status (Transitioning to `APPROVED`/`FULFILLED` executes atomic inventory deduction with row-level lock)
- `DELETE /api/blood-requests/:id` — Cancel request (Creator or ADMIN)

### Admin Operations (`/api/admin`)
- `GET /api/admin/dashboard` & `GET /api/admin/stats` — High-level statistics
- `GET /api/admin/users` — User management directory
- `GET /api/admin/donations` — System-wide donations
- `GET /api/admin/blood-requests` — System-wide requests
- `GET /api/admin/inventory` — Complete inventory audit

---

## 6. Request & Response Examples

### Register
`POST /api/auth/register`
```json
{
  "name": "Jane Smith",
  "email": "jane@example.com",
  "phone": "+91 9876543210",
  "password": "Password123",
  "role": "DONOR",
  "blood_group": "O+"
}
```

Response (`201 Created`):
```json
{
  "success": true,
  "message": "User registered successfully",
  "data": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "user": {
      "id": 1,
      "name": "Jane Smith",
      "email": "jane@example.com",
      "phone": "+91 9876543210",
      "role": "DONOR",
      "blood_group": "O+"
    }
  }
}
```

### Standard Error Response Format
`400 Bad Request`:
```json
{
  "success": false,
  "message": "Validation failed. Please verify your input.",
  "errors": [
    {
      "field": "email",
      "message": "Please provide a valid email address",
      "value": "invalid-email"
    }
  ]
}
```
