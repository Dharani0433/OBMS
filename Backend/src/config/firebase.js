const fs = require('fs');
const path = require('path');
const { initializeApp, getApps, getApp, cert } = require('firebase-admin/app');
const { getFirestore, Timestamp, FieldValue } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const dotenv = require('dotenv');

dotenv.config();

// Prevent crashes from async Google Auth background ADC timers when running without service account
process.on('unhandledRejection', (reason) => {
  const msg = reason && reason.message ? reason.message : String(reason);
  if (msg.includes('Could not load the default credentials') || msg.includes('NO_ADC_FOUND') || msg.includes('MetadataLookupWarning')) {
    return;
  }
  console.error('[Firebase Unhandled Rejection]:', reason);
});

/**
 * Initialize Firebase Admin SDK safely
 * Supports:
 * 1. Explicit Service Account credentials via environment variables:
 *    - FIREBASE_PROJECT_ID
 *    - FIREBASE_CLIENT_EMAIL
 *    - FIREBASE_PRIVATE_KEY
 * 2. Service Account JSON file path via:
 *    - FIREBASE_SERVICE_ACCOUNT_PATH
 *    - GOOGLE_APPLICATION_CREDENTIALS
 * 3. Service Account Key string / base64 via:
 *    - FIREBASE_SERVICE_ACCOUNT_KEY
 * 4. Local serviceAccountKey.json file in project or Backend directory (git-ignored)
 * 5. FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST for local emulator testing
 */
let app;
let db;
let auth;
let hasConfiguredCredentials = false;

try {
  const currentApps = getApps();
  if (currentApps.length > 0) {
    app = getApp();
    hasConfiguredCredentials = true;
  } else {
    const projectId = process.env.FIREBASE_PROJECT_ID || 'obms-d42fd';
    let serviceAccount = null;

    // 1. Check FIREBASE_SERVICE_ACCOUNT_KEY (raw JSON or base64 encoded)
    if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
      try {
        const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY.trim();
        const jsonStr = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
        serviceAccount = JSON.parse(jsonStr);
      } catch (err) {
        console.warn('[Firebase Warning] Failed to parse FIREBASE_SERVICE_ACCOUNT_KEY:', err.message);
      }
    }

    // 2. Check explicit service account file path via env
    const explicitPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH || process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (!serviceAccount && explicitPath) {
      const resolvedPath = path.isAbsolute(explicitPath) ? explicitPath : path.resolve(process.cwd(), explicitPath);
      if (fs.existsSync(resolvedPath)) {
        try {
          serviceAccount = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
        } catch (err) {
          console.warn('[Firebase Warning] Failed to read service account from ' + resolvedPath + ':', err.message);
        }
      }
    }

    // 3. Check local serviceAccountKey.json (git-ignored) in Backend root or current working dir
    if (!serviceAccount) {
      const candidatePaths = [
        path.resolve(__dirname, '../../serviceAccountKey.json'),
        path.resolve(process.cwd(), 'serviceAccountKey.json'),
        path.resolve(process.cwd(), 'Backend/serviceAccountKey.json')
      ];
      for (const p of candidatePaths) {
        if (fs.existsSync(p)) {
          try {
            serviceAccount = JSON.parse(fs.readFileSync(p, 'utf8'));
            break;
          } catch (_) {}
        }
      }
    }

    // 4. Check client email and private key env vars
    if (!serviceAccount && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
      let privateKey = process.env.FIREBASE_PRIVATE_KEY.trim();
      if ((privateKey.startsWith('"') && privateKey.endsWith('"')) || (privateKey.startsWith("'") && privateKey.endsWith("'"))) {
        privateKey = privateKey.slice(1, -1);
      }
      privateKey = privateKey.replace(/\\n/g, '\n').replace(/\r\n/g, '\n');

      serviceAccount = {
        projectId,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL.trim(),
        privateKey
      };
    }

    // Initialize Firebase Admin App
    if (serviceAccount) {
      const resolvedProjectId = serviceAccount.project_id || serviceAccount.projectId || projectId;
      app = initializeApp({
        credential: cert(serviceAccount),
        projectId: resolvedProjectId
      });
      hasConfiguredCredentials = true;
    } else {
      app = initializeApp({
        projectId
      });
      hasConfiguredCredentials = !!process.env.FIRESTORE_EMULATOR_HOST;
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
 * Performs actual query when credentials exist, reports connectivity status
 * @returns {Promise<boolean>}
 */
const testFirestoreConnection = async () => {
  if (!hasConfiguredCredentials && !process.env.FIRESTORE_EMULATOR_HOST) {
    return false;
  }

  try {
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Firestore connection check timeout')), 2500)
    );
    // Real query against Firestore
    const readPromise = db.collection('_health_check').limit(1).get();
    await Promise.race([readPromise, timeoutPromise]);
    return true;
  } catch (error) {
    console.warn(`[Firestore Warning] Health check query: ${error.message}`);
    return false;
  }
};

/**
 * Return detailed connection state: 'connected' | 'disconnected' | 'unconfigured'
 * @returns {Promise<'connected'|'disconnected'|'unconfigured'>}
 */
const getFirestoreConnectionStatus = async () => {
  if (!hasConfiguredCredentials && !process.env.FIRESTORE_EMULATOR_HOST) {
    return 'unconfigured';
  }

  try {
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Firestore connection check timeout')), 2500)
    );
    const readPromise = db.collection('_health_check').limit(1).get();
    await Promise.race([readPromise, timeoutPromise]);
    return 'connected';
  } catch (error) {
    return 'disconnected';
  }
};

module.exports = {
  admin,
  app,
  db,
  auth,
  Timestamp,
  FieldValue,
  hasConfiguredCredentials: () => hasConfiguredCredentials,
  testFirestoreConnection,
  getFirestoreConnectionStatus
};
