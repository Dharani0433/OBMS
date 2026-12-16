const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

// Load environment variables
dotenv.config();

const {
  db,
  testFirestoreConnection,
  getFirestoreConnectionStatus,
  getDatabaseMode,
  getConfigurationError,
  hasConfiguredCredentials,
  isDatabaseReady,
  assertDatabaseAvailable
} = require('./config/firebase');
const { notFoundHandler, errorHandler } = require('./middleware/errorMiddleware');
const {
  securityHeaders,
  configureTrustProxy,
  apiRateLimiter,
  bootstrapRateLimiter
} = require('./middleware/rateLimitMiddleware');

// Import route modules
const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const donorRoutes = require('./routes/donorRoutes');
const recipientRoutes = require('./routes/recipientRoutes');
const bloodBankRoutes = require('./routes/bloodBankRoutes');
const inventoryRoutes = require('./routes/inventoryRoutes');
const donationRoutes = require('./routes/donationRoutes');
const appointmentRoutes = require('./routes/appointmentRoutes');
const bloodRequestRoutes = require('./routes/bloodRequestRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const organizationRoutes = require('./routes/organizationRoutes');
const adminRoutes = require('./routes/adminRoutes');

const app = express();
app.disable('x-powered-by');
configureTrustProxy(app, process.env);
app.use(securityHeaders);

// Middleware: CORS Configuration (supports comma-separated FRONTEND_URL origins in production)
const rawFrontendUrl = process.env.FRONTEND_URL || 'http://localhost:5500';
const productionAllowedOrigins = rawFrontendUrl
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter((o) => o && o !== '*');

const corsOptions = {
  origin: process.env.NODE_ENV === 'production'
    ? (origin, callback) => {
        if (!origin) return callback(null, true);
        const norm = String(origin).trim().replace(/\/+$/, '');
        if (productionAllowedOrigins.includes(norm)) {
          return callback(null, true);
        }
        return callback(new Error('Blocked by CORS policy'));
      }
    : (origin, callback) => {
        if (
          !origin ||
          origin === 'null' ||
          productionAllowedOrigins.includes(String(origin).trim().replace(/\/+$/, '')) ||
          origin.startsWith('http://localhost') ||
          origin.startsWith('http://127.0.0.1')
        ) {
          callback(null, true);
        } else {
          callback(new Error('Blocked by CORS policy'));
        }
      },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['Retry-After', 'X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset']
};

app.use(cors(corsOptions));

// Middleware: Body parsing
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// General API rate limit (excludes OPTIONS and bootstrap read endpoints handled by bootstrapRateLimiter)
app.use('/api', apiRateLimiter);

// Health Check Endpoint (accurately reports mode and connectivity; fails with 503 when cloud/emulator DB is unavailable)
app.get('/api/health', bootstrapRateLimiter, async (req, res) => {
  const databaseMode = getDatabaseMode();
  const firestoreStatus = await getFirestoreConnectionStatus();
  const isHealthy =
    databaseMode === 'mock'
      ? process.env.NODE_ENV !== 'production' && isDatabaseReady()
      : firestoreStatus === 'connected';

  const statusCode = isHealthy ? 200 : 503;

  return res.status(statusCode).json({
    success: isHealthy,
    message: isHealthy ? 'OBMS API is running' : 'OBMS API database unavailable',
    services: {
      databaseMode,
      firestore: firestoreStatus
    }
  });
});

// In-memory short TTL cache for PII-free public landing statistics (bypassed under test runner)
const PUBLIC_STATS_CACHE_TTL_MS = 30 * 1000;
let publicStatsCache = { expiresAt: 0, payload: null };

const countSnapshotOrDocs = async (query) => {
  if (query && typeof query.count === 'function') {
    const agg = await query.count().get();
    return Number(agg?.data?.()?.count || 0);
  }
  const snap = await query.get();
  return snap.size;
};

// Public aggregate statistics endpoint (PII-free counts for landing page)
app.get('/api/public/stats', async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const databaseMode = getDatabaseMode();
    const isTestRuntime = Boolean(process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === 'test');

    if (!isTestRuntime && publicStatsCache.payload && Date.now() < publicStatsCache.expiresAt) {
      res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
      return res.status(200).json(publicStatsCache.payload);
    }

    const [banksSnap, invSnap, completedDonationsCount, donorsSnap] = await Promise.all([
      db.collection('bloodBanks').get(),
      db.collection('bloodInventory').where('status', '==', 'AVAILABLE').get(),
      countSnapshotOrDocs(db.collection('donations').where('donationStatus', '==', 'COMPLETED')),
      db.collection('donors').get()
    ]);

    const verifiedBankIds = new Set();
    let verifiedBloodBanks = 0;
    banksSnap.forEach((doc) => {
      const b = doc.data();
      if (b.isActive !== false && b.isVerified === true) {
        verifiedBloodBanks += 1;
        verifiedBankIds.add(doc.id);
      }
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    let availableBloodUnits = 0;
    invSnap.forEach((doc) => {
      const inv = doc.data();
      if (inv.screeningStatus !== 'CLEARED') return;
      if (!verifiedBankIds.has(inv.bloodBankId)) return;
      const exp =
        inv.expiryDate && typeof inv.expiryDate.toDate === 'function'
          ? inv.expiryDate.toDate()
          : inv.expiryDate
          ? new Date(inv.expiryDate)
          : null;
      if (!exp || exp >= today) {
        availableBloodUnits += Number(inv.quantity) || 0;
      }
    });

    let activeDonors = 0;
    donorsSnap.forEach((doc) => {
      if (doc.data().isActive !== false) activeDonors += 1;
    });

    const responsePayload = {
      success: true,
      message: 'Public aggregate statistics retrieved',
      data: {
        registeredDonors: activeDonors,
        verifiedBloodBanks,
        availableBloodUnits,
        completedDonations: completedDonationsCount,
        databaseMode,
        isLiveData: databaseMode === 'cloud'
      }
    };

    if (!isTestRuntime) {
      publicStatsCache = {
        expiresAt: Date.now() + PUBLIC_STATS_CACHE_TTL_MS,
        payload: responsePayload
      };
      res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    }

    return res.status(200).json(responsePayload);
  } catch (error) {
    next(error);
  }
});

// Register API Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/donors', donorRoutes);
app.use('/api/recipients', recipientRoutes);
app.use('/api/blood-banks', bloodBankRoutes);
app.use('/api/blood/inventory', inventoryRoutes);
app.use('/api/donations', donationRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/blood-requests', bloodRequestRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/organizations', organizationRoutes);
app.use('/api/admin', adminRoutes);

// Register 404 and Global Error Handling Middleware
app.use(notFoundHandler);
app.use(errorHandler);

process.on('unhandledRejection', (reason) => {
  const msg = reason && reason.message ? reason.message : String(reason);
  if (
    msg.includes('Could not load the default credentials') ||
    msg.includes('NO_ADC_FOUND') ||
    msg.includes('MetadataLookupWarning')
  ) {
    return;
  }
  console.error('[Unhandled Rejection]:', reason);
});

// Start server if executed directly
if (require.main === module) {
  const PORT = process.env.PORT || 5000;
  const mode = getDatabaseMode();

  if (process.env.NODE_ENV === 'production' && !isDatabaseReady()) {
    console.error(`[FATAL] Cannot start OBMS API in production: ${getConfigurationError()}`);
    process.exit(1);
  }

  app.listen(PORT, async () => {
    console.log(`===============================================`);
    console.log(` OBMS API Backend Server is running on port ${PORT}`);
    console.log(` Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(` Database Mode: ${mode}`);
    console.log(` Health check: http://localhost:${PORT}/api/health`);
    console.log(`===============================================`);

    if (mode === 'mock') {
      console.log(` [Database] Running in explicit local IN-MEMORY MOCK mode (not Cloud Firestore).`);
      return;
    }

    const firestoreOk = await testFirestoreConnection();
    if (firestoreOk) {
      console.log(` [Firebase] Cloud Firestore connected (${process.env.FIREBASE_PROJECT_ID || 'obms-d42fd'}).`);
    } else if (hasConfiguredCredentials()) {
      console.error(` [Firebase] Cloud Firestore connection check failed.`);
    } else {
      console.error(` [Firebase] ${getConfigurationError() || 'Database not configured.'}`);
    }
  });
}

module.exports = app;
