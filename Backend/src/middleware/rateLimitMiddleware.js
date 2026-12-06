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

const MAX_TRUSTED_PROXY_HOPS = 5;

/**
 * Validate and resolve TRUST_PROXY safely.
 * Prohibits unrestricted proxy trust (`true`, `*`, `all`, or excessive hop counts).
 * Defaults to `false` when unset for local development and tests.
 */
const resolveTrustProxySetting = (rawValue) => {
  if (rawValue === undefined || rawValue === null) {
    return false;
  }
  if (typeof rawValue === 'boolean') {
    if (rawValue === true) {
      throw new Error(
        'SECURITY VIOLATION: Unrestricted TRUST_PROXY=true is prohibited. Specify an explicit hop count (e.g. TRUST_PROXY=1) or false.'
      );
    }
    return false;
  }

  const trimmed = String(rawValue).trim();
  if (!trimmed) return false;

  const lower = trimmed.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'off' || lower === 'no') {
    return false;
  }

  if (lower === 'true' || lower === 'on' || lower === 'yes' || lower === 'all' || lower === '*') {
    throw new Error(
      `SECURITY VIOLATION: Unrestricted TRUST_PROXY='${trimmed}' is prohibited. Specify an explicit hop count (e.g. TRUST_PROXY=1) or false.`
    );
  }

  if (/^\d+$/.test(trimmed)) {
    const hops = Number.parseInt(trimmed, 10);
    if (hops >= 1 && hops <= MAX_TRUSTED_PROXY_HOPS) {
      return hops;
    }
    throw new Error(
      `Invalid TRUST_PROXY hop count '${trimmed}'. Expected an integer between 0 and ${MAX_TRUSTED_PROXY_HOPS}.`
    );
  }

  throw new Error(
    `Invalid TRUST_PROXY value '${trimmed}'. Expected 'false', '0', or an integer hop count between 1 and ${MAX_TRUSTED_PROXY_HOPS}.`
  );
};

const configureTrustProxy = (app, env = process.env) => {
  const setting = resolveTrustProxySetting(env ? env.TRUST_PROXY : undefined);
  app.set('trust proxy', setting);
  return setting;
};

const normalizeClientIp = (req) => {
  const raw = req.ip || (req.connection && req.connection.remoteAddress) || 'unknown';
  return String(raw).replace(/^::ffff:/, '');
};

const isBootstrapReadEndpoint = (req) => {
  if (req.method !== 'GET') return false;
  const fullPath = `${req.baseUrl || ''}${req.path || ''}`.split('?')[0];
  return fullPath === '/api/health' || fullPath === '/api/auth/config';
};

/**
 * Create an in-memory fixed-window rate limiter middleware.
 * In automated test environments (`NODE_TEST_CONTEXT`), limits are bypassed
 * unless `req.headers['x-test-rate-limit'] === 'enforce'` or `options.enforceInTests` is true.
 *
 * @param {Object} options
 * @param {string} [options.name]
 * @param {number} options.windowMs
 * @param {number} options.max
 * @param {string} [options.message]
 * @param {boolean} [options.enforceInTests]
 * @param {(req: import('express').Request) => boolean} [options.skip]
 * @param {(req: import('express').Request) => string} [options.keyGenerator]
 */
const createRateLimiter = ({
  name = 'rateLimiter',
  windowMs = 15 * 60 * 1000,
  max = 100,
  message = 'Too many requests. Please try again later.',
  enforceInTests = false,
  skip = null,
  keyGenerator = null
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
    if (req.method === 'OPTIONS') {
      return next();
    }

    const isTest = Boolean(process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === 'test');
    if (isTest && !enforceInTests && req.headers['x-test-rate-limit'] !== 'enforce') {
      return next();
    }

    if (typeof skip === 'function' && skip(req)) {
      return next();
    }

    const now = Date.now();
    const clientIp = normalizeClientIp(req);
    const key =
      typeof keyGenerator === 'function'
        ? keyGenerator(req, clientIp)
        : `${clientIp}:${req.baseUrl || ''}`;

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
      if (!isTest) {
        console.warn(
          `[RateLimit] ${name} blocked ${req.method} ${req.originalUrl || req.url} (ip=${clientIp}, retryAfter=${retryAfterSec}s)`
        );
      }
      return sendError(res, message, [], 429);
    }

    return next();
  };
};

// Strict brute-force protection scoped individually per credential mutation route
const authRateLimiter = createRateLimiter({
  name: 'authRateLimiter',
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.AUTH_RATE_LIMIT_MAX, 10) || 20,
  keyGenerator: (req, clientIp) => `${clientIp}:${req.baseUrl || ''}${req.path || ''}`,
  message: 'Too many authentication attempts. Please wait before trying again.'
});

// Generous protection for non-sensitive read-only bootstrap endpoints (/api/health, /api/auth/config)
const bootstrapRateLimiter = createRateLimiter({
  name: 'bootstrapRateLimiter',
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.BOOTSTRAP_RATE_LIMIT_MAX, 10) || 2000,
  keyGenerator: (req, clientIp) => `${clientIp}:bootstrap`,
  message: 'Bootstrap configuration rate limit exceeded. Please try again shortly.'
});

// General API rate limiter (excludes OPTIONS and bootstrap read endpoints handled by bootstrapRateLimiter)
const apiRateLimiter = createRateLimiter({
  name: 'apiRateLimiter',
  windowMs: 15 * 60 * 1000,
  max:
    parseInt(process.env.API_RATE_LIMIT_MAX, 10) ||
    (String(process.env.NODE_ENV || '').toLowerCase() === 'production' ? 600 : 1200),
  skip: (req) => isBootstrapReadEndpoint(req),
  message: 'API rate limit exceeded. Please try again shortly.'
});

module.exports = {
  securityHeaders,
  resolveTrustProxySetting,
  configureTrustProxy,
  normalizeClientIp,
  createRateLimiter,
  authRateLimiter,
  bootstrapRateLimiter,
  apiRateLimiter,
  isBootstrapReadEndpoint
};
