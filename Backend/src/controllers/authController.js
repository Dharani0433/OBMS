const authService = require('../services/authService');
const { verifyToken } = require('../utils/jwt');
const { sendCreated, sendSuccess } = require('../utils/response');

/**
 * Handle public user registration (restricted to DONOR and RECIPIENT in authService)
 */
const register = async (req, res, next) => {
  try {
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
      pincode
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
      pincode
    });

    return sendCreated(res, 'User registered successfully', result);
  } catch (error) {
    next(error);
  }
};

/**
 * Handle user login
 */
const login = async (req, res, next) => {
  try {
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
 * Handle user logout and revoke current JWT tokenVersion when Bearer token is provided
 */
const logout = async (req, res, next) => {
  try {
    let userId = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const decoded = verifyToken(authHeader.slice(7));
        userId = decoded.id || decoded.uid || null;
      } catch (_) {
        // Ignore expired/invalid token during logout
      }
    }

    const result = await authService.logoutUser(userId);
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
  const apiKey = process.env.FIREBASE_WEB_API_KEY || '';
  const authDomain = process.env.FIREBASE_WEB_AUTH_DOMAIN || '';
  const projectId = process.env.FIREBASE_PROJECT_ID || '';
  const appId = process.env.FIREBASE_WEB_APP_ID || '';
  const firebaseAuthEnabled = Boolean(
    String(process.env.FIREBASE_AUTH_ENABLED || '').toLowerCase() === 'true' &&
      apiKey &&
      authDomain &&
      projectId &&
      appId
  );

  return sendSuccess(res, 'Authentication configuration retrieved', {
    authProviderMode: firebaseAuthEnabled ? 'firebase' : 'backend-jwt',
    firebaseAuthEnabled,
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
      pincode: req.body.pincode
    });
    return sendSuccess(res, 'User profile synchronized successfully', user);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  register,
  login,
  forgotPassword,
  logout,
  getProfile,
  getAuthConfig,
  firebaseSync
};
