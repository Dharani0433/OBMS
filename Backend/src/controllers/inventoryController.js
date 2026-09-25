const inventoryService = require('../services/inventoryService');
const { sendSuccess, sendCreated, sendBadRequest } = require('../utils/response');

/**
 * Get all blood inventory with optional filtering
 */
const getInventory = async (req, res, next) => {
  try {
    const { bloodGroup, component, bloodBankId, excludeExpired } = req.query;
    const inventory = await inventoryService.getAllInventory({
      bloodGroup,
      component,
      bloodBankId,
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
    const { blood_group, component, units_available, collection_date, expiry_date, blood_bank_id, status } = req.body;

    if (!blood_group || units_available === undefined || !blood_bank_id) {
      return sendBadRequest(res, 'blood_group, units_available, and blood_bank_id are required');
    }

    const item = await inventoryService.addInventory({
      blood_group,
      component,
      units_available,
      collection_date,
      expiry_date,
      blood_bank_id,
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
