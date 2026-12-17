const express = require('express');
const { body } = require('express-validator');
const router = express.Router();
const authController = require('../controllers/authController');
const authMiddleware = require('../middleware/authMiddleware');
const validate = require('../middleware/validationMiddleware');
const { authRateLimiter, bootstrapRateLimiter } = require('../middleware/rateLimitMiddleware');
const {
  registerValidator,
  firebaseSyncValidator,
  loginValidator,
  forgotPasswordValidator,
  verifyEmailOtpValidator
} = require('../validators/authValidator');

// Public routes (rate-limited)
router.get('/config', bootstrapRateLimiter, authController.getAuthConfig);
router.post('/register', authRateLimiter, registerValidator, validate, authController.register);
router.post('/login', authRateLimiter, loginValidator, validate, authController.login);
router.post('/forgot-password', authRateLimiter, forgotPasswordValidator, validate, authController.forgotPassword);
router.post('/logout', authController.logout);

// Protected routes
router.get('/profile', authMiddleware, authController.getProfile);
router.post('/firebase-sync', authMiddleware, firebaseSyncValidator, validate, authController.firebaseSync);
router.get('/recovery-requests/me', authMiddleware, authController.getMyRecoveryRequest);
router.post(
  '/recovery-requests',
  authRateLimiter,
  authMiddleware,
  [
    body('name').optional({ values: 'falsy' }).trim().isLength({ min: 2, max: 100 }),
    body('phone').optional({ values: 'falsy' }).trim().isLength({ min: 7, max: 20 }),
    body('reason').optional({ values: 'falsy' }).trim().isLength({ max: 500 })
  ],
  validate,
  authController.submitRecoveryRequest
);
router.post('/otp/send', authRateLimiter, authMiddleware, authController.sendEmailOtp);
router.post(
  '/otp/verify',
  authRateLimiter,
  authMiddleware,
  verifyEmailOtpValidator,
  validate,
  authController.verifyEmailOtp
);
router.post('/otp/sync', authRateLimiter, authMiddleware, authController.syncPendingOtp);

module.exports = router;
