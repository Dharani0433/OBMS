const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const authMiddleware = require('../middleware/authMiddleware');
const requireRole = require('../middleware/roleMiddleware');

// All admin routes require ADMIN role authentication
router.use(authMiddleware, requireRole('ADMIN'));

router.get('/dashboard', adminController.getDashboardStats);
// Frontend alias compatibility
router.get('/stats', adminController.getDashboardStats);

router.get('/users', adminController.getAdminUsers);
router.get('/donations', adminController.getAdminDonations);
router.get('/blood-requests', adminController.getAdminBloodRequests);
router.get('/inventory', adminController.getAdminInventory);

module.exports = router;
