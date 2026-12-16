const inventoryService = require('../services/inventoryService');
const { sendSuccess, sendCreated, sendBadRequest, sendForbidden } = require('../utils/response');
const { ROLES, BLOOD_BANK_OPERATORS } = require('../middleware/roleMiddleware');

const resolveInventoryReadFilters = (req) => {
  const {
    bloodGroup,
    blood_group,
    component,
    componentType,
    bloodBankId,
    blood_bank_id,
    excludeExpired,
    status,
    city,
    state,
    pincode,
    search,
    minQuantity
  } = req.query;

  const isPrivileged =
    req.user && BLOOD_BANK_OPERATORS.includes(String(req.user.role || '').toUpperCase());

  let scopedBankId = bloodBankId || blood_bank_id;
  if (req.user && (req.user.role === ROLES.STAFF || req.user.role === ROLES.BLOOD_BANK)) {
    if (!req.user.bloodBankId) {
      return { error: 'Staff account is not assigned to a blood bank.' };
    }
    scopedBankId = req.user.bloodBankId;
  }

  return {
    filters: {
      bloodGroup: bloodGroup || blood_group,
      component: componentType || component,
      bloodBankId: scopedBankId,
      status,
      city,
      state,
      pincode,
      search,
      minQuantity,
      excludeExpired: excludeExpired === 'true',
      publicOnly: !isPrivileged
    }
  };
};

const getInventory = async (req, res, next) => {
  try {
    const resolved = resolveInventoryReadFilters(req);
    if (resolved.error) {
      return sendForbidden(res, resolved.error);
    }

    const inventory = await inventoryService.getAllInventory(resolved.filters);
    return sendSuccess(res, 'Blood inventory retrieved successfully', inventory);
  } catch (error) {
    next(error);
  }
};

const getInventoryByGroup = async (req, res, next) => {
  try {
    const resolved = resolveInventoryReadFilters(req);
    if (resolved.error) {
      return sendForbidden(res, resolved.error);
    }
    const { bloodGroup } = req.params;
    const inventory = await inventoryService.getInventoryByBloodGroup(bloodGroup, resolved.filters);
    return sendSuccess(res, `Inventory for blood group ${bloodGroup} retrieved`, inventory);
  } catch (error) {
    next(error);
  }
};

const createInventory = async (req, res, next) => {
  try {
    const {
      blood_group,
      bloodGroup,
      component,
      componentType,
      units_available,
      quantity,
      collection_date,
      collectedDate,
      expiry_date,
      expiryDate,
      blood_bank_id,
      bloodBankId,
      batchNumber,
      status,
      screeningPassed,
      ttiCleared
    } = req.body;

    const chosenGroup = bloodGroup || blood_group;
    const chosenBankId = bloodBankId || blood_bank_id;
    const chosenQty = quantity !== undefined ? quantity : units_available;

    if (!chosenGroup || chosenQty === undefined || !chosenBankId) {
      return sendBadRequest(res, 'bloodGroup, quantity/units, and bloodBankId are required fields');
    }

    const item = await inventoryService.addInventory(
      {
        bloodGroup: chosenGroup,
        componentType: componentType || component,
        quantity: chosenQty,
        collectedDate: collectedDate || collection_date,
        expiryDate: expiryDate || expiry_date,
        bloodBankId: chosenBankId,
        batchNumber,
        status,
        screeningPassed,
        ttiCleared
      },
      req.user
    );

    return sendCreated(res, 'Blood inventory added successfully', item);
  } catch (error) {
    next(error);
  }
};

const updateInventory = async (req, res, next) => {
  try {
    const { id } = req.params;
    const updated = await inventoryService.updateInventory(id, req.body, req.user);
    return sendSuccess(res, 'Blood inventory updated successfully', updated);
  } catch (error) {
    next(error);
  }
};

const releaseInventory = async (req, res, next) => {
  try {
    const { id } = req.params;
    const released = await inventoryService.releaseQuarantinedInventory(id, req.body, req.user);
    return sendSuccess(res, 'Blood inventory cleared screening and released to AVAILABLE', released);
  } catch (error) {
    next(error);
  }
};

const deleteInventory = async (req, res, next) => {
  try {
    const { id } = req.params;
    await inventoryService.deleteInventory(id, req.user);
    return sendSuccess(res, `Blood inventory record ${id} deleted successfully`);
  } catch (error) {
    next(error);
  }
};

const getInventoryAlerts = async (req, res, next) => {
  try {
    let scopedBankId = req.query.bloodBankId || null;
    if (req.user && (req.user.role === ROLES.STAFF || req.user.role === ROLES.BLOOD_BANK)) {
      if (!req.user.bloodBankId) {
        return sendForbidden(res, 'Staff account is not assigned to a blood bank.');
      }
      scopedBankId = req.user.bloodBankId;
    }
    const alerts = await inventoryService.getInventoryAlerts({
      bloodBankId: scopedBankId,
      expiringWithinDays: req.query.days,
      lowStockThreshold: req.query.lowThreshold
    });
    return sendSuccess(res, 'Inventory alerts retrieved successfully', alerts);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getInventory,
  getInventoryAlerts,
  getInventoryByGroup,
  createInventory,
  updateInventory,
  releaseInventory,
  deleteInventory
};
