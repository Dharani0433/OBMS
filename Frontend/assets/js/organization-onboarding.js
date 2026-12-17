/**
 * OBMS 4.0.2 - Organization Onboarding Application, Draft Preservation & Status Tracking
 */

const ORG_SUBTYPES_BY_TYPE = {
  HOSPITAL: [
    { value: 'MULTI_SPECIALTY', label: 'Multi-Specialty Hospital' },
    { value: 'GOVERNMENT_GENERAL', label: 'Government / General Hospital' },
    { value: 'TEACHING_MEDICAL_COLLEGE', label: 'Teaching / Medical College Hospital' },
    { value: 'SPECIALTY_CARE', label: 'Specialty Care / Surgical Centre' },
    { value: 'COMMUNITY_HEALTH_CENTRE', label: 'Community Health Centre' }
  ],
  BLOOD_BANK: [
    { value: 'HOSPITAL_BASED', label: 'Hospital-Based Blood Centre' },
    { value: 'STANDALONE_CHARITABLE', label: 'Standalone Charitable Blood Bank' },
    { value: 'VOLUNTARY_RED_CROSS', label: 'Voluntary / Red Cross Blood Centre' },
    { value: 'COMPONENT_SEPARATION_CENTRE', label: 'Regional Component Separation Centre' }
  ]
};

let myOrgsCache = [];

function syncOnboardingTypeFields(orgTypeVal) {
  const isBank = String(orgTypeVal || 'BLOOD_BANK').toUpperCase() === 'BLOOD_BANK';
  const nameLabel = document.getElementById('orgNameLabel');
  const subTypeLabel = document.getElementById('orgSubTypeLabel');
  const subTypeSelect = document.getElementById('orgSubType');
  const licLabel = document.getElementById('orgLicenseNumberLabel');
  const validWrap = document.getElementById('orgLicenseValidWrap');
  const validInput = document.getElementById('orgLicenseValidUntil');

  if (nameLabel) nameLabel.textContent = isBank ? 'Blood Bank Name' : 'Hospital Name';
  if (subTypeLabel) subTypeLabel.textContent = isBank ? 'Blood Bank Type' : 'Hospital Type';
  if (licLabel) licLabel.textContent = isBank ? 'Blood Bank Licence Number' : 'Hospital Registration Number';

  if (subTypeSelect) {
    const prev = subTypeSelect.value;
    const opts = isBank ? ORG_SUBTYPES_BY_TYPE.BLOOD_BANK : ORG_SUBTYPES_BY_TYPE.HOSPITAL;
    subTypeSelect.innerHTML =
      `<option value="">Select ${isBank ? 'blood bank' : 'hospital'} type</option>` +
      opts.map((o) => `<option value="${o.value}">${o.label}</option>`).join('');
    if (opts.some((o) => o.value === prev)) subTypeSelect.value = prev;
  }

  if (validWrap && validInput) {
    validWrap.classList.toggle('d-none', !isBank);
    validInput.disabled = !isBank;
    validInput.required = isBank;
    if (!isBank) validInput.value = '';
    validInput.min = new Date().toISOString().slice(0, 10);
  }
}

function populateOnboardingFormFromData(d = {}) {
  if (!d) return;
  const typeSelect = document.getElementById('orgType');
  if (typeSelect && d.organizationType) {
    typeSelect.value = String(d.organizationType).toUpperCase();
    syncOnboardingTypeFields(typeSelect.value);
  }
  if (d.name) document.getElementById('orgName').value = d.name;
  if (d.facilitySubType) document.getElementById('orgSubType').value = d.facilitySubType;
  if (d.officialEmail) document.getElementById('orgOfficialEmail').value = d.officialEmail;
  if (d.phone) document.getElementById('orgPhone').value = d.phone;
  if (d.licenseNumber) document.getElementById('orgLicenseNumber').value = d.licenseNumber;
  if (d.licenseValidUntil) document.getElementById('orgLicenseValidUntil').value = d.licenseValidUntil;
  if (d.registrationAuthority) document.getElementById('orgAuthority').value = d.registrationAuthority;
  if (d.street || d.address?.street) document.getElementById('orgStreet').value = d.street || d.address.street;
  if (d.city) document.getElementById('orgCity').value = d.city;
  if (d.district || d.address?.district) document.getElementById('orgDistrict').value = d.district || d.address.district;
  if (d.state) document.getElementById('orgState').value = d.state;
  if (d.pincode || d.address?.pincode) document.getElementById('orgPincode').value = d.pincode || d.address.pincode;
  if (d.operatingHours) document.getElementById('orgHours').value = d.operatingHours;
  if (d.authorizedContactName || d.authorizedContact?.name) document.getElementById('orgContactName').value = d.authorizedContactName || d.authorizedContact.name;
  if (d.authorizedContactTitle || d.authorizedContact?.title) document.getElementById('orgContactTitle').value = d.authorizedContactTitle || d.authorizedContact.title;
  if (d.authorizedContactEmail || d.authorizedContact?.email) document.getElementById('orgContactEmail').value = d.authorizedContactEmail || d.authorizedContact.email;
  if (d.authorizedContactPhone || d.authorizedContact?.phone) document.getElementById('orgContactPhone').value = d.authorizedContactPhone || d.authorizedContact.phone;
}

document.addEventListener('DOMContentLoaded', async () => {
  const isAuthed = window.OBMS_AUTH && window.OBMS_AUTH.isAuthenticated();
  const guestBox = document.getElementById('orgGuestNotice');
  const gridBox = document.getElementById('orgAuthenticatedGrid');
  const unverifiedBanner = document.getElementById('orgUnverifiedNotice');

  if (!isAuthed) {
    if (guestBox) guestBox.classList.remove('d-none');
    if (gridBox) gridBox.classList.add('d-none');
    return;
  }

  let user = window.OBMS_AUTH.getCurrentUser();
  try {
    const profileRes = await window.OBMS_API.getProfile();
    const freshProfile = (profileRes && profileRes.data) || profileRes;
    if (freshProfile && freshProfile.id) {
      user = freshProfile;
      window.OBMS_AUTH.setCurrentUser(freshProfile);
    }
  } catch (_) {}

  if (user && user.isVerified === false && unverifiedBanner) {
    unverifiedBanner.classList.remove('d-none');
  }

  const orgTypeParam = String(new URLSearchParams(window.location.search).get('type') || '').trim().toUpperCase();
  const orgTypeSelect = document.getElementById('orgType');
  if (orgTypeSelect) {
    if (orgTypeParam === 'HOSPITAL' || orgTypeParam === 'BLOOD_BANK') {
      orgTypeSelect.value = orgTypeParam;
    }
    syncOnboardingTypeFields(orgTypeSelect.value);
    orgTypeSelect.addEventListener('change', () => syncOnboardingTypeFields(orgTypeSelect.value));
  }

  if (user) {
    const contactNameInput = document.getElementById('orgContactName');
    const contactTitleInput = document.getElementById('orgContactTitle');
    const contactEmailInput = document.getElementById('orgContactEmail');
    const contactPhoneInput = document.getElementById('orgContactPhone');
    if (contactNameInput && !contactNameInput.value) contactNameInput.value = user.name || '';
    if (contactTitleInput && !contactTitleInput.value && user.designation) contactTitleInput.value = user.designation;
    if (contactEmailInput && !contactEmailInput.value) contactEmailInput.value = user.email || '';
    if (contactPhoneInput && !contactPhoneInput.value) contactPhoneInput.value = user.phone || '';
  }

  document.getElementById('orgOnboardingForm')?.addEventListener('submit', handleOrgSubmit);
  document.getElementById('refreshMyOrgsBtn')?.addEventListener('click', loadMyOrganizations);
  document.getElementById('orgCancelEditBtn')?.addEventListener('click', resetResubmitMode);

  // Restore draft ONLY when bound to the signed-in representative account and require explicit confirmation before submitting
  const savedDraft = typeof window.OBMS_AUTH.getPendingOrgApplicationDraft === 'function'
    ? window.OBMS_AUTH.getPendingOrgApplicationDraft()
    : null;
  const foreignNotice = document.getElementById('foreignDraftNotice');
  const confirmCard = document.getElementById('pendingDraftConfirmCard');

  document.getElementById('discardForeignDraftBtn')?.addEventListener('click', () => {
    window.OBMS_AUTH.clearPendingOrgApplicationDraft?.();
    foreignNotice?.classList.add('d-none');
  });
  document.getElementById('discardOwnDraftBtn')?.addEventListener('click', () => {
    window.OBMS_AUTH.clearPendingOrgApplicationDraft?.();
    confirmCard?.classList.add('d-none');
  });

  if (savedDraft && savedDraft.orgData && !savedDraft.submitted) {
    const isBound =
      typeof window.OBMS_AUTH.isOrgDraftBoundToUser === 'function' &&
      window.OBMS_AUTH.isOrgDraftBoundToUser(savedDraft, user);

    if (!isBound) {
      if (foreignNotice) {
        foreignNotice.classList.remove('d-none');
      }
    } else {
      populateOnboardingFormFromData(savedDraft.orgData);
      if (confirmCard) {
        const d = savedDraft.orgData;
        const typeLabel = d.organizationType === 'BLOOD_BANK' ? 'Blood Bank' : 'Hospital';
        document.getElementById('draftConfirmTitle').textContent = `Confirm & Submit ${d.name} (${typeLabel})`;
        document.getElementById('draftConfirmSummary').textContent =
          `${d.organizationType === 'HOSPITAL' ? 'Reg No' : 'Licence'}: ${d.licenseNumber}` +
          (d.licenseValidUntil ? ` (Valid until ${d.licenseValidUntil})` : '') +
          ` · ${d.city}${d.district ? ', ' + d.district : ''}${d.state ? ', ' + d.state : ''} · ${d.officialEmail}`;
        document.getElementById('draftConfirmRepresentative').textContent =
          `Authorized Representative Account: ${user?.name || ''} (${user?.email || ''}). Your form below is pre-filled for inspection.`;
        confirmCard.classList.remove('d-none');

        const confirmBtn = document.getElementById('confirmSubmitDraftBtn');
        if (confirmBtn) {
          confirmBtn.disabled = Boolean(user && user.isVerified === false);
          confirmBtn.addEventListener('click', async () => {
            confirmBtn.disabled = true;
            try {
              await window.OBMS_API.applyForOrganization(d);
              window.OBMS_AUTH.clearPendingOrgApplicationDraft?.();
              confirmCard.classList.add('d-none');
              document.getElementById('orgOnboardingForm')?.reset();
              syncOnboardingTypeFields(orgTypeSelect?.value || 'BLOOD_BANK');
              window.OBMS_UI.showToast('Facility onboarding application submitted for administrator verification!', 'success');
              await loadMyOrganizations();
            } catch (submitErr) {
              if (submitErr && submitErr.status === 409) {
                window.OBMS_AUTH.clearPendingOrgApplicationDraft?.();
                confirmCard.classList.add('d-none');
              }
              window.OBMS_UI.showToast(submitErr.message || 'Unable to submit organization application.', 'error');
              confirmBtn.disabled = false;
            }
          });
        }
      }
    }
  }

  await loadMyOrganizations();
});

async function loadMyOrganizations() {
  const container = document.getElementById('myApplicationsContainer');
  if (!container) return;
  window.OBMS_UI.UIState.renderLoading(container, 'Loading your organization applications...');

  try {
    const res = await window.OBMS_API.getMyOrganizations();
    myOrgsCache = Array.isArray(res) ? res : (res?.data || []);
    renderMyOrganizations(myOrgsCache);
  } catch (err) {
    window.OBMS_UI.UIState.renderError(container, 'Could Not Load Applications', err.message || 'Unable to fetch application status.');
  }
}

function renderMyOrganizations(orgs) {
  const container = document.getElementById('myApplicationsContainer');
  if (!container) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!orgs || !orgs.length) {
    window.OBMS_UI.UIState.renderEmpty(
      container,
      'No Applications Yet',
      'Submit the form on the left to register a Blood Bank or Hospital facility for administrator verification.'
    );
    return;
  }

  container.innerHTML = orgs.map((org) => {
    const st = String(org.status || 'PENDING_VERIFICATION').toUpperCase();
    const canResubmit = st === 'CORRECTION_REQUESTED';
    const isVerified = st === 'VERIFIED' && org.isActive !== false;
    const portalTarget = org.organizationType === 'HOSPITAL' ? 'hospital.html' : 'staff.html';
    const statusGuidanceMap = {
      PENDING_VERIFICATION: 'Submitted and awaiting administrator license review. Privileged portal access activates only after approval.',
      UNDER_REVIEW: 'Currently under active administrator review.',
      CORRECTION_REQUESTED: 'Corrections required — review the administrator note below and resubmit your application.',
      VERIFIED: org.isActive !== false
        ? 'Approved and active. Refresh your session to enter your organization portal.'
        : 'Verified organization is currently suspended.',
      REJECTED: 'Application rejected — see review note below for reason.',
      SUSPENDED: 'Organization access is suspended by platform administration.'
    };
    const statusGuidance = statusGuidanceMap[st] || '';
    const historyHtml = Array.isArray(org.reviewHistory) && org.reviewHistory.length
      ? org.reviewHistory.slice(-3).reverse().map((h) => `
          <div class="small border-top pt-2 mt-2">
            <div class="fw-semibold text-dark">${esc(h.action || h.status)} <span class="text-muted fw-normal">${esc(h.timestamp ? String(h.timestamp).slice(0, 16).replace('T', ' ') : '')}</span></div>
            <div class="text-secondary">${esc(h.note || '')}</div>
          </div>
        `).join('')
      : '';

    return `
      <div class="border rounded-3 p-3 mb-3" style="background:var(--bg-body);">
        <div class="d-flex justify-content-between align-items-start gap-2 mb-2">
          <div>
            <div class="fw-bold text-dark">${esc(org.name)}</div>
            <div class="small text-muted">${esc(org.organizationType.replace('_', ' '))}${org.facilitySubType ? ` &middot; ${esc(org.facilitySubType.replace(/_/g, ' '))}` : ''} &middot; ${esc(org.city)}</div>
          </div>
          ${window.OBMS_UI.renderStatusBadge(st)}
        </div>
        ${statusGuidance ? `<div class="small text-secondary mb-2">${esc(statusGuidance)}</div>` : ''}
        <div class="small text-secondary mb-2">
          ${org.organizationType === 'HOSPITAL' ? 'Reg No' : 'Licence'}: <span class="font-monospace">${esc(org.licenseNumber)}</span>
          ${org.licenseValidUntil ? ` &middot; Valid until ${esc(org.licenseValidUntil)}` : ''}
        </div>
        ${org.verificationNotes ? `<div class="alert alert-light border small py-2 px-3 mb-2"><strong>Review Note:</strong> ${esc(org.verificationNotes)}</div>` : ''}
        ${historyHtml}
        <div class="d-flex gap-2 flex-wrap mt-3">
          ${canResubmit ? `<button type="button" class="btn-blood-outline btn-sm" onclick="startCorrectionEdit('${esc(org.id)}')"><i class="fa-solid fa-pen"></i> Edit &amp; Resubmit</button>` : ''}
          ${isVerified ? `<button type="button" class="btn-blood-primary btn-sm" onclick="openApprovedOrganizationPortal('${portalTarget}')"><i class="fa-solid fa-arrow-right"></i> Open ${org.organizationType === 'HOSPITAL' ? 'Hospital' : 'Blood Bank'} Portal</button>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

window.startCorrectionEdit = function (orgId) {
  const org = myOrgsCache.find((o) => o.id === orgId);
  if (!org) return;
  document.getElementById('editingOrgId').value = org.id;
  populateOnboardingFormFromData(org);
  document.getElementById('orgType').disabled = true;

  document.getElementById('orgFormModeBadge').textContent = 'Resubmitting Corrections';
  document.getElementById('orgSubmitBtn').innerHTML = '<i class="fa-solid fa-rotate"></i> Resubmit Corrected Application';
  document.getElementById('orgCancelEditBtn').classList.remove('d-none');
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

function resetResubmitMode() {
  document.getElementById('editingOrgId').value = '';
  document.getElementById('orgType').disabled = false;
  document.getElementById('orgOnboardingForm').reset();
  syncOnboardingTypeFields(document.getElementById('orgType').value);
  document.getElementById('orgFormModeBadge').textContent = 'New Application';
  document.getElementById('orgSubmitBtn').innerHTML = '<i class="fa-solid fa-paper-plane"></i> Submit Onboarding Application';
  document.getElementById('orgCancelEditBtn').classList.add('d-none');
}

async function handleOrgSubmit(e) {
  e.preventDefault();
  const btn = document.getElementById('orgSubmitBtn');
  btn.disabled = true;

  const editingId = document.getElementById('editingOrgId').value.trim();
  const orgTypeVal = document.getElementById('orgType').value;
  const payload = {
    name: document.getElementById('orgName').value.trim(),
    organizationType: orgTypeVal,
    facilitySubType: document.getElementById('orgSubType').value || undefined,
    officialEmail: document.getElementById('orgOfficialEmail').value.trim(),
    phone: document.getElementById('orgPhone').value.trim(),
    licenseNumber: document.getElementById('orgLicenseNumber').value.trim(),
    licenseValidUntil: orgTypeVal === 'BLOOD_BANK' ? (document.getElementById('orgLicenseValidUntil').value || undefined) : undefined,
    registrationAuthority: document.getElementById('orgAuthority').value.trim(),
    street: document.getElementById('orgStreet').value.trim(),
    city: document.getElementById('orgCity').value.trim(),
    district: document.getElementById('orgDistrict').value.trim(),
    state: document.getElementById('orgState').value.trim(),
    pincode: document.getElementById('orgPincode').value.trim(),
    operatingHours: document.getElementById('orgHours').value.trim(),
    authorizedContactName: document.getElementById('orgContactName').value.trim(),
    authorizedContactTitle: document.getElementById('orgContactTitle').value.trim(),
    authorizedContactEmail: document.getElementById('orgContactEmail').value.trim(),
    authorizedContactPhone: document.getElementById('orgContactPhone').value.trim()
  };

  try {
    if (editingId) {
      await window.OBMS_API.resubmitOrganization(editingId, payload);
      window.OBMS_UI.showToast('Corrected organization application resubmitted for admin review.', 'success');
      resetResubmitMode();
    } else {
      await window.OBMS_API.applyForOrganization(payload);
      window.OBMS_AUTH.clearPendingOrgApplicationDraft?.();
      window.OBMS_UI.showToast('Organization application submitted! An administrator will review your license details.', 'success');
      document.getElementById('orgOnboardingForm').reset();
      syncOnboardingTypeFields(document.getElementById('orgType').value);
    }
    await loadMyOrganizations();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Unable to submit organization application.', 'error');
  } finally {
    btn.disabled = false;
  }
}

window.openApprovedOrganizationPortal = async function (portalTarget) {
  try {
    const profileRes = await window.OBMS_API.getProfile();
    const freshUser = (profileRes && profileRes.data) || profileRes;
    if (freshUser && freshUser.role) {
      window.OBMS_AUTH.setCurrentUser(freshUser);
    }
  } catch (_) {}
  window.location.href = portalTarget;
};
