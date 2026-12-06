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
  let statusCode = err.statusCode || err.status || 500;
  let clientMessage = err.message || 'Internal Server Error';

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

  // Handle missing Google credentials gracefully
  if (err.message && err.message.includes('Could not load the default credentials')) {
    statusCode = 503;
    clientMessage = 'Firebase database credentials not configured. Please provide FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY in .env';
  }

  // Handle Firebase / Firestore specific gRPC error codes
  if (typeof err.code === 'number') {
    switch (err.code) {
      case 5: // NOT_FOUND
        statusCode = 404;
        clientMessage = 'Requested resource not found';
        break;
      case 6: // ALREADY_EXISTS
        statusCode = 409;
        clientMessage = 'Document already exists';
        break;
      case 7: // PERMISSION_DENIED
        statusCode = 403;
        clientMessage = 'Access denied by database permissions';
        break;
      case 9: // FAILED_PRECONDITION
        statusCode = 400;
        clientMessage = err.message || 'Database query precondition failed (possible index required)';
        break;
      case 14: // UNAVAILABLE
        statusCode = 503;
        clientMessage = 'Database service temporarily unavailable';
        break;
    }
  }

  // Handle MySQL error codes if legacy query runs
  if (typeof err.code === 'string' && (err.code.startsWith('ER_') || err.code === 'ECONNREFUSED')) {
    if (err.code === 'ER_DUP_ENTRY') {
      clientMessage = 'A record with duplicate unique values already exists';
      statusCode = 409;
    } else if (err.code === 'ER_NO_REFERENCED_ROW_2') {
      clientMessage = 'Referenced related record does not exist';
      statusCode = 400;
    } else if (err.code === 'ECONNREFUSED') {
      clientMessage = 'Database service temporarily unavailable';
      statusCode = 503;
    }
  }

  const isProd = String(process.env.NODE_ENV || '').toLowerCase() === 'production';

  // Log only server-side errors (5xx) or unexpected failures
  if (statusCode >= 500) {
    console.error('[OBMS Server Error]:', {
      message: err.message,
      method: req.method,
      url: req.originalUrl,
      timestamp: new Date().toISOString(),
      ...(!isProd && { stack: err.stack })
    });
    if (isProd) {
      clientMessage = statusCode === 503 ? clientMessage : 'Internal Server Error';
    }
  }

  return sendError(
    res,
    clientMessage,
    !isProd && process.env.NODE_ENV === 'development' && statusCode >= 500 ? [err.stack] : [],
    statusCode
  );
};

module.exports = {
  notFoundHandler,
  errorHandler
};
