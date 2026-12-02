const { sendError } = require('../utils/response');

/**
 * Lightweight security headers middleware (zero external dependencies)
 */
const securityHeaders = (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  next();
};

/**
 * Create an in-memory fixed-window rate limiter middleware.
 * In automated test environments (`NODE_TEST_CONTEXT`), limits are bypassed
 * unless `req.headers['x-test-rate-limit'] === 'enforce'` or `options.enforceInTests` is true.
 *
 * @param {Object} options
 * @param {number} options.windowMs
 * @param {number} options.max
 * @param {string} [options.message]
 * @param {boolean} [options.enforceInTests]
 */
const createRateLimiter = ({
  windowMs = 15 * 60 * 1000,
  max = 100,
  message = 'Too many requests. Please try again later.',
  enforceInTests = false
} = {}) => {
  const hits = new Map();

  // Periodic cleanup so long-lived servers do not leak memory; unref() prevents hanging tests
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (entry.resetAt <= now) {
        hits.delete(key);
      }
    }
  }, Math.max(windowMs, 60000));
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return (req, res, next) => {
    const isTest = Boolean(process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === 'test');
    if (isTest && !enforceInTests && req.headers['x-test-rate-limit'] !== 'enforce') {
      return next();
    }

    const now = Date.now();
    const clientIp = req.ip || (req.connection && req.connection.remoteAddress) || 'unknown';
    const key = `${clientIp}:${req.baseUrl || ''}`;

    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;

    const remaining = Math.max(0, max - entry.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return sendError(res, message, [], 429);
    }

    return next();
  };
};

const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.AUTH_RATE_LIMIT_MAX, 10) || 20,
  message: 'Too many authentication attempts. Please wait before trying again.'
});

const apiRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.API_RATE_LIMIT_MAX, 10) || 300,
  message: 'API rate limit exceeded. Please try again shortly.'
});

module.exports = {
  securityHeaders,
  createRateLimiter,
  authRateLimiter,
  apiRateLimiter
};
