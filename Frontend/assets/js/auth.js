/**
 * OBMS - Online Blood Management System
 * Authentication & Session Management
 * 
 * Handles token storage, user session retrieval, role-based redirects,
 * and route protection. Never stores raw passwords or sensitive credentials.
 */

const AUTH_KEYS = {
  TOKEN: 'obms_token',
  USER: 'obms_user'
};

const ROLES = {
  ADMIN: 'ADMIN',
  DONOR: 'DONOR',
  RECIPIENT: 'RECIPIENT',
  BLOOD_BANK: 'BLOOD_BANK',
  HOSPITAL: 'HOSPITAL'
};

/**
 * Check if a valid session exists
 * @returns {boolean}
 */
function isAuthenticated() {
  const token = getToken();
  return !!token;
}

/**
 * Retrieve saved JWT token
 * @returns {string|null}
 */
function getToken() {
  return localStorage.getItem(AUTH_KEYS.TOKEN);
}

/**
 * Store JWT token
 * @param {string} token 
 */
function setToken(token) {
  if (token) {
    localStorage.setItem(AUTH_KEYS.TOKEN, token);
  } else {
    localStorage.removeItem(AUTH_KEYS.TOKEN);
  }
}

/**
 * Retrieve current user session object
 * @returns {object|null}
 */
function getCurrentUser() {
  try {
    const raw = localStorage.getItem(AUTH_KEYS.USER);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    console.error('Failed to parse stored user profile', e);
    return null;
  }
}

/**
 * Store user session object (non-sensitive fields only)
 * @param {object} user 
 */
function setCurrentUser(user) {
  if (user) {
    // Sanitize in case password accidentally exists in input
    const sanitized = { ...user };
    delete sanitized.password;
    delete sanitized.confirmPassword;
    localStorage.setItem(AUTH_KEYS.USER, JSON.stringify(sanitized));
  } else {
    localStorage.removeItem(AUTH_KEYS.USER);
  }
}

/**
 * Terminate user session and return to login page
 */
function logout() {
  localStorage.removeItem(AUTH_KEYS.TOKEN);
  localStorage.removeItem(AUTH_KEYS.USER);
  
  // Detect current location to use proper relative path
  const isInsidePages = window.location.pathname.includes('/pages/');
  const target = isInsidePages ? 'login.html' : 'pages/login.html';
  window.location.href = target;
}

/**
 * Redirect user to corresponding portal based on assigned role
 * @param {string} [role] 
 */
function redirectByRole(role) {
  const user = getCurrentUser();
  const targetRole = (role || (user && user.role) || ROLES.DONOR).toUpperCase();
  const isInsidePages = window.location.pathname.includes('/pages/');
  const prefix = isInsidePages ? '' : 'pages/';

  switch (targetRole) {
    case ROLES.ADMIN:
      window.location.href = `${prefix}admin.html`;
      break;
    case ROLES.DONOR:
      window.location.href = `${prefix}donor.html`;
      break;
    case ROLES.RECIPIENT:
      window.location.href = `${prefix}recipient.html`;
      break;
    case ROLES.BLOOD_BANK:
    case ROLES.HOSPITAL:
      window.location.href = `${prefix}dashboard.html`;
      break;
    default:
      window.location.href = `${prefix}dashboard.html`;
      break;
  }
}

/**
 * Guard utility for protected pages
 * @param {Array<string>} [allowedRoles]
 */
function requireAuth(allowedRoles = []) {
  if (!isAuthenticated()) {
    const isInsidePages = window.location.pathname.includes('/pages/');
    const redirectUrl = (isInsidePages ? 'login.html' : 'pages/login.html') + '?returnUrl=' + encodeURIComponent(window.location.pathname);
    window.location.href = redirectUrl;
    return false;
  }

  if (allowedRoles.length > 0) {
    const user = getCurrentUser();
    const userRole = user ? user.role : null;
    if (!allowedRoles.includes(userRole)) {
      alert(`Unauthorized: Access restricted to ${allowedRoles.join(' / ')} accounts.`);
      redirectByRole(userRole);
      return false;
    }
  }

  return true;
}

// Global exposure
window.OBMS_AUTH = {
  ROLES,
  isAuthenticated,
  getToken,
  setToken,
  getCurrentUser,
  setCurrentUser,
  logout,
  redirectByRole,
  requireAuth
};
