/**
 * OBMS Frontend Runtime Configuration Example
 *
 * When deploying Frontend/ on Firebase Hosting (obms-d42fd.web.app) separately from
 * the Node.js Backend (e.g., Render / Railway / Cloud Run), copy this file to
 * Frontend/assets/js/config.js, set your deployed HTTPS API URL, and include it
 * before assets/js/api.js on HTML pages (or use a same-origin /api reverse proxy).
 */
window.OBMS_API_BASE_URL = 'https://your-obms-backend.onrender.com/api';
