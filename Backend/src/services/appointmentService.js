const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { toIsoString } = require('./authService');
const { recordAuditLog } = require('./auditService');
const { createNotification } = require('./notificationService');
const { isAuthorizedForBloodBank, ROLES, isPublicRole } = require('../middleware/roleMiddleware');
const { isKnownTestFacility } = require('../utils/facilityUtils');

const APPOINTMENTS_COLLECTION = 'appointments';
const USERS_COLLECTION = 'users';
const DONORS_COLLECTION = 'donors';
const BLOOD_BANKS_COLLECTION = 'bloodBanks';

const ALLOWED_APPOINTMENT_TRANSITIONS = {
  BOOKED: ['CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'],
  SCHEDULED: ['CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'],
  CONFIRMED: ['COMPLETED', 'CANCELLED', 'NO_SHOW'],
  COMPLETED: [],
  CANCELLED: [],
  NO_SHOW: []
};

const STAFF_ONLY_STATUSES = ['CONFIRMED', 'COMPLETED', 'NO_SHOW'];

const formatAppointment = (docId, data, donorInfo = null, bankInfo = null) => {
  const appointmentDate =
    data.appointmentDate && typeof data.appointmentDate.toDate === 'function'
      ? data.appointmentDate.toDate()
      : data.appointmentDate
      ? new Date(data.appointmentDate)
      : null;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const validDate = appointmentDate && !Number.isNaN(appointmentDate.getTime()) ? appointmentDate : null;
  const st = String(data.appointmentStatus || data.status || 'BOOKED').toUpperCase();
  const isOverdue = Boolean(validDate && validDate < today && ['BOOKED', 'SCHEDULED', 'CONFIRMED'].includes(st));

  const addr = bankInfo && bankInfo.address;
  const bankAddress =
    typeof addr === 'object' && addr !== null
      ? [addr.street || addr.line1, addr.city, addr.state, addr.pincode || addr.postalCode].filter(Boolean).join(', ')
      : addr || '';

  return {
    id: docId,
    appointmentId: docId,
    donorId: data.donorId,
    bloodBankId: data.bloodBankId,
    appointmentDate: validDate ? validDate.toISOString().split('T')[0] : null,
    appointmentTime: data.appointmentTime || '',
    appointmentStatus: st,
    status: st,
    isOverdue,
    overdueReason: isOverdue
      ? 'Scheduled appointment date has passed. Staff cannot confirm an overdue past slot; reschedule to a future date or cancel.'
      : null,
    notes: data.notes || '',
    cancellationReason: data.cancellationReason || '',
    rescheduledFrom: data.rescheduledFrom || null,
    confirmedAt: toIsoString(data.confirmedAt),
    confirmedByName: data.confirmedByName || null,
    donorName: donorInfo ? donorInfo.name : null,
    donorPhone: donorInfo ? donorInfo.phone : null,
    bloodBankName: bankInfo ? bankInfo.name : null,
    bloodBankCity: bankInfo ? bankInfo.city : null,
    bloodBankPhone: bankInfo ? (bankInfo.contactNumber || bankInfo.phone || null) : null,
    bloodBankAddress: bankAddress || null,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt)
  };
};

const createAppointment = async (
  { donorId, bloodBankId, appointmentDate, appointmentTime, notes = '' },
  actingUser = { id: 'SYSTEM', role: 'ADMIN' }
) => {
  assertDatabaseAvailable();

  if (!donorId || !bloodBankId || !appointmentDate || !appointmentTime) {
    const error = new Error(
      'donorId, bloodBankId, appointmentDate, and appointmentTime are required'
    );
    error.statusCode = 400;
    throw error;
  }

  const chosenDonorId = String(donorId).trim();
  const chosenBankId = String(bloodBankId).trim();
  const chosenTime = String(appointmentTime).trim();

  if (actingUser.role === ROLES.STAFF || actingUser.role === ROLES.BLOOD_BANK) {
    if (!isAuthorizedForBloodBank(actingUser, chosenBankId)) {
      const error = new Error('Access denied. Staff cannot book appointments for another blood bank.');
      error.statusCode = 403;
      throw error;
    }
  }

  // Parallel lookup: donor user doc, donor profile, and blood bank
  const [userDoc, donorDoc, bankDoc] = await Promise.all([
    db.collection(USERS_COLLECTION).doc(chosenDonorId).get(),
    db.collection(DONORS_COLLECTION).doc(chosenDonorId).get(),
    db.collection(BLOOD_BANKS_COLLECTION).doc(chosenBankId).get()
  ]);

  if (!userDoc.exists && !donorDoc.exists) {
    const error = new Error(`Donor with ID ${chosenDonorId} not found`);
    error.statusCode = 404;
    throw error;
  }
  if (isPublicRole(actingUser.role) && (!donorDoc.exists || !donorDoc.data()?.bloodGroup)) {
    const error = new Error(
      'Please complete your donor profile (blood group and basic details) before booking a donation appointment.'
    );
    error.statusCode = 400;
    error.code = 'DONOR_PROFILE_REQUIRED';
    throw error;
  }
  if (donorDoc.exists && donorDoc.data()?.isEligible === false) {
    const defUntil = donorDoc.data()?.deferredUntilDate
      ? ` until ${String(donorDoc.data().deferredUntilDate).split('T')[0]}`
      : '';
    const error = new Error(
      `Donor is currently medically deferred${defUntil}. Contact a blood bank for clinical screening clearance.`
    );
    error.statusCode = 409;
    throw error;
  }

  // Validate blood bank existence, verification, non-test eligibility & open/active status
  if (!bankDoc.exists || bankDoc.data().isActive === false) {
    const error = new Error(`Blood bank with ID ${chosenBankId} not found or inactive`);
    error.statusCode = 404;
    throw error;
  }
  const bankData = bankDoc.data();
  if (isKnownTestFacility(chosenBankId, bankData)) {
    const error = new Error('Appointments cannot be scheduled at test fixture facilities.');
    error.statusCode = 400;
    throw error;
  }
  if (bankData.isVerified !== true) {
    const error = new Error(`Blood bank '${bankData.name || chosenBankId}' is pending verification and cannot accept appointments.`);
    error.statusCode = 400;
    throw error;
  }
  if (String(bankData.operatingStatus || '').toUpperCase() === 'CLOSED') {
    const error = new Error(`Blood bank '${bankData.name}' is currently CLOSED for bookings`);
    error.statusCode = 400;
    throw error;
  }

  // Prevent booking appointments in the past or duplicate active booking for same donor + bank + date + time
  const apptDateObj = new Date(appointmentDate);
  if (Number.isNaN(apptDateObj.getTime())) {
    const error = new Error('Invalid appointmentDate format');
    error.statusCode = 400;
    throw error;
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (apptDateObj < today) {
    const error = new Error('Appointment date cannot be in the past.');
    error.statusCode = 400;
    throw error;
  }
  const dateKey = apptDateObj.toISOString().split('T')[0];

  const blackoutDates = Array.isArray(bankData.appointmentConfig?.blackoutDates)
    ? bankData.appointmentConfig.blackoutDates
    : [];
  if (blackoutDates.includes(dateKey)) {
    const error = new Error(`Blood bank '${bankData.name}' is closed for donations on ${dateKey}.`);
    error.statusCode = 409;
    throw error;
  }
  const capacityPerSlot = Number(bankData.appointmentConfig?.capacityPerSlot) || 0;

  const existingSnap = await db
    .collection(APPOINTMENTS_COLLECTION)
    .where('bloodBankId', '==', chosenBankId)
    .get();

  let hasDuplicate = false;
  let slotBookedCount = 0;
  existingSnap.forEach((dDoc) => {
    const d = dDoc.data();
    const st = String(d.appointmentStatus || d.status || '').toUpperCase();
    const dDate =
      d.appointmentDate && typeof d.appointmentDate.toDate === 'function'
        ? d.appointmentDate.toDate().toISOString().split('T')[0]
        : d.appointmentDate
        ? new Date(d.appointmentDate).toISOString().split('T')[0]
        : null;
    if ((st === 'BOOKED' || st === 'SCHEDULED' || st === 'CONFIRMED') && dDate === dateKey && d.appointmentTime === chosenTime) {
      slotBookedCount += 1;
      if (String(d.donorId) === chosenDonorId) {
        hasDuplicate = true;
      }
    }
  });

  if (hasDuplicate) {
    const error = new Error(
      `An active appointment already exists on ${dateKey} at ${chosenTime} for this blood bank.`
    );
    error.statusCode = 409;
    throw error;
  }
  if (capacityPerSlot > 0 && slotBookedCount >= capacityPerSlot) {
    const error = new Error(`Selected time slot (${dateKey} ${chosenTime}) is fully booked.`);
    error.statusCode = 409;
    throw error;
  }

  const now = admin.firestore.Timestamp.now();
  const docRef = db.collection(APPOINTMENTS_COLLECTION).doc();
  const appointmentId = docRef.id;

  const docData = {
    appointmentId,
    donorId: chosenDonorId,
    bloodBankId: chosenBankId,
    appointmentDate: admin.firestore.Timestamp.fromDate(apptDateObj),
    appointmentTime: chosenTime,
    appointmentStatus: 'BOOKED',
    notes: String(notes || '').trim(),
    createdAt: now,
    updatedAt: now
  };

  await docRef.set(docData);

  await recordAuditLog({
    userId: actingUser.id,
    action: 'CREATE_APPOINTMENT',
    entity: 'appointments',
    entityId: appointmentId,
    metadata: { donorId: chosenDonorId, bloodBankId: chosenBankId, date: dateKey, time: chosenTime }
  });

  await createNotification({
    userId: chosenDonorId,
    title: 'Donation Appointment Booked',
    message: `Your donation appointment at ${bankData.name || chosenBankId} is booked for ${dateKey} at ${chosenTime}.`,
    type: 'APPOINTMENT_BOOKED'
  });

  return formatAppointment(
    appointmentId,
    docData,
    userDoc.exists ? userDoc.data() : null,
    bankDoc.data()
  );
};

const getAppointments = async (filters = {}) => {
  assertDatabaseAvailable();

  let queryRef = db.collection(APPOINTMENTS_COLLECTION);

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
    const formatted = formatAppointment(
      doc.id,
      data,
      donorsMap[data.donorId],
      banksMap[data.bloodBankId]
    );

    if (filters.status) {
      if (formatted.appointmentStatus.toUpperCase() !== String(filters.status).toUpperCase()) return;
    }

    list.push(formatted);
  });

  list.sort((a, b) => {
    if (!a.appointmentDate) return 1;
    if (!b.appointmentDate) return -1;
    return new Date(b.appointmentDate) - new Date(a.appointmentDate);
  });

  return list;
};

const getAppointmentById = async (id) => {
  assertDatabaseAvailable();

  const docRef = db.collection(APPOINTMENTS_COLLECTION).doc(String(id));
  const doc = await docRef.get();

  if (!doc.exists) {
    const error = new Error(`Appointment with ID ${id} not found`);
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

  return formatAppointment(doc.id, data, donorInfo, bankInfo);
};

const updateAppointment = async (id, updateData, actingUser = { id: 'SYSTEM', role: 'ADMIN' }) => {
  assertDatabaseAvailable();

  const docRef = db.collection(APPOINTMENTS_COLLECTION).doc(String(id));
  const doc = await docRef.get();

  if (!doc.exists) {
    const error = new Error(`Appointment with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const current = doc.data();
  const currentStatus = String(current.appointmentStatus || 'BOOKED').toUpperCase();

  // Ownership & blood bank scoping
  if (isPublicRole(actingUser.role)) {
    if (String(current.donorId) !== String(actingUser.id)) {
      const error = new Error('You are not authorized to modify this appointment');
      error.statusCode = 403;
      throw error;
    }
  } else if (actingUser.role === ROLES.STAFF || actingUser.role === ROLES.BLOOD_BANK) {
    if (!isAuthorizedForBloodBank(actingUser, current.bloodBankId)) {
      const error = new Error('Access denied. Staff cannot modify appointments for another blood bank.');
      error.statusCode = 403;
      throw error;
    }
  }

  const targetStatus =
    updateData.appointmentStatus || updateData.status
      ? String(updateData.appointmentStatus || updateData.status).toUpperCase()
      : currentStatus;

  // Donors cannot confirm, complete, or mark no-show
  if (isPublicRole(actingUser.role) && STAFF_ONLY_STATUSES.includes(targetStatus)) {
    const error = new Error(
      `Only authorized blood bank personnel may transition an appointment to '${targetStatus}'.`
    );
    error.statusCode = 403;
    throw error;
  }

  // Prevent confirming a past appointment unless rescheduled to a valid future/current date
  const effectiveApptDate = updateData.appointmentDate
    ? new Date(updateData.appointmentDate)
    : current.appointmentDate && typeof current.appointmentDate.toDate === 'function'
    ? current.appointmentDate.toDate()
    : current.appointmentDate
    ? new Date(current.appointmentDate)
    : null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  if (targetStatus === 'CONFIRMED' && effectiveApptDate && effectiveApptDate < today) {
    const error = new Error('Cannot confirm a past appointment. Please reschedule or cancel it.');
    error.statusCode = 400;
    throw error;
  }

  const isRescheduling = Boolean(updateData.appointmentDate || updateData.appointmentTime);
  if (isRescheduling) {
    if (['COMPLETED', 'CANCELLED', 'NO_SHOW'].includes(currentStatus)) {
      const error = new Error(`Cannot reschedule a finalized ('${currentStatus}') appointment.`);
      error.statusCode = 409;
      throw error;
    }
    if (updateData.appointmentDate) {
      const candidate = new Date(updateData.appointmentDate);
      if (Number.isNaN(candidate.getTime()) || candidate < today) {
        const error = new Error('Rescheduled appointmentDate must be today or a future date.');
        error.statusCode = 400;
        throw error;
      }
    }

    // Re-verify facility status, blackout dates, slot capacity & duplicate slot conflicts
    const targetDateObj = updateData.appointmentDate ? new Date(updateData.appointmentDate) : effectiveApptDate;
    const targetDateKey = targetDateObj && !Number.isNaN(targetDateObj.getTime())
      ? targetDateObj.toISOString().split('T')[0]
      : null;
    const targetTimeKey = String(updateData.appointmentTime || current.appointmentTime || '').trim();

    if (current.bloodBankId && targetDateKey) {
      const [bankDoc, sameBankAppts] = await Promise.all([
        db.collection(BLOOD_BANKS_COLLECTION).doc(String(current.bloodBankId)).get(),
        db.collection(APPOINTMENTS_COLLECTION).where('bloodBankId', '==', String(current.bloodBankId)).get()
      ]);
      if (!bankDoc.exists || bankDoc.data().isActive === false || bankDoc.data().isVerified !== true || String(bankDoc.data().operatingStatus || '').toUpperCase() === 'CLOSED') {
        const error = new Error('Target blood bank is currently closed or unverified for appointment rescheduling.');
        error.statusCode = 409;
        throw error;
      }
      const blackoutDates = Array.isArray(bankDoc.data().appointmentConfig?.blackoutDates)
        ? bankDoc.data().appointmentConfig.blackoutDates
        : [];
      if (blackoutDates.includes(targetDateKey)) {
        const error = new Error(`Blood bank is closed on ${targetDateKey}.`);
        error.statusCode = 409;
        throw error;
      }
      const capacityPerSlot = Number(bankDoc.data().appointmentConfig?.capacityPerSlot) || 0;
      let slotCount = 0;
      let dupConflict = false;
      sameBankAppts.forEach((otherDoc) => {
        if (otherDoc.id === String(id)) return;
        const od = otherDoc.data();
        const ost = String(od.appointmentStatus || od.status || '').toUpperCase();
        if (!['BOOKED', 'SCHEDULED', 'CONFIRMED'].includes(ost)) return;
        const odDate = od.appointmentDate && typeof od.appointmentDate.toDate === 'function'
          ? od.appointmentDate.toDate().toISOString().split('T')[0]
          : od.appointmentDate
          ? new Date(od.appointmentDate).toISOString().split('T')[0]
          : null;
        if (odDate === targetDateKey && String(od.appointmentTime || '').trim() === targetTimeKey) {
          slotCount += 1;
          if (String(od.donorId) === String(current.donorId)) dupConflict = true;
        }
      });
      if (dupConflict) {
        const error = new Error(`You already have another active appointment on ${targetDateKey} at ${targetTimeKey}.`);
        error.statusCode = 409;
        throw error;
      }
      if (capacityPerSlot > 0 && slotCount >= capacityPerSlot) {
        const error = new Error(`Requested slot (${targetDateKey} ${targetTimeKey}) is full.`);
        error.statusCode = 409;
        throw error;
      }
    }
  }

  // Enforce valid state transition
  if (targetStatus !== currentStatus) {
    const allowed = ALLOWED_APPOINTMENT_TRANSITIONS[currentStatus] || [];
    if (!allowed.includes(targetStatus)) {
      const error = new Error(
        `Invalid appointment status transition from '${currentStatus}' to '${targetStatus}'.`
      );
      error.statusCode = 409;
      throw error;
    }
  }

  const now = admin.firestore.Timestamp.now();
  const updates = {
    updatedAt: now
  };

  if (isRescheduling && currentStatus === 'CONFIRMED' && (!updateData.appointmentStatus && !updateData.status)) {
    updates.appointmentStatus = 'BOOKED';
    updates.confirmedAt = null;
    updates.confirmedBy = null;
    updates.confirmedByName = null;
  } else if (targetStatus) {
    updates.appointmentStatus = targetStatus;
  }
  const effectiveFinalStatus = updates.appointmentStatus || targetStatus;
  if (effectiveFinalStatus === 'CONFIRMED' && currentStatus !== 'CONFIRMED') {
    updates.confirmedAt = now;
    updates.confirmedBy = String(actingUser.id);
    updates.confirmedByName = actingUser.name || actingUser.role || 'Staff';
  }
  if (isRescheduling) {
    const prevDateObj =
      current.appointmentDate && typeof current.appointmentDate.toDate === 'function'
        ? current.appointmentDate.toDate()
        : current.appointmentDate
        ? new Date(current.appointmentDate)
        : null;
    updates.rescheduledFrom = {
      appointmentDate: prevDateObj && !Number.isNaN(prevDateObj.getTime()) ? prevDateObj.toISOString().split('T')[0] : null,
      appointmentTime: current.appointmentTime || null,
      rescheduledAt: now.toDate().toISOString(),
      rescheduledBy: String(actingUser.id)
    };
  }
  if (updateData.appointmentDate) {
    updates.appointmentDate = admin.firestore.Timestamp.fromDate(
      new Date(updateData.appointmentDate)
    );
  }
  if (updateData.appointmentTime) {
    updates.appointmentTime = String(updateData.appointmentTime).trim();
  }
  if (updateData.notes !== undefined) {
    updates.notes = String(updateData.notes).trim();
  }
  const reasonText = updateData.cancellationReason ?? updateData.reason;
  if (reasonText !== undefined) {
    updates.cancellationReason = String(reasonText).trim();
  }

  await docRef.update(updates);

  const auditAction = isRescheduling
    ? 'RESCHEDULE_APPOINTMENT'
    : targetStatus !== currentStatus
    ? `${targetStatus}_APPOINTMENT`
    : 'UPDATE_APPOINTMENT';

  await recordAuditLog({
    userId: actingUser.id,
    action: auditAction,
    entity: 'appointments',
    entityId: String(id),
    metadata: {
      previousStatus: currentStatus,
      newStatus: targetStatus,
      rescheduled: isRescheduling,
      reason: updates.cancellationReason || null
    }
  });

  if (current.donorId && (isRescheduling || targetStatus !== currentStatus)) {
    const updatedSnap = await docRef.get();
    const updatedData = updatedSnap.data();
    const dateStr =
      updatedData.appointmentDate && typeof updatedData.appointmentDate.toDate === 'function'
        ? updatedData.appointmentDate.toDate().toISOString().split('T')[0]
        : '';
    const msg = isRescheduling
      ? `Your donation appointment has been rescheduled to ${dateStr || 'the updated date'} at ${updatedData.appointmentTime || ''}.`
      : updates.cancellationReason
      ? `Your donation appointment status changed to ${targetStatus}: ${updates.cancellationReason}`
      : `Your donation appointment status has been updated to ${targetStatus}.`;

    await createNotification({
      userId: current.donorId,
      title: isRescheduling ? 'Appointment Rescheduled' : `Appointment ${targetStatus}`,
      message: msg,
      type: isRescheduling ? 'APPOINTMENT_RESCHEDULED' : `APPOINTMENT_${targetStatus}`
    });
  }

  return await getAppointmentById(id);
};

const cancelAppointment = async (id, actingUser = { id: 'SYSTEM', role: 'ADMIN' }, reason = '') => {
  return await updateAppointment(
    id,
    { appointmentStatus: 'CANCELLED', ...(reason ? { cancellationReason: reason } : {}) },
    actingUser
  );
};

module.exports = {
  ALLOWED_APPOINTMENT_TRANSITIONS,
  createAppointment,
  getAppointments,
  getAppointmentById,
  updateAppointment,
  cancelAppointment
};
