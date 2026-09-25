const authService = require('../services/authService');
const { sendCreated, sendSuccess } = require('../utils/response');

/**
 * Handle user registration
 */
const register = async (req, res, next) => {
  try {
    const { name, email, phone, password, role, blood_group } = req.body;
    const result = await authService.registerUser({
      name,
      email,
      phone,
      password,
      role,
      blood_group
    });

    return sendCreated(res, 'User registered successfully', result);
  } catch (error) {
    next(error);
  }
};

/**
 * Handle user login
 */
const login = async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const result = await authService.loginUser(email, password);

    return sendSuccess(res, 'Login successful', result);
  } catch (error) {
    next(error);
  }
};

/**
 * Get profile of current authenticated user
 */
const getProfile = async (req, res, next) => {
  try {
    const user = await authService.getUserProfile(req.user.id);
    return sendSuccess(res, 'Profile retrieved successfully', user);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  register,
  login,
  getProfile
};
