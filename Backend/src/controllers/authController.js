const authService = require('../services/authService');
const { sendCreated, sendSuccess } = require('../utils/response');

/**
 * Handle user registration
 */
const register = async (req, res, next) => {
  try {
    const {
      name,
      fullName,
      email,
      phone,
      password,
      role,
      blood_group,
      bloodGroup,
      dateOfBirth,
      gender,
      address,
      city,
      state,
      pincode
    } = req.body;

    const result = await authService.registerUser({
      name: name || fullName,
      fullName: fullName || name,
      email,
      phone,
      password,
      role,
      blood_group: blood_group || bloodGroup,
      bloodGroup: bloodGroup || blood_group,
      dateOfBirth,
      gender,
      address,
      city,
      state,
      pincode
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
 * Handle forgot password request
 */
const forgotPassword = async (req, res, next) => {
  try {
    const { email } = req.body;
    const result = await authService.sendPasswordResetEmail(email);
    return sendSuccess(res, result.message, result);
  } catch (error) {
    next(error);
  }
};

/**
 * Handle user logout
 */
const logout = async (req, res, next) => {
  try {
    return sendSuccess(res, 'Logout successful', { loggedOut: true });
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
  forgotPassword,
  logout,
  getProfile
};
