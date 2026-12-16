const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { toIsoString } = require('./authService');

const NOTIFICATIONS_COLLECTION = 'notifications';
const NOTIFICATION_FAILURE_COLLECTION = 'notificationDeliveryLogs';
const USERS_COLLECTION = 'users';

const DEFAULT_NOTIFICATION_PREFERENCES = Object.freeze({
  appointments: true,
  bloodRequests: true,
  donations: true,
  organizations: true,
  inAppNonCritical: true,
  emailUrgentAlerts: true,
  securityAlerts: true
});

const sanitizeNotificationPreferences = (raw = {}) => ({
  appointments: raw.appointments !== false,
  bloodRequests: raw.bloodRequests !== false,
  donations: raw.donations !== false,
  organizations: raw.organizations !== false,
  inAppNonCritical: raw.inAppNonCritical !== false,
  emailUrgentAlerts: raw.emailUrgentAlerts !== false,
  securityAlerts: true
});

const resolvePreferenceCategory = ({ category, title = '', type = 'INFO' }) => {
  if (category && Object.prototype.hasOwnProperty.call(DEFAULT_NOTIFICATION_PREFERENCES, category)) {
    return category;
  }
  const combined = `${title} ${type}`.toLowerCase();
  if (
    /suspend|revok|recover|security|password|verify|alert|warning|emergency|request_approved|request_fulfilled|org_verified/.test(
      combined
    )
  ) {
    return 'securityAlerts';
  }
  if (/appointment|slot|reschedul/.test(combined)) return 'appointments';
  if (/request|allocation|refer|receipt|requisition/.test(combined)) return 'bloodRequests';
  if (/donation|eligib|defer|screening/.test(combined)) return 'donations';
  if (/organization|invit|hospital|blood bank|member/.test(combined)) return 'organizations';
  return 'general';
};

const recordNotificationFailure = async ({ userId = null, channel = 'IN_APP', title = '', reason = 'Delivery error' }) => {
  try {
    if (!db) return;
    const ref = db.collection(NOTIFICATION_FAILURE_COLLECTION).doc();
    await ref.set({
      logId: ref.id,
      userId: userId ? String(userId) : null,
      channel: String(channel),
      title: String(title || '').slice(0, 120),
      status: 'FAILED',
      reason: String(reason || 'Unknown delivery error').slice(0, 300),
      createdAt: admin.firestore.Timestamp.now()
    });
  } catch (_) {}
};

const createNotification = async ({ userId, title, message, type = 'INFO', category = null }) => {
  try {
    if (!db || !userId) return { created: false, skipped: false };

    const cat = resolvePreferenceCategory({ category, title, type });
    if (cat !== 'securityAlerts') {
      const userDoc = await db.collection(USERS_COLLECTION).doc(String(userId)).get();
      if (userDoc.exists) {
        const prefs = sanitizeNotificationPreferences(userDoc.data().notificationPreferences || {});
        if (prefs.inAppNonCritical === false || prefs[cat] === false) {
          return { created: false, skipped: true, reason: `User opted out of ${cat} notifications` };
        }
      }
    }

    const docRef = db.collection(NOTIFICATIONS_COLLECTION).doc();
    const now = admin.firestore.Timestamp.now();

    await docRef.set({
      notificationId: docRef.id,
      userId: String(userId),
      title: String(title),
      message: String(message),
      type: String(type),
      category: cat,
      read: false,
      createdAt: now
    });
    return { created: true, id: docRef.id };
  } catch (error) {
    console.warn(`[Notification Warning] Could not save notification: ${error.message}`);
    await recordNotificationFailure({ userId, channel: 'IN_APP', title, reason: error.message });
    return { created: false, error: error.message };
  }
};

const getUserNotifications = async (userId, { limit = 100 } = {}) => {
  assertDatabaseAvailable();
  const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 100, 1), 250);
  const snapshot = await db
    .collection(NOTIFICATIONS_COLLECTION)
    .where('userId', '==', String(userId))
    .get();

  const list = [];
  snapshot.forEach((doc) => {
    const data = doc.data();
    list.push({
      id: doc.id,
      notificationId: doc.id,
      userId: data.userId,
      title: data.title,
      message: data.message,
      type: data.type,
      category: data.category || null,
      read: Boolean(data.read),
      createdAt: toIsoString(data.createdAt)
    });
  });

  list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return list.slice(0, safeLimit);
};

const markNotificationAsRead = async (notificationId, userId) => {
  assertDatabaseAvailable();
  const docRef = db.collection(NOTIFICATIONS_COLLECTION).doc(String(notificationId));
  const doc = await docRef.get();

  if (!doc.exists) {
    const error = new Error('Notification not found');
    error.statusCode = 404;
    throw error;
  }

  if (String(doc.data().userId) !== String(userId)) {
    const error = new Error('You are not authorized to modify this notification');
    error.statusCode = 403;
    throw error;
  }

  await docRef.update({
    read: true,
    updatedAt: admin.firestore.Timestamp.now()
  });

  return { id: notificationId, read: true };
};

const markAllNotificationsAsRead = async (userId) => {
  assertDatabaseAvailable();
  const snapshot = await db
    .collection(NOTIFICATIONS_COLLECTION)
    .where('userId', '==', String(userId))
    .where('read', '==', false)
    .get();

  if (snapshot.empty) return { updated: 0 };
  const now = admin.firestore.Timestamp.now();
  const batch = db.batch();
  snapshot.forEach((doc) => {
    batch.update(doc.ref, { read: true, updatedAt: now });
  });
  await batch.commit();
  return { updated: snapshot.size };
};

const getNotificationPreferences = async (userId) => {
  assertDatabaseAvailable();
  const userDoc = await db.collection(USERS_COLLECTION).doc(String(userId)).get();
  if (!userDoc.exists) {
    const err = new Error('User not found');
    err.statusCode = 404;
    throw err;
  }
  return sanitizeNotificationPreferences(userDoc.data().notificationPreferences || {});
};

const updateNotificationPreferences = async (userId, rawPrefs = {}) => {
  assertDatabaseAvailable();
  const userRef = db.collection(USERS_COLLECTION).doc(String(userId));
  const userDoc = await userRef.get();
  if (!userDoc.exists) {
    const err = new Error('User not found');
    err.statusCode = 404;
    throw err;
  }
  const merged = sanitizeNotificationPreferences({
    ...(userDoc.data().notificationPreferences || {}),
    ...rawPrefs
  });
  await userRef.update({
    notificationPreferences: merged,
    updatedAt: admin.firestore.Timestamp.now()
  });
  return merged;
};

module.exports = {
  DEFAULT_NOTIFICATION_PREFERENCES,
  sanitizeNotificationPreferences,
  createNotification,
  recordNotificationFailure,
  getUserNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  getNotificationPreferences,
  updateNotificationPreferences
};
