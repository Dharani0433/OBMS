const { initializeApp, getApps, getApp, cert } = require('firebase-admin/app');
const { getFirestore, Timestamp, FieldValue } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const dotenv = require('dotenv');

dotenv.config();

/**
 * Initialize Firebase Admin SDK safely
 * Supports:
 * 1. Explicit Service Account credentials via environment variables:
 *    - FIREBASE_PROJECT_ID
 *    - FIREBASE_CLIENT_EMAIL
 *    - FIREBASE_PRIVATE_KEY
 * 2. FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST for local emulator testing
 * 3. Default Application Credentials (GCP / Firebase CLI environment)
 */
let app;
let db;
let auth;

try {
  const currentApps = getApps();
  if (currentApps.length > 0) {
    app = getApp();
  } else {
    const projectId = process.env.FIREBASE_PROJECT_ID || 'obms-d42fd';
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
    const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY;

    if (clientEmail && rawPrivateKey) {
      const privateKey = rawPrivateKey.replace(/\\n/g, '\n');

      app = initializeApp({
        credential: cert({
          projectId,
          clientEmail,
          privateKey
        }),
        projectId
      });
    } else {
      app = initializeApp({
        projectId
      });
    }
  }

  db = getFirestore(app);
  db.settings({ ignoreUndefinedProperties: true });
  auth = getAuth(app);
} catch (error) {
  console.error('[Firebase Init Error]: Failed to initialize Firebase Admin SDK:', error.message);
  throw error;
}

// Backward-compatible admin namespace proxy
const admin = {
  get apps() {
    return getApps();
  },
  app: (name) => (name ? getApp(name) : (getApps().length > 0 ? getApp() : null)),
  initializeApp,
  credential: { cert },
  firestore: Object.assign(
    (appInstance) => getFirestore(appInstance || (getApps().length > 0 ? getApp() : undefined)),
    {
      Timestamp,
      FieldValue
    }
  ),
  auth: (appInstance) => getAuth(appInstance || (getApps().length > 0 ? getApp() : undefined))
};

/**
 * Test connection to Firestore
 * @returns {Promise<boolean>}
 */
const testFirestoreConnection = async () => {
  // If credentials are not configured and no emulator is active, report not connected immediately
  if (!process.env.FIREBASE_CLIENT_EMAIL && !process.env.FIRESTORE_EMULATOR_HOST) {
    return false;
  }

  try {
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Firestore connection check timeout')), 1500)
    );
    const readPromise = db.collection('_health_check').limit(1).get();
    await Promise.race([readPromise, timeoutPromise]);
    return true;
  } catch (error) {
    console.warn(`[Firestore Warning] Health check query: ${error.message}`);
    return false;
  }
};

module.exports = {
  admin,
  app,
  db,
  auth,
  Timestamp,
  FieldValue,
  testFirestoreConnection
};
