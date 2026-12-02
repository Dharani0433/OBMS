const { sendForbidden, sendUnauthorized } = require('../utils/response');

const ROLES = {
  ADMIN: 'ADMIN',
  STAFF: 'STAFF',
  BLOOD_BANK: 'BLOOD_BANK',
  HOSPITAL: 'HOSPITAL',
  DONOR: 'DONOR',
  RECIPIENT: 'RECIPIENT'
};

const ALL_ROLES = Object.values(ROLES);
const PUBLIC_REGISTER_ROLES = [ROLES.DONOR, ROLES.RECIPIENT];
const PRIVILEGED_ROLES = [ROLES.ADMIN, ROLES.STAFF, ROLES.BLOOD_BANK, ROLES.HOSPITAL];
const BLOOD_BANK_OPERATORS = [ROLES.ADMIN, ROLES.STAFF, ROLES.BLOOD_BANK];

/**
 * Restrict access based on user role(s)
 * @param {string|string[]} roles - Single role or array of allowed roles
 */
const requireRole = (roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return sendUnauthorized(res, 'User authentication required.');
    }

    const allowedRoles = Array.isArray(roles) ? roles : [roles];
    const normalizedAllowed = allowedRoles.map((r) => String(r).toUpperCase());
    const userRole = String(req.user.role || '').toUpperCase();

    if (!normalizedAllowed.includes(userRole)) {
      return sendForbidden(
        res,
        `Access denied. Role '${req.user.role}' is not authorized to access this resource.`
      );
    }

    return next();
  };
};

/**
 * Check if a blood-bank-scoped staff user is permitted to access the given bloodBankId.
 * ADMIN has system-wide access.
 * STAFF / BLOOD_BANK require matching `req.user.bloodBankId`.
 */
const isAuthorizedForBloodBank = (user, targetBloodBankId) => {
  if (!user) return false;
  const role = String(user.role || '').toUpperCase();
  if (role === ROLES.ADMIN) return true;
  if (role === ROLES.STAFF || role === ROLES.BLOOD_BANK) {
    if (!user.bloodBankId) return false;
    if (!targetBloodBankId) return true;
    return String(user.bloodBankId) === String(targetBloodBankId);
  }
  return false;
};

/**
 * Middleware requiring verified status for privileged clinical roles (HOSPITAL, STAFF, BLOOD_BANK)
 */
const requireVerifiedPrivilege = (req, res, next) => {
  if (!req.user) {
    return sendUnauthorized(res, 'User authentication required.');
  }
  const role = String(req.user.role || '').toUpperCase();
  if ((role === ROLES.HOSPITAL || role === ROLES.STAFF || role === ROLES.BLOOD_BANK) && !req.user.isVerified) {
    return sendForbidden(
      res,
      `Access denied. ${role} account must be verified by an administrator before performing this action.`
    );
  }
  return next();
};

module.exports = Object.assign(requireRole, {
  requireRole,
  ROLES,
  ALL_ROLES,
  PUBLIC_REGISTER_ROLES,
  PRIVILEGED_ROLES,
  BLOOD_BANK_OPERATORS,
  isAuthorizedForBloodBank,
  requireVerifiedPrivilege
});
