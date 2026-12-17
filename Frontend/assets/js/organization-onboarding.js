/**
 * OBMS 3.3 - Organization Onboarding Application & Tracking Controller
 */

let myOrgsCache = [];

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

  const user = window.OBMS_AUTH.getCurrentUser();
  if (user && user.isVerified === false && unverifiedBanner) {
    unverifiedBanner.classList.remove('d-none');
  }

  const orgTypeParam = String(new URLSearchParams(window.location.search).get('type') || '').trim().toUpperCase();
  const orgTypeSelect = document.getElementById('orgType');
  if (orgTypeSelect && (orgTypeParam === 'HOSPITAL' || orgTypeParam === 'BLOOD_BANK')) {
    orgTypeSelect.value = orgTypeParam;
  }

  if (user) {
    const contactNameInput = document.getElementById('orgContactName');
    const contactEmailInput = document.getElementById('orgContactEmail');
    const contactPhoneInput = document.getElementById('orgContactPhone');
    if (contactNameInput && !contactNameInput.value) contactNameInput.value = user.name || '';
    if (contactEmailInput && !contactEmailInput.value) contactEmailInput.value = user.email || '';
    if (contactPhoneInput && !contactPhoneInput.value) contactPhoneInput.value = user.phone || '';
  }

  document.getElementById('orgOnboardingForm')?.addEventListener('submit', handleOrgSubmit);
  document.getElementById('refreshMyOrgsBtn')?.addEventListener('click', loadMyOrganizations);
  document.getElementById('orgCancelEditBtn')?.addEventListener('click', resetResubmitMode);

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
            <div class="small text-muted">${esc(org.organizationType.replace('_', ' '))} &middot; ${esc(org.city)}</div>
          </div>
          ${window.OBMS_UI.renderStatusBadge(st)}
        </div>
        ${statusGuidance ? `<div class="small text-secondary mb-2">${esc(statusGuidance)}</div>` : ''}
        <div class="small text-secondary mb-2">License: <span class="font-monospace">${esc(org.licenseNumber)}</span></div>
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
  document.getElementById('orgName').value = org.name || '';
  document.getElementById('orgType').value = org.organizationType || 'BLOOD_BANK';
  document.getElementById('orgType').disabled = true;
  document.getElementById('orgOfficialEmail').value = org.officialEmail || '';
  document.getElementById('orgPhone').value = org.phone || '';
  document.getElementById('orgLicenseNumber').value = org.licenseNumber || '';
  document.getElementById('orgAuthority').value = org.registrationAuthority || '';
  document.getElementById('orgStreet').value = org.address?.street || '';
  document.getElementById('orgCity').value = org.city || '';
  document.getElementById('orgState').value = org.state || '';
  document.getElementById('orgPincode').value = org.address?.pincode || '';
  document.getElementById('orgHours').value = org.operatingHours || '';
  document.getElementById('orgContactName').value = org.authorizedContact?.name || '';
  document.getElementById('orgContactTitle').value = org.authorizedContact?.title || '';
  document.getElementById('orgContactEmail').value = org.authorizedContact?.email || '';
  document.getElementById('orgContactPhone').value = org.authorizedContact?.phone || '';

  document.getElementById('orgFormModeBadge').textContent = 'Resubmitting Corrections';
  document.getElementById('orgSubmitBtn').innerHTML = '<i class="fa-solid fa-rotate"></i> Resubmit Corrected Application';
  document.getElementById('orgCancelEditBtn').classList.remove('d-none');
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

function resetResubmitMode() {
  document.getElementById('editingOrgId').value = '';
  document.getElementById('orgType').disabled = false;
  document.getElementById('orgOnboardingForm').reset();
  document.getElementById('orgFormModeBadge').textContent = 'New Application';
  document.getElementById('orgSubmitBtn').innerHTML = '<i class="fa-solid fa-paper-plane"></i> Submit Onboarding Application';
  document.getElementById('orgCancelEditBtn').classList.add('d-none');
}

async function handleOrgSubmit(e) {
  e.preventDefault();
  const btn = document.getElementById('orgSubmitBtn');
  btn.disabled = true;

  const editingId = document.getElementById('editingOrgId').value.trim();
  const payload = {
    name: document.getElementById('orgName').value.trim(),
    organizationType: document.getElementById('orgType').value,
    officialEmail: document.getElementById('orgOfficialEmail').value.trim(),
    phone: document.getElementById('orgPhone').value.trim(),
    licenseNumber: document.getElementById('orgLicenseNumber').value.trim(),
    registrationAuthority: document.getElementById('orgAuthority').value.trim(),
    street: document.getElementById('orgStreet').value.trim(),
    city: document.getElementById('orgCity').value.trim(),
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
      window.OBMS_UI.showToast('Organization application submitted! An administrator will review your license details.', 'success');
      document.getElementById('orgOnboardingForm').reset();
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
