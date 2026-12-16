const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { normalizeComponentType } = require('./inventoryService');
const { toIsoString } = require('./authService');
const { recordAuditLog } = require('./auditService');
const { createNotification } = require('./notificationService');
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
    clinicalVitals: data.clinicalVitals || null,
    deferralType: data.deferralType || null,
    deferralReason: data.deferralReason || null,
    deferredUntilDate: toIsoString(data.deferredUntilDate),
    donorAcknowledgedAt: toIsoString(data.donorAcknowledgedAt),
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

  const [donationsSnapshot, donorDoc, userDoc] = await Promise.all([
    db.collection(DONATIONS_COLLECTION).where('donorId', '==', donorIdStr).get(),
    db.collection(DONORS_COLLECTION).doc(donorIdStr).get(),
    db.collection(USERS_COLLECTION).doc(donorIdStr).get()
  ]);

  const donorData = donorDoc.exists ? donorDoc.data() : {};
  const userData = userDoc.exists ? userDoc.data() : {};

  // Check active clinical deferral recorded by blood bank personnel
  if (donorDoc.exists && donorData.isEligible === false) {
    const defUntilRaw = donorData.deferredUntilDate || null;
    const defUntilObj = defUntilRaw && typeof defUntilRaw.toDate === 'function'
      ? defUntilRaw.toDate()
      : defUntilRaw
      ? new Date(defUntilRaw)
      : null;
    const stillDeferred = !defUntilObj || Number.isNaN(defUntilObj.getTime()) || defUntilObj >= new Date();
    if (stillDeferred) {
      return {
        isEligible: false,
        preliminaryOnly: true,
        requiresMedicalScreening: true,
        deferralType: donorData.deferralType || 'TEMPORARY',
        disclaimer:
          'Preliminary check only. Clinical deferral can only be cleared in person by qualified blood bank medical personnel.',
        reason: donorData.deferralReason
          ? `Medically deferred: ${donorData.deferralReason}`
          : 'Currently marked medically deferred by blood bank screening.',
        lastDonationDate: toIsoString(donorData.lastDonationDate) ? toIsoString(donorData.lastDonationDate).split('T')[0] : null,
        last_donation_date: toIsoString(donorData.lastDonationDate) ? toIsoString(donorData.lastDonationDate).split('T')[0] : null,
        nextEligibleDate: defUntilObj && !Number.isNaN(defUntilObj.getTime()) ? defUntilObj.toISOString().split('T')[0] : null,
        daysUntilEligible: defUntilObj ? Math.max(1, Math.ceil((defUntilObj.getTime() - Date.now()) / 86400000)) : null,
        configuredIntervalDays: eligibilityDays
      };
    }
  }

  // Basic age & weight preliminary guidance when provided
  if (userData.dateOfBirth) {
    const dob = typeof userData.dateOfBirth.toDate === 'function' ? userData.dateOfBirth.toDate() : new Date(userData.dateOfBirth);
    if (!Number.isNaN(dob.getTime())) {
      const age = Math.floor((Date.now() - dob.getTime()) / (365.25 * 86400000));
      if (age < 18 || age > 65) {
        return {
          isEligible: false,
          preliminaryOnly: true,
          requiresMedicalScreening: true,
          disclaimer:
            'Preliminary interval check only. Final eligibility requires in-person clinical screening by authorized blood bank personnel.',
          reason: `Donor age (${age}) is outside standard 18–65 preliminary eligibility guidance.`,
          lastDonationDate: null,
          last_donation_date: null,
          nextEligibleDate: null,
          daysUntilEligible: null,
          configuredIntervalDays: eligibilityDays
        };
      }
    }
  }
  if (donorData.weightKg !== undefined && donorData.weightKg !== null && Number(donorData.weightKg) < 45) {
    return {
      isEligible: false,
      preliminaryOnly: true,
      requiresMedicalScreening: true,
      disclaimer:
        'Preliminary interval check only. Final eligibility requires in-person clinical screening by authorized blood bank personnel.',
      reason: `Recorded weight (${donorData.weightKg} kg) is below 45 kg preliminary blood donation guidance.`,
      lastDonationDate: null,
      last_donation_date: null,
      nextEligibleDate: null,
      daysUntilEligible: null,
      configuredIntervalDays: eligibilityDays
    };
  }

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

  if (!latestCompletedDate && donorDoc.exists && donorData.lastDonationDate) {
    const lastDon = donorData.lastDonationDate;
    latestCompletedDate = typeof lastDon.toDate === 'function' ? lastDon.toDate() : new Date(lastDon);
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

  // Parallelize bank resolution and donor docs
  const [bank, userDoc, donorDoc, existingSnap] = await Promise.all([
    resolveActiveBloodBank(rawBankInput),
    db.collection(USERS_COLLECTION).doc(chosenDonorId).get(),
    db.collection(DONORS_COLLECTION).doc(chosenDonorId).get(),
    db.collection(DONATIONS_COLLECTION).where('donorId', '==', chosenDonorId).get()
  ]);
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

  if (!userDoc.exists && !donorDoc.exists) {
    const err = new Error(`Donor with ID ${chosenDonorId} not found`);
    err.statusCode = 404;
    throw err;
  }

  // Prevent duplicate donation across ANY blood bank on the same date (SCHEDULED, COLLECTED, COMPLETED)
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
    if (['SCHEDULED', 'COLLECTED', 'PENDING_SCREENING', 'COMPLETED'].includes(st) && dDate === targetDateKey) {
      hasDuplicate = true;
    }
  });

  if (hasDuplicate) {
    const err = new Error(
      `A donation record (${targetDateKey}) already exists for this donor.`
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

  const allowedCreateStatuses = ['SCHEDULED', 'COLLECTED', 'PENDING_SCREENING', 'DEFERRED'];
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

  if (effectiveStatus === 'DEFERRED') {
    const defType = String(donationData.deferralType || 'TEMPORARY').toUpperCase();
    const defReason = String(donationData.deferralReason || chosenNotes || 'Deferred during blood bank screening').trim();
    const defDays = Number(donationData.deferralDays);
    const defUntil = donationData.deferredUntilDate
      ? String(donationData.deferredUntilDate).split('T')[0]
      : Number.isFinite(defDays) && defDays > 0
      ? new Date(Date.now() + defDays * 86400000).toISOString().split('T')[0]
      : null;

    newDoc.deferralType = defType;
    newDoc.deferralReason = defReason;
    if (defUntil) newDoc.deferredUntilDate = defUntil;

    const donorRef = db.collection(DONORS_COLLECTION).doc(chosenDonorId);
    if (donorDoc.exists) {
      await donorRef.update({
        isEligible: false,
        deferralType: defType,
        deferralReason: defReason,
        deferredUntilDate: defUntil,
        updatedAt: now
      });
    }
    await createNotification({
      userId: chosenDonorId,
      title: 'Donation Screening Outcome: Deferred',
      message: `Your screening resulted in a ${defType.toLowerCase()} deferral (${defReason}). Consult the blood bank medical officer for follow-up guidance.`,
      type: 'DONATION_DEFERRED',
      category: 'donations'
    });
  }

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
    const apptRef = data.appointmentId
      ? db.collection('appointments').doc(String(data.appointmentId))
      : null;

    const [donorDoc, existingInvSnapshot, apptDoc] = await Promise.all([
      transaction.get(donorRef),
      transaction.get(db.collection(BLOOD_INVENTORY_COLLECTION).where('donationId', '==', donationId).limit(1)),
      apptRef ? transaction.get(apptRef) : Promise.resolve(null)
    ]);

    const collectionDate = data.donationDate ? new Date(data.donationDate) : new Date();
    const expiryDateObj = new Date(collectionDate);
    const comp = normalizeComponentType(data.componentType);
    const daysToAdd = comp === 'Platelets' ? 5 : comp === 'Plasma' ? 365 : 42;
    expiryDateObj.setDate(expiryDateObj.getDate() + daysToAdd);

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
      ...(data.clinicalVitals ? { clinicalVitals: data.clinicalVitals } : {}),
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

    if (apptDoc && apptDoc.exists) {
      const apptSt = String(apptDoc.data().appointmentStatus || '').toUpperCase();
      if (['BOOKED', 'SCHEDULED', 'CONFIRMED'].includes(apptSt)) {
        transaction.update(apptRef, {
          appointmentStatus: 'COMPLETED',
          completedDonationId: donationId,
          updatedAt: now
        });
      }
    }

    return formatDonation(donationId, donationData);
  });

  await Promise.all([
    recordAuditLog({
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
    }),
    createNotification({
      userId: result.donorId,
      title: 'Donation Recorded',
      message: `Thank you! Your ${result.bloodGroup} (${result.componentType}) donation has been logged and placed in lab quarantine pending screening clearance.`,
      type: 'DONATION_COMPLETED',
      category: 'donations'
    })
  ]);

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
  if (updateData.clinicalVitals && typeof updateData.clinicalVitals === 'object') {
    updates.clinicalVitals = updateData.clinicalVitals;
  }

  if (targetStatus === 'DEFERRED') {
    const defType = String(updateData.deferralType || 'TEMPORARY').toUpperCase();
    const defReason = String(updateData.deferralReason || updates.screeningNotes || 'Deferred during blood bank screening').trim();
    const defUntil = updateData.deferredUntilDate ? String(updateData.deferredUntilDate).split('T')[0] : null;
    updates.deferralType = defType;
    updates.deferralReason = defReason;
    if (defUntil) updates.deferredUntilDate = defUntil;

    const donorRef = db.collection(DONORS_COLLECTION).doc(String(current.donorId));
    const dSnap = await donorRef.get();
    if (dSnap.exists) {
      await donorRef.update({
        isEligible: false,
        deferralType: defType,
        deferralReason: defReason,
        deferredUntilDate: defUntil,
        updatedAt: admin.firestore.Timestamp.now()
      });
    }
    await createNotification({
      userId: current.donorId,
      title: 'Donation Screening Outcome: Deferred',
      message: `Your recent screening resulted in a ${defType.toLowerCase()} deferral (${defReason}). Consult the blood bank medical officer for follow-up guidance.`,
      type: 'DONATION_DEFERRED',
      category: 'donations'
    });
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

const acknowledgeDonation = async (id, actingUser) => {
  assertDatabaseAvailable();
  const donationRef = db.collection(DONATIONS_COLLECTION).doc(String(id));
  const doc = await donationRef.get();
  if (!doc.exists) {
    const err = new Error(`Donation record with ID ${id} not found`);
    err.statusCode = 404;
    throw err;
  }
  const current = doc.data();
  if (String(current.donorId) !== String(actingUser.id) && String(actingUser.role).toUpperCase() !== ROLES.ADMIN) {
    const err = new Error('You may only acknowledge your own donation record.');
    err.statusCode = 403;
    throw err;
  }
  const st = String(current.donationStatus || current.status || '').toUpperCase();
  if (st !== 'COMPLETED') {
    const err = new Error('Only completed donation records can be acknowledged.');
    err.statusCode = 409;
    throw err;
  }
  const now = admin.firestore.Timestamp.now();
  await donationRef.update({ donorAcknowledgedAt: now, updatedAt: now });
  await recordAuditLog({
    userId: actingUser.id,
    action: 'ACKNOWLEDGE_DONATION',
    entity: DONATIONS_COLLECTION,
    entityId: String(id),
    metadata: { bloodBankId: current.bloodBankId }
  });
  return await getDonationById(id);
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
  const banksMap = {};
  await Promise.all([
    ...Array.from(donorIds).map(async (dId) => {
      try {
        const uDoc = await db.collection(USERS_COLLECTION).doc(dId).get();
        if (uDoc.exists) donorsMap[dId] = uDoc.data();
      } catch (_) {}
    }),
    ...Array.from(bankIds).map(async (bId) => {
      try {
        const bDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(bId).get();
        if (bDoc.exists) banksMap[bId] = bDoc.data();
      } catch (_) {}
    })
  ]);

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
  const [uDoc, bDoc] = await Promise.all([
    data.donorId ? db.collection(USERS_COLLECTION).doc(data.donorId).get() : Promise.resolve(null),
    data.bloodBankId ? db.collection(BLOOD_BANKS_COLLECTION).doc(data.bloodBankId).get() : Promise.resolve(null)
  ]);
  const donorInfo = uDoc && uDoc.exists ? uDoc.data() : null;
  const bankInfo = bDoc && bDoc.exists ? bDoc.data() : null;

  return formatDonation(doc.id, data, donorInfo, bankInfo);
};

module.exports = {
  ALLOWED_DONATION_TRANSITIONS,
  checkDonorEligibility,
  createDonation,
  updateDonation,
  acknowledgeDonation,
  getDonations,
  getDonationById,
  formatDonation
};
