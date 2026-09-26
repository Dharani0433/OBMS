const { admin, db } = require('../config/firebase');
const { sendSuccess } = require('../utils/response');
const { getAllInventory } = require('../services/inventoryService');
const { getDonations } = require('../services/donationService');
const { getBloodRequests } = require('../services/bloodRequestService');
const { toIsoString } = require('../services/authService');

const USERS_COLLECTION = 'users';
const DONORS_COLLECTION = 'donors';
const BLOOD_BANKS_COLLECTION = 'bloodBanks';
const BLOOD_INVENTORY_COLLECTION = 'bloodInventory';
const BLOOD_REQUESTS_COLLECTION = 'bloodRequests';
const DONATIONS_COLLECTION = 'donations';

/**
 * Get Admin Dashboard Statistics using real Firestore data and count aggregations
 */
const getDashboardStats = async (req, res, next) => {
  try {
    // 1. User aggregations
    let totalUsers = 0;
    let totalDonors = 0;
    let totalRecipients = 0;

    try {
      const usersSnap = await db.collection(USERS_COLLECTION).get();
      totalUsers = usersSnap.size;
      usersSnap.forEach(doc => {
        const role = (doc.data().role || '').toUpperCase();
        if (role === 'DONOR') totalDonors++;
        else if (role === 'RECIPIENT') totalRecipients++;
      });
    } catch (_) {}

    // 2. Blood banks aggregation
    let totalBloodBanks = 0;
    try {
      const banksSnap = await db.collection(BLOOD_BANKS_COLLECTION).get();
      totalBloodBanks = banksSnap.size;
    } catch (_) {}

    // 3. Available blood units calculation
    let totalBloodUnits = 0;
    try {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const invSnap = await db.collection(BLOOD_INVENTORY_COLLECTION)
        .where('status', '==', 'AVAILABLE')
        .get();

      invSnap.forEach(doc => {
        const data = doc.data();
        const expiry = data.expiryDate && typeof data.expiryDate.toDate === 'function'
          ? data.expiryDate.toDate()
          : (data.expiryDate ? new Date(data.expiryDate) : null);

        if (!expiry || expiry >= today) {
          totalBloodUnits += (Number(data.quantity) || 0);
        }
      });
    } catch (_) {}

    // 4. Request counts
    let pendingRequests = 0;
    let emergencyRequests = 0;
    try {
      const requestsSnap = await db.collection(BLOOD_REQUESTS_COLLECTION)
        .where('requestStatus', '==', 'PENDING')
        .get();

      pendingRequests = requestsSnap.size;
      requestsSnap.forEach(doc => {
        const u = (doc.data().urgency || '').toUpperCase();
        if (u === 'CRITICAL' || u === 'EMERGENCY' || u === 'HIGH') {
          emergencyRequests++;
        }
      });
    } catch (_) {}

    // 5. Completed donations count
    let completedDonations = 0;
    try {
      const donationsSnap = await db.collection(DONATIONS_COLLECTION)
        .where('donationStatus', '==', 'COMPLETED')
        .get();
      completedDonations = donationsSnap.size;
    } catch (_) {}

    const stats = {
      totalUsers,
      totalDonors,
      totalRecipients,
      totalBloodBanks,
      bloodBanks: totalBloodBanks,
      totalBloodUnits,
      bloodUnits: totalBloodUnits,
      pendingRequests,
      emergencyRequests,
      completedDonations
    };

    return sendSuccess(res, 'Admin dashboard statistics retrieved successfully', stats);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all users list for Admin
 */
const getAdminUsers = async (req, res, next) => {
  try {
    const { role, search } = req.query;

    let queryRef = db.collection(USERS_COLLECTION);
    if (role) {
      queryRef = queryRef.where('role', '==', role.toUpperCase());
    }

    const snapshot = await queryRef.get();

    // Cache donor blood groups for DONOR role users
    const donorIds = [];
    snapshot.docs.forEach(doc => {
      if ((doc.data().role || '').toUpperCase() === 'DONOR') {
        donorIds.push(doc.id);
      }
    });

    const donorsMap = {};
    for (const dId of donorIds) {
      try {
        const dDoc = await db.collection(DONORS_COLLECTION).doc(dId).get();
        if (dDoc.exists) donorsMap[dId] = dDoc.data();
      } catch (_) {}
    }

    const users = [];
    snapshot.forEach(doc => {
      const data = doc.data();

      // Search filter
      if (search) {
        const s = search.toLowerCase();
        const matchesName = String(data.name || '').toLowerCase().includes(s);
        const matchesEmail = String(data.email || '').toLowerCase().includes(s);
        const matchesPhone = String(data.phone || '').toLowerCase().includes(s);
        if (!matchesName && !matchesEmail && !matchesPhone) return;
      }

      const donorInfo = donorsMap[doc.id];
      const bloodGroup = donorInfo ? donorInfo.bloodGroup : null;
      const city = data.address && typeof data.address === 'object' ? data.address.city : null;

      users.push({
        id: doc.id,
        userId: doc.id,
        name: data.name,
        email: data.email,
        phone: data.phone,
        role: data.role,
        bloodGroup: bloodGroup || null,
        blood_group: bloodGroup || null,
        city: city || null,
        isActive: data.isActive !== false,
        status: data.isActive !== false ? 'ACTIVE' : 'INACTIVE',
        joined: toIsoString(data.createdAt) ? toIsoString(data.createdAt).split('T')[0] : null,
        createdAt: toIsoString(data.createdAt),
        updatedAt: toIsoString(data.updatedAt)
      });
    });

    // Sort newest first
    users.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    return sendSuccess(res, 'Admin users list retrieved successfully', users);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all donations oversight for Admin
 */
const getAdminDonations = async (req, res, next) => {
  try {
    const donations = await getDonations(req.query);
    return sendSuccess(res, 'Admin donations list retrieved successfully', donations);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all blood requests oversight for Admin
 */
const getAdminBloodRequests = async (req, res, next) => {
  try {
    const requests = await getBloodRequests(req.query);
    return sendSuccess(res, 'Admin blood requests retrieved successfully', requests);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all inventory oversight for Admin
 */
const getAdminInventory = async (req, res, next) => {
  try {
    const inventory = await getAllInventory(req.query);
    return sendSuccess(res, 'Admin inventory list retrieved successfully', inventory);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getDashboardStats,
  getAdminUsers,
  getAdminDonations,
  getAdminBloodRequests,
  getAdminInventory
};
