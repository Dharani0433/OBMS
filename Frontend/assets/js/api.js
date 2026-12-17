/**
 * OBMS - Online Blood Management System
 * Centralized REST API Service Layer
 *
 * - Uses window.OBMS_API_BASE_URL when configured, localhost:5000/api on local dev hosts,
 *   or relative '/api' in production hosting environments (no production localhost references).
 * - Never masks real backend errors or returns simulated mock payloads.
 */

const isLocalDevHost = () => {
  if (typeof window === 'undefined' || !window.location) return false;
  const host = String(window.location.hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '';
};

const normalizeApiBaseUrl = (rawUrl) => {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return trimmed.replace(/(?:\/api)+$/i, '/api');
};

const buildApiUrl = (baseUrl, endpoint) => {
  const cleanBase = normalizeApiBaseUrl(baseUrl) || (isLocalDevHost() ? 'http://localhost:5000/api' : '/api');
  let cleanEndpoint = String(endpoint || '');
  cleanEndpoint = cleanEndpoint.startsWith('/') ? cleanEndpoint : `/${cleanEndpoint}`;
  if (/\/api$/i.test(cleanBase) && /^\/api(\/|$)/i.test(cleanEndpoint)) {
    cleanEndpoint = cleanEndpoint.slice(4) || '/';
  }
  return `${cleanBase}${cleanEndpoint}`;
};

const isRemoteBackendUrl = (baseUrl) => {
  return (
    /^https?:\/\//i.test(String(baseUrl || '')) &&
    !/\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(String(baseUrl || ''))
  );
};

const isIdempotentReadMethod = (method) => {
  const norm = String(method || 'GET').trim().toUpperCase();
  return norm === 'GET' || norm === 'HEAD';
};

const resolvedInitialBase =
  normalizeApiBaseUrl(typeof window !== 'undefined' ? window.OBMS_API_BASE_URL : '') ||
  (isLocalDevHost() ? 'http://localhost:5000/api' : '/api');

const API_CONFIG = {
  BASE_URL: resolvedInitialBase,
  TIMEOUT_MS: isRemoteBackendUrl(resolvedInitialBase) ? 55000 : 12000,
  COLD_START_RETRY_DELAY_MS: 1500
};

/**
 * Core HTTP Request Wrapper
 * @param {string} endpoint - API path (e.g. '/auth/login')
 * @param {object} options - Fetch options (method, headers, body, skipAuthRedirect, timeoutMs, retryOnColdStart)
 * @returns {Promise<any>}
 */
async function apiRequest(endpoint, options = {}) {
  const effectiveBase =
    normalizeApiBaseUrl(typeof window !== 'undefined' && window.OBMS_API_BASE_URL ? window.OBMS_API_BASE_URL : '') ||
    API_CONFIG.BASE_URL;
  const url = buildApiUrl(effectiveBase, endpoint);
  const method = String(options.method || 'GET').trim().toUpperCase();
  const isRemote = isRemoteBackendUrl(effectiveBase);
  const requestTimeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : isRemote
      ? 55000
      : API_CONFIG.TIMEOUT_MS;

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...(options.headers || {})
  };

  // Refresh Firebase ID token only on authenticated requests (prevents circular loop on /auth/config)
  let token = null;
  if (!options.skipAuth) {
    token =
      (typeof window !== 'undefined' && window.OBMS_AUTH && typeof window.OBMS_AUTH.getToken === 'function'
        ? window.OBMS_AUTH.getToken()
        : null) ||
      sessionStorage.getItem('obms_token') ||
      localStorage.getItem('obms_token');
    if (
      typeof window !== 'undefined' &&
      window.OBMS_AUTH &&
      typeof window.OBMS_AUTH.getFreshToken === 'function'
    ) {
      try {
        const fresh = await window.OBMS_AUTH.getFreshToken();
        if (fresh) token = fresh;
      } catch (_) {}
    }
  }

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const fetchConfig = {
    method,
    headers
  };

  if (options.body && typeof options.body === 'object') {
    fetchConfig.body = JSON.stringify(options.body);
  } else if (typeof options.body === 'string') {
    fetchConfig.body = options.body;
  }

  // Strictly permit at most one automatic retry ONLY for idempotent GET/HEAD reads on remote cold-start edge glitches.
  // Never automatically retry non-idempotent POST/PUT/PATCH/DELETE writes.
  const canRetryColdStart =
    isRemote &&
    isIdempotentReadMethod(method) &&
    options.retryOnColdStart !== false;
  const maxAttempts = canRetryColdStart ? 2 : 1;

  let response;
  let data = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), requestTimeoutMs);

    try {
      response = await fetch(url, { ...fetchConfig, signal: controller.signal });
    } catch (netErr) {
      clearTimeout(timeoutId);
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, API_CONFIG.COLD_START_RETRY_DELAY_MS));
        continue;
      }

      if (netErr && netErr.name === 'AbortError') {
        const timeoutError = new Error(
          isRemote
            ? 'The OBMS API service is waking up or taking longer than expected. Please wait a moment and try again.'
            : `Request timed out after ${Math.ceil(requestTimeoutMs / 1000)}s. Please try again.`
        );
        timeoutError.isTimeout = true;
        throw timeoutError;
      }

      const connError = new Error(
        isRemote
          ? 'Unable to reach the OBMS API service right now (free-tier instances can take up to 50s to wake from inactivity). Please wait a moment and retry.'
          : `Unable to reach OBMS API server (${effectiveBase}). Please check your connection or ensure the backend service is running.`
      );
      connError.isNetworkError = true;
      throw connError;
    } finally {
      clearTimeout(timeoutId);
    }

    data = await response.json().catch(() => null);

    // Retry once ONLY on transient proxy wake-up HTTP 502/503/504 without structured Express JSON error body
    const isTransientProxyWakeup =
      !response.ok &&
      (response.status === 502 || response.status === 503 || response.status === 504) &&
      (!data || !data.message);

    if (isTransientProxyWakeup && attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, API_CONFIG.COLD_START_RETRY_DELAY_MS));
      continue;
    }

    break;
  }

  if (!response.ok) {
    const isGatewayWakeup =
      (response.status === 502 || response.status === 503 || response.status === 504) &&
      (!data || !data.message);
    let errorMsg = isGatewayWakeup
      ? 'The OBMS API service is waking up from inactivity. Please wait a moment and retry.'
      : (data && data.message) || `Request failed (${response.status} ${response.statusText})`;

    if (data && Array.isArray(data.errors) && data.errors.length > 0 && typeof data.errors[0] === 'object') {
      const firstErr = data.errors[0];
      if (firstErr.message) {
        errorMsg = `${errorMsg} (${firstErr.message})`;
      }
    }

    let retryAfterSeconds = null;
    if (response.status === 429) {
      const retryHeader = response.headers.get('Retry-After');
      const resetHeader = response.headers.get('X-RateLimit-Reset');
      if (retryHeader && /^\d+$/.test(retryHeader.trim())) {
        retryAfterSeconds = parseInt(retryHeader.trim(), 10);
      } else if (resetHeader && /^\d+$/.test(resetHeader.trim())) {
        retryAfterSeconds = Math.max(1, parseInt(resetHeader.trim(), 10) - Math.floor(Date.now() / 1000));
      }

      const baseMsg = (data && data.message) || 'Too many requests. Please wait a moment and try again.';
      if (retryAfterSeconds && retryAfterSeconds > 0) {
        const waitText =
          retryAfterSeconds >= 60
            ? `${Math.ceil(retryAfterSeconds / 60)} minute(s)`
            : `${retryAfterSeconds} second(s)`;
        errorMsg = `${baseMsg} Retry after ${waitText}.`;
      } else {
        errorMsg = baseMsg;
      }
    }

    // Handle expired/revoked session on authenticated routes
    if (response.status === 401 && !options.skipAuthRedirect && typeof window !== 'undefined') {
      const path = window.location.pathname || '';
      const isAuthPage =
        path.includes('login.html') ||
        path.includes('register.html') ||
        path.includes('forgot-password.html') ||
        path.includes('verify-email.html');
      const existingTok = sessionStorage.getItem('obms_token') || localStorage.getItem('obms_token');
      if (!isAuthPage && existingTok) {
        localStorage.removeItem('obms_token');
        localStorage.removeItem('obms_user');
        sessionStorage.removeItem('obms_token');
        sessionStorage.removeItem('obms_user');
        if (window.OBMS_AUTH && typeof window.OBMS_AUTH.getFirebaseAuth === 'function') {
          const fbAuth = window.OBMS_AUTH.getFirebaseAuth();
          if (fbAuth && typeof fbAuth.signOut === 'function') {
            fbAuth.signOut().catch(() => {});
          }
        }
        const prefix = path.includes('/pages/') ? '' : 'pages/';
        window.location.href = `${prefix}login.html?reason=session_expired`;
      }
    }

    const error = new Error(errorMsg);
    error.status = response.status;
    error.code = (data && data.code) || null;
    error.data = data;
    if (response.status === 429) {
      error.isRateLimited = true;
      error.retryAfterSeconds = retryAfterSeconds;
    }
    throw error;
  }

  // Normalize standard backend envelope { success, message, data }
  if (data && typeof data === 'object') {
    if (Array.isArray(data.data)) {
      const arr = data.data;
      arr.success = data.success !== false;
      arr.message = data.message || '';
      arr.count = data.count !== undefined ? data.count : arr.length;
      arr.data = arr;
      return arr;
    }
    if (data.data && typeof data.data === 'object' && !Array.isArray(data.data)) {
      return {
        ...data.data,
        success: data.success !== false,
        message: data.message || '',
        data: data.data
      };
    }
  }

  return data;
}

/* ==========================================================================
   Public & Health Endpoints
   ========================================================================== */
async function getHealth() {
  return await apiRequest('/health', { skipAuth: true, skipAuthRedirect: true });
}

async function getPublicStats() {
  return await apiRequest('/public/stats', { skipAuth: true, skipAuthRedirect: true });
}

/* ==========================================================================
   Authentication & User Endpoints
   ========================================================================== */
async function getAuthConfig() {
  return await apiRequest('/auth/config', { skipAuth: true, skipAuthRedirect: true });
}

async function login(credentials) {
  return await apiRequest('/auth/login', {
    method: 'POST',
    body: credentials,
    skipAuth: true,
    skipAuthRedirect: true
  });
}

async function register(userData) {
  return await apiRequest('/auth/register', {
    method: 'POST',
    body: userData,
    skipAuth: true,
    skipAuthRedirect: true
  });
}

async function firebaseSync(profileData) {
  return await apiRequest('/auth/firebase-sync', {
    method: 'POST',
    body: profileData
  });
}

async function submitRecoveryRequest(payload = {}) {
  return await apiRequest('/auth/recovery-requests', {
    method: 'POST',
    body: payload,
    skipAuthRedirect: true
  });
}

async function getMyRecoveryRequest() {
  return await apiRequest('/auth/recovery-requests/me', {
    skipAuthRedirect: true
  });
}

async function sendEmailOtp() {
  return await apiRequest('/auth/otp/send', {
    method: 'POST',
    body: {},
    skipAuthRedirect: true
  });
}

async function verifyEmailOtp(code) {
  return await apiRequest('/auth/otp/verify', {
    method: 'POST',
    body: { code },
    skipAuthRedirect: true
  });
}

async function syncPendingOtp() {
  return await apiRequest('/auth/otp/sync', {
    method: 'POST',
    body: {},
    skipAuthRedirect: true
  });
}

async function forgotPassword(email) {
  return await apiRequest('/auth/forgot-password', {
    method: 'POST',
    body: { email },
    skipAuth: true,
    skipAuthRedirect: true
  });
}

async function logout() {
  try {
    await apiRequest('/auth/logout', { method: 'POST', skipAuthRedirect: true, timeoutMs: 6000 });
    return { success: true };
  } catch (err) {
    return { success: false, message: (err && err.message) || 'Backend revocation failed' };
  }
}

async function deactivateAccount(password) {
  return await apiRequest('/users/deactivate', {
    method: 'POST',
    body: { password }
  });
}

async function getProfile() {
  return await apiRequest('/users/profile');
}

async function updateUserProfile(profileData) {
  return await apiRequest('/users/profile', {
    method: 'PUT',
    body: profileData
  });
}

/* ==========================================================================
   Donor & Recipient Endpoints
   ========================================================================== */
async function getDonorEligibility() {
  return await apiRequest('/donors/eligibility');
}

async function getDonorProfile() {
  return await apiRequest('/donors/profile');
}

async function updateDonorProfile(profileData) {
  return await apiRequest('/donors/profile', {
    method: 'PUT',
    body: profileData
  });
}

async function getDonorDonations() {
  return await apiRequest('/donors/donations');
}

async function getRecipientProfile() {
  return await apiRequest('/recipients/profile');
}

async function updateRecipientProfile(profileData) {
  return await apiRequest('/recipients/profile', {
    method: 'PUT',
    body: profileData
  });
}

async function getRecipientRequests() {
  return await apiRequest('/recipients/requests');
}

/* ==========================================================================
   Blood Banks & Blood Inventory Endpoints
   ========================================================================== */
async function getBloodBanks(filters = {}) {
  const clean = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/blood-banks${query ? '?' + query : ''}`, { skipAuthRedirect: true });
}

async function getBloodBankById(id) {
  return await apiRequest(`/blood-banks/${encodeURIComponent(id)}`, { skipAuthRedirect: true });
}

async function createBloodBank(bankData) {
  return await apiRequest('/blood-banks', { method: 'POST', body: bankData });
}

async function updateBloodBank(id, bankData) {
  return await apiRequest(`/blood-banks/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: bankData
  });
}

async function getBankAppointmentSlots(bankId) {
  return await apiRequest(`/blood-banks/${encodeURIComponent(bankId)}/slots`, { skipAuthRedirect: true });
}

async function updateBankAppointmentSlots(bankId, slotConfig) {
  return await apiRequest(`/blood-banks/${encodeURIComponent(bankId)}/slots`, {
    method: 'PUT',
    body: slotConfig
  });
}

async function getBloodInventory(filters = {}) {
  const clean = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/blood/inventory${query ? '?' + query : ''}`, { skipAuthRedirect: true });
}

async function getInventoryAlerts(bloodBankId = '') {
  const q = bloodBankId ? `?bloodBankId=${encodeURIComponent(bloodBankId)}` : '';
  return await apiRequest(`/blood/inventory/alerts${q}`);
}

async function createInventory(inventoryData) {
  return await apiRequest('/blood/inventory', { method: 'POST', body: inventoryData });
}

async function updateInventory(id, inventoryData) {
  return await apiRequest(`/blood/inventory/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: inventoryData
  });
}

async function releaseInventory(id, clearanceData) {
  return await apiRequest(`/blood/inventory/${encodeURIComponent(id)}/release`, {
    method: 'PUT',
    body: clearanceData
  });
}

async function deleteInventory(id) {
  return await apiRequest(`/blood/inventory/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/* ==========================================================================
   Appointments, Donations & Blood Requests
   ========================================================================== */
async function createAppointment(apptData) {
  return await apiRequest('/appointments', { method: 'POST', body: apptData });
}

async function getAppointments(params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/appointments${query ? '?' + query : ''}`);
}

async function updateAppointment(id, updateData) {
  return await apiRequest(`/appointments/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: updateData
  });
}

async function cancelAppointment(id) {
  return await apiRequest(`/appointments/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

async function createDonation(donationData) {
  return await apiRequest('/donations', { method: 'POST', body: donationData });
}

async function getDonations(params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/donations${query ? '?' + query : ''}`);
}

async function updateDonation(id, updateData) {
  return await apiRequest(`/donations/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: updateData
  });
}

async function acknowledgeDonation(id) {
  return await apiRequest(`/donations/${encodeURIComponent(id)}/acknowledge`, { method: 'POST' });
}

async function createBloodRequest(requestData) {
  return await apiRequest('/blood-requests', { method: 'POST', body: requestData });
}

async function getBloodRequests(params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/blood-requests${query ? '?' + query : ''}`);
}

async function getBloodRequestDetails(id) {
  return await apiRequest(`/blood-requests/${encodeURIComponent(id)}/details`);
}

async function respondToBloodRequest(id, payload) {
  return await apiRequest(`/blood-requests/${encodeURIComponent(id)}/respond`, {
    method: 'POST',
    body: payload
  });
}

async function postBloodRequestMessage(id, payload) {
  return await apiRequest(`/blood-requests/${encodeURIComponent(id)}/messages`, {
    method: 'POST',
    body: payload
  });
}

async function confirmHospitalReceipt(id, payload = {}) {
  return await apiRequest(`/blood-requests/${encodeURIComponent(id)}/confirm-receipt`, {
    method: 'POST',
    body: payload
  });
}

async function issueBloodRequest(id, payload = {}) {
  return await apiRequest(`/blood-requests/${encodeURIComponent(id)}/issue`, {
    method: 'POST',
    body: payload
  });
}

async function updateBloodRequest(id, updateData) {
  return await apiRequest(`/blood-requests/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: updateData
  });
}

async function deleteBloodRequest(id) {
  return await apiRequest(`/blood-requests/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/* ==========================================================================
   Organization Onboarding, Verification & Staff Invitations
   ========================================================================== */
async function applyForOrganization(orgData) {
  return await apiRequest('/organizations/apply', { method: 'POST', body: orgData });
}

async function getMyOrganizations() {
  return await apiRequest('/organizations/my');
}

async function resubmitOrganization(orgId, updates) {
  return await apiRequest(`/organizations/${encodeURIComponent(orgId)}/resubmit`, {
    method: 'PUT',
    body: updates
  });
}

async function getOrganizations(params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/organizations${query ? '?' + query : ''}`);
}

async function getOrganizationById(id) {
  return await apiRequest(`/organizations/${encodeURIComponent(id)}`);
}

async function reviewOrganization(id, decisionPayload) {
  return await apiRequest(`/organizations/${encodeURIComponent(id)}/review`, {
    method: 'PUT',
    body: decisionPayload
  });
}

async function updateOrganizationProfile(id, profileData) {
  return await apiRequest(`/organizations/${encodeURIComponent(id)}/profile`, {
    method: 'PUT',
    body: profileData
  });
}

async function getOrganizationMembers(orgId) {
  return await apiRequest(`/organizations/${encodeURIComponent(orgId)}/members`);
}

async function revokeOrganizationMember(orgId, memberId) {
  return await apiRequest(`/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(memberId)}`, {
    method: 'DELETE'
  });
}

async function getOrganizationInvitations(orgId) {
  return await apiRequest(`/organizations/${encodeURIComponent(orgId)}/invitations`);
}

async function createOrganizationInvitation(orgId, payload) {
  return await apiRequest(`/organizations/${encodeURIComponent(orgId)}/invitations`, {
    method: 'POST',
    body: payload
  });
}

async function revokeOrganizationInvitation(orgId, inviteId) {
  return await apiRequest(`/organizations/${encodeURIComponent(orgId)}/invitations/${encodeURIComponent(inviteId)}`, {
    method: 'DELETE'
  });
}

async function getMyInvitations() {
  return await apiRequest('/organizations/invitations/my');
}

async function acceptOrganizationInvitation(payload) {
  return await apiRequest('/organizations/invitations/accept', {
    method: 'POST',
    body: payload
  });
}

async function declineOrganizationInvitation(inviteId) {
  return await apiRequest(`/organizations/invitations/${encodeURIComponent(inviteId)}/decline`, {
    method: 'POST'
  });
}

async function resendOrganizationInvitation(orgId, inviteId) {
  return await apiRequest(`/organizations/${encodeURIComponent(orgId)}/invitations/${encodeURIComponent(inviteId)}/resend`, {
    method: 'POST'
  });
}

async function switchActiveOrganization(organizationId) {
  return await apiRequest('/organizations/switch', {
    method: 'POST',
    body: { organizationId }
  });
}

async function getOrganizationReports(orgId, params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/organizations/${encodeURIComponent(orgId)}/reports${query ? '?' + query : ''}`);
}

async function getOrganizationAuditLogs(orgId, params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/organizations/${encodeURIComponent(orgId)}/audit-logs${query ? '?' + query : ''}`);
}

/* ==========================================================================
   Notifications & Admin Endpoints
   ========================================================================== */
async function getNotifications() {
  return await apiRequest('/notifications');
}

async function markNotificationRead(id) {
  return await apiRequest(`/notifications/${encodeURIComponent(id)}/read`, { method: 'PUT' });
}

async function markAllNotificationsRead() {
  return await apiRequest('/notifications/read-all', { method: 'PUT' });
}

async function getNotificationPreferences() {
  return await apiRequest('/notifications/preferences');
}

async function updateNotificationPreferences(prefs) {
  return await apiRequest('/notifications/preferences', { method: 'PUT', body: prefs });
}

async function getAdminStats() {
  return await apiRequest('/admin/stats');
}

async function getAdminUsers(params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/admin/users${query ? '?' + query : ''}`);
}

async function provisionUser(userData) {
  return await apiRequest('/admin/users', { method: 'POST', body: userData });
}

async function updateAdminUser(id, updates) {
  return await apiRequest(`/admin/users/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: updates
  });
}

async function getAdminDonations(params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/admin/donations${query ? '?' + query : ''}`);
}

async function getAdminBloodRequests(params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/admin/blood-requests${query ? '?' + query : ''}`);
}

async function getAdminInventory(params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/admin/inventory${query ? '?' + query : ''}`);
}

async function getAdminAuditLogs(params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/admin/audit-logs${query ? '?' + query : ''}`);
}

async function getAdminIntegrityReport() {
  return await apiRequest('/admin/integrity-report');
}

async function getAdminNotificationFailures() {
  return await apiRequest('/admin/notification-failures');
}

async function getAdminAccountLifecycle() {
  return await apiRequest('/admin/account-lifecycle');
}

async function reviewRecoveryRequest(uid, payload) {
  return await apiRequest(`/admin/recovery-requests/${encodeURIComponent(uid)}/review`, {
    method: 'POST',
    body: payload
  });
}

async function restoreMissingProfileByAdmin(uid, payload = {}) {
  return await apiRequest(`/admin/users/${encodeURIComponent(uid)}/restore-profile`, {
    method: 'POST',
    body: payload
  });
}

async function permanentlyDeleteUser(userId, payload) {
  return await apiRequest(`/admin/users/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
    body: payload
  });
}

async function reconcileUserDeletion(userId) {
  return await apiRequest(`/admin/users/${encodeURIComponent(userId)}/reconcile-deletion`, {
    method: 'POST',
    body: {}
  });
}

const obmsApiExport = {
  CONFIG: API_CONFIG,
  normalizeApiBaseUrl,
  buildApiUrl,
  isRemoteBackendUrl,
  isIdempotentReadMethod,
  apiRequest,
  getHealth,
  getPublicStats,
  getAuthConfig,
  login,
  register,
  firebaseSync,
  submitRecoveryRequest,
  getMyRecoveryRequest,
  sendEmailOtp,
  verifyEmailOtp,
  syncPendingOtp,
  forgotPassword,
  logout,
  deactivateAccount,
  getProfile,
  updateUserProfile,
  getDonorEligibility,
  getDonorProfile,
  updateDonorProfile,
  getDonorDonations,
  getRecipientProfile,
  updateRecipientProfile,
  getRecipientRequests,
  getBloodBanks,
  getBloodBankById,
  createBloodBank,
  updateBloodBank,
  getBankAppointmentSlots,
  updateBankAppointmentSlots,
  getBloodInventory,
  getInventoryAlerts,
  createInventory,
  updateInventory,
  releaseInventory,
  deleteInventory,
  createAppointment,
  getAppointments,
  updateAppointment,
  cancelAppointment,
  createDonation,
  getDonations,
  updateDonation,
  acknowledgeDonation,
  createBloodRequest,
  getBloodRequests,
  getBloodRequestDetails,
  respondToBloodRequest,
  postBloodRequestMessage,
  confirmHospitalReceipt,
  issueBloodRequest,
  updateBloodRequest,
  deleteBloodRequest,
  applyForOrganization,
  getMyOrganizations,
  resubmitOrganization,
  getOrganizations,
  getOrganizationById,
  reviewOrganization,
  updateOrganizationProfile,
  getOrganizationMembers,
  revokeOrganizationMember,
  getOrganizationInvitations,
  createOrganizationInvitation,
  revokeOrganizationInvitation,
  resendOrganizationInvitation,
  getMyInvitations,
  acceptOrganizationInvitation,
  declineOrganizationInvitation,
  switchActiveOrganization,
  getOrganizationReports,
  getOrganizationAuditLogs,
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  getNotificationPreferences,
  updateNotificationPreferences,
  getAdminStats,
  getAdminUsers,
  provisionUser,
  updateAdminUser,
  getAdminDonations,
  getAdminBloodRequests,
  getAdminInventory,
  getAdminAuditLogs,
  getAdminIntegrityReport,
  getAdminNotificationFailures,
  getAdminAccountLifecycle,
  reviewRecoveryRequest,
  restoreMissingProfileByAdmin,
  permanentlyDeleteUser,
  reconcileUserDeletion
};

if (typeof window !== 'undefined') {
  window.OBMS_API = obmsApiExport;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = obmsApiExport;
}
