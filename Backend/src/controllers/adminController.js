const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { sendSuccess, sendCreated, sendNotFound, sendBadRequest } = require('../utils/response');
const { getAllInventory } = require('../services/inventoryService');
const { getDonations } = require('../services/donationService');
const { getBloodRequests } = require('../services/bloodRequestService');
const { toIsoString, createUserAccount, sanitizeUserOutput } = require('../services/authService');
const { getAuditLogs, recordAuditLog } = require('../services/auditService');
const { ALL_ROLES, ROLES } = require('../middleware/roleMiddleware');

const USERS_COLLECTION = 'users';
const DONORS_COLLECTION = 'donors';
const BLOOD_BANKS_COLLECTION = 'bloodBanks';
const BLOOD_INVENTORY_COLLECTION = 'bloodInventory';
const BLOOD_REQUESTS_COLLECTION = 'bloodRequests';
const DONATIONS_COLLECTION = 'donations';

const getDashboardStats = async (req, res, next) => {
  try {
    assertDatabaseAvailable();

    let totalUsers = 0;
    let totalDonors = 0;
    let totalRecipients = 0;

    const usersSnap = await db.collection(USERS_COLLECTION).get();
    totalUsers = usersSnap.size;
    usersSnap.forEach((doc) => {
      const role = String(doc.data().role || '').toUpperCase();
      if (role === ROLES.DONOR) totalDonors++;
      else if (role === ROLES.RECIPIENT) totalRecipients++;
    });

    const banksSnap = await db.collection(BLOOD_BANKS_COLLECTION).get();
    let totalBloodBanks = 0;
    banksSnap.forEach((doc) => {
      if (doc.data().isActive !== false) totalBloodBanks++;
    });

    // Only AVAILABLE, cleared, unexpired blood units count toward available blood units
    let totalBloodUnits = 0;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const invSnap = await db
      .collection(BLOOD_INVENTORY_COLLECTION)
      .where('status', '==', 'AVAILABLE')
      .get();

    invSnap.forEach((doc) => {
      const data = doc.data();
      if (data.screeningStatus === 'PENDING_SCREENING') return;
      const expiry =
        data.expiryDate && typeof data.expiryDate.toDate === 'function'
          ? data.expiryDate.toDate()
          : data.expiryDate
          ? new Date(data.expiryDate)
          : null;

      if (!expiry || expiry >= today) {
        totalBloodUnits += Number(data.quantity) || 0;
      }
    });

    const requestsSnap = await db
      .collection(BLOOD_REQUESTS_COLLECTION)
      .where('requestStatus', '==', 'PENDING')
      .get();

    const pendingRequests = requestsSnap.size;
    let emergencyRequests = 0;
    requestsSnap.forEach((doc) => {
      const u = String(doc.data().urgency || '').toUpperCase();
      if (u === 'CRITICAL' || u === 'EMERGENCY' || u === 'HIGH') {
        emergencyRequests++;
      }
    });

    const donationsSnap = await db
      .collection(DONATIONS_COLLECTION)
      .where('donationStatus', '==', 'COMPLETED')
      .get();
    const completedDonations = donationsSnap.size;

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

const getAdminUsers = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const { role, search } = req.query;

    let queryRef = db.collection(USERS_COLLECTION);
    if (role) {
      queryRef = queryRef.where('role', '==', String(role).toUpperCase());
    }

    const snapshot = await queryRef.get();

    const donorIds = [];
    snapshot.docs.forEach((doc) => {
      if (String(doc.data().role || '').toUpperCase() === ROLES.DONOR) {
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
    snapshot.forEach((doc) => {
      const data = doc.data();

      if (search) {
        const s = String(search).toLowerCase();
        const matchesName = String(data.name || '').toLowerCase().includes(s);
        const matchesEmail = String(data.email || '').toLowerCase().includes(s);
        const matchesPhone = String(data.phone || '').toLowerCase().includes(s);
        if (!matchesName && !matchesEmail && !matchesPhone) return;
      }

      const donorInfo = donorsMap[doc.id];
      const bloodGroup = donorInfo ? donorInfo.bloodGroup : null;
      const sanitized = sanitizeUserOutput(doc.id, data, bloodGroup);
      sanitized.status = sanitized.isActive ? 'ACTIVE' : 'INACTIVE';
      sanitized.joined = sanitized.createdAt ? sanitized.createdAt.split('T')[0] : null;
      users.push(sanitized);
    });

    users.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    return sendSuccess(res, 'Admin users list retrieved successfully', users);
  } catch (error) {
    next(error);
  }
};

/**
 * Admin-only privileged user provisioning (ADMIN, STAFF, BLOOD_BANK, HOSPITAL, DONOR, RECIPIENT)
 */
const provisionUser = async (req, res, next) => {
  try {
    const {
      name,
      fullName,
      email,
      phone,
      password,
      role,
      bloodBankId,
      isVerified = true,
      bloodGroup,
      dateOfBirth,
      gender,
      address,
      city,
      state,
      pincode
    } = req.body;

    const result = await createUserAccount({
      name: name || fullName,
      email,
      phone,
      password,
      role,
      bloodBankId,
      isVerified,
      bloodGroup,
      dateOfBirth,
      gender,
      address,
      city,
      state,
      pincode,
      actorId: req.user.id
    });

    return sendCreated(res, 'Privileged user provisioned successfully', result.user);
  } catch (error) {
    next(error);
  }
};

/**
 * Admin-only user moderation (role, isActive, isVerified, bloodBankId)
 */
const updateUserByAdmin = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const { id } = req.params;
    const { role, isActive, isVerified, bloodBankId } = req.body;

    const userRef = db.collection(USERS_COLLECTION).doc(String(id));
    const doc = await userRef.get();
    if (!doc.exists) {
      return sendNotFound(res, `User with ID ${id} not found`);
    }

    const updates = { updatedAt: admin.firestore.Timestamp.now() };
    if (role !== undefined) {
      const normRole = String(role).toUpperCase();
      if (!ALL_ROLES.includes(normRole)) {
        return sendBadRequest(res, `Invalid role: ${role}`);
      }
      updates.role = normRole;
    }
    if (isActive !== undefined) {
      updates.isActive = Boolean(isActive);
      if (isActive === false) {
        updates.tokenVersion = (Number(doc.data().tokenVersion) || 0) + 1;
      }
    }
    if (isVerified !== undefined) {
      updates.isVerified = Boolean(isVerified);
    }
    if (bloodBankId !== undefined) {
      if (bloodBankId) {
        const bankDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(String(bloodBankId)).get();
        if (!bankDoc.exists) {
          return sendNotFound(res, `Blood bank ${bloodBankId} not found`);
        }
        updates.bloodBankId = String(bloodBankId);
      } else {
        updates.bloodBankId = null;
      }
    }

    await userRef.update(updates);

    await recordAuditLog({
      userId: req.user.id,
      action: 'ADMIN_UPDATE_USER',
      entity: 'users',
      entityId: String(id),
      metadata: { updatedFields: Object.keys(updates) }
    });

    const updated = (await userRef.get()).data();
    return sendSuccess(res, 'User updated successfully', sanitizeUserOutput(id, updated));
  } catch (error) {
    next(error);
  }
};

const getAdminDonations = async (req, res, next) => {
  try {
    const donations = await getDonations(req.query);
    return sendSuccess(res, 'Admin donations list retrieved successfully', donations);
  } catch (error) {
    next(error);
  }
};

const getAdminBloodRequests = async (req, res, next) => {
  try {
    const requests = await getBloodRequests(req.query);
    return sendSuccess(res, 'Admin blood requests retrieved successfully', requests);
  } catch (error) {
    next(error);
  }
};

const getAdminInventory = async (req, res, next) => {
  try {
    const inventory = await getAllInventory(req.query);
    return sendSuccess(res, 'Admin inventory list retrieved successfully', inventory);
  } catch (error) {
    next(error);
  }
};

const getAdminAuditLogs = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const logs = await getAuditLogs(req.query);
    return sendSuccess(res, 'Audit logs retrieved successfully', logs);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getDashboardStats,
  getAdminUsers,
  provisionUser,
  updateUserByAdmin,
  getAdminDonations,
  getAdminBloodRequests,
  getAdminInventory,
  getAdminAuditLogs
};
