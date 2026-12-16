const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { normalizeComponentType, computeInventoryStatus } = require('./inventoryService');
const { toIsoString } = require('./authService');
const { recordAuditLog } = require('./auditService');
const { createNotification } = require('./notificationService');
const { isAuthorizedForBloodBank, ROLES, isPublicRole } = require('../middleware/roleMiddleware');
const { isEligibleOperationalBank } = require('../utils/facilityUtils');

const BLOOD_REQUESTS_COLLECTION = 'bloodRequests';
const BLOOD_REQUEST_MESSAGES_COLLECTION = 'bloodRequestMessages';
const BLOOD_ISSUANCES_COLLECTION = 'bloodIssuances';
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

  const defaultCoordStatus =
    status === 'FULFILLED'
      ? 'FULFILLED'
      : status === 'APPROVED'
      ? 'ALLOCATED'
      : status === 'REJECTED'
      ? 'REJECTED'
      : status === 'CANCELLED'
      ? 'CANCELLED'
      : 'SUBMITTED';

  return {
    id: docId,
    requestId: docId,
    requesterId: data.requesterId,
    requesterOrgId: data.requesterOrgId || null,
    requesterOrgName: data.requesterOrgName || null,
    requesterRole: data.requesterRole || null,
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
    coordinationStatus: data.coordinationStatus || defaultCoordStatus,
    acknowledgedAt: toIsoString(data.acknowledgedAt),
    acknowledgedBy: data.acknowledgedBy || null,
    acknowledgedByName: data.acknowledgedByName || null,
    responseSummary: data.responseSummary || '',
    rejectionReason: data.rejectionReason || '',
    referralHistory: Array.isArray(data.referralHistory) ? data.referralHistory : [],
    hospitalReceiptConfirmedAt: toIsoString(data.hospitalReceiptConfirmedAt),
    hospitalReceiptNote: data.hospitalReceiptNote || '',
    hospitalReceiptQuantity: data.hospitalReceiptQuantity !== undefined ? Number(data.hospitalReceiptQuantity) : null,
    hospitalReceiptDiscrepancyNote: data.hospitalReceiptDiscrepancyNote || '',
    issuanceId: data.issuanceId || null,
    issuedTo: data.issuedTo || null,
    crossMatchRef: data.crossMatchRef || null,
    courierName: data.courierName || null,
    lastResponseAt: toIsoString(data.lastResponseAt),
    requestReason: data.requestReason || data.notes || '',
    notes: data.requestReason || data.notes || '',
    hospital: data.hospital || '',
    location: data.location || '',
    fulfilledByInventoryIds: data.fulfilledByInventoryIds || [],
    requestedAt: reqAt ? reqAt.toISOString() : null,
    required_date: reqAt ? reqAt.toISOString().split('T')[0] : null,
    approvedAt: appAt ? appAt.toISOString() : null,
    fulfilledAt: fulAt ? fulAt.toISOString() : null,
    recipient_name: userInfo ? userInfo.name : data.patientName || null,
    recipient_email: userInfo ? userInfo.email : null,
    recipient_phone: userInfo ? userInfo.phone : null,
    bloodBankName: bankInfo ? bankInfo.name : data.assignedBloodBankName || null,
    blood_bank_name: bankInfo ? bankInfo.name : data.assignedBloodBankName || null,
    bloodBankCity: bankInfo ? bankInfo.city : null,
    bloodBankPhone: bankInfo ? (bankInfo.contactNumber || bankInfo.phone || null) : null,
    bloodBankEmail: bankInfo ? bankInfo.email || null : null,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt)
  };
};

const createBloodRequest = async (requestData) => {
  assertDatabaseAvailable();

  const {
    requesterId,
    requesterOrgId = null,
    requesterOrgName = null,
    requesterRole = null,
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
    requesterOrgId: requesterOrgId ? String(requesterOrgId) : null,
    requesterOrgName: requesterOrgName ? String(requesterOrgName) : null,
    requesterRole: requesterRole ? String(requesterRole).toUpperCase() : null,
    bloodGroup: chosenGroup,
    componentType: chosenComp,
    requiredQuantity: chosenQty,
    bloodBankId: chosenBankId,
    assignedBloodBankName: bankInfo ? bankInfo.name || null : null,
    urgency: chosenUrgency,
    hospital: String(hospital).trim(),
    location: String(location).trim(),
    requestReason: String(reason).trim(),
    requestStatus: 'PENDING',
    coordinationStatus: 'SUBMITTED',
    acknowledgedAt: null,
    acknowledgedBy: null,
    acknowledgedByName: null,
    responseSummary: '',
    rejectionReason: '',
    referralHistory: [],
    lastResponseAt: null,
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

  if (filters.requesterOrgId) {
    queryRef = queryRef.where('requesterOrgId', '==', String(filters.requesterOrgId));
  } else if (filters.requesterId || filters.recipientId) {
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
  const docMap = new Map();
  snapshot.docs.forEach((d) => docMap.set(d.id, d));

  // For Hospital organization members, also include any requests individually owned by requesterId before orgId linkage
  if (filters.requesterOrgId && filters.requesterId) {
    const legacySnap = await db
      .collection(BLOOD_REQUESTS_COLLECTION)
      .where('requesterId', '==', String(filters.requesterId))
      .get();
    legacySnap.docs.forEach((d) => {
      if (!docMap.has(d.id)) docMap.set(d.id, d);
    });
  }

  const userIds = new Set();
  const bankIds = new Set();

  docMap.forEach((doc) => {
    const data = doc.data();
    if (data.requesterId) userIds.add(data.requesterId);
    if (data.bloodBankId) bankIds.add(data.bloodBankId);
  });

  const usersMap = {};
  const banksMap = {};
  await Promise.all([
    Promise.all(
      Array.from(userIds).map(async (uId) => {
        try {
          const uDoc = await db.collection(USERS_COLLECTION).doc(uId).get();
          if (uDoc.exists) usersMap[uId] = uDoc.data();
        } catch (_) {}
      })
    ),
    Promise.all(
      Array.from(bankIds).map(async (bId) => {
        try {
          const bDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(bId).get();
          if (bDoc.exists) banksMap[bId] = bDoc.data();
        } catch (_) {}
      })
    )
  ]);

  const list = [];
  docMap.forEach((doc) => {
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
  const [uDoc, bDoc] = await Promise.all([
    data.requesterId ? db.collection(USERS_COLLECTION).doc(data.requesterId).get() : Promise.resolve(null),
    data.bloodBankId ? db.collection(BLOOD_BANKS_COLLECTION).doc(data.bloodBankId).get() : Promise.resolve(null)
  ]);
  const userInfo = uDoc && uDoc.exists ? uDoc.data() : null;
  const bankInfo = bDoc && bDoc.exists ? bDoc.data() : null;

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
    isPublicRole(actingUser.role) || actingUser.role === ROLES.HOSPITAL;

  // Ownership check for RECIPIENT / HOSPITAL (hospital requisitions remain strictly scoped to the hospital org)
  if (isRequesterRole) {
    const isPersonal = !current.requesterOrgId;
    const ownsUser = isPersonal && String(current.requesterId) === String(actingUser.id);
    const ownsOrg =
      actingUser.role === ROLES.HOSPITAL &&
      actingUser.organizationId &&
      String(current.requesterOrgId || '') === String(actingUser.organizationId);
    if (!ownsUser && !ownsOrg) {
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
        coordinationStatus: targetStatus === 'FULFILLED' ? 'FULFILLED' : 'ALLOCATED',
        fulfilledByInventoryIds: fulfilledInventoryIds,
        allocatedBatches,
        approvedAt: reqData.approvedAt || now,
        fulfilledAt: targetStatus === 'FULFILLED' ? now : reqData.fulfilledAt,
        lastResponseAt: now,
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
        coordinationStatus: 'CANCELLED',
        allocatedBatches: [],
        lastResponseAt: now,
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
  if (updateData.rejectionReason !== undefined) {
    updates.rejectionReason = String(updateData.rejectionReason).trim();
  }
  if (targetStatus === 'REJECTED') {
    updates.coordinationStatus = 'REJECTED';
    if (!updates.rejectionReason && updateData.notes) {
      updates.rejectionReason = String(updateData.notes).trim();
    }
    updates.responseSummary = updates.rejectionReason || 'Rejected during facility review.';
    updates.lastResponseAt = now;
  } else if (targetStatus === 'FULFILLED') {
    updates.coordinationStatus = 'FULFILLED';
    updates.lastResponseAt = now;
  } else if (targetStatus === 'CANCELLED') {
    updates.coordinationStatus = 'CANCELLED';
    updates.lastResponseAt = now;
  }

  await reqRef.update(updates);

  if (targetStatus !== currentStatus) {
    await recordAuditLog({
      userId: actingUser.id,
      action: `${targetStatus}_BLOOD_REQUEST`,
      entity: 'bloodRequests',
      entityId: id,
      metadata: { previousStatus: currentStatus, status: targetStatus, reason: updates.rejectionReason || null }
    });

    await createNotification({
      userId: current.requesterId,
      title: `Blood Request ${targetStatus}`,
      message: updates.rejectionReason
        ? `Your blood request was ${targetStatus.toLowerCase()}: ${updates.rejectionReason}`
        : `Your blood request has been ${targetStatus.toLowerCase()}.`,
      type: `REQUEST_${targetStatus}`
    });
  }

  const updatedDoc = await reqRef.get();
  return formatBloodRequest(id, updatedDoc.data());
};

/**
 * Helper verifying whether an acting user may inspect or post messages on a blood request.
 */
const assertCanCoordinateRequest = (reqData, actingUser) => {
  if (!actingUser) {
    const err = new Error('Authentication required');
    err.statusCode = 401;
    throw err;
  }
  const role = String(actingUser.role || '').toUpperCase();
  if (role === ROLES.ADMIN) return true;
  if (role === ROLES.STAFF || role === ROLES.BLOOD_BANK) {
    if (!isAuthorizedForBloodBank(actingUser, reqData.bloodBankId)) {
      const err = new Error('Access denied. You cannot coordinate requests belonging to another blood bank.');
      err.statusCode = 403;
      throw err;
    }
    return true;
  }
  const isPersonalReq = !reqData.requesterOrgId;
  const ownsUser = isPersonalReq && String(reqData.requesterId || '') === String(actingUser.id);
  const ownsOrg =
    role === ROLES.HOSPITAL &&
    actingUser.organizationId &&
    String(reqData.requesterOrgId || '') === String(actingUser.organizationId);
  if (!ownsUser && !ownsOrg) {
    const err = new Error('You are not authorized to access this blood request.');
    err.statusCode = 403;
    throw err;
  }
  return true;
};

/**
 * Compute real-time eligible, unexpired, cleared stock for a specific blood request across verified banks.
 */
const computeRequestAvailabilitySnapshot = async (reqData) => {
  const targetGroup = String(reqData.bloodGroup || '').toUpperCase();
  const targetComp = normalizeComponentType(reqData.componentType || 'Whole Blood');
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const [banksSnap, invSnap] = await Promise.all([
    db.collection(BLOOD_BANKS_COLLECTION).get(),
    db
      .collection(BLOOD_INVENTORY_COLLECTION)
      .where('bloodGroup', '==', targetGroup)
      .where('status', '==', 'AVAILABLE')
      .get()
  ]);

  const eligibleBanks = new Map();
  banksSnap.forEach((doc) => {
    const b = doc.data();
    if (isEligibleOperationalBank(doc.id, b)) {
      eligibleBanks.set(doc.id, {
        bankId: doc.id,
        name: b.name || doc.id,
        city: b.city || (b.address && b.address.city) || '',
        phone: b.contactNumber || b.phone || '',
        email: b.email || '',
        operatingHours: b.operatingHours || null,
        availableUnits: 0
      });
    }
  });

  invSnap.forEach((doc) => {
    const inv = doc.data();
    if (inv.screeningStatus !== 'CLEARED') return;
    if (normalizeComponentType(inv.componentType) !== targetComp) return;
    if (!eligibleBanks.has(inv.bloodBankId)) return;
    const exp =
      inv.expiryDate && typeof inv.expiryDate.toDate === 'function'
        ? inv.expiryDate.toDate()
        : inv.expiryDate
        ? new Date(inv.expiryDate)
        : null;
    if (exp && exp < today) return;
    const bankEntry = eligibleBanks.get(inv.bloodBankId);
    bankEntry.availableUnits += Number(inv.quantity) || 0;
  });

  const alternativesFromVerifiedBanks = Array.from(eligibleBanks.values())
    .filter((b) => b.availableUnits > 0)
    .sort((a, b) => b.availableUnits - a.availableUnits);

  const eligibleUnitsTotal = alternativesFromVerifiedBanks.reduce((sum, b) => sum + b.availableUnits, 0);
  const eligibleUnitsHere = reqData.bloodBankId
    ? (eligibleBanks.get(reqData.bloodBankId)?.availableUnits || 0)
    : eligibleUnitsTotal;

  return {
    requiredQuantity: Number(reqData.requiredQuantity || 1),
    eligibleUnitsHere,
    eligibleUnitsTotal,
    hasEnoughAtAssignedBank: eligibleUnitsHere >= Number(reqData.requiredQuantity || 1),
    alternativesFromVerifiedBanks
  };
};

const addRequestMessageRecord = async ({
  requestId,
  senderUser,
  messageType = 'COMMENT',
  bodyText,
  suggestedFacilityIds = []
}) => {
  const msgRef = db.collection(BLOOD_REQUEST_MESSAGES_COLLECTION).doc();
  const now = admin.firestore.Timestamp.now();
  const msgDoc = {
    messageId: msgRef.id,
    requestId: String(requestId),
    senderId: String(senderUser.id),
    senderName: senderUser.name || senderUser.email || 'OBMS User',
    senderRole: String(senderUser.role || 'USER').toUpperCase(),
    organizationId: senderUser.organizationId || senderUser.bloodBankId || null,
    organizationName: senderUser.organizationName || null,
    messageType: String(messageType).toUpperCase(),
    body: String(bodyText || '').trim(),
    suggestedFacilityIds: Array.isArray(suggestedFacilityIds) ? suggestedFacilityIds : [],
    createdAt: now
  };
  await msgRef.set(msgDoc);
  return {
    id: msgRef.id,
    ...msgDoc,
    createdAt: now.toDate().toISOString()
  };
};

const getBloodRequestDetails = async (id, actingUser) => {
  assertDatabaseAvailable();
  const reqDoc = await db.collection(BLOOD_REQUESTS_COLLECTION).doc(String(id)).get();
  if (!reqDoc.exists) {
    const error = new Error(`Blood request with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const reqData = reqDoc.data();
  assertCanCoordinateRequest(reqData, actingUser);

  const [uDoc, bDoc, msgSnap] = await Promise.all([
    reqData.requesterId ? db.collection(USERS_COLLECTION).doc(reqData.requesterId).get() : Promise.resolve(null),
    reqData.bloodBankId ? db.collection(BLOOD_BANKS_COLLECTION).doc(reqData.bloodBankId).get() : Promise.resolve(null),
    db.collection(BLOOD_REQUEST_MESSAGES_COLLECTION).where('requestId', '==', String(id)).get()
  ]);
  const userInfo = uDoc && uDoc.exists ? uDoc.data() : null;
  const bankInfo = bDoc && bDoc.exists ? bDoc.data() : null;

  const formatted = formatBloodRequest(reqDoc.id, reqData, userInfo, bankInfo);
  const availability = await computeRequestAvailabilitySnapshot(formatted);
  const messages = [];
  msgSnap.forEach((doc) => {
    const m = doc.data();
    messages.push({
      id: doc.id,
      messageId: doc.id,
      requestId: m.requestId,
      senderId: m.senderId,
      senderName: m.senderName,
      senderRole: m.senderRole,
      organizationName: m.organizationName || null,
      messageType: m.messageType || 'COMMENT',
      body: m.body || '',
      suggestedFacilityIds: Array.isArray(m.suggestedFacilityIds) ? m.suggestedFacilityIds : [],
      createdAt: toIsoString(m.createdAt)
    });
  });
  messages.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));

  const timeline = [
    { step: 'SUBMITTED', label: 'Request Submitted', at: formatted.requestedAt || formatted.createdAt, reached: true },
    {
      step: 'ACKNOWLEDGED',
      label: formatted.coordinationStatus === 'REFERRED' ? 'Referred / Assigned' : 'Acknowledged / Reviewed',
      at: formatted.acknowledgedAt || formatted.lastResponseAt,
      reached: Boolean(formatted.acknowledgedAt || formatted.coordinationStatus !== 'SUBMITTED')
    },
    {
      step: 'ALLOCATED',
      label: formatted.requestStatus === 'REJECTED' ? 'Rejected' : formatted.requestStatus === 'CANCELLED' ? 'Cancelled' : 'Stock Approved',
      at: formatted.approvedAt,
      reached: ['APPROVED', 'FULFILLED', 'REJECTED', 'CANCELLED'].includes(formatted.requestStatus)
    },
    {
      step: 'FULFILLED',
      label: 'Fulfilled',
      at: formatted.fulfilledAt,
      reached: formatted.requestStatus === 'FULFILLED'
    }
  ];

  const facilityContact = bankInfo
    ? {
        bankId: formatted.bloodBankId,
        name: bankInfo.name || null,
        city: bankInfo.city || bankInfo.address?.city || '',
        phone: bankInfo.contactNumber || bankInfo.phone || '',
        email: bankInfo.email || '',
        operatingHours: bankInfo.operatingHours || null
      }
    : null;

  return {
    request: formatted,
    inventoryAvailability: availability,
    messages,
    timeline,
    facilityContact
  };
};

const respondToBloodRequest = async (id, { action, message = '', referToBankId = null, assignedBankId = null }, actingUser) => {
  assertDatabaseAvailable();
  const reqRef = db.collection(BLOOD_REQUESTS_COLLECTION).doc(String(id));
  const reqDoc = await reqRef.get();
  if (!reqDoc.exists) {
    const error = new Error(`Blood request with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const reqData = reqDoc.data();
  assertCanCoordinateRequest(reqData, actingUser);

  const normalizedAction = String(action || '').trim().toUpperCase();
  const targetBankId = referToBankId || assignedBankId || null;
  const now = admin.firestore.Timestamp.now();
  const updates = {
    updatedAt: now,
    lastResponseAt: now
  };

  let msgType = normalizedAction;
  let bodyText = String(message || '').trim();
  let suggestedIds = [];

  if (normalizedAction === 'ACKNOWLEDGE') {
    updates.coordinationStatus = 'ACKNOWLEDGED';
    if (!reqData.acknowledgedAt) {
      updates.acknowledgedAt = now;
      updates.acknowledgedBy = String(actingUser.id);
      updates.acknowledgedByName = actingUser.name || actingUser.role;
    }
    if (!bodyText) bodyText = 'Requisition acknowledged and under review by OBMS facility coordination team.';
    updates.responseSummary = bodyText;
  } else if (normalizedAction === 'WAITING_FOR_STOCK') {
    updates.coordinationStatus = 'WAITING_FOR_STOCK';
    if (!reqData.acknowledgedAt) {
      updates.acknowledgedAt = now;
      updates.acknowledgedBy = String(actingUser.id);
      updates.acknowledgedByName = actingUser.name || actingUser.role;
    }
    const avail = await computeRequestAvailabilitySnapshot(formatBloodRequest(id, reqData));
    suggestedIds = avail.alternativesFromVerifiedBanks.map((b) => b.bankId);
    if (!bodyText) {
      bodyText = `Requested ${reqData.bloodGroup} (${reqData.componentType}) stock is currently unavailable at the assigned bank. Marked as waiting for stock.`;
    }
    updates.responseSummary = bodyText;
  } else if (normalizedAction === 'REFER') {
    if (!targetBankId) {
      const err = new Error('referToBankId is required when referring or reassigning a blood request.');
      err.statusCode = 400;
      throw err;
    }
    const targetBankDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(String(targetBankId)).get();
    if (!targetBankDoc.exists || !isEligibleOperationalBank(targetBankDoc.id, targetBankDoc.data())) {
      const err = new Error('Target referral blood bank is not verified or eligible for operations.');
      err.statusCode = 400;
      throw err;
    }
    const targetBank = targetBankDoc.data();
    const referralEntry = {
      fromBankId: reqData.bloodBankId || null,
      toBankId: targetBankDoc.id,
      toBankName: targetBank.name || targetBankDoc.id,
      reason: bodyText || 'Referred to verified blood bank with matching availability.',
      actorId: String(actingUser.id),
      timestamp: now.toDate().toISOString()
    };
    updates.bloodBankId = targetBankDoc.id;
    updates.assignedBloodBankName = targetBank.name || targetBankDoc.id;
    updates.coordinationStatus = 'REFERRED';
    updates.referralHistory = [...(Array.isArray(reqData.referralHistory) ? reqData.referralHistory : []), referralEntry];
    if (!reqData.acknowledgedAt) {
      updates.acknowledgedAt = now;
      updates.acknowledgedBy = String(actingUser.id);
      updates.acknowledgedByName = actingUser.name || actingUser.role;
    }
    if (!bodyText) {
      bodyText = `Request referred to verified blood bank: ${targetBank.name} (${targetBank.city || ''}). Contact: ${targetBank.contactNumber || targetBank.phone || 'See directory'}.`;
    }
    updates.responseSummary = bodyText;
    suggestedIds = [targetBankDoc.id];
  } else if (normalizedAction === 'READY_FOR_COLLECTION') {
    updates.coordinationStatus = 'READY_FOR_COLLECTION';
    if (!bodyText) bodyText = 'Prepared units are coordinated for collection / transfer verification with the blood bank.';
    updates.responseSummary = bodyText;
  } else if (normalizedAction === 'REQUEST_INFO') {
    updates.coordinationStatus = 'INFO_REQUESTED';
    if (!reqData.acknowledgedAt) {
      updates.acknowledgedAt = now;
      updates.acknowledgedBy = String(actingUser.id);
      updates.acknowledgedByName = actingUser.name || actingUser.role;
    }
    if (!bodyText) {
      const err = new Error('Please specify what additional clinical or coordination details are required.');
      err.statusCode = 400;
      throw err;
    }
    updates.responseSummary = bodyText;
  } else {
    msgType = 'NOTE';
    if (!bodyText) {
      const err = new Error('Message text is required.');
      err.statusCode = 400;
      throw err;
    }
    updates.responseSummary = bodyText;
  }

  await reqRef.update(updates);

  const savedMessage = await addRequestMessageRecord({
    requestId: id,
    senderUser: actingUser,
    messageType: msgType,
    bodyText,
    suggestedFacilityIds: suggestedIds
  });

  await recordAuditLog({
    userId: actingUser.id,
    action: normalizedAction === 'REFER' ? 'REFER_BLOOD_REQUEST' : 'RESPOND_BLOOD_REQUEST',
    entity: BLOOD_REQUESTS_COLLECTION,
    entityId: String(id),
    metadata: { action: normalizedAction, referToBankId: targetBankId }
  });

  await createNotification({
    userId: reqData.requesterId,
    title:
      normalizedAction === 'REFER'
        ? 'Blood Request Referred to Verified Facility'
        : normalizedAction === 'WAITING_FOR_STOCK'
        ? 'Blood Request Update: Waiting for Stock'
        : normalizedAction === 'REQUEST_INFO'
        ? 'Additional Information Requested for Blood Request'
        : 'Blood Request Response Received',
    message: bodyText,
    type: `REQUEST_${msgType}`
  });

  return await getBloodRequestDetails(id, actingUser);
};

const postBloodRequestMessage = async (id, { message, messageType = 'COMMENT' }, actingUser) => {
  assertDatabaseAvailable();
  const reqDoc = await db.collection(BLOOD_REQUESTS_COLLECTION).doc(String(id)).get();
  if (!reqDoc.exists) {
    const err = new Error(`Blood request with ID ${id} not found`);
    err.statusCode = 404;
    throw err;
  }
  const reqData = reqDoc.data();
  assertCanCoordinateRequest(reqData, actingUser);

  const savedMessage = await addRequestMessageRecord({
    requestId: id,
    senderUser: actingUser,
    messageType: messageType || 'COMMENT',
    bodyText: message
  });

  const reqUpdate = {
    lastResponseAt: admin.firestore.Timestamp.now(),
    updatedAt: admin.firestore.Timestamp.now()
  };
  if (
    String(reqData.requesterId) === String(actingUser.id) &&
    String(reqData.coordinationStatus || '').toUpperCase() === 'INFO_REQUESTED'
  ) {
    reqUpdate.coordinationStatus = 'INFO_PROVIDED';
  }
  await reqDoc.ref.update(reqUpdate);

  await recordAuditLog({
    userId: actingUser.id,
    action: 'POST_REQUEST_MESSAGE',
    entity: BLOOD_REQUEST_MESSAGES_COLLECTION,
    entityId: savedMessage.id,
    metadata: { requestId: String(id) }
  });

  // Notify counterparty cleanly
  if (String(reqData.requesterId) !== String(actingUser.id)) {
    await createNotification({
      userId: reqData.requesterId,
      title: 'New Message on Your Blood Request',
      message: `${actingUser.name || actingUser.role}: ${String(message).slice(0, 140)}`,
      type: 'REQUEST_MESSAGE'
    });
  } else if (reqData.bloodBankId) {
    const bankStaffSnap = await db.collection(USERS_COLLECTION).where('bloodBankId', '==', String(reqData.bloodBankId)).get();
    await Promise.allSettled(
      bankStaffSnap.docs
        .filter((stDoc) => stDoc.data().isActive !== false && stDoc.id !== actingUser.id)
        .map((stDoc) =>
          createNotification({
            userId: stDoc.id,
            title: 'Requester Update on Blood Request',
            message: `Request ${id}: ${String(message).slice(0, 140)}`,
            type: 'REQUEST_MESSAGE'
          })
        )
    );
  }

  return savedMessage;
};

const confirmHospitalReceipt = async (id, { note = '', receivedQuantity = null, discrepancyNote = '' }, actingUser) => {
  assertDatabaseAvailable();
  const reqRef = db.collection(BLOOD_REQUESTS_COLLECTION).doc(String(id));
  const reqDoc = await reqRef.get();
  if (!reqDoc.exists) {
    const err = new Error(`Blood request with ID ${id} not found`);
    err.statusCode = 404;
    throw err;
  }

  const reqData = reqDoc.data();
  assertCanCoordinateRequest(reqData, actingUser);

  const st = String(reqData.requestStatus || reqData.status || '').toUpperCase();
  if (!['APPROVED', 'FULFILLED'].includes(st)) {
    const err = new Error('Receipt confirmation is available only after units have been approved or fulfilled.');
    err.statusCode = 409;
    throw err;
  }

  if (reqData.hospitalReceiptConfirmedAt) {
    const err = new Error('Receipt confirmation has already been recorded for this request.');
    err.statusCode = 409;
    throw err;
  }

  const now = admin.firestore.Timestamp.now();
  const qty = receivedQuantity !== null && receivedQuantity !== undefined ? Number(receivedQuantity) : Number(reqData.requiredQuantity || 1);
  const cleanDiscrepancy = String(discrepancyNote || '').trim();
  const receiptNote = String(note || 'Hospital confirmed physical receipt of allocated blood units.').trim();
  const fullNote = cleanDiscrepancy ? `${receiptNote} (Discrepancy noted: ${cleanDiscrepancy})` : receiptNote;

  await reqRef.update({
    hospitalReceiptConfirmedAt: now,
    hospitalReceiptConfirmedBy: String(actingUser.id),
    hospitalReceiptQuantity: qty,
    hospitalReceiptDiscrepancyNote: cleanDiscrepancy,
    hospitalReceiptNote: fullNote,
    updatedAt: now
  });

  await addRequestMessageRecord({
    requestId: id,
    senderUser: actingUser,
    messageType: 'RECEIPT_CONFIRMED',
    bodyText: fullNote
  });

  await recordAuditLog({
    userId: actingUser.id,
    action: 'CONFIRM_HOSPITAL_RECEIPT',
    entity: BLOOD_REQUESTS_COLLECTION,
    entityId: String(id),
    metadata: { note: fullNote, receivedQuantity: qty, hasDiscrepancy: Boolean(cleanDiscrepancy) }
  });

  if (reqData.bloodBankId) {
    const bankStaffSnap = await db.collection(USERS_COLLECTION).where('bloodBankId', '==', String(reqData.bloodBankId)).get();
    await Promise.allSettled(
      bankStaffSnap.docs
        .filter((stDoc) => stDoc.data().isActive !== false && stDoc.id !== actingUser.id)
        .map((stDoc) =>
          createNotification({
            userId: stDoc.id,
            title: cleanDiscrepancy ? 'Hospital Receipt Discrepancy Reported' : 'Hospital Confirmed Unit Receipt',
            message: `Request ${id}: ${qty} unit(s) receipt confirmed.${cleanDiscrepancy ? ' Discrepancy: ' + cleanDiscrepancy : ''}`,
            type: 'HOSPITAL_RECEIPT_CONFIRMED'
          })
        )
    );
  }

  return await getBloodRequestDetails(id, actingUser);
};

const issueBloodRequest = async (id, { issuedTo = '', crossMatchRef = '', courierName = '', notes = '' }, actingUser) => {
  assertDatabaseAvailable();
  if (!actingUser || ![ROLES.ADMIN, ROLES.STAFF, ROLES.BLOOD_BANK].includes(String(actingUser.role || '').toUpperCase())) {
    const err = new Error('Only authorized blood bank operators or administrators may record blood issuance.');
    err.statusCode = 403;
    throw err;
  }

  const reqRef = db.collection(BLOOD_REQUESTS_COLLECTION).doc(String(id));
  const issuanceRef = db.collection(BLOOD_ISSUANCES_COLLECTION).doc();

  const txResult = await db.runTransaction(async (transaction) => {
    const reqSnap = await transaction.get(reqRef);
    if (!reqSnap.exists) {
      const err = new Error(`Blood request with ID ${id} not found`);
      err.statusCode = 404;
      throw err;
    }

    const reqData = reqSnap.data();
    assertCanCoordinateRequest(reqData, actingUser);

    const st = String(reqData.requestStatus || reqData.status || '').toUpperCase();
    if (st === 'FULFILLED') {
      const err = new Error('Blood units have already been issued for this request.');
      err.statusCode = 409;
      throw err;
    }
    if (st !== 'APPROVED') {
      const err = new Error(`Cannot record issuance when request is '${st}'. Request must have allocated stock (APPROVED) first.`);
      err.statusCode = 409;
      throw err;
    }

    const now = admin.firestore.Timestamp.now();
    const cleanIssuedTo = String(issuedTo || reqData.hospital || reqData.requesterOrgName || 'Authorized Collector').trim();
    const cleanCrossMatchRef = String(crossMatchRef || '').trim();
    const cleanCourierName = String(courierName || '').trim();
    const cleanNotes = String(notes || '').trim();
    const summaryText = `Units issued to ${cleanIssuedTo}${cleanCrossMatchRef ? ` (Cross-match ref: ${cleanCrossMatchRef})` : ''}.${cleanNotes ? ` ${cleanNotes}` : ''}`;

    const issuanceDoc = {
      issuanceId: issuanceRef.id,
      requestId: String(id),
      bloodBankId: reqData.bloodBankId || null,
      requesterId: reqData.requesterId || null,
      requesterOrgId: reqData.requesterOrgId || null,
      bloodGroup: reqData.bloodGroup,
      componentType: reqData.componentType,
      requiredQuantity: Number(reqData.requiredQuantity || 1),
      allocatedBatches: Array.isArray(reqData.allocatedBatches) ? reqData.allocatedBatches : [],
      issuedTo: cleanIssuedTo,
      crossMatchRef: cleanCrossMatchRef || null,
      courierName: cleanCourierName || null,
      notes: cleanNotes || null,
      issuedBy: String(actingUser.id),
      issuedByName: actingUser.name || actingUser.role || 'Staff',
      issuedAt: now,
      createdAt: now
    };

    transaction.set(issuanceRef, issuanceDoc);
    transaction.update(reqRef, {
      requestStatus: 'FULFILLED',
      coordinationStatus: 'FULFILLED',
      fulfilledAt: reqData.fulfilledAt || now,
      fulfilledBy: String(actingUser.id),
      issuanceId: issuanceRef.id,
      issuedTo: cleanIssuedTo,
      crossMatchRef: cleanCrossMatchRef || null,
      courierName: cleanCourierName || null,
      responseSummary: summaryText,
      lastResponseAt: now,
      updatedAt: now
    });

    return { reqData, summaryText, issuanceId: issuanceRef.id };
  });

  await Promise.allSettled([
    addRequestMessageRecord({
      requestId: id,
      senderUser: actingUser,
      messageType: 'UNITS_ISSUED',
      bodyText: txResult.summaryText
    }),
    recordAuditLog({
      userId: actingUser.id,
      action: 'ISSUE_BLOOD_UNITS',
      entity: BLOOD_ISSUANCES_COLLECTION,
      entityId: txResult.issuanceId,
      metadata: {
        requestId: String(id),
        bloodBankId: txResult.reqData.bloodBankId || null,
        bloodGroup: txResult.reqData.bloodGroup,
        quantity: Number(txResult.reqData.requiredQuantity || 1)
      }
    }),
    createNotification({
      userId: txResult.reqData.requesterId,
      title: 'Blood Units Issued / Fulfilled',
      message: txResult.summaryText,
      type: 'REQUEST_FULFILLED'
    })
  ]);

  return await getBloodRequestDetails(id, actingUser);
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
  getBloodRequestDetails,
  respondToBloodRequest,
  postBloodRequestMessage,
  confirmHospitalReceipt,
  issueBloodRequest,
  computeRequestAvailabilitySnapshot,
  updateBloodRequest,
  deleteBloodRequest,
  formatBloodRequest,
  normalizeUrgency
};
