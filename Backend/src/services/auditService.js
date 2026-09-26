const { admin, db } = require('../config/firebase');

const AUDIT_COLLECTION = 'auditLogs';

/**
 * Record an audit log entry in Firestore
 * @param {Object} entry
 * @param {string} entry.userId - User who performed the action
 * @param {string} entry.action - E.g. 'CREATE_REQUEST', 'APPROVE_REQUEST', 'COMPLETE_DONATION'
 * @param {string} entry.entity - E.g. 'bloodRequests', 'donations', 'bloodInventory'
 * @param {string} entry.entityId - ID of the affected document
 * @param {Object} entry.metadata - Additional details (never store passwords or sensitive keys)
 */
const recordAuditLog = async ({ userId = 'SYSTEM', action, entity, entityId, metadata = {} }) => {
  try {
    const docRef = db.collection(AUDIT_COLLECTION).doc();
    const now = admin.firestore.Timestamp.now();

    await docRef.set({
      logId: docRef.id,
      userId: String(userId),
      action: String(action),
      entity: String(entity),
      entityId: String(entityId || ''),
      metadata,
      timestamp: now,
      createdAt: now
    });
  } catch (error) {
    // Non-blocking failure for auditing to ensure business flow continues
    console.warn(`[Audit Warning] Failed to write audit log: ${error.message}`);
  }
};

module.exports = {
  recordAuditLog
};
