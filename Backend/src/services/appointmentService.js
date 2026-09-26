const { admin, db } = require('../config/firebase');
const { toIsoString } = require('./authService');

const APPOINTMENTS_COLLECTION = 'appointments';
const USERS_COLLECTION = 'users';
const BLOOD_BANKS_COLLECTION = 'bloodBanks';

/**
 * Format appointment document with rich info
 */
const formatAppointment = (docId, data, donorInfo = null, bankInfo = null) => {
  const appointmentDate = data.appointmentDate && typeof data.appointmentDate.toDate === 'function'
    ? data.appointmentDate.toDate()
    : (data.appointmentDate ? new Date(data.appointmentDate) : null);

  return {
    id: docId,
    appointmentId: docId,
    donorId: data.donorId,
    bloodBankId: data.bloodBankId,
    appointmentDate: appointmentDate ? appointmentDate.toISOString().split('T')[0] : null,
    appointmentTime: data.appointmentTime || '',
    appointmentStatus: data.appointmentStatus || 'BOOKED',
    status: data.appointmentStatus || 'BOOKED',
    notes: data.notes || '',
    donorName: donorInfo ? donorInfo.name : null,
    donorPhone: donorInfo ? donorInfo.phone : null,
    bloodBankName: bankInfo ? bankInfo.name : null,
    bloodBankCity: bankInfo ? bankInfo.city : null,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt)
  };
};

/**
 * Create a new appointment
 */
const createAppointment = async ({
  donorId,
  bloodBankId,
  appointmentDate,
  appointmentTime,
  notes = ''
}) => {
  if (!donorId || !bloodBankId || !appointmentDate || !appointmentTime) {
    const error = new Error('donorId, bloodBankId, appointmentDate, and appointmentTime are required');
    error.statusCode = 400;
    throw error;
  }

  const now = admin.firestore.Timestamp.now();
  const docRef = db.collection(APPOINTMENTS_COLLECTION).doc();
  const appointmentId = docRef.id;

  const apptDateObj = new Date(appointmentDate);

  const docData = {
    appointmentId,
    donorId: String(donorId),
    bloodBankId: String(bloodBankId),
    appointmentDate: admin.firestore.Timestamp.fromDate(apptDateObj),
    appointmentTime: String(appointmentTime).trim(),
    appointmentStatus: 'BOOKED',
    notes: notes || '',
    createdAt: now,
    updatedAt: now
  };

  await docRef.set(docData);

  return formatAppointment(appointmentId, docData);
};

/**
 * Get appointments with filters
 */
const getAppointments = async (filters = {}) => {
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
    const formatted = formatAppointment(doc.id, data, donorsMap[data.donorId], banksMap[data.bloodBankId]);

    if (filters.status) {
      if (formatted.appointmentStatus.toUpperCase() !== String(filters.status).toUpperCase()) return;
    }

    list.push(formatted);
  });

  // Sort by appointment date descending
  list.sort((a, b) => {
    if (!a.appointmentDate) return 1;
    if (!b.appointmentDate) return -1;
    return new Date(b.appointmentDate) - new Date(a.appointmentDate);
  });

  return list;
};

/**
 * Get appointment by ID
 */
const getAppointmentById = async (id) => {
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

/**
 * Update appointment
 */
const updateAppointment = async (id, updateData) => {
  const docRef = db.collection(APPOINTMENTS_COLLECTION).doc(String(id));
  const doc = await docRef.get();

  if (!doc.exists) {
    const error = new Error(`Appointment with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const updates = {
    updatedAt: admin.firestore.Timestamp.now()
  };

  if (updateData.appointmentStatus || updateData.status) {
    updates.appointmentStatus = (updateData.appointmentStatus || updateData.status).toUpperCase();
  }
  if (updateData.appointmentDate) {
    updates.appointmentDate = admin.firestore.Timestamp.fromDate(new Date(updateData.appointmentDate));
  }
  if (updateData.appointmentTime) {
    updates.appointmentTime = String(updateData.appointmentTime).trim();
  }
  if (updateData.notes !== undefined) {
    updates.notes = updateData.notes;
  }

  await docRef.update(updates);

  const updatedDoc = await docRef.get();
  return formatAppointment(id, updatedDoc.data());
};

/**
 * Cancel appointment
 */
const cancelAppointment = async (id) => {
  return await updateAppointment(id, { appointmentStatus: 'CANCELLED' });
};

module.exports = {
  createAppointment,
  getAppointments,
  getAppointmentById,
  updateAppointment,
  cancelAppointment
};
