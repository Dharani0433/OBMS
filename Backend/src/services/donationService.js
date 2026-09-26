const { admin, db } = require('../config/firebase');
const { normalizeComponentType } = require('./inventoryService');
const { toIsoString } = require('./authService');

const DONATIONS_COLLECTION = 'donations';
const DONORS_COLLECTION = 'donors';
const USERS_COLLECTION = 'users';
const BLOOD_BANKS_COLLECTION = 'bloodBanks';
const BLOOD_INVENTORY_COLLECTION = 'bloodInventory';

/**
 * Format donation document with schema compliance and backward-compatible fields
 */
const formatDonation = (docId, data, donorInfo = null, bankInfo = null) => {
  const donationDate = data.donationDate && typeof data.donationDate.toDate === 'function'
    ? data.donationDate.toDate()
    : (data.donationDate ? new Date(data.donationDate) : null);

  const status = data.donationStatus || data.status || 'SCHEDULED';
  const qty = Number(data.quantity || data.units || 1);

  return {
    id: docId,
    donationId: docId,
    donorId: data.donorId,
    donor_id: data.donorId,
    bloodBankId: data.bloodBankId,
    blood_bank_id: data.bloodBankId,
    bloodGroup: data.bloodGroup,
    blood_group: data.bloodGroup,
    componentType: data.componentType,
    component: data.componentType,
    quantity: qty,
    units: qty,
    donationDate: donationDate ? donationDate.toISOString().split('T')[0] : null,
    donation_date: donationDate ? donationDate.toISOString().split('T')[0] : null,
    donationStatus: status,
    status: status,
    appointmentId: data.appointmentId || null,
    screeningNotes: data.screeningNotes || data.notes || '',
    notes: data.screeningNotes || data.notes || '',
    donorName: donorInfo ? donorInfo.name : null,
    donor_name: donorInfo ? donorInfo.name : null,
    donorEmail: donorInfo ? donorInfo.email : null,
    donor_email: donorInfo ? donorInfo.email : null,
    donorPhone: donorInfo ? donorInfo.phone : null,
    donor_phone: donorInfo ? donorInfo.phone : null,
    bloodBank: bankInfo ? bankInfo.name : (data.bloodBankName || data.bloodBank || data.bloodBankId || ''),
    blood_bank: bankInfo ? bankInfo.name : (data.bloodBankName || data.bloodBank || data.bloodBankId || ''),
    bloodBankName: bankInfo ? bankInfo.name : (data.bloodBankName || data.bloodBank || data.bloodBankId || null),
    blood_bank_name: bankInfo ? bankInfo.name : (data.bloodBankName || data.bloodBank || data.bloodBankId || null),
    bloodBankCity: bankInfo ? bankInfo.city : null,
    blood_bank_city: bankInfo ? bankInfo.city : null,
    date: donationDate ? donationDate.toISOString().split('T')[0] : null,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt)
  };
};

/**
 * Check donor donation eligibility based on last donation date and configured interval
 */
const checkDonorEligibility = async (donorId) => {
  const eligibilityDays = parseInt(process.env.DONOR_ELIGIBILITY_DAYS, 10) || 90;
  const donorIdStr = String(donorId);

  // Check last completed donation for this donor
  const donationsSnapshot = await db.collection(DONATIONS_COLLECTION)
    .where('donorId', '==', donorIdStr)
    .get();

  let latestCompletedDate = null;
  donationsSnapshot.forEach(doc => {
    const data = doc.data();
    const st = (data.donationStatus || data.status || '').toUpperCase();
    if (st === 'COMPLETED') {
      const dateVal = data.donationDate && typeof data.donationDate.toDate === 'function'
        ? data.donationDate.toDate()
        : (data.donationDate ? new Date(data.donationDate) : null);
      if (dateVal && (!latestCompletedDate || dateVal > latestCompletedDate)) {
        latestCompletedDate = dateVal;
      }
    }
  });

  // If no donation record in donations collection, also inspect donors document lastDonationDate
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
      reason: 'No previous donations recorded. Eligible to donate immediately.',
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
    reason: isEligible
      ? 'Eligible to donate blood.'
      : `Must wait at least ${diffDays} more day(s) between blood donations.`,
    lastDonationDate: latestCompletedDate.toISOString().split('T')[0],
    last_donation_date: latestCompletedDate.toISOString().split('T')[0],
    nextEligibleDate: nextEligible.toISOString().split('T')[0],
    daysUntilEligible: Math.max(0, diffDays),
    configuredIntervalDays: eligibilityDays
  };
};

/**
 * Create a new donation record
 */
const createDonation = async (donationData) => {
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

  let chosenBankId = String(bloodBankId || blood_bank_id || donationData.bloodBank || donationData.blood_bank || '').trim();
  let bankNameMatch = null;
  if (chosenBankId) {
    try {
      const snap = await db.collection(BLOOD_BANKS_COLLECTION)
        .where('name', '==', chosenBankId)
        .limit(1)
        .get();
      if (!snap.empty) {
        bankNameMatch = chosenBankId;
        chosenBankId = snap.docs[0].id;
      }
    } catch (_) {}
  }

  const chosenGroup = (bloodGroup || blood_group || '').toUpperCase();
  const chosenComp = normalizeComponentType(componentType || component);
  const chosenQty = Number(quantity || units || 1);
  const chosenStatus = (donationStatus || status || 'SCHEDULED').toUpperCase();
  const chosenDateStr = donationDate || donation_date || new Date().toISOString().split('T')[0];
  const chosenNotes = screeningNotes || notes || '';

  if (!chosenDonorId || !chosenBankId || !chosenGroup) {
    const error = new Error('donorId, bloodBankId, and bloodGroup are required');
    error.statusCode = 400;
    throw error;
  }

  // If created directly as COMPLETED, run the atomic inventory & stats transaction
  if (chosenStatus === 'COMPLETED') {
    return await completeDonationTransaction({
      donorId: chosenDonorId,
      bloodBankId: chosenBankId,
      bloodGroup: chosenGroup,
      componentType: chosenComp,
      quantity: chosenQty,
      donationDate: chosenDateStr,
      appointmentId: appointmentId || null,
      screeningNotes: chosenNotes
    });
  }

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
    donationStatus: chosenStatus,
    appointmentId: appointmentId || null,
    screeningNotes: chosenNotes,
    createdAt: now,
    updatedAt: now
  };

  await docRef.set(newDoc);

  return formatDonation(donationId, newDoc);
};

/**
 * Atomically complete a donation:
 * 1. Insert/update donation document with status COMPLETED
 * 2. Calculate expiry and insert a new bloodInventory record
 * 3. Update donor's lastDonationDate and increment totalDonations
 */
const completeDonationTransaction = async (data, existingDonationId = null) => {
  return await db.runTransaction(async (transaction) => {
    let donationRef;
    let donationId = existingDonationId;
    const now = admin.firestore.Timestamp.now();

    if (!donationId) {
      donationRef = db.collection(DONATIONS_COLLECTION).doc();
      donationId = donationRef.id;
    } else {
      donationRef = db.collection(DONATIONS_COLLECTION).doc(donationId);
    }

    const donorRef = db.collection(DONORS_COLLECTION).doc(data.donorId);
    const donorDoc = await transaction.get(donorRef);

    // Calculate expiry based on component
    const collectionDate = data.donationDate ? new Date(data.donationDate) : new Date();
    const expiryDateObj = new Date(collectionDate);
    const comp = normalizeComponentType(data.componentType);
    const daysToAdd = comp === 'Platelets' ? 5 : (comp === 'Plasma' ? 365 : 42);
    expiryDateObj.setDate(expiryDateObj.getDate() + daysToAdd);

    // Check if inventory record for this donation already exists to avoid duplicate inventory on retry
    const existingInvSnapshot = await db.collection(BLOOD_INVENTORY_COLLECTION)
      .where('donationId', '==', donationId)
      .limit(1)
      .get();

    let inventoryId;
    if (existingInvSnapshot.empty) {
      const inventoryRef = db.collection(BLOOD_INVENTORY_COLLECTION).doc();
      inventoryId = inventoryRef.id;
      const inventoryData = {
        inventoryId,
        bloodBankId: data.bloodBankId,
        bloodGroup: data.bloodGroup.toUpperCase(),
        componentType: comp,
        quantity: Number(data.quantity || 1),
        donationId: donationId,
        collectedDate: admin.firestore.Timestamp.fromDate(collectionDate),
        expiryDate: admin.firestore.Timestamp.fromDate(expiryDateObj),
        status: 'AVAILABLE',
        createdAt: now,
        updatedAt: now
      };
      transaction.set(inventoryRef, inventoryData);
    }

    // Update/create donation
    const donationData = {
      donationId,
      donorId: data.donorId,
      bloodBankId: data.bloodBankId,
      bloodGroup: data.bloodGroup.toUpperCase(),
      componentType: comp,
      quantity: Number(data.quantity || 1),
      donationDate: admin.firestore.Timestamp.fromDate(collectionDate),
      donationStatus: 'COMPLETED',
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

    // Update donor statistics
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
};

/**
 * Update donation status (handling inventory transaction if transitioned to COMPLETED)
 */
const updateDonation = async (id, updateData) => {
  const donationRef = db.collection(DONATIONS_COLLECTION).doc(String(id));
  const doc = await donationRef.get();

  if (!doc.exists) {
    const error = new Error(`Donation record with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const current = doc.data();
  const targetStatus = (updateData.donationStatus || updateData.status || current.donationStatus || 'SCHEDULED').toUpperCase();

  // If transitioned to COMPLETED from a different status, run atomic transaction
  if (targetStatus === 'COMPLETED' && current.donationStatus !== 'COMPLETED') {
    return await completeDonationTransaction({
      donorId: current.donorId,
      bloodBankId: updateData.bloodBankId || updateData.blood_bank_id || current.bloodBankId,
      bloodGroup: updateData.bloodGroup || updateData.blood_group || current.bloodGroup,
      componentType: updateData.componentType || updateData.component || current.componentType,
      quantity: updateData.quantity || updateData.units || current.quantity,
      donationDate: updateData.donationDate || updateData.donation_date || (current.donationDate ? current.donationDate.toDate().toISOString().split('T')[0] : null),
      appointmentId: updateData.appointmentId || current.appointmentId,
      screeningNotes: updateData.screeningNotes || updateData.notes || current.screeningNotes
    }, id);
  }

  // Normal status or detail update
  const updates = {
    updatedAt: admin.firestore.Timestamp.now()
  };

  if (targetStatus) updates.donationStatus = targetStatus;
  if (updateData.quantity || updateData.units) updates.quantity = Number(updateData.quantity || updateData.units);
  if (updateData.screeningNotes || updateData.notes) updates.screeningNotes = updateData.screeningNotes || updateData.notes;
  if (updateData.bloodBankId || updateData.blood_bank_id) updates.bloodBankId = String(updateData.bloodBankId || updateData.blood_bank_id);

  await donationRef.update(updates);

  const updatedDoc = await donationRef.get();
  return formatDonation(id, updatedDoc.data());
};

/**
 * Get list of donations with optional filters
 */
const getDonations = async (filters = {}) => {
  let queryRef = db.collection(DONATIONS_COLLECTION);

  if (filters.donorId) {
    queryRef = queryRef.where('donorId', '==', String(filters.donorId));
  }

  if (filters.bloodBankId) {
    queryRef = queryRef.where('bloodBankId', '==', String(filters.bloodBankId));
  }

  const snapshot = await queryRef.get();

  // Cache user / blood bank names
  const donorIds = new Set();
  const bankIds = new Set();

  snapshot.docs.forEach(doc => {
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

  let list = [];
  snapshot.forEach(doc => {
    const data = doc.data();
    const formatted = formatDonation(doc.id, data, donorsMap[data.donorId], banksMap[data.bloodBankId]);

    if (filters.status) {
      if (formatted.donationStatus.toUpperCase() !== String(filters.status).toUpperCase()) return;
    }

    list.push(formatted);
  });

  // Sort descending by date
  list.sort((a, b) => {
    if (!a.donationDate) return 1;
    if (!b.donationDate) return -1;
    return new Date(b.donationDate) - new Date(a.donationDate);
  });

  return list;
};

/**
 * Get donation by ID
 */
const getDonationById = async (id) => {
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
  checkDonorEligibility,
  createDonation,
  updateDonation,
  getDonations,
  getDonationById,
  formatDonation
};
