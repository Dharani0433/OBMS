const crypto = require('crypto');
const jwt = require('jsonwebtoken');

// Ephemeral per-process CSPRNG secret for local non-production runs when JWT_SECRET is omitted
const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString('hex');

const isWeakOrPlaceholderSecret = (secret) => {
  if (!secret || typeof secret !== 'string') return true;
  const trimmed = secret.trim();
  if (trimmed.length < 32) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower.includes('replace_with') ||
    lower.includes('change_me') ||
    lower.includes('your_super_secret') ||
    lower.includes('insecure')
  );
};

const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  const isProd = String(process.env.NODE_ENV || '').toLowerCase() === 'production';

  if (isProd) {
    if (isWeakOrPlaceholderSecret(secret)) {
      throw new Error(
        'FATAL: JWT_SECRET must be configured with at least 32 random characters in production.'
      );
    }
    return secret.trim();
  }

  if (!secret || !secret.trim()) {
    return EPHEMERAL_DEV_SECRET;
  }

  return secret.trim();
};

const getExpiresIn = () => {
  return process.env.JWT_EXPIRES_IN || '1d';
};

/**
 * Generate a JWT token for an authenticated user
 * @param {Object} payload - Data to embed in the token
 * @returns {string} Signed JWT token
 */
const generateToken = (payload) => {
  return jwt.sign(payload, getJwtSecret(), {
    algorithm: 'HS256',
    expiresIn: getExpiresIn()
  });
};

/**
 * Verify and decode a JWT token
 * @param {string} token - JWT token string
 * @returns {Object} Decoded payload
 */
const verifyToken = (token) => {
  return jwt.verify(token, getJwtSecret(), {
    algorithms: ['HS256']
  });
};

module.exports = {
  generateToken,
  verifyToken,
  isWeakOrPlaceholderSecret
};
