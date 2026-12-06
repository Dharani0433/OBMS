const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { sendSuccess, sendCreated, sendNotFound, sendBadRequest, sendForbidden } = require('../utils/response');
const { getAllInventory, summarizeInventoryRecords } = require('../services/inventoryService');
const { getDonations } = require('../services/donationService');
const { getBloodRequests } = require('../services/bloodRequestService');
const { toIsoString, createUserAccount, sanitizeUserOutput } = require('../services/authService');
const { getAuditLogs, recordAuditLog } = require('../services/auditService');
const { ALL_ROLES, PUBLIC_ROLES, isPublicRole, ROLES } = require('../middleware/roleMiddleware');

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
    let totalPublicUsers = 0;
    const legacyRecipientIds = new Set();

    const [usersSnap, donorsSnap] = await Promise.all([
      db.collection(USERS_COLLECTION).get(),
      db.collection(DONORS_COLLECTION).get()
    ]);
    totalUsers = usersSnap.size;
    usersSnap.forEach((doc) => {
      const role = String(doc.data().role || '').toUpperCase();
      if (isPublicRole(role)) totalPublicUsers++;
      if (role === ROLES.RECIPIENT) legacyRecipientIds.add(doc.id);
    });

    // Distinguish actual donor profiles (donors collection) from bare public accounts
    let totalDonors = 0;
    donorsSnap.forEach((doc) => {
      const d = doc.data();
      if (d.isActive !== false) {
        totalDonors++;
      }
    });

    const banksSnap = await db.collection(BLOOD_BANKS_COLLECTION).get();
    let totalBloodBanks = 0;
    let verifiedBloodBanks = 0;
    let verifiedOperationalBanks = 0;
    let unverifiedBloodBanks = 0;
    banksSnap.forEach((doc) => {
      const b = doc.data();
      if (b.isActive !== false) {
        totalBloodBanks++;
        if (b.isVerified === true) {
          verifiedBloodBanks++;
          if (String(b.operatingStatus || 'OPEN').toUpperCase() === 'OPEN') {
            verifiedOperationalBanks++;
          }
        } else {
          unverifiedBloodBanks++;
        }
      }
    });

    const invSnap = await db.collection(BLOOD_INVENTORY_COLLECTION).get();
    const invSummary = summarizeInventoryRecords(invSnap.docs);
    const totalBloodUnits = invSummary.clearedAvailableUnits;
    const activeQuarantinedUnits = invSummary.activeQuarantinedUnits;
    const activeQuarantinedBatches = invSummary.activeQuarantinedBatches;
    const expiredQuarantinedUnits = invSummary.expiredQuarantinedUnits;
    const expiredQuarantinedBatches = invSummary.expiredQuarantinedBatches;
    const expiredClearedUnits = invSummary.expiredClearedUnits;
    const expiredClearedBatches = invSummary.expiredClearedBatches;
    const quarantinedBloodUnits = activeQuarantinedUnits;
    const quarantinedBatches = activeQuarantinedBatches;
    const expiredBloodUnits = invSummary.expiredBloodUnits;
    const expiredBatches = invSummary.expiredBatches;

    const allRequestsSnap = await db.collection(BLOOD_REQUESTS_COLLECTION).get();
    const requesterUserIds = new Set(legacyRecipientIds);
    let pendingRequests = 0;
    let emergencyRequests = 0;
    allRequestsSnap.forEach((doc) => {
      const rd = doc.data();
      const ownerId = rd.requesterId || rd.recipientId || rd.recipient_id;
      if (ownerId) requesterUserIds.add(String(ownerId));
      const reqStatus = String(rd.requestStatus || rd.status || '').toUpperCase();
      if (reqStatus === 'PENDING') {
        pendingRequests++;
        const u = String(rd.urgency || '').toUpperCase();
        if (u === 'CRITICAL' || u === 'EMERGENCY' || u === 'HIGH') {
          emergencyRequests++;
        }
      }
    });
    const totalRecipients = requesterUserIds.size;

    const allDonationsSnap = await db.collection(DONATIONS_COLLECTION).get();
    const recordedDonorIds = new Set();
    let completedDonations = 0;
    allDonationsSnap.forEach((doc) => {
      const dd = doc.data();
      if (dd.donorId) recordedDonorIds.add(String(dd.donorId));
      if (String(dd.donationStatus || dd.status || '').toUpperCase() === 'COMPLETED') {
        completedDonations++;
      }
    });

    const apptsSnap = await db.collection('appointments').get();
    const totalAppointments = apptsSnap.size;
    let scheduledAppointments = 0;
    apptsSnap.forEach((doc) => {
      const s = String(doc.data().appointmentStatus || doc.data().status || '').toUpperCase();
      if (s === 'SCHEDULED' || s === 'CONFIRMED' || s === 'BOOKED') scheduledAppointments++;
    });

    const stats = {
      totalUsers,
      totalPublicUsers,
      totalDonors,
      donorProfilesCount: totalDonors,
      recordedDonorsCount: recordedDonorIds.size,
      totalRecipients,
      requestParticipantsCount: requesterUserIds.size,
      totalBloodBanks,
      registeredBloodBanks: totalBloodBanks,
      verifiedBloodBanks,
      verifiedOperationalBanks,
      unverifiedBloodBanks,
      bloodBanks: totalBloodBanks,
      totalBloodUnits,
      clearedAvailableUnits: totalBloodUnits,
      bloodUnits: totalBloodUnits,
      quarantinedBloodUnits,
      quarantinedBatches,
      activeQuarantinedUnits,
      activeQuarantinedBatches,
      expiredQuarantinedUnits,
      expiredQuarantinedBatches,
      expiredClearedUnits,
      expiredClearedBatches,
      expiredBloodUnits,
      expiredBatches,
      pendingRequests,
      emergencyRequests,
      completedDonations,
      totalAppointments,
      scheduledAppointments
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

    const normalizedRoleFilter = role ? String(role).trim().toUpperCase() : '';
    let queryRef = db.collection(USERS_COLLECTION);
    if (normalizedRoleFilter && normalizedRoleFilter !== 'PUBLIC') {
      queryRef = queryRef.where('role', '==', normalizedRoleFilter);
    }

    const snapshot = await queryRef.get();

    const publicUserIds = [];
    snapshot.docs.forEach((doc) => {
      const r = String(doc.data().role || '').toUpperCase();
      if (isPublicRole(r)) {
        publicUserIds.push(doc.id);
      }
    });

    const donorsMap = {};
    for (const dId of publicUserIds) {
      try {
        const dDoc = await db.collection(DONORS_COLLECTION).doc(dId).get();
        if (dDoc.exists) donorsMap[dId] = dDoc.data();
      } catch (_) {}
    }

    const users = [];
    snapshot.forEach((doc) => {
      const data = doc.data();
      const docRole = String(data.role || '').toUpperCase();
      if (normalizedRoleFilter === 'PUBLIC' && !PUBLIC_ROLES.includes(docRole)) {
        return;
      }

      if (search) {
        const s = String(search).toLowerCase();
        const matchesName = String(data.name || '').toLowerCase().includes(s);
        const matchesEmail = String(data.email || '').toLowerCase().includes(s);
        const matchesPhone = String(data.phone || '').toLowerCase().includes(s);
        if (!matchesName && !matchesEmail && !matchesPhone) return;
      }

      const donorInfo = donorsMap[doc.id];
      const bloodGroup = donorInfo ? donorInfo.bloodGroup : data.bloodGroup || null;
      const sanitized = sanitizeUserOutput(
        doc.id,
        data,
        bloodGroup,
        Boolean(donorInfo && donorInfo.bloodGroup)
      );
      sanitized.hasDonorProfile = Boolean(donorInfo);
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

    const currentUserData = doc.data();
    const currentRole = String(currentUserData.role || 'USER').toUpperCase();
    const currentIsActive = currentUserData.isActive !== false;
    const targetRole = role !== undefined ? String(role).toUpperCase() : currentRole;
    const targetIsActive = isActive !== undefined ? Boolean(isActive) : currentIsActive;

    if (role !== undefined && !ALL_ROLES.includes(targetRole)) {
      return sendBadRequest(res, `Invalid role: ${role}`);
    }

    const isSelf = String(id) === String(req.user.id);
    if (isSelf && isActive === false) {
      return sendForbidden(res, 'Administrators cannot suspend or deactivate their own active account.');
    }
    if (isSelf && role !== undefined && targetRole !== ROLES.ADMIN) {
      return sendForbidden(res, 'Administrators cannot demote their own role.');
    }

    if (currentRole === ROLES.ADMIN && currentIsActive && (!targetIsActive || targetRole !== ROLES.ADMIN)) {
      const adminSnap = await db.collection(USERS_COLLECTION).where('role', '==', ROLES.ADMIN).get();
      let activeAdminCount = 0;
      adminSnap.forEach((adminDoc) => {
        if (adminDoc.data().isActive !== false) {
          activeAdminCount++;
        }
      });
      if (activeAdminCount <= 1) {
        return res.status(409).json({
          success: false,
          message: 'Cannot suspend or demote the last active administrator account.'
        });
      }
    }

    const updates = { updatedAt: admin.firestore.Timestamp.now() };
    if (role !== undefined) {
      updates.role = targetRole;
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
