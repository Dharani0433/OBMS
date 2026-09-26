const { admin, db } = require('../config/firebase');
const { normalizeComponentType, computeInventoryStatus } = require('./inventoryService');
const { toIsoString } = require('./authService');
const { recordAuditLog } = require('./auditService');
const { createNotification } = require('./notificationService');

const BLOOD_REQUESTS_COLLECTION = 'bloodRequests';
const BLOOD_INVENTORY_COLLECTION = 'bloodInventory';
const USERS_COLLECTION = 'users';
const BLOOD_BANKS_COLLECTION = 'bloodBanks';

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
 * Format blood request document with schema fields and backward compatibility
 */
const formatBloodRequest = (docId, data, userInfo = null, bankInfo = null) => {
  const reqAt = data.requestedAt && typeof data.requestedAt.toDate === 'function' ? data.requestedAt.toDate() : (data.requestedAt ? new Date(data.requestedAt) : null);
  const appAt = data.approvedAt && typeof data.approvedAt.toDate === 'function' ? data.approvedAt.toDate() : (data.approvedAt ? new Date(data.approvedAt) : null);
  const fulAt = data.fulfilledAt && typeof data.fulfilledAt.toDate === 'function' ? data.fulfilledAt.toDate() : (data.fulfilledAt ? new Date(data.fulfilledAt) : null);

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
    urgency: urgency,
    status: status,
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

/**
 * Create a new blood request
 */
const createBloodRequest = async (requestData) => {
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
    urgency,
    requestReason,
    notes = ''
  } = requestData;

  const chosenRequesterId = String(requesterId || recipient_id || '');
  const chosenGroup = (bloodGroup || blood_group || '').toUpperCase();
  const chosenComp = normalizeComponentType(componentType || component);
  const chosenQty = Number(requiredQuantity || units_required || units || 1);
  const chosenUrgency = normalizeUrgency(urgency);
  const chosenBankId = bloodBankId || blood_bank_id || null;
  const reason = requestReason || notes || '';

  if (!chosenRequesterId || !chosenGroup) {
    const error = new Error('requesterId and bloodGroup are required');
    error.statusCode = 400;
    throw error;
  }

  if (chosenQty <= 0) {
    const error = new Error('Requested quantity must be greater than zero');
    error.statusCode = 400;
    throw error;
  }

  const now = admin.firestore.Timestamp.now();
  const reqTimestamp = required_date
    ? admin.firestore.Timestamp.fromDate(new Date(required_date))
    : now;

  const docRef = db.collection(BLOOD_REQUESTS_COLLECTION).doc();
  const requestId = docRef.id;

  const newDoc = {
    requestId,
    requesterId: chosenRequesterId,
    bloodGroup: chosenGroup,
    componentType: chosenComp,
    requiredQuantity: chosenQty,
    bloodBankId: chosenBankId ? String(chosenBankId) : null,
    urgency: chosenUrgency,
    hospital,
    location,
    requestReason: reason,
    requestStatus: 'PENDING',
    fulfilledByInventoryIds: [],
    requestedAt: reqTimestamp,
    approvedAt: null,
    fulfilledAt: null,
    createdAt: now,
    updatedAt: now
  };

  await docRef.set(newDoc);

  // Record audit log
  await recordAuditLog({
    userId: chosenRequesterId,
    action: 'CREATE_BLOOD_REQUEST',
    entity: 'bloodRequests',
    entityId: requestId,
    metadata: { bloodGroup: chosenGroup, quantity: chosenQty, urgency: chosenUrgency }
  });

  // Create notification for requester
  await createNotification({
    userId: chosenRequesterId,
    title: 'Blood Request Submitted',
    message: `Your request for ${chosenQty} unit(s) of ${chosenGroup} has been registered and is pending review.`,
    type: 'REQUEST_SUBMITTED'
  });

  return formatBloodRequest(requestId, newDoc);
};

/**
 * Get list of blood requests with filters
 */
const getBloodRequests = async (filters = {}) => {
  let queryRef = db.collection(BLOOD_REQUESTS_COLLECTION);

  if (filters.requesterId || filters.recipientId) {
    queryRef = queryRef.where('requesterId', '==', String(filters.requesterId || filters.recipientId));
  }

  if (filters.bloodGroup) {
    queryRef = queryRef.where('bloodGroup', '==', filters.bloodGroup.toUpperCase());
  }

  if (filters.bloodBankId) {
    queryRef = queryRef.where('bloodBankId', '==', String(filters.bloodBankId));
  }

  const snapshot = await queryRef.get();

  const userIds = new Set();
  const bankIds = new Set();

  snapshot.docs.forEach(doc => {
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

  let list = [];
  snapshot.forEach(doc => {
    const data = doc.data();
    const formatted = formatBloodRequest(doc.id, data, usersMap[data.requesterId], banksMap[data.bloodBankId]);

    if (filters.status) {
      if (formatted.requestStatus.toUpperCase() !== String(filters.status).toUpperCase()) return;
    }

    if (filters.urgency) {
      const normFilterUrg = normalizeUrgency(filters.urgency);
      if (formatted.urgency.toUpperCase() !== normFilterUrg) return;
    }

    list.push(formatted);
  });

  // Sort by urgency priority (CRITICAL > HIGH > MEDIUM > LOW) then requestedAt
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

/**
 * Get a blood request by ID
 */
const getBloodRequestById = async (id) => {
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
 * Update request status with business logic:
 * When approving/fulfilling:
 * 1. Query matching available, non-expired inventory
 * 2. Validate total available units >= required
 * 3. Use Firestore transaction to atomically deduct units using FEFO (First Expiring, First Out)
 * 4. Update request status to APPROVED / FULFILLED and record fulfilledByInventoryIds
 * 5. Record audit log and create notification
 */
const updateBloodRequest = async (id, updateData, actingUser = { id: 'SYSTEM', role: 'ADMIN' }) => {
  const reqRef = db.collection(BLOOD_REQUESTS_COLLECTION).doc(String(id));
  const doc = await reqRef.get();

  if (!doc.exists) {
    const error = new Error(`Blood request with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const current = doc.data();
  const targetStatus = (updateData.requestStatus || updateData.status || current.requestStatus || 'PENDING').toUpperCase();
  const isApproving = (targetStatus === 'APPROVED' || targetStatus === 'FULFILLED') &&
                      current.requestStatus !== 'APPROVED' && current.requestStatus !== 'FULFILLED';

  if (isApproving) {
    // Perform atomic transaction
    return await db.runTransaction(async (transaction) => {
      const freshReqDoc = await transaction.get(reqRef);
      if (!freshReqDoc.exists) {
        const error = new Error(`Blood request with ID ${id} not found`);
        error.statusCode = 404;
        throw error;
      }

      const reqData = freshReqDoc.data();
      const requiredQty = Number(reqData.requiredQuantity || 1);
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      // Query candidate inventory matching blood group and component
      let invQuery = db.collection(BLOOD_INVENTORY_COLLECTION)
        .where('bloodGroup', '==', reqData.bloodGroup)
        .where('componentType', '==', reqData.componentType)
        .where('status', '==', 'AVAILABLE');

      if (reqData.bloodBankId) {
        invQuery = invQuery.where('bloodBankId', '==', reqData.bloodBankId);
      }

      const invSnapshot = await invQuery.get();

      // Read matching inventory documents within transaction
      const validInventoryDocs = [];
      let totalAvailable = 0;

      for (const invDoc of invSnapshot.docs) {
        const freshInvDoc = await transaction.get(invDoc.ref);
        if (!freshInvDoc.exists) continue;

        const data = freshInvDoc.data();
        const expiryDate = data.expiryDate && typeof data.expiryDate.toDate === 'function'
          ? data.expiryDate.toDate()
          : (data.expiryDate ? new Date(data.expiryDate) : null);

        // Check if unexpired and has positive quantity
        if (expiryDate && expiryDate >= today && data.status === 'AVAILABLE' && Number(data.quantity) > 0) {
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

      // Check sufficient inventory
      if (totalAvailable < requiredQty) {
        const error = new Error(
          `Insufficient blood inventory. Requested: ${requiredQty} units of ${reqData.bloodGroup} (${reqData.componentType}), but only ${totalAvailable} units available.`
        );
        error.statusCode = 409;
        throw error;
      }

      // Sort by First Expiring, First Out (FEFO)
      validInventoryDocs.sort((a, b) => a.expiryDate - b.expiryDate);

      let remainingToDeduct = requiredQty;
      const fulfilledInventoryIds = [];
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
        remainingToDeduct -= deduct;
      }

      // Update blood request status
      const requestUpdates = {
        requestStatus: targetStatus,
        fulfilledByInventoryIds: fulfilledInventoryIds,
        approvedAt: reqData.approvedAt || now,
        fulfilledAt: targetStatus === 'FULFILLED' ? now : reqData.fulfilledAt,
        updatedAt: now
      };

      if (updateData.requestReason || updateData.notes) {
        requestUpdates.requestReason = updateData.requestReason || updateData.notes;
      }

      transaction.update(reqRef, requestUpdates);

      return formatBloodRequest(id, { ...reqData, ...requestUpdates });
    }).then(async (result) => {
      // Post-transaction notifications and audit log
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
    });
  }

  // Non-allocation updates (e.g. rejection, cancellation, note update)
  const now = admin.firestore.Timestamp.now();
  const updates = {
    updatedAt: now
  };

  if (targetStatus) updates.requestStatus = targetStatus;
  if (updateData.requiredQuantity || updateData.units_required) {
    updates.requiredQuantity = Number(updateData.requiredQuantity || updateData.units_required);
  }
  if (updateData.urgency) updates.urgency = normalizeUrgency(updateData.urgency);
  if (updateData.requestReason || updateData.notes) {
    updates.requestReason = updateData.requestReason || updateData.notes;
  }

  await reqRef.update(updates);

  if (targetStatus === 'REJECTED' || targetStatus === 'CANCELLED') {
    await recordAuditLog({
      userId: actingUser.id,
      action: `${targetStatus}_BLOOD_REQUEST`,
      entity: 'bloodRequests',
      entityId: id,
      metadata: { status: targetStatus }
    });

    await createNotification({
      userId: current.requesterId,
      title: `Blood Request ${targetStatus}`,
      message: `Your blood request has been ${targetStatus.toLowerCase()}. ${updateData.notes || updateData.requestReason || ''}`,
      type: `REQUEST_${targetStatus}`
    });
  }

  const updatedDoc = await reqRef.get();
  return formatBloodRequest(id, updatedDoc.data());
};

/**
 * Delete a blood request
 */
const deleteBloodRequest = async (id, requestingUser) => {
  const reqRef = db.collection(BLOOD_REQUESTS_COLLECTION).doc(String(id));
  const doc = await reqRef.get();

  if (!doc.exists) {
    const error = new Error(`Blood request with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const data = doc.data();
  if (requestingUser.role !== 'ADMIN' && String(data.requesterId) !== String(requestingUser.id)) {
    const error = new Error('You are not authorized to delete this blood request');
    error.statusCode = 403;
    throw error;
  }

  await reqRef.delete();
  return true;
};

module.exports = {
  createBloodRequest,
  getBloodRequests,
  getBloodRequestById,
  updateBloodRequest,
  deleteBloodRequest,
  formatBloodRequest
};
