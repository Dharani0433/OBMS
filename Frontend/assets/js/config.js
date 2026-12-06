/**
 * OBMS Frontend Runtime Configuration
 *
 * Environment resolution order:
 * 1. Preserves any explicit runtime override already set on window.OBMS_API_BASE_URL
 *    (such as isolated E2E / emulator test injections).
 * 2. localhost / 127.0.0.1 -> http://localhost:5000/api
 * 3. Firebase Hosting production domains (obms-d42fd.web.app, obms-d42fd.firebaseapp.com)
 *    -> https://obms-backend-0k6j.onrender.com/api
 * 4. Same-origin reverse-proxy fallback -> /api
 */
(function configureObmsApiBase(globalObj) {
  var PROD_HOSTS = ['obms-d42fd.web.app', 'obms-d42fd.firebaseapp.com'];
  var PROD_API_BASE = 'https://obms-backend-0k6j.onrender.com/api';
  var LOCAL_API_BASE = 'http://localhost:5000/api';

  function normalizeApiBase(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    var trimmed = rawUrl.trim().replace(/\/+$/, '');
    if (!trimmed) return '';
    // Prevent trailing duplicate '/api' segments (e.g. '/api/api' -> '/api')
    return trimmed.replace(/(?:\/api)+$/i, '/api');
  }

  function resolveApiBaseUrl(targetGlobal) {
    var existingOverride = normalizeApiBase(targetGlobal && targetGlobal.OBMS_API_BASE_URL);
    if (existingOverride) {
      return existingOverride;
    }

    var hostname =
      targetGlobal &&
      targetGlobal.location &&
      typeof targetGlobal.location.hostname === 'string'
        ? targetGlobal.location.hostname.toLowerCase()
        : '';

    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '') {
      return LOCAL_API_BASE;
    }

    if (PROD_HOSTS.indexOf(hostname) !== -1) {
      return PROD_API_BASE;
    }

    return '/api';
  }

  if (globalObj) {
    globalObj.OBMS_API_BASE_URL = resolveApiBaseUrl(globalObj);
    globalObj.OBMS_CONFIG = {
      PROD_HOSTS: PROD_HOSTS,
      PROD_API_BASE: PROD_API_BASE,
      LOCAL_API_BASE: LOCAL_API_BASE,
      normalizeApiBase: normalizeApiBase,
      resolveApiBaseUrl: resolveApiBaseUrl
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      PROD_HOSTS: PROD_HOSTS,
      PROD_API_BASE: PROD_API_BASE,
      LOCAL_API_BASE: LOCAL_API_BASE,
      normalizeApiBase: normalizeApiBase,
      resolveApiBaseUrl: resolveApiBaseUrl
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
