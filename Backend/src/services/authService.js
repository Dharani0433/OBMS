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
const RECOVERY_REQUESTS_COLLECTION = 'accountRecoveryRequests';
const ORG_MEMBERS_COLLECTION = 'organizationMembers';

const INSTITUTIONAL_INTENTS = Object.freeze(['HOSPITAL_REPRESENTATIVE', 'BLOOD_BANK_REPRESENTATIVE']);
const VALID_REG_INTENTS = Object.freeze(['INDIVIDUAL', ...INSTITUTIONAL_INTENTS]);

const normalizeRegistrationIntent = (rawIntent) => {
  const val = String(rawIntent || 'INDIVIDUAL').trim().toUpperCase();
  return VALID_REG_INTENTS.includes(val) ? val : 'INDIVIDUAL';
};

const enforceRoleSpecificRegistrationRules = ({
  registrationIntent = 'INDIVIDUAL',
  bloodGroup = null,
  dateOfBirth = null,
  gender = null,
  address = null,
  city = null,
  state = null,
  pincode = null,
  designation = null
} = {}) => {
  const intent = normalizeRegistrationIntent(registrationIntent);
  const isInstitutional = INSTITUTIONAL_INTENTS.includes(intent);
  if (isInstitutional) {
    if (bloodGroup || dateOfBirth || gender) {
      const err = new Error(
        'Personal donor fields (blood group, date of birth, gender) cannot be submitted for institutional representative registration.'
      );
      err.statusCode = 400;
      throw err;
    }
    return {
      intent,
      isInstitutional: true,
      designation: designation ? String(designation).trim().slice(0, 120) : null,
      bloodGroup: null,
      dateOfBirth: null,
      gender: null,
      address: null
    };
  }
  const normalizedAddress =
    address && typeof address === 'object'
      ? address
      : address || city || state || pincode
      ? {
          street: address || '',
          city: city || '',
          state: state || '',
          pincode: pincode || ''
        }
      : null;
  return {
    intent,
    isInstitutional: false,
    designation: null,
    bloodGroup: bloodGroup ? String(bloodGroup).toUpperCase() : null,
    dateOfBirth: dateOfBirth || null,
    gender: gender ? String(gender).toUpperCase() : null,
    address: normalizedAddress
  };
};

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
  registrationIntent = 'INDIVIDUAL',
  designation = null,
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
    registrationIntent,
    designation,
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
  registrationIntent = 'INDIVIDUAL',
  designation = null,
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
  const roleSpecific = enforceRoleSpecificRegistrationRules({
    registrationIntent,
    bloodGroup,
    dateOfBirth,
    gender,
    address,
    city,
    state,
    pincode,
    designation
  });

  const userDocData = {
    userId: authUid,
    name: userName,
    email: normalizedEmail,
    phone: userPhone,
    role: normalizedRole,
    registrationIntent: roleSpecific.intent,
    ...(roleSpecific.designation ? { designation: roleSpecific.designation } : {}),
    bloodGroup: roleSpecific.bloodGroup,
    bloodBankId: bloodBankId ? String(bloodBankId) : null,
    dateOfBirth: roleSpecific.dateOfBirth ? admin.firestore.Timestamp.fromDate(new Date(roleSpecific.dateOfBirth)) : null,
    gender: roleSpecific.gender,
    address: roleSpecific.address,
    profileImageUrl: null,
    isActive: true,
    isVerified: Boolean(isVerified),
    tokenVersion: 0,
    passwordHash,
    createdAt: now,
    updatedAt: now
  };

  // 4. Batch write user (+ donor profile ONLY if legacy DONOR role or individual user with explicit blood group — NEVER for institutional reps)
  const batch = db.batch();
  const userRef = db.collection(USERS_COLLECTION).doc(authUid);
  batch.set(userRef, userDocData);

  const shouldCreateDonorProfile =
    !roleSpecific.isInstitutional &&
    (normalizedRole === ROLES.DONOR || Boolean(normalizedRole === ROLES.USER && roleSpecific.bloodGroup));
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
  registrationIntent = 'INDIVIDUAL',
  designation = null,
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

  if (tombstoneDoc.exists) {
    const error = new Error(
      'This account was previously deactivated or deleted. Contact an administrator to review restoration.'
    );
    error.statusCode = 403;
    error.code = 'ACCOUNT_DEACTIVATED_OR_DELETED';
    error.recoveryEligible = false;
    throw error;
  }

  if (!tombstoneEmailSnap.empty && !existingDoc.exists) {
    const emailTombstone = tombstoneEmailSnap.docs[0].data() || {};
    // Only permit fresh re-registration when administrator permanent deletion explicitly permitted re-registration
    // and the current UID is a newly created Firebase Auth identity (old UID tombstoneDoc does not match).
    if (emailTombstone.allowReRegistration !== true) {
      const error = new Error(
        'This account was previously deactivated or suspended. Re-registration is restricted; contact an administrator.'
      );
      error.statusCode = 403;
      error.code = 'ACCOUNT_DEACTIVATED_OR_DELETED';
      error.recoveryEligible = false;
      throw error;
    }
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
      error.recoveryEligible = false;
      throw error;
    }
    if (existingClaimRole) {
      const error = new Error(
        'Previously synced user profile is missing from Firestore and cannot be silently recreated. You may submit an account recovery request for administrator approval.'
      );
      error.statusCode = 403;
      error.code = 'DELETED_PROFILE_RECOVERY_REQUIRED';
      error.recoveryEligible = Boolean(emailVerified);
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
      'Existing OBMS operational records were found for this account without an active user profile. Submit an account recovery request to restore your profile with its original history.'
    );
    error.statusCode = 403;
    error.code = 'DELETED_PROFILE_RECOVERY_REQUIRED';
    error.recoveryEligible = Boolean(emailVerified);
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
      error.recoveryEligible = false;
      throw error;
    }
  } catch (auditErr) {
    if (auditErr && auditErr.statusCode === 403) throw auditErr;
  }

  // Existing-account sign-in (`login.html`) must never silently auto-register an account whose Firestore user doc is missing
  if (String(syncContext || '').trim().toLowerCase() === 'login') {
    const error = new Error(
      'Your OBMS user profile is missing or was deleted. Verify your email ownership to submit an account recovery request or register a new account.'
    );
    error.statusCode = 403;
    error.code = 'PROFILE_NOT_FOUND_OR_DELETED';
    error.recoveryEligible = Boolean(emailVerified);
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

  const roleSpecific = enforceRoleSpecificRegistrationRules({
    registrationIntent,
    bloodGroup,
    dateOfBirth,
    gender,
    address,
    city,
    state,
    pincode,
    designation
  });

  const now = admin.firestore.Timestamp.now();
  const userDocData = {
    userId: String(uid),
    firebaseUid: String(uid),
    name: String(name || email || 'User').trim(),
    email: String(email || '').trim().toLowerCase(),
    phone: String(phone || '').trim(),
    role: normalizedRole,
    registrationIntent: roleSpecific.intent,
    ...(roleSpecific.designation ? { designation: roleSpecific.designation } : {}),
    bloodGroup: roleSpecific.bloodGroup,
    bloodBankId: null,
    dateOfBirth: roleSpecific.dateOfBirth ? admin.firestore.Timestamp.fromDate(new Date(roleSpecific.dateOfBirth)) : null,
    gender: roleSpecific.gender,
    address: roleSpecific.address,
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

  const shouldCreateDonorProfile =
    !roleSpecific.isInstitutional &&
    (normalizedRole === ROLES.DONOR || Boolean(normalizedRole === ROLES.USER && roleSpecific.bloodGroup));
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

/**
 * Inspect an Auth UID whose Firestore user profile may be missing, determining linked history
 * and strict eligibility for public profile restoration.
 */
const inspectMissingProfileAccount = async (uid, fallbackEmail = null) => {
  assertDatabaseAvailable();
  const targetUid = String(uid || '').trim();
  if (!targetUid) {
    const err = new Error('Target UID is required');
    err.statusCode = 400;
    throw err;
  }

  const fbRuntimeReady = Boolean(
    auth &&
      typeof auth.getUser === 'function' &&
      (hasConfiguredCredentials() || process.env.FIREBASE_AUTH_EMULATOR_HOST)
  );

  const [
    userDoc,
    tombstoneDoc,
    recoveryDoc,
    donorDoc,
    reqSnap,
    donSnap,
    apptSnap,
    notifSnap,
    auditSnap,
    fbRecord
  ] = await Promise.all([
    db.collection(USERS_COLLECTION).doc(targetUid).get(),
    db.collection(DELETED_ACCOUNTS_COLLECTION).doc(targetUid).get(),
    db.collection(RECOVERY_REQUESTS_COLLECTION).doc(targetUid).get(),
    db.collection(DONORS_COLLECTION).doc(targetUid).get(),
    db.collection('bloodRequests').where('requesterId', '==', targetUid).get(),
    db.collection('donations').where('donorId', '==', targetUid).get(),
    db.collection('appointments').where('donorId', '==', targetUid).get(),
    db.collection('notifications').where('userId', '==', targetUid).get(),
    db.collection('auditLogs').where('entityId', '==', targetUid).limit(25).get(),
    fbRuntimeReady ? auth.getUser(targetUid).catch(() => null) : Promise.resolve(null)
  ]);

  const resolvedEmail = String((fbRecord && fbRecord.email) || fallbackEmail || '')
    .trim()
    .toLowerCase();
  const emailVerified = Boolean(fbRecord ? fbRecord.emailVerified : true);
  const disabled = Boolean(fbRecord && fbRecord.disabled);
  const priorClaimRole =
    fbRecord && fbRecord.customClaims && fbRecord.customClaims.role
      ? String(fbRecord.customClaims.role).toUpperCase()
      : null;

  let hadPrivilegedHistory = Boolean(priorClaimRole && !PUBLIC_REGISTER_ROLES.includes(priorClaimRole));
  let previousAuditName = null;
  let previousAuditRole = null;
  auditSnap.docs.forEach((d) => {
    const a = d.data() || {};
    if (a.action === 'PROVISION_ADMIN_FIREBASE' || a.action === 'ADMIN_RECOVERED_PROFILE') {
      hadPrivilegedHistory = true;
      previousAuditRole = ROLES.ADMIN;
    }
    const metaRole = a.metadata && a.metadata.role ? String(a.metadata.role).toUpperCase() : null;
    if (metaRole && !PUBLIC_REGISTER_ROLES.includes(metaRole)) {
      hadPrivilegedHistory = true;
      if (!previousAuditRole) previousAuditRole = metaRole;
    }
    if (a.metadata && a.metadata.name && !previousAuditName) {
      previousAuditName = String(a.metadata.name);
    }
  });

  const tombstone = tombstoneDoc.exists ? tombstoneDoc.data() : null;
  const linkedRecordsSummary = {
    hasDonorProfile: donorDoc.exists,
    bloodGroup: donorDoc.exists ? donorDoc.data().bloodGroup || null : null,
    requests: reqSnap.size,
    donations: donSnap.size,
    appointments: apptSnap.size,
    notifications: notifSnap.size
  };

  let eligibility = 'ELIGIBLE_PUBLIC';
  if (userDoc.exists) {
    eligibility = 'ALREADY_ACTIVE';
  } else if (fbRuntimeReady && !fbRecord) {
    eligibility = 'AUTH_USER_NOT_FOUND';
  } else if (hadPrivilegedHistory) {
    eligibility = 'BLOCKED_PRIVILEGED';
  } else if (tombstone) {
    eligibility = 'BLOCKED_DEACTIVATED_OR_DELETED';
  } else if (disabled) {
    eligibility = 'BLOCKED_DISABLED';
  } else if (!emailVerified) {
    eligibility = 'BLOCKED_UNVERIFIED';
  }

  return {
    uid: targetUid,
    fbRuntimeReady,
    fbRecordExists: Boolean(fbRecord),
    email: resolvedEmail || null,
    displayName: (fbRecord && fbRecord.displayName) || previousAuditName || null,
    phoneNumber: (fbRecord && fbRecord.phoneNumber) || null,
    emailVerified,
    disabled,
    priorClaimRole: priorClaimRole || previousAuditRole || null,
    hadPrivilegedHistory,
    userDocExists: userDoc.exists,
    tombstone,
    recoveryRequest: recoveryDoc.exists ? { id: recoveryDoc.id, ...recoveryDoc.data() } : null,
    linkedRecordsSummary,
    eligibility
  };
};

const formatRecoveryRequestOutput = (docId, data = {}) => ({
  id: docId,
  uid: data.uid || docId,
  email: data.email || null,
  emailVerified: Boolean(data.emailVerified),
  requestedName: data.requestedName || null,
  phone: data.phone || null,
  reason: data.reason || '',
  status: data.status || 'PENDING',
  eligibilityType: data.eligibilityType || 'ORPHANED_MISSING_PROFILE',
  linkedRecordsSummary: data.linkedRecordsSummary || {
    hasDonorProfile: false,
    bloodGroup: null,
    requests: 0,
    donations: 0,
    appointments: 0,
    notifications: 0
  },
  reviewNote: data.reviewNote || null,
  reviewedBy: data.reviewedBy || null,
  reviewedAt: toIsoString(data.reviewedAt),
  restoredRole: data.restoredRole || null,
  createdAt: toIsoString(data.createdAt),
  updatedAt: toIsoString(data.updatedAt)
});

/**
 * Allow a verified Firebase Authentication user whose Firestore public profile is missing
 * to submit a controlled recovery request for administrator approval.
 */
const submitProfileRecoveryRequest = async ({
  uid,
  email,
  emailVerified = false,
  name = null,
  phone = null,
  reason = ''
}) => {
  assertDatabaseAvailable();
  if (!emailVerified) {
    const err = new Error('Verified email ownership is required before requesting profile recovery.');
    err.statusCode = 403;
    err.code = 'EMAIL_VERIFICATION_REQUIRED';
    throw err;
  }

  const inspection = await inspectMissingProfileAccount(uid, email);
  if (inspection.eligibility === 'ALREADY_ACTIVE') {
    const err = new Error('An active user profile already exists for this account.');
    err.statusCode = 409;
    throw err;
  }
  if (inspection.eligibility === 'BLOCKED_PRIVILEGED') {
    const err = new Error(
      'Privileged account profiles cannot be restored via self-service. An authorized infrastructure recovery operator must verify and restore access.'
    );
    err.statusCode = 403;
    err.code = 'PRIVILEGED_PROFILE_RECOVERY_REQUIRED';
    throw err;
  }
  if (
    inspection.eligibility === 'BLOCKED_DEACTIVATED_OR_DELETED' ||
    inspection.eligibility === 'BLOCKED_DISABLED'
  ) {
    const err = new Error(
      'Intentionally deleted, deactivated, or suspended accounts cannot be recovered automatically. Contact an administrator.'
    );
    err.statusCode = 403;
    err.code = 'ACCOUNT_DEACTIVATED_OR_DELETED';
    throw err;
  }

  const now = admin.firestore.Timestamp.now();
  const reqRef = db.collection(RECOVERY_REQUESTS_COLLECTION).doc(inspection.uid);
  const existingReq = await reqRef.get();
  const existingData = existingReq.exists ? existingReq.data() : null;

  const payload = {
    uid: inspection.uid,
    email: inspection.email || String(email || '').trim().toLowerCase(),
    emailVerified: true,
    requestedName: String(name || inspection.displayName || inspection.email || 'OBMS User').trim().slice(0, 100),
    phone: phone ? String(phone).trim().slice(0, 20) : (existingData && existingData.phone) || '',
    reason: String(reason || 'Missing user profile recovery requested').trim().slice(0, 500),
    status: 'PENDING',
    eligibilityType: 'ORPHANED_MISSING_PROFILE',
    linkedRecordsSummary: inspection.linkedRecordsSummary,
    priorClaimRole: inspection.priorClaimRole || null,
    reviewNote: null,
    reviewedBy: null,
    reviewedAt: null,
    updatedAt: now,
    createdAt: existingData && existingData.createdAt ? existingData.createdAt : now
  };

  await reqRef.set(payload, { merge: true });

  await recordAuditLog({
    userId: inspection.uid,
    action: 'ACCOUNT_RECOVERY_REQUESTED',
    entity: RECOVERY_REQUESTS_COLLECTION,
    entityId: inspection.uid,
    metadata: {
      email: payload.email,
      linkedRecords: inspection.linkedRecordsSummary
    }
  });

  return formatRecoveryRequestOutput(inspection.uid, payload);
};

const getMyRecoveryRequest = async (uid) => {
  assertDatabaseAvailable();
  const snap = await db.collection(RECOVERY_REQUESTS_COLLECTION).doc(String(uid)).get();
  if (!snap.exists) {
    return null;
  }
  return formatRecoveryRequestOutput(snap.id, snap.data());
};

/**
 * Authorized administrator restoration of an eligible missing public user profile using original UID.
 * Strictly prohibits restoring privileged accounts, unverified emails, disabled accounts, or permanent deletions.
 */
const restoreMissingPublicProfile = async ({
  targetUid,
  adminUserId,
  note = '',
  overrideName = null,
  overridePhone = null
}) => {
  assertDatabaseAvailable();
  const inspection = await inspectMissingProfileAccount(targetUid);

  if (inspection.eligibility === 'AUTH_USER_NOT_FOUND') {
    const err = new Error(`Firebase Authentication account ${targetUid} was not found.`);
    err.statusCode = 404;
    throw err;
  }
  if (inspection.eligibility === 'ALREADY_ACTIVE') {
    const err = new Error('An active Firestore profile already exists for this UID.');
    err.statusCode = 409;
    throw err;
  }
  if (inspection.eligibility === 'BLOCKED_PRIVILEGED') {
    const err = new Error(
      'Privileged account restoration is blocked from standard admin endpoints. Use the verified CLI operator recovery workflow.'
    );
    err.statusCode = 403;
    err.code = 'PRIVILEGED_PROFILE_RECOVERY_REQUIRED';
    throw err;
  }
  if (inspection.eligibility === 'BLOCKED_DISABLED' || inspection.eligibility === 'BLOCKED_DEACTIVATED_OR_DELETED') {
    const err = new Error(
      'Cannot restore an account that is disabled in Firebase Auth or marked permanently deleted/deactivated in tombstones.'
    );
    err.statusCode = 403;
    err.code = 'ACCOUNT_DEACTIVATED_OR_DELETED';
    throw err;
  }
  if (inspection.eligibility === 'BLOCKED_UNVERIFIED') {
    const err = new Error('Cannot restore profile: Firebase email ownership is not verified.');
    err.statusCode = 409;
    throw err;
  }

  const reqDoc = inspection.recoveryRequest;
  const restoredName = String(
    overrideName ||
      (reqDoc && reqDoc.requestedName) ||
      inspection.displayName ||
      inspection.email ||
      'OBMS User'
  )
    .trim()
    .slice(0, 100);
  const restoredPhone = String(
    overridePhone || (reqDoc && reqDoc.phone) || inspection.phoneNumber || ''
  )
    .trim()
    .slice(0, 20);
  const restoredEmail = String(inspection.email || (reqDoc && reqDoc.email) || '')
    .trim()
    .toLowerCase();

  const now = admin.firestore.Timestamp.now();
  const userDocData = {
    userId: inspection.uid,
    firebaseUid: inspection.uid,
    name: restoredName,
    email: restoredEmail,
    phone: restoredPhone,
    role: ROLES.USER,
    bloodGroup: inspection.linkedRecordsSummary.bloodGroup || null,
    bloodBankId: null,
    profileImageUrl: null,
    notificationPreferences: { ...DEFAULT_NOTIFICATION_PREFS },
    isActive: true,
    isVerified: true,
    tokenVersion: 0,
    recoveredFromMissingProfile: true,
    recoveredAt: now,
    recoveredBy: String(adminUserId),
    createdAt: now,
    updatedAt: now
  };

  const batch = db.batch();
  batch.set(db.collection(USERS_COLLECTION).doc(inspection.uid), userDocData);
  if (reqDoc) {
    batch.update(db.collection(RECOVERY_REQUESTS_COLLECTION).doc(inspection.uid), {
      status: 'APPROVED',
      reviewedBy: String(adminUserId),
      reviewedAt: now,
      reviewNote: String(note || 'Approved by platform administrator').trim().slice(0, 300),
      restoredRole: ROLES.USER,
      updatedAt: now
    });
  }
  await batch.commit();

  if (
    auth &&
    typeof auth.setCustomUserClaims === 'function' &&
    (hasConfiguredCredentials() || process.env.FIREBASE_AUTH_EMULATOR_HOST)
  ) {
    await auth
      .setCustomUserClaims(inspection.uid, { role: ROLES.USER, bloodBankId: null })
      .catch(() => {});
  }

  await recordAuditLog({
    userId: String(adminUserId),
    action: 'ADMIN_APPROVE_PROFILE_RECOVERY',
    entity: USERS_COLLECTION,
    entityId: inspection.uid,
    metadata: {
      restoredRole: ROLES.USER,
      linkedRecords: inspection.linkedRecordsSummary,
      reviewNote: note ? String(note).slice(0, 200) : null
    }
  });

  return sanitizeUserOutput(
    inspection.uid,
    userDocData,
    userDocData.bloodGroup,
    Boolean(userDocData.bloodGroup)
  );
};

const reviewRecoveryRequest = async ({
  targetUid,
  decision,
  note = '',
  adminUserId,
  overrideName = null,
  overridePhone = null
}) => {
  assertDatabaseAvailable();
  const normDecision = String(decision || '').trim().toUpperCase();
  if (!['APPROVE', 'REJECT'].includes(normDecision)) {
    const err = new Error('Decision must be APPROVE or REJECT.');
    err.statusCode = 400;
    throw err;
  }

  if (normDecision === 'APPROVE') {
    const restoredUser = await restoreMissingPublicProfile({
      targetUid,
      adminUserId,
      note,
      overrideName,
      overridePhone
    });
    return { decision: 'APPROVED', user: restoredUser };
  }

  const reqRef = db.collection(RECOVERY_REQUESTS_COLLECTION).doc(String(targetUid));
  const reqDoc = await reqRef.get();
  if (!reqDoc.exists) {
    const err = new Error(`Recovery request for UID ${targetUid} not found.`);
    err.statusCode = 404;
    throw err;
  }

  const now = admin.firestore.Timestamp.now();
  const reviewNote = String(note || 'Rejected by administrator').trim().slice(0, 300);
  await reqRef.update({
    status: 'REJECTED',
    reviewedBy: String(adminUserId),
    reviewedAt: now,
    reviewNote,
    updatedAt: now
  });

  await recordAuditLog({
    userId: String(adminUserId),
    action: 'ADMIN_REJECT_PROFILE_RECOVERY',
    entity: RECOVERY_REQUESTS_COLLECTION,
    entityId: String(targetUid),
    metadata: { reviewNote }
  });

  const updatedSnap = await reqRef.get();
  return {
    decision: 'REJECTED',
    request: formatRecoveryRequestOutput(String(targetUid), updatedSnap.data())
  };
};

/**
 * Authorized permanent account deletion coordinating Firebase Auth, Firestore user profile,
 * session revocation, deletion tombstones, safe re-registration policy, and historical record preservation.
 */
const permanentlyDeleteUserAccount = async (
  targetIdInput,
  {
    confirmText = '',
    confirmTargetId = '',
    reason = '',
    allowReRegistration = true,
    actingAdminId = null
  } = {}
) => {
  assertDatabaseAvailable();
  const targetId = String(targetIdInput || '').trim();
  if (!targetId) {
    const err = new Error('Target account ID is required.');
    err.statusCode = 400;
    throw err;
  }
  if (actingAdminId && String(actingAdminId) === targetId) {
    const err = new Error('Administrators cannot permanently delete their own active account.');
    err.statusCode = 403;
    throw err;
  }
  if (String(confirmText).trim().toUpperCase() !== 'DELETE' || String(confirmTargetId).trim() !== targetId) {
    const err = new Error('Explicit confirmation (confirmText="DELETE" and matching account ID) is required.');
    err.statusCode = 400;
    throw err;
  }
  const cleanReason = String(reason || '').trim().slice(0, 300);
  if (cleanReason.length < 5) {
    const err = new Error('A permanent deletion reason of at least 5 characters is required.');
    err.statusCode = 400;
    throw err;
  }

  const fbRuntimeReady = Boolean(
    auth && (hasConfiguredCredentials() || process.env.FIREBASE_AUTH_EMULATOR_HOST)
  );
  const [userDoc, fbRecord, donorDoc, reqDoc, auditSnap] = await Promise.all([
    db.collection(USERS_COLLECTION).doc(targetId).get(),
    fbRuntimeReady && typeof auth.getUser === 'function'
      ? auth.getUser(targetId).catch(() => null)
      : Promise.resolve(null),
    db.collection(DONORS_COLLECTION).doc(targetId).get(),
    db.collection(RECOVERY_REQUESTS_COLLECTION).doc(targetId).get(),
    db.collection('auditLogs').where('entityId', '==', targetId).limit(20).get()
  ]);

  if (!userDoc.exists && !fbRecord) {
    const err = new Error(`Account ${targetId} not found in Firestore or Firebase Authentication.`);
    err.statusCode = 404;
    throw err;
  }

  const userData = userDoc.exists ? userDoc.data() : {};
  const claimRole = fbRecord?.customClaims?.role ? String(fbRecord.customClaims.role).toUpperCase() : null;
  const hadAdminAudit = auditSnap.docs.some((d) => {
    const a = d.data() || {};
    return (
      (a.action === 'PROVISION_ADMIN_FIREBASE' || a.action === 'ADMIN_RECOVERED_PROFILE') &&
      (!a.metadata?.role || String(a.metadata.role).toUpperCase() === ROLES.ADMIN)
    );
  });
  const resolvedRole = String(userData.role || claimRole || ROLES.USER).toUpperCase();

  if (resolvedRole === ROLES.ADMIN || hadAdminAudit) {
    const err = new Error('Platform administrator accounts cannot be permanently deleted through application APIs.');
    err.statusCode = 403;
    throw err;
  }

  const normalizedEmail = String(userData.email || fbRecord?.email || '')
    .trim()
    .toLowerCase();
  const fbUid = String(userData.firebaseUid || targetId);
  const now = admin.firestore.Timestamp.now();

  // Fail-closed step 1: disable Firebase Auth & revoke refresh tokens BEFORE mutating Firestore
  // so a transient Firebase Auth outage aborts safely before partial DB deletion.
  let firebaseDisabled = false;
  if (fbRuntimeReady && fbRecord) {
    try {
      if (typeof auth.updateUser === 'function') {
        await auth.updateUser(fbUid, { disabled: true });
        firebaseDisabled = true;
      }
      if (typeof auth.revokeRefreshTokens === 'function') {
        await auth.revokeRefreshTokens(fbUid);
      }
    } catch (preErr) {
      if (!preErr || preErr.code !== 'auth/user-not-found') {
        const err = new Error(
          `Permanent deletion aborted safely before database mutation because Firebase Authentication could not be disabled: ${preErr?.message || 'Auth service unavailable'}`
        );
        err.statusCode = 503;
        err.code = 'AUTH_PREDELETE_ABORTED';
        throw err;
      }
    }
  }

  const memSnap = await db.collection(ORG_MEMBERS_COLLECTION).where('userId', '==', targetId).get();

  const batch = db.batch();
  if (userDoc.exists) {
    batch.delete(userDoc.ref);
  }
  if (donorDoc.exists) {
    // Preserve donor operational & blood group linkage for historical donations/appointments while deactivating profile
    batch.update(donorDoc.ref, {
      isActive: false,
      accountDeleted: true,
      deletedAt: now,
      updatedAt: now
    });
  }
  if (reqDoc.exists && reqDoc.data().status === 'PENDING') {
    batch.update(reqDoc.ref, {
      status: 'REJECTED',
      reviewedBy: actingAdminId ? String(actingAdminId) : null,
      reviewedAt: now,
      reviewNote: 'Account permanently deleted by administrator',
      updatedAt: now
    });
  }
  memSnap.docs.forEach((mDoc) => {
    if (mDoc.data().status === 'ACTIVE') {
      batch.update(mDoc.ref, {
        status: 'REVOKED',
        revokedReason: 'Account permanently deleted',
        updatedAt: now
      });
    }
  });

  const needsAuthDelete = Boolean(fbRuntimeReady && typeof auth.deleteUser === 'function');
  const tombstoneRef = db.collection(DELETED_ACCOUNTS_COLLECTION).doc(targetId);
  batch.set(tombstoneRef, {
    uid: targetId,
    firebaseUid: fbUid,
    emailHash: normalizedEmail ? hashEmailNormalized(normalizedEmail) : null,
    previousRole: resolvedRole,
    deletionType: 'PERMANENT_DELETE',
    allowReRegistration: Boolean(allowReRegistration),
    reason: cleanReason,
    firebaseDisabled,
    firebaseAuthDeleted: !needsAuthDelete,
    reconciliationRequired: needsAuthDelete,
    reconciliationError: null,
    deletedBy: actingAdminId ? String(actingAdminId) : null,
    deletedAt: now
  });

  await batch.commit();

  let firebaseDeleted = false;
  let partialFailureError = null;
  if (needsAuthDelete) {
    try {
      await auth.deleteUser(fbUid);
      firebaseDeleted = true;
    } catch (delErr) {
      if (delErr && delErr.code === 'auth/user-not-found') {
        firebaseDeleted = true;
      } else {
        partialFailureError = (delErr && delErr.message) || 'Firebase Auth user deletion failed';
      }
    }

    if (firebaseDeleted) {
      await tombstoneRef.update({
        firebaseAuthDeleted: true,
        reconciliationRequired: false,
        reconciliationError: null,
        reconciledAt: admin.firestore.Timestamp.now()
      });
    } else {
      await tombstoneRef.update({
        firebaseAuthDeleted: false,
        reconciliationRequired: true,
        reconciliationError: String(partialFailureError).slice(0, 300)
      });
    }
  }

  await recordAuditLog({
    userId: actingAdminId ? String(actingAdminId) : targetId,
    action: partialFailureError ? 'ADMIN_PERMANENT_DELETE_PARTIAL_FAILURE' : 'ADMIN_PERMANENT_DELETE_USER',
    entity: USERS_COLLECTION,
    entityId: targetId,
    metadata: {
      previousRole: resolvedRole,
      allowReRegistration: Boolean(allowReRegistration),
      firebaseDisabled,
      firebaseAuthDeleted: firebaseDeleted,
      reconciliationRequired: Boolean(partialFailureError),
      ...(partialFailureError ? { error: String(partialFailureError).slice(0, 200) } : {}),
      reason: cleanReason,
      preservedClinicalHistory: true
    }
  });

  return {
    deleted: true,
    userId: targetId,
    firebaseDisabled,
    firebaseAuthDeleted: firebaseDeleted,
    partialFailure: Boolean(partialFailureError),
    reconciliationRequired: Boolean(partialFailureError),
    allowReRegistration: Boolean(allowReRegistration),
    preservedClinicalHistory: true
  };
};

/**
 * Retry and reconcile an interrupted Firebase Authentication deletion recorded on a PERMANENT_DELETE tombstone.
 */
const reconcileInterruptedDeletion = async (targetIdInput, { actingAdminId = null } = {}) => {
  assertDatabaseAvailable();
  const targetId = String(targetIdInput || '').trim();
  if (!targetId) {
    const err = new Error('Target UID is required for deletion reconciliation.');
    err.statusCode = 400;
    throw err;
  }

  const tombRef = db.collection(DELETED_ACCOUNTS_COLLECTION).doc(targetId);
  const tombDoc = await tombRef.get();
  if (!tombDoc.exists) {
    const err = new Error(`Deletion tombstone not found for account ${targetId}.`);
    err.statusCode = 404;
    throw err;
  }

  const tombData = tombDoc.data() || {};
  if (tombData.deletionType !== 'PERMANENT_DELETE') {
    const err = new Error('Only permanent deletion tombstones can be reconciled here.');
    err.statusCode = 400;
    throw err;
  }

  const fbUid = String(tombData.firebaseUid || targetId);
  const fbRuntimeReady = Boolean(
    auth && (hasConfiguredCredentials() || process.env.FIREBASE_AUTH_EMULATOR_HOST)
  );
  if (!fbRuntimeReady || typeof auth.deleteUser !== 'function') {
    const err = new Error('Firebase Authentication runtime is unavailable to complete deletion reconciliation.');
    err.statusCode = 503;
    throw err;
  }

  try {
    if (typeof auth.updateUser === 'function') {
      await auth.updateUser(fbUid, { disabled: true }).catch((e) => {
        if (e && e.code !== 'auth/user-not-found') throw e;
      });
    }
    if (typeof auth.revokeRefreshTokens === 'function') {
      await auth.revokeRefreshTokens(fbUid).catch((e) => {
        if (e && e.code !== 'auth/user-not-found') throw e;
      });
    }
    await auth.deleteUser(fbUid).catch((e) => {
      if (e && e.code !== 'auth/user-not-found') throw e;
    });
  } catch (err) {
    await tombRef.update({
      reconciliationRequired: true,
      reconciliationError: String(err?.message || 'Reconciliation retry failed').slice(0, 300),
      updatedAt: admin.firestore.Timestamp.now()
    });
    const outErr = new Error(`Deletion reconciliation retry failed: ${err?.message || 'Auth error'}`);
    outErr.statusCode = 503;
    throw outErr;
  }

  const now = admin.firestore.Timestamp.now();
  await tombRef.update({
    firebaseAuthDeleted: true,
    firebaseDisabled: true,
    reconciliationRequired: false,
    reconciliationError: null,
    reconciledAt: now,
    reconciledBy: actingAdminId ? String(actingAdminId) : null
  });

  await recordAuditLog({
    userId: actingAdminId ? String(actingAdminId) : targetId,
    action: 'ADMIN_RECONCILE_ACCOUNT_DELETION',
    entity: DELETED_ACCOUNTS_COLLECTION,
    entityId: targetId,
    metadata: { firebaseAuthDeleted: true }
  });

  return {
    reconciled: true,
    userId: targetId,
    firebaseAuthDeleted: true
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
  inspectMissingProfileAccount,
  submitProfileRecoveryRequest,
  getMyRecoveryRequest,
  restoreMissingPublicProfile,
  reviewRecoveryRequest,
  permanentlyDeleteUserAccount,
  reconcileInterruptedDeletion,
  formatRecoveryRequestOutput,
  RECOVERY_REQUESTS_COLLECTION,
  DELETED_ACCOUNTS_COLLECTION,
  sanitizeUserOutput,
  toIsoString
};
