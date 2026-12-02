/**
 * OBMS - Online Blood Management System
 * Authentication, Session & Firebase Web SDK Adapter
 */

const AUTH_KEYS = {
  TOKEN: 'obms_token',
  USER: 'obms_user'
};

const ROLES = {
  ADMIN: 'ADMIN',
  STAFF: 'STAFF',
  DONOR: 'DONOR',
  RECIPIENT: 'RECIPIENT',
  BLOOD_BANK: 'BLOOD_BANK',
  HOSPITAL: 'HOSPITAL'
};

let firebaseAuthInstance = null;
let firebaseAuthConfigCache = null;

function isAuthenticated() {
  return Boolean(getToken() && getCurrentUser());
}

function getToken() {
  return localStorage.getItem(AUTH_KEYS.TOKEN);
}

function setToken(token) {
  if (token) {
    localStorage.setItem(AUTH_KEYS.TOKEN, token);
  } else {
    localStorage.removeItem(AUTH_KEYS.TOKEN);
  }
}

function getCurrentUser() {
  try {
    const raw = localStorage.getItem(AUTH_KEYS.USER);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function setCurrentUser(user) {
  if (user) {
    const sanitized = { ...user };
    delete sanitized.password;
    delete sanitized.confirmPassword;
    delete sanitized.passwordHash;
    localStorage.setItem(AUTH_KEYS.USER, JSON.stringify(sanitized));
  } else {
    localStorage.removeItem(AUTH_KEYS.USER);
  }
}

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) {
      return resolve();
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

/**
 * Check backend `/api/auth/config` and initialize Firebase Web SDK if enabled on obms-d42fd.
 * Safely stays in backend-jwt mode when Firebase Authentication is not enabled.
 */
async function initFirebaseAuthIfEnabled() {
  if (firebaseAuthConfigCache) return firebaseAuthConfigCache;
  try {
    if (!window.OBMS_API || typeof window.OBMS_API.getAuthConfig !== 'function') {
      return { authProviderMode: 'backend-jwt', firebaseAuthEnabled: false };
    }
    const cfg = await window.OBMS_API.getAuthConfig();
    if (cfg && cfg.firebaseAuthEnabled && cfg.firebaseWebConfig) {
      await loadScriptOnce('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
      await loadScriptOnce('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js');
      if (window.firebase) {
        if (!window.firebase.apps.length) {
          window.firebase.initializeApp(cfg.firebaseWebConfig);
        }
        firebaseAuthInstance = window.firebase.auth();
        firebaseAuthInstance.onIdTokenChanged(async (fbUser) => {
          if (fbUser) {
            const freshToken = await fbUser.getIdToken();
            setToken(freshToken);
          }
        });
      }
    }
    firebaseAuthConfigCache = cfg || { authProviderMode: 'backend-jwt', firebaseAuthEnabled: false };
    return firebaseAuthConfigCache;
  } catch (_) {
    return { authProviderMode: 'backend-jwt', firebaseAuthEnabled: false };
  }
}

async function getFreshToken() {
  if (firebaseAuthInstance && firebaseAuthInstance.currentUser) {
    const t = await firebaseAuthInstance.currentUser.getIdToken();
    setToken(t);
    return t;
  }
  return getToken();
}

function getFirebaseAuth() {
  return firebaseAuthInstance;
}

/**
 * Terminate session via backend token revocation (+ Firebase signOut if active)
 */
async function logout() {
  try {
    if (window.OBMS_API && typeof window.OBMS_API.logout === 'function') {
      await window.OBMS_API.logout();
    }
  } catch (_) {}

  try {
    if (firebaseAuthInstance) {
      await firebaseAuthInstance.signOut();
    }
  } catch (_) {}

  localStorage.removeItem(AUTH_KEYS.TOKEN);
  localStorage.removeItem(AUTH_KEYS.USER);

  const isInsidePages = window.location.pathname.includes('/pages/');
  const target = isInsidePages ? 'login.html' : 'pages/login.html';
  window.location.href = target;
}

function getDefaultPortalForRole(role) {
  const targetRole = String(role || ROLES.DONOR).toUpperCase();
  switch (targetRole) {
    case ROLES.ADMIN:
      return 'admin.html';
    case ROLES.STAFF:
    case ROLES.BLOOD_BANK:
      return 'staff.html';
    case ROLES.DONOR:
      return 'donor.html';
    case ROLES.RECIPIENT:
    case ROLES.HOSPITAL:
      return 'recipient.html';
    default:
      return 'dashboard.html';
  }
}

function redirectByRole(role, returnUrl = null) {
  if (returnUrl && returnUrl.startsWith('/') && !returnUrl.startsWith('//')) {
    window.location.href = returnUrl;
    return;
  }
  const user = getCurrentUser();
  const targetRole = (role || (user && user.role) || ROLES.DONOR).toUpperCase();
  const isInsidePages = window.location.pathname.includes('/pages/');
  const prefix = isInsidePages ? '' : 'pages/';
  window.location.href = `${prefix}${getDefaultPortalForRole(targetRole)}`;
}

function requireAuth(allowedRoles = []) {
  if (!isAuthenticated()) {
    const isInsidePages = window.location.pathname.includes('/pages/');
    const redirectUrl =
      (isInsidePages ? 'login.html' : 'pages/login.html') +
      '?returnUrl=' +
      encodeURIComponent(window.location.pathname);
    window.location.href = redirectUrl;
    return false;
  }

  if (allowedRoles.length > 0) {
    const user = getCurrentUser();
    const userRole = user && user.role ? String(user.role).toUpperCase() : null;
    const normalizedAllowed = allowedRoles.map((r) => String(r).toUpperCase());
    if (!userRole || !normalizedAllowed.includes(userRole)) {
      if (window.OBMS_UI && typeof window.OBMS_UI.showToast === 'function') {
        window.OBMS_UI.showToast(
          `Access restricted to ${normalizedAllowed.join(' / ')} accounts.`,
          'error'
        );
      }
      redirectByRole(userRole);
      return false;
    }
  }

  return true;
}

window.OBMS_AUTH = {
  ROLES,
  isAuthenticated,
  getToken,
  setToken,
  getFreshToken,
  getCurrentUser,
  setCurrentUser,
  initFirebaseAuthIfEnabled,
  getFirebaseAuth,
  logout,
  getDefaultPortalForRole,
  redirectByRole,
  requireAuth
};
