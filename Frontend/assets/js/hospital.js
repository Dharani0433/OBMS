/**
 * OBMS 3.3 - Hospital Organization Portal Controller
 */

let hospUser = null;
let hospOrg = null;
let hospRequests = [];
let hospBanks = [];
let hospInventory = [];
let hospLoadErrors = { requests: null, banks: null, inventory: null };
let activeHospView = 'overview';

const HOSP_VIEW_TITLES = {
  overview: ['Hospital Coordination Portal', 'Track requisitions, verified stock, and blood bank coordination'],
  requisitions: ['Hospital Blood Requisitions', 'Submit, message, confirm receipt, and monitor status updates'],
  availability: ['Regional Cleared Blood Stock', 'Read-only screening-cleared units across verified facilities'],
  banks: ['Verified Blood Banks', 'Search accredited blood centres and verified contact details'],
  reports: ['Hospital Reports & Receipt History', 'Organization-scoped requisitions, receipts, and CSV export'],
  organization: ['Organization Profile & Team', 'Manage permitted contact details and staff invitations'],
  notifications: ['Operational Notifications', 'Real-time updates on requests and organization status']
};

document.addEventListener('DOMContentLoaded', async () => {
  if (!window.OBMS_AUTH.requireAuth(['HOSPITAL', 'ADMIN'])) return;
  hospUser = window.OBMS_AUTH.getCurrentUser();

  const nameEl = document.getElementById('hospWelcomeName');
  if (nameEl && hospUser?.name) {
    nameEl.textContent = String(hospUser.name).trim();
  }

  const today = new Date().toISOString().split('T')[0];
  const reqDateEl = document.getElementById('hReqDate');
  if (reqDateEl && !reqDateEl.value) reqDateEl.value = today;

  bindHospEvents();
  await loadHospitalWorkspace();
});

function bindHospEvents() {
  document.querySelectorAll('[data-hosp-view-target]').forEach((link) => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      switchHospView(link.getAttribute('data-hosp-view-target') || 'overview');
    });
  });

  document.getElementById('hospRefreshBtn')?.addEventListener('click', loadHospitalWorkspace);
  document.getElementById('hospReqStatusFilter')?.addEventListener('change', renderHospRequisitionsTable);
  document.getElementById('hospInvGroupFilter')?.addEventListener('change', renderHospInventoryTable);
  document.getElementById('hospBankSearch')?.addEventListener('input', renderHospBanksTable);
  document.getElementById('hospCreateReqForm')?.addEventListener('submit', handleCreateHospitalRequisition);
  document.getElementById('hospOrgProfileForm')?.addEventListener('submit', handleSaveOrgProfile);
  document.getElementById('hospInviteForm')?.addEventListener('submit', handleSendOrgInvite);
  document.getElementById('hospReceiptForm')?.addEventListener('submit', handleSubmitHospReceipt);
  document.getElementById('hospReloadReportBtn')?.addEventListener('click', loadHospitalReports);
  document.getElementById('hospExportCsvBtn')?.addEventListener('click', exportHospitalReportCsv);
  document.getElementById('hospMarkAllReadBtn')?.addEventListener('click', async () => {
    await window.OBMS_API.markAllNotificationsRead().catch(() => {});
    if (window.OBMS_UI?.initNotificationWidgets) await window.OBMS_UI.initNotificationWidgets({ force: true });
    window.OBMS_UI.showToast('All notifications marked read.', 'success');
  });
  document.getElementById('hospToggleDeactivateBtn')?.addEventListener('click', () => {
    document.getElementById('hospDeactivatePanel')?.classList.toggle('d-none');
  });
  document.getElementById('hospConfirmDeactivateBtn')?.addEventListener('click', async () => {
    try {
      await window.OBMS_API.deactivateAccount(document.getElementById('hospDeactivatePwd')?.value || '');
      await window.OBMS_AUTH.logout();
    } catch (err) {
      window.OBMS_UI.showToast(err.message || 'Account deactivation failed.', 'error');
    }
  });
}

window.switchHospView = function (view) {
  activeHospView = HOSP_VIEW_TITLES[view] ? view : 'overview';
  document.querySelectorAll('.hosp-view').forEach((sec) => {
    sec.classList.toggle('d-none', sec.getAttribute('data-hosp-view') !== activeHospView);
  });
  document.querySelectorAll('[data-hosp-view-target]').forEach((link) => {
    link.classList.toggle('active', link.getAttribute('data-hosp-view-target') === activeHospView);
  });
  const [title, sub] = HOSP_VIEW_TITLES[activeHospView];
  document.getElementById('hospViewTitle').textContent = title;
  document.getElementById('hospOrgSubtitle').textContent = hospOrg ? `${hospOrg.name} • ${sub}` : sub;
};

async function loadHospitalWorkspace() {
  const isAdmin = String(hospUser?.role || '').toUpperCase() === 'ADMIN';
  const reqOrgParam = isAdmin ? (new URLSearchParams(window.location.search).get('orgId') || '') : '';
  const targetOrgId = isAdmin ? reqOrgParam : (hospUser?.organizationId || '');

  const [reqsRes, banksRes, invRes, orgsRes] = await Promise.allSettled([
    window.OBMS_API.getBloodRequests({ limit: 100 }),
    window.OBMS_API.getBloodBanks({ verifiedOnly: 'true', limit: 200 }),
    window.OBMS_API.getBloodInventory({ limit: 300 }),
    isAdmin ? window.OBMS_API.getOrganizations({ organizationType: 'HOSPITAL' }) : window.OBMS_API.getMyOrganizations()
  ]);

  hospLoadErrors = {
    requests: reqsRes.status === 'rejected' ? (reqsRes.reason?.message || 'Unable to load hospital requisitions.') : null,
    banks: banksRes.status === 'rejected' ? (banksRes.reason?.message || 'Unable to load verified blood banks.') : null,
    inventory: invRes.status === 'rejected' ? (invRes.reason?.message || 'Unable to load regional blood stock.') : null
  };

  const rawReqs = reqsRes.status === 'fulfilled' && Array.isArray(reqsRes.value) ? reqsRes.value : [];
  hospBanks = banksRes.status === 'fulfilled' && Array.isArray(banksRes.value) ? banksRes.value : [];
  hospInventory = invRes.status === 'fulfilled' && Array.isArray(invRes.value) ? invRes.value : [];
  const orgList = orgsRes.status === 'fulfilled' && Array.isArray(orgsRes.value) ? orgsRes.value : [];

  if (isAdmin) {
    hospOrg = targetOrgId ? (orgList.find((o) => o.id === targetOrgId) || null) : null;
    hospRequests = targetOrgId ? rawReqs.filter((r) => String(r.requesterOrgId || '') === String(targetOrgId)) : rawReqs;
  } else {
    hospOrg = orgList.find((o) => o.id === hospUser?.organizationId) || orgList[0] || null;
    hospRequests = rawReqs;
  }

  const orgName = isAdmin
    ? (hospOrg ? `${hospOrg.name} (ADMIN Inspection)` : 'All Verified Hospitals (ADMIN Oversight)')
    : (hospOrg?.name || hospUser?.organizationName || 'Hospital Organization');
  document.getElementById('hospOrgPill').textContent = orgName;
  document.getElementById('hospOrgSubtitle').textContent = orgName;
  const verifyBadge = document.getElementById('hospVerifyBadge');
  const alertBanner = document.getElementById('hospAlertBanner');
  const alertText = document.getElementById('hospAlertBannerText');

  if (isAdmin) {
    if (alertBanner && alertText) {
      alertBanner.className = 'alert alert-light border mb-4';
      alertText.innerHTML = '<strong>Administrator Oversight Mode (Role: ADMIN):</strong> Inspecting Hospital requisitions and coordination under ADMIN permissions &mdash; no fake hospital identity assigned.';
    }
    if (verifyBadge) {
      verifyBadge.className = 'dash-meta-pill blood';
      verifyBadge.innerHTML = '<i class="fa-solid fa-shield-halved"></i> ADMIN Oversight';
    }
  } else if (hospUser?.isVerified === false) {
    alertBanner?.classList.remove('d-none');
    if (alertText) alertText.textContent = 'Hospital organization verification is pending or suspended. Requisition submission and write operations are restricted until verified by an administrator.';
    if (verifyBadge) {
      verifyBadge.className = 'dash-meta-pill';
      verifyBadge.innerHTML = '<i class="fa-solid fa-clock"></i> Verification Pending';
    }
  } else {
    alertBanner?.classList.add('d-none');
  }

  const hNameInput = document.getElementById('hReqHospital');
  const hLocInput = document.getElementById('hReqLocation');
  if (!isAdmin && hNameInput && !hNameInput.value) hNameInput.value = orgName;
  if (!isAdmin && hLocInput && !hLocInput.value && hospOrg?.city) hLocInput.value = hospOrg.city;

  const esc = window.OBMS_UI.escapeHtml;
  const bankSel = document.getElementById('hReqBankId');
  if (bankSel) {
    bankSel.innerHTML = hospBanks.length
      ? '<option value="">Open Coordination (Any Verified Bank)</option>' +
        hospBanks.map((b) => `<option value="${esc(b.id)}">${esc(b.name)} (${esc(b.city || '')})</option>`).join('')
      : '<option value="">No verified facilities available (Open Coordination only)</option>';
  }

  // Metrics
  const activeCount = hospRequests.filter((r) => ['PENDING', 'APPROVED'].includes(String(r.requestStatus || r.status || '').toUpperCase())).length;
  const approvedCount = hospRequests.filter((r) => String(r.requestStatus || r.status || '').toUpperCase() === 'APPROVED').length;
  const fulfilledCount = hospRequests.filter((r) => String(r.requestStatus || r.status || '').toUpperCase() === 'FULFILLED').length;
  const clearedTotal = hospInventory.reduce((s, item) => s + (Number(item.availableUnits ?? item.quantity) || 0), 0);

  document.getElementById('hospStatActiveReqs').textContent = activeCount;
  document.getElementById('hospStatApprovedReqs').textContent = approvedCount;
  document.getElementById('hospStatFulfilledReqs').textContent = fulfilledCount;
  document.getElementById('hospStatClearedUnits').textContent = clearedTotal;

  renderHospRequisitionsTable();
  renderHospInventoryTable();
  renderHospBanksTable();
  await populateOrganizationPanel(orgList);
  loadHospitalReports();

  if (window.OBMS_UI?.initNotificationWidgets) {
    window.OBMS_UI.initNotificationWidgets();
  }
}

function renderHospRequisitionsTable() {
  const esc = window.OBMS_UI.escapeHtml;
  const filter = document.getElementById('hospReqStatusFilter')?.value || '';
  const list = filter
    ? hospRequests.filter((r) => String(r.requestStatus || r.status || '').toUpperCase() === filter)
    : hospRequests;

  const renderTo = (el, subset, emptyTitle) => {
    if (!el) return;
    if (hospLoadErrors.requests) {
      window.OBMS_UI.UIState.renderError(el, 'Network or Server Error', hospLoadErrors.requests, loadHospitalWorkspace);
      return;
    }
    if (!subset.length) {
      const desc = hospRequests.length
        ? 'No hospital requisitions match the selected status filter.'
        : 'Submit a blood requisition to coordinate with verified blood banks.';
      window.OBMS_UI.UIState.renderEmpty(el, hospRequests.length ? 'No Matching Search Results' : emptyTitle, desc);
      return;
    }
    const rows = subset.map((r) => {
      const st = String(r.requestStatus || r.status || 'PENDING').toUpperCase();
      const coord = String(r.coordinationStatus || st).replace(/_/g, ' ');
      const canCancel = st === 'PENDING';
      return `
        <tr>
          <td class="font-monospace small">${esc(r.id.slice(0, 12))}</td>
          <td class="text-nowrap">${window.OBMS_UI.renderBloodBadge(r.bloodGroup)} <span class="ms-1 fw-bold">${esc(r.requiredQuantity || r.units || 1)} u</span></td>
          <td class="small">${esc(r.componentType || 'Whole Blood')}</td>
          <td class="small">${esc(r.bloodBankName || r.bloodBankId || 'Open Coordination')}</td>
          <td class="text-nowrap">${window.OBMS_UI.renderUrgencyBadge(r.urgency)}</td>
          <td class="text-nowrap">${window.OBMS_UI.renderStatusBadge(st)}<div class="small text-muted">${esc(coord)}</div></td>
          <td class="text-end text-nowrap">
            <div class="d-inline-flex gap-1">
              <button type="button" class="btn btn-table-action btn-outline-primary" onclick="openHospitalRequestCoord('${esc(r.id)}')">Details &amp; Coordinate</button>
              ${canCancel ? `<button type="button" class="btn btn-table-action btn-outline-danger" onclick="cancelHospitalRequisition('${esc(r.id)}')">Cancel</button>` : ''}
            </div>
          </td>
        </tr>
      `;
    }).join('');
    el.innerHTML = `
      <div class="table-responsive">
        <table class="obms-table obms-table-compact">
          <thead>
            <tr>
              <th>Ref ID</th>
              <th>Group &amp; Qty</th>
              <th>Component</th>
              <th>Assigned Bank</th>
              <th>Urgency</th>
              <th>Status / Coordination</th>
              <th class="text-end">Actions</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  };

  renderTo(document.getElementById('hospOverviewReqsTable'), hospRequests.slice(0, 5), 'No Hospital Requisitions Yet');
  renderTo(document.getElementById('hospRequisitionsTable'), list, 'No Matching Requisitions');
}

function renderHospInventoryTable() {
  const container = document.getElementById('hospInventoryTable');
  if (!container) return;
  if (hospLoadErrors.inventory) {
    window.OBMS_UI.UIState.renderError(container, 'Network or Server Error', hospLoadErrors.inventory, loadHospitalWorkspace);
    return;
  }
  const esc = window.OBMS_UI.escapeHtml;
  const group = document.getElementById('hospInvGroupFilter')?.value || '';
  const list = hospInventory.filter((i) => !group || String(i.bloodGroup || '').toUpperCase() === group);

  if (!list.length) {
    if (!hospInventory.length) {
      window.OBMS_UI.UIState.renderEmpty(container, 'Insufficient Eligible Stock', 'No verified blood banks currently report screening-cleared available stock.');
    } else {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Matching Search Results', 'No cleared units match the selected blood group filter.');
    }
    return;
  }

  const rows = list.map((item) => `
    <tr>
      <td>${window.OBMS_UI.renderBloodBadge(item.bloodGroup)}</td>
      <td class="small">${esc(item.componentType || item.component || 'Whole Blood')}</td>
      <td class="fw-semibold">${esc(item.blood_bank_name || item.bloodBankName || item.bloodBankId)}</td>
      <td class="fw-bold">${esc(item.availableUnits ?? item.quantity ?? 0)} units</td>
      <td class="small text-muted">${esc(item.expiryDate ? String(item.expiryDate).slice(0, 10) : '—')}</td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
        <thead><tr><th>Group</th><th>Component</th><th>Verified Blood Bank</th><th>Cleared Units</th><th>Expiry</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderHospBanksTable() {
  const container = document.getElementById('hospBanksTable');
  if (!container) return;
  if (hospLoadErrors.banks) {
    window.OBMS_UI.UIState.renderError(container, 'Network or Server Error', hospLoadErrors.banks, loadHospitalWorkspace);
    return;
  }
  const esc = window.OBMS_UI.escapeHtml;
  const q = document.getElementById('hospBankSearch')?.value.trim().toLowerCase() || '';
  const list = hospBanks.filter((b) => !q || String(b.name || '').toLowerCase().includes(q) || String(b.city || '').toLowerCase().includes(q));

  if (!list.length) {
    if (!hospBanks.length) {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Verified Facilities Available', 'No verified operational blood banks are registered at this time.');
    } else {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Matching Search Results', 'Try adjusting your city or facility name search.');
    }
    return;
  }

  const rows = list.map((b) => `
    <tr>
      <td><div class="fw-semibold">${esc(b.name)}</div><div class="small text-muted">${esc(b.formattedAddress || b.city)}</div></td>
      <td class="small">${esc(b.contactNumber || b.phone || '—')}<div class="text-muted">${esc(b.email || '')}</div></td>
      <td class="fw-bold">${esc(b.availableUnits ?? 0)} units</td>
      <td class="text-nowrap">${window.OBMS_UI.renderStatusBadge(b.operatingStatus || 'OPEN')}</td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
        <thead><tr><th>Verified Centre</th><th>Contact</th><th>Cleared Stock</th><th>Status</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

async function populateOrganizationPanel(orgList = []) {
  const multiBox = document.getElementById('hospMultiOrgBox');
  const activeOrgs = Array.isArray(orgList)
    ? orgList.filter((o) => o.status === 'VERIFIED' && o.myMembership && o.myMembership.status === 'ACTIVE')
    : [];
  if (multiBox) {
    if (activeOrgs.length > 1) {
      const esc = window.OBMS_UI.escapeHtml;
      multiBox.classList.remove('d-none');
      multiBox.innerHTML = `<div class="d-flex justify-content-between align-items-center flex-wrap gap-2">
        <span class="small fw-semibold">Active Organization Context:</span>
        <select id="hospOrgSwitchSelect" class="form-select form-select-sm" style="width:auto;" aria-label="Switch organization workspace">
          ${activeOrgs.map((o) => `<option value="${esc(o.id)}" ${o.isCurrentActive ? 'selected' : ''}>${esc(o.name)} (${esc(o.organizationType)})</option>`).join('')}
        </select>
      </div>`;
      document.getElementById('hospOrgSwitchSelect')?.addEventListener('change', async (e) => {
        try {
          const sw = await window.OBMS_API.switchActiveOrganization(e.target.value);
          const refreshed = await window.OBMS_API.getProfile().catch(() => null);
          const u = refreshed?.user || refreshed;
          if (u) window.OBMS_AUTH.setCurrentUser(u);
          window.OBMS_AUTH.redirectByRole(sw.role || u?.role);
        } catch (err) {
          window.OBMS_UI.showToast(err.message || 'Unable to switch organization.', 'error');
        }
      });
    } else {
      multiBox.classList.add('d-none');
    }
  }

  if (!hospOrg) {
    document.getElementById('hospTeamContainer').innerHTML = '<p class="text-muted small mb-0">No linked hospital organization record found.</p>';
    return;
  }

  const isManager =
    String(hospUser?.role || '').toUpperCase() === 'ADMIN' ||
    !hospOrg.myMembership ||
    String(hospOrg.myMembership.memberRole || '').toUpperCase() === 'ORG_MANAGER';
  const inviteForm = document.getElementById('hospInviteForm');
  const saveOrgBtn = document.getElementById('hospSaveOrgBtn');
  if (inviteForm) inviteForm.classList.toggle('d-none', !isManager);
  if (saveOrgBtn) saveOrgBtn.classList.toggle('d-none', !isManager);

  document.getElementById('hospOrgNameInput').value = hospOrg.name || '';
  document.getElementById('hospOrgCityInput').value = hospOrg.city || '';
  document.getElementById('hospOrgPhoneInput').value = hospOrg.phone || '';
  document.getElementById('hospOrgEmailInput').value = hospOrg.officialEmail || '';
  document.getElementById('hospOrgHoursInput').value = hospOrg.operatingHours || '';

  try {
    const [membersRes, invitesRes] = await Promise.all([
      window.OBMS_API.getOrganizationMembers(hospOrg.id),
      isManager ? window.OBMS_API.getOrganizationInvitations(hospOrg.id).catch(() => []) : Promise.resolve([])
    ]);
    const members = Array.isArray(membersRes) ? membersRes : (membersRes?.data || []);
    const invites = Array.isArray(invitesRes) ? invitesRes : (invitesRes?.data || []);
    const esc = window.OBMS_UI.escapeHtml;
    const html = [
      ...(!isManager ? ['<div class="alert alert-light border small py-2 mb-2">Organization Manager privileges are required to edit hospital contact details or invite/revoke staff.</div>'] : []),
      ...members.map((m) => `
        <div class="d-flex justify-content-between align-items-center border rounded p-2 mb-2 bg-light">
          <div class="small"><strong>${esc(m.name || m.email)}</strong> (${esc(m.memberRole)}) <span class="text-muted">${esc(m.email)}</span></div>
          <div class="d-flex gap-1 align-items-center">
            ${window.OBMS_UI.renderStatusBadge(m.status)}
            ${isManager && m.status === 'ACTIVE' && String(m.userId) !== String(hospUser?.id) ? `<button type="button" class="btn btn-xs btn-outline-danger py-0 px-2" onclick="revokeHospMember('${esc(m.id)}')">Revoke Access</button>` : ''}
          </div>
        </div>
      `),
      ...invites.map((inv) => `
        <div class="d-flex justify-content-between align-items-center border rounded p-2 mb-2">
          <div class="small">Invite: <strong>${esc(inv.email)}</strong> (${esc(inv.role)})</div>
          <div class="d-flex gap-1 align-items-center">
            ${window.OBMS_UI.renderStatusBadge(inv.status)}
            ${inv.status === 'PENDING' || inv.status === 'EXPIRED' ? `<button type="button" class="btn btn-xs btn-outline-secondary py-0 px-2" onclick="resendHospInvite('${esc(inv.id)}')">Resend</button>` : ''}
            ${inv.status === 'PENDING' ? `<button type="button" class="btn btn-xs btn-outline-danger py-0 px-2" onclick="revokeHospInvite('${esc(inv.id)}')">Revoke</button>` : ''}
          </div>
        </div>
      `)
    ].join('');
    document.getElementById('hospTeamContainer').innerHTML = html || '<p class="text-muted small mb-0">No team members or invitations yet.</p>';
  } catch (err) {
    document.getElementById('hospTeamContainer').innerHTML = `<p class="text-muted small mb-0">${window.OBMS_UI.escapeHtml(err.message)}</p>`;
  }
}

async function handleCreateHospitalRequisition(e) {
  e.preventDefault();
  if (String(hospUser?.role || '').toUpperCase() === 'ADMIN') {
    window.OBMS_UI.showToast('Use an authorized HOSPITAL organization account to submit hospital requisitions; ADMIN oversight does not impersonate hospital staff.', 'error');
    return;
  }
  const btn = document.getElementById('hospReqSubmitBtn');
  btn.disabled = true;
  try {
    await window.OBMS_API.createBloodRequest({
      blood_group: document.getElementById('hReqGroup').value,
      component: document.getElementById('hReqComp').value,
      units_required: Number(document.getElementById('hReqUnits').value),
      urgency: document.getElementById('hReqUrgency').value,
      required_date: document.getElementById('hReqDate').value,
      hospital: document.getElementById('hReqHospital').value.trim(),
      location: document.getElementById('hReqLocation').value.trim(),
      bloodBankId: document.getElementById('hReqBankId').value || undefined,
      notes: document.getElementById('hReqNotes').value.trim()
    });
    window.OBMS_UI.closeModal('hospCreateReqModal');
    window.OBMS_UI.showToast('Hospital blood requisition submitted.', 'success');
    await loadHospitalWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to submit requisition.', 'error');
  } finally {
    btn.disabled = false;
  }
}

window.cancelHospitalRequisition = async function (reqId) {
  if (!window.confirm('Cancel this pending blood requisition?')) return;
  try {
    await window.OBMS_API.updateBloodRequest(reqId, { status: 'CANCELLED' });
    window.OBMS_UI.showToast('Requisition cancelled.', 'success');
    await loadHospitalWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Could not cancel requisition.', 'error');
  }
};

window.openHospitalRequestCoord = async function (reqId) {
  const body = document.getElementById('hospReqCoordBody');
  if (!body) return;
  window.OBMS_UI.UIState.renderLoading(body, 'Loading request coordination details...');
  window.OBMS_UI.openModal('hospReqCoordModal');

  try {
    const details = await window.OBMS_API.getBloodRequestDetails(reqId);
    const req = details.request;
    const avail = details.inventoryAvailability || {};
    const messages = details.messages || [];
    const esc = window.OBMS_UI.escapeHtml;
    const canConfirmReceipt = ['APPROVED', 'FULFILLED'].includes(String(req.requestStatus || '').toUpperCase()) && !req.hospitalReceiptConfirmedAt;

    const altsHtml = (avail.alternativesFromVerifiedBanks || []).length
      ? avail.alternativesFromVerifiedBanks.map((b) => `<div class="small border-bottom py-1"><strong>${esc(b.name)}</strong> (${esc(b.city)}): <strong>${esc(b.availableUnits)} units</strong> &middot; Phone: ${esc(b.phone || 'See directory')}</div>`).join('')
      : '<div class="small text-muted">No verified facilities currently report available units for this blood group and component.</div>';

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
      : '<p class="text-muted small mb-0">No coordination messages yet.</p>';

    body.innerHTML = `
      <div class="audit-modal-meta-grid">
        <div class="audit-modal-meta-card">
          <div class="small text-muted">Requisition Spec</div>
          <div class="fw-bold">${esc(req.bloodGroup)} &middot; ${esc(req.requiredQuantity)} unit(s) &middot; ${esc(req.componentType)}</div>
          <div class="small text-muted mt-1">Coordination: <strong>${esc(String(req.coordinationStatus || req.requestStatus).replace(/_/g, ' '))}</strong></div>
        </div>
        <div class="audit-modal-meta-card">
          <div class="small text-muted">Assigned Blood Bank Contact</div>
          <div class="fw-bold">${esc(details.facilityContact?.name || 'Pending / Open Assignment')}</div>
          <div class="small text-muted">${esc(details.facilityContact?.phone || 'See directory')} ${details.facilityContact?.email ? '&middot; ' + esc(details.facilityContact.email) : ''}</div>
        </div>
      </div>

      ${canConfirmReceipt ? `
        <div class="mb-3 p-3 rounded border" style="background:#ECFDF5;border-color:#A7F3D0;">
          <div class="d-flex justify-content-between align-items-center gap-2 flex-wrap">
            <div class="small text-success fw-semibold">Confirm hospital receipt after physical handover and cross-match clearance:</div>
            <button type="button" class="btn btn-sm btn-success" onclick="confirmHospReceiptAction('${esc(req.id)}')">Confirm Receipt</button>
          </div>
        </div>
      ` : (req.hospitalReceiptConfirmedAt ? `<div class="alert alert-success small py-2 mb-3"><i class="fa-solid fa-check-circle me-1"></i> Receipt confirmed at ${esc(String(req.hospitalReceiptConfirmedAt).slice(0, 16).replace('T', ' '))} UTC</div>` : '')}

      <div class="mb-3">
        <h4 class="h6 fw-bold mb-1">Verified Stock &amp; Referral Alternatives</h4>
        <div class="border rounded p-2 bg-light">${altsHtml}</div>
      </div>

      <div class="mb-3">
        <h4 class="h6 fw-bold mb-2">Request Coordination Messages</h4>
        <div class="request-thread-list mb-2">${threadHtml}</div>
        <form id="hospThreadForm" class="d-flex gap-2 mt-2">
          <input type="text" id="hospThreadMsgInput" class="form-control form-control-sm" placeholder="Send collection timing or coordination note to blood bank..." required maxlength="1000">
          <button type="submit" class="btn-blood-primary btn-sm text-nowrap">Send</button>
        </form>
      </div>
    `;

    document.getElementById('hospThreadForm')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const input = document.getElementById('hospThreadMsgInput');
      const txt = input?.value.trim();
      if (!txt) return;
      try {
        await window.OBMS_API.postBloodRequestMessage(req.id, { message: txt, messageType: 'COLLECTION_COORDINATION' });
        await openHospitalRequestCoord(req.id);
      } catch (err) {
        window.OBMS_UI.showToast(err.message || 'Failed to send message.', 'error');
      }
    });
  } catch (err) {
    window.OBMS_UI.UIState.renderError(body, 'Could Not Load Details', err.message || 'Unable to load coordination details.');
  }
};

window.confirmHospReceiptAction = function (reqId) {
  const req = hospRequests.find((r) => String(r.id) === String(reqId));
  document.getElementById('hospReceiptReqId').value = reqId;
  document.getElementById('hospReceiptQty').value = req ? (req.requiredQuantity || 1) : 1;
  document.getElementById('hospReceiptDiscrepancy').value = '';
  window.OBMS_UI.openModal('hospReceiptModal');
};

async function handleSubmitHospReceipt(e) {
  e.preventDefault();
  const reqId = document.getElementById('hospReceiptReqId').value;
  const receivedQuantity = Number(document.getElementById('hospReceiptQty').value || 1);
  const note = document.getElementById('hospReceiptNote').value.trim();
  const discrepancyNote = document.getElementById('hospReceiptDiscrepancy').value.trim();
  const btn = document.getElementById('hospReceiptSubmitBtn');
  btn.disabled = true;
  try {
    await window.OBMS_API.confirmHospitalReceipt(reqId, { receivedQuantity, note, discrepancyNote });
    window.OBMS_UI.closeModal('hospReceiptModal');
    window.OBMS_UI.showToast('Physical receipt confirmation recorded.', 'success');
    await loadHospitalWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to confirm receipt.', 'error');
  } finally {
    btn.disabled = false;
  }
}

let cachedHospReport = null;
async function loadHospitalReports() {
  const body = document.getElementById('hospReportsBody');
  if (!body || !hospOrg || typeof window.OBMS_API.getOrganizationReports !== 'function') return;
  try {
    const rep = await window.OBMS_API.getOrganizationReports(hospOrg.id);
    cachedHospReport = rep;
    const sum = rep.requisitionsSummary || {};
    const esc = window.OBMS_UI.escapeHtml;
    const rows = (rep.recentRequests || []).map((r) => `
      <tr>
        <td class="font-monospace small">${esc(r.id)}</td>
        <td>${window.OBMS_UI.renderBloodBadge(r.bloodGroup)}</td>
        <td>${esc(r.componentType)}</td>
        <td>${esc(r.requiredQuantity)}</td>
        <td>${window.OBMS_UI.renderStatusBadge(r.requestStatus)}</td>
        <td>${r.receiptConfirmed ? '<span class="badge bg-success-subtle text-success border">Confirmed</span>' : '<span class="text-muted small">Pending</span>'}</td>
      </tr>
    `).join('');
    body.innerHTML = `
      <div class="row g-3 mb-3">
        <div class="col-md-3"><div class="p-3 border rounded bg-light"><div class="small text-muted">Total Requisitions</div><div class="fs-4 fw-bold">${esc(sum.total || 0)}</div></div></div>
        <div class="col-md-3"><div class="p-3 border rounded bg-light"><div class="small text-muted">Units Requested</div><div class="fs-4 fw-bold">${esc(sum.totalUnitsRequested || 0)}</div></div></div>
        <div class="col-md-3"><div class="p-3 border rounded bg-light"><div class="small text-muted">Fulfilled</div><div class="fs-4 fw-bold text-success">${esc(sum.byStatus?.FULFILLED || 0)}</div></div></div>
        <div class="col-md-3"><div class="p-3 border rounded bg-light"><div class="small text-muted">Receipts Confirmed</div><div class="fs-4 fw-bold">${esc(sum.receiptsConfirmed || 0)}</div></div></div>
      </div>
      ${rows ? `<div class="table-responsive"><table class="obms-table"><thead><tr><th>Request ID</th><th>Group</th><th>Component</th><th>Units</th><th>Status</th><th>Receipt</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="text-muted small mb-0">No requisition records yet.</p>'}
    `;
  } catch (err) {
    window.OBMS_UI.UIState.renderError(body, 'Unable to load reports', err.message || 'Could not load organization report.');
  }
}

function exportHospitalReportCsv() {
  const list = cachedHospReport?.recentRequests || hospRequests || [];
  if (!list.length) {
    window.OBMS_UI.showToast('No requisitions to export.', 'info');
    return;
  }
  const csvSafe = (val) => {
    const s = String(val ?? '');
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const header = ['RequestID', 'BloodGroup', 'Component', 'Quantity', 'Status', 'ReceiptConfirmed', 'RequestedAt'];
  const lines = [header.join(','), ...list.map((r) => [csvSafe(r.id), csvSafe(r.bloodGroup), csvSafe(r.componentType), csvSafe(r.requiredQuantity), csvSafe(r.requestStatus || r.status), csvSafe(Boolean(r.receiptConfirmed || r.hospitalReceiptConfirmedAt)), csvSafe(r.requestedAt || '')].join(','))];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `obms-hospital-report-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

window.resendHospInvite = async function (inviteId) {
  if (!hospOrg) return;
  try {
    const res = await window.OBMS_API.resendOrganizationInvitation(hospOrg.id, inviteId);
    const alertBox = document.getElementById('hospInviteCreatedAlert');
    if (alertBox) {
      alertBox.classList.remove('d-none');
      alertBox.innerHTML = `Invitation reissued for <strong>${window.OBMS_UI.escapeHtml(res.email)}</strong>. One-time code: <code class="fw-bold">${window.OBMS_UI.escapeHtml(res.inviteCode)}</code>`;
    }
    await populateOrganizationPanel();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to resend invitation.', 'error');
  }
};

async function handleSaveOrgProfile(e) {
  e.preventDefault();
  if (!hospOrg) return;
  const btn = document.getElementById('hospSaveOrgBtn');
  btn.disabled = true;
  try {
    await window.OBMS_API.updateOrganizationProfile(hospOrg.id, {
      city: document.getElementById('hospOrgCityInput').value.trim(),
      phone: document.getElementById('hospOrgPhoneInput').value.trim(),
      officialEmail: document.getElementById('hospOrgEmailInput').value.trim(),
      operatingHours: document.getElementById('hospOrgHoursInput').value.trim()
    });
    window.OBMS_UI.showToast('Hospital organization profile updated.', 'success');
    await loadHospitalWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Update failed.', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function handleSendOrgInvite(e) {
  e.preventDefault();
  if (!hospOrg) return;
  const btn = document.getElementById('hospInviteBtn');
  btn.disabled = true;
  try {
    const res = await window.OBMS_API.createOrganizationInvitation(hospOrg.id, {
      email: document.getElementById('hospInviteEmail').value.trim(),
      role: 'HOSPITAL'
    });
    const alertBox = document.getElementById('hospInviteCreatedAlert');
    if (alertBox) {
      alertBox.classList.remove('d-none');
      alertBox.innerHTML = `Invitation created for <strong>${window.OBMS_UI.escapeHtml(res.email)}</strong>. In-app invite ready (share one-time code if needed: <code class="fw-bold">${window.OBMS_UI.escapeHtml(res.inviteCode)}</code>).`;
    }
    document.getElementById('hospInviteForm').reset();
    await populateOrganizationPanel();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Invitation failed.', 'error');
  } finally {
    btn.disabled = false;
  }
}

window.revokeHospInvite = async function (inviteId) {
  if (!hospOrg) return;
  try {
    await window.OBMS_API.revokeOrganizationInvitation(hospOrg.id, inviteId);
    window.OBMS_UI.showToast('Invitation revoked.', 'success');
    await populateOrganizationPanel();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to revoke invitation.', 'error');
  }
};

window.revokeHospMember = async function (memberId) {
  if (!hospOrg) return;
  if (!window.confirm('Revoke this staff member\'s hospital organization access immediately?')) return;
  try {
    await window.OBMS_API.revokeOrganizationMember(hospOrg.id, memberId);
    window.OBMS_UI.showToast('Staff member access revoked.', 'success');
    await populateOrganizationPanel();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to revoke member access.', 'error');
  }
};
