const dotenv = require('dotenv');
dotenv.config();

const { auth, db, resolveDatabaseConfig } = require('../src/config/firebase');
const { maskEmail } = require('./operatorAuthGuard');
const { isKnownTestFacility } = require('../src/utils/facilityUtils');

function toIso(val) {
  if (!val) return null;
  if (typeof val.toDate === 'function') return val.toDate().toISOString();
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

async function listAllAuthUsers(authClient) {
  const users = [];
  if (!authClient || typeof authClient.listUsers !== 'function') return users;
  let pageToken;
  do {
    const res = await authClient.listUsers(1000, pageToken);
    (res.users || []).forEach((u) => users.push(u));
    pageToken = res.pageToken;
  } while (pageToken);
  return users;
}

async function runIntegrityAudit({ authClient = auth, firestoreDb = db } = {}) {
  if (!firestoreDb) {
    throw new Error('Firestore database client is unavailable for integrity audit.');
  }

  const collections = [
    'users',
    'donors',
    'bloodBanks',
    'bloodInventory',
    'bloodRequests',
    'donations',
    'appointments',
    'notifications',
    'auditLogs',
    'organizations',
    'organizationMembers',
    'organizationInvitations',
    'bloodRequestMessages',
    'deletedAccounts'
  ];

  const snapshots = {};
  await Promise.all(
    collections.map(async (col) => {
      try {
        snapshots[col] = await firestoreDb.collection(col).get();
      } catch (_) {
        snapshots[col] = { size: 0, docs: [], forEach: () => {} };
      }
    })
  );

  const collectionCounts = {};
  collections.forEach((col) => {
    collectionCounts[col] = snapshots[col].size || snapshots[col].docs.length || 0;
  });

  const userMap = new Map();
  snapshots.users.docs.forEach((d) => userMap.set(d.id, d.data()));

  const bankMap = new Map();
  snapshots.bloodBanks.docs.forEach((d) => bankMap.set(d.id, d.data()));

  const orgMap = new Map();
  snapshots.organizations.docs.forEach((d) => orgMap.set(d.id, d.data()));

  // Check historical privileged admin provisions in auditLogs
  const provisionedAdminUids = new Set();
  snapshots.auditLogs.docs.forEach((d) => {
    const log = d.data();
    if (
      ['PROVISION_ADMIN_FIREBASE', 'ADMIN_PROFILE_RECOVERED'].includes(String(log.action || '')) &&
      log.entity === 'users' &&
      log.entityId
    ) {
      provisionedAdminUids.add(String(log.entityId));
    }
  });

  const authUsers = await listAllAuthUsers(authClient);
  const authMap = new Map(authUsers.map((u) => [u.uid, u]));

  const missingFirestoreProfiles = [];
  const downgradedOrAtRiskAdmins = [];
  const authClaimsDrift = [];

  for (const au of authUsers) {
    const uDoc = userMap.get(au.uid);
    const claimsRole = String(au.customClaims?.role || 'USER').toUpperCase();
    const wasProvisionedAdmin = provisionedAdminUids.has(au.uid);

    if (!uDoc) {
      missingFirestoreProfiles.push({
        uid: au.uid,
        emailMasked: maskEmail(au.email),
        emailVerified: Boolean(au.emailVerified),
        disabled: Boolean(au.disabled),
        claimsRole,
        wasProvisionedAdmin
      });
    } else {
      const fsRole = String(uDoc.role || 'USER').toUpperCase();
      if (claimsRole !== fsRole) {
        authClaimsDrift.push({
          uid: au.uid,
          emailMasked: maskEmail(au.email),
          firestoreRole: fsRole,
          customClaimsRole: claimsRole
        });
      }
      if (wasProvisionedAdmin && fsRole !== 'ADMIN') {
        downgradedOrAtRiskAdmins.push({
          uid: au.uid,
          emailMasked: maskEmail(au.email),
          currentFirestoreRole: fsRole,
          currentClaimsRole: claimsRole,
          lastSignIn: au.metadata?.lastSignInTime || null
        });
      }
    }
  }

  const missingAuthAccounts = [];
  let activeAdminCount = 0;
  snapshots.users.docs.forEach((d) => {
    const u = d.data();
    const role = String(u.role || 'USER').toUpperCase();
    if (role === 'ADMIN' && u.isActive !== false) activeAdminCount++;
    if (!authMap.has(d.id) && !String(d.id).startsWith('TEST_')) {
      missingAuthAccounts.push({
        uid: d.id,
        emailMasked: maskEmail(u.email),
        role,
        isActive: u.isActive !== false
      });
    }
  });

  const orphans = {
    donorsWithoutUser: [],
    requestsWithoutUser: [],
    appointmentsWithoutUser: [],
    donationsWithoutUser: [],
    notificationsWithoutUser: [],
    membersWithoutOrg: []
  };

  snapshots.donors.docs.forEach((d) => {
    const uid = d.data().userId || d.id;
    if (!userMap.has(String(uid))) orphans.donorsWithoutUser.push({ id: d.id, userId: String(uid) });
  });
  snapshots.bloodRequests.docs.forEach((d) => {
    const r = d.data();
    if (r.requesterId && !userMap.has(String(r.requesterId))) {
      orphans.requestsWithoutUser.push({ id: d.id, requesterId: String(r.requesterId), status: r.requestStatus || r.status });
    }
  });
  snapshots.appointments.docs.forEach((d) => {
    const a = d.data();
    if (a.donorId && !userMap.has(String(a.donorId))) {
      orphans.appointmentsWithoutUser.push({ id: d.id, donorId: String(a.donorId) });
    }
  });
  snapshots.donations.docs.forEach((d) => {
    const dn = d.data();
    if (dn.donorId && !userMap.has(String(dn.donorId))) {
      orphans.donationsWithoutUser.push({ id: d.id, donorId: String(dn.donorId) });
    }
  });
  snapshots.notifications.docs.forEach((d) => {
    const n = d.data();
    if (n.userId && !userMap.has(String(n.userId))) {
      orphans.notificationsWithoutUser.push({ id: d.id, userId: String(n.userId) });
    }
  });
  snapshots.organizationMembers.docs.forEach((d) => {
    const m = d.data();
    if (m.orgId && !orgMap.has(String(m.orgId))) {
      orphans.membersWithoutOrg.push({ id: d.id, orgId: String(m.orgId), userId: m.userId });
    }
  });

  const syntheticFixtures = [];
  for (const col of ['users', 'bloodBanks', 'bloodInventory', 'bloodRequests', 'donations', 'appointments', 'organizations']) {
    snapshots[col].docs.forEach((d) => {
      const data = d.data();
      if (String(d.id).startsWith('TEST_') || (col === 'bloodBanks' && isKnownTestFacility(d.id, data))) {
        syntheticFixtures.push({
          collection: col,
          id: d.id,
          createdAt: toIso(data.createdAt)
        });
      }
    });
  }

  return {
    checkedAt: new Date().toISOString(),
    databaseMode: resolveDatabaseConfig().mode,
    collectionCounts,
    activeAdminCount,
    firebaseAuthUserCount: authUsers.length,
    missingFirestoreProfiles,
    downgradedOrAtRiskAdmins,
    missingAuthAccounts,
    authClaimsDrift,
    orphans,
    syntheticFixtures
  };
}

if (require.main === module) {
  runIntegrityAudit()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Integrity audit failed:', err.message);
      process.exit(1);
    });
}

module.exports = {
  runIntegrityAudit
};
