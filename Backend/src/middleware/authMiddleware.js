const { auth, db, hasConfiguredCredentials } = require('../config/firebase');
const { verifyToken } = require('../utils/jwt');
const { sendUnauthorized, sendForbidden } = require('../utils/response');

// Authorization checks ALWAYS read live organization & membership state from Firestore (zero stale cache window)
const invalidateOrganizationStatusCache = () => {};

const getAuthoritativeOrganizationAccess = async (orgId, userId) => {
  const cleanOrgId = String(orgId || '').trim();
  const cleanUserId = String(userId || '').trim();
  if (!cleanOrgId) return null;

  const [orgDoc, memberDoc] = await Promise.all([
    db.collection('organizations').doc(cleanOrgId).get(),
    cleanUserId ? db.collection('organizationMembers').doc(`${cleanOrgId}_${cleanUserId}`).get() : Promise.resolve(null)
  ]);

  if (!orgDoc.exists) {
    return {
      organizationStatus: 'MISSING',
      isActive: false,
      memberActive: false
    };
  }

  const orgData = orgDoc.data();
  const memberActive = !memberDoc || !memberDoc.exists ? true : memberDoc.data().status === 'ACTIVE';
  return {
    organizationStatus: String(orgData.status || 'PENDING_VERIFICATION').toUpperCase(),
    isActive: orgData.isActive !== false,
    memberActive
  };
};

const isFirebaseAuthEnabledEnv = () =>
  String(process.env.FIREBASE_AUTH_ENABLED || '').toLowerCase() === 'true';

const isFirebaseAuthRuntimeReady = () =>
  Boolean(
    auth &&
      typeof auth.verifyIdToken === 'function' &&
      (hasConfiguredCredentials() || Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST))
  );

const isFirebaseAuthPrimary = () => {
  if (!isFirebaseAuthEnabledEnv()) return false;
  const isProd = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
  return isProd || isFirebaseAuthRuntimeReady();
};

const isFirebaseSyncRequest = (req) => {
  const reqPath = String(req.originalUrl || req.url || req.path || '').split('?')[0].replace(/\/+$/, '');
  const subPath = String(req.path || '').replace(/\/+$/, '');
  return (
    String(req.method || '').toUpperCase() === 'POST' &&
    (reqPath === '/api/auth/firebase-sync' ||
      (req.baseUrl === '/api/auth' && subPath === '/firebase-sync'))
  );
};

const isRecoveryRequestEndpoint = (req) => {
  const reqPath = String(req.originalUrl || req.url || req.path || '').split('?')[0].replace(/\/+$/, '');
  const subPath = String(req.path || '').replace(/\/+$/, '');
  const method = String(req.method || '').toUpperCase();
  if (method === 'POST') {
    return (
      reqPath === '/api/auth/recovery-requests' ||
      (req.baseUrl === '/api/auth' && subPath === '/recovery-requests')
    );
  }
  if (method === 'GET') {
    return (
      reqPath === '/api/auth/recovery-requests/me' ||
      (req.baseUrl === '/api/auth' && subPath === '/recovery-requests/me')
    );
  }
  return false;
};

const isLogoutRequest = (req) => {
  const reqPath = String(req.originalUrl || req.url || req.path || '').split('?')[0].replace(/\/+$/, '');
  const subPath = String(req.path || '').replace(/\/+$/, '');
  return (
    String(req.method || '').toUpperCase() === 'POST' &&
    (reqPath === '/api/auth/logout' ||
      (req.baseUrl === '/api/auth' && subPath === '/logout'))
  );
};

const isOtpRequest = (req) => {
  const reqPath = String(req.originalUrl || req.url || req.path || '').split('?')[0].replace(/\/+$/, '');
  const subPath = String(req.path || '').replace(/\/+$/, '');
  return (
    String(req.method || '').toUpperCase() === 'POST' &&
    (reqPath === '/api/auth/otp/send' ||
      reqPath === '/api/auth/otp/verify' ||
      reqPath === '/api/auth/otp/sync' ||
      (req.baseUrl === '/api/auth' && (subPath === '/otp/send' || subPath === '/otp/verify' || subPath === '/otp/sync')))
  );
};

/**
 * Authenticate requests using:
 * 1. Firebase Authentication ID Token (primary and sole mechanism when FIREBASE_AUTH_ENABLED=true in cloud/emulator/production)
 * 2. Application HS256 JWT Bearer Token (only when Firebase Authentication is not enabled)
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

  const firebaseRuntimeReady = isFirebaseAuthRuntimeReady();
  const firebasePrimary = isFirebaseAuthPrimary();

  if (firebasePrimary && !firebaseRuntimeReady) {
    return sendUnauthorized(
      res,
      'Firebase Authentication is enabled but Firebase Auth runtime credentials are unavailable.'
    );
  }

  // Strategy 1: Firebase Authentication ID token (Cloud credentials or Auth Emulator)
  if (firebaseRuntimeReady) {
    try {
      const decodedFirebase = await auth.verifyIdToken(token, true);
      authenticatedPrincipal = {
        id: String(decodedFirebase.uid),
        uid: String(decodedFirebase.uid),
        email: decodedFirebase.email || null,
        emailVerified: Boolean(decodedFirebase.email_verified),
        role: decodedFirebase.role ? String(decodedFirebase.role).toUpperCase() : null,
        name: decodedFirebase.name || decodedFirebase.email || null,
        authProvider: 'firebase'
      };
    } catch (fbErr) {
      if (fbErr && fbErr.code === 'auth/id-token-revoked') {
        return sendUnauthorized(res, 'Firebase session has been revoked. Please log in again.');
      }
      if (fbErr && fbErr.code === 'auth/id-token-expired') {
        return sendUnauthorized(res, 'Firebase session has expired. Please log in again.');
      }
      if (firebasePrimary) {
        return sendUnauthorized(
          res,
          'Invalid Firebase ID token. Legacy JWT authentication is disabled while Firebase Authentication is enabled.'
        );
      }
      // Fall through to Strategy 2 only when Firebase Auth is not configured as primary
    }
  }

  // Strategy 2: Application HS256 JWT (strictly prohibited when Firebase Auth is primary)
  if (!authenticatedPrincipal) {
    if (firebasePrimary) {
      return sendUnauthorized(
        res,
        'Firebase ID token required. Legacy JWT authentication is disabled.'
      );
    }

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

  // Server-side email verification enforcement for Firebase Auth ID tokens
  const enforceEmailVerification =
    authenticatedPrincipal.authProvider === 'firebase' &&
    isFirebaseAuthEnabledEnv() &&
    String(process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION ?? 'true').toLowerCase() !== 'false';

  if (enforceEmailVerification && !authenticatedPrincipal.emailVerified) {
    if (!isFirebaseSyncRequest(req) && !isLogoutRequest(req) && !isOtpRequest(req)) {
      return sendForbidden(
        res,
        'Email address is not verified. Please verify your email address before accessing OBMS.'
      );
    }
  }

  // Authoritative lookup against Firestore `users` collection
  if (db) {
    try {
      let userDoc = await db.collection('users').doc(authenticatedPrincipal.id).get();
      if (!userDoc.exists && authenticatedPrincipal.authProvider === 'firebase') {
        const linkedSnap = await db
          .collection('users')
          .where('firebaseUid', '==', authenticatedPrincipal.id)
          .limit(1)
          .get();
        if (!linkedSnap.empty) {
          userDoc = linkedSnap.docs[0];
        }
      }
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

        const resolvedRole = String(userData.role || authenticatedPrincipal.role || 'USER').toUpperCase();
        let resolvedVerified = Boolean(userData.isVerified);
        let organizationStatus = null;

        if (
          userData.organizationId &&
          ['STAFF', 'BLOOD_BANK', 'HOSPITAL'].includes(resolvedRole)
        ) {
          const orgMeta = await getAuthoritativeOrganizationAccess(userData.organizationId, userDoc.id);
          if (orgMeta) {
            organizationStatus = orgMeta.organizationStatus;
            if (organizationStatus !== 'VERIFIED' || !orgMeta.isActive || !orgMeta.memberActive) {
              resolvedVerified = false;
            }
          }
        }

        req.user = {
          id: userDoc.id,
          uid: authenticatedPrincipal.uid,
          email: userData.email || authenticatedPrincipal.email,
          emailVerified: authenticatedPrincipal.emailVerified ?? Boolean(userData.isVerified),
          role: resolvedRole,
          name: userData.name || authenticatedPrincipal.name,
          designation: userData.designation || null,
          isActive: userData.isActive !== false,
          isVerified: resolvedVerified,
          bloodBankId: userData.bloodBankId || userData.assignedBloodBankId || null,
          organizationId: userData.organizationId || null,
          organizationType: userData.organizationType || null,
          organizationName: userData.organizationName || null,
          organizationStatus,
          authProvider: authenticatedPrincipal.authProvider
        };
        return next();
      }
    } catch (dbErr) {
      return sendUnauthorized(res, 'Unable to verify user session against database.');
    }
  }

  // Allow Firebase profile synchronization & self-service missing-profile recovery requests ONLY with a verified Firebase ID token
  if (authenticatedPrincipal.authProvider === 'firebase' && (isFirebaseSyncRequest(req) || isRecoveryRequestEndpoint(req))) {
    req.user = {
      id: authenticatedPrincipal.id,
      uid: authenticatedPrincipal.uid,
      email: authenticatedPrincipal.email,
      emailVerified: Boolean(authenticatedPrincipal.emailVerified),
      role: null,
      name: authenticatedPrincipal.name,
      isActive: true,
      isVerified: Boolean(authenticatedPrincipal.emailVerified),
      isPendingSync: true,
      bloodBankId: null,
      authProvider: 'firebase'
    };
    return next();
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
    role: String(authenticatedPrincipal.role || 'USER').toUpperCase(),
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
  optionalAuthMiddleware,
  isFirebaseAuthEnabledEnv,
  isFirebaseAuthRuntimeReady,
  isFirebaseAuthPrimary,
  invalidateOrganizationStatusCache
});
