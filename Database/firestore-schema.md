# OBMS — Cloud Firestore Schema

Online Blood Management System (OBMS) — Firestore database design.

This document is **documentation only**. It describes the intended structure of
the live Firestore database; it does not contain any credentials, and it is
not executed against the database automatically.

---

## 1. `users`

**Document ID:** Firebase Authentication UID

| Field | Type | Required | Notes |
|---|---|---|---|
| userId | String | Yes | Matches the document ID (Auth UID) |
| name | String | Yes | |
| email | String | Yes | |
| phone | String | Yes | |
| role | String | Yes | Allowed: `DONOR`, `RECIPIENT`, `ADMIN`, `STAFF` |
| dateOfBirth | Timestamp | Yes | |
| gender | String | Yes | Allowed: `MALE`, `FEMALE`, `OTHER` |
| address | Map | No | |
| profileImageUrl | String | No | |
| isActive | Boolean | Yes | |
| isVerified | Boolean | Yes | |
| createdAt | Timestamp | Yes | |
| updatedAt | Timestamp | Yes | |

---

## 2. `donors`

**Document ID:** Same as the corresponding `userId`

| Field | Type | Required | Notes |
|---|---|---|---|
| donorId | String | Yes | |
| userId | String | Yes | → `users.userId` |
| bloodGroup | String | Yes | Allowed: `A+`, `A-`, `B+`, `B-`, `AB+`, `AB-`, `O+`, `O-` |
| weightKg | Number | No | |
| isEligible | Boolean | Yes | |
| medicalNotes | String | No | |
| lastDonationDate | Timestamp | No | |
| totalDonations | Number | Yes | |
| preferredBloodBankId | String | No | → `bloodBanks.bankId` |
| isActive | Boolean | Yes | |
| createdAt | Timestamp | Yes | |
| updatedAt | Timestamp | Yes | |

---

## 3. `bloodBanks`

**Document ID:** Auto-ID

| Field | Type | Required | Notes |
|---|---|---|---|
| bankId | String | Yes | |
| name | String | Yes | |
| address | Map | Yes | |
| city | String | Yes | |
| state | String | Yes | |
| contactNumber | String | Yes | |
| email | String | Yes | |
| operatingStatus | String | Yes | Allowed: `OPEN`, `CLOSED` |
| operatingHours | Map | No | |
| isActive | Boolean | Yes | |
| createdAt | Timestamp | Yes | |
| updatedAt | Timestamp | Yes | |

---

## 4. `bloodInventory`

**Document ID:** Auto-ID

| Field | Type | Required | Notes |
|---|---|---|---|
| inventoryId | String | Yes | |
| bloodBankId | String | Yes | → `bloodBanks.bankId` |
| bloodGroup | String | Yes | |
| componentType | String | Yes | Allowed: `Whole Blood`, `Plasma`, `Platelets`, `Red Blood Cells` |
| quantity | Number | Yes | |
| donationId | String | No | → `donations.donationId` |
| collectedDate | Timestamp | Yes | |
| expiryDate | Timestamp | Yes | |
| status | String | Yes | Allowed: `AVAILABLE`, `RESERVED`, `USED`, `EXPIRED`, `DISCARDED` |
| createdAt | Timestamp | Yes | |
| updatedAt | Timestamp | Yes | |

---

## 5. `bloodRequests`

**Document ID:** Auto-ID

| Field | Type | Required | Notes |
|---|---|---|---|
| requestId | String | Yes | |
| requesterId | String | Yes | → `users.userId` |
| bloodGroup | String | Yes | |
| componentType | String | Yes | |
| requiredQuantity | Number | Yes | |
| bloodBankId | String | Yes | → `bloodBanks.bankId` |
| urgency | String | Yes | Allowed: `LOW`, `MEDIUM`, `HIGH`, `CRITICAL` |
| requestReason | String | No | |
| requestStatus | String | Yes | Allowed: `PENDING`, `APPROVED`, `REJECTED`, `FULFILLED`, `CANCELLED` |
| fulfilledByInventoryIds | Array of Strings | No | → `bloodInventory.inventoryId` |
| requestedAt | Timestamp | Yes | |
| approvedAt | Timestamp | No | |
| fulfilledAt | Timestamp | No | |
| createdAt | Timestamp | Yes | |
| updatedAt | Timestamp | Yes | |

---

## 6. `donations`

**Document ID:** Auto-ID

| Field | Type | Required | Notes |
|---|---|---|---|
| donationId | String | Yes | |
| donorId | String | Yes | → `donors.donorId` |
| bloodBankId | String | Yes | → `bloodBanks.bankId` |
| bloodGroup | String | Yes | |
| componentType | String | Yes | |
| quantity | Number | Yes | |
| donationDate | Timestamp | Yes | |
| donationStatus | String | Yes | Allowed: `SCHEDULED`, `COMPLETED`, `DEFERRED`, `CANCELLED` |
| appointmentId | String | No | → `appointments.appointmentId` |
| screeningNotes | String | No | |
| createdAt | Timestamp | Yes | |
| updatedAt | Timestamp | Yes | |

---

## 7. `appointments`

**Document ID:** Auto-ID

| Field | Type | Required | Notes |
|---|---|---|---|
| appointmentId | String | Yes | |
| donorId | String | Yes | → `donors.donorId` |
| bloodBankId | String | Yes | → `bloodBanks.bankId` |
| appointmentDate | Timestamp | Yes | |
| appointmentTime | String | Yes | Format `HH:mm` |
| appointmentStatus | String | Yes | Allowed: `BOOKED`, `COMPLETED`, `CANCELLED`, `NO_SHOW` |
| notes | String | No | |
| createdAt | Timestamp | Yes | |
| updatedAt | Timestamp | Yes | |

---

## Relationships

```
donors.userId                    → users.userId
donors.preferredBloodBankId      → bloodBanks.bankId
donations.donorId                → donors.donorId
donations.bloodBankId            → bloodBanks.bankId
donations.appointmentId          → appointments.appointmentId
appointments.donorId             → donors.donorId
appointments.bloodBankId         → bloodBanks.bankId
bloodInventory.bloodBankId       → bloodBanks.bankId
bloodInventory.donationId        → donations.donationId
bloodRequests.requesterId        → users.userId
bloodRequests.bloodBankId        → bloodBanks.bankId
bloodRequests.fulfilledByInventoryIds → bloodInventory.inventoryId
```

## Notes

- Firestore is schemaless — no empty placeholder fields are created solely to
  "declare" a schema. Fields listed above are the fields each document is
  expected to carry once populated.
- A single, clearly marked TEST document is created per collection only where
  necessary to make the collection visible in the Firebase Console, using
  sample values (no real personal data).
- `users` and `donors` existing data are never modified or overwritten by this
  setup — creation is additive/skip-if-exists only.
