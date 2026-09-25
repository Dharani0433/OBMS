const { validationResult } = require('express-validator');
const { sendBadRequest } = require('../utils/response');

/**
 * Middleware to check express-validator validation results
 */
const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    const formattedErrors = errors.array().map(err => ({
      field: err.path || err.param,
      message: err.msg,
      value: err.value
    }));

    return sendBadRequest(res, 'Validation failed. Please verify your input.', formattedErrors);
  }
  next();
};

module.exports = validate;
