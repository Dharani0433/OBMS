# OBMS Database

This folder contains the **design and configuration** for the OBMS
(Online Blood Management System) Cloud Firestore database. It does **not**
contain any live data, and nothing here is applied automatically — the files
are meant to be reviewed and then deployed by you.

## Contents

| File | Purpose |
|---|---|
| `firestore-schema.md` | Full documentation of all 7 collections, their fields, types, required/optional status, allowed values, and relationships between collections. |
| `firestore.rules` | Firestore Security Rules, role-based on `DONOR`, `RECIPIENT`, `ADMIN`, `STAFF`. Default-deny for anything not explicitly covered. |
| `firestore.indexes.json` | Composite indexes needed for the app's common queries (inventory lookups by blood bank/group/status, requests by urgency/status, donor/donation/appointment history, etc). |

## Where the real data lives

All live application data (users, donors, blood banks, inventory, requests,
donations, appointments) lives in **Cloud Firestore itself**, inside the
`OBMS` Firebase project. This folder is documentation and deployable config
only — editing these files has no effect on the live database until you
deploy them (see "Applying this" below).

## How the backend should use this

- The backend (whatever server/functions code you build later) should treat
  `firestore-schema.md` as the source of truth for field names, types, and
  allowed enum values when reading/writing documents.
- Document IDs are as specified per collection: `users` and `donors` use
  meaningful IDs (Auth UID, and matching `userId`, respectively); the rest
  use Firestore auto-IDs.
- All cross-collection references (e.g. `donations.donorId → donors.donorId`)
  are **not** enforced by Firestore itself — the backend is responsible for
  validating that referenced IDs exist before writing.
- Security is enforced primarily through `firestore.rules`; the backend
  should not assume it can bypass these rules unless it's running with the
  Admin SDK on a trusted server.

## Applying this

See the setup steps provided separately for deploying `firestore.rules` and
`firestore.indexes.json`, and for creating the collections/test documents
in the live project (via Console or Firebase CLI).

## Not included here

- No credentials, API keys, or service account files.
- No frontend or backend application code.
- No modifications to GitHub — this folder is local documentation only and
  is not committed or pushed automatically.
