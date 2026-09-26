const inventoryService = require('../services/inventoryService');
const { sendSuccess, sendCreated, sendBadRequest } = require('../utils/response');

/**
 * Get all blood inventory with optional filtering
 */
const getInventory = async (req, res, next) => {
  try {
    const { bloodGroup, blood_group, component, componentType, bloodBankId, blood_bank_id, excludeExpired, status } = req.query;
    const inventory = await inventoryService.getAllInventory({
      bloodGroup: bloodGroup || blood_group,
      component: componentType || component,
      bloodBankId: bloodBankId || blood_bank_id,
      status,
      excludeExpired: excludeExpired === 'true'
    });

    return sendSuccess(res, 'Blood inventory retrieved successfully', inventory);
  } catch (error) {
    next(error);
  }
};

/**
 * Get blood inventory by specific blood group
 */
const getInventoryByGroup = async (req, res, next) => {
  try {
    const { bloodGroup } = req.params;
    const inventory = await inventoryService.getInventoryByBloodGroup(bloodGroup);
    return sendSuccess(res, `Inventory for blood group ${bloodGroup} retrieved`, inventory);
  } catch (error) {
    next(error);
  }
};

/**
 * Add a new blood inventory record
 */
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
      status
    } = req.body;

    const chosenGroup = bloodGroup || blood_group;
    const chosenBankId = bloodBankId || blood_bank_id;
    const chosenQty = quantity !== undefined ? quantity : units_available;

    if (!chosenGroup || chosenQty === undefined || !chosenBankId) {
      return sendBadRequest(res, 'bloodGroup, quantity/units, and bloodBankId are required fields');
    }

    const item = await inventoryService.addInventory({
      bloodGroup: chosenGroup,
      componentType: componentType || component,
      quantity: chosenQty,
      collectedDate: collectedDate || collection_date,
      expiryDate: expiryDate || expiry_date,
      bloodBankId: chosenBankId,
      status
    });

    return sendCreated(res, 'Blood inventory added successfully', item);
  } catch (error) {
    next(error);
  }
};

/**
 * Update an existing blood inventory record
 */
const updateInventory = async (req, res, next) => {
  try {
    const { id } = req.params;
    const updated = await inventoryService.updateInventory(id, req.body);
    return sendSuccess(res, 'Blood inventory updated successfully', updated);
  } catch (error) {
    next(error);
  }
};

/**
 * Delete a blood inventory record
 */
const deleteInventory = async (req, res, next) => {
  try {
    const { id } = req.params;
    await inventoryService.deleteInventory(id);
    return sendSuccess(res, `Blood inventory record ${id} deleted successfully`);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getInventory,
  getInventoryByGroup,
  createInventory,
  updateInventory,
  deleteInventory
};
