/**
 * OBMS Frontend Runtime Configuration
 *
 * Leave blank ('') for local development (uses http://localhost:5000/api via api.js)
 * or same-origin production reverse proxies (uses '/api').
 * For split hosting (e.g. Firebase Hosting + external Render/Railway backend),
 * set this to your HTTPS backend API base URL (for example 'https://obms-api.onrender.com/api').
 */
window.OBMS_API_BASE_URL = window.OBMS_API_BASE_URL || '';
