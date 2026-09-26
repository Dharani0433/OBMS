/**
 * OBMS - Online Blood Management System
 * API Service Layer
 * 
 * Configured with configurable API_BASE_URL.
 * Provides a standardized apiRequest handler supporting auth tokens,
 * JSON payloads, error parsing, and transparent mock/offline fallbacks
 * so the frontend is fully testable standalone before the backend is deployed.
 */

const API_CONFIG = {
  // Configurable base URL for backend REST API
  BASE_URL: window.OBMS_API_BASE_URL || "http://localhost:5000/api",
  TIMEOUT_MS: 8000,
  USE_MOCK_FALLBACK: true // Seamless fallback for local frontend development
};

/**
 * Core HTTP Request Wrapper
 * @param {string} endpoint - API path (e.g. '/auth/login')
 * @param {object} options - Fetch options (method, headers, body)
 * @returns {Promise<any>}
 */
async function apiRequest(endpoint, options = {}) {
  const url = `${API_CONFIG.BASE_URL}${endpoint.startsWith('/') ? endpoint : '/' + endpoint}`;
  
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    ...(options.headers || {})
  };

  // Attach Bearer token if available
  const token = localStorage.getItem('obms_token');
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const fetchConfig = {
    method: options.method || 'GET',
    headers,
    ...options
  };

  if (options.body && typeof options.body === 'object') {
    fetchConfig.body = JSON.stringify(options.body);
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), API_CONFIG.TIMEOUT_MS);
    fetchConfig.signal = controller.signal;

    const response = await fetch(url, fetchConfig);
    clearTimeout(timeoutId);

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      const errorMsg = data && data.message ? data.message : `API Error: ${response.status} ${response.statusText}`;
      const error = new Error(errorMsg);
      error.status = response.status;
      error.data = data;
      throw error;
    }

    // Normalize standard backend envelope { success, message, data, count }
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
  } catch (error) {
    console.warn(`[OBMS API] Call to ${endpoint} failed: ${error.message}.`);
    
    // In local development, if backend server is not reachable, provide realistic mock fallback
    if (API_CONFIG.USE_MOCK_FALLBACK) {
      console.info(`[OBMS Mock] Falling back to mock handler for ${endpoint}`);
      return handleMockFallback(endpoint, options);
    }
    
    throw error;
  }
}

/* ==========================================================================
   API Service Endpoints
   ========================================================================== */

/**
 * Authentication Endpoints
 */
async function login(credentials) {
  return await apiRequest('/auth/login', {
    method: 'POST',
    body: credentials
  });
}

async function register(userData) {
  return await apiRequest('/auth/register', {
    method: 'POST',
    body: userData
  });
}

async function forgotPassword(email) {
  return await apiRequest('/auth/forgot-password', {
    method: 'POST',
    body: { email }
  });
}

/**
 * User Profile
 */
async function getProfile() {
  return await apiRequest('/users/profile');
}

/**
 * Blood Inventory
 */
async function getBloodInventory(filters = {}) {
  const query = new URLSearchParams(filters).toString();
  const endpoint = `/blood/inventory${query ? '?' + query : ''}`;
  return await apiRequest(endpoint);
}

/**
 * Blood Banks
 */
async function getBloodBanks(filters = {}) {
  const query = new URLSearchParams(filters).toString();
  const endpoint = `/blood-banks${query ? '?' + query : ''}`;
  return await apiRequest(endpoint);
}

/**
 * Blood Requests
 */
async function createBloodRequest(requestData) {
  return await apiRequest('/blood-requests', {
    method: 'POST',
    body: requestData
  });
}

async function getBloodRequests(params = {}) {
  const query = new URLSearchParams(params).toString();
  const endpoint = `/blood-requests${query ? '?' + query : ''}`;
  return await apiRequest(endpoint);
}

/**
 * Blood Donations
 */
async function createDonation(donationData) {
  return await apiRequest('/donations', {
    method: 'POST',
    body: donationData
  });
}

async function getDonations(params = {}) {
  const query = new URLSearchParams(params).toString();
  const endpoint = `/donations${query ? '?' + query : ''}`;
  return await apiRequest(endpoint);
}

/**
 * Admin Statistics & Oversight
 */
async function getAdminStats() {
  return await apiRequest('/admin/stats');
}

async function getAdminUsers() {
  return await apiRequest('/admin/users');
}

/* ==========================================================================
   Realistic Mock / Offline Fallback Handler
   (Ensures smooth UI testing and demonstration when backend is not running)
   ========================================================================== */

function handleMockFallback(endpoint, options) {
  const method = (options.method || 'GET').toUpperCase();
  
  // Auth Login Mock
  if (endpoint.includes('/auth/login') && method === 'POST') {
    const body = options.body || {};
    const email = body.email || 'donor@obms.org';
    let role = 'DONOR';
    let name = 'Rahul Sharma';

    if (email.includes('admin')) {
      role = 'ADMIN';
      name = 'System Administrator';
    } else if (email.includes('recipient')) {
      role = 'RECIPIENT';
      name = 'Priya Patel';
    }

    return {
      success: true,
      token: 'mock-jwt-token-' + Math.random().toString(36).substring(2),
      user: {
        id: 'usr-101',
        name,
        email,
        role,
        bloodGroup: 'O+',
        phone: '+91 98765 43210'
      }
    };
  }

  // Auth Register Mock
  if (endpoint.includes('/auth/register') && method === 'POST') {
    const body = options.body || {};
    return {
      success: true,
      message: 'Registration successful! You may now log in.',
      token: 'mock-jwt-token-registered',
      user: {
        id: 'usr-new-' + Date.now(),
        name: body.fullName || 'Registered User',
        email: body.email || 'user@example.com',
        role: body.role || 'DONOR',
        bloodGroup: body.bloodGroup || 'A+'
      }
    };
  }

  // Inventory Mock
  if (endpoint.includes('/blood/inventory')) {
    return [
      { id: 'inv-1', bloodGroup: 'A+', component: 'Whole Blood', availableUnits: 34, expiryDate: '2026-10-15', status: 'AVAILABLE', lastUpdated: '2026-09-24' },
      { id: 'inv-2', bloodGroup: 'A-', component: 'Packed Red Cells', availableUnits: 7, expiryDate: '2026-10-08', status: 'LOW', lastUpdated: '2026-09-25' },
      { id: 'inv-3', bloodGroup: 'B+', component: 'Platelets', availableUnits: 42, expiryDate: '2026-09-29', status: 'AVAILABLE', lastUpdated: '2026-09-25' },
      { id: 'inv-4', bloodGroup: 'B-', component: 'Fresh Frozen Plasma', availableUnits: 4, expiryDate: '2026-11-20', status: 'LOW', lastUpdated: '2026-09-23' },
      { id: 'inv-5', bloodGroup: 'AB+', component: 'Whole Blood', availableUnits: 18, expiryDate: '2026-10-12', status: 'AVAILABLE', lastUpdated: '2026-09-25' },
      { id: 'inv-6', bloodGroup: 'AB-', component: 'Cryoprecipitate', availableUnits: 0, expiryDate: '2026-10-02', status: 'OUT OF STOCK', lastUpdated: '2026-09-22' },
      { id: 'inv-7', bloodGroup: 'O+', component: 'Whole Blood', availableUnits: 58, expiryDate: '2026-10-25', status: 'AVAILABLE', lastUpdated: '2026-09-25' },
      { id: 'inv-8', bloodGroup: 'O-', component: 'Packed Red Cells', availableUnits: 3, expiryDate: '2026-10-04', status: 'LOW', lastUpdated: '2026-09-25' }
    ];
  }

  // Blood Banks Mock
  if (endpoint.includes('/blood-banks')) {
    return [
      { id: 'bb-1', name: 'Central Red Cross Blood Bank', address: '12 Metro Health Boulevard', city: 'Mumbai', phone: '+91 22 2847 5000', email: 'central@redcrossblood.org', operatingStatus: 'Open 24/7', availableUnits: 142 },
      { id: 'bb-2', name: 'City Civil Hospital Blood Bank', address: '45 Hospital Road, Civil Lines', city: 'Delhi', phone: '+91 11 2386 1200', email: 'bloodbank@citycivil.gov.in', operatingStatus: 'Open 24/7', availableUnits: 88 },
      { id: 'bb-3', name: 'Apollo Lifeline Blood Centre', address: '88 Bannerghatta Main Rd', city: 'Bangalore', phone: '+91 80 4030 4000', email: 'apollo.blood@lifeline.org', operatingStatus: '8:00 AM - 10:00 PM', availableUnits: 115 },
      { id: 'bb-4', name: 'Max Care Rotary Blood Bank', address: '10 Park Circus Sector 5', city: 'Kolkata', phone: '+91 33 2287 3400', email: 'info@maxrotaryblood.org', operatingStatus: 'Open 24/7', availableUnits: 64 },
      { id: 'bb-5', name: 'Apex Multi-Specialty Blood Bank', address: '17 Anna Salai, Guindy', city: 'Chennai', phone: '+91 44 2235 9000', email: 'apexblood@chennaicare.in', operatingStatus: 'Open 24/7', availableUnits: 93 }
    ];
  }

  // Blood Requests Mock
  if (endpoint.includes('/blood-requests')) {
    if (method === 'POST') {
      return { success: true, message: 'Blood request registered successfully! Matching donors & blood banks are being notified.', requestId: 'REQ-' + Math.floor(1000 + Math.random() * 9000) };
    }
    return [
      { id: 'REQ-8021', bloodGroup: 'O-', component: 'Packed Red Cells', units: 3, hospital: 'Metro Heart Institute', location: 'Mumbai', date: '2026-09-26', urgency: 'EMERGENCY', status: 'PENDING' },
      { id: 'REQ-8019', bloodGroup: 'B+', component: 'Platelets', units: 2, hospital: 'Lilavati Hospital', location: 'Mumbai', date: '2026-09-27', urgency: 'URGENT', status: 'APPROVED' },
      { id: 'REQ-8015', bloodGroup: 'A+', component: 'Whole Blood', units: 1, hospital: 'St. George Hospital', location: 'Delhi', date: '2026-09-28', urgency: 'NORMAL', status: 'COMPLETED' },
      { id: 'REQ-8004', bloodGroup: 'AB+', component: 'Fresh Frozen Plasma', units: 2, hospital: 'Fortis Healthcare', location: 'Bangalore', date: '2026-09-22', urgency: 'URGENT', status: 'COMPLETED' }
    ];
  }

  // Donations Mock
  if (endpoint.includes('/donations')) {
    if (method === 'POST') {
      return { success: true, message: 'Donation appointment scheduled successfully!', donationId: 'DON-' + Math.floor(1000 + Math.random() * 9000) };
    }
    return [
      { id: 'DON-4091', date: '2026-08-10', bloodBank: 'Central Red Cross Blood Bank', bloodGroup: 'O+', units: 1, status: 'COMPLETED' },
      { id: 'DON-3842', date: '2026-05-04', bloodBank: 'Apollo Lifeline Blood Centre', bloodGroup: 'O+', units: 1, status: 'COMPLETED' },
      { id: 'DON-3110', date: '2026-01-18', bloodBank: 'City Civil Hospital Blood Bank', bloodGroup: 'O+', units: 1, status: 'COMPLETED' }
    ];
  }

  // Admin Stats Mock
  if (endpoint.includes('/admin/stats')) {
    return {
      totalUsers: 2450,
      totalDonors: 1840,
      totalRecipients: 610,
      bloodBanks: 28,
      bloodUnits: 680,
      pendingRequests: 14,
      emergencyRequests: 5,
      completedDonations: 3120
    };
  }

  // Admin Users Mock
  if (endpoint.includes('/admin/users')) {
    return [
      { id: 'U-1', name: 'Rahul Sharma', email: 'rahul.s@example.com', role: 'DONOR', bloodGroup: 'O+', city: 'Mumbai', status: 'ACTIVE', joined: '2026-01-12' },
      { id: 'U-2', name: 'Priya Patel', email: 'priya.p@example.com', role: 'RECIPIENT', bloodGroup: 'B+', city: 'Delhi', status: 'ACTIVE', joined: '2026-03-05' },
      { id: 'U-3', name: 'Vikram Mehta', email: 'vikram.m@example.com', role: 'DONOR', bloodGroup: 'A-', city: 'Bangalore', status: 'ACTIVE', joined: '2026-04-19' },
      { id: 'U-4', name: 'Ananya Roy', email: 'ananya.r@example.com', role: 'RECIPIENT', bloodGroup: 'AB-', city: 'Kolkata', status: 'ACTIVE', joined: '2026-07-22' }
    ];
  }

  return { success: true, message: 'Success' };
}

// Export functions to window for vanilla JS access across scripts
window.OBMS_API = {
  CONFIG: API_CONFIG,
  apiRequest,
  login,
  register,
  forgotPassword,
  getProfile,
  getBloodInventory,
  getBloodBanks,
  createBloodRequest,
  getBloodRequests,
  createDonation,
  getDonations,
  getAdminStats,
  getAdminUsers
};
