const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

// Load environment variables
dotenv.config();

const { testFirestoreConnection, getFirestoreConnectionStatus, hasConfiguredCredentials } = require('./config/firebase');
const { notFoundHandler, errorHandler } = require('./middleware/errorMiddleware');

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
const adminRoutes = require('./routes/adminRoutes');

// Initialize Express application
const app = express();

// Middleware: CORS Configuration
const allowedOrigin = process.env.FRONTEND_URL || 'http://localhost:5500';
const corsOptions = {
  origin: process.env.NODE_ENV === 'production'
    ? allowedOrigin
    : (origin, callback) => {
        // Allow requests with no origin (like mobile apps, curl, postman, file://) or matching origin in dev
        if (!origin || origin === 'null' || origin === allowedOrigin || origin.startsWith('http://localhost') || origin.startsWith('http://127.0.0.1')) {
          callback(null, true);
        } else {
          callback(new Error('Blocked by CORS policy'));
        }
      },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
};

app.use(cors(corsOptions));

// Middleware: Body parsing
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Health Check Endpoint
app.get('/api/health', async (req, res) => {
  const firestoreStatus = await getFirestoreConnectionStatus();
  return res.status(200).json({
    success: true,
    message: 'OBMS API is running',
    services: {
      firestore: firestoreStatus
    }
  });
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
app.use('/api/admin', adminRoutes);

// Register 404 and Global Error Handling Middleware
app.use(notFoundHandler);
app.use(errorHandler);

// Global rejection handler to prevent crashes from async Google Auth background timers when running without service account
process.on('unhandledRejection', (reason) => {
  const msg = reason && reason.message ? reason.message : String(reason);
  if (msg.includes('Could not load the default credentials') || msg.includes('NO_ADC_FOUND') || msg.includes('MetadataLookupWarning')) {
    return;
  }
  console.error('[Unhandled Rejection]:', reason);
});

// Start server if executed directly
if (require.main === module) {
  const PORT = process.env.PORT || 5000;
  app.listen(PORT, async () => {
    console.log(`===============================================`);
    console.log(` OBMS API Backend Server is running on port ${PORT}`);
    console.log(` Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(` Health check: http://localhost:${PORT}/api/health`);
    console.log(`===============================================`);

    // Verify Firestore database connectivity
    const firestoreOk = await testFirestoreConnection();
    if (firestoreOk) {
      console.log(` [Firebase] Cloud Firestore connected successfully (Project: ${process.env.FIREBASE_PROJECT_ID || 'obms-d42fd'})`);
    } else if (hasConfiguredCredentials()) {
      console.log(` [Firebase] Cloud Firestore could not connect with configured credentials. Check network / permissions (Project: ${process.env.FIREBASE_PROJECT_ID || 'obms-d42fd'}).`);
    } else {
      console.log(` [Firebase] Firestore initialized. Note: Provide service account credentials in .env to connect to live Cloud Firestore.`);
    }
  });
}

module.exports = app;
