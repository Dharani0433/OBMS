const { admin, db, auth, hasConfiguredCredentials, assertDatabaseAvailable } = require('../config/firebase');
const { sendSuccess, sendCreated, sendNotFound, sendBadRequest, sendForbidden, sendConflict, sendError } = require('../utils/response');
const { getAllInventory, summarizeInventoryRecords } = require('../services/inventoryService');
const { getDonations } = require('../services/donationService');
const { getBloodRequests } = require('../services/bloodRequestService');
const {
  toIsoString,
  createUserAccount,
  sanitizeUserOutput,
  inspectMissingProfileAccount,
  restoreMissingPublicProfile,
  reviewRecoveryRequest,
  permanentlyDeleteUserAccount,
  reconcileInterruptedDeletion,
  formatRecoveryRequestOutput,
  RECOVERY_REQUESTS_COLLECTION,
  DELETED_ACCOUNTS_COLLECTION
} = require('../services/authService');
const { getAuditLogs, recordAuditLog } = require('../services/auditService');
const { ALL_ROLES, PUBLIC_ROLES, isPublicRole, ROLES } = require('../middleware/roleMiddleware');
const { isKnownTestFacility } = require('../utils/facilityUtils');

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

    const [
      usersSnap,
      donorsSnap,
      banksSnap,
      invSnap,
      allRequestsSnap,
      allDonationsSnap,
      apptsSnap
    ] = await Promise.all([
      db.collection(USERS_COLLECTION).get(),
      db.collection(DONORS_COLLECTION).get(),
      db.collection(BLOOD_BANKS_COLLECTION).get(),
      db.collection(BLOOD_INVENTORY_COLLECTION).get(),
      db.collection(BLOOD_REQUESTS_COLLECTION).get(),
      db.collection(DONATIONS_COLLECTION).get(),
      db.collection('appointments').get()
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

    const recordedDonorIds = new Set();
    let completedDonations = 0;
    allDonationsSnap.forEach((doc) => {
      const dd = doc.data();
      if (dd.donorId) recordedDonorIds.add(String(dd.donorId));
      if (String(dd.donationStatus || dd.status || '').toUpperCase() === 'COMPLETED') {
        completedDonations++;
      }
    });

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
    const { role, search, status, isVerified } = req.query;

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
    await Promise.all(
      publicUserIds.map(async (dId) => {
        try {
          const dDoc = await db.collection(DONORS_COLLECTION).doc(dId).get();
          if (dDoc.exists) donorsMap[dId] = dDoc.data();
        } catch (_) {}
      })
    );

    const statusFilter = status ? String(status).trim().toUpperCase() : '';
    const verifiedFilter = isVerified !== undefined && isVerified !== '' ? String(isVerified).toLowerCase() : null;

    const users = [];
    snapshot.forEach((doc) => {
      const data = doc.data();
      const docRole = String(data.role || '').toUpperCase();
      if (normalizedRoleFilter === 'PUBLIC' && !PUBLIC_ROLES.includes(docRole)) {
        return;
      }

      const activeFlag = data.isActive !== false;
      const isDeactivated = !activeFlag && Boolean(data.deactivatedAt);
      const accountStatus = activeFlag ? 'ACTIVE' : isDeactivated ? 'DEACTIVATED' : 'SUSPENDED';

      if (statusFilter === 'ACTIVE' && accountStatus !== 'ACTIVE') return;
      if (statusFilter === 'SUSPENDED' && accountStatus !== 'SUSPENDED') return;
      if (statusFilter === 'DEACTIVATED' && accountStatus !== 'DEACTIVATED') return;
      if (statusFilter === 'INACTIVE' && activeFlag) return;
      if (verifiedFilter === 'true' && !data.isVerified) return;
      if (verifiedFilter === 'false' && Boolean(data.isVerified)) return;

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
      sanitized.accountStatus = accountStatus;
      sanitized.status = accountStatus;
      sanitized.deactivatedAt = toIsoString(data.deactivatedAt);
      sanitized.suspendedAt = toIsoString(data.suspendedAt);
      sanitized.statusReason = data.suspensionReason || data.deactivationReason || null;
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
    const { role, isActive, isVerified, bloodBankId, reason } = req.body;
    const targetId = String(id);
    const userRef = db.collection(USERS_COLLECTION).doc(targetId);

    const targetRoleInput = role !== undefined ? String(role).toUpperCase() : undefined;
    if (targetRoleInput !== undefined && !ALL_ROLES.includes(targetRoleInput)) {
      return sendBadRequest(res, `Invalid role: ${role}`);
    }

    const isSelf = targetId === String(req.user.id);
    if (isSelf && isActive === false) {
      return sendForbidden(res, 'Administrators cannot suspend or deactivate their own active account.');
    }
    if (isSelf && targetRoleInput !== undefined && targetRoleInput !== ROLES.ADMIN) {
      return sendForbidden(res, 'Administrators cannot demote their own role.');
    }

    if (bloodBankId !== undefined && bloodBankId) {
      const bankDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(String(bloodBankId)).get();
      if (!bankDoc.exists) {
        return sendNotFound(res, `Blood bank ${bloodBankId} not found`);
      }
    }

    const now = admin.firestore.Timestamp.now();
    let updatedFields = [];
    let updatedSnapshotData = null;

    await db.runTransaction(async (transaction) => {
      const doc = await transaction.get(userRef);
      if (!doc.exists) {
        const err = new Error(`User with ID ${id} not found`);
        err.statusCode = 404;
        throw err;
      }

      const currentUserData = doc.data();
      const currentRole = String(currentUserData.role || 'USER').toUpperCase();
      const currentIsActive = currentUserData.isActive !== false;
      const targetRole = targetRoleInput !== undefined ? targetRoleInput : currentRole;
      const targetIsActive = isActive !== undefined ? Boolean(isActive) : currentIsActive;

      if (currentRole === ROLES.ADMIN && currentIsActive && (!targetIsActive || targetRole !== ROLES.ADMIN)) {
        const adminSnap = await transaction.get(
          db.collection(USERS_COLLECTION).where('role', '==', ROLES.ADMIN)
        );
        let activeAdminCount = 0;
        adminSnap.forEach((adminDoc) => {
          if (adminDoc.data().isActive !== false) activeAdminCount++;
        });
        if (activeAdminCount <= 1) {
          const err = new Error('Cannot suspend or demote the last active administrator account.');
          err.statusCode = 409;
          throw err;
        }
      }

      const updates = { updatedAt: now };
      if (targetRoleInput !== undefined) updates.role = targetRole;
      if (isActive !== undefined) {
        updates.isActive = Boolean(isActive);
        if (isActive === false) {
          updates.tokenVersion = (Number(currentUserData.tokenVersion) || 0) + 1;
          updates.suspendedAt = now;
          updates.suspendedBy = String(req.user.id);
          if (reason) updates.suspensionReason = String(reason).trim().slice(0, 300);
        } else if (currentUserData.isActive === false) {
          updates.restoredAt = now;
          updates.restoredBy = String(req.user.id);
          updates.deactivatedAt = null;
          updates.deactivatedBy = null;
          updates.deactivationReason = null;
          updates.suspendedAt = null;
          updates.suspendedBy = null;
          updates.suspensionReason = null;
        }
      }
      if (isVerified !== undefined) updates.isVerified = Boolean(isVerified);
      if (bloodBankId !== undefined) updates.bloodBankId = bloodBankId ? String(bloodBankId) : null;

      updatedFields = Object.keys(updates);
      updatedSnapshotData = { ...currentUserData, ...updates };
      transaction.update(userRef, updates);
    });

    // Clear non-permanent deactivation tombstone when explicitly reactivated by admin
    if (isActive === true) {
      const tombRef = db.collection(DELETED_ACCOUNTS_COLLECTION).doc(targetId);
      const tombSnap = await tombRef.get();
      if (tombSnap.exists && tombSnap.data().deletionType !== 'PERMANENT_DELETE') {
        await tombRef.delete().catch(() => {});
      }
    }

    // Synchronize Firebase Auth custom claims, disabled state & refresh token revocation
    if (auth && (hasConfiguredCredentials() || process.env.FIREBASE_AUTH_EMULATOR_HOST)) {
      const fbUid = String(updatedSnapshotData.firebaseUid || targetId);
      if (isActive !== undefined && typeof auth.updateUser === 'function') {
        await auth.updateUser(fbUid, { disabled: isActive === false }).catch(() => {});
      }
      if ((isActive === false || targetRoleInput !== undefined) && typeof auth.revokeRefreshTokens === 'function') {
        await auth.revokeRefreshTokens(fbUid).catch(() => {});
      }
      if ((targetRoleInput !== undefined || bloodBankId !== undefined) && typeof auth.setCustomUserClaims === 'function') {
        await auth
          .setCustomUserClaims(fbUid, {
            role: String(updatedSnapshotData.role || ROLES.USER).toUpperCase(),
            bloodBankId: updatedSnapshotData.bloodBankId || null
          })
          .catch(() => {});
      }
    }

    await recordAuditLog({
      userId: req.user.id,
      action: 'ADMIN_UPDATE_USER',
      entity: 'users',
      entityId: targetId,
      metadata: {
        updatedFields,
        ...(isActive === false ? { suspended: true } : {}),
        ...(reason ? { reason: String(reason).slice(0, 200) } : {})
      }
    });

    return sendSuccess(res, 'User updated successfully', sanitizeUserOutput(targetId, updatedSnapshotData));
  } catch (error) {
    if (error && error.statusCode === 404) {
      return sendNotFound(res, error.message);
    }
    if (error && error.statusCode === 409) {
      return sendConflict(res, error.message);
    }
    if (typeof next === 'function') {
      return next(error);
    }
    return sendError(res, error?.message || 'Internal Server Error', [], error?.statusCode || 500);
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

const getIntegrityReport = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const [
      usersSnap,
      donorsSnap,
      banksSnap,
      invSnap,
      reqSnap,
      donSnap,
      apptSnap,
      notifSnap,
      orgsSnap,
      membersSnap,
      invitesSnap,
      failSnap
    ] = await Promise.all([
      db.collection(USERS_COLLECTION).get(),
      db.collection(DONORS_COLLECTION).get(),
      db.collection(BLOOD_BANKS_COLLECTION).get(),
      db.collection(BLOOD_INVENTORY_COLLECTION).get(),
      db.collection(BLOOD_REQUESTS_COLLECTION).get(),
      db.collection(DONATIONS_COLLECTION).get(),
      db.collection('appointments').get(),
      db.collection('notifications').get(),
      db.collection('organizations').get(),
      db.collection('organizationMembers').get(),
      db.collection('organizationInvitations').get(),
      db.collection('notificationDeliveryLogs').get()
    ]);

    const userIds = new Set(usersSnap.docs.map((d) => d.id));
    const donorIds = new Set(donorsSnap.docs.map((d) => d.id));
    const bankIds = new Set(banksSnap.docs.map((d) => d.id));
    const orgIds = new Set(orgsSnap.docs.map((d) => d.id));
    const invIds = new Set(invSnap.docs.map((d) => d.id));

    const orphanedDonors = donorsSnap.docs
      .filter((d) => !userIds.has(String(d.data().userId || d.id)))
      .map((d) => ({ id: d.id, userId: d.data().userId || d.id, bloodGroup: d.data().bloodGroup || null }));

    const orphanedRequests = reqSnap.docs
      .filter((d) => {
        const r = d.data();
        return !userIds.has(String(r.requesterId || '')) || (r.bloodBankId && !bankIds.has(String(r.bloodBankId)));
      })
      .map((d) => ({ id: d.id, requesterId: d.data().requesterId || null, bloodBankId: d.data().bloodBankId || null }));

    const orphanedAppointments = apptSnap.docs
      .filter((d) => {
        const a = d.data();
        return (!donorIds.has(String(a.donorId || '')) && !userIds.has(String(a.donorId || ''))) || !bankIds.has(String(a.bloodBankId || ''));
      })
      .map((d) => ({ id: d.id, donorId: d.data().donorId || null, bloodBankId: d.data().bloodBankId || null }));

    const orphanedDonations = donSnap.docs
      .filter((d) => {
        const dn = d.data();
        return (!donorIds.has(String(dn.donorId || '')) && !userIds.has(String(dn.donorId || ''))) || !bankIds.has(String(dn.bloodBankId || ''));
      })
      .map((d) => ({ id: d.id, donorId: d.data().donorId || null, bloodBankId: d.data().bloodBankId || null }));

    const orphanedNotifications = notifSnap.docs
      .filter((d) => !userIds.has(String(d.data().userId || '')))
      .map((d) => ({ id: d.id, userId: d.data().userId || null }));

    const orphanedMembers = membersSnap.docs
      .filter((d) => !userIds.has(String(d.data().userId || '')) || !orgIds.has(String(d.data().orgId || d.data().organizationId || '')))
      .map((d) => ({ id: d.id }));

    const orphanedInvitations = invitesSnap.docs
      .filter((d) => !orgIds.has(String(d.data().orgId || d.data().organizationId || '')))
      .map((d) => ({ id: d.id }));

    const unscreenedAvailableInventory = invSnap.docs
      .filter((d) => String(d.data().status || '').toUpperCase() === 'AVAILABLE' && String(d.data().screeningStatus || '').toUpperCase() !== 'CLEARED')
      .map((d) => ({ id: d.id, bloodBankId: d.data().bloodBankId || null }));

    const completedDonationsMissingInventory = donSnap.docs
      .filter((d) => {
        const dn = d.data();
        const st = String(dn.donationStatus || dn.status || '').toUpperCase();
        return st === 'COMPLETED' && (!dn.inventoryId || !invIds.has(String(dn.inventoryId)));
      })
      .map((d) => ({ id: d.id, bloodBankId: d.data().bloodBankId || null }));

    const syntheticFixtures = [];
    banksSnap.forEach((d) => {
      if (isKnownTestFacility(d.id, d.data())) {
        syntheticFixtures.push({ collection: 'bloodBanks', id: d.id, name: d.data().name || d.id });
      }
    });
    usersSnap.forEach((d) => {
      if (/^TEST_/i.test(d.id)) {
        syntheticFixtures.push({ collection: 'users', id: d.id });
      }
    });

    const activeAdmins = usersSnap.docs.filter(
      (d) => String(d.data().role || '').toUpperCase() === ROLES.ADMIN && d.data().isActive !== false
    ).length;

    return sendSuccess(res, 'Platform data integrity report generated', {
      summary: {
        activeAdmins,
        orphanedDonors: orphanedDonors.length,
        orphanedRequests: orphanedRequests.length,
        orphanedAppointments: orphanedAppointments.length,
        orphanedDonations: orphanedDonations.length,
        orphanedNotifications: orphanedNotifications.length,
        orphanedMembers: orphanedMembers.length,
        orphanedInvitations: orphanedInvitations.length,
        unscreenedAvailableInventory: unscreenedAvailableInventory.length,
        completedDonationsMissingInventory: completedDonationsMissingInventory.length,
        syntheticFixtures: syntheticFixtures.length,
        notificationDeliveryFailures: failSnap.size
      },
      details: {
        orphanedDonors,
        orphanedRequests,
        orphanedAppointments,
        orphanedDonations,
        orphanedNotifications,
        orphanedMembers,
        orphanedInvitations,
        unscreenedAvailableInventory,
        completedDonationsMissingInventory,
        syntheticFixtures
      }
    });
  } catch (error) {
    next(error);
  }
};

const getNotificationFailures = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const snap = await db.collection('notificationDeliveryLogs').get();
    const list = snap.docs
      .map((d) => ({
        id: d.id,
        logId: d.id,
        userId: d.data().userId || null,
        channel: d.data().channel || 'IN_APP',
        title: d.data().title || '',
        status: d.data().status || 'FAILED',
        reason: d.data().reason || '',
        createdAt: toIsoString(d.data().createdAt)
      }))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
      .slice(0, 100);
    return sendSuccess(res, 'Notification delivery logs retrieved', list);
  } catch (error) {
    next(error);
  }
};

const getAccountLifecycleOverview = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const [usersSnap, recoverySnap, deletedSnap] = await Promise.all([
      db.collection(USERS_COLLECTION).get(),
      db.collection(RECOVERY_REQUESTS_COLLECTION).get(),
      db.collection(DELETED_ACCOUNTS_COLLECTION).get()
    ]);

    const userIds = new Set(usersSnap.docs.map((d) => d.id));
    let activeUsersCount = 0;
    let suspendedUsersCount = 0;
    let deactivatedUsersCount = 0;
    usersSnap.docs.forEach((d) => {
      const data = d.data() || {};
      if (data.isActive !== false) {
        activeUsersCount += 1;
      } else if (data.deactivatedAt) {
        deactivatedUsersCount += 1;
      } else {
        suspendedUsersCount += 1;
      }
    });

    const recoveryRequests = recoverySnap.docs
      .map((d) => formatRecoveryRequestOutput(d.id, d.data()))
      .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));

    const deletedAccounts = deletedSnap.docs
      .map((d) => {
        const dt = d.data() || {};
        return {
          uid: d.id,
          previousRole: dt.previousRole || 'USER',
          deletionType: dt.deletionType || 'DEACTIVATION',
          allowReRegistration: Boolean(dt.allowReRegistration),
          firebaseAuthDeleted: dt.firebaseAuthDeleted !== false,
          reconciliationRequired: Boolean(dt.reconciliationRequired),
          reconciliationError: dt.reconciliationError || null,
          reason: dt.reason || '',
          actedAt: toIsoString(dt.deletedAt || dt.deactivatedAt),
          actedBy: dt.deletedBy || dt.deactivatedBy || null
        };
      })
      .sort((a, b) => new Date(b.actedAt || 0) - new Date(a.actedAt || 0));

    const missingCandidateIds = new Map();
    const fbRuntimeReady = Boolean(
      auth &&
        typeof auth.listUsers === 'function' &&
        (hasConfiguredCredentials() || process.env.FIREBASE_AUTH_EMULATOR_HOST)
    );
    if (fbRuntimeReady) {
      let nextPageToken = undefined;
      do {
        const page = await auth.listUsers(1000, nextPageToken);
        for (const u of page.users || []) {
          if (!userIds.has(String(u.uid))) {
            missingCandidateIds.set(String(u.uid), u.email || null);
          }
        }
        nextPageToken = page.pageToken;
      } while (nextPageToken);
    }

    recoveryRequests.forEach((r) => {
      if (!userIds.has(String(r.uid)) && !missingCandidateIds.has(String(r.uid))) {
        missingCandidateIds.set(String(r.uid), r.email || null);
      }
    });

    const missingProfileAccounts = await Promise.all(
      [...missingCandidateIds.entries()].map(async ([uid, fallbackEmail]) => {
        const inspected = await inspectMissingProfileAccount(uid, fallbackEmail);
        return {
          uid: inspected.uid,
          email: inspected.email,
          displayName: inspected.displayName,
          emailVerified: inspected.emailVerified,
          disabled: inspected.disabled,
          priorClaimRole: inspected.priorClaimRole,
          hadPrivilegedHistory: inspected.hadPrivilegedHistory,
          eligibility: inspected.eligibility,
          linkedRecordsSummary: inspected.linkedRecordsSummary,
          hasRecoveryRequest: Boolean(inspected.recoveryRequest),
          recoveryRequestStatus: inspected.recoveryRequest ? inspected.recoveryRequest.status : null
        };
      })
    );

    const pendingRecoveryCount = recoveryRequests.filter((r) => r.status === 'PENDING').length;

    return sendSuccess(res, 'Account lifecycle overview retrieved successfully', {
      summary: {
        activeUsersCount,
        suspendedUsersCount,
        deactivatedUsersCount,
        missingProfileCount: missingProfileAccounts.length,
        pendingRecoveryCount,
        deletedTombstonesCount: deletedAccounts.length
      },
      recoveryRequests,
      missingProfileAccounts,
      deletedAccounts
    });
  } catch (error) {
    return next(error);
  }
};

const reviewAccountRecoveryRequest = async (req, res, next) => {
  try {
    const result = await reviewRecoveryRequest({
      targetUid: req.params.uid,
      decision: req.body.decision,
      note: req.body.note,
      overrideName: req.body.name,
      overridePhone: req.body.phone,
      adminUserId: req.user.id
    });
    return sendSuccess(
      res,
      result.decision === 'APPROVED'
        ? 'Account profile restored cleanly under its original UID'
        : 'Account recovery request rejected',
      result
    );
  } catch (error) {
    if (error && error.statusCode) {
      return sendError(res, error.message, [], error.statusCode);
    }
    return next(error);
  }
};

const restoreMissingProfileByAdmin = async (req, res, next) => {
  try {
    const restoredUser = await restoreMissingPublicProfile({
      targetUid: req.params.uid,
      adminUserId: req.user.id,
      note: req.body.note || 'Restored via Administrator Account Lifecycle Console',
      overrideName: req.body.name,
      overridePhone: req.body.phone
    });
    return sendSuccess(res, 'Public user profile restored cleanly under original UID', restoredUser);
  } catch (error) {
    if (error && error.statusCode) {
      return sendError(res, error.message, [], error.statusCode);
    }
    return next(error);
  }
};

const deleteAccountPermanently = async (req, res, next) => {
  try {
    const result = await permanentlyDeleteUserAccount(req.params.id, {
      confirmText: req.body.confirmText,
      confirmTargetId: req.body.confirmTargetId,
      reason: req.body.reason,
      allowReRegistration: req.body.allowReRegistration !== false,
      actingAdminId: req.user.id
    });
    return sendSuccess(
      res,
      result.reconciliationRequired
        ? 'Firestore profile removed and Auth disabled, but Firebase Auth deletion requires reconciliation'
        : 'Account permanently deleted with clinical & audit history preserved',
      result
    );
  } catch (error) {
    if (error && error.statusCode) {
      return sendError(res, error.message, [], error.statusCode);
    }
    return next(error);
  }
};

const reconcileUserDeletion = async (req, res, next) => {
  try {
    const result = await reconcileInterruptedDeletion(req.params.id, {
      actingAdminId: req.user.id
    });
    return sendSuccess(res, 'Interrupted account deletion reconciled cleanly', result);
  } catch (error) {
    if (error && error.statusCode) {
      return sendError(res, error.message, [], error.statusCode);
    }
    return next(error);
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
  getAdminAuditLogs,
  getIntegrityReport,
  getNotificationFailures,
  getAccountLifecycleOverview,
  reviewAccountRecoveryRequest,
  restoreMissingProfileByAdmin,
  deleteAccountPermanently,
  reconcileUserDeletion
};
