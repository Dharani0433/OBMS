const express = require('express');
const router = express.Router();
const bloodBankController = require('../controllers/bloodBankController');
const authMiddleware = require('../middleware/authMiddleware');
const { optionalAuthMiddleware } = authMiddleware;
const {
  requireRole,
  requireVerifiedPrivilege,
  ROLES,
  BLOOD_BANK_OPERATORS
} = require('../middleware/roleMiddleware');
const validate = require('../middleware/validationMiddleware');
const {
  createBloodBankValidator,
  updateBloodBankValidator
} = require('../validators/bloodBankValidator');

// Public listing and detail (role-aware so admins retain governance visibility over test/unverified entries)
router.get('/', optionalAuthMiddleware, bloodBankController.getAllBloodBanks);
router.get('/:id/slots', optionalAuthMiddleware, bloodBankController.getBloodBankSlots);
router.get('/:id', optionalAuthMiddleware, bloodBankController.getBloodBankById);

router.put(
  '/:id/slots',
  authMiddleware,
  requireRole(BLOOD_BANK_OPERATORS),
  requireVerifiedPrivilege,
  bloodBankController.updateBloodBankSlots
);

// Creation restricted strictly to ADMIN
router.post(
  '/',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  createBloodBankValidator,
  validate,
  bloodBankController.createBloodBank
);

// Updates restricted to ADMIN or verified assigned blood bank staff
router.put(
  '/:id',
  authMiddleware,
  requireRole(BLOOD_BANK_OPERATORS),
  requireVerifiedPrivilege,
  updateBloodBankValidator,
  validate,
  bloodBankController.updateBloodBank
);

module.exports = router;
