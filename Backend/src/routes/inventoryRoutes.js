const express = require('express');
const router = express.Router();
const inventoryController = require('../controllers/inventoryController');
const authMiddleware = require('../middleware/authMiddleware');
const requireRole = require('../middleware/roleMiddleware');

// Public or authenticated reading of blood inventory
router.get('/', inventoryController.getInventory);
router.get('/:bloodGroup', inventoryController.getInventoryByGroup);

// Management routes restricted to Admin and Blood Bank staff
router.post(
  '/',
  authMiddleware,
  requireRole(['ADMIN', 'STAFF', 'BLOOD_BANK']),
  inventoryController.createInventory
);

router.put(
  '/:id',
  authMiddleware,
  requireRole(['ADMIN', 'STAFF', 'BLOOD_BANK']),
  inventoryController.updateInventory
);

router.delete(
  '/:id',
  authMiddleware,
  requireRole(['ADMIN', 'STAFF', 'BLOOD_BANK']),
  inventoryController.deleteInventory
);

module.exports = router;
