const dotenv = require('dotenv');
dotenv.config();

const { admin, auth, db, resolveDatabaseConfig } = require('../src/config/firebase');
const { recordAuditLog } = require('../src/services/auditService');
const { assertAuthorizedRecoveryOperator, maskEmail } = require('./operatorAuthGuard');
const { verifyBackupIntegrity } = require('./firestoreBackup');

const EXPECTED_PROJECT_ID = 'obms-d42fd';

function parseCliArgs(argv = process.argv.slice(2)) {
  const args = {};
  for (const raw of argv) {
    if (raw === '--execute') {
      args.execute = true;
    } else if (raw === '--force-without-audit') {
      args.forceWithoutAudit = true;
    } else if (raw.startsWith('--')) {
      const eq = raw.indexOf('=');
      if (eq > 2) {
        args[raw.slice(2, eq)] = raw.slice(eq + 1);
      }
    }
  }
  return args;
}

async function hasPriorAdminEvidence({ targetUid, authRecord, firestoreDb }) {
  if (String(authRecord?.customClaims?.role || '').toUpperCase() === 'ADMIN') {
    return { verified: true, source: 'firebase-custom-claims' };
  }
  try {
    const provSnap = await firestoreDb
      .collection('auditLogs')
      .where('action', '==', 'PROVISION_ADMIN_FIREBASE')
      .get();
    const matchedProvision = provSnap.docs.find((d) => String(d.data().entityId || '') === String(targetUid));
    if (matchedProvision) {
      return { verified: true, source: `auditLogs/${matchedProvision.id}` };
    }
  } catch (_) {}

  try {
    const actorSnap = await firestoreDb
      .collection('auditLogs')
      .where('userId', '==', String(targetUid))
      .get();
    const matchedGov = actorSnap.docs.find((d) =>
      String(d.data().action || '').startsWith('ADMIN_') ||
      String(d.data().action || '').includes('VERIFY_ORGANIZATION')
    );
    if (matchedGov) {
      return { verified: true, source: `auditLogs/${matchedGov.id}` };
    }
  } catch (_) {}

  return { verified: false, source: null };
}

async function runAdminRecovery({
  targetUid,
  confirmProject = '',
  approvalRef = '',
  reason = '',
  execute = false,
  backupFile = '',
  backupPassphrase = '',
  forceWithoutAudit = false,
  env = process.env,
  authClient = auth,
  firestoreDb = db,
  adminApp = admin,
  tokenVerifier,
  iamVerifier
} = {}) {
  const cleanUid = String(targetUid || '').trim();
  if (!cleanUid || cleanUid.startsWith('TEST_')) {
    const err = new Error('A valid non-synthetic --target-uid is strictly required.');
    err.code = 'INVALID_TARGET_UID';
    throw err;
  }

  const dbConfig = resolveDatabaseConfig(env);
  const expectedProject = dbConfig.projectId || EXPECTED_PROJECT_ID;

  // Enforce strict recovery operator authorization BEFORE any target inspection or write
  const operatorAuth = await assertAuthorizedRecoveryOperator({
    env,
    confirmProject,
    expectedProject,
    approvalRef,
    reason,
    requireApproval: true,
    adminApp,
    tokenVerifier,
    iamVerifier
  });

  if (!authClient || typeof authClient.getUser !== 'function' || !firestoreDb) {
    const err = new Error('Firebase Auth and Firestore clients must be initialized for recovery.');
    err.code = 'CLIENTS_UNAVAILABLE';
    throw err;
  }

  const authRecord = await authClient.getUser(cleanUid);
  if (authRecord.disabled) {
    const err = new Error(`Target account ${cleanUid} is disabled in Firebase Auth. Refusing automated admin recovery.`);
    err.code = 'TARGET_DISABLED';
    throw err;
  }

  const evidence = await hasPriorAdminEvidence({ targetUid: cleanUid, authRecord, firestoreDb });
  if (!evidence.verified && !forceWithoutAudit) {
    const err = new Error(
      `No prior ADMIN evidence (PROVISION_ADMIN_FIREBASE, ADMIN governance audit log, or customClaims) found for ${cleanUid}.`
    );
    err.code = 'NO_PRIOR_ADMIN_EVIDENCE';
    throw err;
  }

  const userRef = firestoreDb.collection('users').doc(cleanUid);
  const existingDoc = await userRef.get();
  const existingData = existingDoc.exists ? existingDoc.data() : {};

  if (execute) {
    if (!backupFile) {
      const err = new Error(
        'Encrypted pre-change backup verification (--backup-file=...) is required before --execute.'
      );
      err.code = 'BACKUP_REQUIRED';
      throw err;
    }
    const passphrase = backupPassphrase || env.BACKUP_PASSPHRASE || env.BACKUP_ENCRYPTION_KEY || '';
    if (!passphrase) {
      const err = new Error('BACKUP_PASSPHRASE environment variable is required to verify backup integrity.');
      err.code = 'PASSPHRASE_REQUIRED';
      throw err;
    }
    await verifyBackupIntegrity({ inFile: backupFile, passphrase });

    const now = adminApp.firestore.Timestamp.now();
    const nextTokenVersion = (Number(existingData.tokenVersion) || 0) + 1;
    const restoredProfile = {
      userId: cleanUid,
      firebaseUid: cleanUid,
      name: existingData.name || authRecord.displayName || 'OBMS Administrator',
      email: String(authRecord.email || existingData.email || '').trim().toLowerCase(),
      phone: existingData.phone || authRecord.phoneNumber || null,
      role: 'ADMIN',
      isActive: true,
      isVerified: Boolean(authRecord.emailVerified),
      emailVerified: Boolean(authRecord.emailVerified),
      organizationId: null,
      organizationType: null,
      organizationName: null,
      bloodBankId: null,
      tokenVersion: nextTokenVersion,
      recoveredAt: now,
      recoveredByOperator: operatorAuth.maskedOperatorEmail,
      recoveryApprovalRef: String(approvalRef).trim(),
      createdAt: existingData.createdAt || now,
      updatedAt: now
    };

    await userRef.set(restoredProfile, { merge: true });
    await authClient.setCustomUserClaims(cleanUid, { role: 'ADMIN', bloodBankId: null });
    if (typeof authClient.revokeRefreshTokens === 'function') {
      await authClient.revokeRefreshTokens(cleanUid);
    }

    await recordAuditLog({
      userId: cleanUid,
      action: 'ADMIN_PROFILE_RECOVERED',
      entity: 'users',
      entityId: cleanUid,
      metadata: {
        operator: operatorAuth.maskedOperatorEmail,
        approvalRef: String(approvalRef).trim(),
        reason: String(reason).trim().slice(0, 200),
        evidenceSource: evidence.source || 'explicit-override',
        previousRole: existingData.role || 'MISSING_DOC'
      }
    });
  }

  return {
    dryRun: !execute,
    executed: Boolean(execute),
    projectId: expectedProject,
    operator: operatorAuth.maskedOperatorEmail,
    iamVerified: operatorAuth.iamVerified,
    grantedIamPermissions: operatorAuth.grantedIamPermissions,
    targetUid: cleanUid,
    targetEmailMasked: maskEmail(authRecord.email || existingData.email || ''),
    previousFirestoreState: existingDoc.exists ? { role: existingData.role || null, isActive: existingData.isActive } : 'MISSING',
    priorEvidence: evidence,
    plannedRole: 'ADMIN'
  };
}

if (require.main === module) {
  const cli = parseCliArgs();
  runAdminRecovery({
    targetUid: cli['target-uid'],
    confirmProject: cli['confirm-project'],
    approvalRef: cli['approval-ref'],
    reason: cli.reason,
    execute: Boolean(cli.execute),
    backupFile: cli['backup-file'],
    forceWithoutAudit: Boolean(cli.forceWithoutAudit)
  })
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error(`Admin recovery halted (${err.code || 'ERROR'}):`, err.message);
      process.exit(1);
    });
}

module.exports = {
  runAdminRecovery,
  hasPriorAdminEvidence,
  parseCliArgs
};
