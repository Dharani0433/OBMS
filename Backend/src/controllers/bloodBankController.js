const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { sendSuccess, sendCreated, sendNotFound, sendBadRequest, sendForbidden } = require('../utils/response');
const { toIsoString } = require('../services/authService');
const { isAuthorizedForBloodBank, ROLES, BLOOD_BANK_OPERATORS } = require('../middleware/roleMiddleware');
const { recordAuditLog } = require('../services/auditService');
const { isKnownTestFacility } = require('../utils/facilityUtils');

const BLOOD_BANKS_COLLECTION = 'bloodBanks';
const BLOOD_INVENTORY_COLLECTION = 'bloodInventory';

/**
 * Compute available, unexpired, cleared blood units for a blood bank
 */
const getAvailableUnitsForBank = async (bankId) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const inventorySnapshot = await db
      .collection(BLOOD_INVENTORY_COLLECTION)
      .where('bloodBankId', '==', bankId)
      .where('status', '==', 'AVAILABLE')
      .get();

    let totalUnits = 0;
    inventorySnapshot.forEach((doc) => {
      const data = doc.data();
      if (data.screeningStatus !== 'CLEARED') return;
      const expiry = data.expiryDate;
      const expDate = expiry
        ? typeof expiry.toDate === 'function'
          ? expiry.toDate()
          : new Date(expiry)
        : null;
      if (!expDate || expDate >= today) {
        totalUnits += Number(data.quantity) || 0;
      }
    });
    return totalUnits;
  } catch (_) {
    return 0;
  }
};

const formatBloodBank = (docId, data, availableUnits = 0) => {
  const addr = data.address;
  const addressStr =
    typeof addr === 'object' && addr !== null
      ? [addr.street || addr.line1, addr.city, addr.state, addr.pincode || addr.postalCode]
          .filter(Boolean)
          .join(', ')
      : addr || '';

  return {
    id: docId,
    bankId: docId,
    name: data.name,
    address: typeof addr === 'string' ? addr : addressStr,
    rawAddress: addr,
    formattedAddress: addressStr,
    city: data.city || (addr && addr.city) || '',
    state: data.state || (addr && addr.state) || '',
    pincode: (addr && (addr.pincode || addr.postalCode)) || '',
    contactNumber: data.contactNumber || data.phone || '',
    phone: data.contactNumber || data.phone || '',
    email: data.email || null,
    operatingStatus: data.operatingStatus || 'OPEN',
    operating_status: data.operatingStatus || 'OPEN',
    operatingHours: data.operatingHours || null,
    isVerified: data.isVerified === true,
    verificationStatus: data.isVerified === true ? 'VERIFIED' : 'UNVERIFIED',
    isTestFacility: isKnownTestFacility(docId, data),
    isActive: data.isActive !== false,
    availableUnits,
    available_units: availableUnits,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt)
  };
};

const getAllAvailableUnitsByBank = async () => {
  const snapshot = await db
    .collection(BLOOD_INVENTORY_COLLECTION)
    .where('status', '==', 'AVAILABLE')
    .get();

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const totals = new Map();

  snapshot.forEach((doc) => {
    const inv = doc.data();
    if (inv.screeningStatus !== 'CLEARED') return;
    const exp =
      inv.expiryDate && typeof inv.expiryDate.toDate === 'function'
        ? inv.expiryDate.toDate()
        : inv.expiryDate
        ? new Date(inv.expiryDate)
        : null;
    if (exp && !Number.isNaN(exp.getTime()) && exp < today) return;
    const bankId = String(inv.bloodBankId || '');
    if (!bankId) return;
    totals.set(bankId, (totals.get(bankId) || 0) + (Number(inv.quantity) || 0));
  });

  return totals;
};

const getAllBloodBanks = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const { city, state, status, search, verifiedOnly } = req.query;
    const isOperator = Boolean(req.user && BLOOD_BANK_OPERATORS.includes(req.user.role));

    const [snapshot, unitsByBank] = await Promise.all([
      db.collection(BLOOD_BANKS_COLLECTION).get(),
      getAllAvailableUnitsByBank()
    ]);
    const bloodBanks = [];

    for (const doc of snapshot.docs) {
      const data = doc.data();

      // Hide deactivated blood banks from public listings
      if (data.isActive === false) continue;

      // Never present known fixture/test banks publicly as legitimate facilities
      if (!isOperator && isKnownTestFacility(doc.id, data)) continue;

      if (verifiedOnly === 'true' && data.isVerified !== true) {
        continue;
      }
      if (city && !String(data.city || '').toLowerCase().includes(String(city).toLowerCase())) {
        continue;
      }
      if (state && !String(data.state || '').toLowerCase().includes(String(state).toLowerCase())) {
        continue;
      }
      if (
        status &&
        String(data.operatingStatus || '').toUpperCase() !== String(status).toUpperCase()
      ) {
        continue;
      }
      if (search) {
        const searchLower = String(search).toLowerCase();
        const matchesName = String(data.name || '').toLowerCase().includes(searchLower);
        const matchesCity = String(data.city || '').toLowerCase().includes(searchLower);
        if (!matchesName && !matchesCity) continue;
      }

      const availableUnits = unitsByBank.get(doc.id) || 0;
      bloodBanks.push(formatBloodBank(doc.id, data, availableUnits));
    }

    bloodBanks.sort((a, b) => a.name.localeCompare(b.name));

    return sendSuccess(res, 'Blood banks retrieved successfully', bloodBanks);
  } catch (error) {
    next(error);
  }
};

const getBloodBankById = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const { id } = req.params;
    const docRef = db.collection(BLOOD_BANKS_COLLECTION).doc(String(id));
    const doc = await docRef.get();

    if (!doc.exists || doc.data().isActive === false) {
      return sendNotFound(res, `Blood bank with ID ${id} not found`);
    }

    const isOperator = Boolean(req.user && BLOOD_BANK_OPERATORS.includes(req.user.role));
    if (!isOperator && isKnownTestFacility(doc.id, doc.data())) {
      return sendNotFound(res, `Blood bank with ID ${id} not found`);
    }

    const availableUnits = await getAvailableUnitsForBank(doc.id);
    const result = formatBloodBank(doc.id, doc.data(), availableUnits);

    return sendSuccess(res, 'Blood bank details retrieved successfully', result);
  } catch (error) {
    next(error);
  }
};

/**
 * Create a new blood bank record (ADMIN only)
 */
const createBloodBank = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const {
      name,
      address,
      city,
      state,
      pincode,
      phone,
      contactNumber,
      email,
      operatingStatus,
      operating_status,
      operatingHours,
      isVerified
    } = req.body;

    const contact = contactNumber || phone;
    const finalCity = city || (typeof address === 'object' ? address.city : '');

    if (!name || !finalCity || !contact) {
      return sendBadRequest(
        res,
        'Name, city, and contact number/phone are required fields for a blood bank'
      );
    }

    const isTestBankName = isKnownTestFacility('', { name: name.trim() });
    if (isTestBankName && isVerified === true) {
      return sendBadRequest(
        res,
        'Known test or fixture blood banks cannot be marked as verified operational facilities.'
      );
    }

    const now = admin.firestore.Timestamp.now();
    const docRef = db.collection(BLOOD_BANKS_COLLECTION).doc();
    const bankId = docRef.id;

    const addressObj =
      typeof address === 'object'
        ? address
        : {
            street: address || '',
            city: finalCity,
            state: state || '',
            pincode: pincode || ''
          };

    const newBankData = {
      bankId,
      name: name.trim(),
      address: addressObj,
      city: finalCity.trim(),
      state: (state || (addressObj && addressObj.state) || '').trim(),
      contactNumber: String(contact).trim(),
      email: email ? String(email).trim().toLowerCase() : '',
      operatingStatus: String(operatingStatus || operating_status || 'OPEN').toUpperCase(),
      operatingHours: operatingHours || null,
      isVerified: req.user.role === ROLES.ADMIN ? (!isTestBankName && isVerified !== false) : false,
      isActive: true,
      createdAt: now,
      updatedAt: now
    };

    await docRef.set(newBankData);

    await recordAuditLog({
      userId: req.user.id,
      action: 'CREATE_BLOOD_BANK',
      entity: 'bloodBanks',
      entityId: bankId,
      metadata: { name: newBankData.name, isVerified: newBankData.isVerified }
    });

    const formatted = formatBloodBank(bankId, newBankData, 0);
    return sendCreated(res, 'Blood bank created successfully', formatted);
  } catch (error) {
    next(error);
  }
};

/**
 * Update blood bank record.
 * ADMIN can update any bank (including isVerified / isActive).
 * STAFF / BLOOD_BANK can update only their assigned blood bank's operational details.
 */
const updateBloodBank = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const { id } = req.params;

    if (!isAuthorizedForBloodBank(req.user, id)) {
      return sendForbidden(
        res,
        'Access denied. Staff can only modify their assigned blood bank.'
      );
    }

    const docRef = db.collection(BLOOD_BANKS_COLLECTION).doc(String(id));
    const doc = await docRef.get();

    if (!doc.exists) {
      return sendNotFound(res, `Blood bank with ID ${id} not found`);
    }

    const {
      name,
      address,
      city,
      state,
      pincode,
      phone,
      contactNumber,
      email,
      operatingStatus,
      operating_status,
      operatingHours,
      isActive,
      isVerified
    } = req.body;

    if (
      req.user.role !== ROLES.ADMIN &&
      (isVerified !== undefined || isActive !== undefined)
    ) {
      return sendForbidden(
        res,
        'Only administrators may modify blood bank verification or active status.'
      );
    }

    const now = admin.firestore.Timestamp.now();
    const updates = { updatedAt: now };

    if (name) updates.name = name.trim();
    if (city) updates.city = city.trim();
    if (state !== undefined) updates.state = String(state).trim();
    if (contactNumber || phone) updates.contactNumber = String(contactNumber || phone).trim();
    if (email !== undefined) updates.email = email ? String(email).trim().toLowerCase() : '';
    if (operatingStatus || operating_status) {
      updates.operatingStatus = String(operatingStatus || operating_status).toUpperCase();
    }
    if (operatingHours !== undefined) updates.operatingHours = operatingHours;

    if (req.user.role === ROLES.ADMIN) {
      if (isActive !== undefined) updates.isActive = Boolean(isActive);
      if (isVerified !== undefined) {
        const nextVerified = Boolean(isVerified);
        const existingData = doc.data();
        if (nextVerified && isKnownTestFacility(doc.id, { ...existingData, name: name ? name.trim() : existingData.name })) {
          return sendBadRequest(
            res,
            'Known test or fixture blood banks cannot be marked as verified operational facilities.'
          );
        }
        updates.isVerified = nextVerified;
      }
    }

    if (address !== undefined) {
      updates.address =
        typeof address === 'object'
          ? address
          : {
              street: address,
              city: city || doc.data().city,
              state: state || doc.data().state,
              pincode: pincode || ''
            };
    }

    await docRef.update(updates);

    await recordAuditLog({
      userId: req.user.id,
      action: 'UPDATE_BLOOD_BANK',
      entity: 'bloodBanks',
      entityId: String(id),
      metadata: { updatedFields: Object.keys(updates) }
    });

    const updatedDoc = await docRef.get();
    const availableUnits = await getAvailableUnitsForBank(doc.id);
    const formatted = formatBloodBank(doc.id, updatedDoc.data(), availableUnits);

    return sendSuccess(res, 'Blood bank updated successfully', formatted);
  } catch (error) {
    next(error);
  }
};

const DEFAULT_DONATION_SLOTS = ['09:00', '10:00', '11:00', '12:00', '14:00', '15:00', '16:00'];

const getBloodBankSlots = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const { id } = req.params;
    const requestedDate = req.query.date ? String(req.query.date).split('T')[0] : new Date().toISOString().split('T')[0];

    const docRef = db.collection(BLOOD_BANKS_COLLECTION).doc(String(id));
    const [bankDoc, apptsSnap] = await Promise.all([
      docRef.get(),
      db.collection('appointments').where('bloodBankId', '==', String(id)).get()
    ]);

    if (!bankDoc.exists || bankDoc.data().isActive === false) {
      return sendNotFound(res, `Blood bank with ID ${id} not found`);
    }
    const bank = bankDoc.data();
    const cfg = bank.appointmentConfig || {};
    const slotTimes = Array.isArray(cfg.slots) && cfg.slots.length > 0 ? cfg.slots : DEFAULT_DONATION_SLOTS;
    const capacityPerSlot = Math.max(1, Number(cfg.capacityPerSlot) || 4);
    const blackoutDates = Array.isArray(cfg.blackoutDates) ? cfg.blackoutDates : [];
    const isClosedDate = blackoutDates.includes(requestedDate) || String(bank.operatingStatus || 'OPEN').toUpperCase() === 'CLOSED';

    const bookedCounts = new Map();
    apptsSnap.forEach((d) => {
      const a = d.data();
      const st = String(a.appointmentStatus || a.status || '').toUpperCase();
      if (!['BOOKED', 'SCHEDULED', 'CONFIRMED'].includes(st)) return;
      const rawDate = a.appointmentDate;
      const dateIso =
        rawDate && typeof rawDate.toDate === 'function'
          ? rawDate.toDate().toISOString().split('T')[0]
          : rawDate
          ? new Date(rawDate).toISOString().split('T')[0]
          : null;
      if (dateIso === requestedDate) {
        const slotKey = String(a.appointmentTime || '09:00').trim();
        bookedCounts.set(slotKey, (bookedCounts.get(slotKey) || 0) + 1);
      }
    });

    const slots = slotTimes.map((time) => {
      const booked = bookedCounts.get(time) || 0;
      const remaining = isClosedDate ? 0 : Math.max(0, capacityPerSlot - booked);
      return { time, capacity: capacityPerSlot, booked, remaining, available: remaining > 0 };
    });

    return sendSuccess(res, 'Blood bank appointment slots retrieved', {
      bloodBankId: String(id),
      bloodBankName: bank.name || '',
      date: requestedDate,
      isClosedDate,
      capacityPerSlot,
      slots
    });
  } catch (error) {
    next(error);
  }
};

const updateBloodBankSlots = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const { id } = req.params;
    const docRef = db.collection(BLOOD_BANKS_COLLECTION).doc(String(id));
    const doc = await docRef.get();
    if (!doc.exists) {
      return sendNotFound(res, `Blood bank with ID ${id} not found`);
    }
    if (req.user.role !== ROLES.ADMIN && !isAuthorizedForBloodBank(req.user, String(id))) {
      return sendForbidden(res, 'You are not authorized to configure slots for this blood bank.');
    }

    const { slots, capacityPerSlot, blackoutDates } = req.body || {};
    const existingCfg = doc.data().appointmentConfig || {};
    const nextCfg = {
      slots: Array.isArray(slots) && slots.length > 0
        ? slots.map((s) => String(s).trim()).filter((s) => /^\d{2}:\d{2}$/.test(s))
        : existingCfg.slots || DEFAULT_DONATION_SLOTS,
      capacityPerSlot: capacityPerSlot !== undefined
        ? Math.min(Math.max(Number(capacityPerSlot) || 1, 1), 50)
        : existingCfg.capacityPerSlot || 4,
      blackoutDates: Array.isArray(blackoutDates)
        ? blackoutDates.map((d) => String(d).split('T')[0]).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        : existingCfg.blackoutDates || []
    };

    await docRef.update({
      appointmentConfig: nextCfg,
      updatedAt: admin.firestore.Timestamp.now()
    });

    await recordAuditLog({
      userId: req.user.id,
      action: 'UPDATE_BLOOD_BANK_SLOTS',
      entity: 'bloodBanks',
      entityId: String(id),
      metadata: { slotCount: nextCfg.slots.length, capacityPerSlot: nextCfg.capacityPerSlot }
    });

    return sendSuccess(res, 'Appointment slots updated successfully', nextCfg);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getAllBloodBanks,
  getBloodBankById,
  createBloodBank,
  updateBloodBank,
  getBloodBankSlots,
  updateBloodBankSlots
};
