const { verifyToken } = require('../utils/jwt');
const { sendUnauthorized } = require('../utils/response');

/**
 * Middleware to authenticate requests using JWT Bearer token
 */
const authMiddleware = (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return sendUnauthorized(res, 'Access denied. No authorization header provided.');
  }

  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') {
    return sendUnauthorized(res, 'Invalid authorization format. Format must be: Bearer <token>');
  }

  const token = parts[1];

  try {
    const decoded = verifyToken(token);
    // Attach decoded user information to request
    req.user = {
      id: decoded.id,
      email: decoded.email,
      role: decoded.role,
      name: decoded.name
    };
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return sendUnauthorized(res, 'Token has expired. Please log in again.');
    }
    return sendUnauthorized(res, 'Invalid token. Authentication failed.');
  }
};

module.exports = authMiddleware;
