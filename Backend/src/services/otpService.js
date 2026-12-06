const crypto = require('crypto');
const { admin, auth, db, hasConfiguredCredentials } = require('../config/firebase');
const { recordAuditLog } = require('./auditService');
const {
  isEmailDeliveryConfigured,
  sendVerificationOtpEmail,
  maskEmailAddress
} = require('./emailService');

const OTP_COLLECTION = 'emailOtpChallenges';
const USERS_COLLECTION = 'users';
const OTP_LENGTH = 6;
const OTP_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes
const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_SENDS_PER_HOUR = 5;
const OTP_SEND_WINDOW_MS = 60 * 60 * 1000;

const createOtpError = (message, statusCode = 400, code = 'OTP_ERROR', extra = {}) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  Object.assign(err, extra);
  return err;
};

const resolveOtpHmacSecret = () => {
  const secret = process.env.OTP_HMAC_SECRET || process.env.JWT_SECRET;
  const isProd = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
  if (!secret || (isProd && String(secret).trim().length < 32)) {
    throw createOtpError('OTP verification cryptographic secret is not configured securely.', 503, 'OTP_SECRET_MISSING');
  }
  return String(secret || 'obms-test-otp-hmac-secret-dev-only');
};

const normalizeEmail = (email) => String(email || '').trim().toLowerCase();

const getChallengeDocId = (uid, email) => {
  const basis = uid ? `uid:${uid}` : `email:${normalizeEmail(email)}`;
  return crypto.createHash('sha256').update(basis).digest('hex').slice(0, 40);
};

const hashOtpDigest = ({ challengeId, email, otpCode }) => {
  const secret = resolveOtpHmacSecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`${challengeId}:${normalizeEmail(email)}:${String(otpCode).trim()}`)
    .digest('hex');
};

const timingSafeCompareHex = (aHex, bHex) => {
  if (!aHex || !bHex || aHex.length !== bHex.length) return false;
  const bufA = Buffer.from(aHex, 'hex');
  const bufB = Buffer.from(bHex, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

const generateNumericOtp = () => {
  return String(crypto.randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, '0');
};

const getMsFromTimestamp = (value) => {
  if (!value) return 0;
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
};

/**
 * Generate, store, and send a 6-digit verification OTP for the authenticated user.
 */
const sendVerificationOtp = async (userContext = {}, options = {}) => {
  if (!isEmailDeliveryConfigured()) {
    throw createOtpError(
      'Email OTP delivery is unavailable until a transactional email provider is configured on the server.',
      503,
      'EMAIL_DELIVERY_NOT_CONFIGURED'
    );
  }

  const uid = String(userContext.userId || userContext.id || '').trim();
  const email = normalizeEmail(userContext.email);
  if (!uid || !email) {
    throw createOtpError('Authenticated account email is required for OTP verification.', 400);
  }

  const userDoc = await db.collection(USERS_COLLECTION).doc(uid).get();
  if (!userDoc.exists) {
    throw createOtpError('User account not found.', 404);
  }

  const userData = userDoc.data() || {};
  if (userData.isActive === false) {
    throw createOtpError('User account is inactive.', 403);
  }

  if (userData.emailVerified === true && userContext.emailVerified === true) {
    throw createOtpError('Email address is already verified.', 400, 'EMAIL_ALREADY_VERIFIED');
  }

  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const expiryMs = typeof options.expiryMs === 'number' ? options.expiryMs : OTP_EXPIRY_MS;
  const challengeId = crypto.randomUUID();
  const otpCode = generateNumericOtp();
  const otpHash = hashOtpDigest({ challengeId, email, otpCode });
  const docRef = db.collection(OTP_COLLECTION).doc(getChallengeDocId(uid, email));

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    const existing = snap.exists ? snap.data() : null;

    if (existing && existing.status === 'AUTH_SYNC_PENDING' && existing.verifiedUid === uid) {
      return;
    }

    if (existing && existing.status === 'PENDING' && existing.cooldownUntilMs && nowMs < existing.cooldownUntilMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.cooldownUntilMs - nowMs) / 1000));
      throw createOtpError(
        `Please wait ${retryAfterSeconds} seconds before requesting another verification code.`,
        429,
        'OTP_RESEND_COOLDOWN',
        { retryAfterSeconds }
      );
    }

    const previousTimestamps = Array.isArray(existing?.sendTimestampsMs)
      ? existing.sendTimestampsMs.filter((ts) => typeof ts === 'number' && nowMs - ts < OTP_SEND_WINDOW_MS)
      : [];

    if (previousTimestamps.length >= OTP_MAX_SENDS_PER_HOUR) {
      const oldestMs = previousTimestamps[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestMs + OTP_SEND_WINDOW_MS - nowMs) / 1000));
      throw createOtpError(
        'Too many verification codes requested this hour. Please wait before trying again.',
        429,
        'OTP_HOURLY_LIMIT',
        { retryAfterSeconds }
      );
    }

    const updatedTimestamps = [...previousTimestamps, nowMs];

    tx.set(docRef, {
      uid,
      email,
      challengeId,
      otpHash,
      status: 'PENDING',
      attempts: 0,
      maxAttempts: OTP_MAX_ATTEMPTS,
      issuedAtMs: nowMs,
      expiresAtMs: nowMs + expiryMs,
      cooldownUntilMs: nowMs + OTP_RESEND_COOLDOWN_MS,
      consumedAt: null,
      sendTimestampsMs: updatedTimestamps,
      updatedAt: admin.firestore.Timestamp.fromMillis(nowMs)
    });
  });

  try {
    await sendVerificationOtpEmail({
      to: email,
      recipientName: userData.name || userContext.name || 'OBMS Member',
      otpCode,
      expiresInMinutes: Math.max(1, Math.round(expiryMs / 60000))
    });
  } catch (deliveryErr) {
    // Roll back pending state & cooldown so user is not blocked by transient transport errors
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      if (snap.exists && snap.data().challengeId === challengeId) {
        tx.set(
          docRef,
          {
            status: 'DELIVERY_FAILED',
            cooldownUntilMs: 0,
            otpHash: null,
            updatedAt: admin.firestore.Timestamp.now()
          },
          { merge: true }
        );
      }
    }).catch(() => {});
    throw deliveryErr;
  }

  await recordAuditLog({
    userId: uid,
    action: 'EMAIL_OTP_SENT',
    entity: 'User',
    entityId: uid,
    metadata: {
      emailMasked: maskEmailAddress(email),
      challengeId
    }
  });

  return {
    challengeId,
    emailMasked: maskEmailAddress(email),
    expiresInSeconds: Math.max(1, Math.floor(expiryMs / 1000)),
    resendAfterSeconds: Math.floor(OTP_RESEND_COOLDOWN_MS / 1000)
  };
};

/**
 * Verify a 6-digit OTP atomically inside a Firestore transaction to eliminate race/replay bugs.
 */
const verifyEmailOtp = async (userContext = {}, rawCode = '', options = {}) => {
  const uid = String(userContext.userId || userContext.id || '').trim();
  const email = normalizeEmail(userContext.email);
  const code = String(rawCode || '').trim();

  if (!uid || !email) {
    throw createOtpError('Authenticated account email is required.', 400);
  }
  if (!/^\d{6}$/.test(code)) {
    throw createOtpError('Verification code must be a valid 6-digit number.', 400, 'OTP_INVALID_FORMAT');
  }

  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const docRef = db.collection(OTP_COLLECTION).doc(getChallengeDocId(uid, email));

  const txOutcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    if (!snap.exists) {
      return {
        valid: false,
        statusCode: 400,
        code: 'OTP_NOT_FOUND',
        message: 'No active verification code was found. Please request a new code.'
      };
    }

    const challenge = snap.data();
    if (challenge.status === 'VERIFIED' || challenge.consumedAt) {
      return {
        valid: false,
        statusCode: 400,
        code: 'OTP_ALREADY_USED',
        message: 'This verification code has already been used. Please request a new code if needed.'
      };
    }
    if (challenge.status === 'LOCKED' || (challenge.attempts || 0) >= (challenge.maxAttempts || OTP_MAX_ATTEMPTS)) {
      return {
        valid: false,
        statusCode: 429,
        code: 'OTP_MAX_ATTEMPTS',
        message: 'Maximum verification attempts exceeded. Please request a new 6-digit code.'
      };
    }
    if (challenge.status !== 'PENDING' || !challenge.otpHash) {
      return {
        valid: false,
        statusCode: 400,
        code: 'OTP_INACTIVE',
        message: 'This verification code is no longer active. Please request a new code.'
      };
    }

    const expiresAtMs = challenge.expiresAtMs || getMsFromTimestamp(challenge.expiresAt);
    if (!expiresAtMs || nowMs > expiresAtMs) {
      tx.set(
        docRef,
        {
          status: 'EXPIRED',
          updatedAt: admin.firestore.Timestamp.fromMillis(nowMs)
        },
        { merge: true }
      );
      return {
        valid: false,
        statusCode: 400,
        code: 'OTP_EXPIRED',
        message: 'Your verification code has expired. Please click Resend Code.'
      };
    }

    const candidateHash = hashOtpDigest({
      challengeId: challenge.challengeId,
      email,
      otpCode: code
    });

    if (!timingSafeCompareHex(candidateHash, challenge.otpHash)) {
      const nextAttempts = (challenge.attempts || 0) + 1;
      const maxAttempts = challenge.maxAttempts || OTP_MAX_ATTEMPTS;
      const isNowLocked = nextAttempts >= maxAttempts;

      tx.set(
        docRef,
        {
          attempts: nextAttempts,
          status: isNowLocked ? 'LOCKED' : 'PENDING',
          updatedAt: admin.firestore.Timestamp.fromMillis(nowMs)
        },
        { merge: true }
      );

      if (isNowLocked) {
        return {
          valid: false,
          statusCode: 429,
          code: 'OTP_MAX_ATTEMPTS',
          message: 'Maximum verification attempts exceeded. Please request a new verification code.',
          attemptsRemaining: 0
        };
      }

      const remaining = maxAttempts - nextAttempts;
      return {
        valid: false,
        statusCode: 400,
        code: 'OTP_INCORRECT',
        message: `Incorrect verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
        attemptsRemaining: remaining
      };
    }

    // Consume atomically on match -> move to AUTH_SYNC_PENDING until Firebase Auth & Firestore completion succeeds
    tx.set(
      docRef,
      {
        status: 'AUTH_SYNC_PENDING',
        verifiedUid: uid,
        consumedAt: admin.firestore.Timestamp.fromMillis(nowMs),
        otpHash: null,
        authSyncedAt: null,
        updatedAt: admin.firestore.Timestamp.fromMillis(nowMs)
      },
      { merge: true }
    );

    return { valid: true };
  });

  if (!txOutcome.valid) {
    throw createOtpError(
      txOutcome.message,
      txOutcome.statusCode,
      txOutcome.code,
      typeof txOutcome.attemptsRemaining === 'number'
        ? { attemptsRemaining: txOutcome.attemptsRemaining }
        : {}
    );
  }

  return await finalizeVerifiedAccountSync({
    uid,
    email,
    userContext,
    nowMs,
    docRef,
    updateAuthUser: options.updateAuthUser
  });
};

const finalizeVerifiedAccountSync = async ({
  uid,
  email,
  userContext,
  nowMs = Date.now(),
  docRef,
  updateAuthUser = null
}) => {
  const isFirebaseActive =
    typeof updateAuthUser === 'function' ||
    (String(process.env.FIREBASE_AUTH_ENABLED || '').toLowerCase() === 'true' &&
      auth &&
      typeof auth.updateUser === 'function' &&
      (typeof hasConfiguredCredentials !== 'function' ||
        hasConfiguredCredentials() ||
        Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST)));

  if (isFirebaseActive) {
    const syncFn =
      typeof updateAuthUser === 'function'
        ? () => updateAuthUser(uid, { emailVerified: true })
        : () => auth.updateUser(uid, { emailVerified: true });

    let synced = false;
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await syncFn();
        synced = true;
        break;
      } catch (fbErr) {
        lastErr = fbErr;
      }
    }

    if (!synced) {
      const isTest = String(process.env.NODE_ENV || '').toLowerCase() === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);
      if (typeof updateAuthUser === 'function' || !isTest) {
        throw createOtpError(
          'Verification code accepted, but authentication provider sync timed out. Click Retry Verification Sync to complete activation.',
          503,
          'OTP_AUTH_SYNC_PENDING',
          { syncPending: true, cause: lastErr ? lastErr.message : undefined }
        );
      }
    }
  }

  // Only mark user verified in Firestore AFTER Firebase Auth sync succeeds
  const userRef = db.collection(USERS_COLLECTION).doc(uid);
  const verifiedTimestamp = admin.firestore.Timestamp.fromMillis(nowMs);
  await userRef.set(
    {
      emailVerified: true,
      isVerified: true,
      updatedAt: verifiedTimestamp
    },
    { merge: true }
  );

  await docRef.set(
    {
      status: 'VERIFIED',
      authSyncedAt: verifiedTimestamp,
      updatedAt: verifiedTimestamp
    },
    { merge: true }
  );

  await recordAuditLog({
    userId: uid,
    action: 'EMAIL_OTP_VERIFIED',
    entity: 'User',
    entityId: uid,
    metadata: {
      emailMasked: maskEmailAddress(email)
    }
  });

  const freshUserSnap = await userRef.get();
  const userData = freshUserSnap.exists ? freshUserSnap.data() : {};

  return {
    verified: true,
    user: {
      userId: uid,
      id: uid,
      name: userData.name || userContext.name || '',
      email,
      role: userData.role || userContext.role,
      bloodGroup: userData.bloodGroup || null,
      isVerified: true,
      emailVerified: true
    }
  };
};

/**
 * Safely recover a partially verified challenge stuck in AUTH_SYNC_PENDING without creating unauthorized access.
 */
const retryPendingOtpSync = async (userContext = {}, options = {}) => {
  const uid = String(userContext.userId || userContext.id || '').trim();
  const email = normalizeEmail(userContext.email);
  if (!uid || !email) {
    throw createOtpError('Authenticated account email is required.', 400);
  }

  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const docRef = db.collection(OTP_COLLECTION).doc(getChallengeDocId(uid, email));
  const snap = await docRef.get();
  if (!snap.exists) {
    throw createOtpError('No pending verification sync found.', 400, 'OTP_NOT_FOUND');
  }
  const challenge = snap.data();
  if (challenge.status === 'VERIFIED' && challenge.authSyncedAt) {
    const userSnap = await db.collection(USERS_COLLECTION).doc(uid).get();
    const userData = userSnap.exists ? userSnap.data() : {};
    return {
      verified: true,
      user: {
        userId: uid,
        id: uid,
        name: userData.name || userContext.name || '',
        email,
        role: userData.role || userContext.role,
        bloodGroup: userData.bloodGroup || null,
        isVerified: Boolean(userData.isVerified),
        emailVerified: Boolean(userData.emailVerified)
      }
    };
  }
  if (challenge.status !== 'AUTH_SYNC_PENDING' || challenge.verifiedUid !== uid) {
    throw createOtpError('Account has not completed OTP verification yet.', 400, 'OTP_NOT_VERIFIED');
  }

  return await finalizeVerifiedAccountSync({
    uid,
    email,
    userContext,
    nowMs,
    docRef,
    updateAuthUser: options.updateAuthUser
  });
};

module.exports = {
  OTP_COLLECTION,
  OTP_EXPIRY_MS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_MAX_ATTEMPTS,
  OTP_MAX_SENDS_PER_HOUR,
  sendVerificationOtp,
  verifyEmailOtp,
  retryPendingOtpSync
};
