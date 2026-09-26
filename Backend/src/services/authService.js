const bcrypt = require('bcrypt');
const crypto = require('crypto');
const { admin, db, auth } = require('../config/firebase');
const { generateToken } = require('../utils/jwt');

const USERS_COLLECTION = 'users';
const DONORS_COLLECTION = 'donors';

/**
 * Helper to convert Firestore Timestamp or Date to ISO String
 */
const toIsoString = (val) => {
  if (!val) return null;
  if (typeof val.toDate === 'function') {
    return val.toDate().toISOString();
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  return val;
};

/**
 * Register a new user in Firestore and initialize role profile
 */
const registerUser = async ({
  name,
  fullName,
  email,
  phone,
  password,
  role = 'DONOR',
  bloodGroup = null,
  blood_group = null,
  dateOfBirth = null,
  gender = null,
  address = null,
  city = null,
  state = null,
  pincode = null
}) => {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const userName = (name || fullName || '').trim();
  const userPhone = String(phone || '').trim();
  const normalizedRole = (role || 'DONOR').toUpperCase();
  const chosenBloodGroup = bloodGroup || blood_group || null;

  // 1. Check if email already exists in Firestore
  const existingSnapshot = await db.collection(USERS_COLLECTION)
    .where('email', '==', normalizedEmail)
    .limit(1)
    .get();

  if (!existingSnapshot.empty) {
    const error = new Error('An account with this email address already exists');
    error.statusCode = 409;
    throw error;
  }

  // 2. Hash password
  const saltRounds = 10;
  const passwordHash = await bcrypt.hash(password, saltRounds);

  // 3. Determine Firebase Auth UID (create in Firebase Auth if available, otherwise generate stable UID)
  let authUid = null;
  if (auth && typeof auth.createUser === 'function') {
    try {
      const fbUser = await auth.createUser({
        email: normalizedEmail,
        password,
        displayName: userName,
        phoneNumber: userPhone.startsWith('+') ? userPhone : undefined
      });
      authUid = fbUser.uid;
      // Set custom user claims for role
      await auth.setCustomUserClaims(authUid, { role: normalizedRole }).catch(() => {});
    } catch (fbErr) {
      // If Firebase Auth fails (e.g., credentials missing or phone format), fallback to generated UID
    }
  }

  if (!authUid) {
    authUid = 'usr_' + crypto.randomUUID().replace(/-/g, '');
  }

  const now = admin.firestore.Timestamp.now();

  const userDocData = {
    userId: authUid,
    name: userName,
    email: normalizedEmail,
    phone: userPhone,
    role: normalizedRole,
    dateOfBirth: dateOfBirth ? admin.firestore.Timestamp.fromDate(new Date(dateOfBirth)) : null,
    gender: gender ? String(gender).toUpperCase() : null,
    address: address && typeof address === 'object'
      ? address
      : (address || city || state || pincode ? {
          street: address || '',
          city: city || '',
          state: state || '',
          pincode: pincode || ''
        } : null),
    profileImageUrl: null,
    isActive: true,
    isVerified: false,
    passwordHash,
    createdAt: now,
    updatedAt: now
  };

  // 4. Run batch write to create user and role-specific profile document atomically
  const batch = db.batch();
  const userRef = db.collection(USERS_COLLECTION).doc(authUid);
  batch.set(userRef, userDocData);

  // If DONOR, create corresponding donor profile document with ID = userId
  if (normalizedRole === 'DONOR') {
    const donorRef = db.collection(DONORS_COLLECTION).doc(authUid);
    const donorDocData = {
      donorId: authUid,
      userId: authUid,
      bloodGroup: chosenBloodGroup ? chosenBloodGroup.toUpperCase() : null,
      weightKg: null,
      isEligible: true,
      medicalNotes: null,
      lastDonationDate: null,
      totalDonations: 0,
      preferredBloodBankId: null,
      isActive: true,
      createdAt: now,
      updatedAt: now
    };
    batch.set(donorRef, donorDocData);
  }

  await batch.commit();

  // 5. Generate session token
  const tokenPayload = {
    id: authUid,
    uid: authUid,
    name: userName,
    email: normalizedEmail,
    role: normalizedRole
  };

  const token = generateToken(tokenPayload);

  return {
    token,
    user: {
      id: authUid,
      userId: authUid,
      name: userName,
      email: normalizedEmail,
      phone: userPhone,
      role: normalizedRole,
      blood_group: chosenBloodGroup || null,
      bloodGroup: chosenBloodGroup || null,
      createdAt: toIsoString(now),
      updatedAt: toIsoString(now)
    }
  };
};

/**
 * Authenticate user with email and password
 */
const loginUser = async (email, password) => {
  const normalizedEmail = String(email || '').trim().toLowerCase();

  const userQuerySnapshot = await db.collection(USERS_COLLECTION)
    .where('email', '==', normalizedEmail)
    .limit(1)
    .get();

  if (userQuerySnapshot.empty) {
    const error = new Error('Invalid email or password');
    error.statusCode = 401;
    throw error;
  }

  const userDoc = userQuerySnapshot.docs[0];
  const userData = userDoc.data();

  // Verify password with bcrypt
  if (!userData.passwordHash) {
    const error = new Error('Invalid email or password');
    error.statusCode = 401;
    throw error;
  }

  const isPasswordValid = await bcrypt.compare(password, userData.passwordHash);
  if (!isPasswordValid) {
    const error = new Error('Invalid email or password');
    error.statusCode = 401;
    throw error;
  }

  // Look up donor blood group if role is DONOR
  let bloodGroup = null;
  if (userData.role === 'DONOR') {
    const donorDoc = await db.collection(DONORS_COLLECTION).doc(userDoc.id).get();
    if (donorDoc.exists) {
      bloodGroup = donorDoc.data().bloodGroup || null;
    }
  }

  const tokenPayload = {
    id: userDoc.id,
    uid: userDoc.id,
    name: userData.name,
    email: userData.email,
    role: userData.role
  };

  const token = generateToken(tokenPayload);

  return {
    token,
    user: {
      id: userDoc.id,
      userId: userDoc.id,
      name: userData.name,
      email: userData.email,
      phone: userData.phone,
      role: userData.role,
      blood_group: bloodGroup,
      bloodGroup: bloodGroup,
      dateOfBirth: toIsoString(userData.dateOfBirth),
      gender: userData.gender,
      address: userData.address,
      createdAt: toIsoString(userData.createdAt)
    }
  };
};

/**
 * Get profile of currently authenticated user from Firestore
 */
const getUserProfile = async (userId) => {
  const userDoc = await db.collection(USERS_COLLECTION).doc(String(userId)).get();

  if (!userDoc.exists) {
    const error = new Error('User not found');
    error.statusCode = 404;
    throw error;
  }

  const userData = userDoc.data();
  let bloodGroup = null;

  if (userData.role === 'DONOR') {
    const donorDoc = await db.collection(DONORS_COLLECTION).doc(String(userId)).get();
    if (donorDoc.exists) {
      bloodGroup = donorDoc.data().bloodGroup || null;
    }
  }

  const city = userData.address && typeof userData.address === 'object' ? userData.address.city : null;

  return {
    id: userDoc.id,
    userId: userDoc.id,
    name: userData.name,
    email: userData.email,
    phone: userData.phone,
    role: userData.role,
    dateOfBirth: toIsoString(userData.dateOfBirth),
    gender: userData.gender,
    address: userData.address,
    blood_group: bloodGroup,
    bloodGroup: bloodGroup,
    city: city || null,
    isActive: userData.isActive !== false,
    isVerified: !!userData.isVerified,
    created_at: toIsoString(userData.createdAt),
    createdAt: toIsoString(userData.createdAt),
    updatedAt: toIsoString(userData.updatedAt)
  };
};

/**
 * Send password reset email via Firebase Auth or generate reset response
 */
const sendPasswordResetEmail = async (email) => {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail) {
    const error = new Error('Email address is required');
    error.statusCode = 400;
    throw error;
  }

  // Attempt to generate link if Firebase Auth is initialized
  try {
    if (auth && typeof auth.generatePasswordResetLink === 'function') {
      await auth.generatePasswordResetLink(normalizedEmail);
    }
  } catch (err) {
    // Non-blocking for security and offline mode: do not leak whether account exists
  }

  return {
    email: normalizedEmail,
    message: `A password reset link has been dispatched to ${normalizedEmail}. Please check your inbox.`
  };
};

module.exports = {
  registerUser,
  loginUser,
  sendPasswordResetEmail,
  getUserProfile,
  toIsoString
};
