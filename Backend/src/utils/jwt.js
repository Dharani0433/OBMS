const jwt = require('jsonwebtoken');

const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('JWT_SECRET environment variable is missing in production!');
    }
    return 'obms_dev_insecure_jwt_secret_key_change_me_in_production';
  }
  return secret;
};

const getExpiresIn = () => {
  return process.env.JWT_EXPIRES_IN || '1d';
};

/**
 * Generate a JWT token for an authenticated user
 * @param {Object} payload - Data to embed in the token (e.g., id, email, role)
 * @returns {string} Signed JWT token
 */
const generateToken = (payload) => {
  return jwt.sign(payload, getJwtSecret(), {
    expiresIn: getExpiresIn()
  });
};

/**
 * Verify and decode a JWT token
 * @param {string} token - JWT token string
 * @returns {Object} Decoded payload
 */
const verifyToken = (token) => {
  return jwt.verify(token, getJwtSecret());
};

module.exports = {
  generateToken,
  verifyToken
};
