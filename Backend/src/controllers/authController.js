const authService = require('../services/authService');
const otpService = require('../services/otpService');
const { resolveEmailProviderConfig } = require('../services/emailService');
const { auth, getDatabaseMode } = require('../config/firebase');
const { isFirebaseAuthPrimary, isFirebaseAuthRuntimeReady } = require('../middleware/authMiddleware');
const { verifyToken } = require('../utils/jwt');
const { sendCreated, sendSuccess, sendForbidden, sendError } = require('../utils/response');

/**
 * Handle public user registration (restricted to DONOR and RECIPIENT in authService).
 * Disabled in Firebase-primary mode to prevent legacy JWT registration bypasses.
 */
const register = async (req, res, next) => {
  try {
    if (isFirebaseAuthPrimary()) {
      return sendForbidden(
        res,
        'Legacy password registration is disabled while Firebase Authentication is enabled. Please register via Firebase Authentication.'
      );
    }

    const {
      name,
      fullName,
      email,
      phone,
      password,
      role,
      blood_group,
      bloodGroup,
      dateOfBirth,
      gender,
      address,
      city,
      state,
      pincode,
      registrationIntent,
      designation
    } = req.body;

    const result = await authService.registerUser({
      name: name || fullName,
      fullName: fullName || name,
      email,
      phone,
      password,
      role,
      blood_group: blood_group || bloodGroup,
      bloodGroup: bloodGroup || blood_group,
      dateOfBirth,
      gender,
      address,
      city,
      state,
      pincode,
      registrationIntent,
      designation
    });

    return sendCreated(res, 'User registered successfully', result);
  } catch (error) {
    next(error);
  }
};

/**
 * Handle user login.
 * Disabled in Firebase-primary mode to prevent legacy JWT login bypasses.
 */
const login = async (req, res, next) => {
  try {
    if (isFirebaseAuthPrimary()) {
      return sendForbidden(
        res,
        'Legacy JWT password login is disabled while Firebase Authentication is enabled. Please sign in with Firebase Authentication.'
      );
    }

    const { email, password } = req.body;
    const result = await authService.loginUser(email, password);

    return sendSuccess(res, 'Login successful', result);
  } catch (error) {
    next(error);
  }
};

/**
 * Handle forgot password request (never claims email sent when unconfigured)
 */
const forgotPassword = async (req, res, next) => {
  try {
    const { email } = req.body;
    const result = await authService.sendPasswordResetEmail(email);
    return sendSuccess(res, result.message, result);
  } catch (error) {
    next(error);
  }
};

/**
 * Handle user logout:
 * - Revokes Firebase Authentication refresh tokens (`auth.revokeRefreshTokens`) and updates Firestore `tokenVersion` when a Firebase ID token is supplied
 * - Revokes HS256 JWT `tokenVersion` when legacy JWT mode is active
 */
const logout = async (req, res, next) => {
  try {
    let userId = null;
    let firebaseRevoked = false;
    const authHeader = req.headers.authorization;
    let revokePromise = Promise.resolve(false);

    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7);

      if (isFirebaseAuthRuntimeReady()) {
        try {
          const decodedFb = await auth.verifyIdToken(token);
          userId = decodedFb.uid || null;
          if (userId && typeof auth.revokeRefreshTokens === 'function') {
            revokePromise = auth
              .revokeRefreshTokens(userId)
              .then(() => true)
              .catch(() => false);
          }
        } catch (_) {
          // Ignore expired/invalid Firebase ID token during logout
        }
      }

      if (!userId && !isFirebaseAuthPrimary()) {
        try {
          const decoded = verifyToken(token);
          userId = decoded.id || decoded.uid || null;
        } catch (_) {
          // Ignore expired/invalid JWT during logout
        }
      }
    }

    const [revokedFlag, result] = await Promise.all([
      revokePromise,
      authService.logoutUser(userId, { firebaseRevoked: false })
    ]);
    firebaseRevoked = Boolean(revokedFlag);
    result.firebaseTokensRevoked = firebaseRevoked;
    result.tokenRevoked = Boolean(result.tokenRevoked || firebaseRevoked);
    return sendSuccess(res, 'Logout successful', result);
  } catch (error) {
    next(error);
  }
};

/**
 * Get profile of current authenticated user
 */
const getProfile = async (req, res, next) => {
  try {
    const user = await authService.getUserProfile(req.user.id);
    return sendSuccess(res, 'Profile retrieved successfully', user);
  } catch (error) {
    next(error);
  }
};

/**
 * Return frontend authentication configuration (non-secret public Firebase Web SDK config if configured)
 */
const getAuthConfig = async (req, res) => {
  const isProd = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
  const rawEmuHost = !isProd ? String(process.env.FIREBASE_AUTH_EMULATOR_HOST || '').trim() : '';
  const authEmulatorUrl = rawEmuHost
    ? rawEmuHost.startsWith('http://') || rawEmuHost.startsWith('https://')
      ? rawEmuHost
      : `http://${rawEmuHost}`
    : null;

  const apiKey = process.env.FIREBASE_WEB_API_KEY || (authEmulatorUrl ? 'demo-obms-local-api-key' : '');
  const authDomain = process.env.FIREBASE_WEB_AUTH_DOMAIN || (authEmulatorUrl ? 'localhost' : '');
  const projectId = process.env.FIREBASE_PROJECT_ID || '';
  const appId = process.env.FIREBASE_WEB_APP_ID || (authEmulatorUrl ? '1:000000000000:web:emulator' : '');
  const isMockMode = getDatabaseMode() === 'mock';
  const firebaseAuthEnabled = Boolean(
    String(process.env.FIREBASE_AUTH_ENABLED || '').toLowerCase() === 'true' &&
      (!isMockMode || String(process.env.ALLOW_MOCK_FIREBASE_CONFIG || '').toLowerCase() === 'true') &&
      apiKey &&
      authDomain &&
      projectId &&
      appId
  );

  const emailCfg = resolveEmailProviderConfig();

  return sendSuccess(res, 'Authentication configuration retrieved', {
    authProviderMode: firebaseAuthEnabled ? 'firebase' : 'backend-jwt',
    firebaseAuthEnabled,
    emailOtpEnabled: Boolean(emailCfg.configured),
    emailVerificationMode: emailCfg.configured ? 'otp' : 'firebase-link',
    authEmulatorUrl: firebaseAuthEnabled ? authEmulatorUrl : null,
    firebaseWebConfig: firebaseAuthEnabled
      ? {
          apiKey,
          authDomain,
          projectId,
          appId,
          messagingSenderId: process.env.FIREBASE_WEB_MESSAGING_SENDER_ID || undefined
        }
      : null
  });
};

/**
 * Generate & send 6-digit email verification OTP to the authenticated user.
 */
const sendEmailOtp = async (req, res, next) => {
  try {
    const result = await otpService.sendVerificationOtp(req.user);
    return sendSuccess(res, 'A 6-digit verification code has been sent to your email.', result);
  } catch (error) {
    if (error && error.statusCode) {
      if (error.retryAfterSeconds) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
      }
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
        code: error.code || 'OTP_SEND_FAILED',
        ...(error.retryAfterSeconds ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
        errors: []
      });
    }
    return next(error);
  }
};

/**
 * Verify submitted 6-digit email OTP atomically.
 */
const verifyEmailOtp = async (req, res, next) => {
  try {
    const code = (req.body && (req.body.code || req.body.otp)) || '';
    const result = await otpService.verifyEmailOtp(req.user, code);
    return sendSuccess(res, 'Email verified successfully.', result);
  } catch (error) {
    if (error && error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
        code: error.code || 'OTP_VERIFY_FAILED',
        ...(typeof error.attemptsRemaining === 'number'
          ? { attemptsRemaining: error.attemptsRemaining }
          : {}),
        ...(error.syncPending ? { syncPending: true } : {}),
        errors: []
      });
    }
    return next(error);
  }
};

/**
 * Retry auth-provider sync after OTP verification if Firebase Auth update timed out.
 */
const syncPendingOtp = async (req, res, next) => {
  try {
    const result = await otpService.retryPendingOtpSync(req.user);
    return sendSuccess(res, 'Email verification synchronization completed.', result);
  } catch (error) {
    if (error && error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
        code: error.code || 'OTP_SYNC_FAILED',
        ...(error.syncPending ? { syncPending: true } : {}),
        errors: []
      });
    }
    return next(error);
  }
};

/**
 * Synchronize authenticated Firebase Auth user with Firestore profile
 */
const firebaseSync = async (req, res, next) => {
  try {
    const user = await authService.syncFirebaseAuthUser({
      uid: req.user.uid || req.user.id,
      email: req.user.email || req.body.email,
      emailVerified: Boolean(req.user.emailVerified),
      name: req.body.name || req.body.fullName || req.user.name,
      phone: req.body.phone,
      role: req.body.role,
      bloodGroup: req.body.bloodGroup || req.body.blood_group,
      dateOfBirth: req.body.dateOfBirth,
      gender: req.body.gender,
      address: req.body.address,
      city: req.body.city,
      state: req.body.state,
      pincode: req.body.pincode,
      registrationIntent: req.body.registrationIntent,
      designation: req.body.designation,
      syncContext: req.body.syncContext
    });
    return sendSuccess(res, 'User profile synchronized successfully', user);
  } catch (error) {
    if (error && error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
        code: error.code || null,
        recoveryEligible: Boolean(error.recoveryEligible),
        emailVerified: Boolean(req.user && req.user.emailVerified),
        errors: []
      });
    }
    return next(error);
  }
};

/**
 * Submit a controlled profile recovery request for an email-verified Firebase Auth user whose Firestore profile is missing
 */
const submitRecoveryRequest = async (req, res, next) => {
  try {
    const requestRecord = await authService.submitProfileRecoveryRequest({
      uid: req.user.uid || req.user.id,
      email: req.user.email,
      emailVerified: Boolean(req.user.emailVerified),
      name: req.body.name || req.body.fullName || req.user.name,
      phone: req.body.phone,
      reason: req.body.reason
    });
    return sendCreated(res, 'Account recovery request submitted for administrator review', requestRecord);
  } catch (error) {
    if (error && error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
        code: error.code || null,
        errors: []
      });
    }
    return next(error);
  }
};

/**
 * Retrieve the signed-in Firebase Auth user's pending/resolved profile recovery request status
 */
const getMyRecoveryRequest = async (req, res, next) => {
  try {
    const requestRecord = await authService.getMyRecoveryRequest(req.user.uid || req.user.id);
    return sendSuccess(res, 'Recovery request status retrieved', requestRecord);
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  register,
  login,
  forgotPassword,
  logout,
  getProfile,
  getAuthConfig,
  firebaseSync,
  submitRecoveryRequest,
  getMyRecoveryRequest,
  sendEmailOtp,
  verifyEmailOtp,
  syncPendingOtp
};
