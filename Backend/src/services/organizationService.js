const crypto = require('crypto');
const { admin, auth, db, hasConfiguredCredentials, assertDatabaseAvailable } = require('../config/firebase');
const { toIsoString } = require('./authService');
const { recordAuditLog, getAuditLogs } = require('./auditService');
const { createNotification } = require('./notificationService');
const { invalidateOrganizationStatusCache } = require('../middleware/authMiddleware');
const { ROLES } = require('../middleware/roleMiddleware');
const { isKnownTestFacility } = require('../utils/facilityUtils');

const ORGANIZATIONS_COLLECTION = 'organizations';
const ORG_MEMBERS_COLLECTION = 'organizationMembers';
const ORG_INVITES_COLLECTION = 'organizationInvitations';
const BLOOD_BANKS_COLLECTION = 'bloodBanks';
const BLOOD_INVENTORY_COLLECTION = 'bloodInventory';
const BLOOD_REQUESTS_COLLECTION = 'bloodRequests';
const APPOINTMENTS_COLLECTION = 'appointments';
const DONATIONS_COLLECTION = 'donations';
const USERS_COLLECTION = 'users';

const ORG_TYPES = ['BLOOD_BANK', 'HOSPITAL'];
const ORG_STATUSES = [
  'PENDING_VERIFICATION',
  'CORRECTION_REQUESTED',
  'VERIFIED',
  'REJECTED',
  'SUSPENDED'
];

function hashInviteCode(code) {
  return crypto.createHash('sha256').update(String(code || '').trim()).digest('hex');
}

function generateInviteCode() {
  return `OBMS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function isSyntheticOrgNameOrLicense(name = '', licenseNumber = '') {
  if (isKnownTestFacility('', { name })) return true;
  const n = String(name || '').trim();
  const l = String(licenseNumber || '').trim();
  if (/\b(test|demo|sample|dummy)\s*(blood\s*bank|hospital|org|organization|facility)\b/i.test(n)) {
    return true;
  }
  if (/^(test|demo|sample|dummy)[_-]?(bank|org|lic|license)/i.test(l)) {
    return true;
  }
  return false;
}

function formatOrganization(docId, data = {}) {
  const addr = data.address && typeof data.address === 'object'
    ? data.address
    : { street: data.address || '', city: data.city || '', district: data.district || '', state: data.state || '', pincode: '' };

  return {
    id: docId,
    orgId: docId,
    name: data.name || '',
    organizationType: data.organizationType || 'BLOOD_BANK',
    facilitySubType: data.facilitySubType || null,
    status: data.status || 'PENDING_VERIFICATION',
    isVerified: data.status === 'VERIFIED' && data.isActive !== false,
    isActive: data.isActive !== false,
    address: addr,
    formattedAddress: [addr.street, addr.city || data.city, addr.district || data.district, addr.state || data.state, addr.pincode].filter(Boolean).join(', '),
    city: data.city || addr.city || '',
    district: data.district || addr.district || '',
    state: data.state || addr.state || '',
    pincode: addr.pincode || data.pincode || '',
    officialEmail: data.officialEmail || '',
    phone: data.phone || '',
    operatingHours: data.operatingHours || '',
    licenseNumber: data.licenseNumber || '',
    licenseValidUntil: data.licenseValidUntil || null,
    registrationAuthority: data.registrationAuthority || '',
    authorizedContact: data.authorizedContact || { name: '', title: '', email: '', phone: '' },
    applicantUserId: data.applicantUserId || null,
    linkedBloodBankId: data.linkedBloodBankId || null,
    verificationNotes: data.verificationNotes || '',
    reviewHistory: Array.isArray(data.reviewHistory) ? data.reviewHistory : [],
    isTestFixture: isSyntheticOrgNameOrLicense(data.name, data.licenseNumber),
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
    verifiedAt: toIsoString(data.verifiedAt)
  };
}

function formatMember(docId, data = {}) {
  return {
    id: docId,
    memberId: docId,
    orgId: data.orgId,
    userId: data.userId,
    name: data.name || '',
    email: data.email || '',
    organizationType: data.organizationType,
    memberRole: data.memberRole || 'STAFF',
    systemRole: data.systemRole || 'STAFF',
    bloodBankId: data.bloodBankId || null,
    status: data.status || 'ACTIVE',
    invitedBy: data.invitedBy || null,
    joinedAt: toIsoString(data.joinedAt || data.createdAt),
    updatedAt: toIsoString(data.updatedAt)
  };
}

function formatInvitation(docId, data = {}) {
  const expiresIso = toIsoString(data.expiresAt);
  const isExpired = data.status === 'PENDING' && expiresIso && Date.parse(expiresIso) < Date.now();
  return {
    id: docId,
    inviteId: docId,
    orgId: data.orgId,
    organizationName: data.organizationName || '',
    organizationType: data.organizationType || 'BLOOD_BANK',
    email: data.email || '',
    role: data.role || 'STAFF',
    memberRole: data.memberRole || 'STAFF',
    status: isExpired ? 'EXPIRED' : data.status || 'PENDING',
    expiresAt: expiresIso,
    invitedBy: data.invitedBy || null,
    acceptedBy: data.acceptedBy || null,
    acceptedAt: toIsoString(data.acceptedAt),
    revokedAt: toIsoString(data.revokedAt),
    createdAt: toIsoString(data.createdAt)
  };
}

async function notifyAllAdmins({ title, message, type }) {
  try {
    const adminSnap = await db.collection(USERS_COLLECTION).where('role', '==', ROLES.ADMIN).get();
    const tasks = [];
    adminSnap.forEach((doc) => {
      if (doc.data().isActive !== false) {
        tasks.push(createNotification({ userId: doc.id, title, message, type }));
      }
    });
    await Promise.all(tasks);
  } catch (_) {}
}

async function isOrgManagerOrAdmin(orgId, actingUser) {
  if (!actingUser) return false;
  if (String(actingUser.role || '').toUpperCase() === ROLES.ADMIN) return true;
  if (!actingUser.isVerified) return false;
  if (String(actingUser.organizationId || '') !== String(orgId)) return false;

  const memberDoc = await db.collection(ORG_MEMBERS_COLLECTION).doc(`${orgId}_${actingUser.id}`).get();
  if (memberDoc.exists) {
    const md = memberDoc.data();
    return md.status === 'ACTIVE' && String(md.memberRole || '').toUpperCase() === 'ORG_MANAGER';
  }
  // Fallback for directly linked BLOOD_BANK or HOSPITAL role on that organization
  return ['BLOOD_BANK', 'HOSPITAL'].includes(String(actingUser.role || '').toUpperCase());
}

async function applyForOrganization(payload, actingUser) {
  assertDatabaseAvailable();

  const orgType = String(payload.organizationType || 'BLOOD_BANK').trim().toUpperCase();
  const orgName = String(payload.name || '').trim();
  const officialEmail = String(payload.officialEmail || '').trim().toLowerCase();
  const licenseNumber = String(payload.licenseNumber || '').trim();
  const normalizedLicKey = licenseNumber.toUpperCase();
  const city = String(payload.city || '').trim();
  const district = String(payload.district || payload.address?.district || '').trim();
  const state = String(payload.state || '').trim();
  const street = String(payload.street || (typeof payload.address === 'string' ? payload.address : payload.address?.street) || '').trim();
  const pincode = String(payload.pincode || payload.address?.pincode || '').trim();
  const facilitySubType = payload.facilitySubType ? String(payload.facilitySubType).trim().toUpperCase() : null;
  const licenseValidUntil = payload.licenseValidUntil ? String(payload.licenseValidUntil).trim().slice(0, 10) : null;

  const allOrgsSnap = await db.collection(ORGANIZATIONS_COLLECTION).get();
  let duplicateApplicant = false;
  let duplicateLicense = false;
  let duplicateEmail = false;

  allOrgsSnap.forEach((doc) => {
    const d = doc.data() || {};
    const st = String(d.status || '').toUpperCase();
    if (st === 'REJECTED') return;
    if (String(d.applicantUserId || '') === String(actingUser.id) && ['PENDING_VERIFICATION', 'UNDER_REVIEW', 'CORRECTION_REQUESTED', 'VERIFIED', 'SUSPENDED'].includes(st)) {
      duplicateApplicant = true;
    }
    if (
      String(d.organizationType || '').toUpperCase() === orgType &&
      normalizedLicKey &&
      String(d.licenseNumber || '').trim().toUpperCase() === normalizedLicKey
    ) {
      duplicateLicense = true;
    }
    if (officialEmail && String(d.officialEmail || '').trim().toLowerCase() === officialEmail) {
      duplicateEmail = true;
    }
  });

  if (duplicateApplicant && String(actingUser.role || '').toUpperCase() !== ROLES.ADMIN) {
    const err = new Error('You already have an active or pending organization onboarding application.');
    err.statusCode = 409;
    throw err;
  }
  if (duplicateLicense) {
    const err = new Error(`An active or pending ${orgType.replace('_', ' ').toLowerCase()} record already exists for registration/licence number ${licenseNumber}.`);
    err.statusCode = 409;
    throw err;
  }
  if (duplicateEmail) {
    const err = new Error('An active or pending organization onboarding record already exists for this official email address.');
    err.statusCode = 409;
    throw err;
  }

  const now = admin.firestore.Timestamp.now();
  const docRef = db.collection(ORGANIZATIONS_COLLECTION).doc();
  const orgId = docRef.id;

  const newOrg = {
    orgId,
    name: orgName,
    organizationType: orgType,
    facilitySubType,
    status: 'PENDING_VERIFICATION',
    address: { street, city, district, state, pincode },
    city,
    district,
    state,
    pincode,
    officialEmail,
    phone: String(payload.phone || '').trim(),
    operatingHours: String(payload.operatingHours || '').trim(),
    licenseNumber: String(payload.licenseNumber || '').trim(),
    licenseValidUntil,
    registrationAuthority: String(payload.registrationAuthority || '').trim(),
    authorizedContact: {
      name: String(payload.authorizedContactName || actingUser.name || '').trim(),
      title: String(payload.authorizedContactTitle || actingUser.designation || 'Authorized Representative').trim(),
      email: String(payload.authorizedContactEmail || actingUser.email || officialEmail).trim().toLowerCase(),
      phone: String(payload.authorizedContactPhone || payload.phone || '').trim()
    },
    applicantUserId: String(actingUser.id),
    linkedBloodBankId: null,
    verificationNotes: '',
    reviewHistory: [
      {
        action: 'SUBMITTED',
        status: 'PENDING_VERIFICATION',
        note: 'Organization onboarding application submitted for administrator verification.',
        actorId: String(actingUser.id),
        actorName: actingUser.name || actingUser.email || 'Applicant',
        timestamp: now.toDate().toISOString()
      }
    ],
    isActive: true,
    createdAt: now,
    updatedAt: now,
    verifiedAt: null
  };

  await docRef.set(newOrg);

  await recordAuditLog({
    userId: actingUser.id,
    action: 'APPLY_ORGANIZATION',
    entity: ORGANIZATIONS_COLLECTION,
    entityId: orgId,
    metadata: { organizationType: orgType, name: orgName, city }
  });

  await createNotification({
    userId: actingUser.id,
    title: 'Organization Application Submitted',
    message: `Your onboarding application for ${orgName} (${orgType.replace('_', ' ')}) is pending administrator verification. No privileged access is granted until approved.`,
    type: 'ORG_APPLICATION_SUBMITTED'
  });

  await notifyAllAdmins({
    title: 'New Organization Onboarding Application',
    message: `${orgName} (${orgType.replace('_', ' ')}, ${city}) submitted an onboarding application for verification.`,
    type: 'ADMIN_ORG_APPLICATION'
  });

  return formatOrganization(orgId, newOrg);
}

async function resubmitOrganization(orgId, payload, actingUser) {
  assertDatabaseAvailable();
  const docRef = db.collection(ORGANIZATIONS_COLLECTION).doc(String(orgId));
  const doc = await docRef.get();
  if (!doc.exists) {
    const err = new Error('Organization application not found');
    err.statusCode = 404;
    throw err;
  }

  const current = doc.data();
  if (String(current.applicantUserId) !== String(actingUser.id) && actingUser.role !== ROLES.ADMIN) {
    const err = new Error('You are not authorized to resubmit this organization application');
    err.statusCode = 403;
    throw err;
  }

  if (String(current.status) !== 'CORRECTION_REQUESTED') {
    const err = new Error('Only applications marked CORRECTION_REQUESTED can be resubmitted.');
    err.statusCode = 409;
    throw err;
  }

  const now = admin.firestore.Timestamp.now();
  const city = payload.city !== undefined ? String(payload.city).trim() : current.city;
  const district = payload.district !== undefined
    ? String(payload.district).trim()
    : current.district || (current.address && current.address.district) || '';
  const state = payload.state !== undefined ? String(payload.state).trim() : current.state;
  const street = payload.street !== undefined
    ? String(payload.street).trim()
    : (current.address && current.address.street) || '';
  const pincode = payload.pincode !== undefined
    ? String(payload.pincode).trim()
    : (current.address && current.address.pincode) || '';

  const history = Array.isArray(current.reviewHistory) ? [...current.reviewHistory] : [];
  history.push({
    action: 'RESUBMITTED',
    status: 'PENDING_VERIFICATION',
    note: String(payload.resubmissionNote || 'Applicant updated details and resubmitted for review.').trim(),
    actorId: String(actingUser.id),
    actorName: actingUser.name || actingUser.email || 'Applicant',
    timestamp: now.toDate().toISOString()
  });

  const updates = {
    name: payload.name ? String(payload.name).trim() : current.name,
    facilitySubType: payload.facilitySubType !== undefined ? String(payload.facilitySubType).trim().toUpperCase() : current.facilitySubType || null,
    address: { street, city, district, state, pincode },
    city,
    district,
    state,
    pincode,
    officialEmail: payload.officialEmail ? String(payload.officialEmail).trim().toLowerCase() : current.officialEmail,
    phone: payload.phone ? String(payload.phone).trim() : current.phone,
    operatingHours: payload.operatingHours ? String(payload.operatingHours).trim() : current.operatingHours,
    licenseNumber: payload.licenseNumber ? String(payload.licenseNumber).trim() : current.licenseNumber,
    licenseValidUntil: payload.licenseValidUntil !== undefined
      ? (payload.licenseValidUntil ? String(payload.licenseValidUntil).trim().slice(0, 10) : null)
      : (current.licenseValidUntil || null),
    registrationAuthority: payload.registrationAuthority !== undefined
      ? String(payload.registrationAuthority).trim()
      : current.registrationAuthority,
    authorizedContact: {
      name: payload.authorizedContactName ? String(payload.authorizedContactName).trim() : current.authorizedContact?.name || '',
      title: payload.authorizedContactTitle ? String(payload.authorizedContactTitle).trim() : current.authorizedContact?.title || '',
      email: payload.authorizedContactEmail ? String(payload.authorizedContactEmail).trim().toLowerCase() : current.authorizedContact?.email || '',
      phone: payload.authorizedContactPhone ? String(payload.authorizedContactPhone).trim() : current.authorizedContact?.phone || ''
    },
    status: 'PENDING_VERIFICATION',
    reviewHistory: history,
    updatedAt: now
  };

  await docRef.update(updates);

  await recordAuditLog({
    userId: actingUser.id,
    action: 'RESUBMIT_ORGANIZATION',
    entity: ORGANIZATIONS_COLLECTION,
    entityId: String(orgId),
    metadata: { name: updates.name }
  });

  await notifyAllAdmins({
    title: 'Organization Application Resubmitted',
    message: `${updates.name} updated its application and resubmitted for verification.`,
    type: 'ADMIN_ORG_RESUBMITTED'
  });

  const refreshed = await docRef.get();
  return formatOrganization(doc.id, refreshed.data());
}

async function getMyOrganizations(actingUser) {
  assertDatabaseAvailable();
  const [snap, memberSnap] = await Promise.all([
    db.collection(ORGANIZATIONS_COLLECTION).get(),
    db.collection(ORG_MEMBERS_COLLECTION).where('userId', '==', String(actingUser.id)).get()
  ]);

  const memberMap = new Map();
  memberSnap.forEach((doc) => {
    const md = doc.data();
    if (md && md.orgId) {
      memberMap.set(String(md.orgId), formatMember(doc.id, md));
    }
  });

  const result = [];
  snap.forEach((doc) => {
    const d = doc.data();
    const isApplicant = String(d.applicantUserId || '') === String(actingUser.id);
    const isMemberOrg =
      (actingUser.organizationId && String(doc.id) === String(actingUser.organizationId)) ||
      memberMap.has(String(doc.id));
    if (isApplicant || isMemberOrg) {
      result.push({
        ...formatOrganization(doc.id, d),
        myMembership: memberMap.get(String(doc.id)) || null,
        isCurrentActive: String(actingUser.organizationId || '') === String(doc.id)
      });
    }
  });
  result.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  return result;
}

async function listOrganizations(filters = {}, actingUser) {
  assertDatabaseAvailable();
  const isAdmin = String(actingUser?.role || '').toUpperCase() === ROLES.ADMIN;
  const snap = await db.collection(ORGANIZATIONS_COLLECTION).get();
  const list = [];

  snap.forEach((doc) => {
    const d = doc.data();
    if (!isAdmin) {
      const isOwn = actingUser?.organizationId && String(doc.id) === String(actingUser.organizationId);
      const isApplicant = actingUser && String(d.applicantUserId || '') === String(actingUser.id);
      if (!isOwn && !isApplicant && d.status !== 'VERIFIED') {
        return;
      }
    }
    if (filters.status && String(d.status || '').toUpperCase() !== String(filters.status).toUpperCase()) {
      return;
    }
    if (filters.organizationType && String(d.organizationType || '').toUpperCase() !== String(filters.organizationType).toUpperCase()) {
      return;
    }
    const item = formatOrganization(doc.id, d);
    if (!isAdmin && String(doc.id) !== String(actingUser?.organizationId) && String(d.applicantUserId || '') !== String(actingUser?.id)) {
      delete item.reviewHistory;
      delete item.verificationNotes;
    }
    list.push(item);
  });

  list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  return list;
}

async function getOrganizationById(orgId, actingUser) {
  assertDatabaseAvailable();
  const doc = await db.collection(ORGANIZATIONS_COLLECTION).doc(String(orgId)).get();
  if (!doc.exists) {
    const err = new Error('Organization not found');
    err.statusCode = 404;
    throw err;
  }
  const data = doc.data();
  const isAdmin = String(actingUser.role || '').toUpperCase() === ROLES.ADMIN;
  const isOwn =
    String(data.applicantUserId || '') === String(actingUser.id) ||
    (actingUser.organizationId && String(actingUser.organizationId) === String(orgId));

  if (!isAdmin && !isOwn) {
    const err = new Error('Access denied. You cannot view private governance records for another organization.');
    err.statusCode = 403;
    throw err;
  }

  return formatOrganization(doc.id, data);
}

async function reviewOrganizationApplication(orgId, { decision, note = '' }, actingUser) {
  assertDatabaseAvailable();
  if (String(actingUser.role || '').toUpperCase() !== ROLES.ADMIN) {
    const err = new Error('Only administrators may verify, reject, or suspend organizations.');
    err.statusCode = 403;
    throw err;
  }

  const orgRef = db.collection(ORGANIZATIONS_COLLECTION).doc(String(orgId));
  const orgDoc = await orgRef.get();
  if (!orgDoc.exists) {
    const err = new Error('Organization application not found');
    err.statusCode = 404;
    throw err;
  }

  const org = orgDoc.data();
  const normalizedDecision = String(decision || '').trim().toUpperCase();
  const trimmedNote = String(note || '').trim();
  const now = admin.firestore.Timestamp.now();

  if (['REQUEST_CORRECTION', 'REJECT', 'SUSPEND'].includes(normalizedDecision) && !trimmedNote) {
    const err = new Error(`Verification note / reason is required for '${normalizedDecision}'.`);
    err.statusCode = 400;
    throw err;
  }

  const history = Array.isArray(org.reviewHistory) ? [...org.reviewHistory] : [];
  let nextStatus = org.status;
  let linkedBloodBankId = org.linkedBloodBankId || null;

  if (normalizedDecision === 'VERIFY') {
    if (isSyntheticOrgNameOrLicense(org.name, org.licenseNumber)) {
      const err = new Error('Known test or synthetic fixture organizations cannot be promoted to verified production facilities.');
      err.statusCode = 400;
      throw err;
    }

    nextStatus = 'VERIFIED';

    // Provision linked operational Blood Bank facility if BLOOD_BANK org
    if (org.organizationType === 'BLOOD_BANK') {
      if (linkedBloodBankId) {
        await db.collection(BLOOD_BANKS_COLLECTION).doc(linkedBloodBankId).update({
          isVerified: true,
          isActive: true,
          operatingStatus: 'OPEN',
          organizationId: orgDoc.id,
          updatedAt: now
        });
      } else {
        const bankRef = db.collection(BLOOD_BANKS_COLLECTION).doc();
        linkedBloodBankId = bankRef.id;
        await bankRef.set({
          bankId: linkedBloodBankId,
          organizationId: orgDoc.id,
          name: org.name,
          address: org.address || { street: '', city: org.city || '', state: org.state || '', pincode: '' },
          city: org.city || org.address?.city || '',
          state: org.state || org.address?.state || '',
          contactNumber: org.phone || '',
          email: org.officialEmail || '',
          operatingStatus: 'OPEN',
          operatingHours: org.operatingHours || '',
          licenseNumber: org.licenseNumber || '',
          isVerified: true,
          isActive: true,
          createdAt: now,
          updatedAt: now
        });
      }
    }

    history.push({
      action: 'VERIFIED',
      status: nextStatus,
      note: trimmedNote || 'Verified and activated by OBMS administrator.',
      actorId: String(actingUser.id),
      actorName: actingUser.name || 'Administrator',
      timestamp: now.toDate().toISOString()
    });

    await orgRef.update({
      status: nextStatus,
      isActive: true,
      linkedBloodBankId,
      verificationNotes: trimmedNote || 'Verified and activated by OBMS administrator.',
      reviewHistory: history,
      verifiedAt: now,
      verifiedBy: String(actingUser.id),
      updatedAt: now
    });

    // Activate applicant as ORG_MANAGER (never demoting existing ADMIN)
    if (org.applicantUserId) {
      const appUserRef = db.collection(USERS_COLLECTION).doc(String(org.applicantUserId));
      const appUserDoc = await appUserRef.get();
      if (appUserDoc.exists) {
        const appData = appUserDoc.data();
        const targetRole =
          String(appData.role || '').toUpperCase() === ROLES.ADMIN
            ? ROLES.ADMIN
            : org.organizationType === 'BLOOD_BANK'
            ? ROLES.BLOOD_BANK
            : ROLES.HOSPITAL;

        await appUserRef.update({
          role: targetRole,
          isVerified: true,
          organizationId: orgDoc.id,
          organizationType: org.organizationType,
          organizationName: org.name,
          bloodBankId: linkedBloodBankId || appData.bloodBankId || null,
          updatedAt: now
        });

        await db.collection(ORG_MEMBERS_COLLECTION).doc(`${orgDoc.id}_${appUserDoc.id}`).set({
          memberId: `${orgDoc.id}_${appUserDoc.id}`,
          orgId: orgDoc.id,
          userId: appUserDoc.id,
          name: appData.name || org.authorizedContact?.name || 'Organization Manager',
          email: appData.email || org.officialEmail,
          organizationType: org.organizationType,
          memberRole: 'ORG_MANAGER',
          systemRole: targetRole,
          bloodBankId: linkedBloodBankId || null,
          status: 'ACTIVE',
          invitedBy: String(actingUser.id),
          joinedAt: now,
          updatedAt: now
        });

        if (auth && typeof auth.setCustomUserClaims === 'function' && hasConfiguredCredentials()) {
          await auth.setCustomUserClaims(appUserDoc.id, {
            role: targetRole,
            organizationId: orgDoc.id,
            bloodBankId: linkedBloodBankId || null
          }).catch(() => {});
        }

        await createNotification({
          userId: appUserDoc.id,
          title: 'Organization Verified & Manager Activated',
          message: `${org.name} has been verified by OBMS governance. Your account now has ${targetRole} organization manager access.`,
          type: 'ORG_VERIFIED'
        });
      }
    }
  } else if (normalizedDecision === 'REQUEST_CORRECTION') {
    nextStatus = 'CORRECTION_REQUESTED';
    history.push({
      action: 'CORRECTION_REQUESTED',
      status: nextStatus,
      note: trimmedNote,
      actorId: String(actingUser.id),
      actorName: actingUser.name || 'Administrator',
      timestamp: now.toDate().toISOString()
    });
    await orgRef.update({
      status: nextStatus,
      verificationNotes: trimmedNote,
      reviewHistory: history,
      updatedAt: now
    });
    if (org.applicantUserId) {
      await createNotification({
        userId: org.applicantUserId,
        title: 'Organization Application Needs Corrections',
        message: `${org.name}: ${trimmedNote}`,
        type: 'ORG_CORRECTION_REQUESTED'
      });
    }
  } else if (normalizedDecision === 'REJECT') {
    nextStatus = 'REJECTED';
    history.push({
      action: 'REJECTED',
      status: nextStatus,
      note: trimmedNote,
      actorId: String(actingUser.id),
      actorName: actingUser.name || 'Administrator',
      timestamp: now.toDate().toISOString()
    });
    await orgRef.update({
      status: nextStatus,
      verificationNotes: trimmedNote,
      reviewHistory: history,
      updatedAt: now
    });
    if (org.applicantUserId) {
      await createNotification({
        userId: org.applicantUserId,
        title: 'Organization Application Rejected',
        message: `${org.name}: ${trimmedNote}`,
        type: 'ORG_REJECTED'
      });
    }
  } else if (normalizedDecision === 'SUSPEND') {
    nextStatus = 'SUSPENDED';
    history.push({
      action: 'SUSPENDED',
      status: nextStatus,
      note: trimmedNote,
      actorId: String(actingUser.id),
      actorName: actingUser.name || 'Administrator',
      timestamp: now.toDate().toISOString()
    });
    await orgRef.update({
      status: nextStatus,
      isActive: false,
      verificationNotes: trimmedNote,
      reviewHistory: history,
      updatedAt: now
    });

    if (linkedBloodBankId) {
      await db.collection(BLOOD_BANKS_COLLECTION).doc(linkedBloodBankId).update({
        isVerified: false,
        isActive: false,
        operatingStatus: 'CLOSED',
        updatedAt: now
      }).catch(() => {});
    }

    const membersSnap = await db.collection(ORG_MEMBERS_COLLECTION).where('orgId', '==', orgDoc.id).get();
    await Promise.all(
      membersSnap.docs.map(async (mDoc) => {
        const mData = mDoc.data();
        if (mData.status !== 'ACTIVE') return;
        await mDoc.ref.update({ status: 'SUSPENDED', updatedAt: now });
        const uRef = db.collection(USERS_COLLECTION).doc(String(mData.userId));
        const uSnap = await uRef.get();
        if (uSnap.exists && String(uSnap.data().role || '').toUpperCase() !== ROLES.ADMIN) {
          await uRef.update({
            isVerified: false,
            tokenVersion: (Number(uSnap.data().tokenVersion) || 0) + 1,
            updatedAt: now
          });
          if (auth && typeof auth.revokeRefreshTokens === 'function' && hasConfiguredCredentials()) {
            await auth.revokeRefreshTokens(uSnap.id).catch(() => {});
          }
        }
        await createNotification({
          userId: mData.userId,
          title: 'Organization Access Suspended',
          message: `Access for ${org.name} has been suspended: ${trimmedNote}`,
          type: 'ORG_SUSPENDED'
        });
      })
    );
  } else if (normalizedDecision === 'REACTIVATE') {
    nextStatus = 'VERIFIED';
    history.push({
      action: 'REACTIVATED',
      status: nextStatus,
      note: trimmedNote || 'Organization reactivated by administrator.',
      actorId: String(actingUser.id),
      actorName: actingUser.name || 'Administrator',
      timestamp: now.toDate().toISOString()
    });
    await orgRef.update({
      status: nextStatus,
      isActive: true,
      verificationNotes: trimmedNote || 'Reactivated by administrator.',
      reviewHistory: history,
      updatedAt: now
    });
    if (linkedBloodBankId) {
      await db.collection(BLOOD_BANKS_COLLECTION).doc(linkedBloodBankId).update({
        isVerified: true,
        isActive: true,
        operatingStatus: 'OPEN',
        updatedAt: now
      }).catch(() => {});
    }
    const membersSnap = await db.collection(ORG_MEMBERS_COLLECTION).where('orgId', '==', orgDoc.id).get();
    await Promise.all(
      membersSnap.docs.map(async (mDoc) => {
        const mData = mDoc.data();
        if (mData.status !== 'SUSPENDED') return;
        const uRef = db.collection(USERS_COLLECTION).doc(String(mData.userId));
        const uSnap = await uRef.get();
        if (uSnap.exists && uSnap.data().isActive !== false) {
          await Promise.all([
            mDoc.ref.update({ status: 'ACTIVE', updatedAt: now }),
            uRef.update({ isVerified: true, updatedAt: now })
          ]);
        }
      })
    );
  } else {
    const err = new Error(`Unsupported review decision '${decision}'.`);
    err.statusCode = 400;
    throw err;
  }

  invalidateOrganizationStatusCache(orgDoc.id);

  await recordAuditLog({
    userId: actingUser.id,
    action: `${normalizedDecision}_ORGANIZATION`,
    entity: ORGANIZATIONS_COLLECTION,
    entityId: String(orgId),
    metadata: { status: nextStatus, organizationType: org.organizationType, linkedBloodBankId, note: trimmedNote }
  });

  const updatedDoc = await orgRef.get();
  return formatOrganization(orgDoc.id, updatedDoc.data());
}

async function updateOrganizationProfile(orgId, updatesPayload, actingUser) {
  assertDatabaseAvailable();
  const allowed = await isOrgManagerOrAdmin(orgId, actingUser);
  if (!allowed) {
    const err = new Error('Access denied. Only an administrator or verified organization manager may edit this organization profile.');
    err.statusCode = 403;
    throw err;
  }

  const orgRef = db.collection(ORGANIZATIONS_COLLECTION).doc(String(orgId));
  const orgDoc = await orgRef.get();
  if (!orgDoc.exists) {
    const err = new Error('Organization not found');
    err.statusCode = 404;
    throw err;
  }
  const current = orgDoc.data();
  if (current.status === 'SUSPENDED' && actingUser.role !== ROLES.ADMIN) {
    const err = new Error('Suspended organizations cannot modify profile settings.');
    err.statusCode = 403;
    throw err;
  }

  const now = admin.firestore.Timestamp.now();
  const nextCity = updatesPayload.city ? String(updatesPayload.city).trim() : current.city;
  const nextState = updatesPayload.state !== undefined ? String(updatesPayload.state).trim() : current.state;
  const nextAddress = {
    street: updatesPayload.street !== undefined ? String(updatesPayload.street).trim() : current.address?.street || '',
    city: nextCity,
    state: nextState,
    pincode: updatesPayload.pincode !== undefined ? String(updatesPayload.pincode).trim() : current.address?.pincode || ''
  };

  const nextUpdates = {
    address: nextAddress,
    city: nextCity,
    state: nextState,
    phone: updatesPayload.phone ? String(updatesPayload.phone).trim() : current.phone,
    officialEmail: updatesPayload.officialEmail ? String(updatesPayload.officialEmail).trim().toLowerCase() : current.officialEmail,
    operatingHours: updatesPayload.operatingHours !== undefined ? String(updatesPayload.operatingHours).trim() : current.operatingHours,
    authorizedContact: {
      name: updatesPayload.authorizedContactName ? String(updatesPayload.authorizedContactName).trim() : current.authorizedContact?.name || '',
      title: updatesPayload.authorizedContactTitle ? String(updatesPayload.authorizedContactTitle).trim() : current.authorizedContact?.title || '',
      email: updatesPayload.authorizedContactEmail ? String(updatesPayload.authorizedContactEmail).trim().toLowerCase() : current.authorizedContact?.email || '',
      phone: updatesPayload.authorizedContactPhone ? String(updatesPayload.authorizedContactPhone).trim() : current.authorizedContact?.phone || ''
    },
    updatedAt: now
  };

  await orgRef.update(nextUpdates);
  invalidateOrganizationStatusCache(orgDoc.id);

  if (current.linkedBloodBankId) {
    await db.collection(BLOOD_BANKS_COLLECTION).doc(current.linkedBloodBankId).update({
      address: nextAddress,
      city: nextCity,
      state: nextState,
      contactNumber: nextUpdates.phone,
      email: nextUpdates.officialEmail,
      operatingHours: nextUpdates.operatingHours,
      updatedAt: now
    }).catch(() => {});
  }

  await recordAuditLog({
    userId: actingUser.id,
    action: 'UPDATE_ORGANIZATION_PROFILE',
    entity: ORGANIZATIONS_COLLECTION,
    entityId: String(orgId),
    metadata: { city: nextCity, phoneUpdated: Boolean(updatesPayload.phone) }
  });

  const refreshed = await orgRef.get();
  return formatOrganization(orgDoc.id, refreshed.data());
}

async function listOrganizationMembers(orgId, actingUser) {
  assertDatabaseAvailable();
  const isAdmin = String(actingUser.role || '').toUpperCase() === ROLES.ADMIN;
  if (!isAdmin && String(actingUser.organizationId || '') !== String(orgId)) {
    const err = new Error('Access denied. You cannot inspect staff rosters for another organization.');
    err.statusCode = 403;
    throw err;
  }

  const snap = await db.collection(ORG_MEMBERS_COLLECTION).where('orgId', '==', String(orgId)).get();
  const members = [];
  snap.forEach((doc) => members.push(formatMember(doc.id, doc.data())));
  return members;
}

async function createOrganizationInvitation(orgId, { email, role, memberRole, expiresInHours = 72 }, actingUser) {
  assertDatabaseAvailable();
  const allowed = await isOrgManagerOrAdmin(orgId, actingUser);
  if (!allowed) {
    const err = new Error('Access denied. Only an administrator or verified manager of this organization can send staff invitations.');
    err.statusCode = 403;
    throw err;
  }

  const orgDoc = await db.collection(ORGANIZATIONS_COLLECTION).doc(String(orgId)).get();
  if (!orgDoc.exists) {
    const err = new Error('Organization not found');
    err.statusCode = 404;
    throw err;
  }
  const org = orgDoc.data();
  if (org.status !== 'VERIFIED' || org.isActive === false) {
    const err = new Error('Only verified active organizations can issue staff invitations.');
    err.statusCode = 409;
    throw err;
  }

  const targetRole = String(role || (org.organizationType === 'HOSPITAL' ? ROLES.HOSPITAL : ROLES.STAFF)).trim().toUpperCase();
  const allowedRolesForOrg = org.organizationType === 'HOSPITAL' ? [ROLES.HOSPITAL] : [ROLES.STAFF, ROLES.BLOOD_BANK];
  if (!allowedRolesForOrg.includes(targetRole)) {
    const err = new Error(`Invalid role '${targetRole}' for ${org.organizationType}. Allowed roles: ${allowedRolesForOrg.join(', ')}`);
    err.statusCode = 400;
    throw err;
  }

  const targetEmail = String(email || '').trim().toLowerCase();
  const existingInvites = await db.collection(ORG_INVITES_COLLECTION)
    .where('orgId', '==', String(orgId))
    .where('email', '==', targetEmail)
    .get();
  let duplicatePending = false;
  existingInvites.forEach((d) => {
    const inv = d.data();
    const exp = toIsoString(inv.expiresAt);
    if (inv.status === 'PENDING' && (!exp || Date.parse(exp) > Date.now())) {
      duplicatePending = true;
    }
  });
  if (duplicatePending) {
    const err = new Error('An active pending invitation already exists for this email address.');
    err.statusCode = 409;
    throw err;
  }

  const inviteCode = generateInviteCode();
  const now = admin.firestore.Timestamp.now();
  const hours = Math.min(Math.max(Number(expiresInHours) || 72, 1), 336);
  const expiresAt = admin.firestore.Timestamp.fromDate(new Date(Date.now() + hours * 3600 * 1000));
  const docRef = db.collection(ORG_INVITES_COLLECTION).doc();
  const inviteDoc = {
    inviteId: docRef.id,
    orgId: String(orgId),
    organizationName: org.name,
    organizationType: org.organizationType,
    email: targetEmail,
    role: targetRole,
    memberRole: String(memberRole || (targetRole === ROLES.BLOOD_BANK ? 'ORG_MANAGER' : targetRole === ROLES.HOSPITAL ? 'HOSPITAL_STAFF' : 'STAFF')).toUpperCase(),
    tokenHash: hashInviteCode(inviteCode),
    status: 'PENDING',
    expiresAt,
    invitedBy: String(actingUser.id),
    acceptedBy: null,
    acceptedAt: null,
    revokedAt: null,
    createdAt: now,
    updatedAt: now
  };

  await docRef.set(inviteDoc);

  // If invitee already has an OBMS account with matching email, send an in-app notification (notice: email SMTP disclaimer intact)
  try {
    const userSnap = await db.collection(USERS_COLLECTION).where('email', '==', targetEmail).limit(1).get();
    if (!userSnap.empty) {
      await createNotification({
        userId: userSnap.docs[0].id,
        title: `Staff Invitation from ${org.name}`,
        message: `You have been invited to join ${org.name} as ${targetRole}. Review and accept the invitation from your OBMS Dashboard.`,
        type: 'ORG_STAFF_INVITATION'
      });
    }
  } catch (_) {}

  await recordAuditLog({
    userId: actingUser.id,
    action: 'CREATE_ORG_INVITATION',
    entity: ORG_INVITES_COLLECTION,
    entityId: docRef.id,
    metadata: { orgId: String(orgId), email: targetEmail, role: targetRole }
  });

  return {
    ...formatInvitation(docRef.id, inviteDoc),
    inviteCode
  };
}

async function listOrganizationInvitations(orgId, actingUser) {
  assertDatabaseAvailable();
  const allowed = await isOrgManagerOrAdmin(orgId, actingUser);
  if (!allowed) {
    const err = new Error('Access denied. Cannot view invitations for another organization.');
    err.statusCode = 403;
    throw err;
  }

  const snap = await db.collection(ORG_INVITES_COLLECTION).where('orgId', '==', String(orgId)).get();
  const list = [];
  snap.forEach((doc) => list.push(formatInvitation(doc.id, doc.data())));
  list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  return list;
}

async function getMyInvitations(actingUser) {
  assertDatabaseAvailable();
  const normalizedEmail = String(actingUser?.email || '').trim().toLowerCase();
  if (!normalizedEmail) return [];
  const snap = await db.collection(ORG_INVITES_COLLECTION).where('email', '==', normalizedEmail).get();
  const list = [];
  snap.forEach((doc) => {
    const formatted = formatInvitation(doc.id, doc.data());
    if (formatted.status === 'PENDING') {
      list.push(formatted);
    }
  });
  return list;
}

async function revokeOrganizationInvitation(orgId, inviteId, actingUser) {
  assertDatabaseAvailable();
  const allowed = await isOrgManagerOrAdmin(orgId, actingUser);
  if (!allowed) {
    const err = new Error('Access denied. Cannot revoke invitations for another organization.');
    err.statusCode = 403;
    throw err;
  }

  const invRef = db.collection(ORG_INVITES_COLLECTION).doc(String(inviteId));
  const invDoc = await invRef.get();
  if (!invDoc.exists || String(invDoc.data().orgId) !== String(orgId)) {
    const err = new Error('Invitation not found for this organization');
    err.statusCode = 404;
    throw err;
  }

  const inv = invDoc.data();
  if (inv.status !== 'PENDING') {
    const err = new Error(`Invitation cannot be revoked because status is '${inv.status}'.`);
    err.statusCode = 409;
    throw err;
  }

  const now = admin.firestore.Timestamp.now();
  await invRef.update({ status: 'REVOKED', revokedAt: now, updatedAt: now });

  await recordAuditLog({
    userId: actingUser.id,
    action: 'REVOKE_ORG_INVITATION',
    entity: ORG_INVITES_COLLECTION,
    entityId: String(inviteId),
    metadata: { orgId: String(orgId), email: inv.email }
  });

  const refreshed = await invRef.get();
  return formatInvitation(invDoc.id, refreshed.data());
}

async function acceptOrganizationInvitation({ inviteId = null, inviteCode = null }, actingUser) {
  assertDatabaseAvailable();
  const normalizedEmail = String(actingUser?.email || '').trim().toLowerCase();
  if (!normalizedEmail) {
    const err = new Error('Verified email address required to accept an organization invitation.');
    err.statusCode = 403;
    throw err;
  }
  if (actingUser.isVerified === false || actingUser.emailVerified === false) {
    const err = new Error('Please verify your email address before accepting a staff invitation.');
    err.statusCode = 403;
    throw err;
  }

  let invDoc = null;
  if (inviteId) {
    invDoc = await db.collection(ORG_INVITES_COLLECTION).doc(String(inviteId)).get();
  } else if (inviteCode) {
    const codeHash = hashInviteCode(inviteCode);
    const snap = await db.collection(ORG_INVITES_COLLECTION).where('tokenHash', '==', codeHash).limit(1).get();
    if (!snap.empty) invDoc = snap.docs[0];
  }

  if (!invDoc || !invDoc.exists) {
    const err = new Error('Staff invitation was not found or invalid.');
    err.statusCode = 404;
    throw err;
  }

  const inv = invDoc.data();
  if (String(inv.email || '').toLowerCase() !== normalizedEmail) {
    const err = new Error('Access denied. This invitation belongs to a different email address.');
    err.statusCode = 403;
    throw err;
  }

  if (inv.status === 'REVOKED') {
    const err = new Error('This invitation has been revoked by the organization.');
    err.statusCode = 409;
    throw err;
  }
  if (inv.status === 'ACCEPTED') {
    const err = new Error('This invitation has already been accepted.');
    err.statusCode = 409;
    throw err;
  }
  if (inv.status === 'EXPIRED') {
    const err = new Error('This invitation has expired. Ask an organization manager for a new invitation.');
    err.statusCode = 410;
    throw err;
  }

  const expIso = toIsoString(inv.expiresAt);
  if (expIso && Date.parse(expIso) < Date.now()) {
    await invDoc.ref.update({ status: 'EXPIRED', updatedAt: admin.firestore.Timestamp.now() });
    const err = new Error('This invitation has expired. Ask an organization manager for a new invitation.');
    err.statusCode = 410;
    throw err;
  }

  const orgDoc = await db.collection(ORGANIZATIONS_COLLECTION).doc(String(inv.orgId)).get();
  if (!orgDoc.exists || orgDoc.data().status !== 'VERIFIED' || orgDoc.data().isActive === false) {
    const err = new Error('Target organization is not currently verified or active.');
    err.statusCode = 409;
    throw err;
  }

  const org = orgDoc.data();
  const targetRole = String(inv.role || ROLES.STAFF).toUpperCase();
  const now = admin.firestore.Timestamp.now();

  const userRef = db.collection(USERS_COLLECTION).doc(String(actingUser.id));
  const userDoc = await userRef.get();
  if (!userDoc.exists) {
    const err = new Error('User record not found.');
    err.statusCode = 404;
    throw err;
  }

  await invDoc.ref.update({
    status: 'ACCEPTED',
    acceptedBy: String(actingUser.id),
    acceptedAt: now,
    updatedAt: now
  });

  await db.collection(ORG_MEMBERS_COLLECTION).doc(`${org.orgId}_${actingUser.id}`).set({
    memberId: `${org.orgId}_${actingUser.id}`,
    orgId: org.orgId,
    userId: String(actingUser.id),
    name: actingUser.name || userDoc.data().name || normalizedEmail,
    email: normalizedEmail,
    organizationType: org.organizationType,
    memberRole: inv.memberRole || (targetRole === ROLES.HOSPITAL ? 'HOSPITAL_STAFF' : 'STAFF'),
    systemRole: targetRole,
    bloodBankId: org.linkedBloodBankId || null,
    status: 'ACTIVE',
    invitedBy: inv.invitedBy || null,
    joinedAt: now,
    updatedAt: now
  });

  const resolvedUserRole =
    String(userDoc.data().role || '').toUpperCase() === ROLES.ADMIN ? ROLES.ADMIN : targetRole;

  await userRef.update({
    role: resolvedUserRole,
    isVerified: true,
    organizationId: org.orgId,
    organizationType: org.organizationType,
    organizationName: org.name,
    bloodBankId: org.linkedBloodBankId || userDoc.data().bloodBankId || null,
    updatedAt: now
  });

  if (auth && typeof auth.setCustomUserClaims === 'function' && hasConfiguredCredentials()) {
    await auth.setCustomUserClaims(String(actingUser.id), {
      role: resolvedUserRole,
      organizationId: org.orgId,
      bloodBankId: org.linkedBloodBankId || null
    }).catch(() => {});
  }

  if (inv.invitedBy) {
    await createNotification({
      userId: inv.invitedBy,
      title: 'Staff Invitation Accepted',
      message: `${actingUser.name || normalizedEmail} accepted the invitation to join ${org.name}.`,
      type: 'ORG_INVITATION_ACCEPTED'
    });
  }

  await recordAuditLog({
    userId: actingUser.id,
    action: 'ACCEPT_ORG_INVITATION',
    entity: ORG_INVITES_COLLECTION,
    entityId: invDoc.id,
    metadata: { orgId: org.orgId, assignedRole: resolvedUserRole }
  });

  return {
    organizationId: org.orgId,
    organizationName: org.name,
    organizationType: org.organizationType,
    role: resolvedUserRole,
    bloodBankId: org.linkedBloodBankId || null
  };
}

async function revokeOrganizationMember(orgId, memberId, actingUser) {
  assertDatabaseAvailable();
  const allowed = await isOrgManagerOrAdmin(orgId, actingUser);
  if (!allowed) {
    const err = new Error('Access denied. Cannot revoke members for another organization.');
    err.statusCode = 403;
    throw err;
  }

  const mRef = db.collection(ORG_MEMBERS_COLLECTION).doc(String(memberId));
  const mDoc = await mRef.get();
  if (!mDoc.exists || String(mDoc.data().orgId) !== String(orgId)) {
    const err = new Error('Organization member not found');
    err.statusCode = 404;
    throw err;
  }

  const member = mDoc.data();
  if (String(member.userId) === String(actingUser.id) && actingUser.role !== ROLES.ADMIN) {
    const err = new Error('You cannot revoke your own organization manager access directly.');
    err.statusCode = 400;
    throw err;
  }

  const now = admin.firestore.Timestamp.now();
  await mRef.update({ status: 'REVOKED', updatedAt: now });

  const uRef = db.collection(USERS_COLLECTION).doc(String(member.userId));
  const uSnap = await uRef.get();
  if (uSnap.exists && String(uSnap.data().role || '').toUpperCase() !== ROLES.ADMIN) {
    await uRef.update({
      role: ROLES.USER,
      organizationId: null,
      organizationType: null,
      organizationName: null,
      bloodBankId: null,
      tokenVersion: (Number(uSnap.data().tokenVersion) || 0) + 1,
      updatedAt: now
    });
  }

  await createNotification({
    userId: member.userId,
    title: 'Organization Access Revoked',
    message: 'Your staff membership and organization privileges have been revoked by an administrator or manager.',
    type: 'ORG_ACCESS_REVOKED'
  });

  await recordAuditLog({
    userId: actingUser.id,
    action: 'REVOKE_ORG_MEMBER',
    entity: ORG_MEMBERS_COLLECTION,
    entityId: String(memberId),
    metadata: { orgId: String(orgId), targetUserId: member.userId }
  });

  return { id: memberId, status: 'REVOKED' };
}

async function declineOrganizationInvitation(inviteId, actingUser) {
  assertDatabaseAvailable();
  const normalizedEmail = String(actingUser?.email || '').trim().toLowerCase();
  if (!normalizedEmail) {
    const err = new Error('Email verification is required.');
    err.statusCode = 403;
    throw err;
  }

  const invRef = db.collection(ORG_INVITES_COLLECTION).doc(String(inviteId));
  const invDoc = await invRef.get();
  if (!invDoc.exists) {
    const err = new Error('Staff invitation not found.');
    err.statusCode = 404;
    throw err;
  }

  const inv = invDoc.data();
  if (String(inv.email || '').toLowerCase() !== normalizedEmail) {
    const err = new Error('Access denied. This invitation belongs to a different email address.');
    err.statusCode = 403;
    throw err;
  }
  if (inv.status !== 'PENDING') {
    const err = new Error(`Invitation cannot be declined because status is '${inv.status}'.`);
    err.statusCode = 409;
    throw err;
  }

  const now = admin.firestore.Timestamp.now();
  await invRef.update({
    status: 'DECLINED',
    declinedBy: String(actingUser.id),
    declinedAt: now,
    updatedAt: now
  });

  if (inv.invitedBy) {
    await createNotification({
      userId: inv.invitedBy,
      title: 'Staff Invitation Declined',
      message: `${actingUser.name || normalizedEmail} declined the staff invitation for ${inv.organizationName || inv.orgId}.`,
      type: 'ORG_INVITATION_DECLINED'
    });
  }

  await recordAuditLog({
    userId: actingUser.id,
    action: 'DECLINE_ORG_INVITATION',
    entity: ORG_INVITES_COLLECTION,
    entityId: String(inviteId),
    metadata: { orgId: inv.orgId }
  });

  const refreshed = await invRef.get();
  return formatInvitation(invDoc.id, refreshed.data());
}

async function resendOrganizationInvitation(orgId, inviteId, actingUser) {
  assertDatabaseAvailable();
  const allowed = await isOrgManagerOrAdmin(orgId, actingUser);
  if (!allowed) {
    const err = new Error('Access denied. Only an administrator or verified organization manager can resend invitations.');
    err.statusCode = 403;
    throw err;
  }

  const invRef = db.collection(ORG_INVITES_COLLECTION).doc(String(inviteId));
  const invDoc = await invRef.get();
  if (!invDoc.exists || String(invDoc.data().orgId) !== String(orgId)) {
    const err = new Error('Invitation not found for this organization.');
    err.statusCode = 404;
    throw err;
  }

  const inv = invDoc.data();
  if (inv.status === 'ACCEPTED' || inv.status === 'REVOKED') {
    const err = new Error(`Cannot resend invitation because its status is '${inv.status}'.`);
    err.statusCode = 409;
    throw err;
  }

  const inviteCode = generateInviteCode();
  const now = admin.firestore.Timestamp.now();
  const expiresAt = admin.firestore.Timestamp.fromDate(new Date(Date.now() + 72 * 3600 * 1000));
  await invRef.update({
    tokenHash: hashInviteCode(inviteCode),
    status: 'PENDING',
    expiresAt,
    updatedAt: now
  });

  try {
    const userSnap = await db.collection(USERS_COLLECTION).where('email', '==', String(inv.email).toLowerCase()).limit(1).get();
    if (!userSnap.empty) {
      await createNotification({
        userId: userSnap.docs[0].id,
        title: `Updated Staff Invitation from ${inv.organizationName || orgId}`,
        message: `Your invitation to join ${inv.organizationName || orgId} has been reissued. Redeem it from your dashboard.`,
        type: 'ORG_STAFF_INVITATION'
      });
    }
  } catch (_) {}

  await recordAuditLog({
    userId: actingUser.id,
    action: 'RESEND_ORG_INVITATION',
    entity: ORG_INVITES_COLLECTION,
    entityId: String(inviteId),
    metadata: { orgId: String(orgId), email: inv.email }
  });

  const refreshed = await invRef.get();
  return {
    ...formatInvitation(invDoc.id, refreshed.data()),
    inviteCode
  };
}

async function switchActiveOrganization(orgId, actingUser) {
  assertDatabaseAvailable();
  const orgDoc = await db.collection(ORGANIZATIONS_COLLECTION).doc(String(orgId)).get();
  if (!orgDoc.exists) {
    const err = new Error('Organization not found');
    err.statusCode = 404;
    throw err;
  }
  const org = orgDoc.data();
  if (org.status !== 'VERIFIED' || org.isActive === false) {
    const err = new Error('Cannot switch to an unverified or suspended organization.');
    err.statusCode = 403;
    throw err;
  }

  const memberDoc = await db.collection(ORG_MEMBERS_COLLECTION).doc(`${orgId}_${actingUser.id}`).get();
  if (!memberDoc.exists || memberDoc.data().status !== 'ACTIVE') {
    const err = new Error('Access denied. You do not hold an active membership in this organization.');
    err.statusCode = 403;
    throw err;
  }

  const member = memberDoc.data();
  const resolvedRole =
    String(actingUser.role || '').toUpperCase() === ROLES.ADMIN
      ? ROLES.ADMIN
      : String(member.systemRole || (org.organizationType === 'HOSPITAL' ? ROLES.HOSPITAL : ROLES.STAFF)).toUpperCase();

  const now = admin.firestore.Timestamp.now();
  await db.collection(USERS_COLLECTION).doc(String(actingUser.id)).update({
    role: resolvedRole,
    organizationId: orgDoc.id,
    organizationType: org.organizationType,
    organizationName: org.name,
    bloodBankId: org.linkedBloodBankId || null,
    updatedAt: now
  });

  if (auth && typeof auth.setCustomUserClaims === 'function' && hasConfiguredCredentials()) {
    await auth.setCustomUserClaims(String(actingUser.id), {
      role: resolvedRole,
      organizationId: orgDoc.id,
      bloodBankId: org.linkedBloodBankId || null
    }).catch(() => {});
  }

  await recordAuditLog({
    userId: actingUser.id,
    action: 'SWITCH_ACTIVE_ORGANIZATION',
    entity: ORGANIZATIONS_COLLECTION,
    entityId: orgDoc.id,
    metadata: { organizationType: org.organizationType, resolvedRole }
  });

  return {
    organizationId: orgDoc.id,
    organizationName: org.name,
    organizationType: org.organizationType,
    role: resolvedRole,
    bloodBankId: org.linkedBloodBankId || null
  };
}

async function getOrganizationReports(orgId, filters = {}, actingUser) {
  assertDatabaseAvailable();
  const isAdmin = String(actingUser.role || '').toUpperCase() === ROLES.ADMIN;
  const memberDoc = isAdmin
    ? null
    : await db.collection(ORG_MEMBERS_COLLECTION).doc(`${orgId}_${actingUser.id}`).get();
  const hasMembership = memberDoc && memberDoc.exists && memberDoc.data().status === 'ACTIVE';
  if (!isAdmin && !hasMembership && String(actingUser.organizationId || '') !== String(orgId)) {
    const err = new Error('Access denied. Cannot view operational reports for another organization.');
    err.statusCode = 403;
    throw err;
  }

  const orgDoc = await db.collection(ORGANIZATIONS_COLLECTION).doc(String(orgId)).get();
  if (!orgDoc.exists) {
    const err = new Error('Organization not found');
    err.statusCode = 404;
    throw err;
  }
  const org = orgDoc.data();

  if (org.organizationType === 'HOSPITAL') {
    const reqSnap = await db.collection(BLOOD_REQUESTS_COLLECTION).where('requesterOrgId', '==', String(orgId)).get();
    const byStatus = { PENDING: 0, APPROVED: 0, FULFILLED: 0, REJECTED: 0, CANCELLED: 0 };
    const byBloodGroup = {};
    let totalUnitsRequested = 0;
    let receiptsConfirmed = 0;
    const recentRequests = [];

    reqSnap.forEach((doc) => {
      const r = doc.data();
      const st = String(r.requestStatus || r.status || 'PENDING').toUpperCase();
      byStatus[st] = (byStatus[st] || 0) + 1;
      const bg = String(r.bloodGroup || 'UNKNOWN').toUpperCase();
      byBloodGroup[bg] = (byBloodGroup[bg] || 0) + (Number(r.requiredQuantity) || 0);
      totalUnitsRequested += Number(r.requiredQuantity) || 0;
      if (r.hospitalReceiptConfirmedAt) receiptsConfirmed += 1;
      recentRequests.push({
        id: doc.id,
        bloodGroup: r.bloodGroup,
        componentType: r.componentType,
        requiredQuantity: Number(r.requiredQuantity || 1),
        urgency: r.urgency,
        requestStatus: st,
        receiptConfirmed: Boolean(r.hospitalReceiptConfirmedAt),
        requestedAt: toIsoString(r.requestedAt || r.createdAt)
      });
    });

    recentRequests.sort((a, b) => new Date(b.requestedAt || 0) - new Date(a.requestedAt || 0));
    return {
      organizationId: orgDoc.id,
      organizationName: org.name,
      organizationType: org.organizationType,
      generatedAt: new Date().toISOString(),
      requisitionsSummary: {
        total: reqSnap.size,
        totalUnitsRequested,
        receiptsConfirmed,
        byStatus,
        byBloodGroup
      },
      recentRequests: recentRequests.slice(0, 100)
    };
  }

  const bankId = org.linkedBloodBankId || null;
  if (!bankId) {
    return {
      organizationId: orgDoc.id,
      organizationName: org.name,
      organizationType: org.organizationType,
      generatedAt: new Date().toISOString(),
      inventorySummary: { totalBatches: 0, availableUnits: 0, quarantineUnits: 0, expiringSoonBatches: 0, byBloodGroup: {} },
      appointmentsSummary: { total: 0, BOOKED: 0, CONFIRMED: 0, COMPLETED: 0, CANCELLED: 0 },
      donationsSummary: { total: 0, completedUnits: 0 },
      requestsSummary: { total: 0, PENDING: 0, APPROVED: 0, FULFILLED: 0, REJECTED: 0 }
    };
  }

  const [invSnap, apptSnap, donSnap, reqSnap] = await Promise.all([
    db.collection(BLOOD_INVENTORY_COLLECTION).where('bloodBankId', '==', String(bankId)).get(),
    db.collection(APPOINTMENTS_COLLECTION).where('bloodBankId', '==', String(bankId)).get(),
    db.collection(DONATIONS_COLLECTION).where('bloodBankId', '==', String(bankId)).get(),
    db.collection(BLOOD_REQUESTS_COLLECTION).where('bloodBankId', '==', String(bankId)).get()
  ]);

  const nowMs = Date.now();
  const soonMs = nowMs + 7 * 24 * 60 * 60 * 1000;
  const invSummary = { totalBatches: invSnap.size, availableUnits: 0, quarantineUnits: 0, expiredUnits: 0, expiringSoonBatches: 0, byBloodGroup: {} };
  invSnap.forEach((doc) => {
    const i = doc.data();
    const qty = Number(i.quantity) || 0;
    const st = String(i.status || 'AVAILABLE').toUpperCase();
    const expIso = toIsoString(i.expiryDate);
    const expMs = expIso ? Date.parse(expIso) : null;
    if (i.screeningStatus === 'QUARANTINE' || st === 'QUARANTINE') {
      invSummary.quarantineUnits += qty;
    } else if ((expMs && expMs < nowMs) || st === 'EXPIRED') {
      invSummary.expiredUnits += qty;
    } else if (st === 'AVAILABLE' && qty > 0) {
      invSummary.availableUnits += qty;
      const bg = String(i.bloodGroup || 'UNKNOWN').toUpperCase();
      invSummary.byBloodGroup[bg] = (invSummary.byBloodGroup[bg] || 0) + qty;
      if (expMs && expMs <= soonMs) invSummary.expiringSoonBatches += 1;
    }
  });

  const apptSummary = { total: apptSnap.size, BOOKED: 0, CONFIRMED: 0, COMPLETED: 0, CANCELLED: 0 };
  apptSnap.forEach((doc) => {
    const st = String(doc.data().appointmentStatus || doc.data().status || 'BOOKED').toUpperCase();
    if (apptSummary[st] !== undefined) apptSummary[st] += 1;
  });

  let completedUnits = 0;
  donSnap.forEach((doc) => {
    completedUnits += Number(doc.data().unitsCollected || 1);
  });

  const reqSummary = { total: reqSnap.size, PENDING: 0, APPROVED: 0, FULFILLED: 0, REJECTED: 0 };
  reqSnap.forEach((doc) => {
    const st = String(doc.data().requestStatus || doc.data().status || 'PENDING').toUpperCase();
    if (reqSummary[st] !== undefined) reqSummary[st] += 1;
  });

  return {
    organizationId: orgDoc.id,
    organizationName: org.name,
    organizationType: org.organizationType,
    linkedBloodBankId: bankId,
    generatedAt: new Date().toISOString(),
    inventorySummary: invSummary,
    appointmentsSummary: apptSummary,
    donationsSummary: { total: donSnap.size, completedUnits },
    requestsSummary: reqSummary
  };
}

async function getOrganizationAuditLogs(orgId, filters = {}, actingUser) {
  assertDatabaseAvailable();
  const allowed = await isOrgManagerOrAdmin(orgId, actingUser);
  if (!allowed) {
    const err = new Error('Access denied. Only administrators or organization managers may view organization audit logs.');
    err.statusCode = 403;
    throw err;
  }

  const orgDoc = await db.collection(ORGANIZATIONS_COLLECTION).doc(String(orgId)).get();
  if (!orgDoc.exists) {
    const err = new Error('Organization not found');
    err.statusCode = 404;
    throw err;
  }
  const org = orgDoc.data();
  const bankId = org.linkedBloodBankId ? String(org.linkedBloodBankId) : null;

  const allLogs = await getAuditLogs({
    action: filters.action,
    startDate: filters.startDate,
    endDate: filters.endDate,
    limit: 200
  });

  const scoped = allLogs.filter((l) => {
    const meta = l.metadata || {};
    const matchesOrg =
      String(l.entityId || '') === String(orgId) ||
      String(meta.orgId || '') === String(orgId) ||
      String(meta.organizationId || '') === String(orgId) ||
      String(meta.requesterOrgId || '') === String(orgId);
    const matchesBank =
      bankId &&
      (String(l.entityId || '') === bankId ||
        String(meta.bloodBankId || '') === bankId ||
        String(meta.linkedBloodBankId || '') === bankId ||
        String(meta.referToBankId || '') === bankId);
    return matchesOrg || matchesBank;
  });

  const limit = Math.min(Math.max(Number(filters.limit) || 50, 1), 200);
  return scoped.slice(0, limit);
}

module.exports = {
  ORGANIZATIONS_COLLECTION,
  ORG_MEMBERS_COLLECTION,
  ORG_INVITES_COLLECTION,
  ORG_TYPES,
  ORG_STATUSES,
  isSyntheticOrgNameOrLicense,
  applyForOrganization,
  resubmitOrganization,
  getMyOrganizations,
  listOrganizations,
  getOrganizationById,
  reviewOrganizationApplication,
  updateOrganizationProfile,
  listOrganizationMembers,
  createOrganizationInvitation,
  listOrganizationInvitations,
  getMyInvitations,
  revokeOrganizationInvitation,
  declineOrganizationInvitation,
  resendOrganizationInvitation,
  acceptOrganizationInvitation,
  switchActiveOrganization,
  getOrganizationReports,
  getOrganizationAuditLogs,
  revokeOrganizationMember
};
