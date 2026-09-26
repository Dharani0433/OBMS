const notificationService = require('../services/notificationService');
const { sendSuccess } = require('../utils/response');

const getNotifications = async (req, res, next) => {
  try {
    const list = await notificationService.getUserNotifications(req.user.id);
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

module.exports = {
  getNotifications,
  markRead
};
