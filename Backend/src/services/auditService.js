const { admin, db } = require('../config/firebase');

const AUDIT_COLLECTION = 'auditLogs';

const SENSITIVE_KEY_PATTERN = /(password|passhash|token|secret|authorization|privatekey|apikey|cookie)/i;

/**
 * Recursively sanitize audit metadata so passwords, tokens, and secrets are never persisted
 */
const sanitizeMetadata = (value) => {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map(sanitizeMetadata);
  }
  if (typeof value === 'object' && !(value instanceof Date)) {
    const cleaned = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        cleaned[k] = '[REDACTED]';
      } else {
        cleaned[k] = sanitizeMetadata(v);
      }
    }
    return cleaned;
  }
  return value;
};

/**
 * Record an immutable audit log entry in Firestore
 */
const recordAuditLog = async ({ userId = 'SYSTEM', action, entity, entityId, metadata = {} }) => {
  try {
    if (!db) return;
    const docRef = db.collection(AUDIT_COLLECTION).doc();
    const now = admin.firestore.Timestamp.now();

    await docRef.set({
      logId: docRef.id,
      userId: String(userId || 'SYSTEM'),
      action: String(action),
      entity: String(entity),
      entityId: String(entityId || ''),
      metadata: sanitizeMetadata(metadata),
      timestamp: now,
      createdAt: now
    });
  } catch (error) {
    // Non-blocking failure for auditing to ensure business flow continues
    console.warn(`[Audit Warning] Failed to write audit log: ${error.message}`);
  }
};

/**
 * Read-only audit log query for ADMIN inspection
 */
const getAuditLogs = async (filters = {}) => {
  if (!db) return [];
  let queryRef = db.collection(AUDIT_COLLECTION);
  if (filters.entity) {
    queryRef = queryRef.where('entity', '==', String(filters.entity));
  }
  if (filters.userId) {
    queryRef = queryRef.where('userId', '==', String(filters.userId));
  }
  const snapshot = await queryRef.get();
  const list = [];
  snapshot.forEach((doc) => {
    const d = doc.data();
    const ts = d.timestamp && typeof d.timestamp.toDate === 'function'
      ? d.timestamp.toDate().toISOString()
      : (d.timestamp instanceof Date ? d.timestamp.toISOString() : d.timestamp || null);
    list.push({
      id: doc.id,
      logId: doc.id,
      userId: d.userId,
      action: d.action,
      entity: d.entity,
      entityId: d.entityId,
      metadata: d.metadata || {},
      timestamp: ts
    });
  });

  list.sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
  const limit = Math.min(Math.max(parseInt(filters.limit, 10) || 100, 1), 500);
  return list.slice(0, limit);
};

module.exports = {
  recordAuditLog,
  getAuditLogs,
  sanitizeMetadata
};
