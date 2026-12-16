const express = require('express');
const { body } = require('express-validator');
const router = express.Router();
const userController = require('../controllers/userController');
const authMiddleware = require('../middleware/authMiddleware');
const validate = require('../middleware/validationMiddleware');

const updateProfileValidator = [
  body('name')
    .optional()
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Name must be between 2 and 100 characters'),
  body('phone')
    .optional()
    .trim()
    .matches(/^[0-9+\-\s()]{7,20}$/)
    .withMessage('Please provide a valid phone number'),
  body('gender')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(['MALE', 'FEMALE', 'OTHER'])
    .withMessage('Gender must be MALE, FEMALE, or OTHER'),
  body('dateOfBirth')
    .optional({ checkFalsy: true })
    .isISO8601()
    .withMessage('dateOfBirth must be a valid ISO date')
];

router.use(authMiddleware);

router.get('/profile', userController.getProfile);
router.put('/profile', updateProfileValidator, validate, userController.updateProfile);
router.delete('/profile', userController.deactivateAccount);
router.post(
  '/deactivate',
  [body('reason').optional().trim().isLength({ max: 300 }).withMessage('Reason must not exceed 300 characters')],
  validate,
  userController.deactivateAccount
);

module.exports = router;
