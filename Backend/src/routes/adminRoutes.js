const express = require('express');
const { body, param } = require('express-validator');
const router = express.Router();
const adminController = require('../controllers/adminController');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRole, ROLES, ALL_ROLES } = require('../middleware/roleMiddleware');
const validate = require('../middleware/validationMiddleware');
const { registerValidator } = require('../validators/authValidator');

router.use(authMiddleware, requireRole(ROLES.ADMIN));

router.get('/dashboard', adminController.getDashboardStats);
router.get('/stats', adminController.getDashboardStats);

router.get('/users', adminController.getAdminUsers);
router.post(
  '/users',
  [
    ...registerValidator,
    body('role')
      .notEmpty()
      .withMessage('Role is required')
      .toUpperCase()
      .isIn(ALL_ROLES)
      .withMessage(`Role must be one of: ${ALL_ROLES.join(', ')}`),
    body('bloodBankId').optional({ nullable: true }).trim().isLength({ max: 128 }),
    body('isVerified').optional().isBoolean()
  ],
  validate,
  adminController.provisionUser
);
router.put(
  '/users/:id',
  [
    param('id').trim().notEmpty().withMessage('User ID is required'),
    body('role').optional().toUpperCase().isIn(ALL_ROLES),
    body('isActive').optional().isBoolean(),
    body('isVerified').optional().isBoolean(),
    body('bloodBankId').optional({ nullable: true }).trim().isLength({ max: 128 })
  ],
  validate,
  adminController.updateUserByAdmin
);

router.get('/donations', adminController.getAdminDonations);
router.get('/blood-requests', adminController.getAdminBloodRequests);
router.get('/inventory', adminController.getAdminInventory);
router.get('/audit-logs', adminController.getAdminAuditLogs);
router.get('/integrity-report', adminController.getIntegrityReport);
router.get('/notification-failures', adminController.getNotificationFailures);

module.exports = router;
