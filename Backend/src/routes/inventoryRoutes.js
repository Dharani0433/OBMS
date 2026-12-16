const express = require('express');
const router = express.Router();
const inventoryController = require('../controllers/inventoryController');
const { authMiddleware, optionalAuthMiddleware } = require('../middleware/authMiddleware');
const {
  requireRole,
  requireVerifiedPrivilege,
  BLOOD_BANK_OPERATORS,
  ROLES
} = require('../middleware/roleMiddleware');
const validate = require('../middleware/validationMiddleware');
const {
  createInventoryValidator,
  updateInventoryValidator,
  releaseInventoryValidator
} = require('../validators/inventoryValidator');

// Public reading (strictly AVAILABLE + verified banks for public; full bank-scoped view for verified staff/admin)
router.get('/', optionalAuthMiddleware, inventoryController.getInventory);
router.get(
  '/alerts',
  authMiddleware,
  requireRole([...BLOOD_BANK_OPERATORS, ROLES.HOSPITAL]),
  inventoryController.getInventoryAlerts
);
router.get('/:bloodGroup', optionalAuthMiddleware, inventoryController.getInventoryByGroup);

// Management routes restricted to verified Admin and Blood Bank staff
router.post(
  '/',
  authMiddleware,
  requireRole(BLOOD_BANK_OPERATORS),
  requireVerifiedPrivilege,
  createInventoryValidator,
  validate,
  inventoryController.createInventory
);

router.put(
  '/:id/release',
  authMiddleware,
  requireRole(BLOOD_BANK_OPERATORS),
  requireVerifiedPrivilege,
  releaseInventoryValidator,
  validate,
  inventoryController.releaseInventory
);

router.put(
  '/:id',
  authMiddleware,
  requireRole(BLOOD_BANK_OPERATORS),
  requireVerifiedPrivilege,
  updateInventoryValidator,
  validate,
  inventoryController.updateInventory
);

router.delete(
  '/:id',
  authMiddleware,
  requireRole(BLOOD_BANK_OPERATORS),
  requireVerifiedPrivilege,
  inventoryController.deleteInventory
);

module.exports = router;
