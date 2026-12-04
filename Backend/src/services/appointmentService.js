const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { toIsoString } = require('./authService');
const { recordAuditLog } = require('./auditService');
const { isAuthorizedForBloodBank, ROLES } = require('../middleware/roleMiddleware');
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
    notes: data.notes || '',
    donorName: donorInfo ? donorInfo.name : null,
    donorPhone: donorInfo ? donorInfo.phone : null,
    bloodBankName: bankInfo ? bankInfo.name : null,
    bloodBankCity: bankInfo ? bankInfo.city : null,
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

  // Validate donor existence
  const userDoc = await db.collection(USERS_COLLECTION).doc(chosenDonorId).get();
  const donorDoc = await db.collection(DONORS_COLLECTION).doc(chosenDonorId).get();
  if (!userDoc.exists && !donorDoc.exists) {
    const error = new Error(`Donor with ID ${chosenDonorId} not found`);
    error.statusCode = 404;
    throw error;
  }

  // Validate blood bank existence, verification, non-test eligibility & open/active status
  const bankDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(chosenBankId).get();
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

  const existingSnap = await db
    .collection(APPOINTMENTS_COLLECTION)
    .where('donorId', '==', chosenDonorId)
    .where('bloodBankId', '==', chosenBankId)
    .get();

  let hasDuplicate = false;
  existingSnap.forEach((dDoc) => {
    const d = dDoc.data();
    const st = String(d.appointmentStatus || '').toUpperCase();
    const dDate =
      d.appointmentDate && typeof d.appointmentDate.toDate === 'function'
        ? d.appointmentDate.toDate().toISOString().split('T')[0]
        : d.appointmentDate
        ? new Date(d.appointmentDate).toISOString().split('T')[0]
        : null;
    if ((st === 'BOOKED' || st === 'CONFIRMED') && dDate === dateKey && d.appointmentTime === chosenTime) {
      hasDuplicate = true;
    }
  });

  if (hasDuplicate) {
    const error = new Error(
      `An active appointment already exists on ${dateKey} at ${chosenTime} for this blood bank.`
    );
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
  if (actingUser.role === ROLES.DONOR) {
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
  if (actingUser.role === ROLES.DONOR && STAFF_ONLY_STATUSES.includes(targetStatus)) {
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

  const updates = {
    updatedAt: admin.firestore.Timestamp.now()
  };

  if (targetStatus) updates.appointmentStatus = targetStatus;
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

  await docRef.update(updates);

  await recordAuditLog({
    userId: actingUser.id,
    action: 'UPDATE_APPOINTMENT',
    entity: 'appointments',
    entityId: String(id),
    metadata: { previousStatus: currentStatus, newStatus: targetStatus }
  });

  const updatedDoc = await docRef.get();
  return formatAppointment(id, updatedDoc.data());
};

const cancelAppointment = async (id, actingUser = { id: 'SYSTEM', role: 'ADMIN' }) => {
  return await updateAppointment(id, { appointmentStatus: 'CANCELLED' }, actingUser);
};

module.exports = {
  ALLOWED_APPOINTMENT_TRANSITIONS,
  createAppointment,
  getAppointments,
  getAppointmentById,
  updateAppointment,
  cancelAppointment
};
