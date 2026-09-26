const { admin, db } = require('../config/firebase');
const { toIsoString } = require('./authService');

const NOTIFICATIONS_COLLECTION = 'notifications';

/**
 * Create a new notification for a specific user
 */
const createNotification = async ({ userId, title, message, type = 'INFO' }) => {
  try {
    const docRef = db.collection(NOTIFICATIONS_COLLECTION).doc();
    const now = admin.firestore.Timestamp.now();

    await docRef.set({
      notificationId: docRef.id,
      userId: String(userId),
      title: String(title),
      message: String(message),
      type: String(type),
      read: false,
      createdAt: now
    });
  } catch (error) {
    console.warn(`[Notification Warning] Could not save notification: ${error.message}`);
  }
};

/**
 * Get user notifications
 */
const getUserNotifications = async (userId) => {
  const snapshot = await db.collection(NOTIFICATIONS_COLLECTION)
    .where('userId', '==', String(userId))
    .get();

  const list = [];
  snapshot.forEach(doc => {
    const data = doc.data();
    list.push({
      id: doc.id,
      notificationId: doc.id,
      userId: data.userId,
      title: data.title,
      message: data.message,
      type: data.type,
      read: !!data.read,
      createdAt: toIsoString(data.createdAt)
    });
  });

  // Sort descending by creation
  list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return list;
};

/**
 * Mark a notification as read
 */
const markNotificationAsRead = async (notificationId, userId) => {
  const docRef = db.collection(NOTIFICATIONS_COLLECTION).doc(String(notificationId));
  const doc = await docRef.get();

  if (!doc.exists) {
    const error = new Error('Notification not found');
    error.statusCode = 404;
    throw error;
  }

  if (String(doc.data().userId) !== String(userId)) {
    const error = new Error('Unauthorized');
    error.statusCode = 403;
    throw error;
  }

  await docRef.update({
    read: true,
    updatedAt: admin.firestore.Timestamp.now()
  });

  return { id: notificationId, read: true };
};

module.exports = {
  createNotification,
  getUserNotifications,
  markNotificationAsRead
};
