/**
 * OBMS - Online Blood Management System
 * Authentication, Session & Firebase Web SDK Adapter
 */

const AUTH_KEYS = {
  TOKEN: 'obms_token',
  USER: 'obms_user',
  REMEMBER: 'obms_remember_me',
  PENDING_VERIFY: 'obms_pending_verify',
  PENDING_ORG_APP: 'obms_pending_org_application'
};

const ROLES = {
  ADMIN: 'ADMIN',
  STAFF: 'STAFF',
  BLOOD_BANK: 'BLOOD_BANK',
  HOSPITAL: 'HOSPITAL',
  USER: 'USER',
  DONOR: 'DONOR',
  RECIPIENT: 'RECIPIENT'
};

const PUBLIC_ROLES = Object.freeze([ROLES.USER, ROLES.DONOR, ROLES.RECIPIENT]);

function isPublicRole(role) {
  return PUBLIC_ROLES.includes(String(role || '').trim().toUpperCase());
}

let firebaseAuthInstance = null;
let firebaseAuthConfigCache = null;
let firebaseInitPromise = null;
let authStateReadyPromise = null;
let isInitializingFirebaseConfig = false;
let firebaseTokenRefreshPromise = null;

function parseJwtPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = base64.length % 4 ? '='.repeat(4 - (base64.length % 4)) : '';
    const json = typeof atob === 'function' ? atob(base64 + pad) : Buffer.from(base64 + pad, 'base64').toString('utf8');
    return JSON.parse(json);
  } catch (_) {
    return null;
  }
}

function getStoredTokenRemainingSeconds(token) {
  const payload = parseJwtPayload(token);
  if (!payload || typeof payload.exp !== 'number') return -1;
  return Math.floor(payload.exp - Date.now() / 1000);
}

function getRememberPreference() {
  try {
    const val = localStorage.getItem(AUTH_KEYS.REMEMBER);
    return val === null ? true : val === 'true';
  } catch (_) {
    return true;
  }
}

function setRememberPreference(remember) {
  const persist = Boolean(remember);
  try {
    localStorage.setItem(AUTH_KEYS.REMEMBER, persist ? 'true' : 'false');
    if (!persist) {
      // Move existing persisted items into sessionStorage when switching to session-only
      const tok = localStorage.getItem(AUTH_KEYS.TOKEN);
      const usr = localStorage.getItem(AUTH_KEYS.USER);
      if (tok) sessionStorage.setItem(AUTH_KEYS.TOKEN, tok);
      if (usr) sessionStorage.setItem(AUTH_KEYS.USER, usr);
      localStorage.removeItem(AUTH_KEYS.TOKEN);
      localStorage.removeItem(AUTH_KEYS.USER);
    }
  } catch (_) {}
}

function getActiveStorage() {
  return getRememberPreference() ? localStorage : sessionStorage;
}

function isAuthenticated() {
  return Boolean(getToken() && getCurrentUser());
}

function getToken() {
  try {
    return sessionStorage.getItem(AUTH_KEYS.TOKEN) || localStorage.getItem(AUTH_KEYS.TOKEN);
  } catch (_) {
    return null;
  }
}

function setToken(token) {
  try {
    if (token) {
      const active = getActiveStorage();
      const other = active === localStorage ? sessionStorage : localStorage;
      active.setItem(AUTH_KEYS.TOKEN, token);
      other.removeItem(AUTH_KEYS.TOKEN);
    } else {
      localStorage.removeItem(AUTH_KEYS.TOKEN);
      sessionStorage.removeItem(AUTH_KEYS.TOKEN);
    }
  } catch (_) {}
}

function getCurrentUser() {
  try {
    const raw = sessionStorage.getItem(AUTH_KEYS.USER) || localStorage.getItem(AUTH_KEYS.USER);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function setCurrentUser(user) {
  try {
    if (user) {
      const sanitized = { ...user };
      delete sanitized.password;
      delete sanitized.confirmPassword;
      delete sanitized.passwordHash;
      const active = getActiveStorage();
      const other = active === localStorage ? sessionStorage : localStorage;
      active.setItem(AUTH_KEYS.USER, JSON.stringify(sanitized));
      other.removeItem(AUTH_KEYS.USER);
    } else {
      localStorage.removeItem(AUTH_KEYS.USER);
      sessionStorage.removeItem(AUTH_KEYS.USER);
    }
  } catch (_) {}
}

function setPendingVerificationContext(ctx) {
  try {
    if (ctx && ctx.email) {
      const safeReturnUrl = ctx.returnUrl
        ? validateReturnUrl(ctx.returnUrl, null, typeof window !== 'undefined' ? window.location.origin : '', {
            ignoreRoleCheck: true
          })
        : null;
      sessionStorage.setItem(
        AUTH_KEYS.PENDING_VERIFY,
        JSON.stringify({
          email: String(ctx.email),
          name: ctx.name ? String(ctx.name) : '',
          role: ctx.role ? String(ctx.role) : ROLES.USER,
          otpSent: Boolean(ctx.otpSent),
          returnUrl: safeReturnUrl,
          sentAt: ctx.sentAt || Date.now()
        })
      );
    } else {
      sessionStorage.removeItem(AUTH_KEYS.PENDING_VERIFY);
    }
  } catch (_) {}
}

function getPendingVerificationContext() {
  try {
    const raw = sessionStorage.getItem(AUTH_KEYS.PENDING_VERIFY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function sanitizeOrgDraft(draft) {
  if (!draft || typeof draft !== 'object') return null;
  const clone = { ...draft };
  delete clone.password;
  delete clone.confirmPassword;
  delete clone.token;
  if (clone.orgData && typeof clone.orgData === 'object') {
    const orgCopy = { ...clone.orgData };
    delete orgCopy.password;
    delete orgCopy.confirmPassword;
    delete orgCopy.token;
    clone.orgData = orgCopy;
  }
  return clone;
}

function setPendingOrgApplicationDraft(draft) {
  try {
    const clean = sanitizeOrgDraft(draft);
    if (!clean) {
      localStorage.removeItem(AUTH_KEYS.PENDING_ORG_APP);
    } else {
      localStorage.setItem(AUTH_KEYS.PENDING_ORG_APP, JSON.stringify({ ...clean, savedAt: Date.now() }));
    }
  } catch (_) {}
}

function getPendingOrgApplicationDraft() {
  try {
    const raw = localStorage.getItem(AUTH_KEYS.PENDING_ORG_APP);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.savedAt && Date.now() - Number(parsed.savedAt) > 7 * 24 * 60 * 60 * 1000) {
      localStorage.removeItem(AUTH_KEYS.PENDING_ORG_APP);
      return null;
    }
    return sanitizeOrgDraft(parsed);
  } catch (_) {
    return null;
  }
}

function clearPendingOrgApplicationDraft() {
  try {
    localStorage.removeItem(AUTH_KEYS.PENDING_ORG_APP);
  } catch (_) {}
}

function isOrgDraftBoundToUser(draft, user) {
  if (!draft || !draft.orgData || !user) return false;
  if (draft.intendedUserId && user.id) {
    return String(draft.intendedUserId) === String(user.id);
  }
  const draftEmail = String(draft.intendedAccountEmail || '').trim().toLowerCase();
  const userEmail = String(user.email || '').trim().toLowerCase();
  if (!draftEmail || !userEmail) return false;
  return draftEmail === userEmail;
}

async function applyAuthPersistence(rememberMe = true) {
  const persist = Boolean(rememberMe);
  setRememberPreference(persist);
  if (
    firebaseAuthInstance &&
    window.firebase &&
    window.firebase.auth &&
    window.firebase.auth.Auth &&
    window.firebase.auth.Auth.Persistence
  ) {
    const mode = persist
      ? window.firebase.auth.Auth.Persistence.LOCAL
      : window.firebase.auth.Auth.Persistence.SESSION;
    try {
      await firebaseAuthInstance.setPersistence(mode);
    } catch (_) {}
  }
}

function loadScriptOnce(src, timeoutMs = 12000, ordered = false) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      if (existing.getAttribute('data-loaded') === 'true') {
        return resolve();
      }
      if (existing.getAttribute('data-failed') === 'true') {
        existing.remove();
      } else {
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
        return;
      }
    }

    const s = document.createElement('script');
    s.src = src;
    s.async = !ordered;
    const timer = setTimeout(() => {
      s.setAttribute('data-failed', 'true');
      reject(new Error(`Timed out loading Firebase Web SDK (${src})`));
    }, timeoutMs);

    s.onload = () => {
      clearTimeout(timer);
      s.setAttribute('data-loaded', 'true');
      resolve();
    };
    s.onerror = () => {
      clearTimeout(timer);
      s.setAttribute('data-failed', 'true');
      reject(new Error(`Failed to load Firebase Web SDK (${src}). Check network access.`));
    };
    document.head.appendChild(s);
  });
}

function formatFirebaseAuthError(error, fallbackMsg = 'Authentication failed.') {
  const code = error && error.code ? String(error.code) : '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email address or password.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-disabled':
      return 'This account has been disabled. Please contact an administrator.';
    case 'auth/email-already-in-use':
      return 'An account with this email address already exists.';
    case 'auth/weak-password':
      return 'Password does not meet minimum security requirements.';
    case 'auth/too-many-requests':
      return 'Too many failed attempts or verification requests. Please wait a few minutes and try again.';
    case 'auth/network-request-failed':
      return 'Unable to reach Firebase Authentication servers. Check your internet connection and retry.';
    default:
      return (error && error.message) || fallbackMsg;
  }
}

/**
 * Wait once for Firebase Auth SDK IndexedDB persistence restoration on page load.
 */
function waitForFirebaseAuthState(timeoutMs = 2000) {
  if (!firebaseAuthInstance) return Promise.resolve(null);
  if (authStateReadyPromise) return authStateReadyPromise;

  authStateReadyPromise = new Promise((resolve) => {
    let settled = false;
    const finish = (user) => {
      if (!settled) {
        settled = true;
        resolve(user || null);
      }
    };
    const timer = setTimeout(() => finish(firebaseAuthInstance.currentUser), timeoutMs);
    const unsub = firebaseAuthInstance.onAuthStateChanged((user) => {
      clearTimeout(timer);
      if (typeof unsub === 'function') unsub();
      finish(user);
    });
  });

  return authStateReadyPromise;
}

/**
 * Check backend `/api/auth/config` and initialize Firebase Web SDK when Firebase Authentication is enabled.
 * Fail-closed: NEVER caches config across page loads in Web Storage and NEVER falls back to backend-jwt mode if `/api/auth/config` or Firebase SDK loading fails.
 */
async function initFirebaseAuthIfEnabled() {
  if (firebaseAuthConfigCache) return firebaseAuthConfigCache;
  if (firebaseInitPromise) return await firebaseInitPromise;

  firebaseInitPromise = (async () => {
    isInitializingFirebaseConfig = true;
    try {
      if (!window.OBMS_API || typeof window.OBMS_API.getAuthConfig !== 'function') {
        throw new Error('OBMS API client is not initialized.');
      }

      const cfg = await window.OBMS_API.getAuthConfig();
      if (!cfg || typeof cfg.firebaseAuthEnabled !== 'boolean') {
        throw new Error('Server returned an invalid authentication configuration.');
      }

      if (cfg.firebaseAuthEnabled) {
        if (!cfg.firebaseWebConfig || !cfg.firebaseWebConfig.apiKey || !cfg.firebaseWebConfig.appId) {
          throw new Error('Firebase Authentication is enabled on the backend, but Firebase Web App configuration is incomplete.');
        }

        const appSdkUrl = 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js';
        const authSdkUrl = 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js';

        // Load Firebase App and Auth compat scripts concurrently with ordered execution
        await Promise.all([
          loadScriptOnce(appSdkUrl, 12000, true),
          loadScriptOnce(authSdkUrl, 12000, true)
        ]);

        if (!window.firebase || typeof window.firebase.auth !== 'function') {
          throw new Error('Firebase Web SDK failed to register in browser runtime.');
        }

        if (!window.firebase.apps.length) {
          window.firebase.initializeApp(cfg.firebaseWebConfig);
        }

        firebaseAuthInstance = window.firebase.auth();
        if (cfg.authEmulatorUrl && typeof firebaseAuthInstance.useEmulator === 'function') {
          try {
            firebaseAuthInstance.useEmulator(cfg.authEmulatorUrl);
          } catch (_) {
            // Ignore duplicate useEmulator calls on same instance
          }
        }

        firebaseAuthInstance.onIdTokenChanged(async (fbUser) => {
          if (fbUser) {
            const freshToken = await fbUser.getIdToken();
            setToken(freshToken);
          }
        });
      }

      firebaseAuthConfigCache = {
        authProviderMode: cfg.firebaseAuthEnabled ? 'firebase' : 'backend-jwt',
        firebaseAuthEnabled: cfg.firebaseAuthEnabled,
        emailOtpEnabled: Boolean(cfg.emailOtpEnabled),
        emailVerificationMode: cfg.emailVerificationMode || (cfg.emailOtpEnabled ? 'otp' : 'firebase-link'),
        authEmulatorUrl: cfg.authEmulatorUrl || null,
        firebaseWebConfig: cfg.firebaseWebConfig || null
      };
      return firebaseAuthConfigCache;
    } catch (err) {
      firebaseAuthConfigCache = null;
      firebaseInitPromise = null;
      throw err;
    } finally {
      isInitializingFirebaseConfig = false;
    }
  })();

  return await firebaseInitPromise;
}

async function getFreshToken() {
  const stored = getToken();
  const remainingSeconds = getStoredTokenRemainingSeconds(stored);

  // Fast path: if stored token still has > 120s validity, return immediately without blocking navigation
  // while warming Firebase Auth in background if needed
  if (stored && remainingSeconds > 120) {
    if (!firebaseAuthConfigCache && !isInitializingFirebaseConfig) {
      initFirebaseAuthIfEnabled().catch(() => null);
    }
    return stored;
  }

  if (firebaseTokenRefreshPromise) {
    return await firebaseTokenRefreshPromise;
  }

  firebaseTokenRefreshPromise = (async () => {
    try {
      if (firebaseInitPromise) {
        await firebaseInitPromise.catch(() => null);
      } else if (!firebaseAuthConfigCache) {
        await initFirebaseAuthIfEnabled().catch(() => null);
      }
      if (firebaseAuthInstance) {
        await waitForFirebaseAuthState();
        if (firebaseAuthInstance.currentUser) {
          const t = await firebaseAuthInstance.currentUser.getIdToken();
          setToken(t);
          return t;
        }
      }
      return getToken();
    } finally {
      firebaseTokenRefreshPromise = null;
    }
  })();

  return await firebaseTokenRefreshPromise;
}

function getFirebaseAuth() {
  return firebaseAuthInstance;
}

/**
 * Terminate session via backend token revocation (+ Firebase signOut if active) within a bounded timeout
 */
async function logout() {
  const hadToken = Boolean(getToken());
  let backendRevoked = !hadToken;

  const apiLogoutPromise =
    window.OBMS_API && typeof window.OBMS_API.logout === 'function'
      ? window.OBMS_API.logout()
          .then((res) => {
            backendRevoked = Boolean(!res || res.success !== false);
          })
          .catch(() => {
            backendRevoked = false;
          })
      : Promise.resolve();

  const fbSignOutPromise = (async () => {
    try {
      await Promise.race([
        (firebaseInitPromise || initFirebaseAuthIfEnabled()).catch(() => null),
        new Promise((resolve) => setTimeout(() => resolve(null), 4000))
      ]);
      if (firebaseAuthInstance && typeof firebaseAuthInstance.signOut === 'function') {
        await firebaseAuthInstance.signOut();
      } else if (
        window.firebase &&
        Array.isArray(window.firebase.apps) &&
        window.firebase.apps.length > 0 &&
        typeof window.firebase.auth === 'function'
      ) {
        await window.firebase.auth().signOut().catch(() => null);
      }
    } catch (_) {}
  })();

  const timeoutPromise = new Promise((resolve) => setTimeout(resolve, 6000));
  try {
    await Promise.race([Promise.allSettled([apiLogoutPromise, fbSignOutPromise]), timeoutPromise]);
  } catch (_) {}

  try {
    localStorage.removeItem(AUTH_KEYS.TOKEN);
    localStorage.removeItem(AUTH_KEYS.USER);
    sessionStorage.removeItem(AUTH_KEYS.TOKEN);
    sessionStorage.removeItem(AUTH_KEYS.USER);
    sessionStorage.removeItem(AUTH_KEYS.PENDING_VERIFY);
  } catch (_) {}

  const isInsidePages = window.location.pathname.includes('/pages/');
  const baseTarget = isInsidePages ? 'login.html' : 'pages/login.html';
  window.location.href = hadToken && !backendRevoked ? `${baseTarget}?logout=partial` : baseTarget;
}

const RETURN_URL_DESTINATION_ROLES = Object.freeze({
  '/': null,
  '/index.html': null,
  '/pages/inventory.html': null,
  '/pages/blood-banks.html': null,
  '/pages/organization-onboarding.html': null,
  '/pages/hospital.html': Object.freeze([ROLES.HOSPITAL, ROLES.ADMIN]),
  '/pages/dashboard.html': Object.freeze([
    ROLES.ADMIN,
    ROLES.STAFF,
    ROLES.BLOOD_BANK,
    ...PUBLIC_ROLES,
    ROLES.HOSPITAL
  ]),
  '/pages/admin.html': Object.freeze([ROLES.ADMIN]),
  '/pages/staff.html': Object.freeze([ROLES.STAFF, ROLES.BLOOD_BANK, ROLES.ADMIN]),
  '/pages/donor.html': Object.freeze([...PUBLIC_ROLES, ROLES.ADMIN]),
  '/pages/recipient.html': Object.freeze([...PUBLIC_ROLES, ROLES.HOSPITAL, ROLES.ADMIN]),
  '/pages/blood-request.html': Object.freeze([
    ...PUBLIC_ROLES,
    ROLES.HOSPITAL,
    ROLES.ADMIN,
    ROLES.STAFF,
    ROLES.BLOOD_BANK
  ]),
  '/pages/donation.html': Object.freeze([
    ...PUBLIC_ROLES,
    ROLES.ADMIN,
    ROLES.STAFF,
    ROLES.BLOOD_BANK
  ])
});

const UNSAFE_REDIRECT_CHARS_RE = /[\u0000-\u001f\u007f\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff\ufffd\\]/;
const UNSAFE_SCHEME_OR_SLASH_RE = /(^\/\/|\/\/|\\|javascript:|data:|vbscript:|file:)/i;

function isValidPercentEncodingTree(value) {
  if (/%(?![0-9A-Fa-f]{2})/.test(value)) {
    return false;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(value);
  } catch (_) {
    return false;
  }

  if (UNSAFE_REDIRECT_CHARS_RE.test(decoded) || UNSAFE_SCHEME_OR_SLASH_RE.test(decoded)) {
    return false;
  }

  // Reject repeated/nested percent-encoding (e.g. %252F, %2509, %255C) in query/fragment values
  if (/%[0-9A-Fa-f]{2}/.test(decoded)) {
    return false;
  }

  return true;
}

/**
 * Validate and resolve an internal OBMS returnUrl to a canonical absolute same-origin URL.
 * Rejects external origins, protocol-relative URLs, backslashes, ASCII control chars,
 * whitespace bypasses, malformed/repeatedly-encoded inputs, double-slash paths, auth loops,
 * unexpected paths, and unauthorized role destinations.
 */
function validateReturnUrl(rawReturnUrl, role = null, expectedOrigin = null, options = {}) {
  const { ignoreRoleCheck = false } = options || {};
  const originInput =
    expectedOrigin ||
    (typeof window !== 'undefined' && window.location ? window.location.origin : '');

  let baseUrl;
  try {
    baseUrl = new URL(originInput);
  } catch (_) {
    return null;
  }

  if (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') {
    return null;
  }
  const normalizedOrigin = baseUrl.origin;

  if (typeof rawReturnUrl !== 'string' || !rawReturnUrl || rawReturnUrl.length > 2048) {
    return null;
  }

  // Reject any leading/trailing whitespace, ASCII control chars, Unicode whitespace, replacement chars, or backslashes
  if (rawReturnUrl !== rawReturnUrl.trim() || UNSAFE_REDIRECT_CHARS_RE.test(rawReturnUrl)) {
    return null;
  }

  // Reject protocol-relative inputs immediately
  if (rawReturnUrl.startsWith('//')) {
    return null;
  }

  // Accept only single-slash root-relative paths or explicit same-origin HTTP(S) URLs
  const startsWithOriginSlash =
    rawReturnUrl === normalizedOrigin ||
    rawReturnUrl.startsWith(`${normalizedOrigin}/`) ||
    rawReturnUrl.startsWith(`${normalizedOrigin}?`) ||
    rawReturnUrl.startsWith(`${normalizedOrigin}#`);

  if (!rawReturnUrl.startsWith('/') && !startsWithOriginSlash) {
    return null;
  }

  // Extract raw path portion before parsing to catch dot-segments, encoded slashes, and // tricks
  const withoutOrigin = startsWithOriginSlash
    ? rawReturnUrl.slice(normalizedOrigin.length) || '/'
    : rawReturnUrl;
  const queryOrHashIdx = withoutOrigin.search(/[?#]/);
  const rawPath = queryOrHashIdx === -1 ? withoutOrigin : withoutOrigin.slice(0, queryOrHashIdx);

  if (
    !rawPath.startsWith('/') ||
    rawPath.includes('//') ||
    rawPath.includes('%') ||
    rawPath.includes('..') ||
    /\s/.test(rawPath)
  ) {
    return null;
  }

  const tail = queryOrHashIdx === -1 ? '' : withoutOrigin.slice(queryOrHashIdx);
  if (tail && !isValidPercentEncodingTree(tail)) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(rawReturnUrl, normalizedOrigin);
  } catch (_) {
    return null;
  }

  if (
    parsed.origin !== normalizedOrigin ||
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password ||
    parsed.pathname.includes('//') ||
    parsed.pathname !== rawPath
  ) {
    return null;
  }

  if (!Object.prototype.hasOwnProperty.call(RETURN_URL_DESTINATION_ROLES, parsed.pathname)) {
    return null;
  }

  if (!ignoreRoleCheck) {
    const allowedForDest = RETURN_URL_DESTINATION_ROLES[parsed.pathname];
    if (Array.isArray(allowedForDest)) {
      const normalizedRole = role ? String(role).trim().toUpperCase() : '';
      if (!normalizedRole || !allowedForDest.includes(normalizedRole)) {
        return null;
      }
    }
  }

  return parsed.href;
}

function getDefaultPortalForRole(role) {
  const targetRole = String(role || ROLES.USER).toUpperCase();
  switch (targetRole) {
    case ROLES.ADMIN:
      return 'admin.html';
    case ROLES.STAFF:
    case ROLES.BLOOD_BANK:
      return 'staff.html';
    case ROLES.HOSPITAL:
      return 'hospital.html';
    case ROLES.USER:
    case ROLES.DONOR:
    case ROLES.RECIPIENT:
    default:
      return 'dashboard.html';
  }
}

function resolveRedirectDestination(role, returnUrl = null, expectedOrigin = null) {
  const user = getCurrentUser();
  const targetRole = String(role || (user && user.role) || ROLES.USER).toUpperCase();

  const validatedReturnUrl = validateReturnUrl(returnUrl, targetRole, expectedOrigin);
  if (validatedReturnUrl) {
    return validatedReturnUrl;
  }

  const fallbackPath = `/pages/${getDefaultPortalForRole(targetRole)}`;
  const originInput =
    expectedOrigin ||
    (typeof window !== 'undefined' && window.location ? window.location.origin : '');
  try {
    const originUrl = new URL(originInput);
    if (originUrl.protocol === 'http:' || originUrl.protocol === 'https:') {
      return new URL(fallbackPath, originUrl.origin).href;
    }
  } catch (_) {}

  const isInsidePages =
    typeof window !== 'undefined' &&
    window.location &&
    String(window.location.pathname || '').includes('/pages/');
  const prefix = isInsidePages ? '' : 'pages/';
  return `${prefix}${getDefaultPortalForRole(targetRole)}`;
}

function redirectByRole(role, returnUrl = null) {
  const destination = resolveRedirectDestination(role, returnUrl);
  if (typeof window !== 'undefined' && window.location) {
    window.location.href = destination;
  }
  return destination;
}

function requireAuth(allowedRoles = []) {
  if (!isAuthenticated()) {
    const isInsidePages = window.location.pathname.includes('/pages/');
    const candidateReturn =
      (window.location.pathname || '') +
      (window.location.search || '') +
      (window.location.hash || '');
    const safeReturn = validateReturnUrl(candidateReturn, null, window.location.origin, {
      ignoreRoleCheck: true
    });
    const redirectUrl =
      (isInsidePages ? 'login.html' : 'pages/login.html') +
      (safeReturn ? '?returnUrl=' + encodeURIComponent(candidateReturn) : '');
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

const obmsAuthApi = {
  ROLES,
  PUBLIC_ROLES,
  isPublicRole,
  RETURN_URL_DESTINATION_ROLES,
  isAuthenticated,
  getToken,
  setToken,
  getFreshToken,
  getCurrentUser,
  setCurrentUser,
  applyAuthPersistence,
  getRememberPreference,
  setPendingVerificationContext,
  getPendingVerificationContext,
  setPendingOrgApplicationDraft,
  getPendingOrgApplicationDraft,
  clearPendingOrgApplicationDraft,
  isOrgDraftBoundToUser,
  initFirebaseAuthIfEnabled,
  waitForFirebaseAuthState,
  getStoredTokenRemainingSeconds,
  getFirebaseAuth,
  formatFirebaseAuthError,
  logout,
  getDefaultPortalForRole,
  validateReturnUrl,
  resolveRedirectDestination,
  redirectByRole,
  requireAuth
};

if (typeof window !== 'undefined') {
  window.OBMS_AUTH = obmsAuthApi;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = obmsAuthApi;
}
