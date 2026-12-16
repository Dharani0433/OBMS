/**
 * OBMS - Blood Bank & Staff Portal Logic
 * Manages facility appointments, donation recording, quarantine inventory release, and request fulfillment.
 */

let staffUser = null;
let allBanks = [];
let selectedBankId = '';
let staffAppointments = [];
let staffDonations = [];
let staffInventory = [];
let staffRequests = [];

document.addEventListener('DOMContentLoaded', async () => {
  if (!window.OBMS_AUTH.requireAuth(['STAFF', 'BLOOD_BANK', 'ADMIN'])) return;
  staffUser = window.OBMS_AUTH.getCurrentUser();

  bindStaffListeners();
  await initStaffContext();
  await loadStaffWorkspace();
});

function bindStaffListeners() {
  const bankSel = document.getElementById('staffBankSelector');
  if (bankSel) {
    bankSel.addEventListener('change', async () => {
      selectedBankId = bankSel.value;
      syncModalBankDefaults();
      await loadStaffWorkspace();
    });
  }

  document.getElementById('staffRefreshBtn')?.addEventListener('click', loadStaffWorkspace);
  document.querySelectorAll('[data-staff-view-target]').forEach((link) => {
    link.addEventListener('click', (ev) => {
      ev.preventDefault();
      const target = link.getAttribute('data-staff-view-target') || 'all';
      document.querySelectorAll('[data-staff-view-target]').forEach((el) => {
        el.classList.toggle('active', el === link);
      });
      document.querySelectorAll('[data-staff-view]').forEach((sec) => {
        const view = sec.getAttribute('data-staff-view');
        sec.classList.toggle('d-none', target !== 'all' && view !== target);
      });
      document.querySelector('.dashboard-sidebar')?.classList.remove('show-mobile');
      document.querySelector('.sidebar-backdrop')?.classList.remove('show');
    });
  });
  document.getElementById('staffAppointmentStatusFilter')?.addEventListener('change', renderAppointmentsTable);
  document.getElementById('staffInventoryStatusFilter')?.addEventListener('change', renderInventoryTable);
  document.getElementById('staffRequestStatusFilter')?.addEventListener('change', renderRequestsTable);

  document.getElementById('recordDonationForm')?.addEventListener('submit', handleRecordDonation);
  document.getElementById('recDonStatus')?.addEventListener('change', (e) => {
    document.getElementById('recDonDeferralFields')?.classList.toggle('d-none', e.target.value !== 'DEFERRED');
  });
  document.getElementById('addInventoryForm')?.addEventListener('submit', handleAddInventory);
  document.getElementById('releaseInventoryForm')?.addEventListener('submit', handleReleaseInventory);
  document.getElementById('staffOrgProfileForm')?.addEventListener('submit', handleStaffSaveOrgProfile);
  document.getElementById('staffSlotConfigForm')?.addEventListener('submit', handleSaveStaffSlots);
  document.getElementById('staffInviteForm')?.addEventListener('submit', handleStaffSendInvite);
  document.getElementById('staffIssueForm')?.addEventListener('submit', handleSubmitStaffIssue);

  const today = new Date().toISOString().split('T')[0];
  const recDate = document.getElementById('recDonDate');
  const invColDate = document.getElementById('addInvCollectedDate');
  if (recDate && !recDate.value) recDate.value = today;
  if (invColDate && !invColDate.value) invColDate.value = today;
}

async function initStaffContext() {
  const banner = document.getElementById('staffAlertBanner');
  const bannerText = document.getElementById('staffAlertBannerText');
  const label = document.getElementById('staffBankContextLabel');
  const bankSel = document.getElementById('staffBankSelector');

  try {
    const banksRes = await window.OBMS_API.getBloodBanks({ limit: 200 });
    allBanks = Array.isArray(banksRes) ? banksRes : (banksRes?.data || []);
  } catch (err) {
    allBanks = [];
    window.OBMS_UI.showToast(err.message || 'Failed to load blood banks list.', 'error');
  }

  const role = String(staffUser?.role || '').toUpperCase();
  const isAdmin = role === 'ADMIN';
  const staffWelcomeName = document.getElementById('staffWelcomeName');
  const staffWelcomeRole = document.getElementById('staffWelcomeRolePill');
  const staffWelcomeFac = document.getElementById('staffWelcomeFacilityPill');
  if (staffWelcomeName && staffUser?.name) {
    staffWelcomeName.textContent = String(staffUser.name).trim();
  }
  if (staffWelcomeRole) {
    staffWelcomeRole.textContent = role || 'STAFF';
  }

  if (staffUser?.isVerified === false && !isAdmin) {
    banner.classList.remove('d-none');
    bannerText.textContent = 'Your staff account is pending administrator verification. Write actions (release, donations, requests) are restricted until verified.';
  } else if (!staffUser?.bloodBankId && !isAdmin) {
    banner.classList.remove('d-none');
    bannerText.textContent = 'No bloodBankId is currently assigned to your account. Contact an administrator to assign your facility.';
  } else {
    banner.classList.add('d-none');
  }

  if (isAdmin) {
    const reqBankParam = new URLSearchParams(window.location.search).get('bankId') || '';
    selectedBankId = allBanks.some((b) => String(b.id) === String(reqBankParam)) ? reqBankParam : '';
    banner.classList.remove('d-none');
    banner.className = 'alert alert-light border mb-4';
    bannerText.innerHTML = '<strong>Administrator Governance Inspection Mode (Role: ADMIN):</strong> Inspecting or managing across facilities under ADMIN identity without fake staff assignment.';
    if (bankSel) {
      bankSel.classList.remove('d-none');
      bankSel.innerHTML = `<option value="">All Facilities (${allBanks.length})</option>` +
        allBanks.map((b) => `<option value="${window.OBMS_UI.escapeHtml(b.id)}">${window.OBMS_UI.escapeHtml(b.name || b.id)}${b.isVerified ? '' : ' [Unverified]'}</option>`).join('');
      if (selectedBankId) bankSel.value = selectedBankId;
    }
    if (label) label.textContent = 'Administrator Cross-Facility Oversight';
  } else {
    selectedBankId = staffUser?.bloodBankId || '';
    const assigned = allBanks.find((b) => b.id === selectedBankId);
    if (label) {
      label.textContent = assigned
        ? `${assigned.name} (${assigned.address?.city || assigned.city || 'Facility'})`
        : (selectedBankId ? `Facility ID: ${selectedBankId}` : 'Unassigned Facility');
    }
    if (staffWelcomeFac) {
      staffWelcomeFac.textContent = assigned ? assigned.name : (selectedBankId || 'Assigned Facility');
    }
  }
  if (isAdmin && staffWelcomeFac) {
    staffWelcomeFac.textContent = 'Cross-Facility Oversight';
  }

  if (staffUser?.organizationId) {
    document.getElementById('staffOrgTeamNavItem')?.classList.remove('d-none');
    document.getElementById('teamSection')?.classList.remove('d-none');
    await loadStaffOrgTeamPanel();
  }

  syncModalBankDefaults();
}

function syncModalBankDefaults() {
  const recBankSel = document.getElementById('recDonBankId');
  const invBankSel = document.getElementById('addInvBankId');
  const isAdmin = String(staffUser?.role || '').toUpperCase() === 'ADMIN';

  const eligibleBanks = isAdmin
    ? allBanks
    : allBanks.filter((b) => !selectedBankId || b.id === selectedBankId);

  const optionsHtml = eligibleBanks.length
    ? eligibleBanks.map((b) => `<option value="${window.OBMS_UI.escapeHtml(b.id)}">${window.OBMS_UI.escapeHtml(b.name || b.id)}</option>`).join('')
    : (selectedBankId ? `<option value="${window.OBMS_UI.escapeHtml(selectedBankId)}">${window.OBMS_UI.escapeHtml(selectedBankId)}</option>` : '<option value="">No assigned facility</option>');

  if (recBankSel) {
    recBankSel.innerHTML = optionsHtml;
    if (selectedBankId) recBankSel.value = selectedBankId;
  }
  if (invBankSel) {
    invBankSel.innerHTML = optionsHtml;
    if (selectedBankId) invBankSel.value = selectedBankId;
  }
}

async function loadStaffWorkspace() {
  const prevScrollY = window.scrollY;
  const apptEl = document.getElementById('staffAppointmentsTable');
  const donEl = document.getElementById('staffDonationsTable');
  const invEl = document.getElementById('staffInventoryTable');
  const reqEl = document.getElementById('staffRequestsTable');

  if (!apptEl.innerHTML.trim()) window.OBMS_UI.UIState.renderLoading(apptEl, 'Loading appointments...');
  if (!donEl.innerHTML.trim()) window.OBMS_UI.UIState.renderLoading(donEl, 'Loading donations...');
  if (!invEl.innerHTML.trim()) window.OBMS_UI.UIState.renderLoading(invEl, 'Loading inventory ledger...');
  if (!reqEl.innerHTML.trim()) window.OBMS_UI.UIState.renderLoading(reqEl, 'Loading blood requests...');

  const bankFilter = selectedBankId ? { bloodBankId: selectedBankId } : {};

  const [apptRes, donRes, invRes, reqRes] = await Promise.allSettled([
    window.OBMS_API.getAppointments({ ...bankFilter, limit: 100 }),
    window.OBMS_API.getDonations({ ...bankFilter, limit: 100 }),
    window.OBMS_API.getBloodInventory({ ...bankFilter, limit: 200 }),
    window.OBMS_API.getBloodRequests({ ...bankFilter, limit: 100 })
  ]);

  if (apptRes.status === 'fulfilled') {
    staffAppointments = Array.isArray(apptRes.value) ? apptRes.value : (apptRes.value?.data || []);
    renderAppointmentsTable();
  } else {
    staffAppointments = [];
    window.OBMS_UI.UIState.renderError(apptEl, apptRes.reason?.message || 'Unable to load appointments.');
  }

  if (donRes.status === 'fulfilled') {
    staffDonations = Array.isArray(donRes.value) ? donRes.value : (donRes.value?.data || []);
    renderDonationsTable();
  } else {
    staffDonations = [];
    window.OBMS_UI.UIState.renderError(donEl, donRes.reason?.message || 'Unable to load donations.');
  }

  if (invRes.status === 'fulfilled') {
    staffInventory = Array.isArray(invRes.value) ? invRes.value : (invRes.value?.data || []);
    renderInventoryTable();
  } else {
    staffInventory = [];
    window.OBMS_UI.UIState.renderError(invEl, invRes.reason?.message || 'Unable to load inventory.');
  }

  if (reqRes.status === 'fulfilled') {
    staffRequests = Array.isArray(reqRes.value) ? reqRes.value : (reqRes.value?.data || []);
    renderRequestsTable();
  } else {
    staffRequests = [];
    window.OBMS_UI.UIState.renderError(reqEl, reqRes.reason?.message || 'Unable to load requests.');
  }

  updateMetrics();
  renderStaffInventoryOverview();
  renderStaffRecentRequestsSummary();
  renderStaffDonorsTable();
  renderStaffReportsSummary();
  loadStaffInventoryAlerts();
  loadStaffOrgAuditLogs();
  if (window.OBMS_UI.initNotificationWidgets) {
    window.OBMS_UI.initNotificationWidgets();
  }
  if (prevScrollY > 0) {
    requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
  }
}

function updateMetrics() {
  const now = Date.now();
  let availableUnits = 0;
  let quarantineUnits = 0;

  staffInventory.forEach((item) => {
    const qty = Number(item.unitsAvailable ?? item.quantity ?? item.units_available ?? 0);
    const status = String(item.status || '').toUpperCase();
    const exp = item.expiryDate ? Date.parse(item.expiryDate) : NaN;
    const isExpired = Boolean(item.isExpired) || status === 'EXPIRED' || (!Number.isNaN(exp) && exp < now);

    if (status === 'AVAILABLE' && !isExpired) {
      availableUnits += qty;
    } else if ((status === 'QUARANTINE' || status === 'PENDING_SCREENING') && !isExpired) {
      quarantineUnits += qty;
    }
  });

  const openAppts = staffAppointments.filter((a) =>
    ['BOOKED', 'SCHEDULED', 'CONFIRMED'].includes(String(a.appointmentStatus || a.status || '').toUpperCase())
  ).length;

  const openReqs = staffRequests.filter((r) =>
    ['PENDING', 'APPROVED'].includes(String(r.status || '').toUpperCase())
  ).length;

  document.getElementById('staffAvailableUnits').textContent = availableUnits;
  document.getElementById('staffQuarantineUnits').textContent = quarantineUnits;
  document.getElementById('staffOpenAppointments').textContent = openAppts;
  document.getElementById('staffPendingRequests').textContent = openReqs;
}

function getBankName(bankId) {
  const b = allBanks.find((item) => item.id === bankId);
  return b ? b.name : (bankId || '—');
}

function renderAppointmentsTable() {
  const container = document.getElementById('staffAppointmentsTable');
  const statusFilter = document.getElementById('staffAppointmentStatusFilter')?.value || '';
  const list = statusFilter
    ? staffAppointments.filter((a) => String(a.appointmentStatus || a.status || '').toUpperCase() === statusFilter)
    : staffAppointments;

  if (!list.length) {
    if (!staffAppointments.length) {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Appointments Recorded', 'No donor donation appointments have been scheduled for this facility yet.');
    } else {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Matching Search Results', 'No donor appointments match the selected status filter.');
    }
    return;
  }

  const e = window.OBMS_UI.escapeHtml;
  const todayStr = new Date().toISOString().split('T')[0];
  const rows = list.map((a) => {
    const st = String(a.appointmentStatus || a.status || 'SCHEDULED').toUpperCase();
    const safeId = e(a.id);
    const dateVal = String(a.appointmentDate || a.scheduledDate || '—').slice(0, 10);
    const timeVal = String(a.appointmentTime || a.scheduledTime || '');
    const isPastOpen = Boolean(a.isOverdue) || (dateVal !== '—' && dateVal < todayStr && ['SCHEDULED', 'BOOKED', 'CONFIRMED'].includes(st));
    const actions = [
      `<button type="button" class="btn btn-table-action btn-outline-secondary" onclick="openStaffApptDetailModal('${safeId}')">Details</button>`
    ];

    if (st === 'SCHEDULED' || st === 'BOOKED') {
      if (!isPastOpen) {
        actions.push(`<button type="button" class="btn btn-table-action btn-outline-primary" onclick="staffUpdateAppointment('${safeId}', 'CONFIRMED')">Confirm</button>`);
        actions.push(`<button type="button" class="btn btn-table-action btn-outline-success" onclick="staffUpdateAppointment('${safeId}', 'COMPLETED')">Complete</button>`);
      } else {
        actions.push(`<button type="button" class="btn btn-table-action btn-outline-primary" onclick="openStaffApptDetailModal('${safeId}', true)">Reschedule</button>`);
      }
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-warning" onclick="staffUpdateAppointment('${safeId}', 'NO_SHOW')">No Show</button>`);
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-danger" onclick="staffUpdateAppointment('${safeId}', 'CANCELLED')">Cancel</button>`);
    } else if (st === 'CONFIRMED') {
      if (isPastOpen) {
        actions.push(`<button type="button" class="btn btn-table-action btn-outline-primary" onclick="openStaffApptDetailModal('${safeId}', true)">Reschedule</button>`);
      }
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-success" onclick="staffUpdateAppointment('${safeId}', 'COMPLETED')">Complete</button>`);
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-warning" onclick="staffUpdateAppointment('${safeId}', 'NO_SHOW')">No Show</button>`);
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-danger" onclick="staffUpdateAppointment('${safeId}', 'CANCELLED')">Cancel</button>`);
    }
    if (st === 'CONFIRMED' || st === 'COMPLETED') {
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-dark" onclick="prefillDonationFromAppointment('${safeId}')">Log Unit</button>`);
    }

    return `
      <tr>
        <td><span class="fw-semibold">${e(a.donorName || a.donorId || 'Donor')}</span><div class="small text-muted font-monospace">${e(a.donorId || '')}</div></td>
        <td>${e(getBankName(a.bloodBankId))}</td>
        <td class="text-nowrap">${e(dateVal)} ${e(timeVal)}</td>
        <td>
          <div class="text-nowrap">${window.OBMS_UI.renderStatusBadge(st)}${isPastOpen ? ' <span class="badge bg-warning-subtle text-warning border ms-1">OVERDUE</span>' : ''}</div>
          ${isPastOpen ? '<div class="small text-warning-emphasis mt-1">Expired slot &mdash; reschedule or cancel</div>' : ''}
        </td>
        <td class="small text-muted">${e(a.cancellationReason || a.notes || '—')}</td>
        <td class="text-end"><div class="d-inline-flex gap-1 flex-wrap justify-content-end">${actions.join('') || '<span class="text-muted small">—</span>'}</div></td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
        <thead>
          <tr>
            <th>Donor</th>
            <th>Facility</th>
            <th>Scheduled Slot</th>
            <th>Status</th>
            <th>Notes</th>
            <th class="text-end">Actions</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderDonationsTable() {
  const container = document.getElementById('staffDonationsTable');
  if (!staffDonations.length) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No Donations Recorded', 'Record walk-in or scheduled blood donations using the button above.');
    return;
  }

  const e = window.OBMS_UI.escapeHtml;
  const rows = staffDonations.map((d) => {
    const st = String(d.status || d.donationStatus || 'COLLECTED').toUpperCase();
    const safeId = e(d.id);
    const canTransition = !['COMPLETED', 'DEFERRED', 'CANCELLED'].includes(st);
    const actions = canTransition
      ? `
        <button type="button" class="btn btn-xs btn-outline-success py-0 px-2" onclick="staffUpdateDonation('${safeId}', 'COMPLETED')">Complete</button>
        <button type="button" class="btn btn-xs btn-outline-warning py-0 px-2" onclick="staffUpdateDonation('${safeId}', 'DEFERRED')">Defer</button>
        <button type="button" class="btn btn-xs btn-outline-danger py-0 px-2" onclick="staffUpdateDonation('${safeId}', 'CANCELLED')">Cancel</button>
      `
      : '<span class="text-muted small">Finalized</span>';

    return `
      <tr>
        <td class="font-monospace small">${e(d.id)}</td>
        <td>${e(d.donorId || 'Walk-In')}</td>
        <td>${window.OBMS_UI.renderBloodBadge(d.bloodGroup || d.blood_group || '—')}</td>
        <td>${e(d.component || d.componentType || 'WHOLE_BLOOD')}</td>
        <td class="fw-bold">${e(String(d.units ?? d.quantity ?? 1))}</td>
        <td>${e(String(d.donationDate || d.donation_date || '—').slice(0, 10))}</td>
        <td>${window.OBMS_UI.renderStatusBadge(st)}</td>
        <td class="text-end"><div class="d-inline-flex gap-1">${actions}</div></td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr>
            <th>Donation ID</th>
            <th>Donor ID</th>
            <th>Group</th>
            <th>Component</th>
            <th>Units</th>
            <th>Date</th>
            <th>Status</th>
            <th class="text-end">Actions</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderInventoryTable() {
  const container = document.getElementById('staffInventoryTable');
  const statusFilter = document.getElementById('staffInventoryStatusFilter')?.value || '';
  const list = statusFilter
    ? staffInventory.filter((item) => String(item.status || '').toUpperCase() === statusFilter)
    : staffInventory;

  if (!list.length) {
    if (!staffInventory.length) {
      window.OBMS_UI.UIState.renderEmpty(container, 'Insufficient Eligible Stock', 'No inventory batches are logged for this facility yet. Use Add Batch or Record Donation above.');
    } else {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Matching Search Results', 'No inventory batches match the selected status filter.');
    }
    return;
  }

  const e = window.OBMS_UI.escapeHtml;
  const rows = list.map((item) => {
    const st = String(item.status || 'QUARANTINE').toUpperCase();
    const tti = String(item.ttiStatus || item.screeningStatus || 'PENDING').toUpperCase();
    const safeId = e(item.id);
    const isQuarantined = st === 'QUARANTINE' || st === 'PENDING_SCREENING';
    const qty = item.unitsAvailable ?? item.quantity ?? item.units_available ?? 0;

    const actions = [];
    if (isQuarantined) {
      actions.push(`<button type="button" class="btn btn-xs btn-outline-success py-0 px-2" onclick="openReleaseModal('${safeId}')">Screen &amp; Release</button>`);
    }
    if (st !== 'DISCARDED' && st !== 'USED') {
      actions.push(`<button type="button" class="btn btn-xs btn-outline-danger py-0 px-2" onclick="staffDiscardInventory('${safeId}')">Discard</button>`);
    }

    return `
      <tr>
        <td class="font-monospace small"><span class="d-inline-block text-truncate" style="max-width:110px;" title="${e(item.batchNumber || item.id)}">${e(item.batchNumber || item.id)}</span></td>
        <td class="small">${e(getBankName(item.bloodBankId))}</td>
        <td class="text-nowrap">${window.OBMS_UI.renderBloodBadge(item.bloodGroup || item.blood_group || '—')}</td>
        <td class="small text-nowrap">${e(item.componentType || item.component || 'Whole Blood')}</td>
        <td class="fw-bold text-nowrap">${e(String(qty))}</td>
        <td class="text-nowrap">${window.OBMS_UI.renderStatusBadge(st)}</td>
        <td class="text-nowrap"><span class="badge bg-light text-dark border">${e(tti)}</span></td>
        <td class="small text-nowrap">${e(item.expiryDate ? String(item.expiryDate).slice(0, 10) : '—')}</td>
        <td class="text-end text-nowrap"><div class="d-inline-flex gap-1">${actions.join('') || '<span class="text-muted small">—</span>'}</div></td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
        <thead>
          <tr>
            <th>Batch / ID</th>
            <th>Facility</th>
            <th>Group</th>
            <th>Component</th>
            <th>Units</th>
            <th>Status</th>
            <th>Screening</th>
            <th>Expiry</th>
            <th class="text-end">Control</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderRequestsTable() {
  const container = document.getElementById('staffRequestsTable');
  const statusFilter = document.getElementById('staffRequestStatusFilter')?.value || '';
  const list = statusFilter
    ? staffRequests.filter((r) => String(r.status || '').toUpperCase() === statusFilter)
    : staffRequests;

  if (!list.length) {
    if (!staffRequests.length) {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Blood Requests', 'No blood requests are currently assigned to this facility.');
    } else {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Matching Search Results', 'No blood requests match the selected status filter.');
    }
    return;
  }

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayTs = todayStart.getTime();
  const verifiedIds = new Set(allBanks.filter((b) => b.isVerified === true && b.isActive !== false && b.isTestFacility !== true).map((b) => String(b.id)));

  const normStaffComp = (v) => {
    const s = String(v || 'Whole Blood').trim().toUpperCase().replace(/[\s-]+/g, '_');
    if (s === 'WHOLE_BLOOD') return 'WHOLE_BLOOD';
    if (s === 'RBC' || s === 'RED_BLOOD_CELLS' || s === 'PRBC') return 'RED_BLOOD_CELLS';
    if (s === 'PLASMA' || s === 'FFP') return 'PLASMA';
    if (s === 'PLATELETS') return 'PLATELETS';
    return s;
  };

  const getEligibleForReq = (reqItem) => {
    const bgTarget = String(reqItem.bloodGroup || reqItem.blood_group || '').toUpperCase();
    const compTarget = normStaffComp(reqItem.componentType || reqItem.component || 'Whole Blood');
    const bankTarget = reqItem.bloodBankId || reqItem.blood_bank_id || selectedBankId || null;
    let total = 0;
    staffInventory.forEach((inv) => {
      if (String(inv.status || '').toUpperCase() !== 'AVAILABLE') return;
      const scr = String(inv.ttiStatus || inv.screeningStatus || '').toUpperCase();
      if (scr && scr !== 'CLEARED' && scr !== 'NEGATIVE') return;
      if (verifiedIds.size > 0 && !verifiedIds.has(String(inv.bloodBankId))) return;
      if (bankTarget && String(inv.bloodBankId) !== String(bankTarget)) return;
      const exp = inv.expiryDate ? Date.parse(inv.expiryDate) : NaN;
      if (!Number.isNaN(exp) && exp < todayTs) return;
      if (String(inv.bloodGroup || inv.blood_group || '').toUpperCase() !== bgTarget) return;
      if (normStaffComp(inv.componentType || inv.component || 'Whole Blood') !== compTarget) return;
      total += Number(inv.unitsAvailable ?? inv.quantity ?? inv.units_available ?? 0);
    });
    return total;
  };

  const e = window.OBMS_UI.escapeHtml;
  const rows = list.map((r) => {
    const st = String(r.status || 'PENDING').toUpperCase();
    const coord = String(r.coordinationStatus || st).replace(/_/g, ' ');
    const safeId = e(r.id);
    const reqQty = Number(r.unitsNeeded ?? r.unitsRequired ?? r.units ?? 1);
    const eligibleQty = getEligibleForReq(r);
    const hasStock = eligibleQty >= reqQty;

    const actions = [
      `<button type="button" class="btn btn-table-action ${st === 'PENDING' && !hasStock ? 'btn-blood-outline' : 'btn-outline-secondary'}" onclick="openStaffReqCoordModal('${safeId}')">Details &amp; Coordinate</button>`
    ];
    let stockNote = '';

    if (st === 'PENDING') {
      if (hasStock) {
        actions.push(`<button type="button" class="btn btn-table-action btn-outline-primary" onclick="staffUpdateRequest('${safeId}', 'APPROVED')">Approve</button>`);
      } else {
        stockNote = `<div class="small text-danger mt-1">Insufficient eligible stock (${eligibleQty}/${reqQty} u cleared) &mdash; coordinate or refer</div>`;
      }
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-danger" onclick="staffUpdateRequest('${safeId}', 'REJECTED')">Reject</button>`);
    } else if (st === 'APPROVED') {
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-success" onclick="openStaffIssueModal('${safeId}')">Issue &amp; Fulfill</button>`);
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-danger" onclick="staffUpdateRequest('${safeId}', 'REJECTED')">Reject</button>`);
    }

    return `
      <tr>
        <td class="font-monospace small"><span class="d-inline-block text-truncate" style="max-width:110px;" title="${e(r.id)}">${e(r.id)}</span></td>
        <td><span class="fw-semibold">${e(r.patientName || r.recipient_name || 'Requester not listed')}</span><div class="small text-muted">${e(r.hospitalName || r.hospital || 'Hospital not specified')}</div></td>
        <td class="text-nowrap">${window.OBMS_UI.renderBloodBadge(r.bloodGroup || r.blood_group || '—')}</td>
        <td class="fw-bold text-nowrap">${e(String(reqQty))}</td>
        <td class="text-nowrap">${window.OBMS_UI.renderUrgencyBadge(r.urgency || 'MEDIUM')}</td>
        <td class="text-nowrap">${window.OBMS_UI.renderStatusBadge(st)}<div class="small text-muted">${e(coord)}</div></td>
        <td class="text-end"><div class="d-inline-flex gap-1 flex-wrap justify-content-end">${actions.join('') || '<span class="text-muted small">—</span>'}</div>${stockNote}</td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
        <thead>
          <tr>
            <th>Request ID</th>
            <th>Patient / Hospital</th>
            <th>Group</th>
            <th>Units</th>
            <th>Urgency</th>
            <th>Status</th>
            <th class="text-end">Actions</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

/* ==========================================================================
   Action Handlers & Modals
   ========================================================================== */

window.staffUpdateAppointment = async function (id, nextStatus) {
  let reason = '';
  if (nextStatus === 'CANCELLED') {
    const promptVal = window.prompt(`Optional cancellation reason for appointment ${id}:`, 'Cancelled by blood bank staff');
    if (promptVal === null) return;
    reason = String(promptVal).trim();
  } else {
    if (!window.confirm(`Update appointment status to ${nextStatus}?`)) return;
  }
  try {
    await window.OBMS_API.updateAppointment(id, {
      appointmentStatus: nextStatus,
      ...(reason ? { cancellationReason: reason } : {})
    });
    window.OBMS_UI.showToast(`Appointment updated to ${nextStatus}.`, 'success');
    await loadStaffWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to update appointment.', 'error');
  }
};

window.prefillDonationFromAppointment = function (id) {
  const appt = staffAppointments.find((a) => a.id === id);
  if (!appt) return;
  document.getElementById('recDonDonorId').value = appt.donorId || '';
  if (appt.bloodBankId) document.getElementById('recDonBankId').value = appt.bloodBankId;
  if (appt.bloodGroup) document.getElementById('recDonBloodGroup').value = appt.bloodGroup;
  document.getElementById('recDonNotes').value = `Appointment ${appt.id}`;
  window.OBMS_UI.openModal('recordDonationModal');
};

async function handleRecordDonation(e) {
  e.preventDefault();
  const btn = document.getElementById('recDonSubmitBtn');
  btn.disabled = true;

  try {
    const chosenStatus = document.getElementById('recDonStatus').value;
    const payload = {
      bloodBankId: document.getElementById('recDonBankId').value,
      donorId: document.getElementById('recDonDonorId').value.trim() || undefined,
      bloodGroup: document.getElementById('recDonBloodGroup').value,
      component: document.getElementById('recDonComponent').value,
      units: Number(document.getElementById('recDonUnits').value),
      donationDate: document.getElementById('recDonDate').value,
      status: chosenStatus,
      clinicalEligibilityChecked: Boolean(document.getElementById('recDonClinicalCheck')?.checked),
      screeningPassed: Boolean(document.getElementById('recDonScreeningPassed')?.checked),
      ...(chosenStatus === 'DEFERRED'
        ? {
            deferralDays: Number(document.getElementById('recDonDeferralDays')?.value || 56),
            deferralReason: document.getElementById('recDonDeferralReason')?.value.trim() || 'Temporary clinical deferral recorded by blood bank staff'
          }
        : {}),
      notes: document.getElementById('recDonNotes').value.trim() || undefined
    };

    await window.OBMS_API.createDonation(payload);
    window.OBMS_UI.closeModal('recordDonationModal');
    window.OBMS_UI.showToast('Donation recorded successfully.', 'success');
    await loadStaffWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to record donation.', 'error');
  } finally {
    btn.disabled = false;
  }
}

window.staffUpdateDonation = async function (id, nextStatus) {
  if (!window.confirm(`Mark donation ${id} as ${nextStatus}?`)) return;
  try {
    await window.OBMS_API.updateDonation(id, { status: nextStatus });
    window.OBMS_UI.showToast(`Donation marked ${nextStatus}.`, 'success');
    await loadStaffWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to update donation.', 'error');
  }
};

async function handleAddInventory(e) {
  e.preventDefault();
  const btn = document.getElementById('addInvSubmitBtn');
  btn.disabled = true;

  try {
    const payload = {
      bloodBankId: document.getElementById('addInvBankId').value,
      bloodGroup: document.getElementById('addInvBloodGroup').value,
      componentType: document.getElementById('addInvComponent').value,
      quantity: Number(document.getElementById('addInvQuantity').value),
      collectedDate: document.getElementById('addInvCollectedDate').value || undefined,
      expiryDate: document.getElementById('addInvExpiryDate').value || undefined,
      batchNumber: document.getElementById('addInvBatchNumber').value.trim() || undefined
    };

    await window.OBMS_API.createInventory(payload);
    window.OBMS_UI.closeModal('addInventoryModal');
    document.getElementById('addInventoryForm').reset();
    syncModalBankDefaults();
    window.OBMS_UI.showToast('Inventory batch added to QUARANTINE.', 'success');
    await loadStaffWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to add inventory batch.', 'error');
  } finally {
    btn.disabled = false;
  }
}

window.openReleaseModal = function (id) {
  const item = staffInventory.find((x) => x.id === id);
  if (!item) return;

  const e = window.OBMS_UI.escapeHtml;
  document.getElementById('releaseInvId').value = item.id;
  document.getElementById('releaseScreeningNotes').value = '';
  document.getElementById('releaseConfirmCheck').checked = false;
  document.getElementById('releaseInvSummary').innerHTML = `
    <div><strong>Batch:</strong> ${e(item.batchNumber || item.id)}</div>
    <div><strong>Blood Group:</strong> ${e(item.bloodGroup || item.blood_group || '—')} | <strong>Component:</strong> ${e(item.componentType || 'Whole Blood')} | <strong>Units:</strong> ${e(String(item.unitsAvailable ?? item.quantity ?? 0))}</div>
    <div><strong>Current Status:</strong> ${e(item.status || 'QUARANTINE')}</div>
  `;
  window.OBMS_UI.openModal('releaseInventoryModal');
};

async function handleReleaseInventory(e) {
  e.preventDefault();
  if (!document.getElementById('releaseConfirmCheck').checked) {
    window.OBMS_UI.showToast('You must confirm physical screening clearance before release.', 'error');
    return;
  }
  if (!window.confirm('Confirm release of this quarantined batch to AVAILABLE inventory?')) return;

  const btn = document.getElementById('releaseInvSubmitBtn');
  btn.disabled = true;

  try {
    const id = document.getElementById('releaseInvId').value;
    await window.OBMS_API.releaseInventory(id, {
      screeningPassed: true,
      ttiStatus: document.getElementById('releaseTtiStatus').value,
      screeningNotes: document.getElementById('releaseScreeningNotes').value.trim()
    });
    window.OBMS_UI.closeModal('releaseInventoryModal');
    window.OBMS_UI.showToast('Batch cleared TTI screening and is now AVAILABLE.', 'success');
    await loadStaffWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to release inventory batch.', 'error');
  } finally {
    btn.disabled = false;
  }
}

window.staffDiscardInventory = async function (id) {
  if (!window.confirm(`Permanently mark batch ${id} as DISCARDED? This action cannot be undone.`)) return;
  try {
    await window.OBMS_API.updateInventory(id, { status: 'DISCARDED' });
    window.OBMS_UI.showToast('Batch marked as DISCARDED.', 'success');
    await loadStaffWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to discard batch.', 'error');
  }
};

window.staffUpdateRequest = async function (id, nextStatus) {
  let rejectionReason = '';
  if (nextStatus === 'REJECTED') {
    const promptVal = window.prompt(`Optional rejection reason for request ${id}:`, 'Unable to fulfill request');
    if (promptVal === null) return;
    rejectionReason = String(promptVal).trim();
  } else {
    if (!window.confirm(`Update blood request ${id} to ${nextStatus}?`)) return;
  }
  try {
    await window.OBMS_API.updateBloodRequest(id, {
      status: nextStatus,
      ...(rejectionReason ? { rejectionReason } : {})
    });
    window.OBMS_UI.showToast(`Blood request updated to ${nextStatus}.`, 'success');
    await loadStaffWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to update blood request.', 'error');
  }
};

window.openStaffReqCoordModal = async function (reqId) {
  const body = document.getElementById('staffReqCoordBody');
  if (!body) return;
  window.OBMS_UI.UIState.renderLoading(body, 'Loading request coordination details...');
  window.OBMS_UI.openModal('staffReqCoordModal');

  try {
    const details = await window.OBMS_API.getBloodRequestDetails(reqId);
    const req = details.request;
    const avail = details.inventoryAvailability || {};
    const messages = details.messages || [];
    const e = window.OBMS_UI.escapeHtml;
    const altOptions = (avail.alternativesFromVerifiedBanks || [])
      .filter((b) => b.bankId !== req.bloodBankId)
      .map((b) => `<option value="${e(b.bankId)}">${e(b.name)} (${e(b.city)}) — ${e(b.availableUnits)} matching units</option>`)
      .join('');

    const threadHtml = messages.length
      ? messages.map((m) => `
          <div class="request-thread-item ${['ADMIN', 'STAFF', 'BLOOD_BANK'].includes(m.senderRole) ? 'is-staff-note' : ''}">
            <div class="d-flex justify-content-between small mb-1">
              <strong>${e(m.senderName)} <span class="badge bg-light text-dark border ms-1">${e(m.senderRole)}</span></strong>
              <span class="text-muted">${e(m.createdAt ? String(m.createdAt).replace('T', ' ').slice(0, 16) + ' UTC' : '')}</span>
            </div>
            <div class="small text-dark">${e(m.body)}</div>
          </div>
        `).join('')
      : '<p class="text-muted small mb-0">No coordination messages yet.</p>';

    body.innerHTML = `
      <div class="audit-modal-meta-grid">
        <div class="audit-modal-meta-card">
          <div class="small text-muted">Blood Group &amp; Required Units</div>
          <div class="fw-bold">${e(req.bloodGroup)} &middot; ${e(req.requiredQuantity)} unit(s) (${e(req.componentType)})</div>
          <div class="small text-muted">Stage: <strong>${e(String(req.coordinationStatus || req.requestStatus).replace(/_/g, ' '))}</strong></div>
        </div>
        <div class="audit-modal-meta-card">
          <div class="small text-muted">Facility Stock &amp; Requester</div>
          <div class="fw-semibold">Cleared here: ${avail.eligibleUnitsHere ?? 0} units</div>
          <div class="small text-muted">${e(req.hospital || 'Hospital')} (${e(req.recipient_phone || req.recipient_email || '')})</div>
        </div>
      </div>

      <div class="border rounded p-3 mb-3 bg-light">
        <textarea id="staffRespMsgInput" class="form-control form-control-sm mb-2" rows="2" placeholder="Acknowledge request, update stock status, or coordinate collection time..."></textarea>
        <div class="d-flex gap-2 flex-wrap mb-2">
          <button type="button" class="btn btn-sm btn-outline-primary" onclick="submitStaffRequestResponse('${e(req.id)}', 'ACKNOWLEDGE')">Acknowledge</button>
          <button type="button" class="btn btn-sm btn-outline-warning" onclick="submitStaffRequestResponse('${e(req.id)}', 'WAITING_FOR_STOCK')">Waiting for Stock</button>
          <button type="button" class="btn btn-sm btn-outline-secondary" onclick="submitStaffRequestResponse('${e(req.id)}', 'REQUEST_INFO')">Request Info</button>
          <button type="button" class="btn btn-sm btn-outline-success" onclick="submitStaffRequestResponse('${e(req.id)}', 'READY_FOR_COLLECTION')">Ready for Collection</button>
        </div>
        ${altOptions ? `
          <div class="d-flex gap-2 flex-wrap align-items-center">
            <select id="staffReferBankSelect" class="form-select form-select-sm flex-fill" aria-label="Refer to another verified blood bank">
              <option value="">Refer to verified alternative facility...</option>
              ${altOptions}
            </select>
            <button type="button" class="btn btn-sm btn-blood-outline" onclick="submitStaffRequestResponse('${e(req.id)}', 'REFER')">Refer Request</button>
          </div>
        ` : ''}
      </div>

      <h4 class="h6 fw-bold mb-2">Request Thread</h4>
      <div class="request-thread-list">${threadHtml}</div>
    `;
  } catch (err) {
    window.OBMS_UI.UIState.renderError(body, 'Could Not Load Request', err.message || 'Load failed.');
  }
};

window.submitStaffRequestResponse = async function (reqId, action) {
  const message = document.getElementById('staffRespMsgInput')?.value.trim() || '';
  const referToBankId = action === 'REFER' ? document.getElementById('staffReferBankSelect')?.value : '';
  if (action === 'REFER' && !referToBankId) {
    window.OBMS_UI.showToast('Choose a verified facility to refer this request.', 'error');
    return;
  }
  try {
    await window.OBMS_API.respondToBloodRequest(reqId, {
      action,
      message,
      ...(referToBankId ? { referToBankId } : {})
    });
    window.OBMS_UI.showToast(`Request update '${action}' sent.`, 'success');
    await openStaffReqCoordModal(reqId);
    await loadStaffWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Response failed.', 'error');
  }
};

window.openStaffApptDetailModal = function (apptId, focusReschedule = false) {
  const appt = staffAppointments.find((a) => a.id === apptId);
  const body = document.getElementById('staffApptDetailBody');
  if (!appt || !body) return;
  const e = window.OBMS_UI.escapeHtml;
  const todayStr = new Date().toISOString().split('T')[0];
  const st = String(appt.appointmentStatus || appt.status || 'SCHEDULED').toUpperCase();
  const canEditSlot = ['SCHEDULED', 'BOOKED', 'CONFIRMED'].includes(st);

  body.innerHTML = `
    <div class="audit-modal-meta-grid">
      <div class="audit-modal-meta-card">
        <div class="small text-muted">Donor</div>
        <div class="fw-bold">${e(appt.donorName || appt.donorId || 'Donor')}</div>
        <div class="small text-muted">${e(appt.donorPhone || '')}</div>
      </div>
      <div class="audit-modal-meta-card">
        <div class="small text-muted">Facility Slot</div>
        <div class="fw-bold">${e(appt.appointmentDate || '—')} ${e(appt.appointmentTime || '')}</div>
        <div class="small text-muted">${e(getBankName(appt.bloodBankId))}</div>
      </div>
    </div>
    ${appt.isOverdue ? `<div class="alert alert-warning small py-2 mb-3"><strong>Overdue Slot:</strong> ${e(appt.overdueReason || 'Past dates cannot be confirmed; reschedule to a future slot or cancel.')}</div>` : ''}
    ${appt.cancellationReason ? `<div class="alert alert-light border small py-2 mb-3"><strong>Cancellation Reason:</strong> ${e(appt.cancellationReason)}</div>` : ''}
    ${canEditSlot ? `
      <form id="staffRescheduleApptForm" class="border rounded p-3 bg-light">
        <h4 class="h6 fw-bold mb-2">Reschedule Appointment</h4>
        <div class="row g-2 mb-2">
          <div class="col-md-6">
            <label for="staffReschedDate" class="form-label small fw-semibold">New Date</label>
            <input type="date" id="staffReschedDate" class="form-control form-control-sm" min="${todayStr}" required value="${appt.appointmentDate && appt.appointmentDate >= todayStr ? e(appt.appointmentDate) : todayStr}">
          </div>
          <div class="col-md-6">
            <label for="staffReschedTime" class="form-label small fw-semibold">New Time</label>
            <input type="time" id="staffReschedTime" class="form-control form-control-sm" required value="${e(appt.appointmentTime || '10:00')}">
          </div>
        </div>
        <button type="submit" class="btn btn-sm btn-blood-primary">Save Reschedule</button>
      </form>
    ` : '<p class="small text-muted mb-0">Finalized appointments cannot be rescheduled.</p>'}
  `;
  document.getElementById('staffRescheduleApptForm')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await window.OBMS_API.updateAppointment(appt.id, {
        appointmentDate: document.getElementById('staffReschedDate').value,
        appointmentTime: document.getElementById('staffReschedTime').value
      });
      window.OBMS_UI.showToast('Appointment rescheduled and donor notified.', 'success');
      window.OBMS_UI.closeModal('staffApptDetailModal');
      await loadStaffWorkspace();
    } catch (err) {
      window.OBMS_UI.showToast(err.message || 'Reschedule failed.', 'error');
    }
  });
  window.OBMS_UI.openModal('staffApptDetailModal');
  if (focusReschedule) {
    setTimeout(() => document.getElementById('staffReschedDate')?.focus(), 80);
  }
};

async function loadStaffOrgTeamPanel() {
  if (!staffUser?.organizationId) return;
  try {
    const [org, members, invites, slotsCfg] = await Promise.all([
      window.OBMS_API.getOrganizationById(staffUser.organizationId),
      window.OBMS_API.getOrganizationMembers(staffUser.organizationId).catch(() => []),
      window.OBMS_API.getOrganizationInvitations(staffUser.organizationId).catch(() => []),
      staffUser.bloodBankId ? window.OBMS_API.getBankAppointmentSlots(staffUser.bloodBankId).catch(() => null) : Promise.resolve(null)
    ]);
    document.getElementById('staffOrgNameInput').value = org.name || '';
    document.getElementById('staffOrgPhoneInput').value = org.phone || '';
    document.getElementById('staffOrgHoursInput').value = org.operatingHours || '';

    if (slotsCfg) {
      const tEl = document.getElementById('staffSlotsTimesInput');
      const cEl = document.getElementById('staffSlotCapInput');
      const bEl = document.getElementById('staffBlackoutDatesInput');
      if (tEl && Array.isArray(slotsCfg.slots)) tEl.value = slotsCfg.slots.join(', ');
      if (cEl && slotsCfg.capacityPerSlot) cEl.value = slotsCfg.capacityPerSlot;
      if (bEl && Array.isArray(slotsCfg.blackoutDates)) bEl.value = slotsCfg.blackoutDates.join(', ');
    }

    const e = window.OBMS_UI.escapeHtml;
    const mArr = Array.isArray(members) ? members : (members?.data || []);
    const iArr = Array.isArray(invites) ? invites : (invites?.data || []);
    const myMem = mArr.find((m) => String(m.userId) === String(staffUser.id));
    const isManager =
      String(staffUser.role || '').toUpperCase() === 'ADMIN' ||
      String(staffUser.role || '').toUpperCase() === 'BLOOD_BANK' ||
      (myMem && String(myMem.memberRole || '').toUpperCase() === 'ORG_MANAGER');

    document.getElementById('staffInviteForm')?.classList.toggle('d-none', !isManager);
    document.getElementById('staffSaveOrgBtn')?.classList.toggle('d-none', !isManager);
    const noticeEl = document.getElementById('staffTeamRoleNotice');
    if (noticeEl) {
      noticeEl.classList.toggle('d-none', isManager);
      if (!isManager) noticeEl.textContent = 'Organization Manager privileges are required to edit facility settings or invite/revoke staff.';
    }

    const rows = [
      ...mArr.map((m) => `
        <div class="d-flex justify-content-between align-items-center border rounded p-2 mb-2 bg-light small">
          <div><strong>${e(m.name || m.email)}</strong> (${e(m.systemRole)}) <span class="text-muted">${e(m.email)}</span></div>
          <div class="d-flex gap-1 align-items-center">
            ${window.OBMS_UI.renderStatusBadge(m.status)}
            ${isManager && m.status === 'ACTIVE' && String(m.userId) !== String(staffUser.id) ? `<button type="button" class="btn btn-xs btn-outline-danger py-0 px-2" onclick="staffRevokeMember('${e(m.id)}')">Revoke Access</button>` : ''}
          </div>
        </div>
      `),
      ...iArr.map((inv) => `
        <div class="d-flex justify-content-between align-items-center border rounded p-2 mb-2 small">
          <div>Invite: <strong>${e(inv.email)}</strong> (${e(inv.role)})</div>
          <div class="d-flex gap-1 align-items-center">
            ${window.OBMS_UI.renderStatusBadge(inv.status)}
            ${isManager && (inv.status === 'PENDING' || inv.status === 'EXPIRED') ? `<button type="button" class="btn btn-xs btn-outline-secondary py-0 px-2" onclick="staffResendInvite('${e(inv.id)}')">Resend</button>` : ''}
            ${isManager && inv.status === 'PENDING' ? `<button type="button" class="btn btn-xs btn-outline-danger py-0 px-2" onclick="staffRevokeInvite('${e(inv.id)}')">Revoke</button>` : ''}
          </div>
        </div>
      `)
    ].join('');
    document.getElementById('staffTeamRosterContainer').innerHTML = rows || '<p class="text-muted small mb-0">No additional team invitations.</p>';
  } catch (_) {}
}

window.staffResendInvite = async function (inviteId) {
  if (!staffUser?.organizationId) return;
  try {
    const res = await window.OBMS_API.resendOrganizationInvitation(staffUser.organizationId, inviteId);
    const alertBox = document.getElementById('staffInviteCreatedAlert');
    if (alertBox) {
      alertBox.classList.remove('d-none');
      alertBox.innerHTML = `Invitation reissued for <strong>${window.OBMS_UI.escapeHtml(res.email)}</strong> (Code: <code>${window.OBMS_UI.escapeHtml(res.inviteCode)}</code>).`;
    }
    await loadStaffOrgTeamPanel();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to resend invite.', 'error');
  }
};

async function handleSaveStaffSlots(e) {
  e.preventDefault();
  const bankId = selectedBankId || staffUser?.bloodBankId;
  if (!bankId) return;
  const btn = document.getElementById('staffSaveSlotsBtn');
  btn.disabled = true;
  try {
    const slots = String(document.getElementById('staffSlotsTimesInput').value || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const blackoutDates = String(document.getElementById('staffBlackoutDatesInput').value || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const capacityPerSlot = Number(document.getElementById('staffSlotCapInput').value || 4);
    await window.OBMS_API.updateBankAppointmentSlots(bankId, { slots, blackoutDates, capacityPerSlot });
    window.OBMS_UI.showToast('Appointment slots and blackout dates saved.', 'success');
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Unable to save slot configuration.', 'error');
  } finally {
    btn.disabled = false;
  }
}

window.openStaffIssueModal = function (reqId) {
  const req = staffRequests.find((r) => String(r.id) === String(reqId));
  document.getElementById('staffIssueReqId').value = reqId;
  document.getElementById('staffIssueTo').value = req ? (req.hospitalName || req.hospital || req.recipient_name || '') : '';
  document.getElementById('staffIssueCrossMatch').value = '';
  document.getElementById('staffIssueCourier').value = '';
  document.getElementById('staffIssueNotes').value = '';
  window.OBMS_UI.openModal('staffIssueModal');
};

async function handleSubmitStaffIssue(e) {
  e.preventDefault();
  const reqId = document.getElementById('staffIssueReqId').value;
  const btn = document.getElementById('staffIssueSubmitBtn');
  btn.disabled = true;
  try {
    await window.OBMS_API.issueBloodRequest(reqId, {
      issuedTo: document.getElementById('staffIssueTo').value.trim(),
      crossMatchRef: document.getElementById('staffIssueCrossMatch').value.trim(),
      courierName: document.getElementById('staffIssueCourier').value.trim(),
      notes: document.getElementById('staffIssueNotes').value.trim()
    });
    window.OBMS_UI.closeModal('staffIssueModal');
    window.OBMS_UI.showToast('Blood units issued and request fulfilled.', 'success');
    await loadStaffWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to record blood issuance.', 'error');
  } finally {
    btn.disabled = false;
  }
}

window.staffRevokeMember = async function (memberId) {
  if (!staffUser?.organizationId) return;
  if (!window.confirm('Revoke this staff member\'s organization access immediately?')) return;
  try {
    await window.OBMS_API.revokeOrganizationMember(staffUser.organizationId, memberId);
    window.OBMS_UI.showToast('Staff member access revoked.', 'success');
    await loadStaffOrgTeamPanel();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Member revocation failed.', 'error');
  }
};

async function handleStaffSaveOrgProfile(e) {
  e.preventDefault();
  if (!staffUser?.organizationId) return;
  const btn = document.getElementById('staffSaveOrgBtn');
  btn.disabled = true;
  try {
    await window.OBMS_API.updateOrganizationProfile(staffUser.organizationId, {
      phone: document.getElementById('staffOrgPhoneInput').value.trim(),
      operatingHours: document.getElementById('staffOrgHoursInput').value.trim()
    });
    window.OBMS_UI.showToast('Facility contact details updated.', 'success');
    await loadStaffOrgTeamPanel();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Unable to update organization details.', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function handleStaffSendInvite(e) {
  e.preventDefault();
  if (!staffUser?.organizationId) return;
  const btn = document.getElementById('staffInviteSubmitBtn');
  btn.disabled = true;
  try {
    const res = await window.OBMS_API.createOrganizationInvitation(staffUser.organizationId, {
      email: document.getElementById('staffInviteEmail').value.trim(),
      role: document.getElementById('staffInviteRole').value
    });
    const alertBox = document.getElementById('staffInviteCreatedAlert');
    if (alertBox) {
      alertBox.classList.remove('d-none');
      alertBox.innerHTML = `Invitation issued for <strong>${window.OBMS_UI.escapeHtml(res.email)}</strong> (Code: <code>${window.OBMS_UI.escapeHtml(res.inviteCode)}</code>).`;
    }
    document.getElementById('staffInviteForm').reset();
    await loadStaffOrgTeamPanel();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Could not send staff invitation.', 'error');
  } finally {
    btn.disabled = false;
  }
}

window.staffRevokeInvite = async function (inviteId) {
  if (!staffUser?.organizationId) return;
  try {
    await window.OBMS_API.revokeOrganizationInvitation(staffUser.organizationId, inviteId);
    window.OBMS_UI.showToast('Staff invitation revoked.', 'success');
    await loadStaffOrgTeamPanel();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Revocation failed.', 'error');
  }
};

let staffDonutChartInstance = null;

function renderStaffInventoryOverview() {
  const canvas = document.getElementById('staffInventoryChart');
  const legendEl = document.getElementById('staffInventoryBreakdownLegend');
  const labelEl = document.getElementById('staffChartTotalLabel');
  if (!canvas || !legendEl) return;

  const bloodGroups = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
  const palette = ['#C1121F', '#DC2626', '#334155', '#64748B', '#9B111E', '#475569', '#EF4444', '#1E293B'];
  const now = Date.now();
  const counts = new Map(bloodGroups.map((bg) => [bg, 0]));

  staffInventory.forEach((item) => {
    const status = String(item.status || '').toUpperCase();
    const exp = item.expiryDate ? Date.parse(item.expiryDate) : NaN;
    const isExpired = Boolean(item.isExpired) || status === 'EXPIRED' || (!Number.isNaN(exp) && exp < now);
    if (status !== 'AVAILABLE' || isExpired) return;
    const bg = String(item.bloodGroup || item.blood_group || '').toUpperCase();
    if (counts.has(bg)) {
      counts.set(bg, counts.get(bg) + Number(item.unitsAvailable ?? item.quantity ?? item.units_available ?? 0));
    }
  });

  const series = bloodGroups.map((bg) => counts.get(bg) || 0);
  const totalUnits = series.reduce((sum, n) => sum + n, 0);
  if (labelEl) labelEl.textContent = `${totalUnits} Cleared Unit${totalUnits === 1 ? '' : 's'}`;

  legendEl.innerHTML = `<div class="row g-2">${bloodGroups
    .map(
      (bg, idx) => `
      <div class="col-6">
        <div class="d-flex align-items-center justify-content-between px-2 py-1 rounded" style="background:#F8FAFC;border:1px solid #E2E8F0;font-size:0.82rem;">
          <span class="d-inline-flex align-items-center gap-1 fw-semibold">
            <span style="width:9px;height:9px;border-radius:50%;background:${palette[idx]};display:inline-block;"></span>
            ${bg}
          </span>
          <span class="fw-bold">${series[idx]}</span>
        </div>
      </div>`
    )
    .join('')}</div>`;

  if (typeof Chart === 'undefined') return;
  const chartData = totalUnits > 0 ? series : [1];
  const chartColors = totalUnits > 0 ? palette : ['#E2E8F0'];
  const chartLabels = totalUnits > 0 ? bloodGroups : ['No Cleared Stock'];

  if (staffDonutChartInstance && staffDonutChartInstance.canvas === canvas) {
    staffDonutChartInstance.data.labels = chartLabels;
    staffDonutChartInstance.data.datasets[0].data = chartData;
    staffDonutChartInstance.data.datasets[0].backgroundColor = chartColors;
    staffDonutChartInstance.update('none');
    return;
  }

  staffDonutChartInstance = new Chart(canvas.getContext('2d'), {
    type: 'doughnut',
    data: {
      labels: chartLabels,
      datasets: [{ data: chartData, backgroundColor: chartColors, borderWidth: 2, borderColor: '#ffffff' }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '66%',
      plugins: { legend: { display: false } }
    }
  });
}

function renderStaffRecentRequestsSummary() {
  const container = document.getElementById('staffOverviewRecentRequests');
  if (!container) return;
  const e = window.OBMS_UI.escapeHtml;
  const recent = staffRequests.slice(0, 4);
  if (!recent.length) {
    container.innerHTML = '<div class="text-muted small py-3 text-center">No recent blood requests assigned to this facility.</div>';
    return;
  }
  container.innerHTML = recent
    .map(
      (r) => `
      <div class="d-flex align-items-center justify-content-between gap-2 py-2 border-bottom">
        <div class="min-w-0">
          <div class="fw-semibold small text-truncate">${e(r.bloodGroup || r.blood_group || '—')} &bull; ${e(String(r.unitsNeeded ?? r.units ?? 1))} Unit(s)</div>
          <div class="text-muted text-truncate" style="font-size:0.75rem;">${e(r.hospitalName || r.hospital || r.patientName || 'Hospital')}</div>
        </div>
        ${window.OBMS_UI.renderStatusBadge(r.status || 'PENDING')}
      </div>`
    )
    .join('');
}

function renderStaffDonorsTable() {
  const container = document.getElementById('staffDonorsTable');
  if (!container) return;
  const e = window.OBMS_UI.escapeHtml;
  const donorMap = new Map();

  staffAppointments.forEach((a) => {
    const key = String(a.donorId || a.donorName || '').trim();
    if (!key) return;
    if (!donorMap.has(key)) {
      donorMap.set(key, {
        donorId: a.donorId || '—',
        name: a.donorName || a.donorId || 'Donor',
        bloodGroup: a.bloodGroup || '—',
        appointments: 0,
        donations: 0,
        lastDate: String(a.appointmentDate || '').slice(0, 10) || '—'
      });
    }
    donorMap.get(key).appointments += 1;
  });

  staffDonations.forEach((d) => {
    const key = String(d.donorId || '').trim();
    if (!key) return;
    if (!donorMap.has(key)) {
      donorMap.set(key, {
        donorId: d.donorId,
        name: d.donorName || d.donorId,
        bloodGroup: d.bloodGroup || d.blood_group || '—',
        appointments: 0,
        donations: 0,
        lastDate: String(d.donationDate || d.donation_date || '').slice(0, 10) || '—'
      });
    }
    const rec = donorMap.get(key);
    rec.donations += 1;
    if (d.bloodGroup || d.blood_group) rec.bloodGroup = d.bloodGroup || d.blood_group;
  });

  const list = Array.from(donorMap.values());
  if (!list.length) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No Facility Donors Yet', 'Donors scheduling appointments or completing donations at this bank will appear here.');
    return;
  }

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead><tr><th>Donor</th><th>Blood Group</th><th>Appointments</th><th>Donations</th><th>Latest Activity</th></tr></thead>
        <tbody>
          ${list
            .map(
              (d) => `<tr>
                <td><strong>${e(d.name)}</strong><div class="small text-muted font-monospace">${e(d.donorId)}</div></td>
                <td>${window.OBMS_UI.renderBloodBadge(d.bloodGroup)}</td>
                <td>${e(String(d.appointments))}</td>
                <td>${e(String(d.donations))}</td>
                <td>${e(d.lastDate)}</td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>`;
}

function downloadCsvFile(filename, headers, rows) {
  const escCsv = (val) => {
    const s = String(val ?? '');
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const csv = [headers.map(escCsv).join(','), ...rows.map((r) => r.map(escCsv).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function renderStaffReportsSummary() {
  const el = document.getElementById('staffReportsSummary');
  if (!el) return;
  const availableBatches = staffInventory.filter((i) => String(i.status || '').toUpperCase() === 'AVAILABLE').length;
  const quarantineBatches = staffInventory.filter((i) => ['QUARANTINE', 'PENDING_SCREENING'].includes(String(i.status || '').toUpperCase())).length;
  const fulfilledReqs = staffRequests.filter((r) => String(r.status || '').toUpperCase() === 'FULFILLED').length;
  el.innerHTML = `
    <div class="row g-3 small">
      <div class="col-6 col-md-3"><div class="p-3 rounded border bg-light"><div class="text-muted">Available Batches</div><div class="fs-5 fw-bold">${availableBatches}</div></div></div>
      <div class="col-6 col-md-3"><div class="p-3 rounded border bg-light"><div class="text-muted">Quarantined Batches</div><div class="fs-5 fw-bold">${quarantineBatches}</div></div></div>
      <div class="col-6 col-md-3"><div class="p-3 rounded border bg-light"><div class="text-muted">Total Donations Logged</div><div class="fs-5 fw-bold">${staffDonations.length}</div></div></div>
      <div class="col-6 col-md-3"><div class="p-3 rounded border bg-light"><div class="text-muted">Fulfilled Requests</div><div class="fs-5 fw-bold">${fulfilledReqs}</div></div></div>
    </div>`;

  const invBtn = document.getElementById('exportStaffInventoryCsvBtn');
  if (invBtn && !invBtn.dataset.boundCsv) {
    invBtn.dataset.boundCsv = 'true';
    invBtn.addEventListener('click', () => {
      downloadCsvFile(
        `obms-inventory-${new Date().toISOString().slice(0, 10)}.csv`,
        ['BatchID', 'BloodGroup', 'Component', 'UnitsAvailable', 'Status', 'ExpiryDate'],
        staffInventory.map((i) => [i.batchNumber || i.id, i.bloodGroup || i.blood_group, i.componentType || i.component, i.unitsAvailable ?? i.quantity, i.status, i.expiryDate || ''])
      );
      window.OBMS_UI.showToast('Inventory CSV exported.', 'success');
    });
  }

  const reqBtn = document.getElementById('exportStaffRequestsCsvBtn');
  if (reqBtn && !reqBtn.dataset.boundCsv) {
    reqBtn.dataset.boundCsv = 'true';
    reqBtn.addEventListener('click', () => {
      downloadCsvFile(
        `obms-requests-${new Date().toISOString().slice(0, 10)}.csv`,
        ['RequestID', 'BloodGroup', 'UnitsNeeded', 'Urgency', 'Status', 'Hospital'],
        staffRequests.map((r) => [r.id, r.bloodGroup || r.blood_group, r.unitsNeeded ?? r.units, r.urgency, r.status, r.hospitalName || r.hospital || ''])
      );
      window.OBMS_UI.showToast('Requests CSV exported.', 'success');
    });
  }
}

async function loadStaffInventoryAlerts() {
  const box = document.getElementById('staffInventoryAlertsBox');
  if (!box || typeof window.OBMS_API.getInventoryAlerts !== 'function') return;
  try {
    const res = await window.OBMS_API.getInventoryAlerts(selectedBankId || '');
    const expiring = res?.expiringSoonCount || 0;
    const lowGroups = Array.isArray(res?.lowStockGroups) ? res.lowStockGroups : [];
    if (!expiring && !lowGroups.length) {
      box.classList.add('d-none');
      return;
    }
    const esc = window.OBMS_UI.escapeHtml;
    box.classList.remove('d-none');
    box.innerHTML = `<div class="alert alert-warning small py-2 mb-0 d-flex justify-content-between align-items-center flex-wrap gap-2">
      <span><i class="fa-solid fa-triangle-exclamation me-1"></i> <strong>Inventory Alerts:</strong> ${expiring ? `${expiring} batch(es) expiring within 7 days. ` : ''}${lowGroups.length ? `Low-stock groups (&lt;5 units): ${lowGroups.map((g) => esc(g.bloodGroup + ' (' + g.availableUnits + 'u)')).join(', ')}` : ''}</span>
    </div>`;
  } catch (_) {
    box.classList.add('d-none');
  }
}

async function loadStaffOrgAuditLogs() {
  const box = document.getElementById('staffOrgAuditLogsBox');
  const listEl = document.getElementById('staffOrgAuditLogsList');
  if (!box || !listEl || !staffUser?.organizationId || typeof window.OBMS_API.getOrganizationAuditLogs !== 'function') return;
  try {
    const logs = await window.OBMS_API.getOrganizationAuditLogs(staffUser.organizationId, { limit: 25 });
    const arr = Array.isArray(logs) ? logs : (logs?.data || []);
    if (!arr.length) {
      box.classList.add('d-none');
      return;
    }
    box.classList.remove('d-none');
    const esc = window.OBMS_UI.escapeHtml;
    listEl.innerHTML = `<div class="table-responsive"><table class="obms-table obms-table-compact"><thead><tr><th>Timestamp</th><th>Action</th><th>Actor</th><th>Record</th></tr></thead><tbody>${arr.map((l) => `<tr><td class="small text-nowrap">${esc(l.timestamp ? l.timestamp.replace('T', ' ').slice(0, 16) : '')}</td><td class="small fw-semibold">${esc(l.action)}</td><td class="small">${esc(l.actorName || l.userId)}</td><td class="font-monospace small">${esc(l.entityId || '')}</td></tr>`).join('')}</tbody></table></div>`;
  } catch (_) {
    box.classList.add('d-none');
  }
}
