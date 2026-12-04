const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { normalizeComponentType, computeInventoryStatus } = require('./inventoryService');
const { toIsoString } = require('./authService');
const { recordAuditLog } = require('./auditService');
const { createNotification } = require('./notificationService');
const { isAuthorizedForBloodBank, ROLES } = require('../middleware/roleMiddleware');
const { isEligibleOperationalBank } = require('../utils/facilityUtils');

const BLOOD_REQUESTS_COLLECTION = 'bloodRequests';
const BLOOD_INVENTORY_COLLECTION = 'bloodInventory';
const USERS_COLLECTION = 'users';
const BLOOD_BANKS_COLLECTION = 'bloodBanks';

const ALLOWED_REQUEST_TRANSITIONS = {
  PENDING: ['APPROVED', 'FULFILLED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['FULFILLED', 'CANCELLED'],
  FULFILLED: [],
  REJECTED: [],
  CANCELLED: []
};

/**
 * Standardize urgency to schema values: LOW, MEDIUM, HIGH, CRITICAL
 */
const normalizeUrgency = (urgency) => {
  if (!urgency) return 'MEDIUM';
  const u = String(urgency).toUpperCase().trim();
  if (u === 'EMERGENCY' || u === 'CRITICAL') return 'CRITICAL';
  if (u === 'URGENT' || u === 'HIGH') return 'HIGH';
  if (u === 'LOW') return 'LOW';
  return 'MEDIUM';
};

/**
 * Map canonical schema urgency to legacy UI label for backward compatibility
 */
const toFrontendUrgencyAlias = (canonical) => {
  if (canonical === 'CRITICAL') return 'EMERGENCY';
  if (canonical === 'HIGH') return 'URGENT';
  return 'NORMAL';
};

const formatBloodRequest = (docId, data, userInfo = null, bankInfo = null) => {
  const reqAt =
    data.requestedAt && typeof data.requestedAt.toDate === 'function'
      ? data.requestedAt.toDate()
      : data.requestedAt
      ? new Date(data.requestedAt)
      : null;
  const appAt =
    data.approvedAt && typeof data.approvedAt.toDate === 'function'
      ? data.approvedAt.toDate()
      : data.approvedAt
      ? new Date(data.approvedAt)
      : null;
  const fulAt =
    data.fulfilledAt && typeof data.fulfilledAt.toDate === 'function'
      ? data.fulfilledAt.toDate()
      : data.fulfilledAt
      ? new Date(data.fulfilledAt)
      : null;

  const status = data.requestStatus || data.status || 'PENDING';
  const urgency = data.urgency || 'MEDIUM';
  const qty = Number(data.requiredQuantity || data.units_required || data.units || 1);

  return {
    id: docId,
    requestId: docId,
    requesterId: data.requesterId,
    recipient_id: data.requesterId,
    recipientId: data.requesterId,
    bloodBankId: data.bloodBankId || null,
    blood_bank_id: data.bloodBankId || null,
    bloodGroup: data.bloodGroup,
    blood_group: data.bloodGroup,
    componentType: data.componentType,
    component: data.componentType,
    requiredQuantity: qty,
    units_required: qty,
    units: qty,
    urgency,
    urgencyLabel: toFrontendUrgencyAlias(urgency),
    status,
    requestStatus: status,
    requestReason: data.requestReason || data.notes || '',
    notes: data.requestReason || data.notes || '',
    hospital: data.hospital || '',
    location: data.location || '',
    fulfilledByInventoryIds: data.fulfilledByInventoryIds || [],
    requestedAt: reqAt ? reqAt.toISOString() : null,
    required_date: reqAt ? reqAt.toISOString().split('T')[0] : null,
    approvedAt: appAt ? appAt.toISOString() : null,
    fulfilledAt: fulAt ? fulAt.toISOString() : null,
    recipient_name: userInfo ? userInfo.name : null,
    recipient_email: userInfo ? userInfo.email : null,
    recipient_phone: userInfo ? userInfo.phone : null,
    bloodBankName: bankInfo ? bankInfo.name : null,
    blood_bank_name: bankInfo ? bankInfo.name : null,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt)
  };
};

const createBloodRequest = async (requestData) => {
  assertDatabaseAvailable();

  const {
    requesterId,
    recipient_id,
    bloodGroup,
    blood_group,
    component,
    componentType,
    units_required,
    requiredQuantity,
    units,
    bloodBankId,
    blood_bank_id,
    hospital = '',
    location = '',
    required_date,
    requiredDate,
    urgency,
    requestReason,
    notes = ''
  } = requestData;

  const chosenRequesterId = String(requesterId || recipient_id || '').trim();
  const chosenGroup = String(bloodGroup || blood_group || '').trim().toUpperCase();
  const chosenComp = normalizeComponentType(componentType || component);
  const chosenQty = Number(
    requiredQuantity !== undefined
      ? requiredQuantity
      : units_required !== undefined
      ? units_required
      : units || 1
  );
  const chosenUrgency = normalizeUrgency(urgency);
  const chosenBankId = bloodBankId || blood_bank_id ? String(bloodBankId || blood_bank_id).trim() : null;
  const reason = requestReason || notes || '';

  if (!chosenRequesterId || !chosenGroup) {
    const error = new Error('requesterId and bloodGroup are required');
    error.statusCode = 400;
    throw error;
  }

  if (!Number.isInteger(chosenQty) || chosenQty <= 0) {
    const error = new Error('Requested quantity must be a positive integer greater than zero');
    error.statusCode = 400;
    throw error;
  }

  // Validate blood bank if explicitly selected (must be active, verified, and non-test)
  let bankInfo = null;
  if (chosenBankId) {
    const bankDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(chosenBankId).get();
    if (!bankDoc.exists || bankDoc.data().isActive === false) {
      const error = new Error(`Selected blood bank '${chosenBankId}' not found or inactive`);
      error.statusCode = 404;
      throw error;
    }
    if (!isEligibleOperationalBank(chosenBankId, bankDoc.data())) {
      const error = new Error(
        `Selected blood bank '${bankDoc.data().name || chosenBankId}' is unverified or ineligible for blood requests.`
      );
      error.statusCode = 400;
      throw error;
    }
    bankInfo = bankDoc.data();
  }

  const now = admin.firestore.Timestamp.now();
  const dateInput = required_date || requiredDate;
  const reqTimestamp = dateInput
    ? admin.firestore.Timestamp.fromDate(new Date(dateInput))
    : now;

  // Prevent duplicate active PENDING request submission for identical requester/specs
  const dupSnap = await db
    .collection(BLOOD_REQUESTS_COLLECTION)
    .where('requesterId', '==', chosenRequesterId)
    .get();
  const normalizedHospital = String(hospital).trim().toLowerCase();
  const targetDateKey = new Date(dateInput || Date.now()).toISOString().split('T')[0];

  let duplicateFound = false;
  dupSnap.forEach((doc) => {
    const d = doc.data();
    if (String(d.requestStatus || '').toUpperCase() !== 'PENDING') return;
    const dBank = d.bloodBankId || null;
    const dDate =
      d.requestedAt && typeof d.requestedAt.toDate === 'function'
        ? d.requestedAt.toDate().toISOString().split('T')[0]
        : d.requestedAt
        ? new Date(d.requestedAt).toISOString().split('T')[0]
        : null;
    if (
      String(d.bloodGroup || '').toUpperCase() === chosenGroup &&
      String(d.componentType || '') === chosenComp &&
      Number(d.requiredQuantity) === chosenQty &&
      dBank === chosenBankId &&
      String(d.hospital || '').trim().toLowerCase() === normalizedHospital &&
      (!dateInput || dDate === targetDateKey)
    ) {
      duplicateFound = true;
    }
  });

  if (duplicateFound) {
    const error = new Error(
      'Duplicate blood request detected. An identical PENDING requisition already exists.'
    );
    error.statusCode = 409;
    throw error;
  }

  const docRef = db.collection(BLOOD_REQUESTS_COLLECTION).doc();
  const requestId = docRef.id;

  const newDoc = {
    requestId,
    requesterId: chosenRequesterId,
    bloodGroup: chosenGroup,
    componentType: chosenComp,
    requiredQuantity: chosenQty,
    bloodBankId: chosenBankId,
    urgency: chosenUrgency,
    hospital: String(hospital).trim(),
    location: String(location).trim(),
    requestReason: String(reason).trim(),
    requestStatus: 'PENDING',
    fulfilledByInventoryIds: [],
    allocatedBatches: [],
    requestedAt: reqTimestamp,
    approvedAt: null,
    fulfilledAt: null,
    createdAt: now,
    updatedAt: now
  };

  await docRef.set(newDoc);

  await recordAuditLog({
    userId: chosenRequesterId,
    action: 'CREATE_BLOOD_REQUEST',
    entity: 'bloodRequests',
    entityId: requestId,
    metadata: {
      bloodGroup: chosenGroup,
      componentType: chosenComp,
      quantity: chosenQty,
      urgency: chosenUrgency,
      bloodBankId: chosenBankId
    }
  });

  await createNotification({
    userId: chosenRequesterId,
    title: 'Blood Request Submitted',
    message: `Your request for ${chosenQty} unit(s) of ${chosenGroup} has been registered and is pending review.`,
    type: 'REQUEST_SUBMITTED'
  });

  return formatBloodRequest(requestId, newDoc, null, bankInfo);
};

const getBloodRequests = async (filters = {}) => {
  assertDatabaseAvailable();

  let queryRef = db.collection(BLOOD_REQUESTS_COLLECTION);

  if (filters.requesterId || filters.recipientId) {
    queryRef = queryRef.where(
      'requesterId',
      '==',
      String(filters.requesterId || filters.recipientId)
    );
  }

  if (filters.bloodGroup) {
    queryRef = queryRef.where('bloodGroup', '==', String(filters.bloodGroup).toUpperCase());
  }

  if (filters.bloodBankId) {
    queryRef = queryRef.where('bloodBankId', '==', String(filters.bloodBankId));
  }

  const snapshot = await queryRef.get();

  const userIds = new Set();
  const bankIds = new Set();

  snapshot.docs.forEach((doc) => {
    const data = doc.data();
    if (data.requesterId) userIds.add(data.requesterId);
    if (data.bloodBankId) bankIds.add(data.bloodBankId);
  });

  const usersMap = {};
  for (const uId of userIds) {
    try {
      const uDoc = await db.collection(USERS_COLLECTION).doc(uId).get();
      if (uDoc.exists) usersMap[uId] = uDoc.data();
    } catch (_) {}
  }

  const banksMap = {};
  for (const bId of bankIds) {
    try {
      const bDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(bId).get();
      if (bDoc.exists) banksMap[bId] = bDoc.data();
    } catch (_) {}
  }

  const list = [];
  snapshot.forEach((doc) => {
    const data = doc.data();
    const formatted = formatBloodRequest(
      doc.id,
      data,
      usersMap[data.requesterId],
      banksMap[data.bloodBankId]
    );

    if (filters.status) {
      if (formatted.requestStatus.toUpperCase() !== String(filters.status).toUpperCase()) return;
    }

    if (filters.urgency) {
      const normFilterUrg = normalizeUrgency(filters.urgency);
      if (formatted.urgency.toUpperCase() !== normFilterUrg) return;
    }

    list.push(formatted);
  });

  const urgencyWeight = { CRITICAL: 1, HIGH: 2, MEDIUM: 3, LOW: 4 };
  list.sort((a, b) => {
    const weightDiff = (urgencyWeight[a.urgency] || 5) - (urgencyWeight[b.urgency] || 5);
    if (weightDiff !== 0) return weightDiff;
    if (!a.requestedAt) return 1;
    if (!b.requestedAt) return -1;
    return new Date(b.requestedAt) - new Date(a.requestedAt);
  });

  return list;
};

const getBloodRequestById = async (id) => {
  assertDatabaseAvailable();

  const docRef = db.collection(BLOOD_REQUESTS_COLLECTION).doc(String(id));
  const doc = await docRef.get();

  if (!doc.exists) {
    const error = new Error(`Blood request with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const data = doc.data();
  let userInfo = null;
  let bankInfo = null;

  if (data.requesterId) {
    const uDoc = await db.collection(USERS_COLLECTION).doc(data.requesterId).get();
    if (uDoc.exists) userInfo = uDoc.data();
  }

  if (data.bloodBankId) {
    const bDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(data.bloodBankId).get();
    if (bDoc.exists) bankInfo = bDoc.data();
  }

  return formatBloodRequest(doc.id, data, userInfo, bankInfo);
};

/**
 * Update blood request with strict ownership, blood-bank scoping, status transition enforcement,
 * atomic FEFO allocation, and inventory restoration if an APPROVED request is CANCELLED.
 */
const updateBloodRequest = async (id, updateData, actingUser = { id: 'SYSTEM', role: 'ADMIN' }) => {
  assertDatabaseAvailable();

  const reqRef = db.collection(BLOOD_REQUESTS_COLLECTION).doc(String(id));
  const doc = await reqRef.get();

  if (!doc.exists) {
    const error = new Error(`Blood request with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const current = doc.data();
  const currentStatus = String(current.requestStatus || current.status || 'PENDING').toUpperCase();
  const targetStatus =
    updateData.requestStatus || updateData.status
      ? String(updateData.requestStatus || updateData.status).toUpperCase()
      : currentStatus;

  const isRequesterRole =
    actingUser.role === ROLES.RECIPIENT || actingUser.role === ROLES.HOSPITAL;

  // Ownership check for RECIPIENT / HOSPITAL
  if (isRequesterRole) {
    if (String(current.requesterId) !== String(actingUser.id)) {
      const error = new Error('You are not authorized to modify another user\'s blood request');
      error.statusCode = 403;
      throw error;
    }
    if (
      targetStatus === 'APPROVED' ||
      targetStatus === 'FULFILLED' ||
      targetStatus === 'REJECTED'
    ) {
      const error = new Error('Requesters cannot approve, fulfill, or reject blood requests');
      error.statusCode = 403;
      throw error;
    }
    if (currentStatus !== 'PENDING' && targetStatus !== 'CANCELLED') {
      const error = new Error('Cannot modify a blood request that is no longer PENDING');
      error.statusCode = 409;
      throw error;
    }
  } else if (actingUser.role === ROLES.STAFF || actingUser.role === ROLES.BLOOD_BANK) {
    const scopeBankId = current.bloodBankId || actingUser.bloodBankId;
    if (!isAuthorizedForBloodBank(actingUser, scopeBankId)) {
      const error = new Error('Access denied. Staff cannot process requests for another blood bank.');
      error.statusCode = 403;
      throw error;
    }
  }

  // Enforce status state machine
  if (targetStatus !== currentStatus) {
    const allowed = ALLOWED_REQUEST_TRANSITIONS[currentStatus] || [];
    if (!allowed.includes(targetStatus)) {
      const error = new Error(
        `Invalid blood request status transition from '${currentStatus}' to '${targetStatus}'.`
      );
      error.statusCode = 409;
      throw error;
    }
  }

  // Allocation transaction: PENDING -> APPROVED or FULFILLED
  const isAllocating =
    (targetStatus === 'APPROVED' || targetStatus === 'FULFILLED') &&
    currentStatus === 'PENDING';

  if (isAllocating) {
    const result = await db.runTransaction(async (transaction) => {
      const freshReqDoc = await transaction.get(reqRef);
      if (!freshReqDoc.exists) {
        const error = new Error(`Blood request with ID ${id} not found`);
        error.statusCode = 404;
        throw error;
      }

      const reqData = freshReqDoc.data();
      if (reqData.requestStatus !== 'PENDING') {
        const error = new Error(
          `Request ${id} is already '${reqData.requestStatus}' and cannot be allocated again.`
        );
        error.statusCode = 409;
        throw error;
      }

      const requiredQty = Number(reqData.requiredQuantity || 1);
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      // Query ONLY AVAILABLE (non-quarantined, non-expired) inventory
      let invQuery = db
        .collection(BLOOD_INVENTORY_COLLECTION)
        .where('bloodGroup', '==', reqData.bloodGroup)
        .where('componentType', '==', reqData.componentType)
        .where('status', '==', 'AVAILABLE');

      const scopedBankId =
        reqData.bloodBankId ||
        ((actingUser.role === ROLES.STAFF || actingUser.role === ROLES.BLOOD_BANK)
          ? actingUser.bloodBankId
          : null);

      if (scopedBankId) {
        invQuery = invQuery.where('bloodBankId', '==', scopedBankId);
      }

      const invSnapshot = await invQuery.get();

      const validInventoryDocs = [];
      const verifiedBankCache = new Map();
      let totalAvailable = 0;

      for (const invDoc of invSnapshot.docs) {
        const freshInvDoc = await transaction.get(invDoc.ref);
        if (!freshInvDoc.exists) continue;

        const data = freshInvDoc.data();
        const bankId = String(data.bloodBankId || '').trim();
        if (!bankId) continue;

        if (!verifiedBankCache.has(bankId)) {
          const bankSnap = await transaction.get(db.collection(BLOOD_BANKS_COLLECTION).doc(bankId));
          const eligible = bankSnap.exists && isEligibleOperationalBank(bankId, bankSnap.data());
          verifiedBankCache.set(bankId, eligible);
        }
        if (!verifiedBankCache.get(bankId)) continue;

        const expiryDate =
          data.expiryDate && typeof data.expiryDate.toDate === 'function'
            ? data.expiryDate.toDate()
            : data.expiryDate
            ? new Date(data.expiryDate)
            : null;

        if (
          expiryDate &&
          expiryDate >= today &&
          data.status === 'AVAILABLE' &&
          data.screeningStatus === 'CLEARED' &&
          Number(data.quantity) > 0
        ) {
          validInventoryDocs.push({
            ref: invDoc.ref,
            id: invDoc.id,
            data,
            expiryDate,
            quantity: Number(data.quantity)
          });
          totalAvailable += Number(data.quantity);
        }
      }

      if (totalAvailable < requiredQty) {
        const error = new Error(
          `Insufficient blood inventory. Requested: ${requiredQty} units of ${reqData.bloodGroup} (${reqData.componentType}), but only ${totalAvailable} verified units available.`
        );
        error.statusCode = 409;
        throw error;
      }

      // First Expiring, First Out (FEFO)
      validInventoryDocs.sort((a, b) => a.expiryDate - b.expiryDate);

      let remainingToDeduct = requiredQty;
      const fulfilledInventoryIds = [];
      const allocatedBatches = [];
      const now = admin.firestore.Timestamp.now();

      for (const item of validInventoryDocs) {
        if (remainingToDeduct <= 0) break;

        const deduct = Math.min(item.quantity, remainingToDeduct);
        const newQuantity = item.quantity - deduct;
        const newStatus = computeInventoryStatus(newQuantity, item.expiryDate, item.data.status);

        transaction.update(item.ref, {
          quantity: newQuantity,
          status: newStatus,
          updatedAt: now
        });

        fulfilledInventoryIds.push(item.id);
        allocatedBatches.push({ inventoryId: item.id, quantity: deduct });
        remainingToDeduct -= deduct;
      }

      const requestUpdates = {
        requestStatus: targetStatus,
        fulfilledByInventoryIds: fulfilledInventoryIds,
        allocatedBatches,
        approvedAt: reqData.approvedAt || now,
        fulfilledAt: targetStatus === 'FULFILLED' ? now : reqData.fulfilledAt,
        updatedAt: now
      };

      if (updateData.requestReason || updateData.notes) {
        requestUpdates.requestReason = updateData.requestReason || updateData.notes;
      }

      transaction.update(reqRef, requestUpdates);

      return formatBloodRequest(id, { ...reqData, ...requestUpdates });
    });

    await recordAuditLog({
      userId: actingUser.id,
      action: targetStatus === 'FULFILLED' ? 'FULFILL_BLOOD_REQUEST' : 'APPROVE_BLOOD_REQUEST',
      entity: 'bloodRequests',
      entityId: id,
      metadata: { status: targetStatus, requesterId: current.requesterId }
    });

    await createNotification({
      userId: current.requesterId,
      title: `Blood Request ${targetStatus === 'FULFILLED' ? 'Fulfilled' : 'Approved'}`,
      message: `Your request for ${current.requiredQuantity} units of ${current.bloodGroup} (${current.componentType}) has been ${targetStatus.toLowerCase()}.`,
      type: `REQUEST_${targetStatus}`
    });

    return result;
  }

  // Handle cancellation of an already APPROVED request: atomically restore allocated inventory
  if (targetStatus === 'CANCELLED' && currentStatus === 'APPROVED') {
    const result = await db.runTransaction(async (transaction) => {
      const freshReqDoc = await transaction.get(reqRef);
      const reqData = freshReqDoc.data();
      const batches = Array.isArray(reqData.allocatedBatches) ? reqData.allocatedBatches : [];
      const now = admin.firestore.Timestamp.now();

      for (const batch of batches) {
        const invRef = db.collection(BLOOD_INVENTORY_COLLECTION).doc(String(batch.inventoryId));
        const invSnap = await transaction.get(invRef);
        if (invSnap.exists) {
          const invData = invSnap.data();
          const restoredQty = (Number(invData.quantity) || 0) + (Number(batch.quantity) || 0);
          const restoredStatus = computeInventoryStatus(
            restoredQty,
            invData.expiryDate,
            invData.status === 'USED' ? 'AVAILABLE' : invData.status
          );
          transaction.update(invRef, {
            quantity: restoredQty,
            status: restoredStatus,
            updatedAt: now
          });
        }
      }

      const updates = {
        requestStatus: 'CANCELLED',
        allocatedBatches: [],
        updatedAt: now
      };
      if (updateData.requestReason || updateData.notes) {
        updates.requestReason = updateData.requestReason || updateData.notes;
      }
      transaction.update(reqRef, updates);
      return formatBloodRequest(id, { ...reqData, ...updates });
    });

    await recordAuditLog({
      userId: actingUser.id,
      action: 'CANCELLED_APPROVED_BLOOD_REQUEST',
      entity: 'bloodRequests',
      entityId: id,
      metadata: { restoredBatches: (current.allocatedBatches || []).length }
    });

    await createNotification({
      userId: current.requesterId,
      title: 'Blood Request Cancelled',
      message: 'Your approved blood request has been cancelled and reserved units were returned to stock.',
      type: 'REQUEST_CANCELLED'
    });

    return result;
  }

  // Non-allocation updates (PENDING -> FULFILLED is handled above; APPROVED -> FULFILLED, PENDING -> REJECTED/CANCELLED, or detail edits)
  const now = admin.firestore.Timestamp.now();
  const updates = {
    updatedAt: now
  };

  if (targetStatus) updates.requestStatus = targetStatus;
  if (targetStatus === 'FULFILLED' && !current.fulfilledAt) {
    updates.fulfilledAt = now;
  }

  if (updateData.requiredQuantity !== undefined || updateData.units_required !== undefined) {
    if (currentStatus !== 'PENDING') {
      const error = new Error('Cannot change requested quantity once request is no longer PENDING');
      error.statusCode = 409;
      throw error;
    }
    const qty = Number(
      updateData.requiredQuantity !== undefined
        ? updateData.requiredQuantity
        : updateData.units_required
    );
    if (!Number.isInteger(qty) || qty <= 0) {
      const error = new Error('Requested quantity must be a positive integer');
      error.statusCode = 400;
      throw error;
    }
    updates.requiredQuantity = qty;
  }

  if (updateData.urgency) updates.urgency = normalizeUrgency(updateData.urgency);
  if (updateData.requestReason !== undefined || updateData.notes !== undefined) {
    updates.requestReason = updateData.requestReason !== undefined ? updateData.requestReason : updateData.notes;
  }

  await reqRef.update(updates);

  if (targetStatus !== currentStatus) {
    await recordAuditLog({
      userId: actingUser.id,
      action: `${targetStatus}_BLOOD_REQUEST`,
      entity: 'bloodRequests',
      entityId: id,
      metadata: { previousStatus: currentStatus, status: targetStatus }
    });

    await createNotification({
      userId: current.requesterId,
      title: `Blood Request ${targetStatus}`,
      message: `Your blood request has been ${targetStatus.toLowerCase()}.`,
      type: `REQUEST_${targetStatus}`
    });
  }

  const updatedDoc = await reqRef.get();
  return formatBloodRequest(id, updatedDoc.data());
};

/**
 * Delete a blood request (only PENDING requests may be deleted; allocated/fulfilled requests must be cancelled or retained for audit)
 */
const deleteBloodRequest = async (id, requestingUser) => {
  assertDatabaseAvailable();

  const reqRef = db.collection(BLOOD_REQUESTS_COLLECTION).doc(String(id));
  const doc = await reqRef.get();

  if (!doc.exists) {
    const error = new Error(`Blood request with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const data = doc.data();
  if (
    requestingUser.role !== ROLES.ADMIN &&
    String(data.requesterId) !== String(requestingUser.id)
  ) {
    const error = new Error('You are not authorized to delete this blood request');
    error.statusCode = 403;
    throw error;
  }

  if (data.requestStatus === 'APPROVED' || data.requestStatus === 'FULFILLED') {
    const error = new Error(
      `Cannot delete a blood request in '${data.requestStatus}' state. Cancel an approved request instead.`
    );
    error.statusCode = 409;
    throw error;
  }

  await reqRef.delete();

  await recordAuditLog({
    userId: requestingUser.id,
    action: 'DELETE_BLOOD_REQUEST',
    entity: 'bloodRequests',
    entityId: String(id),
    metadata: { previousStatus: data.requestStatus }
  });

  return true;
};

module.exports = {
  ALLOWED_REQUEST_TRANSITIONS,
  createBloodRequest,
  getBloodRequests,
  getBloodRequestById,
  updateBloodRequest,
  deleteBloodRequest,
  formatBloodRequest,
  normalizeUrgency
};
