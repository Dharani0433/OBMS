const { sendError, sendNotFound } = require('../utils/response');

/**
 * Handle 404 Not Found for undefined routes
 */
const notFoundHandler = (req, res, next) => {
  return sendNotFound(res, `Route not found: ${req.method} ${req.originalUrl}`);
};

/**
 * Centralized Global Error Handler
 */
const errorHandler = (err, req, res, next) => {
  const statusCode = err.statusCode || err.status || 500;

  // Log only server-side errors (5xx) or unexpected failures to avoid log noise from routine 4xx validation/client errors
  if (statusCode >= 500) {
    console.error('[OBMS Server Error]:', {
      message: err.message,
      method: req.method,
      url: req.originalUrl,
      timestamp: new Date().toISOString(),
      ...(process.env.NODE_ENV !== 'production' && { stack: err.stack })
    });
  }

  // Handle specific known error types
  if (err.name === 'UnauthorizedError' || err.name === 'JsonWebTokenError') {
    return res.status(401).json({
      success: false,
      message: 'Invalid or missing authentication credentials',
      errors: []
    });
  }

  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({
      success: false,
      message: 'Invalid JSON payload received in request body',
      errors: []
    });
  }

  // Database error handling (do not expose internal SQL or connection details)
  if (err.code && (err.code.startsWith('ER_') || err.code === 'ECONNREFUSED')) {
    let dbStatusCode = 500;

    if (err.code === 'ER_DUP_ENTRY') {
      clientMessage = 'A record with duplicate unique values already exists';
      dbStatusCode = 409;
    } else if (err.code === 'ER_NO_REFERENCED_ROW_2') {
      clientMessage = 'Referenced related record does not exist';
      dbStatusCode = 400;
    } else if (err.code === 'ECONNREFUSED') {
      clientMessage = 'Database service temporarily unavailable';
      dbStatusCode = 503;
    }

    return res.status(dbStatusCode).json({
      success: false,
      message: clientMessage,
      errors: process.env.NODE_ENV === 'development' ? [err.message] : []
    });
  }

  const message = err.message || 'Internal Server Error';

  return sendError(
    res,
    message,
    process.env.NODE_ENV === 'development' ? [err.stack] : [],
    statusCode
  );
};

module.exports = {
  notFoundHandler,
  errorHandler
};
