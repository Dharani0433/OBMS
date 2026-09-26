const { admin, db } = require('../config/firebase');
const { sendSuccess, sendCreated, sendNotFound, sendBadRequest } = require('../utils/response');
const { toIsoString } = require('../services/authService');

const BLOOD_BANKS_COLLECTION = 'bloodBanks';
const BLOOD_INVENTORY_COLLECTION = 'bloodInventory';

/**
 * Helper to compute available blood units for a blood bank
 */
const getAvailableUnitsForBank = async (bankId) => {
  try {
    const now = admin.firestore.Timestamp.now();
    const inventorySnapshot = await db.collection(BLOOD_INVENTORY_COLLECTION)
      .where('bloodBankId', '==', bankId)
      .where('status', '==', 'AVAILABLE')
      .get();

    let totalUnits = 0;
    inventorySnapshot.forEach(doc => {
      const data = doc.data();
      const expiry = data.expiryDate;
      // Exclude expired inventory
      const isExpired = expiry && (typeof expiry.toDate === 'function' ? expiry.toDate() : new Date(expiry)) < new Date();
      if (!isExpired) {
        totalUnits += (Number(data.quantity) || 0);
      }
    });
    return totalUnits;
  } catch (_) {
    return 0;
  }
};

/**
 * Format blood bank document for client response with compatibility
 */
const formatBloodBank = (docId, data, availableUnits = 0) => {
  const addressStr = typeof data.address === 'object' && data.address !== null
    ? [data.address.street, data.address.city, data.address.state, data.address.pincode].filter(Boolean).join(', ')
    : (data.address || '');

  return {
    id: docId,
    bankId: docId,
    name: data.name,
    address: typeof data.address === 'string' ? data.address : addressStr,
    rawAddress: data.address,
    formattedAddress: addressStr,
    city: data.city || (data.address && data.address.city) || '',
    state: data.state || (data.address && data.address.state) || '',
    pincode: (data.address && data.address.pincode) || '',
    contactNumber: data.contactNumber || data.phone || '',
    phone: data.contactNumber || data.phone || '',
    email: data.email || null,
    operatingStatus: data.operatingStatus || 'OPEN',
    operating_status: data.operatingStatus || 'OPEN',
    operatingHours: data.operatingHours || null,
    isActive: data.isActive !== false,
    availableUnits,
    available_units: availableUnits,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt)
  };
};

/**
 * Get all blood banks with optional filtering
 */
const getAllBloodBanks = async (req, res, next) => {
  try {
    const { city, state, status, search } = req.query;

    let queryRef = db.collection(BLOOD_BANKS_COLLECTION);
    const snapshot = await queryRef.get();

    let bloodBanks = [];

    for (const doc of snapshot.docs) {
      const data = doc.data();

      // Client query filters
      if (city && !String(data.city || '').toLowerCase().includes(city.toLowerCase())) {
        continue;
      }
      if (state && !String(data.state || '').toLowerCase().includes(state.toLowerCase())) {
        continue;
      }
      if (status && String(data.operatingStatus || '').toUpperCase() !== status.toUpperCase()) {
        continue;
      }
      if (search) {
        const searchLower = search.toLowerCase();
        const matchesName = String(data.name || '').toLowerCase().includes(searchLower);
        const matchesCity = String(data.city || '').toLowerCase().includes(searchLower);
        if (!matchesName && !matchesCity) continue;
      }

      const availableUnits = await getAvailableUnitsForBank(doc.id);
      bloodBanks.push(formatBloodBank(doc.id, data, availableUnits));
    }

    // Sort by name
    bloodBanks.sort((a, b) => a.name.localeCompare(b.name));

    return sendSuccess(res, 'Blood banks retrieved successfully', bloodBanks);
  } catch (error) {
    next(error);
  }
};

/**
 * Get blood bank details by ID
 */
const getBloodBankById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const docRef = db.collection(BLOOD_BANKS_COLLECTION).doc(String(id));
    const doc = await docRef.get();

    if (!doc.exists) {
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
 * Create a new blood bank record
 */
const createBloodBank = async (req, res, next) => {
  try {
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
      operatingHours
    } = req.body;

    const contact = contactNumber || phone;
    const finalCity = city || (typeof address === 'object' ? address.city : '');

    if (!name || !finalCity || !contact) {
      return sendBadRequest(res, 'Name, city, and contact number/phone are required fields for a blood bank');
    }

    const now = admin.firestore.Timestamp.now();
    const docRef = db.collection(BLOOD_BANKS_COLLECTION).doc();
    const bankId = docRef.id;

    let addressObj = typeof address === 'object' ? address : {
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
      operatingStatus: operatingStatus || operating_status || 'OPEN',
      operatingHours: operatingHours || null,
      isActive: true,
      createdAt: now,
      updatedAt: now
    };

    await docRef.set(newBankData);

    const formatted = formatBloodBank(bankId, newBankData, 0);
    return sendCreated(res, 'Blood bank created successfully', formatted);
  } catch (error) {
    next(error);
  }
};

/**
 * Update an existing blood bank record
 */
const updateBloodBank = async (req, res, next) => {
  try {
    const { id } = req.params;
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
      isActive
    } = req.body;

    const now = admin.firestore.Timestamp.now();
    const updates = { updatedAt: now };

    if (name) updates.name = name.trim();
    if (city) updates.city = city.trim();
    if (state !== undefined) updates.state = state.trim();
    if (contactNumber || phone) updates.contactNumber = String(contactNumber || phone).trim();
    if (email !== undefined) updates.email = email ? String(email).trim().toLowerCase() : '';
    if (operatingStatus || operating_status) updates.operatingStatus = operatingStatus || operating_status;
    if (operatingHours !== undefined) updates.operatingHours = operatingHours;
    if (isActive !== undefined) updates.isActive = Boolean(isActive);

    if (address !== undefined) {
      updates.address = typeof address === 'object' ? address : {
        street: address,
        city: city || doc.data().city,
        state: state || doc.data().state,
        pincode: pincode || ''
      };
    }

    await docRef.update(updates);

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
