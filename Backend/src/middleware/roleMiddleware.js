const { sendForbidden, sendUnauthorized } = require('../utils/response');

/**
 * Middleware to restrict access based on user role(s)
 * @param {string|string[]} roles - Single role or array of allowed roles
 * @returns {Function} Express middleware handler
 */
const requireRole = (roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return sendUnauthorized(res, 'User authentication required.');
    }

    const allowedRoles = Array.isArray(roles) ? roles : [roles];

    // Normalize roles to uppercase
    const normalizedAllowed = allowedRoles.map(r => String(r).toUpperCase());
    const userRole = String(req.user.role || '').toUpperCase();

    if (!normalizedAllowed.includes(userRole)) {
      return sendForbidden(
        res,
        `Access denied. Role '${req.user.role}' is not authorized to access this resource.`
      );
    }

    next();
  };
};

module.exports = requireRole;
