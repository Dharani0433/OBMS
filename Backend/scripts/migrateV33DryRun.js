/**
 * OBMS 3.3 Idempotent Schema Compatibility & Backfill Dry-Run Utility
 *
 * Strictly executes READ-ONLY inspection by default (never mutates live production Firestore
 * unless `--apply` is explicitly passed AND ALLOW_LIVE_MIGRATION=true is acknowledged).
 * Inspects legacy `bloodBanks`, `users`, `bloodRequests`, and `appointments` for OBMS 3.3 readiness.
 */

require('dotenv').config();
const { db, getDatabaseMode, isDatabaseReady } = require('../src/config/firebase');
const { isKnownTestFacility } = require('../src/utils/facilityUtils');

async function runDryRun(options = {}) {
  const applyMode = Boolean(options.apply && process.env.ALLOW_LIVE_MIGRATION === 'true');
  if (!db || !isDatabaseReady()) {
    return {
      mode: getDatabaseMode(),
      dryRun: true,
      applied: false,
      summary: { skippedReason: 'Database client not initialized in current environment' }
    };
  }

  const [banksSnap, usersSnap, requestsSnap, apptsSnap] = await Promise.all([
    db.collection('bloodBanks').get(),
    db.collection('users').get(),
    db.collection('bloodRequests').get(),
    db.collection('appointments').get()
  ]);

  const summary = {
    mode: getDatabaseMode(),
    dryRun: !applyMode,
    applied: false,
    bloodBanksTotal: banksSnap.size,
    syntheticTestFacilities: 0,
    unlinkedVerifiedBanks: 0,
    legacyUsersMissingOrgFields: 0,
    requestsMissingCoordinationStatus: 0,
    overdueOpenAppointments: 0,
    plannedBackfills: []
  };

  banksSnap.forEach((doc) => {
    const b = doc.data();
    if (isKnownTestFacility(doc.id, b)) {
      summary.syntheticTestFacilities += 1;
      return;
    }
    if (b.isVerified === true && !b.organizationId) {
      summary.unlinkedVerifiedBanks += 1;
      summary.plannedBackfills.push({
        collection: 'bloodBanks',
        id: doc.id,
        action: 'BACKFILL_ORGANIZATION_LINK'
      });
    }
  });

  usersSnap.forEach((doc) => {
    const u = doc.data();
    if (u.organizationId === undefined) {
      summary.legacyUsersMissingOrgFields += 1;
    }
  });

  requestsSnap.forEach((doc) => {
    const r = doc.data();
    if (!r.coordinationStatus) {
      summary.requestsMissingCoordinationStatus += 1;
      summary.plannedBackfills.push({
        collection: 'bloodRequests',
        id: doc.id,
        action: 'BACKFILL_COORDINATION_STATUS'
      });
    }
  });

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  apptsSnap.forEach((doc) => {
    const a = doc.data();
    const st = String(a.appointmentStatus || a.status || '').toUpperCase();
    const d =
      a.appointmentDate && typeof a.appointmentDate.toDate === 'function'
        ? a.appointmentDate.toDate()
        : a.appointmentDate
        ? new Date(a.appointmentDate)
        : null;
    if (d && !Number.isNaN(d.getTime()) && d < today && ['BOOKED', 'SCHEDULED', 'CONFIRMED'].includes(st)) {
      summary.overdueOpenAppointments += 1;
    }
  });

  return summary;
}

if (require.main === module) {
  const wantsApply = process.argv.includes('--apply');
  if (wantsApply && process.env.ALLOW_LIVE_MIGRATION !== 'true') {
    console.error('[Blocked] Live migration refused unless ALLOW_LIVE_MIGRATION=true is explicitly set. Running dry-run instead.');
  }
  runDryRun({ apply: false })
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Dry-run failed:', err.message);
      process.exit(1);
    });
}

module.exports = { runDryRun };
