/**
 * OBMS 3.1 - Unified Public User Portal Controller
 * Supports USER, DONOR, RECIPIENT (plus graceful fallbacks for privileged operators) in a single cohesive portal.
 */

let dashRequestsCache = [];
let dashAppointmentsCache = [];

document.addEventListener('DOMContentLoaded', () => {
  if (window.OBMS_AUTH && !window.OBMS_AUTH.requireAuth()) {
    return;
  }
  const user = window.OBMS_AUTH.getCurrentUser();
  const role = user && user.role ? String(user.role).toUpperCase() : 'USER';
  if (role === 'STAFF' || role === 'BLOOD_BANK') {
    window.location.replace('staff.html');
    return;
  }
  if (role === 'HOSPITAL') {
    window.location.replace('hospital.html');
    return;
  }
  if (role === 'ADMIN') {
    window.location.replace('admin.html');
    return;
  }

  loadDashboardData();
  setupEventListeners();
  setupProfileUpdateForm();
});

async function loadDashboardData() {
  const prevScrollY = window.scrollY;
  const apptsEl = document.getElementById('dashAppointmentsTable');
  const reqsEl = document.getElementById('dashRequestsTable');
  const histEl = document.getElementById('dashHistoryTable');
  const actEl = document.getElementById('recentActivityBody');

  if (actEl && !actEl.innerHTML.trim()) {
    window.OBMS_UI.UIState.renderLoading(actEl, 'Loading your portal activity...');
  }

  try {
    const [profileRes, donorRes, eligRes, apptsRes, donationsRes, reqsRes] = await Promise.allSettled([
      window.OBMS_API.getProfile(),
      window.OBMS_API.getDonorProfile(),
      window.OBMS_API.getDonorEligibility(),
      window.OBMS_API.getAppointments(),
      window.OBMS_API.getDonations(),
      window.OBMS_API.getBloodRequests()
    ]);

    const profile = profileRes.status === 'fulfilled' ? profileRes.value : window.OBMS_AUTH.getCurrentUser();
    const donorProfile = donorRes.status === 'fulfilled' ? donorRes.value : null;
    const elig = eligRes.status === 'fulfilled' ? eligRes.value : null;
    const appointments = apptsRes.status === 'fulfilled' && Array.isArray(apptsRes.value) ? apptsRes.value : [];
    const donations = donationsRes.status === 'fulfilled' && Array.isArray(donationsRes.value) ? donationsRes.value : [];
    const requests = reqsRes.status === 'fulfilled' && Array.isArray(reqsRes.value) ? reqsRes.value : [];

    dashAppointmentsCache = appointments;
    dashRequestsCache = requests;

    if (profile) {
      const welcomeEl = document.getElementById('dashWelcomeName');
      const badgeEl = document.getElementById('dashUserMetaBadge');
      const verifyPill = document.getElementById('dashVerifyPill');
      const bgPill = document.getElementById('dashBloodGroupPill');
      const bgPillText = document.getElementById('dashBloodGroupPillText');
      const nameInput = document.getElementById('dashProfName');
      const phoneInput = document.getElementById('dashProfPhone');
      const metaDiv = document.getElementById('dashProfMeta');
      const bgLabel = (donorProfile && donorProfile.bloodGroup) || profile.bloodGroup;
      const rawName = String(profile.name || 'Member').trim();
      const firstName = rawName.split(/\s+/)[0] || 'Member';
      const isVerifiedAccount = profile.isVerified !== false;

      if (welcomeEl) welcomeEl.textContent = firstName;
      if (badgeEl) {
        badgeEl.textContent = isVerifiedAccount ? 'Verified Public Account' : 'Email Verification Pending';
      }
      if (verifyPill) {
        verifyPill.className = isVerifiedAccount ? 'dash-meta-pill verified' : 'dash-meta-pill';
      }
      if (bgPill && bgPillText) {
        if (bgLabel) {
          bgPillText.textContent = `Self-reported Blood Group: ${bgLabel}`;
          bgPill.style.display = 'inline-flex';
        } else {
          bgPill.style.display = 'none';
        }
      }
      if (nameInput) nameInput.value = profile.name || '';
      if (phoneInput) phoneInput.value = profile.phone || '';
      if (metaDiv) {
        metaDiv.textContent = `Full Name: ${rawName} • Role: ${profile.role || 'USER'} • Email: ${profile.email || '—'}`;
      }
    }

    const upcomingAppts = appointments.filter((a) =>
      ['BOOKED', 'SCHEDULED', 'CONFIRMED'].includes(String(a.appointmentStatus || a.status || '').toUpperCase())
    );
    const activeReqs = requests.filter((r) =>
      ['PENDING', 'APPROVED'].includes(String(r.requestStatus || r.status || '').toUpperCase())
    );
    const completedDonations = donations.filter(
      (d) => String(d.donationStatus || d.status || '').toUpperCase() === 'COMPLETED'
    );

    updateCount('statUpcomingAppts', upcomingAppts.length);
    updateCount('statBloodRequests', activeReqs.length);
    updateCount('statDonations', completedDonations.length);

    const eligStatEl = document.getElementById('statDonorEligibility');
    const eligNoteEl = document.getElementById('statDonorEligibilityNote');
    const hasDonorProfile = Boolean(donorProfile && donorProfile.hasDonorProfile && donorProfile.bloodGroup);
    if (eligStatEl && eligNoteEl) {
      if (!hasDonorProfile) {
        eligStatEl.textContent = 'Not Set Up';
        eligNoteEl.innerHTML = '<a href="donation.html" style="color:#C1121F;font-weight:600;">Complete quick donor setup &rarr;</a>';
      } else if (elig && elig.eligible === false) {
        const nextStr = elig.nextEligibleDate ? String(elig.nextEligibleDate).split('T')[0] : 'Interval wait';
        eligStatEl.textContent = nextStr;
        eligNoteEl.textContent = '90-day post-donation recovery interval';
      } else {
        eligStatEl.textContent = 'Interval Eligible';
        eligNoteEl.textContent = 'On-site medical screening still required';
      }
    }

    renderDashAppointments(appointments);
    renderDashRequests(requests);
    renderDashHistory(donations);

    const activities = [];
    requests.forEach((r) => {
      activities.push({
        date: r.required_date || (r.requestedAt ? String(r.requestedAt).split('T')[0] : '—'),
        activity: `Blood Request: ${r.bloodGroup} (${r.requiredQuantity || r.unitsNeeded || 1} unit) at ${r.hospital || 'Hospital'}`,
        status: r.requestStatus || r.status
      });
    });
    donations.forEach((d) => {
      activities.push({
        date: d.donationDate || d.date || '—',
        activity: `Blood Donation: ${d.bloodGroup || ''} (${d.quantity || d.units || 1} unit) at ${d.bloodBankName || d.bloodBankId}`,
        status: d.donationStatus || d.status
      });
    });
    appointments.forEach((a) => {
      activities.push({
        date: a.appointmentDate || '—',
        activity: `Donation Appointment at ${a.bloodBankName || a.bloodBankId} (${a.appointmentTime || ''})`,
        status: a.appointmentStatus || a.status
      });
    });
    activities.sort((a, b) => new Date(b.date) - new Date(a.date));
    renderRecentActivity(activities);

    if (window.OBMS_UI && typeof window.OBMS_UI.refreshNotifications === 'function') {
      window.OBMS_UI.refreshNotifications();
    }
    loadPendingOrgInvitations();
    if (prevScrollY > 0) {
      requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
    }
  } catch (error) {
    if (actEl) {
      window.OBMS_UI.UIState.renderError(actEl, 'Failed to load portal data', error.message, loadDashboardData);
    }
    if (apptsEl && !apptsEl.innerHTML.trim()) window.OBMS_UI.UIState.renderEmpty(apptsEl, 'Unavailable', 'Could not load appointments.');
    if (reqsEl && !reqsEl.innerHTML.trim()) window.OBMS_UI.UIState.renderEmpty(reqsEl, 'Unavailable', 'Could not load blood requests.');
    if (histEl && !histEl.innerHTML.trim()) window.OBMS_UI.UIState.renderEmpty(histEl, 'Unavailable', 'Could not load donation history.');
  }
}

function updateCount(elementId, value) {
  const el = document.getElementById(elementId);
  if (el) el.textContent = Number(value || 0).toLocaleString();
}

function renderDashAppointments(appointments) {
  const container = document.getElementById('dashAppointmentsTable');
  if (!container) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!appointments || !appointments.length) {
    window.OBMS_UI.UIState.renderEmpty(
      container,
      'No Donation Appointments Yet',
      'Click Donate Blood whenever you would like to complete the donor check and reserve a donation slot.'
    );
    return;
  }

  const rows = appointments.map((a) => {
    const st = String(a.appointmentStatus || a.status || 'SCHEDULED').toUpperCase();
    const canCancel = ['BOOKED', 'SCHEDULED', 'CONFIRMED'].includes(st);
    return `
      <tr>
        <td style="font-weight:600;">${esc(a.appointmentDate || '—')} <span class="text-muted small">${esc(a.appointmentTime || '')}</span></td>
        <td><strong>${esc(a.bloodBankName || a.bloodBankId)}</strong>${a.bloodBankCity ? ` <span class="text-muted small">(${esc(a.bloodBankCity)})</span>` : ''}${a.bloodBankPhone ? `<div class="small text-muted">${esc(a.bloodBankPhone)}</div>` : ''}</td>
        <td>${window.OBMS_UI.renderStatusBadge(st)}${a.isOverdue ? ' <span class="badge bg-warning-subtle text-warning border ms-1">OVERDUE</span>' : ''}</td>
        <td class="small text-muted">${esc(a.cancellationReason || a.notes || '—')}</td>
        <td class="text-end text-nowrap">
          ${canCancel ? `<button type="button" class="btn-blood-ghost btn-sm text-danger dash-cancel-appt-btn" data-id="${esc(a.id)}">Cancel</button>` : '<span class="text-muted small">—</span>'}
        </td>
      </tr>`;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead><tr><th>Date &amp; Time</th><th>Blood Bank</th><th>Status</th><th>Notes</th><th class="text-end">Action</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;

  container.querySelectorAll('.dash-cancel-appt-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-id');
      if (!window.confirm('Cancel this donation appointment?')) return;
      btn.disabled = true;
      try {
        await window.OBMS_API.cancelAppointment(id);
        window.OBMS_UI.showToast('Appointment cancelled.', 'success');
        await loadDashboardData();
      } catch (err) {
        window.OBMS_UI.showToast(err.message || 'Failed to cancel appointment.', 'error');
        btn.disabled = false;
      }
    });
  });
}

function renderDashRequests(requests) {
  const container = document.getElementById('dashRequestsTable');
  if (!container) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!requests || !requests.length) {
    window.OBMS_UI.UIState.renderEmpty(
      container,
      'No Blood Requests Submitted',
      'Use Request Blood anytime you or a patient needs verified blood components from an accredited blood bank.'
    );
    return;
  }

  const rows = requests.map((req) => {
    const st = String(req.requestStatus || req.status || 'PENDING').toUpperCase();
    const coord = String(req.coordinationStatus || st).replace(/_/g, ' ');
    const canCancel = st === 'PENDING' || st === 'APPROVED';
    return `
      <tr>
        <td class="font-monospace small">${esc(req.id)}</td>
        <td>${window.OBMS_UI.renderBloodBadge(req.bloodGroup)} <span class="small text-muted ms-1">${esc(req.componentType || 'Whole Blood')}</span></td>
        <td class="fw-bold">${esc(req.requiredQuantity || req.unitsNeeded || 1)} Unit(s)</td>
        <td>${esc(req.hospital || '—')}</td>
        <td>${window.OBMS_UI.renderUrgencyBadge(req.urgency)}</td>
        <td>
          ${window.OBMS_UI.renderStatusBadge(st)}
          <div class="small text-muted mt-1">${esc(coord)}${req.responseSummary ? ` &middot; ${esc(String(req.responseSummary).slice(0, 72))}` : ''}</div>
        </td>
        <td class="text-end text-nowrap">
          <button type="button" class="btn-blood-ghost btn-sm dash-view-req-btn" data-id="${esc(req.id)}">Details &amp; Responses</button>
          ${canCancel ? `<button type="button" class="btn-blood-ghost btn-sm text-danger dash-cancel-req-btn" data-id="${esc(req.id)}">Cancel</button>` : ''}
        </td>
      </tr>`;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead><tr><th>Request ID</th><th>Component</th><th>Units</th><th>Hospital</th><th>Urgency</th><th>Status</th><th class="text-end">Action</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;

  container.querySelectorAll('.dash-view-req-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      openDashRequestCoordModal(btn.getAttribute('data-id'));
    });
  });

  container.querySelectorAll('.dash-cancel-req-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-id');
      if (!window.confirm('Cancel this blood request?')) return;
      btn.disabled = true;
      try {
        await window.OBMS_API.updateBloodRequest(id, { status: 'CANCELLED' });
        window.OBMS_UI.showToast('Blood request cancelled.', 'success');
        await loadDashboardData();
      } catch (err) {
        window.OBMS_UI.showToast(err.message || 'Failed to cancel blood request.', 'error');
        btn.disabled = false;
      }
    });
  });
}

function renderDashHistory(donations) {
  const container = document.getElementById('dashHistoryTable');
  if (!container) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!donations || !donations.length) {
    window.OBMS_UI.UIState.renderEmpty(
      container,
      'No Recorded Donations',
      'Completed or scheduled donations recorded by blood bank staff will appear here.'
    );
    return;
  }

  const rows = donations.map((item) => `
    <tr>
      <td style="font-weight:600;">${esc(item.donationDate || item.date || '—')}</td>
      <td><strong>${esc(item.bloodBankName || item.bloodBank || item.bloodBankId)}</strong></td>
      <td>${window.OBMS_UI.renderBloodBadge(item.bloodGroup)}</td>
      <td>${esc(item.componentType || item.component || 'Whole Blood')}</td>
      <td><span class="badge bg-light text-dark border">${esc(item.quantity || item.units || 1)} Unit(s)</span></td>
      <td>${window.OBMS_UI.renderStatusBadge(item.donationStatus || item.status)}</td>
    </tr>`).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead><tr><th>Date</th><th>Blood Bank</th><th>Group</th><th>Component</th><th>Units</th><th>Status</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderRecentActivity(activities) {
  const tableBody = document.getElementById('recentActivityBody');
  if (!tableBody) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!activities || activities.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(
      tableBody,
      'No Recent Activity',
      'Your blood requests, donation appointments, and completed donations will appear here.'
    );
    return;
  }

  const rows = activities
    .slice(0, 10)
    .map(
      (item) => `
      <tr>
        <td style="white-space:nowrap;font-weight:500;">${esc(item.date)}</td>
        <td><span style="font-weight:600;color:var(--text-primary);">${esc(item.activity)}</span></td>
        <td>${window.OBMS_UI.renderStatusBadge(item.status)}</td>
      </tr>`
    )
    .join('');

  tableBody.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr><th>Date</th><th>Activity Summary</th><th>Status</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function setupEventListeners() {
  const searchInput = document.getElementById('dashboardSearch');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase().trim();
      document.querySelectorAll('#recentActivityBody tbody tr, #dashAppointmentsTable tbody tr, #dashRequestsTable tbody tr').forEach((tr) => {
        tr.style.display = tr.textContent.toLowerCase().includes(q) ? '' : 'none';
      });
    });
  }
}

function setupProfileUpdateForm() {
  const form = document.getElementById('dashProfileForm');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('dashSaveProfBtn');
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
      const updated = await window.OBMS_API.updateUserProfile({
        name: document.getElementById('dashProfName').value.trim(),
        phone: document.getElementById('dashProfPhone').value.trim()
      });
      const current = window.OBMS_AUTH.getCurrentUser();
      if (current && updated) {
        window.OBMS_AUTH.setCurrentUser({ ...current, name: updated.name, phone: updated.phone });
      }
      window.OBMS_UI.closeModal('profileModal');
      window.OBMS_UI.showToast('Profile updated.', 'success');
      await loadDashboardData();
    } catch (err) {
      window.OBMS_UI.showToast(err.message || 'Failed to update profile', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Profile';
    }
  });
}

async function openDashRequestCoordModal(reqId) {
  const body = document.getElementById('dashRequestDetailBody');
  if (!body) return;
  window.OBMS_UI.UIState.renderLoading(body, 'Loading request status and coordination messages...');
  window.OBMS_UI.openModal('dashRequestDetailModal');

  try {
    const details = await window.OBMS_API.getBloodRequestDetails(reqId);
    const req = details.request;
    const avail = details.inventoryAvailability || {};
    const messages = details.messages || [];
    const esc = window.OBMS_UI.escapeHtml;
    const st = String(req.requestStatus || req.status || 'PENDING').toUpperCase();
    const coord = String(req.coordinationStatus || st).replace(/_/g, ' ');
    const isRejected = st === 'REJECTED' || st === 'CANCELLED';

    const threadHtml = messages.length
      ? messages.map((m) => `
          <div class="request-thread-item ${['ADMIN', 'STAFF', 'BLOOD_BANK'].includes(m.senderRole) ? 'is-staff-note' : ''}">
            <div class="d-flex justify-content-between small mb-1">
              <strong>${esc(m.senderName)} <span class="badge bg-light text-dark border ms-1">${esc(m.senderRole)}</span></strong>
              <span class="text-muted">${esc(m.createdAt ? String(m.createdAt).replace('T', ' ').slice(0, 16) + ' UTC' : '')}</span>
            </div>
            <div class="small text-dark">${esc(m.body)}</div>
          </div>
        `).join('')
      : '<p class="text-muted small mb-0">No coordination responses from the blood bank yet.</p>';

    const altsHtml = (avail.alternativesFromVerifiedBanks || []).length
      ? avail.alternativesFromVerifiedBanks.slice(0, 4).map((b) =>
          `<div class="small border-top pt-1 mt-1"><strong>${esc(b.name)}</strong> (${esc(b.city)}): <strong>${esc(b.availableUnits)} units</strong> &middot; ${esc(b.phone || 'Directory contact')}</div>`
        ).join('')
      : '';

    body.innerHTML = `
      <div style="background:var(--bg-body);padding:1rem;border-radius:var(--radius-sm);font-size:0.9rem;" class="mb-3">
        <div class="mb-3">
          <div class="small fw-semibold text-muted mb-1">Requisition Timeline (${esc(coord)})</div>
          <div class="obms-timeline">
            <span class="obms-timeline-step reached">1. Requested</span>
            <span class="obms-timeline-step ${req.acknowledgedAt || coord !== 'SUBMITTED' ? 'reached' : ''}">2. Reviewed</span>
            <span class="obms-timeline-step ${isRejected ? 'rejected' : ['APPROVED', 'FULFILLED'].includes(st) ? 'completed' : ''}">${isRejected ? `3. ${esc(st)}` : '3. Approved'}</span>
            ${isRejected ? '' : `<span class="obms-timeline-step ${st === 'FULFILLED' ? 'completed' : ''}">4. Fulfilled</span>`}
          </div>
        </div>
        <p class="mb-1"><strong>Request ID:</strong> <span class="font-monospace small">${esc(req.id)}</span></p>
        <p class="mb-1"><strong>Blood Group &amp; Component:</strong> ${esc(req.bloodGroup)} (${esc(req.componentType)}) &middot; ${esc(req.requiredQuantity || 1)} unit(s)</p>
        <p class="mb-1"><strong>Hospital:</strong> ${esc(req.hospital || '—')} (${esc(req.location || '—')})</p>
        <p class="mb-1"><strong>Assigned Blood Bank:</strong> ${esc(details.facilityContact?.name || req.bloodBankName || 'Open Coordination')}${details.facilityContact?.phone ? ` &middot; ${esc(details.facilityContact.phone)}` : ''}</p>
        <p class="mb-1"><strong>Status:</strong> ${window.OBMS_UI.renderStatusBadge(st)}</p>
        ${req.rejectionReason ? `<p class="mb-1 text-danger"><strong>Rejection Note:</strong> ${esc(req.rejectionReason)}</p>` : ''}
        ${altsHtml ? `<div class="mt-2 p-2 rounded border bg-white"><div class="small fw-bold">Verified Availability Alternatives:</div>${altsHtml}</div>` : ''}
      </div>

      <h4 class="h6 fw-bold mb-2">Coordination Messages</h4>
      <div class="request-thread-list mb-2">${threadHtml}</div>
      <form id="dashReqMsgForm" class="d-flex gap-2 mt-2">
        <input type="text" id="dashReqMsgInput" class="form-control form-control-sm" placeholder="Reply to blood bank coordinator..." required maxlength="1000">
        <button type="submit" class="btn-blood-primary btn-sm text-nowrap">Send</button>
      </form>
    `;

    document.getElementById('dashReqMsgForm')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const input = document.getElementById('dashReqMsgInput');
      const message = input?.value.trim();
      if (!message) return;
      try {
        await window.OBMS_API.postBloodRequestMessage(req.id, { message, messageType: 'COMMENT' });
        await openDashRequestCoordModal(req.id);
      } catch (err) {
        window.OBMS_UI.showToast(err.message || 'Failed to send message.', 'error');
      }
    });
  } catch (err) {
    window.OBMS_UI.UIState.renderError(body, 'Unable to Load Details', err.message || 'Could not load request details.');
  }
}

async function loadPendingOrgInvitations() {
  const banner = document.getElementById('dashInvitationsBanner');
  const listEl = document.getElementById('dashInvitationsList');
  if (!banner || !listEl || typeof window.OBMS_API.getMyInvitations !== 'function') return;

  try {
    const res = await window.OBMS_API.getMyInvitations();
    const invites = Array.isArray(res) ? res : (res?.data || []);
    if (!invites.length) {
      banner.classList.add('d-none');
      return;
    }

    const esc = window.OBMS_UI.escapeHtml;
    banner.classList.remove('d-none');
    listEl.innerHTML = invites.map((inv) => `
      <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 py-2 border-bottom">
        <div>
          <div class="fw-bold text-dark">${esc(inv.organizationName)} <span class="badge bg-light text-dark border ms-1">${esc(inv.role)}</span></div>
          <div class="small text-muted">Organization Type: ${esc(String(inv.organizationType).replace(/_/g, ' '))} &middot; Expires: ${esc(inv.expiresAt ? String(inv.expiresAt).slice(0, 10) : 'Soon')}</div>
        </div>
        <button type="button" class="btn-blood-primary btn-sm dash-accept-invite-btn" data-invite-id="${esc(inv.id)}">
          <i class="fa-solid fa-check"></i> Accept &amp; Join
        </button>
      </div>
    `).join('');

    listEl.querySelectorAll('.dash-accept-invite-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const inviteId = btn.getAttribute('data-invite-id');
        btn.disabled = true;
        try {
          const accepted = await window.OBMS_API.acceptOrganizationInvitation({ inviteId });
          const refreshedProfile = await window.OBMS_API.getProfile().catch(() => null);
          const u = refreshedProfile?.user || refreshedProfile;
          if (u) {
            window.OBMS_AUTH.setCurrentUser(u);
          }
          window.OBMS_UI.showToast(`Joined ${accepted.organizationName || 'organization'}! Opening your workspace...`, 'success');
          window.OBMS_AUTH.redirectByRole(accepted.role || u?.role);
        } catch (err) {
          window.OBMS_UI.showToast(err.message || 'Could not accept invitation.', 'error');
          btn.disabled = false;
        }
      });
    });
  } catch (_) {
    banner.classList.add('d-none');
  }
}
