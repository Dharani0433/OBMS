const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const authMiddleware = require('../middleware/authMiddleware');
const validate = require('../middleware/validationMiddleware');
const { authRateLimiter, bootstrapRateLimiter } = require('../middleware/rateLimitMiddleware');
const {
  registerValidator,
  loginValidator,
  forgotPasswordValidator
} = require('../validators/authValidator');

// Public routes (rate-limited)
router.get('/config', bootstrapRateLimiter, authController.getAuthConfig);
router.post('/register', authRateLimiter, registerValidator, validate, authController.register);
router.post('/login', authRateLimiter, loginValidator, validate, authController.login);
router.post('/forgot-password', authRateLimiter, forgotPasswordValidator, validate, authController.forgotPassword);
router.post('/logout', authController.logout);

// Protected routes
router.get('/profile', authMiddleware, authController.getProfile);
router.post('/firebase-sync', authMiddleware, authController.firebaseSync);

module.exports = router;
