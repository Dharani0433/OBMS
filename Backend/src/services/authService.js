const bcrypt = require('bcrypt');
const { query, withTransaction } = require('../config/database');
const { generateToken } = require('../utils/jwt');

/**
 * Register a new user and create corresponding role profile
 */
const registerUser = async ({ name, email, phone, password, role = 'DONOR', blood_group = null }) => {
  // Check if email already exists
  const existingUsers = await query('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
  if (existingUsers.length > 0) {
    const error = new Error('An account with this email address already exists');
    error.statusCode = 409;
    throw error;
  }

  // Hash password
  const saltRounds = 10;
  const passwordHash = await bcrypt.hash(password, saltRounds);
  const normalizedRole = (role || 'DONOR').toUpperCase();

  return await withTransaction(async (conn) => {
    // Insert into users table
    const [userResult] = await conn.execute(
      `INSERT INTO users (name, email, phone, password, role, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NOW(), NOW())`,
      [name, email, phone, passwordHash, normalizedRole]
    );

    const userId = userResult.insertId;

    // Create role-specific record based on role
    if (normalizedRole === 'DONOR') {
      await conn.execute(
        `INSERT INTO donors (user_id, blood_group, created_at, updated_at)
         VALUES (?, ?, NOW(), NOW())`,
        [userId, blood_group || null]
      );
    } else if (normalizedRole === 'RECIPIENT') {
      await conn.execute(
        `INSERT INTO recipients (user_id, blood_group, created_at, updated_at)
         VALUES (?, ?, NOW(), NOW())`,
        [userId, blood_group || null]
      );
    }

    const tokenPayload = {
      id: userId,
      name,
      email,
      role: normalizedRole
    };

    const token = generateToken(tokenPayload);

    return {
      token,
      user: {
        id: userId,
        name,
        email,
        phone,
        role: normalizedRole,
        blood_group: blood_group || null
      }
    };
  });
};

/**
 * Authenticate user with email and password
 */
const loginUser = async (email, password) => {
  const users = await query(
    `SELECT u.id, u.name, u.email, u.phone, u.password, u.role,
            d.blood_group AS donor_blood_group,
            r.blood_group AS recipient_blood_group
     FROM users u
     LEFT JOIN donors d ON u.id = d.user_id
     LEFT JOIN recipients r ON u.id = r.user_id
     WHERE u.email = ? LIMIT 1`,
    [email]
  );

  if (users.length === 0) {
    const error = new Error('Invalid email or password');
    error.statusCode = 401;
    throw error;
  }

  const user = users[0];
  const isPasswordValid = await bcrypt.compare(password, user.password);

  if (!isPasswordValid) {
    const error = new Error('Invalid email or password');
    error.statusCode = 401;
    throw error;
  }

  const bloodGroup = user.donor_blood_group || user.recipient_blood_group || null;

  const tokenPayload = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role
  };

  const token = generateToken(tokenPayload);

  return {
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      blood_group: bloodGroup
    }
  };
};

/**
 * Get profile of currently authenticated user
 */
const getUserProfile = async (userId) => {
  const users = await query(
    `SELECT u.id, u.name, u.email, u.phone, u.role, u.created_at,
            d.blood_group AS donor_blood_group, d.city AS donor_city,
            r.blood_group AS recipient_blood_group, r.city AS recipient_city
     FROM users u
     LEFT JOIN donors d ON u.id = d.user_id
     LEFT JOIN recipients r ON u.id = r.user_id
     WHERE u.id = ? LIMIT 1`,
    [userId]
  );

  if (users.length === 0) {
    const error = new Error('User not found');
    error.statusCode = 404;
    throw error;
  }

  const user = users[0];
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    blood_group: user.donor_blood_group || user.recipient_blood_group || null,
    city: user.donor_city || user.recipient_city || null,
    created_at: user.created_at
  };
};

module.exports = {
  registerUser,
  loginUser,
  getUserProfile
};
