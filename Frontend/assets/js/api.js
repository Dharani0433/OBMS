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
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '';
};

const API_CONFIG = {
  BASE_URL:
    (typeof window !== 'undefined' && window.OBMS_API_BASE_URL) ||
    (isLocalDevHost() ? 'http://localhost:5000/api' : '/api'),
  TIMEOUT_MS: 12000
};

/**
 * Core HTTP Request Wrapper
 * @param {string} endpoint - API path (e.g. '/auth/login')
 * @param {object} options - Fetch options (method, headers, body, skipAuthRedirect)
 * @returns {Promise<any>}
 */
async function apiRequest(endpoint, options = {}) {
  const url = `${API_CONFIG.BASE_URL}${endpoint.startsWith('/') ? endpoint : '/' + endpoint}`;

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...(options.headers || {})
  };

  // Refresh Firebase ID token only on authenticated requests (prevents circular loop on /auth/config)
  let token = null;
  if (!options.skipAuth) {
    token = localStorage.getItem('obms_token');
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
    method: options.method || 'GET',
    headers
  };

  if (options.body && typeof options.body === 'object') {
    fetchConfig.body = JSON.stringify(options.body);
  } else if (typeof options.body === 'string') {
    fetchConfig.body = options.body;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), API_CONFIG.TIMEOUT_MS);
  fetchConfig.signal = controller.signal;

  let response;
  try {
    response = await fetch(url, fetchConfig);
  } catch (netErr) {
    clearTimeout(timeoutId);
    if (netErr.name === 'AbortError') {
      const timeoutError = new Error(
        `Request timed out after ${API_CONFIG.TIMEOUT_MS / 1000}s. Please try again.`
      );
      timeoutError.isTimeout = true;
      throw timeoutError;
    }
    const connError = new Error(
      `Unable to reach OBMS API server (${API_CONFIG.BASE_URL}). Please check your connection or ensure the backend service is running.`
    );
    connError.isNetworkError = true;
    throw connError;
  } finally {
    clearTimeout(timeoutId);
  }

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    let errorMsg =
      (data && data.message) || `Request failed (${response.status} ${response.statusText})`;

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
        path.includes('forgot-password.html');
      if (!isAuthPage && localStorage.getItem('obms_token')) {
        localStorage.removeItem('obms_token');
        localStorage.removeItem('obms_user');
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
    return await apiRequest('/auth/logout', { method: 'POST', skipAuthRedirect: true });
  } catch (_) {
    return { success: true };
  }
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

async function getBloodInventory(filters = {}) {
  const clean = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/blood/inventory${query ? '?' + query : ''}`, { skipAuthRedirect: true });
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

async function createBloodRequest(requestData) {
  return await apiRequest('/blood-requests', { method: 'POST', body: requestData });
}

async function getBloodRequests(params = {}) {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  const query = new URLSearchParams(clean).toString();
  return await apiRequest(`/blood-requests${query ? '?' + query : ''}`);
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
   Notifications & Admin Endpoints
   ========================================================================== */
async function getNotifications() {
  return await apiRequest('/notifications');
}

async function markNotificationRead(id) {
  return await apiRequest(`/notifications/${encodeURIComponent(id)}/read`, { method: 'PUT' });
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

window.OBMS_API = {
  CONFIG: API_CONFIG,
  apiRequest,
  getHealth,
  getPublicStats,
  getAuthConfig,
  login,
  register,
  firebaseSync,
  forgotPassword,
  logout,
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
  getBloodInventory,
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
  createBloodRequest,
  getBloodRequests,
  updateBloodRequest,
  deleteBloodRequest,
  getNotifications,
  markNotificationRead,
  getAdminStats,
  getAdminUsers,
  provisionUser,
  updateAdminUser,
  getAdminDonations,
  getAdminBloodRequests,
  getAdminInventory,
  getAdminAuditLogs
};
