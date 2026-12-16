const readline = require('readline');
const { Writable } = require('stream');
const dotenv = require('dotenv');
dotenv.config();

const { resolveDatabaseConfig, auth, admin, db, hasConfiguredCredentials } = require('../src/config/firebase');
const { createUserAccount } = require('../src/services/authService');
const { recordAuditLog } = require('../src/services/auditService');
const { ROLES } = require('../src/middleware/roleMiddleware');
const { assertAuthorizedRecoveryOperator } = require('./operatorAuthGuard');

const EXPECTED_PROJECT_ID = 'obms-d42fd';

const promptInput = (question) =>
  new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });

/**
 * Prompt securely without echoing typed secret characters to terminal output or logs.
 */
const promptHiddenInput = (question) =>
  new Promise((resolve) => {
    const muted = { isMuted: false };
    const mutableStdout = new Writable({
      write(chunk, encoding, callback) {
        if (!muted.isMuted) {
          process.stdout.write(chunk, encoding);
        }
        callback();
      }
    });

    const rl = readline.createInterface({
      input: process.stdin,
      output: mutableStdout,
      terminal: true
    });

    process.stdout.write(question);
    muted.isMuted = true;
    rl.question('', (answer) => {
      muted.isMuted = false;
      process.stdout.write('\n');
      rl.close();
      resolve(String(answer || '').trim());
    });
  });

/**
 * Trigger Firebase Auth verification email delivery via Firebase Identity Toolkit REST API.
 */
async function sendFirebaseVerificationEmail(email, password) {
  const apiKey = String(process.env.FIREBASE_WEB_API_KEY || '').trim();
  const emuHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (!apiKey && !emuHost) {
    return { sent: false, reason: 'FIREBASE_WEB_API_KEY not configured' };
  }

  const baseUrl = emuHost
    ? `http://${emuHost}/identitytoolkit.googleapis.com/v1`
    : 'https://identitytoolkit.googleapis.com/v1';

  const signInRes = await fetch(`${baseUrl}/accounts:signInWithPassword?key=${encodeURIComponent(apiKey || 'fake-key')}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true })
  });
  const signInData = await signInRes.json().catch(() => ({}));
  if (!signInRes.ok || !signInData.idToken) {
    return { sent: false, reason: signInData?.error?.message || `Sign-in failed (${signInRes.status})` };
  }

  const oobRes = await fetch(`${baseUrl}/accounts:sendOobCode?key=${encodeURIComponent(apiKey || 'fake-key')}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestType: 'VERIFY_EMAIL', idToken: signInData.idToken })
  });
  const oobData = await oobRes.json().catch(() => ({}));
  if (!oobRes.ok) {
    return { sent: false, reason: oobData?.error?.message || `Verification dispatch failed (${oobRes.status})` };
  }
  return { sent: true };
}

/**
 * Secure initial ADMIN provisioning script.
 * Never embeds hardcoded passwords, masks terminal password entry, enforces single initial admin
 * (unless --allow-additional is explicitly passed), and requires genuine email verification.
 * Usage:
 *   node scripts/provisionAdmin.js --confirm-project=obms-d42fd
 */
async function provisionInitialAdmin() {
  const argv = process.argv.slice(2);
  const confirmArg = argv.find((a) => a.startsWith('--confirm-project='));
  const confirmed = confirmArg ? confirmArg.split('=')[1] : '';
  const allowAdditional = argv.includes('--allow-additional');

  const config = resolveDatabaseConfig(process.env);
  if (config.projectId !== EXPECTED_PROJECT_ID || confirmed !== EXPECTED_PROJECT_ID) {
    throw new Error(
      `Explicit confirmation required: node scripts/provisionAdmin.js --confirm-project=${EXPECTED_PROJECT_ID}`
    );
  }

  if (config.mode === 'cloud') {
    const approvalArg = argv.find((a) => a.startsWith('--approval-ref='));
    const reasonArg = argv.find((a) => a.startsWith('--reason='));
    await assertAuthorizedRecoveryOperator({
      env: process.env,
      confirmProject: confirmed,
      expectedProject: EXPECTED_PROJECT_ID,
      approvalRef: approvalArg ? approvalArg.split('=')[1] : '',
      reason: reasonArg ? reasonArg.split('=')[1] : 'Initial administrator provisioning',
      requireApproval: true,
      adminApp: admin
    });
  }

  const name = process.env.ADMIN_INIT_NAME || (await promptInput('Admin Full Name: '));
  const email = process.env.ADMIN_INIT_EMAIL || (await promptInput('Admin Email: '));
  const phone = process.env.ADMIN_INIT_PHONE || (await promptInput('Admin Phone: '));
  const password =
    process.env.ADMIN_INIT_PASSWORD || (await promptHiddenInput('Admin Password (min 10 chars, hidden input): '));

  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!name || !normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error('Valid admin name and email address are required.');
  }
  if (!phone || !/^[0-9+\-\s()]{7,20}$/.test(String(phone).trim())) {
    throw new Error('Valid admin phone number is required.');
  }
  if (!password || password.length < 10) {
    throw new Error('A strong password (at least 10 characters) is required.');
  }

  const existingAdminsSnap = await db.collection('users').where('role', '==', ROLES.ADMIN).get();
  const conflictingAdmin = existingAdminsSnap.docs.find(
    (d) => String(d.data().email || '').toLowerCase() !== normalizedEmail
  );
  if (conflictingAdmin && !allowAdditional) {
    throw new Error(
      `An initial administrator already exists (docId: ${conflictingAdmin.id}). Pass --allow-additional only if an additional admin is explicitly authorized.`
    );
  }

  const firebaseAuthEnabled = String(process.env.FIREBASE_AUTH_ENABLED || '').toLowerCase() === 'true';

  if (firebaseAuthEnabled && auth && (hasConfiguredCredentials() || process.env.FIREBASE_AUTH_EMULATOR_HOST)) {
    let fbUser;
    try {
      fbUser = await auth.getUserByEmail(normalizedEmail);
      await auth.updateUser(fbUser.uid, { displayName: String(name).trim(), disabled: false });
    } catch (err) {
      if (err && err.code === 'auth/user-not-found') {
        fbUser = await auth.createUser({
          email: normalizedEmail,
          password,
          displayName: String(name).trim(),
          emailVerified: false,
          disabled: false
        });
      } else {
        throw err;
      }
    }

    await auth.setCustomUserClaims(fbUser.uid, { role: ROLES.ADMIN, bloodBankId: null });
    const now = admin.firestore.Timestamp.now();
    const isVerified = Boolean(fbUser.emailVerified);
    const userDoc = {
      userId: fbUser.uid,
      firebaseUid: fbUser.uid,
      name: String(name).trim(),
      email: normalizedEmail,
      phone: String(phone).trim(),
      role: ROLES.ADMIN,
      bloodBankId: null,
      isActive: true,
      isVerified,
      tokenVersion: 0,
      createdAt: now,
      updatedAt: now
    };
    await db.collection('users').doc(fbUser.uid).set(userDoc, { merge: true });
    await recordAuditLog({
      userId: 'CLI_BOOTSTRAP',
      action: 'PROVISION_ADMIN_FIREBASE',
      entity: 'users',
      entityId: fbUser.uid,
      metadata: { role: ROLES.ADMIN, emailVerified: isVerified }
    });

    if (!isVerified) {
      const dispatch = await sendFirebaseVerificationEmail(normalizedEmail, password);
      console.log(
        `Initial Firebase+Firestore ADMIN created (uid: ${fbUser.uid}, emailVerified: false).`
      );
      if (dispatch.sent) {
        console.log(
          'A genuine Firebase verification email has been sent to the administrator inbox. Verify that link before signing in to Admin endpoints.'
        );
      } else {
        console.log(
          `Verification email could not be auto-dispatched (${dispatch.reason}). Sign in via the web login page or verify email ownership before accessing Admin endpoints.`
        );
      }
    } else {
      console.log(`Initial Firebase+Firestore ADMIN verified and provisioned (uid: ${fbUser.uid}).`);
    }
    process.exit(0);
  }

  const result = await createUserAccount({
    name,
    email: normalizedEmail,
    phone,
    password,
    role: ROLES.ADMIN,
    isVerified: false,
    actorId: 'CLI_BOOTSTRAP'
  });

  console.log(`Initial JWT ADMIN provisioned safely (userId: ${result.user.id}).`);
  process.exit(0);
}

if (require.main === module) {
  provisionInitialAdmin().catch((err) => {
    console.error(`[Provision Admin Error] ${err.message}`);
    process.exit(1);
  });
}

module.exports = { provisionInitialAdmin, promptHiddenInput, sendFirebaseVerificationEmail };
