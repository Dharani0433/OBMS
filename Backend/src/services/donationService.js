const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { normalizeComponentType } = require('./inventoryService');
const { toIsoString } = require('./authService');
const { recordAuditLog } = require('./auditService');
const { isAuthorizedForBloodBank, ROLES, isPublicRole } = require('../middleware/roleMiddleware');
const { isKnownTestFacility } = require('../utils/facilityUtils');

const DONATIONS_COLLECTION = 'donations';
const DONORS_COLLECTION = 'donors';
const USERS_COLLECTION = 'users';
const BLOOD_BANKS_COLLECTION = 'bloodBanks';
const BLOOD_INVENTORY_COLLECTION = 'bloodInventory';

const ALLOWED_DONATION_TRANSITIONS = {
  SCHEDULED: ['COLLECTED', 'PENDING_SCREENING', 'COMPLETED', 'DEFERRED', 'CANCELLED'],
  COLLECTED: ['PENDING_SCREENING', 'COMPLETED', 'DEFERRED', 'CANCELLED'],
  PENDING_SCREENING: ['COMPLETED', 'DEFERRED', 'CANCELLED'],
  COMPLETED: [],
  DEFERRED: [],
  CANCELLED: []
};

const formatDonation = (docId, data, donorInfo = null, bankInfo = null) => {
  const rawDate = data.donationDate || data.scheduledDate;
  const donationDate =
    rawDate && typeof rawDate.toDate === 'function'
      ? rawDate.toDate()
      : rawDate
      ? new Date(rawDate)
      : null;

  const status = String(data.donationStatus || data.status || 'SCHEDULED').toUpperCase();
  const qty = Number(data.quantity || data.units || 1);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const validDate = donationDate && !Number.isNaN(donationDate.getTime()) ? donationDate : null;
  const isOverdue = Boolean(validDate && validDate < today && status === 'SCHEDULED');

  return {
    id: docId,
    donationId: docId,
    donorId: data.donorId,
    donor_id: data.donorId,
    bloodBankId: data.bloodBankId,
    blood_bank_id: data.bloodBankId,
    bloodGroup: data.bloodGroup,
    blood_group: data.bloodGroup,
    componentType: data.componentType || 'Whole Blood',
    component: data.componentType || 'Whole Blood',
    quantity: qty,
    units: qty,
    donationDate: validDate ? validDate.toISOString().split('T')[0] : null,
    donation_date: validDate ? validDate.toISOString().split('T')[0] : null,
    donationStatus: status,
    status,
    isOverdue,
    inventoryId: data.inventoryId || null,
    inventoryStatus: data.inventoryStatus || null,
    appointmentId: data.appointmentId || null,
    screeningNotes: data.screeningNotes || data.notes || '',
    notes: data.screeningNotes || data.notes || '',
    donorName: donorInfo ? donorInfo.name : null,
    donor_name: donorInfo ? donorInfo.name : null,
    donorEmail: donorInfo ? donorInfo.email : null,
    donor_email: donorInfo ? donorInfo.email : null,
    donorPhone: donorInfo ? donorInfo.phone : null,
    donor_phone: donorInfo ? donorInfo.phone : null,
    bloodBank: bankInfo ? bankInfo.name : data.bloodBankName || data.bloodBank || data.bloodBankId || '',
    blood_bank: bankInfo ? bankInfo.name : data.bloodBankName || data.bloodBank || data.bloodBankId || '',
    bloodBankName: bankInfo ? bankInfo.name : data.bloodBankName || data.bloodBank || data.bloodBankId || null,
    blood_bank_name: bankInfo ? bankInfo.name : data.bloodBankName || data.bloodBank || data.bloodBankId || null,
    bloodBankCity: bankInfo ? bankInfo.city : null,
    blood_bank_city: bankInfo ? bankInfo.city : null,
    date: donationDate ? donationDate.toISOString().split('T')[0] : null,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt)
  };
};

/**
 * Preliminary interval check based on last completed donation date.
 * Note: Automated interval calculation is NOT medical clearance.
 */
const checkDonorEligibility = async (donorId) => {
  assertDatabaseAvailable();
  const eligibilityDays = parseInt(process.env.DONOR_ELIGIBILITY_DAYS, 10) || 90;
  const donorIdStr = String(donorId);

  const donationsSnapshot = await db
    .collection(DONATIONS_COLLECTION)
    .where('donorId', '==', donorIdStr)
    .get();

  let latestCompletedDate = null;
  donationsSnapshot.forEach((doc) => {
    const data = doc.data();
    const st = String(data.donationStatus || data.status || '').toUpperCase();
    if (st === 'COMPLETED') {
      const dateVal =
        data.donationDate && typeof data.donationDate.toDate === 'function'
          ? data.donationDate.toDate()
          : data.donationDate
          ? new Date(data.donationDate)
          : null;
      if (dateVal && (!latestCompletedDate || dateVal > latestCompletedDate)) {
        latestCompletedDate = dateVal;
      }
    }
  });

  if (!latestCompletedDate) {
    const donorDoc = await db.collection(DONORS_COLLECTION).doc(donorIdStr).get();
    if (donorDoc.exists && donorDoc.data().lastDonationDate) {
      const lastDon = donorDoc.data().lastDonationDate;
      latestCompletedDate = typeof lastDon.toDate === 'function' ? lastDon.toDate() : new Date(lastDon);
    }
  }

  if (!latestCompletedDate) {
    return {
      isEligible: true,
      preliminaryOnly: true,
      requiresMedicalScreening: true,
      disclaimer:
        'Preliminary interval check only. Final eligibility requires in-person clinical screening by authorized blood bank personnel.',
      reason: 'No previous donations recorded. Preliminary interval check passed.',
      lastDonationDate: null,
      last_donation_date: null,
      nextEligibleDate: new Date().toISOString().split('T')[0],
      daysUntilEligible: 0,
      configuredIntervalDays: eligibilityDays
    };
  }

  const nextEligible = new Date(latestCompletedDate);
  nextEligible.setDate(nextEligible.getDate() + eligibilityDays);

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const diffTime = nextEligible.getTime() - today.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  const isEligible = diffDays <= 0;

  return {
    isEligible,
    preliminaryOnly: true,
    requiresMedicalScreening: true,
    disclaimer:
      'Preliminary interval check only. Final eligibility requires in-person clinical screening by authorized blood bank personnel.',
    reason: isEligible
      ? 'Preliminary donation interval check passed.'
      : `Must wait at least ${diffDays} more day(s) between blood donations.`,
    lastDonationDate: latestCompletedDate.toISOString().split('T')[0],
    last_donation_date: latestCompletedDate.toISOString().split('T')[0],
    nextEligibleDate: nextEligible.toISOString().split('T')[0],
    daysUntilEligible: Math.max(0, diffDays),
    configuredIntervalDays: eligibilityDays
  };
};

/**
 * Resolve blood bank by ID or exact name, ensuring it exists and is active
 */
const resolveActiveBloodBank = async (rawBankInput) => {
  const input = String(rawBankInput || '').trim();
  if (!input) {
    const err = new Error('bloodBankId is required');
    err.statusCode = 400;
    throw err;
  }

  const validateOperationalBank = (docId, data) => {
    if (data.isActive === false) {
      const err = new Error(`Blood bank ${docId} is currently inactive`);
      err.statusCode = 400;
      throw err;
    }
    if (isKnownTestFacility(docId, data)) {
      const err = new Error('Test fixture facilities cannot be used for donation recording.');
      err.statusCode = 400;
      throw err;
    }
    if (data.isVerified !== true) {
      const err = new Error(`Blood bank '${data.name || docId}' is unverified and cannot record operational donations.`);
      err.statusCode = 400;
      throw err;
    }
  };

  const directDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(input).get();
  if (directDoc.exists) {
    const data = directDoc.data();
    validateOperationalBank(directDoc.id, data);
    return { id: directDoc.id, data };
  }

  const nameSnap = await db
    .collection(BLOOD_BANKS_COLLECTION)
    .where('name', '==', input)
    .limit(1)
    .get();
  if (!nameSnap.empty) {
    const matched = nameSnap.docs[0];
    const data = matched.data();
    validateOperationalBank(matched.id, data);
    return { id: matched.id, data };
  }

  const err = new Error(`Blood bank '${input}' not found`);
  err.statusCode = 404;
  throw err;
};

/**
 * Create a new blood donation record.
 * Newly recorded donations NEVER directly create medically approved AVAILABLE inventory.
 */
const createDonation = async (donationData, actingUser = { id: 'SYSTEM', role: 'ADMIN' }) => {
  assertDatabaseAvailable();

  const {
    donor_id,
    donorId,
    blood_bank_id,
    bloodBankId,
    blood_group,
    bloodGroup,
    component,
    componentType,
    units,
    quantity,
    donation_date,
    donationDate,
    status,
    donationStatus,
    appointmentId,
    notes,
    screeningNotes
  } = donationData;

  const chosenDonorId = String(donorId || donor_id || '').trim();
  const rawBankInput = bloodBankId || blood_bank_id || donationData.bloodBank || donationData.blood_bank || '';
  const chosenGroup = String(bloodGroup || blood_group || '').trim().toUpperCase();
  const chosenComp = normalizeComponentType(componentType || component);
  const chosenQty = Number(quantity !== undefined ? quantity : units || 1);
  const requestedStatus = String(donationStatus || status || 'SCHEDULED').trim().toUpperCase();
  const chosenDateStr = donationDate || donation_date || new Date().toISOString().split('T')[0];
  const chosenNotes = String(screeningNotes || notes || '').trim();

  if (!chosenDonorId || !rawBankInput || !chosenGroup) {
    const error = new Error('donorId, bloodBankId, and bloodGroup are required');
    error.statusCode = 400;
    throw error;
  }

  if (!Number.isInteger(chosenQty) || chosenQty <= 0) {
    const error = new Error('Donation quantity must be a positive integer greater than 0');
    error.statusCode = 400;
    throw error;
  }

  // Validate blood bank existence
  const bank = await resolveActiveBloodBank(rawBankInput);
  const chosenBankId = bank.id;

  // Enforce staff/blood-bank scoping
  if (actingUser.role === ROLES.STAFF || actingUser.role === ROLES.BLOOD_BANK) {
    if (!isAuthorizedForBloodBank(actingUser, chosenBankId)) {
      const err = new Error('Access denied. Staff cannot record donations for another blood bank.');
      err.statusCode = 403;
      throw err;
    }
  }

  // Public users can only create SCHEDULED donations for themselves
  if (isPublicRole(actingUser.role)) {
    if (String(actingUser.id) !== chosenDonorId) {
      const err = new Error('Users cannot create donations on behalf of other users.');
      err.statusCode = 403;
      throw err;
    }
    if (requestedStatus !== 'SCHEDULED') {
      const err = new Error('Public users may only create SCHEDULED donation requests.');
      err.statusCode = 403;
      throw err;
    }
  }

  // Validate donor existence
  const userDoc = await db.collection(USERS_COLLECTION).doc(chosenDonorId).get();
  const donorDoc = await db.collection(DONORS_COLLECTION).doc(chosenDonorId).get();
  if (!userDoc.exists && !donorDoc.exists) {
    const err = new Error(`Donor with ID ${chosenDonorId} not found`);
    err.statusCode = 404;
    throw err;
  }

  // Prevent duplicate SCHEDULED donation on the same date at the same blood bank
  const existingSnap = await db
    .collection(DONATIONS_COLLECTION)
    .where('donorId', '==', chosenDonorId)
    .where('bloodBankId', '==', chosenBankId)
    .get();

  const targetDateKey = new Date(chosenDateStr).toISOString().split('T')[0];
  let hasDuplicate = false;
  existingSnap.forEach((doc) => {
    const d = doc.data();
    const st = String(d.donationStatus || d.status || '').toUpperCase();
    const dDate =
      d.donationDate && typeof d.donationDate.toDate === 'function'
        ? d.donationDate.toDate().toISOString().split('T')[0]
        : d.donationDate
        ? new Date(d.donationDate).toISOString().split('T')[0]
        : null;
    if (st === 'SCHEDULED' && dDate === targetDateKey) {
      hasDuplicate = true;
    }
  });

  if (hasDuplicate) {
    const err = new Error(
      `A SCHEDULED donation already exists for this donor at ${bank.data.name} on ${targetDateKey}.`
    );
    err.statusCode = 409;
    throw err;
  }

  // If staff/admin creates donation directly as COMPLETED, place created inventory into QUARANTINE (not AVAILABLE)
  if (requestedStatus === 'COMPLETED') {
    return await completeDonationTransaction(
      {
        donorId: chosenDonorId,
        bloodBankId: chosenBankId,
        bloodGroup: chosenGroup,
        componentType: chosenComp,
        quantity: chosenQty,
        donationDate: chosenDateStr,
        appointmentId: appointmentId || null,
        screeningNotes: chosenNotes
      },
      null,
      actingUser
    );
  }

  const allowedCreateStatuses = ['SCHEDULED', 'COLLECTED', 'PENDING_SCREENING'];
  const effectiveStatus = allowedCreateStatuses.includes(requestedStatus)
    ? requestedStatus
    : 'SCHEDULED';

  const now = admin.firestore.Timestamp.now();
  const docRef = db.collection(DONATIONS_COLLECTION).doc();
  const donationId = docRef.id;

  const newDoc = {
    donationId,
    donorId: chosenDonorId,
    bloodBankId: chosenBankId,
    bloodGroup: chosenGroup,
    componentType: chosenComp,
    quantity: chosenQty,
    donationDate: admin.firestore.Timestamp.fromDate(new Date(chosenDateStr)),
    donationStatus: effectiveStatus,
    appointmentId: appointmentId || null,
    screeningNotes: chosenNotes,
    createdAt: now,
    updatedAt: now
  };

  await docRef.set(newDoc);

  await recordAuditLog({
    userId: actingUser.id,
    action: 'CREATE_DONATION',
    entity: 'donations',
    entityId: donationId,
    metadata: {
      donorId: chosenDonorId,
      bloodBankId: chosenBankId,
      bloodGroup: chosenGroup,
      status: effectiveStatus
    }
  });

  return formatDonation(
    donationId,
    newDoc,
    userDoc.exists ? userDoc.data() : null,
    bank.data
  );
};

/**
 * Atomically complete a donation:
 * 1. Insert/update donation document with status COMPLETED
 * 2. Create a bloodInventory record in QUARANTINE status (NOT AVAILABLE — requires medical screening release)
 * 3. Update donor's lastDonationDate and increment totalDonations
 */
const completeDonationTransaction = async (
  data,
  existingDonationId = null,
  actingUser = { id: 'SYSTEM', role: 'ADMIN' }
) => {
  assertDatabaseAvailable();

  const result = await db.runTransaction(async (transaction) => {
    let donationRef;
    let donationId = existingDonationId;
    const now = admin.firestore.Timestamp.now();

    if (!donationId) {
      donationRef = db.collection(DONATIONS_COLLECTION).doc();
      donationId = donationRef.id;
    } else {
      donationRef = db.collection(DONATIONS_COLLECTION).doc(donationId);
      const freshDonationDoc = await transaction.get(donationRef);
      if (freshDonationDoc.exists && freshDonationDoc.data().donationStatus === 'COMPLETED') {
        const err = new Error(`Donation ${donationId} is already COMPLETED`);
        err.statusCode = 409;
        throw err;
      }
    }

    const donorRef = db.collection(DONORS_COLLECTION).doc(data.donorId);
    const donorDoc = await transaction.get(donorRef);

    const collectionDate = data.donationDate ? new Date(data.donationDate) : new Date();
    const expiryDateObj = new Date(collectionDate);
    const comp = normalizeComponentType(data.componentType);
    const daysToAdd = comp === 'Platelets' ? 5 : comp === 'Plasma' ? 365 : 42;
    expiryDateObj.setDate(expiryDateObj.getDate() + daysToAdd);

    // Prevent duplicate inventory creation on retry
    const existingInvSnapshot = await db
      .collection(BLOOD_INVENTORY_COLLECTION)
      .where('donationId', '==', donationId)
      .limit(1)
      .get();

    let inventoryId = null;
    if (existingInvSnapshot.empty) {
      const inventoryRef = db.collection(BLOOD_INVENTORY_COLLECTION).doc();
      inventoryId = inventoryRef.id;
      const inventoryData = {
        inventoryId,
        bloodBankId: data.bloodBankId,
        bloodGroup: data.bloodGroup.toUpperCase(),
        componentType: comp,
        quantity: Number(data.quantity || 1),
        donationId,
        screeningStatus: 'PENDING_SCREENING',
        collectedDate: admin.firestore.Timestamp.fromDate(collectionDate),
        expiryDate: admin.firestore.Timestamp.fromDate(expiryDateObj),
        status: 'QUARANTINE',
        createdAt: now,
        updatedAt: now
      };
      transaction.set(inventoryRef, inventoryData);
    } else {
      inventoryId = existingInvSnapshot.docs[0].id;
    }

    const donationData = {
      donationId,
      donorId: data.donorId,
      bloodBankId: data.bloodBankId,
      bloodGroup: data.bloodGroup.toUpperCase(),
      componentType: comp,
      quantity: Number(data.quantity || 1),
      donationDate: admin.firestore.Timestamp.fromDate(collectionDate),
      donationStatus: 'COMPLETED',
      inventoryId,
      inventoryStatus: 'QUARANTINE',
      appointmentId: data.appointmentId || null,
      screeningNotes: data.screeningNotes || '',
      updatedAt: now
    };

    if (!existingDonationId) {
      donationData.createdAt = now;
      transaction.set(donationRef, donationData);
    } else {
      transaction.update(donationRef, donationData);
    }

    if (donorDoc.exists) {
      const currentTotal = donorDoc.data().totalDonations || 0;
      transaction.update(donorRef, {
        lastDonationDate: admin.firestore.Timestamp.fromDate(collectionDate),
        totalDonations: currentTotal + 1,
        updatedAt: now
      });
    }

    return formatDonation(donationId, donationData);
  });

  await recordAuditLog({
    userId: actingUser.id,
    action: 'COMPLETE_DONATION',
    entity: 'donations',
    entityId: result.id,
    metadata: {
      donorId: result.donorId,
      bloodBankId: result.bloodBankId,
      inventoryId: result.inventoryId,
      inventoryStatus: 'QUARANTINE'
    }
  });

  return result;
};

/**
 * Update donation status with valid state transitions & blood-bank scoping
 */
const updateDonation = async (id, updateData, actingUser = { id: 'SYSTEM', role: 'ADMIN' }) => {
  assertDatabaseAvailable();

  const donationRef = db.collection(DONATIONS_COLLECTION).doc(String(id));
  const doc = await donationRef.get();

  if (!doc.exists) {
    const error = new Error(`Donation record with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const current = doc.data();
  const currentStatus = String(current.donationStatus || current.status || 'SCHEDULED').toUpperCase();

  if (!isAuthorizedForBloodBank(actingUser, current.bloodBankId)) {
    const error = new Error('Access denied. Staff cannot update donations for another blood bank.');
    error.statusCode = 403;
    throw error;
  }

  const targetStatus = updateData.donationStatus || updateData.status
    ? String(updateData.donationStatus || updateData.status).toUpperCase()
    : currentStatus;

  if (targetStatus !== currentStatus) {
    const allowed = ALLOWED_DONATION_TRANSITIONS[currentStatus] || [];
    if (!allowed.includes(targetStatus)) {
      const error = new Error(
        `Invalid donation status transition from '${currentStatus}' to '${targetStatus}'.`
      );
      error.statusCode = 409;
      throw error;
    }
  }

  if (targetStatus === 'COMPLETED' && currentStatus !== 'COMPLETED') {
    const currentDateStr = current.donationDate
      ? typeof current.donationDate.toDate === 'function'
        ? current.donationDate.toDate().toISOString().split('T')[0]
        : new Date(current.donationDate).toISOString().split('T')[0]
      : null;

    return await completeDonationTransaction(
      {
        donorId: current.donorId,
        bloodBankId: updateData.bloodBankId || updateData.blood_bank_id || current.bloodBankId,
        bloodGroup: updateData.bloodGroup || updateData.blood_group || current.bloodGroup,
        componentType: updateData.componentType || updateData.component || current.componentType,
        quantity: updateData.quantity || updateData.units || current.quantity,
        donationDate: updateData.donationDate || updateData.donation_date || currentDateStr,
        appointmentId: updateData.appointmentId || current.appointmentId,
        screeningNotes: updateData.screeningNotes || updateData.notes || current.screeningNotes
      },
      id,
      actingUser
    );
  }

  const updates = {
    updatedAt: admin.firestore.Timestamp.now()
  };

  if (targetStatus) updates.donationStatus = targetStatus;
  if (updateData.quantity !== undefined || updateData.units !== undefined) {
    const qty = Number(updateData.quantity !== undefined ? updateData.quantity : updateData.units);
    if (!Number.isInteger(qty) || qty <= 0) {
      const error = new Error('Donation quantity must be a positive integer');
      error.statusCode = 400;
      throw error;
    }
    updates.quantity = qty;
  }
  if (updateData.screeningNotes !== undefined || updateData.notes !== undefined) {
    updates.screeningNotes = updateData.screeningNotes !== undefined ? updateData.screeningNotes : updateData.notes;
  }

  await donationRef.update(updates);

  await recordAuditLog({
    userId: actingUser.id,
    action: 'UPDATE_DONATION',
    entity: 'donations',
    entityId: String(id),
    metadata: { previousStatus: currentStatus, newStatus: targetStatus }
  });

  const updatedDoc = await donationRef.get();
  return formatDonation(id, updatedDoc.data());
};

const getDonations = async (filters = {}) => {
  assertDatabaseAvailable();

  let queryRef = db.collection(DONATIONS_COLLECTION);

  if (filters.donorId) {
    queryRef = queryRef.where('donorId', '==', String(filters.donorId));
  }

  if (filters.bloodBankId) {
    queryRef = queryRef.where('bloodBankId', '==', String(filters.bloodBankId));
  }

  const snapshot = await queryRef.get();

  const donorIds = new Set();
  const bankIds = new Set();

  snapshot.docs.forEach((doc) => {
    const data = doc.data();
    if (data.donorId) donorIds.add(data.donorId);
    if (data.bloodBankId) bankIds.add(data.bloodBankId);
  });

  const donorsMap = {};
  for (const dId of donorIds) {
    try {
      const uDoc = await db.collection(USERS_COLLECTION).doc(dId).get();
      if (uDoc.exists) donorsMap[dId] = uDoc.data();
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
    const formatted = formatDonation(doc.id, data, donorsMap[data.donorId], banksMap[data.bloodBankId]);

    if (filters.status) {
      if (formatted.donationStatus.toUpperCase() !== String(filters.status).toUpperCase()) return;
    }

    list.push(formatted);
  });

  list.sort((a, b) => {
    if (!a.donationDate) return 1;
    if (!b.donationDate) return -1;
    return new Date(b.donationDate) - new Date(a.donationDate);
  });

  return list;
};

const getDonationById = async (id) => {
  assertDatabaseAvailable();

  const docRef = db.collection(DONATIONS_COLLECTION).doc(String(id));
  const doc = await docRef.get();

  if (!doc.exists) {
    const error = new Error(`Donation record with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const data = doc.data();
  let donorInfo = null;
  let bankInfo = null;

  if (data.donorId) {
    const uDoc = await db.collection(USERS_COLLECTION).doc(data.donorId).get();
    if (uDoc.exists) donorInfo = uDoc.data();
  }

  if (data.bloodBankId) {
    const bDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(data.bloodBankId).get();
    if (bDoc.exists) bankInfo = bDoc.data();
  }

  return formatDonation(doc.id, data, donorInfo, bankInfo);
};

module.exports = {
  ALLOWED_DONATION_TRANSITIONS,
  checkDonorEligibility,
  createDonation,
  updateDonation,
  getDonations,
  getDonationById,
  formatDonation
};
