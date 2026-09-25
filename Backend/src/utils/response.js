/**
 * Standardized API Response Utilities for OBMS
 */

const sendSuccess = (res, message = 'Operation successful', data = null, statusCode = 200) => {
  const response = {
    success: true,
    message
  };

  if (data !== null && data !== undefined) {
    response.data = data;
  }

  return res.status(statusCode).json(response);
};

const sendCreated = (res, message = 'Resource created successfully', data = null) => {
  return sendSuccess(res, message, data, 201);
};

const sendError = (res, message = 'Something went wrong', errors = [], statusCode = 500) => {
  const response = {
    success: false,
    message,
    errors: Array.isArray(errors) ? errors : [errors]
  };

  return res.status(statusCode).json(response);
};

const sendBadRequest = (res, message = 'Bad Request', errors = []) => {
  return sendError(res, message, errors, 400);
};

const sendUnauthorized = (res, message = 'Unauthorized access', errors = []) => {
  return sendError(res, message, errors, 401);
};

const sendForbidden = (res, message = 'Access forbidden', errors = []) => {
  return sendError(res, message, errors, 403);
};

const sendNotFound = (res, message = 'Resource not found', errors = []) => {
  return sendError(res, message, errors, 404);
};

const sendConflict = (res, message = 'Conflict detected', errors = []) => {
  return sendError(res, message, errors, 409);
};

module.exports = {
  sendSuccess,
  sendCreated,
  sendError,
  sendBadRequest,
  sendUnauthorized,
  sendForbidden,
  sendNotFound,
  sendConflict
};
