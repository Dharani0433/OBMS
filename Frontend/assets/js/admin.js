/**
 * OBMS - Admin Governance Console
 * Real API management for KPI metrics, blood stock chart, users/staff provisioning & moderation,
 * blood bank verification, requests/donations oversight, and audit logs.
 */

let adminChartInstance = null;
let cachedUsers = [];
let cachedBanks = [];
let cachedRequests = [];
let cachedDonations = [];

document.addEventListener('DOMContentLoaded', async () => {
  if (!window.OBMS_AUTH.requireAuth(['ADMIN'])) return;

  bindAdminEvents();
  await loadAdminConsole();
});

function bindAdminEvents() {
  document.getElementById('adminRefreshBtn')?.addEventListener('click', loadAdminConsole);
  document.getElementById('adminRequestStatusFilter')?.addEventListener('change', renderRequestsTable);
  document.getElementById('adminUserSearch')?.addEventListener('input', loadUsersTable);
  document.getElementById('adminUserRoleFilter')?.addEventListener('change', loadUsersTable);
  document.getElementById('adminAuditEntityFilter')?.addEventListener('change', loadAuditLogsTable);

  document.getElementById('provisionUserForm')?.addEventListener('submit', handleProvisionUser);
  document.getElementById('moderateUserForm')?.addEventListener('submit', handleModerateUser);
  document.getElementById('createBloodBankForm')?.addEventListener('submit', handleCreateBloodBank);
}

async function loadAdminConsole() {
  await Promise.all([
    loadHealthIndicator(),
    loadAdminMetrics(),
    loadInventoryChart(),
    loadBloodBanksPanel(),
    loadUsersTable(),
    loadRequestsPanel(),
    loadDonationsPanel(),
    loadAuditLogsTable()
  ]);
}

async function loadHealthIndicator() {
  const badge = document.getElementById('adminSystemHealthBadge');
  if (!badge) return;

  try {
    const [res, authCfg] = await Promise.all([
      window.OBMS_API.getHealth(),
      window.OBMS_API.getAuthConfig().catch(() => null)
    ]);
    const dbMode = String(res?.services?.databaseMode || res?.database?.mode || 'unknown').toUpperCase();
    const authMode = authCfg?.firebaseAuthEnabled ? 'Firebase Auth' : 'JWT Auth';
    const isOnline = res?.success !== false;

    badge.className = `badge px-3 py-2 border ${isOnline ? 'bg-success-subtle text-success border-success' : 'bg-warning-subtle text-warning border-warning'}`;
    badge.innerHTML = `<i class="fa-solid fa-circle me-1" style="font-size:0.6rem;"></i> DB: ${window.OBMS_UI.escapeHtml(dbMode)} | ${window.OBMS_UI.escapeHtml(authMode)}`;
  } catch (_) {
    badge.className = 'badge bg-danger-subtle text-danger border border-danger px-3 py-2';
    badge.innerHTML = '<i class="fa-solid fa-circle-xmark me-1"></i> Backend Unavailable';
  }
}

async function loadAdminMetrics() {
  try {
    const stats = await window.OBMS_API.getAdminStats();
    document.getElementById('adminTotalUsers').textContent = stats.totalUsers ?? 0;
    document.getElementById('adminTotalDonors').textContent = stats.totalDonors ?? 0;
    document.getElementById('adminTotalRecipients').textContent = stats.totalRecipients ?? 0;
    document.getElementById('adminBloodBanks').textContent = stats.totalBloodBanks ?? stats.bloodBanks ?? 0;
    document.getElementById('adminBloodUnits').textContent = stats.totalBloodUnits ?? stats.bloodUnits ?? 0;
    document.getElementById('adminPendingRequests').textContent = stats.pendingRequests ?? 0;
    document.getElementById('adminEmergencyRequests').textContent = stats.emergencyRequests ?? 0;
    document.getElementById('adminCompletedDonations').textContent = stats.completedDonations ?? 0;
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to load admin KPI statistics.', 'error');
  }
}

async function loadInventoryChart() {
  const canvas = document.getElementById('inventoryChart');
  if (!canvas || typeof Chart === 'undefined') return;

  const bloodGroups = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
  const counts = Object.fromEntries(bloodGroups.map((g) => [g, 0]));

  try {
    const res = await window.OBMS_API.getAdminInventory({ limit: 500 });
    const items = Array.isArray(res) ? res : (res?.data || []);
    const now = Date.now();

    items.forEach((item) => {
      const status = String(item.status || '').toUpperCase();
      if (status !== 'AVAILABLE') return;
      if (item.screeningStatus === 'PENDING_SCREENING') return;
      const exp = item.expiryDate ? Date.parse(item.expiryDate) : NaN;
      if (!Number.isNaN(exp) && exp < now) return;

      const bg = String(item.bloodGroup || item.blood_group || '').toUpperCase();
      if (counts[bg] !== undefined) {
        counts[bg] += Number(item.unitsAvailable ?? item.quantity ?? item.units_available ?? 0);
      }
    });
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Unable to load inventory distribution chart.', 'error');
  }

  if (adminChartInstance) {
    adminChartInstance.destroy();
    adminChartInstance = null;
  }

  adminChartInstance = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels: bloodGroups,
      datasets: [{
        label: 'Available Units',
        data: bloodGroups.map((g) => counts[g]),
        backgroundColor: '#C41E3A',
        borderRadius: 6
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        y: { beginAtZero: true, ticks: { precision: 0 } },
        x: { grid: { display: false } }
      }
    }
  });
}

async function loadBloodBanksPanel() {
  const container = document.getElementById('adminBanksTable');
  window.OBMS_UI.UIState.renderLoading(container, 'Loading blood banks...');

  try {
    const res = await window.OBMS_API.getBloodBanks({ limit: 200 });
    cachedBanks = Array.isArray(res) ? res : (res?.data || []);
    populateBankSelects();
    renderBanksTable();
  } catch (err) {
    window.OBMS_UI.UIState.renderError(container, err.message || 'Unable to load blood banks.');
  }
}

function populateBankSelects() {
  const e = window.OBMS_UI.escapeHtml;
  const opts = '<option value="">None / Global</option>' + cachedBanks.map((b) =>
    `<option value="${e(b.id)}">${e(b.name || b.id)} (${e(b.address?.city || b.city || 'Facility')})</option>`
  ).join('');

  const provSel = document.getElementById('provBloodBankId');
  const modSel = document.getElementById('modUserBankId');
  if (provSel) provSel.innerHTML = opts;
  if (modSel) modSel.innerHTML = opts;
}

function renderBanksTable() {
  const container = document.getElementById('adminBanksTable');
  if (!cachedBanks.length) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No Blood Banks', 'Register a verified blood bank facility to get started.');
    return;
  }

  const e = window.OBMS_UI.escapeHtml;
  const rows = cachedBanks.map((b) => {
    const verified = b.isVerified === true;
    const opStatus = String(b.operatingStatus || (b.isActive === false ? 'CLOSED' : 'OPEN')).toUpperCase();
    const safeId = e(b.id);
    const city = b.address?.city || b.city || '—';
    const nextOp = opStatus === 'OPEN' ? 'CLOSED' : 'OPEN';

    return `
      <tr>
        <td class="font-monospace small">${safeId}</td>
        <td><span class="fw-semibold">${e(b.name || 'Unnamed Bank')}</span><div class="small text-muted">${e(city)}</div></td>
        <td class="small">${e(b.contactNumber || b.phone || '—')}</td>
        <td>${window.OBMS_UI.renderStatusBadge(verified ? 'VERIFIED' : 'UNVERIFIED')}</td>
        <td>${window.OBMS_UI.renderStatusBadge(opStatus)}</td>
        <td class="text-end">
          <div class="d-inline-flex gap-1">
            <button type="button" class="btn btn-xs ${verified ? 'btn-outline-warning' : 'btn-outline-success'} py-0 px-2"
              onclick="adminToggleBankVerify('${safeId}', ${!verified})">
              ${verified ? 'Unverify' : 'Verify'}
            </button>
            <button type="button" class="btn btn-xs btn-outline-secondary py-0 px-2"
              onclick="adminToggleBankOpStatus('${safeId}', '${nextOp}')">
              Set ${nextOp}
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr>
            <th>Facility ID</th>
            <th>Name &amp; City</th>
            <th>Contact</th>
            <th>Verification</th>
            <th>Status</th>
            <th class="text-end">Governance</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

async function loadUsersTable() {
  const container = document.getElementById('adminUsersTable');
  window.OBMS_UI.UIState.renderLoading(container, 'Loading user registry...');

  const search = document.getElementById('adminUserSearch')?.value.trim() || '';
  const role = document.getElementById('adminUserRoleFilter')?.value || '';

  try {
    const res = await window.OBMS_API.getAdminUsers({ search, role });
    cachedUsers = Array.isArray(res) ? res : (res?.data || []);

    if (!cachedUsers.length) {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Users Found', 'Try adjusting the search or role filter.');
      return;
    }

    const e = window.OBMS_UI.escapeHtml;
    const rows = cachedUsers.map((u) => {
      const safeId = e(u.id);
      const isActive = u.isActive !== false;
      const verified = u.isVerified !== false;

      return `
        <tr>
          <td>
            <div class="fw-semibold text-dark">${e(u.name || 'User')}</div>
            <div class="small text-muted">${e(u.email || '—')}</div>
          </td>
          <td><span class="badge bg-light text-dark border">${e(u.role || 'DONOR')}</span></td>
          <td class="font-monospace small">${e(u.bloodBankId || '—')}</td>
          <td>
            ${window.OBMS_UI.renderStatusBadge(isActive ? 'ACTIVE' : 'INACTIVE')}
            ${verified ? '' : '<span class="badge bg-warning-subtle text-warning border ms-1">UNVERIFIED</span>'}
          </td>
          <td class="small text-muted">${e(u.joined || (u.createdAt ? String(u.createdAt).slice(0, 10) : '—'))}</td>
          <td class="text-end">
            <div class="d-inline-flex gap-1">
              <button type="button" class="btn btn-xs btn-outline-primary py-0 px-2" onclick="openModerateUserModal('${safeId}')">Manage</button>
              <button type="button" class="btn btn-xs ${isActive ? 'btn-outline-danger' : 'btn-outline-success'} py-0 px-2"
                onclick="adminQuickToggleActive('${safeId}', ${!isActive})">
                ${isActive ? 'Suspend' : 'Activate'}
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');

    container.innerHTML = `
      <div class="table-responsive">
        <table class="obms-table">
          <thead>
            <tr>
              <th>User</th>
              <th>Role</th>
              <th>Assigned Bank</th>
              <th>Status</th>
              <th>Joined</th>
              <th class="text-end">Actions</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  } catch (err) {
    window.OBMS_UI.UIState.renderError(container, err.message || 'Failed to load users.');
  }
}

async function loadRequestsPanel() {
  const container = document.getElementById('adminRequestsTable');
  window.OBMS_UI.UIState.renderLoading(container, 'Loading blood requests...');
  try {
    const res = await window.OBMS_API.getAdminBloodRequests({ limit: 100 });
    cachedRequests = Array.isArray(res) ? res : (res?.data || []);
    renderRequestsTable();
  } catch (err) {
    window.OBMS_UI.UIState.renderError(container, err.message || 'Unable to load blood requests.');
  }
}

function renderRequestsTable() {
  const container = document.getElementById('adminRequestsTable');
  const filter = document.getElementById('adminRequestStatusFilter')?.value || '';
  const list = filter
    ? cachedRequests.filter((r) => String(r.status || '').toUpperCase() === filter)
    : cachedRequests;

  if (!list.length) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No Blood Requests', 'No requests match the selected filter.');
    return;
  }

  const e = window.OBMS_UI.escapeHtml;
  const rows = list.map((r) => {
    const st = String(r.status || 'PENDING').toUpperCase();
    const safeId = e(r.id);
    const actions = [];
    if (st === 'PENDING') {
      actions.push(`<button type="button" class="btn btn-xs btn-outline-primary py-0 px-2" onclick="adminUpdateRequest('${safeId}', 'APPROVED')">Approve</button>`);
      actions.push(`<button type="button" class="btn btn-xs btn-outline-danger py-0 px-2" onclick="adminUpdateRequest('${safeId}', 'REJECTED')">Reject</button>`);
    } else if (st === 'APPROVED') {
      actions.push(`<button type="button" class="btn btn-xs btn-outline-success py-0 px-2" onclick="adminUpdateRequest('${safeId}', 'FULFILLED')">Fulfill</button>`);
      actions.push(`<button type="button" class="btn btn-xs btn-outline-danger py-0 px-2" onclick="adminUpdateRequest('${safeId}', 'REJECTED')">Reject</button>`);
    }

    return `
      <tr>
        <td><span class="fw-semibold">${e(r.patientName || 'Patient')}</span><div class="small text-muted">${e(r.hospitalName || r.hospital || '—')}</div></td>
        <td>${window.OBMS_UI.renderBloodBadge(r.bloodGroup || r.blood_group || '—')}</td>
        <td class="fw-bold">${e(String(r.unitsNeeded ?? r.unitsRequired ?? r.units ?? 1))}</td>
        <td>${window.OBMS_UI.renderUrgencyBadge(r.urgency || 'MEDIUM')}</td>
        <td>${window.OBMS_UI.renderStatusBadge(st)}</td>
        <td class="text-end"><div class="d-inline-flex gap-1">${actions.join('') || '<span class="text-muted small">—</span>'}</div></td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr>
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

async function loadDonationsPanel() {
  const container = document.getElementById('adminDonationsTable');
  window.OBMS_UI.UIState.renderLoading(container, 'Loading donations ledger...');

  try {
    const res = await window.OBMS_API.getAdminDonations({ limit: 100 });
    cachedDonations = Array.isArray(res) ? res : (res?.data || []);
    if (!cachedDonations.length) {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Donations', 'No donation records exist in the database yet.');
      return;
    }

    const e = window.OBMS_UI.escapeHtml;
    const rows = cachedDonations.map((d) => `
      <tr>
        <td class="font-monospace small">${e(d.id)}</td>
        <td class="font-monospace small">${e(d.donorId || 'Walk-In')}</td>
        <td>${window.OBMS_UI.renderBloodBadge(d.bloodGroup || d.blood_group || '—')}</td>
        <td>${e(d.component || d.componentType || 'WHOLE_BLOOD')}</td>
        <td class="fw-bold">${e(String(d.units ?? d.quantity ?? 1))}</td>
        <td>${e(String(d.donationDate || d.donation_date || '—').slice(0, 10))}</td>
        <td>${window.OBMS_UI.renderStatusBadge(d.status || d.donationStatus || 'COMPLETED')}</td>
      </tr>
    `).join('');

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
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  } catch (err) {
    window.OBMS_UI.UIState.renderError(container, err.message || 'Unable to load donations ledger.');
  }
}

async function loadAuditLogsTable() {
  const container = document.getElementById('adminAuditLogsTable');
  window.OBMS_UI.UIState.renderLoading(container, 'Loading audit logs...');
  const entity = document.getElementById('adminAuditEntityFilter')?.value || '';

  try {
    const res = await window.OBMS_API.getAdminAuditLogs({ entity, limit: 100 });
    const logs = Array.isArray(res) ? res : (res?.data || []);
    if (!logs.length) {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Audit Logs', 'Security and governance events will appear here.');
      return;
    }

    const e = window.OBMS_UI.escapeHtml;
    const rows = logs.map((log) => `
      <tr>
        <td class="small text-muted">${e(log.createdAt ? String(log.createdAt).replace('T', ' ').slice(0, 19) : '—')}</td>
        <td class="font-monospace small">${e(log.action || 'EVENT')}</td>
        <td class="small">${e(log.entity || '—')} <span class="text-muted font-monospace">${e(log.entityId || '')}</span></td>
        <td class="font-monospace small">${e(log.userId || 'SYSTEM')}</td>
        <td class="small text-muted">${e(log.metadata ? JSON.stringify(log.metadata) : '—')}</td>
      </tr>
    `).join('');

    container.innerHTML = `
      <div class="table-responsive">
        <table class="obms-table">
          <thead>
            <tr>
              <th>Timestamp (UTC)</th>
              <th>Action</th>
              <th>Target</th>
              <th>Actor</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  } catch (err) {
    window.OBMS_UI.UIState.renderError(container, err.message || 'Unable to load audit logs.');
  }
}

/* ==========================================================================
   Governance Mutations (All Confirmed)
   ========================================================================== */

async function handleProvisionUser(e) {
  e.preventDefault();
  const role = document.getElementById('provRole').value;
  const bankId = document.getElementById('provBloodBankId').value || undefined;
  if ((role === 'STAFF' || role === 'BLOOD_BANK') && !bankId) {
    window.OBMS_UI.showToast('Assign a Blood Bank facility for STAFF or BLOOD_BANK accounts.', 'error');
    return;
  }

  const btn = document.getElementById('provSubmitBtn');
  btn.disabled = true;

  try {
    await window.OBMS_API.provisionUser({
      name: document.getElementById('provName').value.trim(),
      phone: document.getElementById('provPhone').value.trim(),
      email: document.getElementById('provEmail').value.trim(),
      password: document.getElementById('provPassword').value,
      role,
      bloodBankId: bankId,
      isVerified: document.getElementById('provIsVerified').checked
    });

    window.OBMS_UI.closeModal('provisionUserModal');
    document.getElementById('provisionUserForm').reset();
    window.OBMS_UI.showToast('User provisioned and audited successfully.', 'success');
    await Promise.all([loadUsersTable(), loadAdminMetrics(), loadAuditLogsTable()]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to provision user.', 'error');
  } finally {
    btn.disabled = false;
  }
}

window.openModerateUserModal = function (userId) {
  const user = cachedUsers.find((u) => u.id === userId);
  if (!user) return;
  document.getElementById('modUserId').value = user.id;
  document.getElementById('modUserSummary').textContent = `${user.name || 'User'} (${user.email || user.id})`;
  document.getElementById('modUserRole').value = String(user.role || 'DONOR').toUpperCase();
  document.getElementById('modUserBankId').value = user.bloodBankId || '';
  document.getElementById('modUserActive').checked = user.isActive !== false;
  document.getElementById('modUserVerified').checked = user.isVerified !== false;
  window.OBMS_UI.openModal('moderateUserModal');
};

async function handleModerateUser(e) {
  e.preventDefault();
  if (!window.confirm('Apply account role, verification, and status updates?')) return;

  const btn = document.getElementById('modUserSubmitBtn');
  btn.disabled = true;

  try {
    const id = document.getElementById('modUserId').value;
    await window.OBMS_API.updateAdminUser(id, {
      role: document.getElementById('modUserRole').value,
      bloodBankId: document.getElementById('modUserBankId').value || null,
      isActive: document.getElementById('modUserActive').checked,
      isVerified: document.getElementById('modUserVerified').checked
    });

    window.OBMS_UI.closeModal('moderateUserModal');
    window.OBMS_UI.showToast('User governance update saved.', 'success');
    await Promise.all([loadUsersTable(), loadAuditLogsTable()]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to update user.', 'error');
  } finally {
    btn.disabled = false;
  }
}

window.adminQuickToggleActive = async function (id, nextActive) {
  const verb = nextActive ? 'reactivate' : 'suspend (and revoke sessions for)';
  if (!window.confirm(`Are you sure you want to ${verb} user ${id}?`)) return;
  try {
    await window.OBMS_API.updateAdminUser(id, { isActive: nextActive });
    window.OBMS_UI.showToast(`User ${nextActive ? 'activated' : 'suspended'}.`, 'success');
    await Promise.all([loadUsersTable(), loadAuditLogsTable()]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Action failed.', 'error');
  }
};

async function handleCreateBloodBank(e) {
  e.preventDefault();
  const btn = document.getElementById('createBankSubmitBtn');
  btn.disabled = true;

  try {
    const city = document.getElementById('bankCity').value.trim();
    const state = document.getElementById('bankState').value.trim();
    const street = document.getElementById('bankStreet').value.trim();
    const pincode = document.getElementById('bankPincode').value.trim();

    await window.OBMS_API.createBloodBank({
      name: document.getElementById('bankName').value.trim(),
      city,
      contactNumber: document.getElementById('bankContact').value.trim(),
      email: document.getElementById('bankEmail').value.trim() || undefined,
      operatingStatus: document.getElementById('bankOpStatus').value,
      isVerified: document.getElementById('bankIsVerified').checked,
      address: { street, city, state, pincode }
    });

    window.OBMS_UI.closeModal('createBloodBankModal');
    document.getElementById('createBloodBankForm').reset();
    window.OBMS_UI.showToast('Blood bank registered successfully.', 'success');
    await Promise.all([loadBloodBanksPanel(), loadAdminMetrics(), loadAuditLogsTable()]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to create blood bank.', 'error');
  } finally {
    btn.disabled = false;
  }
}

window.adminToggleBankVerify = async function (id, nextVerified) {
  if (!window.confirm(`${nextVerified ? 'Verify' : 'Unverify'} blood bank ${id}?`)) return;
  try {
    await window.OBMS_API.updateBloodBank(id, { isVerified: nextVerified });
    window.OBMS_UI.showToast(`Blood bank marked ${nextVerified ? 'VERIFIED' : 'UNVERIFIED'}.`, 'success');
    await Promise.all([loadBloodBanksPanel(), loadAuditLogsTable()]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to update blood bank verification.', 'error');
  }
};

window.adminToggleBankOpStatus = async function (id, nextOp) {
  if (!window.confirm(`Set blood bank ${id} operating status to ${nextOp}?`)) return;
  try {
    await window.OBMS_API.updateBloodBank(id, { operatingStatus: nextOp });
    window.OBMS_UI.showToast(`Blood bank status set to ${nextOp}.`, 'success');
    await Promise.all([loadBloodBanksPanel(), loadAuditLogsTable()]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to update blood bank status.', 'error');
  }
};

window.adminUpdateRequest = async function (id, nextStatus) {
  if (!window.confirm(`Mark blood request ${id} as ${nextStatus}?`)) return;
  try {
    await window.OBMS_API.updateBloodRequest(id, { status: nextStatus });
    window.OBMS_UI.showToast(`Blood request updated to ${nextStatus}.`, 'success');
    await Promise.all([loadRequestsPanel(), loadAdminMetrics(), loadAuditLogsTable()]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to update blood request.', 'error');
  }
};
