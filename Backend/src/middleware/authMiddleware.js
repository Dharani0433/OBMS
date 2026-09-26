const { auth, db } = require('../config/firebase');
const { verifyToken } = require('../utils/jwt');
const { sendUnauthorized } = require('../utils/response');

/**
 * Middleware to authenticate requests using either:
 * 1. Firebase ID Token (Bearer <firebase_id_token>)
 * 2. Application JWT Token (Bearer <jwt_token>) for backward compatibility & local sessions
 */
const authMiddleware = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return sendUnauthorized(res, 'Access denied. No authorization header provided.');
  }

  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') {
    return sendUnauthorized(res, 'Invalid authorization format. Format must be: Bearer <token>');
  }

  const token = parts[1];

  // Strategy 1: Try verifying as Firebase Authentication ID token
  try {
    if (auth && typeof auth.verifyIdToken === 'function') {
      const decodedFirebase = await auth.verifyIdToken(token);
      let role = decodedFirebase.role;
      let name = decodedFirebase.name;

      // If custom claim role is not present in token, retrieve role from Firestore user doc
      if (!role && db) {
        try {
          const userDoc = await db.collection('users').doc(decodedFirebase.uid).get();
          if (userDoc.exists) {
            const userData = userDoc.data();
            role = userData.role;
            name = name || userData.name;
          }
        } catch (_) {
          // If Firestore read fails, fall back to default
        }
      }

      req.user = {
        id: decodedFirebase.uid,
        uid: decodedFirebase.uid,
        email: decodedFirebase.email,
        role: (role || 'DONOR').toUpperCase(),
        name: name || decodedFirebase.email
      };
      return next();
    }
  } catch (firebaseErr) {
    // If not a valid Firebase ID token, proceed to Strategy 2 (JWT verification)
  }

  // Strategy 2: Verify using JWT
  try {
    const decodedJwt = verifyToken(token);
    const userId = decodedJwt.id || decodedJwt.uid;

    req.user = {
      id: String(userId),
      uid: String(userId),
      email: decodedJwt.email,
      role: (decodedJwt.role || 'DONOR').toUpperCase(),
      name: decodedJwt.name
    };
    return next();
  } catch (jwtErr) {
    if (jwtErr.name === 'TokenExpiredError') {
      return sendUnauthorized(res, 'Token has expired. Please log in again.');
    }
    return sendUnauthorized(res, 'Invalid token. Authentication failed.');
  }
};

module.exports = authMiddleware;
