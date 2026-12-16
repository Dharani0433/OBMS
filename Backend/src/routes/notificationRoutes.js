const express = require('express');
const { param, body } = require('express-validator');
const router = express.Router();
const notificationController = require('../controllers/notificationController');
const authMiddleware = require('../middleware/authMiddleware');
const validate = require('../middleware/validationMiddleware');

router.use(authMiddleware);

router.get('/', notificationController.getNotifications);
router.get('/preferences', notificationController.getPreferences);
router.put(
  '/preferences',
  [
    body('appointments').optional().isBoolean(),
    body('bloodRequests').optional().isBoolean(),
    body('donations').optional().isBoolean(),
    body('organizations').optional().isBoolean()
  ],
  validate,
  notificationController.updatePreferences
);
router.put('/read-all', notificationController.markAllRead);
router.put(
  '/:id/read',
  [param('id').trim().notEmpty().withMessage('Notification ID is required')],
  validate,
  notificationController.markRead
);

module.exports = router;
