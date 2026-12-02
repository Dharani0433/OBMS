const { auth, db, hasConfiguredCredentials } = require('../config/firebase');
const { verifyToken } = require('../utils/jwt');
const { sendUnauthorized, sendForbidden } = require('../utils/response');

/**
 * Authenticate requests using:
 * 1. Firebase Authentication ID Token (when Firebase Auth is configured)
 * 2. Application HS256 JWT Bearer Token
 *
 * When a user record exists in Firestore `users`, role, active status, tokenVersion,
 * verification status, and assigned bloodBankId are loaded authoritatively from the database.
 */
const authMiddleware = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return sendUnauthorized(res, 'Access denied. No authorization header provided.');
  }

  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1]) {
    return sendUnauthorized(res, 'Invalid authorization format. Format must be: Bearer <token>');
  }

  const token = parts[1];
  let authenticatedPrincipal = null;

  // Strategy 1: Firebase Authentication ID token (only when cloud/emulator auth is configured)
  if (auth && typeof auth.verifyIdToken === 'function' && hasConfiguredCredentials()) {
    try {
      const decodedFirebase = await auth.verifyIdToken(token, true);
      authenticatedPrincipal = {
        id: String(decodedFirebase.uid),
        uid: String(decodedFirebase.uid),
        email: decodedFirebase.email || null,
        role: decodedFirebase.role ? String(decodedFirebase.role).toUpperCase() : null,
        name: decodedFirebase.name || decodedFirebase.email || null,
        authProvider: 'firebase'
      };
    } catch (_) {
      // Fall through to Strategy 2 (application JWT)
    }
  }

  // Strategy 2: Application HS256 JWT
  if (!authenticatedPrincipal) {
    try {
      const decodedJwt = verifyToken(token);
      const userId = decodedJwt.id || decodedJwt.uid;
      if (!userId) {
        return sendUnauthorized(res, 'Invalid token payload. Missing user identifier.');
      }

      authenticatedPrincipal = {
        id: String(userId),
        uid: String(userId),
        email: decodedJwt.email || null,
        role: decodedJwt.role ? String(decodedJwt.role).toUpperCase() : null,
        name: decodedJwt.name || null,
        tokenVersion: decodedJwt.tokenVersion,
        authProvider: 'jwt'
      };
    } catch (jwtErr) {
      if (jwtErr.name === 'TokenExpiredError') {
        return sendUnauthorized(res, 'Token has expired. Please log in again.');
      }
      return sendUnauthorized(res, 'Invalid token. Authentication failed.');
    }
  }

  // Authoritative lookup against Firestore `users` collection
  if (db) {
    try {
      const userDoc = await db.collection('users').doc(authenticatedPrincipal.id).get();
      if (userDoc.exists) {
        const userData = userDoc.data();

        if (userData.isActive === false) {
          return sendForbidden(res, 'Account is inactive or suspended. Contact an administrator.');
        }

        // Enforce server-side token revocation on logout/password reset
        if (
          typeof userData.tokenVersion === 'number' &&
          authenticatedPrincipal.authProvider === 'jwt'
        ) {
          const tokenVer =
            typeof authenticatedPrincipal.tokenVersion === 'number'
              ? authenticatedPrincipal.tokenVersion
              : 0;
          if (tokenVer < userData.tokenVersion) {
            return sendUnauthorized(res, 'Session has been revoked. Please log in again.');
          }
        }

        req.user = {
          id: authenticatedPrincipal.id,
          uid: authenticatedPrincipal.id,
          email: userData.email || authenticatedPrincipal.email,
          role: String(userData.role || authenticatedPrincipal.role || 'DONOR').toUpperCase(),
          name: userData.name || authenticatedPrincipal.name,
          isActive: userData.isActive !== false,
          isVerified: Boolean(userData.isVerified),
          bloodBankId: userData.bloodBankId || userData.assignedBloodBankId || null,
          authProvider: authenticatedPrincipal.authProvider
        };
        return next();
      }
    } catch (dbErr) {
      return sendUnauthorized(res, 'Unable to verify user session against database.');
    }
  }

  // In production, do not authenticate users without an active user record in Firestore
  if (String(process.env.NODE_ENV || '').toLowerCase() === 'production') {
    return sendUnauthorized(res, 'User account does not exist or is no longer active.');
  }

  // Non-production fallback for stateless synthetic unit-test tokens
  req.user = {
    id: authenticatedPrincipal.id,
    uid: authenticatedPrincipal.uid,
    email: authenticatedPrincipal.email,
    role: String(authenticatedPrincipal.role || 'DONOR').toUpperCase(),
    name: authenticatedPrincipal.name,
    isActive: true,
    isVerified: Boolean(authenticatedPrincipal.role !== 'HOSPITAL'),
    bloodBankId: null,
    authProvider: authenticatedPrincipal.authProvider
  };
  return next();
};

/**
 * Optional authentication middleware: attaches req.user when a valid Bearer token
 * is supplied, and safely falls back to req.user = null when absent or invalid.
 */
const optionalAuthMiddleware = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    req.user = null;
    return next();
  }

  let handled = false;
  const noopRes = {
    status: () => noopRes,
    json: () => {
      if (!handled) {
        handled = true;
        req.user = null;
        next();
      }
      return noopRes;
    }
  };

  return authMiddleware(req, noopRes, () => {
    if (!handled) {
      handled = true;
      next();
    }
  });
};

module.exports = Object.assign(authMiddleware, {
  authMiddleware,
  optionalAuthMiddleware
});
