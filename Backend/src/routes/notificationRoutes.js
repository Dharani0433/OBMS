const express = require('express');
const { param } = require('express-validator');
const router = express.Router();
const notificationController = require('../controllers/notificationController');
const authMiddleware = require('../middleware/authMiddleware');
const validate = require('../middleware/validationMiddleware');

router.use(authMiddleware);

router.get('/', notificationController.getNotifications);
router.put(
  '/:id/read',
  [param('id').trim().notEmpty().withMessage('Notification ID is required')],
  validate,
  notificationController.markRead
);

module.exports = router;
