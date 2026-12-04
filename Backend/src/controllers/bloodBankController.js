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

const getAllBloodBanks = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const { city, state, status, search, verifiedOnly } = req.query;
    const isOperator = Boolean(req.user && BLOOD_BANK_OPERATORS.includes(req.user.role));

    const snapshot = await db.collection(BLOOD_BANKS_COLLECTION).get();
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

      const availableUnits = await getAvailableUnitsForBank(doc.id);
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

module.exports = {
  getAllBloodBanks,
  getBloodBankById,
  createBloodBank,
  updateBloodBank
};
