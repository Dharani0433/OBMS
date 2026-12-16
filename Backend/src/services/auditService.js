const { admin, db } = require('../config/firebase');

const AUDIT_COLLECTION = 'auditLogs';

const SENSITIVE_KEY_PATTERN = /(password|passhash|token|secret|authorization|privatekey|apikey|cookie|invitecode|invitetoken|tokenhash|otp|codehash)/i;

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
 * Resolve legitimate Firestore Timestamp / legacy date representations to ISO-8601 without fabricating missing values.
 */
const resolveIsoTimestamp = (value) => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value.toDate === 'function') {
    const d = value.toDate();
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === 'object') {
    const secs = value._seconds ?? value.seconds;
    if (typeof secs === 'number' && Number.isFinite(secs)) {
      const nanos = Number(value._nanoseconds ?? value.nanoseconds ?? 0) || 0;
      const d = new Date(secs * 1000 + Math.floor(nanos / 1e6));
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    return null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value.trim());
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }
  return null;
};

/**
 * Read-only audit log query for ADMIN inspection with actor metadata resolution & pagination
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
    const ts =
      resolveIsoTimestamp(d.timestamp) ||
      resolveIsoTimestamp(d.createdAt) ||
      resolveIsoTimestamp(d.updatedAt) ||
      null;
    list.push({
      id: doc.id,
      logId: doc.id,
      userId: d.userId,
      action: d.action,
      entity: d.entity,
      entityId: d.entityId,
      metadata: sanitizeMetadata(d.metadata || {}),
      timestamp: ts,
      createdAt: ts
    });
  });

  // Sort most-recent first BEFORE resolving actor metadata or slicing page
  list.sort((a, b) => {
    const ta = a.timestamp ? Date.parse(a.timestamp) : 0;
    const tb = b.timestamp ? Date.parse(b.timestamp) : 0;
    return tb - ta;
  });

  let filtered = list;
  if (filters.action) {
    const actionLower = String(filters.action).trim().toLowerCase();
    filtered = filtered.filter((l) => String(l.action || '').toLowerCase().includes(actionLower));
  }
  if (filters.organizationId || filters.orgId) {
    const targetOrgId = String(filters.organizationId || filters.orgId);
    filtered = filtered.filter(
      (l) =>
        String(l.entityId || '') === targetOrgId ||
        String(l.metadata?.orgId || '') === targetOrgId ||
        String(l.metadata?.organizationId || '') === targetOrgId ||
        String(l.metadata?.requesterOrgId || '') === targetOrgId
    );
  }
  if (filters.bloodBankId) {
    const targetBankId = String(filters.bloodBankId);
    filtered = filtered.filter(
      (l) =>
        String(l.entityId || '') === targetBankId ||
        String(l.metadata?.bloodBankId || '') === targetBankId ||
        String(l.metadata?.linkedBloodBankId || '') === targetBankId ||
        String(l.metadata?.referToBankId || '') === targetBankId
    );
  }
  if (filters.startDate) {
    const startMs = Date.parse(filters.startDate);
    if (!Number.isNaN(startMs)) {
      filtered = filtered.filter((l) => l.timestamp && Date.parse(l.timestamp) >= startMs);
    }
  }
  if (filters.endDate) {
    const endMs = Date.parse(filters.endDate);
    if (!Number.isNaN(endMs)) {
      filtered = filtered.filter((l) => l.timestamp && Date.parse(l.timestamp) <= endMs + 86399999);
    }
  }

  const limit = Math.min(Math.max(parseInt(filters.limit, 10) || 100, 1), 500);
  const page = Math.max(parseInt(filters.page, 10) || 1, 1);
  const start = (page - 1) * limit;

  const resolveActorsParallel = async (items) => {
    const actorIds = [
      ...new Set(
        items
          .map((item) => String(item.userId || ''))
          .filter((uid) => uid && uid !== 'SYSTEM' && uid !== 'SELF_REGISTER' && uid !== 'CLI_BOOTSTRAP')
      )
    ];
    const actorMap = {};
    await Promise.all(
      actorIds.map(async (uid) => {
        try {
          const uDoc = await db.collection('users').doc(uid).get();
          if (uDoc.exists) {
            const ud = uDoc.data();
            actorMap[uid] = {
              name: ud.name || null,
              role: ud.role || null,
              organizationName: ud.organizationName || null
            };
          }
        } catch (_) {}
      })
    );
    return items.map((item) => {
      const actor = actorMap[String(item.userId)] || null;
      return {
        ...item,
        actorName: actor ? actor.name : item.userId === 'SYSTEM' ? 'System' : null,
        actorRole: actor ? actor.role : null,
        organizationName: actor ? actor.organizationName : null
      };
    });
  };

  if (filters.search) {
    const q = String(filters.search).trim().toLowerCase();
    const bounded = filtered.slice(0, 500);
    const enriched = await resolveActorsParallel(bounded);
    return enriched
      .filter((l) =>
        [l.action, l.entity, l.entityId, l.userId, l.actorName, l.actorRole, l.organizationName]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
      .slice(start, start + limit);
  }

  const paged = filtered.slice(start, start + limit);
  return await resolveActorsParallel(paged);
};

module.exports = {
  recordAuditLog,
  getAuditLogs,
  sanitizeMetadata,
  resolveIsoTimestamp
};
