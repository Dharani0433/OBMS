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
  document.getElementById('addInventoryForm')?.addEventListener('submit', handleAddInventory);
  document.getElementById('releaseInventoryForm')?.addEventListener('submit', handleReleaseInventory);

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
    selectedBankId = '';
    if (bankSel) {
      bankSel.classList.remove('d-none');
      bankSel.innerHTML = `<option value="">All Facilities (${allBanks.length})</option>` +
        allBanks.map((b) => `<option value="${window.OBMS_UI.escapeHtml(b.id)}">${window.OBMS_UI.escapeHtml(b.name || b.id)}${b.isVerified ? '' : ' [Unverified]'}</option>`).join('');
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
  if (window.OBMS_UI.refreshNotifications) {
    window.OBMS_UI.refreshNotifications();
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
    ['SCHEDULED', 'CONFIRMED'].includes(String(a.appointmentStatus || a.status || '').toUpperCase())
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
    window.OBMS_UI.UIState.renderEmpty(container, 'No Appointments Found', 'No donor appointments match the selected filter.');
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
    const actions = [];

    if (st === 'SCHEDULED' || st === 'BOOKED') {
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-primary" ${isPastOpen ? 'disabled title="Cannot confirm a past appointment. Cancel or reschedule."' : ''} onclick="staffUpdateAppointment('${safeId}', 'CONFIRMED')">Confirm</button>`);
    }
    if (st === 'SCHEDULED' || st === 'BOOKED' || st === 'CONFIRMED') {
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
        <td class="text-nowrap">${window.OBMS_UI.renderStatusBadge(st)}${isPastOpen ? ' <span class="badge bg-warning-subtle text-warning border ms-1">OVERDUE</span>' : ''}</td>
        <td class="small text-muted">${e(a.notes || '—')}</td>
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
    window.OBMS_UI.UIState.renderEmpty(container, 'No Inventory Batches', 'No inventory records match this filter.');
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
    window.OBMS_UI.UIState.renderEmpty(container, 'No Blood Requests', 'No blood requests are queued for this facility.');
    return;
  }

  const e = window.OBMS_UI.escapeHtml;
  const rows = list.map((r) => {
    const st = String(r.status || 'PENDING').toUpperCase();
    const safeId = e(r.id);
    const actions = [];

    if (st === 'PENDING') {
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-primary" onclick="staffUpdateRequest('${safeId}', 'APPROVED')">Approve</button>`);
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-danger" onclick="staffUpdateRequest('${safeId}', 'REJECTED')">Reject</button>`);
    } else if (st === 'APPROVED') {
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-success" onclick="staffUpdateRequest('${safeId}', 'FULFILLED')">Fulfill</button>`);
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-danger" onclick="staffUpdateRequest('${safeId}', 'REJECTED')">Reject</button>`);
    }

    return `
      <tr>
        <td class="font-monospace small"><span class="d-inline-block text-truncate" style="max-width:110px;" title="${e(r.id)}">${e(r.id)}</span></td>
        <td><span class="fw-semibold">${e(r.patientName || r.recipient_name || 'Requester not listed')}</span><div class="small text-muted">${e(r.hospitalName || r.hospital || 'Hospital not specified')}</div></td>
        <td class="text-nowrap">${window.OBMS_UI.renderBloodBadge(r.bloodGroup || r.blood_group || '—')}</td>
        <td class="fw-bold text-nowrap">${e(String(r.unitsNeeded ?? r.unitsRequired ?? r.units ?? 1))}</td>
        <td class="text-nowrap">${window.OBMS_UI.renderUrgencyBadge(r.urgency || 'MEDIUM')}</td>
        <td class="text-nowrap">${window.OBMS_UI.renderStatusBadge(st)}</td>
        <td class="text-end text-nowrap"><div class="d-inline-flex gap-1">${actions.join('') || '<span class="text-muted small">—</span>'}</div></td>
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
  if (!window.confirm(`Update appointment status to ${nextStatus}?`)) return;
  try {
    await window.OBMS_API.updateAppointment(id, { appointmentStatus: nextStatus });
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
    const payload = {
      bloodBankId: document.getElementById('recDonBankId').value,
      donorId: document.getElementById('recDonDonorId').value.trim() || undefined,
      bloodGroup: document.getElementById('recDonBloodGroup').value,
      component: document.getElementById('recDonComponent').value,
      units: Number(document.getElementById('recDonUnits').value),
      donationDate: document.getElementById('recDonDate').value,
      status: document.getElementById('recDonStatus').value,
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
  if (!window.confirm(`Update blood request ${id} to ${nextStatus}?`)) return;
  try {
    await window.OBMS_API.updateBloodRequest(id, { status: nextStatus });
    window.OBMS_UI.showToast(`Blood request updated to ${nextStatus}.`, 'success');
    await loadStaffWorkspace();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to update blood request.', 'error');
  }
};
