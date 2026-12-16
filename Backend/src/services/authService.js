const bcrypt = require('bcrypt');
const crypto = require('crypto');
const {
  admin,
  db,
  auth,
  hasConfiguredCredentials,
  assertDatabaseAvailable
} = require('../config/firebase');
const { generateToken } = require('../utils/jwt');
const { ROLES, ALL_ROLES, PUBLIC_REGISTER_ROLES, isPublicRole } = require('../middleware/roleMiddleware');
const { recordAuditLog } = require('./auditService');

const USERS_COLLECTION = 'users';
const DONORS_COLLECTION = 'donors';
const DELETED_ACCOUNTS_COLLECTION = 'deletedAccounts';
const ORG_MEMBERS_COLLECTION = 'organizationMembers';

const DEFAULT_NOTIFICATION_PREFS = Object.freeze({
  appointments: true,
  bloodRequests: true,
  donations: true,
  organizations: true,
  securityAlerts: true
});

const hashEmailNormalized = (email = '') =>
  crypto.createHash('sha256').update(String(email || '').trim().toLowerCase()).digest('hex');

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
 * Strip sensitive internal fields before returning user object
 */
const sanitizeUserOutput = (docId, userData, bloodGroup = null, donorProfileCompleted = null) => {
  const city =
    userData.address && typeof userData.address === 'object' ? userData.address.city : null;
  const resolvedBloodGroup = bloodGroup || userData.bloodGroup || null;

  return {
    id: docId,
    userId: docId,
    name: userData.name,
    email: userData.email,
    phone: userData.phone,
    role: userData.role,
    isPublicUser: isPublicRole(userData.role),
    bloodBankId: userData.bloodBankId || userData.assignedBloodBankId || null,
    organizationId: userData.organizationId || null,
    organizationType: userData.organizationType || null,
    organizationName: userData.organizationName || null,
    dateOfBirth: toIsoString(userData.dateOfBirth),
    gender: userData.gender || null,
    address: userData.address || null,
    blood_group: resolvedBloodGroup,
    bloodGroup: resolvedBloodGroup,
    donorProfileCompleted:
      donorProfileCompleted !== null ? Boolean(donorProfileCompleted) : Boolean(bloodGroup),
    city: city || null,
    isActive: userData.isActive !== false,
    isVerified: Boolean(userData.isVerified),
    notificationPreferences: {
      ...DEFAULT_NOTIFICATION_PREFS,
      ...(userData.notificationPreferences && typeof userData.notificationPreferences === 'object'
        ? userData.notificationPreferences
        : {}),
      securityAlerts: true
    },
    created_at: toIsoString(userData.createdAt),
    createdAt: toIsoString(userData.createdAt),
    updatedAt: toIsoString(userData.updatedAt)
  };
};

/**
 * Public registration — canonical USER role by default; accepts legacy DONOR / RECIPIENT for backwards compatibility,
 * and strictly prohibits registering ADMIN, STAFF, BLOOD_BANK, or HOSPITAL accounts.
 */
const registerUser = async ({
  name,
  fullName,
  email,
  phone,
  password,
  role = ROLES.USER,
  bloodGroup = null,
  blood_group = null,
  dateOfBirth = null,
  gender = null,
  address = null,
  city = null,
  state = null,
  pincode = null,
  syncContext = null
}) => {
  assertDatabaseAvailable();

  const normalizedEmail = String(email || '').trim().toLowerCase();
  const userName = (name || fullName || '').trim();
  const userPhone = String(phone || '').trim();
  const normalizedRole = String(role || ROLES.USER).trim().toUpperCase();
  const chosenBloodGroup = bloodGroup || blood_group || null;

  // Enforce public registration role restriction (prevent privilege escalation)
  if (!PUBLIC_REGISTER_ROLES.includes(normalizedRole)) {
    const error = new Error(
      `Public registration is permitted only for ${PUBLIC_REGISTER_ROLES.join(' or ')} accounts. Privileged roles require administrator provisioning.`
    );
    error.statusCode = 403;
    throw error;
  }

  return await createUserAccount({
    name: userName,
    email: normalizedEmail,
    phone: userPhone,
    password,
    role: normalizedRole,
    bloodGroup: chosenBloodGroup,
    dateOfBirth,
    gender,
    address,
    city,
    state,
    pincode,
    isVerified: false,
    bloodBankId: null,
    actorId: 'SELF_REGISTER'
  });
};

/**
 * Shared internal account creation used by both public registration and admin provisioning.
 */
const createUserAccount = async ({
  name,
  email,
  phone,
  password,
  role = ROLES.USER,
  bloodGroup = null,
  dateOfBirth = null,
  gender = null,
  address = null,
  city = null,
  state = null,
  pincode = null,
  isVerified = false,
  bloodBankId = null,
  actorId = 'SYSTEM'
}) => {
  assertDatabaseAvailable();

  const normalizedEmail = String(email || '').trim().toLowerCase();
  const userName = String(name || '').trim();
  const userPhone = String(phone || '').trim();
  const normalizedRole = String(role || ROLES.DONOR).trim().toUpperCase();

  if (!ALL_ROLES.includes(normalizedRole)) {
    const error = new Error(`Invalid role: ${normalizedRole}`);
    error.statusCode = 400;
    throw error;
  }

  // Validate bloodBankId if provided for STAFF / BLOOD_BANK
  if (bloodBankId) {
    const bankDoc = await db.collection('bloodBanks').doc(String(bloodBankId)).get();
    if (!bankDoc.exists) {
      const error = new Error(`Assigned blood bank with ID ${bloodBankId} not found`);
      error.statusCode = 404;
      throw error;
    }
  }

  // 1. Check email uniqueness
  const existingSnapshot = await db
    .collection(USERS_COLLECTION)
    .where('email', '==', normalizedEmail)
    .limit(1)
    .get();

  if (!existingSnapshot.empty) {
    const error = new Error('An account with this email address already exists');
    error.statusCode = 409;
    throw error;
  }

  // 2. Hash password
  const passwordHash = await bcrypt.hash(password, 10);

  // 3. Determine UID (create in Firebase Auth only when live Firebase Auth is configured)
  let authUid = null;
  if (auth && typeof auth.createUser === 'function' && hasConfiguredCredentials()) {
    try {
      const fbUser = await auth.createUser({
        email: normalizedEmail,
        password,
        displayName: userName,
        phoneNumber: userPhone.startsWith('+') ? userPhone : undefined
      });
      authUid = fbUser.uid;
      await auth
        .setCustomUserClaims(authUid, {
          role: normalizedRole,
          bloodBankId: bloodBankId || null
        })
        .catch(() => {});
    } catch (fbErr) {
      if (fbErr && fbErr.code === 'auth/email-already-exists') {
        const error = new Error('An account with this email address already exists');
        error.statusCode = 409;
        throw error;
      }
      // If Firebase Auth is uninitialized on project (CONFIGURATION_NOT_FOUND), fall back to generated UID
      if (!String(fbErr.message || '').includes('CONFIGURATION_NOT_FOUND')) {
        console.warn(`[Firebase Auth Warning] createUser skipped: ${fbErr.message}`);
      }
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
    bloodGroup: bloodGroup ? String(bloodGroup).toUpperCase() : null,
    bloodBankId: bloodBankId ? String(bloodBankId) : null,
    dateOfBirth: dateOfBirth ? admin.firestore.Timestamp.fromDate(new Date(dateOfBirth)) : null,
    gender: gender ? String(gender).toUpperCase() : null,
    address:
      address && typeof address === 'object'
        ? address
        : address || city || state || pincode
        ? {
            street: address || '',
            city: city || '',
            state: state || '',
            pincode: pincode || ''
          }
        : null,
    profileImageUrl: null,
    isActive: true,
    isVerified: Boolean(isVerified),
    tokenVersion: 0,
    passwordHash,
    createdAt: now,
    updatedAt: now
  };

  // 4. Batch write user (+ donor profile ONLY if legacy DONOR role or explicit blood group for donor intent)
  const batch = db.batch();
  const userRef = db.collection(USERS_COLLECTION).doc(authUid);
  batch.set(userRef, userDocData);

  const shouldCreateDonorProfile = normalizedRole === ROLES.DONOR || Boolean(normalizedRole === ROLES.USER && bloodGroup);
  if (shouldCreateDonorProfile) {
    const donorRef = db.collection(DONORS_COLLECTION).doc(authUid);
    batch.set(donorRef, {
      donorId: authUid,
      userId: authUid,
      bloodGroup: bloodGroup ? String(bloodGroup).toUpperCase() : null,
      weightKg: null,
      isEligible: true,
      clinicalClearanceRequired: true,
      medicalNotes: null,
      lastDonationDate: null,
      totalDonations: 0,
      preferredBloodBankId: null,
      isActive: true,
      createdAt: now,
      updatedAt: now
    });
  }

  await batch.commit();

  await recordAuditLog({
    userId: actorId === 'SELF_REGISTER' ? authUid : actorId,
    action: actorId === 'SELF_REGISTER' ? 'USER_REGISTERED' : 'ADMIN_PROVISIONED_USER',
    entity: 'users',
    entityId: authUid,
    metadata: { role: normalizedRole, bloodBankId: bloodBankId || null }
  });

  // 5. Issue signed session JWT
  const tokenPayload = {
    id: authUid,
    uid: authUid,
    name: userName,
    email: normalizedEmail,
    role: normalizedRole,
    tokenVersion: 0
  };

  const token = generateToken(tokenPayload);

  return {
    token,
    user: sanitizeUserOutput(
      authUid,
      userDocData,
      normalizedRole === ROLES.DONOR && bloodGroup ? String(bloodGroup).toUpperCase() : null
    )
  };
};

/**
 * Authenticate user with email and password.
 * Rejects inactive/suspended accounts and removes insecure alternate password hashes.
 */
const loginUser = async (email, password) => {
  assertDatabaseAvailable();

  const normalizedEmail = String(email || '').trim().toLowerCase();

  const userQuerySnapshot = await db
    .collection(USERS_COLLECTION)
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

  // Reject inactive or suspended accounts after verifying credentials (prevents enumeration of disabled status by random callers)
  if (userData.isActive === false) {
    const error = new Error('Your account is inactive or suspended. Please contact an administrator.');
    error.statusCode = 403;
    throw error;
  }

  let bloodGroup = null;
  let donorProfileCompleted = false;
  if (isPublicRole(userData.role)) {
    const donorDoc = await db.collection(DONORS_COLLECTION).doc(userDoc.id).get();
    if (donorDoc.exists) {
      bloodGroup = donorDoc.data().bloodGroup || null;
      donorProfileCompleted = Boolean(bloodGroup);
    }
  }

  const tokenVersion = typeof userData.tokenVersion === 'number' ? userData.tokenVersion : 0;
  const tokenPayload = {
    id: userDoc.id,
    uid: userDoc.id,
    name: userData.name,
    email: userData.email,
    role: userData.role,
    tokenVersion
  };

  const token = generateToken(tokenPayload);

  return {
    token,
    user: sanitizeUserOutput(userDoc.id, userData, bloodGroup, donorProfileCompleted)
  };
};

/**
 * Revoke existing application JWTs for a user on logout by incrementing tokenVersion
 */
const logoutUser = async (userId, { firebaseRevoked = false } = {}) => {
  if (!db || !userId) return { loggedOut: true, tokenRevoked: Boolean(firebaseRevoked), firebaseTokensRevoked: Boolean(firebaseRevoked) };
  try {
    let userRef = db.collection(USERS_COLLECTION).doc(String(userId));
    let userDoc = await userRef.get();
    if (!userDoc.exists) {
      const linkedSnap = await db
        .collection(USERS_COLLECTION)
        .where('firebaseUid', '==', String(userId))
        .limit(1)
        .get();
      if (!linkedSnap.empty) {
        userDoc = linkedSnap.docs[0];
        userRef = userDoc.ref;
      }
    }
    if (!userDoc.exists) {
      return { loggedOut: true, tokenRevoked: Boolean(firebaseRevoked), firebaseTokensRevoked: Boolean(firebaseRevoked) };
    }
    const nextVersion = (Number(userDoc.data().tokenVersion) || 0) + 1;
    await userRef.update({
      tokenVersion: nextVersion,
      updatedAt: admin.firestore.Timestamp.now()
    });
    await recordAuditLog({
      userId: userDoc.id,
      action: 'USER_LOGOUT',
      entity: 'users',
      entityId: userDoc.id,
      metadata: { firebaseTokensRevoked: Boolean(firebaseRevoked) }
    });
    return { loggedOut: true, tokenRevoked: true, firebaseTokensRevoked: Boolean(firebaseRevoked) };
  } catch (_) {
    return { loggedOut: true, tokenRevoked: Boolean(firebaseRevoked), firebaseTokensRevoked: Boolean(firebaseRevoked) };
  }
};

/**
 * Get profile of currently authenticated user from Firestore
 */
const getUserProfile = async (userId) => {
  assertDatabaseAvailable();

  const [userDoc, donorDoc] = await Promise.all([
    db.collection(USERS_COLLECTION).doc(String(userId)).get(),
    db.collection(DONORS_COLLECTION).doc(String(userId)).get()
  ]);

  if (!userDoc.exists) {
    const error = new Error('User not found');
    error.statusCode = 404;
    throw error;
  }

  const userData = userDoc.data();
  let bloodGroup = null;
  let donorProfileCompleted = false;

  if (isPublicRole(userData.role) && donorDoc.exists) {
    bloodGroup = donorDoc.data().bloodGroup || null;
    donorProfileCompleted = Boolean(bloodGroup);
  }

  return sanitizeUserOutput(userDoc.id, userData, bloodGroup, donorProfileCompleted);
};

/**
 * Password recovery request:
 * Never simulates email delivery or leaks account existence.
 * Supports configured transactional email providers (RESEND/SENDGRID/BREVO/SMTP);
 * returns honest 501 status when no transactional email provider is configured.
 */
const sendPasswordResetEmail = async (email) => {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail) {
    const error = new Error('Email address is required');
    error.statusCode = 400;
    throw error;
  }

  const { isEmailDeliveryConfigured, sendTransactionalEmail } = require('./emailService');
  if (!isEmailDeliveryConfigured(process.env)) {
    const error = new Error(
      'Password recovery email service is not configured. Please contact an administrator for account recovery.'
    );
    error.statusCode = 501;
    throw error;
  }

  // Generate a Firebase recovery link when Firebase Auth runtime is available, without exposing it in logs or responses
  if (auth && typeof auth.generatePasswordResetLink === 'function' && hasConfiguredCredentials()) {
    try {
      const resetLink = await auth.generatePasswordResetLink(normalizedEmail);
      await sendTransactionalEmail({
        to: normalizedEmail,
        subject: 'OBMS Password Reset Request',
        text: `A password reset was requested for your OBMS account.\n\nUse the secure link below to choose a new password:\n${resetLink}\n\nIf you did not request this reset, you can safely ignore this email.`,
        html: `<p>A password reset was requested for your OBMS account.</p><p><a href="${resetLink}">Reset your OBMS password</a></p><p>If you did not request this reset, you can safely ignore this email.</p>`
      });
    } catch (err) {
      // Do not enumerate non-existent accounts on user-not-found
      if (!err || err.code !== 'auth/user-not-found') {
        throw err;
      }
    }
  }

  return {
    accepted: true,
    message: 'If an account matches that email address, recovery instructions will be sent.'
  };
};

/**
 * Synchronize a Firebase Authentication user (verified via ID token) with Firestore `users` & `donors`.
 * Used when Firebase Authentication is enabled on obms-d42fd.
 * Strictly enforces PUBLIC_REGISTER_ROLES for new self-registered profiles.
 */
const syncFirebaseAuthUser = async ({
  uid,
  email,
  emailVerified = false,
  name,
  phone,
  role = ROLES.USER,
  bloodGroup = null,
  dateOfBirth = null,
  gender = null,
  address = null,
  city = null,
  state = null,
  pincode = null,
  syncContext = null
}) => {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  assertDatabaseAvailable();
  const userRef = db.collection(USERS_COLLECTION).doc(String(uid));
  const [existingDoc, tombstoneDoc, tombstoneEmailSnap] = await Promise.all([
    userRef.get(),
    db.collection(DELETED_ACCOUNTS_COLLECTION).doc(String(uid)).get(),
    normalizedEmail
      ? db
          .collection(DELETED_ACCOUNTS_COLLECTION)
          .where('emailHash', '==', hashEmailNormalized(normalizedEmail))
          .limit(1)
          .get()
      : Promise.resolve({ empty: true })
  ]);

  if (tombstoneDoc.exists || !tombstoneEmailSnap.empty) {
    const error = new Error(
      'This account was previously deactivated or deleted. Contact an administrator to review restoration.'
    );
    error.statusCode = 403;
    error.code = 'ACCOUNT_DEACTIVATED_OR_DELETED';
    throw error;
  }

  if (existingDoc.exists) {
    const existingData = existingDoc.data();
    if (existingData.isActive === false) {
      const error = new Error('Your account is inactive or suspended. Please contact an administrator.');
      error.statusCode = 403;
      throw error;
    }
    if (!emailVerified && !existingData.isVerified) {
      const error = new Error(
        'Email address is not verified. Please check your inbox and verify your email before signing in.'
      );
      error.statusCode = 403;
      throw error;
    }
    let mergedData = existingData;
    if (emailVerified && !existingData.isVerified) {
      const updatedAt = admin.firestore.Timestamp.now();
      await userRef.update({
        isVerified: true,
        updatedAt
      });
      mergedData = { ...existingData, isVerified: true, updatedAt };
    }
    let bloodGroup = null;
    let donorProfileCompleted = false;
    if (isPublicRole(mergedData.role)) {
      const donorDoc = await db.collection(DONORS_COLLECTION).doc(existingDoc.id).get();
      if (donorDoc.exists) {
        bloodGroup = donorDoc.data().bloodGroup || null;
        donorProfileCompleted = Boolean(bloodGroup);
      }
    }
    return sanitizeUserOutput(existingDoc.id, mergedData, bloodGroup, donorProfileCompleted);
  }

  // Safely handle pre-existing legacy Firestore user accounts with matching email
  if (normalizedEmail) {
    const emailMatches = await db
      .collection(USERS_COLLECTION)
      .where('email', '==', normalizedEmail)
      .limit(1)
      .get();
    if (!emailMatches.empty) {
      const legacyDoc = emailMatches.docs[0];
      const legacyData = legacyDoc.data();
      if (legacyData.isActive === false) {
        const error = new Error('Your account is inactive or suspended. Please contact an administrator.');
        error.statusCode = 403;
        throw error;
      }
      const legacyRole = String(legacyData.role || ROLES.USER).toUpperCase();
      if (!PUBLIC_REGISTER_ROLES.includes(legacyRole)) {
        const error = new Error(
          `Privileged legacy accounts (${legacyRole}) cannot be linked automatically via matching email address. An administrator must migrate or link this account explicitly via Admin SDK.`
        );
        error.statusCode = 403;
        throw error;
      }
      if (!emailVerified) {
        const error = new Error(
          'A legacy account with this email already exists. Please verify your email address before linking.'
        );
        error.statusCode = 409;
        error.code = 'LEGACY_EMAIL_VERIFICATION_REQUIRED';
        throw error;
      }
      if (!legacyData.firebaseUid || legacyData.firebaseUid === String(uid)) {
        await legacyDoc.ref.update({
          firebaseUid: String(uid),
          isVerified: true,
          updatedAt: admin.firestore.Timestamp.now()
        });
        await recordAuditLog({
          userId: legacyDoc.id,
          action: 'LEGACY_USER_LINKED_FIREBASE',
          entity: 'users',
          entityId: legacyDoc.id,
          metadata: { firebaseUid: String(uid), role: legacyRole }
        });
        return await getUserProfile(legacyDoc.id);
      }
      const error = new Error('Email is already bound to another Firebase identity.');
      error.statusCode = 409;
      throw error;
    }
  }

  // Prevent silent restoration of deleted/orphaned accounts on sign-in or when prior records/claims already exist
  let fbRecord = null;
  let existingClaimRole = null;
  if (auth && typeof auth.getUser === 'function' && (hasConfiguredCredentials() || process.env.FIREBASE_AUTH_EMULATOR_HOST)) {
    fbRecord = await auth.getUser(String(uid)).catch(() => null);
    if (fbRecord && fbRecord.disabled) {
      const error = new Error('This Firebase Authentication account is disabled.');
      error.statusCode = 403;
      error.code = 'ACCOUNT_DISABLED';
      throw error;
    }
    existingClaimRole = fbRecord?.customClaims?.role ? String(fbRecord.customClaims.role).toUpperCase() : null;
    if (existingClaimRole && !PUBLIC_REGISTER_ROLES.includes(existingClaimRole)) {
      const error = new Error(
        `Privileged Firebase account (${existingClaimRole}) profile is missing from Firestore and cannot be re-provisioned as a public user. Contact an authorized recovery operator.`
      );
      error.statusCode = 403;
      error.code = 'PRIVILEGED_PROFILE_RECOVERY_REQUIRED';
      throw error;
    }
    if (existingClaimRole) {
      const error = new Error(
        'Previously synced user profile is missing from Firestore and cannot be silently recreated. Contact an administrator for review.'
      );
      error.statusCode = 403;
      error.code = 'DELETED_PROFILE_RECOVERY_REQUIRED';
      throw error;
    }
  }

  // Reject silent recreation if child operational records already exist for this UID
  const [priorDonorDoc, priorReqSnap, priorDonSnap, priorApptSnap, priorNotifSnap] = await Promise.all([
    db.collection(DONORS_COLLECTION).doc(String(uid)).get(),
    db.collection('bloodRequests').where('requesterId', '==', String(uid)).limit(1).get(),
    db.collection('donations').where('donorId', '==', String(uid)).limit(1).get(),
    db.collection('appointments').where('donorId', '==', String(uid)).limit(1).get(),
    db.collection('notifications').where('userId', '==', String(uid)).limit(1).get()
  ]);
  if (
    priorDonorDoc.exists ||
    !priorReqSnap.empty ||
    !priorDonSnap.empty ||
    !priorApptSnap.empty ||
    !priorNotifSnap.empty
  ) {
    const error = new Error(
      'Existing OBMS operational records were found for this account without an active user profile. Automatic profile recreation is blocked; contact an administrator.'
    );
    error.statusCode = 403;
    error.code = 'DELETED_PROFILE_RECOVERY_REQUIRED';
    throw error;
  }

  // Also inspect prior PROVISION_ADMIN_FIREBASE / admin action logs so missing admin profiles fail closed
  try {
    const priorAdminSnap = await db
      .collection('auditLogs')
      .where('entityId', '==', String(uid))
      .limit(20)
      .get();
    const hadAdminProvision = priorAdminSnap.docs.some((d) => {
      const data = d.data();
      return data.action === 'PROVISION_ADMIN_FIREBASE' && data.metadata?.role === ROLES.ADMIN;
    });
    if (hadAdminProvision) {
      const error = new Error(
        'Administrator profile was removed from Firestore. An authorized infrastructure recovery operator must restore administrator access.'
      );
      error.statusCode = 403;
      error.code = 'PRIVILEGED_PROFILE_RECOVERY_REQUIRED';
      throw error;
    }
  } catch (auditErr) {
    if (auditErr && auditErr.statusCode === 403) throw auditErr;
  }

  // Existing-account sign-in (`login.html`) must never silently auto-register an account whose Firestore user doc is missing
  if (String(syncContext || '').trim().toLowerCase() === 'login') {
    const error = new Error(
      'Your OBMS user profile is missing or was deleted. Register as a new user or contact an administrator if restoration is required.'
    );
    error.statusCode = 403;
    error.code = 'PROFILE_NOT_FOUND_OR_DELETED';
    throw error;
  }

  const normalizedRole = String(role || ROLES.USER).trim().toUpperCase();
  if (!PUBLIC_REGISTER_ROLES.includes(normalizedRole)) {
    const error = new Error(
      `Public registration is permitted only for ${PUBLIC_REGISTER_ROLES.join(' or ')} accounts.`
    );
    error.statusCode = 403;
    throw error;
  }

  const now = admin.firestore.Timestamp.now();
  const userDocData = {
    userId: String(uid),
    firebaseUid: String(uid),
    name: String(name || email || 'User').trim(),
    email: String(email || '').trim().toLowerCase(),
    phone: String(phone || '').trim(),
    role: normalizedRole,
    bloodGroup: bloodGroup ? String(bloodGroup).toUpperCase() : null,
    bloodBankId: null,
    dateOfBirth: dateOfBirth ? admin.firestore.Timestamp.fromDate(new Date(dateOfBirth)) : null,
    gender: gender ? String(gender).toUpperCase() : null,
    address:
      address && typeof address === 'object'
        ? address
        : address || city || state || pincode
        ? {
            street: address || '',
            city: city || '',
            state: state || '',
            pincode: pincode || ''
          }
        : null,
    profileImageUrl: null,
    notificationPreferences: { ...DEFAULT_NOTIFICATION_PREFS },
    isActive: true,
    isVerified: Boolean(emailVerified),
    tokenVersion: 0,
    createdAt: now,
    updatedAt: now
  };

  const batch = db.batch();
  batch.set(userRef, userDocData);

  const shouldCreateDonorProfile = normalizedRole === ROLES.DONOR || Boolean(normalizedRole === ROLES.USER && bloodGroup);
  if (shouldCreateDonorProfile) {
    const donorRef = db.collection(DONORS_COLLECTION).doc(String(uid));
    batch.set(donorRef, {
      donorId: String(uid),
      userId: String(uid),
      bloodGroup: bloodGroup ? String(bloodGroup).toUpperCase() : null,
      weightKg: null,
      isEligible: true,
      clinicalClearanceRequired: true,
      medicalNotes: null,
      lastDonationDate: null,
      totalDonations: 0,
      preferredBloodBankId: null,
      isActive: true,
      createdAt: now,
      updatedAt: now
    });
  }

  await batch.commit();

  if (auth && typeof auth.setCustomUserClaims === 'function' && hasConfiguredCredentials()) {
    await auth.setCustomUserClaims(String(uid), { role: normalizedRole, bloodBankId: null }).catch(() => {});
  }

  await recordAuditLog({
    userId: String(uid),
    action: 'FIREBASE_USER_SYNCED',
    entity: 'users',
    entityId: String(uid),
    metadata: { role: normalizedRole }
  });

  return sanitizeUserOutput(
    String(uid),
    userDocData,
    bloodGroup ? String(bloodGroup).toUpperCase() : null,
    Boolean(shouldCreateDonorProfile && bloodGroup)
  );
};

/**
 * Self-service / authorized user account deactivation with tombstone and last-admin protection.
 * Preserves historical donation, request, inventory, and audit traceability while preventing orphaned re-sync.
 */
const deactivateUserAccount = async (
  userId,
  { password = null, reason = 'User requested account deactivation', actingUser = null } = {}
) => {
  assertDatabaseAvailable();
  const targetId = String(userId);
  const userRef = db.collection(USERS_COLLECTION).doc(targetId);
  const preCheckDoc = await userRef.get();
  if (!preCheckDoc.exists) {
    const err = new Error('User account not found');
    err.statusCode = 404;
    throw err;
  }
  const preCheckData = preCheckDoc.data();
  const isSelf = !actingUser || String(actingUser.id) === targetId;
  if (isSelf && preCheckData.passwordHash) {
    const ok = password ? await bcrypt.compare(String(password), preCheckData.passwordHash) : false;
    if (!ok) {
      const err = new Error('Invalid password confirmation for account deactivation.');
      err.statusCode = 401;
      throw err;
    }
  }

  const now = admin.firestore.Timestamp.now();
  const trimmedReason = String(reason || 'User requested account deactivation').trim().slice(0, 300);

  let previousRole = null;
  let normalizedEmail = '';
  let orgId = null;

  await db.runTransaction(async (transaction) => {
    const userDoc = await transaction.get(userRef);
    if (!userDoc.exists) {
      const err = new Error('User account not found');
      err.statusCode = 404;
      throw err;
    }

    const userData = userDoc.data();
    previousRole = String(userData.role || ROLES.USER).toUpperCase();
    normalizedEmail = String(userData.email || '').trim().toLowerCase();
    orgId = userData.organizationId || null;

    if (previousRole === ROLES.ADMIN && userData.isActive !== false) {
      const adminSnap = await transaction.get(
        db.collection(USERS_COLLECTION).where('role', '==', ROLES.ADMIN)
      );
      const otherActiveAdmins = adminSnap.docs.filter(
        (d) => d.id !== targetId && d.data().isActive !== false
      );
      if (otherActiveAdmins.length === 0) {
        const err = new Error('Cannot deactivate the last active platform administrator.');
        err.statusCode = 409;
        throw err;
      }
    }

    transaction.update(userRef, {
      isActive: false,
      deactivatedAt: now,
      deactivatedBy: actingUser ? String(actingUser.id) : targetId,
      deactivationReason: trimmedReason,
      tokenVersion: (Number(userData.tokenVersion) || 0) + 1,
      updatedAt: now
    });

    const tombstoneRef = db.collection(DELETED_ACCOUNTS_COLLECTION).doc(targetId);
    transaction.set(tombstoneRef, {
      uid: targetId,
      emailHash: normalizedEmail ? hashEmailNormalized(normalizedEmail) : null,
      previousRole,
      reason: trimmedReason,
      deactivatedBy: actingUser ? String(actingUser.id) : targetId,
      deactivatedAt: now
    });
  });

  // Revoke active organization memberships for deactivated user
  const memSnap = await db.collection(ORG_MEMBERS_COLLECTION).where('userId', '==', targetId).get();
  if (!memSnap.empty) {
    const batch = db.batch();
    memSnap.docs.forEach((docSnap) => {
      if (docSnap.data().status === 'ACTIVE') {
        batch.update(docSnap.ref, {
          status: 'REVOKED',
          revokedReason: 'Account deactivated',
          updatedAt: now
        });
      }
    });
    await batch.commit();
  }

  // Disable Firebase Auth user & revoke refresh tokens when Firebase Auth is active
  if (auth && (hasConfiguredCredentials() || process.env.FIREBASE_AUTH_EMULATOR_HOST)) {
    if (typeof auth.updateUser === 'function') {
      await auth.updateUser(targetId, { disabled: true }).catch(() => {});
    }
    if (typeof auth.revokeRefreshTokens === 'function') {
      await auth.revokeRefreshTokens(targetId).catch(() => {});
    }
  }

  await recordAuditLog({
    userId: actingUser ? String(actingUser.id) : targetId,
    action: 'USER_ACCOUNT_DEACTIVATED',
    entity: 'users',
    entityId: targetId,
    metadata: {
      previousRole,
      organizationId: orgId,
      reason: trimmedReason
    }
  });

  return {
    deactivated: true,
    userId: targetId,
    deactivatedAt: now.toDate().toISOString()
  };
};

module.exports = {
  registerUser,
  createUserAccount,
  loginUser,
  logoutUser,
  sendPasswordResetEmail,
  getUserProfile,
  syncFirebaseAuthUser,
  deactivateUserAccount,
  sanitizeUserOutput,
  toIsoString
};
