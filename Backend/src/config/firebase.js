const fs = require('fs');
const path = require('path');
const { initializeApp, getApps, getApp, cert } = require('firebase-admin/app');
const { getFirestore, Timestamp, FieldValue } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const dotenv = require('dotenv');

dotenv.config();

const VALID_DB_MODES = ['mock', 'emulator', 'cloud'];

/**
 * Prevent crashes from async Google Auth background ADC timers when running in local mock/test modes
 */
process.on('unhandledRejection', (reason) => {
  const msg = reason && reason.message ? reason.message : String(reason);
  if (
    msg.includes('Could not load the default credentials') ||
    msg.includes('NO_ADC_FOUND') ||
    msg.includes('MetadataLookupWarning')
  ) {
    return;
  }
  console.error('[Firebase Unhandled Rejection]:', reason);
});

const isPlaceholderCredential = (email, key) => {
  if (!email || !key) return true;
  const emailLower = String(email).toLowerCase();
  if (
    emailLower.includes('xxxxx') ||
    emailLower.includes('your-service-account') ||
    emailLower.includes('example.com') ||
    emailLower.includes('placeholder')
  ) {
    return true;
  }
  if (
    key.includes('...') ||
    key.includes('YourKeyHere') ||
    key.includes('Your\\nPrivate\\nKey') ||
    key.length < 100
  ) {
    return true;
  }
  return false;
};

const isValidFirebaseProjectId = (projectId) => {
  return typeof projectId === 'string' && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId.trim());
};

const isTestEnvironment = (env = process.env) => {
  return Boolean(
    env.NODE_TEST_CONTEXT ||
    String(env.NODE_ENV || '').toLowerCase() === 'test'
  );
};

/**
 * Extract explicit service account credentials from env or local file
 */
const loadServiceAccount = (env = process.env) => {
  const warnings = [];
  let serviceAccount = null;

  // 1. Inline JSON or base64 service account key
  if (env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    try {
      const raw = env.FIREBASE_SERVICE_ACCOUNT_KEY.trim();
      const jsonStr = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
      serviceAccount = JSON.parse(jsonStr);
    } catch (err) {
      warnings.push(`Failed to parse FIREBASE_SERVICE_ACCOUNT_KEY: ${err.message}`);
    }
  }

  // 2. Explicit service account file path
  const explicitPath = env.FIREBASE_SERVICE_ACCOUNT_PATH || env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!serviceAccount && explicitPath) {
    const resolvedPath = path.isAbsolute(explicitPath)
      ? explicitPath
      : path.resolve(process.cwd(), explicitPath);
    if (fs.existsSync(resolvedPath)) {
      try {
        serviceAccount = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
      } catch (err) {
        warnings.push(`Failed to read service account file at ${resolvedPath}: ${err.message}`);
      }
    } else {
      warnings.push(`Configured service account path does not exist: ${resolvedPath}`);
    }
  }

  // 3. Local git-ignored serviceAccountKey.json
  if (!serviceAccount && !env.DISABLE_LOCAL_SERVICE_ACCOUNT_DISCOVERY) {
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
        } catch (err) {
          warnings.push(`Failed to read ${p}: ${err.message}`);
        }
      }
    }
  }

  // 4. Individual client email & private key env vars
  if (!serviceAccount && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY) {
    let privateKey = String(env.FIREBASE_PRIVATE_KEY).trim();
    if (
      (privateKey.startsWith('"') && privateKey.endsWith('"')) ||
      (privateKey.startsWith("'") && privateKey.endsWith("'"))
    ) {
      privateKey = privateKey.slice(1, -1);
    }
    privateKey = privateKey.replace(/\\n/g, '\n').replace(/\r\n/g, '\n');

    if (!isPlaceholderCredential(env.FIREBASE_CLIENT_EMAIL, privateKey)) {
      serviceAccount = {
        projectId: env.FIREBASE_PROJECT_ID,
        clientEmail: String(env.FIREBASE_CLIENT_EMAIL).trim(),
        privateKey
      };
    } else {
      warnings.push('Placeholder values detected in FIREBASE_CLIENT_EMAIL or FIREBASE_PRIVATE_KEY.');
    }
  }

  return { serviceAccount, warnings };
};

/**
 * Resolve database mode and validate security/configuration constraints.
 * Supported DB_MODE values: 'mock', 'emulator', 'cloud'
 */
const resolveDatabaseConfig = (env = process.env) => {
  const nodeEnv = String(env.NODE_ENV || 'development').toLowerCase();
  const isProd = nodeEnv === 'production';
  const isTest = isTestEnvironment(env);
  const requestedMode = env.DB_MODE ? String(env.DB_MODE).trim().toLowerCase() : null;

  if (requestedMode && !VALID_DB_MODES.includes(requestedMode)) {
    throw new Error(`Invalid DB_MODE '${requestedMode}'. Allowed values: ${VALID_DB_MODES.join(', ')}.`);
  }

  if (isProd && requestedMode === 'mock') {
    throw new Error('SECURITY VIOLATION: DB_MODE=mock is strictly prohibited when NODE_ENV=production.');
  }

  if (isProd && requestedMode === 'emulator') {
    throw new Error('SECURITY VIOLATION: DB_MODE=emulator is strictly prohibited when NODE_ENV=production.');
  }

  const projectId = env.FIREBASE_PROJECT_ID ? String(env.FIREBASE_PROJECT_ID).trim() : '';
  const { serviceAccount, warnings } = loadServiceAccount(env);
  const useAdc = String(env.FIREBASE_USE_ADC || '').toLowerCase() === 'true' || Boolean(env.K_SERVICE);
  const hasEmulatorHost = Boolean(env.FIRESTORE_EMULATOR_HOST);

  // Determine effective mode
  let mode = requestedMode;
  if (!mode) {
    if (isProd) {
      mode = 'cloud';
    } else if (isTest) {
      mode = hasEmulatorHost ? 'emulator' : 'mock';
    } else if (hasEmulatorHost) {
      mode = 'emulator';
    } else if (serviceAccount || useAdc) {
      mode = 'cloud';
    } else {
      // Never silently activate MockFirestore outside test runner or explicit DB_MODE=mock
      mode = 'cloud';
    }
  }

  // Guard against accidental live Firestore connection during automated testing
  if (isTest && mode === 'cloud') {
    throw new Error(
      'Automated tests are blocked from connecting to live Cloud Firestore. Use DB_MODE=mock or DB_MODE=emulator.'
    );
  }

  const resolvedProjectId =
    (serviceAccount && (serviceAccount.project_id || serviceAccount.projectId)) ||
    projectId ||
    (mode !== 'cloud' ? 'obms-local' : '');

  if (mode === 'cloud') {
    if (!resolvedProjectId || !isValidFirebaseProjectId(resolvedProjectId)) {
      return {
        mode,
        projectId: resolvedProjectId || null,
        serviceAccount: null,
        useAdc: false,
        hasCredentials: false,
        isReady: false,
        error: 'FIREBASE_PROJECT_ID is missing or invalid for cloud mode.',
        warnings
      };
    }

    if (serviceAccount && projectId && (serviceAccount.project_id || serviceAccount.projectId)) {
      const saProjectId = serviceAccount.project_id || serviceAccount.projectId;
      if (saProjectId !== projectId) {
        return {
          mode,
          projectId,
          serviceAccount: null,
          useAdc: false,
          hasCredentials: false,
          isReady: false,
          error: `Firebase project ID mismatch: FIREBASE_PROJECT_ID='${projectId}' does not match service account project '${saProjectId}'.`,
          warnings
        };
      }
    }

    if (!serviceAccount && !useAdc) {
      return {
        mode,
        projectId: resolvedProjectId,
        serviceAccount: null,
        useAdc: false,
        hasCredentials: false,
        isReady: false,
        error:
          'Cloud Firestore credentials are missing. Provide service account credentials (FIREBASE_CLIENT_EMAIL/FIREBASE_PRIVATE_KEY, FIREBASE_SERVICE_ACCOUNT_KEY, or serviceAccountKey.json), set FIREBASE_USE_ADC=true, or explicitly set DB_MODE=mock in non-production.',
        warnings
      };
    }
  }

  if (mode === 'emulator' && !hasEmulatorHost) {
    return {
      mode,
      projectId: resolvedProjectId || 'obms-emulator',
      serviceAccount: null,
      useAdc: false,
      hasCredentials: false,
      isReady: false,
      error: 'DB_MODE=emulator requires FIRESTORE_EMULATOR_HOST to be configured (e.g. localhost:8080).',
      warnings
    };
  }

  return {
    mode,
    projectId: resolvedProjectId,
    serviceAccount,
    useAdc,
    hasCredentials: mode === 'cloud' && (Boolean(serviceAccount) || useAdc),
    isReady: true,
    error: null,
    warnings
  };
};

/**
 * Initialize a Firebase context from environment settings.
 * Isolated helper allows deterministic testing without mutating global app state.
 */
const createFirebaseContext = (env = process.env, options = {}) => {
  const config = resolveDatabaseConfig(env);
  let app = null;
  let db = null;
  let auth = null;

  for (const w of config.warnings) {
    if (!isTestEnvironment(env)) {
      console.warn(`[Firebase Config Warning] ${w}`);
    }
  }

  if (config.mode === 'mock') {
    const { createMockFirestore } = require('./mockFirestore');
    db = createMockFirestore();
    return {
      config,
      app: null,
      db,
      auth: null
    };
  }

  if (!config.isReady) {
    if (options.throwOnUnconfigured) {
      const err = new Error(config.error);
      err.statusCode = 503;
      throw err;
    }
    return {
      config,
      app: null,
      db: null,
      auth: null
    };
  }

  if (!options.skipSdkInit) {
    const existingApps = getApps();
    if (existingApps.length > 0) {
      app = getApp();
    } else if (config.serviceAccount) {
      app = initializeApp({
        credential: cert(config.serviceAccount),
        projectId: config.projectId
      });
    } else {
      app = initializeApp({
        projectId: config.projectId
      });
    }

    db = getFirestore(app);
    if (existingApps.length === 0) {
      try {
        db.settings({ ignoreUndefinedProperties: true });
      } catch (settingsErr) {
        if (!String(settingsErr.message || '').includes('already been initialized')) {
          throw settingsErr;
        }
      }
    }
    auth = getAuth(app);
  }

  return {
    config,
    app,
    db,
    auth
  };
};

// Initialize primary runtime context
const primaryContext = createFirebaseContext(process.env, {
  throwOnUnconfigured: false
});

const { config: activeConfig, app, db, auth } = primaryContext;

if (activeConfig.error && !isTestEnvironment()) {
  console.error(`[Firebase Config Error] (${activeConfig.mode} mode): ${activeConfig.error}`);
}

const admin = {
  get apps() {
    return getApps();
  },
  app: (name) => (name ? getApp(name) : (getApps().length > 0 ? getApp() : null)),
  initializeApp,
  credential: { cert },
  firestore: Object.assign(
    (appInstance) => {
      if (activeConfig.mode === 'mock') return db;
      return getFirestore(appInstance || (getApps().length > 0 ? getApp() : undefined));
    },
    { Timestamp, FieldValue }
  ),
  auth: (appInstance) => {
    if (activeConfig.mode === 'mock') return null;
    return getAuth(appInstance || (getApps().length > 0 ? getApp() : undefined));
  }
};

const getDatabaseMode = () => activeConfig.mode;
const hasConfiguredCredentials = () => activeConfig.hasCredentials;
const isDatabaseReady = () => Boolean(db) && activeConfig.isReady;
const getConfigurationError = () => activeConfig.error;

/**
 * Ensure database is initialized before handling DB-backed operations
 */
const assertDatabaseAvailable = () => {
  if (!db || !activeConfig.isReady) {
    const err = new Error(
      activeConfig.error || 'Database service is not configured or unavailable.'
    );
    err.statusCode = 503;
    throw err;
  }
  return db;
};

const runFirestoreHealthProbe = async () => {
  const timeoutMs = Math.max(
    parseInt(process.env.FIRESTORE_HEALTH_TIMEOUT_MS || '12000', 10) || 12000,
    1000
  );
  let timer = null;
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Firestore connection check timeout')), timeoutMs);
    });
    const readPromise = db.collection('_health_check').limit(1).get();
    await Promise.race([readPromise, timeoutPromise]);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message };
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * Test connectivity to Cloud Firestore or Emulator.
 * Explicitly returns false for mock mode so mock DB is never reported as live Cloud Firestore.
 * @returns {Promise<boolean>}
 */
const testFirestoreConnection = async () => {
  if (activeConfig.mode === 'mock' || !db || !activeConfig.isReady) {
    return false;
  }
  const res = await runFirestoreHealthProbe();
  if (!res.ok) {
    console.warn(`[Firestore Warning] Health check query failed: ${res.error}`);
  }
  return res.ok;
};

/**
 * Return detailed database status without misreporting in-memory mock as live Cloud Firestore.
 * @returns {Promise<'connected'|'disconnected'|'unconfigured'|'mock'>}
 */
const getFirestoreConnectionStatus = async () => {
  if (activeConfig.mode === 'mock') {
    return 'mock';
  }
  if (!db || !activeConfig.isReady) {
    return 'unconfigured';
  }
  const res = await runFirestoreHealthProbe();
  return res.ok ? 'connected' : 'disconnected';
};

module.exports = {
  admin,
  app,
  db,
  auth,
  Timestamp,
  FieldValue,
  VALID_DB_MODES,
  isPlaceholderCredential,
  isValidFirebaseProjectId,
  resolveDatabaseConfig,
  createFirebaseContext,
  getDatabaseMode,
  hasConfiguredCredentials,
  isDatabaseReady,
  getConfigurationError,
  assertDatabaseAvailable,
  testFirestoreConnection,
  getFirestoreConnectionStatus
};
