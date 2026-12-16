const notificationService = require('../services/notificationService');
const { sendSuccess } = require('../utils/response');

const getNotifications = async (req, res, next) => {
  try {
    const list = await notificationService.getUserNotifications(req.user.id, {
      limit: req.query.limit
    });
    return sendSuccess(res, 'Notifications retrieved successfully', list);
  } catch (error) {
    next(error);
  }
};

const markRead = async (req, res, next) => {
  try {
    const { id } = req.params;
    const result = await notificationService.markNotificationAsRead(id, req.user.id);
    return sendSuccess(res, 'Notification marked as read', result);
  } catch (error) {
    next(error);
  }
};

const markAllRead = async (req, res, next) => {
  try {
    const result = await notificationService.markAllNotificationsAsRead(req.user.id);
    return sendSuccess(res, 'All unread notifications marked as read', result);
  } catch (error) {
    next(error);
  }
};

const getPreferences = async (req, res, next) => {
  try {
    const prefs = await notificationService.getNotificationPreferences(req.user.id);
    return sendSuccess(res, 'Notification preferences retrieved', prefs);
  } catch (error) {
    next(error);
  }
};

const updatePreferences = async (req, res, next) => {
  try {
    const prefs = await notificationService.updateNotificationPreferences(req.user.id, req.body || {});
    return sendSuccess(res, 'Notification preferences updated', prefs);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getNotifications,
  markRead,
  markAllRead,
  getPreferences,
  updatePreferences
};
