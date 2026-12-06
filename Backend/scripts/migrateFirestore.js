const dotenv = require('dotenv');
dotenv.config();

const {
  admin,
  resolveDatabaseConfig,
  createFirebaseContext
} = require('../src/config/firebase');

const EXPECTED_PROJECT_ID = 'obms-d42fd';

/**
 * Non-destructive, idempotent Firestore migration utility.
 * - Dry-run by default.
 * - Writes ONLY when both `--apply` AND `--confirm=obms-d42fd` are supplied.
 * - Never deletes documents or exposes personal information.
 *
 * Backup & Rollback Guidance:
 *   1. Before running with --apply, export Firestore via:
 *      gcloud firestore export gs://<backup-bucket>/obms-pre-migration-$(date +%Y%m%d) --project=obms-d42fd
 *   2. Every update only adds missing backward-compatible fields or normalizes legacy subfields
 *      while retaining existing values; rollback restores the exported snapshot if needed.
 */
async function runMigration(argv = process.argv.slice(2)) {
  const apply = argv.includes('--apply');
  const confirmArg = argv.find((a) => a.startsWith('--confirm='));
  const confirmedProject = confirmArg ? confirmArg.split('=')[1] : '';

  const envConfig = resolveDatabaseConfig(process.env);
  if (envConfig.projectId !== EXPECTED_PROJECT_ID) {
    throw new Error(
      `Project ID mismatch: expected '${EXPECTED_PROJECT_ID}', got '${envConfig.projectId}'. Aborting.`
    );
  }

  if (apply && confirmedProject !== EXPECTED_PROJECT_ID) {
    throw new Error(
      `Write mode requires explicit confirmation flag: --apply --confirm=${EXPECTED_PROJECT_ID}`
    );
  }

  const { db } = createFirebaseContext(process.env, { throwOnUnconfigured: true });
  const now = admin.firestore.Timestamp.now();

  console.log('====================================================');
  console.log(` OBMS Non-Destructive Schema Migration (${apply ? 'APPLY' : 'DRY-RUN'})`);
  console.log(` Project: ${envConfig.projectId} | Mode: ${envConfig.mode}`);
  console.log('====================================================');

  const summary = {
    users: { scanned: 0, updatesPlanned: 0, updated: 0 },
    bloodBanks: { scanned: 0, updatesPlanned: 0, updated: 0 },
    bloodInventory: { scanned: 0, updatesPlanned: 0, updated: 0 },
    bloodRequests: { scanned: 0, updatesPlanned: 0, updated: 0 }
  };

  // 1. users: backfill tokenVersion, bloodBankId, and normalize address.street / address.pincode
  const usersSnap = await db.collection('users').get();
  for (const doc of usersSnap.docs) {
    summary.users.scanned += 1;
    const data = doc.data();
    const updates = {};

    if (typeof data.tokenVersion !== 'number') updates.tokenVersion = 0;
    if (data.bloodBankId === undefined) updates.bloodBankId = null;
    if (data.address && typeof data.address === 'object') {
      const addrUpdates = { ...data.address };
      let addrChanged = false;
      if (!addrUpdates.street && addrUpdates.line1) {
        addrUpdates.street = addrUpdates.line1;
        addrChanged = true;
      }
      if (!addrUpdates.pincode && addrUpdates.postalCode) {
        addrUpdates.pincode = addrUpdates.postalCode;
        addrChanged = true;
      }
      if (addrChanged) updates.address = addrUpdates;
    }

    if (Object.keys(updates).length > 0) {
      summary.users.updatesPlanned += 1;
      if (apply) {
        updates.updatedAt = now;
        await doc.ref.update(updates);
        summary.users.updated += 1;
      }
    }
  }

  // 2. bloodBanks: backfill isVerified (defaults false for safety until admin verifies) and normalize address
  const banksSnap = await db.collection('bloodBanks').get();
  for (const doc of banksSnap.docs) {
    summary.bloodBanks.scanned += 1;
    const data = doc.data();
    const updates = {};

    if (typeof data.isVerified !== 'boolean') {
      updates.isVerified = false;
    }
    if (data.address && typeof data.address === 'object') {
      const addrUpdates = { ...data.address };
      let addrChanged = false;
      if (!addrUpdates.street && addrUpdates.line1) {
        addrUpdates.street = addrUpdates.line1;
        addrChanged = true;
      }
      if (!addrUpdates.pincode && addrUpdates.postalCode) {
        addrUpdates.pincode = addrUpdates.postalCode;
        addrChanged = true;
      }
      if (addrChanged) updates.address = addrUpdates;
    }

    if (Object.keys(updates).length > 0) {
      summary.bloodBanks.updatesPlanned += 1;
      if (apply) {
        updates.updatedAt = now;
        await doc.ref.update(updates);
        summary.bloodBanks.updated += 1;
      }
    }
  }

  // 3. bloodInventory: missing clinical screening evidence ALWAYS results in quarantine
  // (a negative TTI field alone is never sufficient without explicit clinical clearance)
  const invSnap = await db.collection('bloodInventory').get();
  for (const doc of invSnap.docs) {
    summary.bloodInventory.scanned += 1;
    const data = doc.data();
    const hasExplicitClearance =
      data.screeningStatus === 'CLEARED' &&
      (data.screeningPassed === true || Boolean(data.releasedBy));
    if (!hasExplicitClearance) {
      const needsUpdate =
        data.screeningStatus !== 'PENDING_SCREENING' || data.status === 'AVAILABLE';
      if (needsUpdate) {
        summary.bloodInventory.updatesPlanned += 1;
        if (apply) {
          const updatePayload = {
            screeningStatus: 'PENDING_SCREENING',
            updatedAt: now
          };
          if (data.status === 'AVAILABLE') {
            updatePayload.legacyStatus = data.status;
            updatePayload.status = 'QUARANTINE';
          }
          await doc.ref.update(updatePayload);
          summary.bloodInventory.updated += 1;
        }
      }
    }
  }

  // 4. bloodRequests: backfill allocatedBatches array
  const reqSnap = await db.collection('bloodRequests').get();
  for (const doc of reqSnap.docs) {
    summary.bloodRequests.scanned += 1;
    const data = doc.data();
    if (!Array.isArray(data.allocatedBatches)) {
      summary.bloodRequests.updatesPlanned += 1;
      if (apply) {
        await doc.ref.update({
          allocatedBatches: [],
          updatedAt: now
        });
        summary.bloodRequests.updated += 1;
      }
    }
  }

  console.log('\nMigration Summary (no PII logged):');
  console.table(summary);
  if (!apply) {
    console.log(
      `\nDry-run complete. No documents were modified. To apply, back up Firestore first and run:\n  node scripts/migrateFirestore.js --apply --confirm=${EXPECTED_PROJECT_ID}`
    );
  }
  return summary;
}

if (require.main === module) {
  runMigration()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`[Migration Error] ${err.message}`);
      process.exit(1);
    });
}

module.exports = { runMigration };
