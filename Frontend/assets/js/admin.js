/**
 * OBMS - Admin Governance Console
 * Bounded Chart.js visualization, multi-view sidebar navigation, scroll-stable updates,
 * and real API governance across overview, users, blood banks, inventory, requests,
 * donations, appointments, audit logs, notifications, and profile settings.
 */

let adminChartInstance = null;
let activeAdminView = 'overview';
let adminAutoRefreshTimer = null;
let cachedUsers = [];
let cachedBanks = [];
let cachedOrgs = [];
let cachedInventory = [];
let cachedRequests = [];
let cachedDonations = [];
let cachedAppointments = [];
let cachedAuditLogs = [];
let auditCurrentPage = 1;
const AUDIT_PAGE_SIZE = 20;
let cachedStats = null;

const VIEW_METADATA = {
  overview: {
    title: 'Admin Overview',
    subtitle: 'Cleared stock, facility verification, and operations governance'
  },
  users: {
    title: 'Users & Staff',
    subtitle: 'Provision accounts, assign blood banks, and manage access'
  },
  banks: {
    title: 'Blood Banks Registry',
    subtitle: 'Verify operational facilities and distinguish test registrations'
  },
  organizations: {
    title: 'Organization Onboarding',
    subtitle: 'Review blood bank & hospital applications, issue corrections, or suspend access'
  },
  'org-operations': {
    title: 'Organization Operations',
    subtitle: 'Inspect verified blood bank & hospital operations under ADMIN governance'
  },
  inventory: {
    title: 'Inventory Monitoring',
    subtitle: 'Monitor cleared available units alongside active & expired quarantine'
  },
  requests: {
    title: 'Blood Requests',
    subtitle: 'Review requisitions, approve allocations, and monitor urgency'
  },
  donations: {
    title: 'Donations Ledger',
    subtitle: 'Track recorded whole blood and component collections'
  },
  appointments: {
    title: 'Appointments',
    subtitle: 'Coordinate scheduled donor appointments across facilities'
  },
  'audit-logs': {
    title: 'Audit Logs',
    subtitle: 'Backend-recorded history of authentication, governance, and clinical events'
  },
  notifications: {
    title: 'Notifications',
    subtitle: 'System alerts and unread governance updates'
  },
  profile: {
    title: 'Profile & Settings',
    subtitle: 'Manage administrator details and active session security'
  }
};

function formatUnits(count) {
  const n = Number(count) || 0;
  return `${n} ${n === 1 ? 'unit' : 'units'}`;
}

function formatBatches(count) {
  const n = Number(count) || 0;
  return `${n} ${n === 1 ? 'batch' : 'batches'}`;
}

const AUDIT_ACTION_LABELS = {
  PROVISION_ADMIN_FIREBASE: 'Administrator account created',
  ADMIN_PROVISIONED_USER: 'User account provisioned',
  ADMIN_UPDATE_USER: 'User governance updated',
  REGISTER_USER: 'User registered',
  FIREBASE_SYNC_NEW_USER: 'Firebase user synced',
  USER_LOGIN: 'User signed in',
  USER_LOGOUT: 'User signed out',
  CREATE_BLOOD_BANK: 'Blood bank registered',
  UPDATE_BLOOD_BANK: 'Blood bank updated',
  ADD_INVENTORY: 'Inventory batch added',
  UPDATE_INVENTORY: 'Inventory batch updated',
  RELEASE_INVENTORY: 'Quarantine batch cleared',
  DELETE_INVENTORY: 'Inventory batch deleted',
  CREATE_BLOOD_REQUEST: 'Blood request submitted',
  UPDATE_BLOOD_REQUEST: 'Blood request updated',
  CANCEL_BLOOD_REQUEST: 'Blood request cancelled',
  CREATE_DONATION: 'Donation recorded',
  UPDATE_DONATION: 'Donation status updated',
  CREATE_APPOINTMENT: 'Appointment scheduled',
  UPDATE_APPOINTMENT: 'Appointment updated',
  CONFIRMED_APPOINTMENT: 'Appointment confirmed',
  CANCELLED_APPOINTMENT: 'Appointment cancelled',
  RESCHEDULE_APPOINTMENT: 'Appointment rescheduled',
  RESPOND_BLOOD_REQUEST: 'Blood request response recorded',
  REFER_BLOOD_REQUEST: 'Blood request referred to verified facility',
  POST_REQUEST_MESSAGE: 'Request coordination message sent',
  CONFIRM_HOSPITAL_RECEIPT: 'Hospital unit receipt confirmed',
  APPLY_ORGANIZATION: 'Organization onboarding submitted',
  RESUBMIT_ORGANIZATION: 'Organization application resubmitted',
  VERIFY_ORGANIZATION: 'Organization verified & manager activated',
  REQUEST_CORRECTION_ORGANIZATION: 'Organization correction requested',
  REJECT_ORGANIZATION: 'Organization application rejected',
  SUSPEND_ORGANIZATION: 'Organization access suspended',
  REACTIVATE_ORGANIZATION: 'Organization access reactivated',
  UPDATE_ORGANIZATION_PROFILE: 'Organization profile updated',
  CREATE_ORG_INVITATION: 'Staff invitation issued',
  ACCEPT_ORG_INVITATION: 'Staff invitation accepted',
  REVOKE_ORG_INVITATION: 'Staff invitation revoked',
  REVOKE_ORG_MEMBER: 'Organization member revoked'
};

const AUDIT_ENTITY_LABELS = {
  users: 'Users',
  donors: 'Donors',
  organizations: 'Organizations',
  organizationInvitations: 'Invitations',
  organizationMembers: 'Org Members',
  bloodBanks: 'Blood Banks',
  bloodInventory: 'Blood Inventory',
  bloodRequests: 'Blood Requests',
  bloodRequestMessages: 'Request Messages',
  donations: 'Donations',
  appointments: 'Appointments',
  auditLogs: 'Audit Logs'
};

function formatAuditActionLabel(action) {
  const raw = String(action || '').trim();
  if (!raw) return 'System event recorded';
  if (AUDIT_ACTION_LABELS[raw]) return AUDIT_ACTION_LABELS[raw];
  const words = raw.toLowerCase().replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function formatAuditEntityLabel(entity) {
  const raw = String(entity || '').trim();
  if (!raw) return 'System';
  return AUDIT_ENTITY_LABELS[raw] || raw;
}

function formatAuditTimestamp(log) {
  const raw = log?.timestamp || log?.createdAt || null;
  if (!raw) return null;
  const parsed = Date.parse(String(raw));
  if (Number.isNaN(parsed)) return null;
  return `${new Date(parsed).toISOString().replace('T', ' ').slice(0, 16)} UTC`;
}

document.addEventListener('DOMContentLoaded', async () => {
  if (!window.OBMS_AUTH.requireAuth(['ADMIN'])) return;

  const adminUser = window.OBMS_AUTH.getCurrentUser();
  const welcomeNameEl = document.getElementById('adminWelcomeName');
  if (welcomeNameEl && adminUser?.name) {
    welcomeNameEl.textContent = String(adminUser.name).trim();
  }

  bindAdminEvents();
  const initialHash = String(window.location.hash || '').replace(/^#/, '');
  const initialView = VIEW_METADATA[initialHash] ? initialHash : 'overview';
  await switchAdminView(initialView, { updateHash: false, scrollTop: false, loadNow: false });
  await loadAdminConsole({ silent: false });
  startAutoRefresh();
});

window.addEventListener('beforeunload', () => {
  if (adminAutoRefreshTimer) {
    clearInterval(adminAutoRefreshTimer);
    adminAutoRefreshTimer = null;
  }
});

function startAutoRefresh() {
  if (adminAutoRefreshTimer) clearInterval(adminAutoRefreshTimer);
  adminAutoRefreshTimer = setInterval(() => {
    if (document.visibilityState === 'hidden') return;
    loadAdminConsole({ silent: true });
  }, 20000);
}

/**
 * Preserve user vertical scroll position across DOM updates during background refreshes.
 */
async function preserveScrollDuring(fn, shouldPreserve = true) {
  const prevY = window.scrollY;
  await fn();
  if (shouldPreserve && Math.abs(window.scrollY - prevY) > 1) {
    window.scrollTo({ top: prevY, behavior: 'instant' });
  }
}

function bindAdminEvents() {
  document.querySelectorAll('[data-admin-view-target]').forEach((link) => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const view = link.getAttribute('data-admin-view-target');
      switchAdminView(view, { updateHash: true, scrollTop: true, loadNow: true });
      const sidebar = document.querySelector('.dashboard-sidebar');
      const backdrop = document.querySelector('.sidebar-backdrop');
      if (sidebar) sidebar.classList.remove('show-mobile');
      if (backdrop) backdrop.classList.remove('show');
    });
  });

  window.addEventListener('hashchange', () => {
    const hashView = String(window.location.hash || '').replace(/^#/, '');
    if (VIEW_METADATA[hashView] && hashView !== activeAdminView) {
      switchAdminView(hashView, { updateHash: false, scrollTop: true, loadNow: true });
    }
  });

  document.getElementById('adminRefreshBtn')?.addEventListener('click', () => loadAdminConsole({ silent: true }));
  document.getElementById('adminRequestStatusFilter')?.addEventListener('change', renderRequestsTable);
  document.getElementById('adminBankVerifyFilter')?.addEventListener('change', renderBanksTable);
  document.getElementById('adminOrgStatusFilter')?.addEventListener('change', renderOrganizationsTable);
  document.getElementById('adminOrgOpsSelect')?.addEventListener('change', renderSelectedOrgOperations);
  document.getElementById('adminInvStatusFilter')?.addEventListener('change', renderInventoryTable);
  document.getElementById('adminInvGroupFilter')?.addEventListener('change', renderInventoryTable);
  document.getElementById('adminApptStatusFilter')?.addEventListener('change', renderAppointmentsTable);
  document.getElementById('adminUserSearch')?.addEventListener('input', () => loadUsersTable({ silent: true }));
  document.getElementById('adminUserRoleFilter')?.addEventListener('change', () => loadUsersTable({ silent: true }));
  document.getElementById('adminUserStatusFilter')?.addEventListener('change', () => loadUsersTable({ silent: true }));
  document.getElementById('adminUserVerifyFilter')?.addEventListener('change', () => loadUsersTable({ silent: true }));
  document.getElementById('adminAuditEntityFilter')?.addEventListener('change', () => { auditCurrentPage = 1; loadAuditLogsTable({ silent: true }); });
  document.getElementById('adminAuditStartDate')?.addEventListener('change', () => { auditCurrentPage = 1; loadAuditLogsTable({ silent: true }); });
  document.getElementById('adminAuditEndDate')?.addEventListener('change', () => { auditCurrentPage = 1; loadAuditLogsTable({ silent: true }); });
  document.getElementById('adminExportAuditCsvBtn')?.addEventListener('click', exportAdminAuditCsv);
  document.getElementById('adminLoadIntegrityBtn')?.addEventListener('click', loadAdminIntegrityDiagnostics);
  document.getElementById('adminMarkAllReadBtn')?.addEventListener('click', async () => {
    await window.OBMS_API.markAllNotificationsRead().catch(() => {});
    if (window.OBMS_UI?.initNotificationWidgets) await window.OBMS_UI.initNotificationWidgets({ force: true });
    window.OBMS_UI.showToast('All notifications marked read.', 'success');
  });
  document.getElementById('adminAuditSearch')?.addEventListener('input', () => { auditCurrentPage = 1; renderAuditLogsTable(); });
  document.getElementById('adminAuditPrevBtn')?.addEventListener('click', () => { if (auditCurrentPage > 1) { auditCurrentPage -= 1; renderAuditLogsTable(); } });
  document.getElementById('adminAuditNextBtn')?.addEventListener('click', () => { auditCurrentPage += 1; renderAuditLogsTable(); });

  document.getElementById('provisionUserForm')?.addEventListener('submit', handleProvisionUser);
  document.getElementById('moderateUserForm')?.addEventListener('submit', handleModerateUser);
  document.getElementById('deleteUserForm')?.addEventListener('submit', handlePermanentDeleteUser);
  document.getElementById('adminRefreshLifecycleBtn')?.addEventListener('click', () => loadAccountLifecyclePanel({ silent: false }));
  document.getElementById('createBloodBankForm')?.addEventListener('submit', handleCreateBloodBank);
  document.getElementById('adminProfileForm')?.addEventListener('submit', handleSaveAdminProfile);
  document.getElementById('confirmAdminLogoutBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('confirmAdminLogoutBtn');
    if (btn) btn.disabled = true;
    await window.OBMS_AUTH.logout();
  });
}

window.requestAdminLogout = function () {
  if (document.getElementById('adminLogoutModal') && window.OBMS_UI?.openModal) {
    window.OBMS_UI.openModal('adminLogoutModal');
  } else {
    window.OBMS_AUTH.logout();
  }
};

async function switchAdminView(viewName, { updateHash = true, scrollTop = false, loadNow = true } = {}) {
  const target = VIEW_METADATA[viewName] ? viewName : 'overview';
  activeAdminView = target;

  document.querySelectorAll('.admin-view').forEach((sec) => {
    const isMatch = sec.getAttribute('data-admin-view') === target;
    sec.classList.toggle('d-none', !isMatch);
  });

  document.querySelectorAll('[data-admin-view-target]').forEach((link) => {
    link.classList.toggle('active', link.getAttribute('data-admin-view-target') === target);
  });

  const meta = VIEW_METADATA[target];
  const titleEl = document.getElementById('adminViewTitle');
  const subEl = document.getElementById('adminViewSubtitle');
  if (titleEl) titleEl.textContent = meta.title;
  if (subEl) subEl.textContent = meta.subtitle;

  if (updateHash && window.location.hash !== `#${target}`) {
    history.replaceState(null, '', `#${target}`);
  }

  if (scrollTop) {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  if (loadNow) {
    await loadViewSpecificData(target, { silent: false });
  }
}

window.switchAdminView = switchAdminView;

async function loadViewSpecificData(view, { silent = true } = {}) {
  switch (view) {
    case 'overview':
      await Promise.all([
        loadAdminMetrics(),
        loadBloodBanksPanel({ silent }),
        loadInventoryDataAndChart({ silent }),
        loadRequestsPanel({ silent }),
        loadAuditLogsTable({ silent })
      ]);
      renderOverviewSummaries();
      break;
    case 'users':
      await Promise.all([loadBloodBanksPanel({ silent }), loadUsersTable({ silent }), loadAccountLifecyclePanel({ silent })]);
      break;
    case 'banks':
      await loadBloodBanksPanel({ silent });
      break;
    case 'organizations':
      await loadOrganizationsPanel({ silent });
      break;
    case 'org-operations':
      await loadAdminOrgOperations({ silent });
      break;
    case 'inventory':
      await Promise.all([loadBloodBanksPanel({ silent }), loadInventoryDataAndChart({ silent })]);
      break;
    case 'requests':
      await Promise.all([
        loadBloodBanksPanel({ silent }),
        loadInventoryDataAndChart({ silent }),
        loadRequestsPanel({ silent })
      ]);
      renderRequestsTable();
      break;
    case 'donations':
      await loadDonationsPanel({ silent });
      break;
    case 'appointments':
      await loadAppointmentsPanel({ silent });
      break;
    case 'audit-logs':
      await loadAuditLogsTable({ silent });
      break;
    case 'notifications':
      if (window.OBMS_UI && typeof window.OBMS_UI.refreshNotifications === 'function') {
        await window.OBMS_UI.refreshNotifications();
      }
      break;
    case 'profile':
      await loadAdminProfile();
      break;
  }
}

async function loadAdminConsole({ silent = false } = {}) {
  await preserveScrollDuring(async () => {
    await Promise.all([
      loadHealthIndicator(),
      loadAdminMetrics(),
      loadBloodBanksPanel({ silent }),
      loadInventoryDataAndChart({ silent }),
      loadRequestsPanel({ silent }),
      loadAuditLogsTable({ silent })
    ]);
    renderOverviewSummaries();
    if (cachedRequests.length) renderRequestsTable();
    if (activeAdminView !== 'overview') {
      await loadViewSpecificData(activeAdminView, { silent: true });
    }
  }, silent);
}

async function loadHealthIndicator() {
  const badge = document.getElementById('adminSystemHealthBadge');
  if (!badge) return;

  try {
    const [res, authCfg] = await Promise.all([
      window.OBMS_API.getHealth(),
      window.OBMS_AUTH.initFirebaseAuthIfEnabled().catch(() => null)
    ]);
    const dbMode = String(res?.services?.databaseMode || res?.database?.mode || 'unknown').toUpperCase();
    const authMode = authCfg?.firebaseAuthEnabled ? 'Firebase Auth' : 'JWT Auth';
    const isOnline = res?.success !== false;

    badge.className = `topbar-status-pill ${isOnline ? 'status-online' : 'status-warning'}`;
    badge.innerHTML = `<i class="fa-solid fa-circle" style="font-size:0.55rem;"></i> DB: ${window.OBMS_UI.escapeHtml(dbMode)} | ${window.OBMS_UI.escapeHtml(authMode)}`;
  } catch (_) {
    badge.className = 'topbar-status-pill status-error';
    badge.innerHTML = '<i class="fa-solid fa-circle-xmark"></i> Backend Unavailable';
  }
}

async function loadAdminMetrics() {
  try {
    const stats = await window.OBMS_API.getAdminStats();
    cachedStats = stats;

    const totalBanks = stats.registeredBloodBanks ?? stats.totalBloodBanks ?? stats.bloodBanks ?? 0;
    const verifiedBanks = stats.verifiedBloodBanks ?? totalBanks;
    const unverifiedBanks = stats.unverifiedBloodBanks ?? Math.max(0, totalBanks - verifiedBanks);
    const activeQuarantinedUnits = stats.activeQuarantinedUnits ?? stats.quarantinedBloodUnits ?? 0;
    const emergencyCount = stats.emergencyRequests ?? 0;

    document.getElementById('adminTotalUsers').textContent = stats.totalUsers ?? 0;
    document.getElementById('adminTotalDonors').textContent = stats.donorProfilesCount ?? stats.totalDonors ?? 0;
    document.getElementById('adminTotalRecipients').textContent = stats.requestParticipantsCount ?? stats.totalRecipients ?? 0;
    const publicChip = document.getElementById('adminTotalPublicUsers');
    if (publicChip) {
      publicChip.textContent = `${stats.totalPublicUsers ?? 0} public`;
    }
    document.getElementById('adminVerifiedBanks').textContent = verifiedBanks;
    document.getElementById('adminBloodBanks').textContent = totalBanks;

    const unverifiedChip = document.getElementById('adminUnverifiedBanksChip');
    if (unverifiedChip) {
      unverifiedChip.textContent = `${unverifiedBanks} unverified`;
    }

    document.getElementById('adminBloodUnits').textContent = stats.totalBloodUnits ?? stats.bloodUnits ?? 0;
    document.getElementById('adminQuarantinedUnits').textContent = formatUnits(activeQuarantinedUnits);
    document.getElementById('adminPendingRequests').textContent = stats.pendingRequests ?? 0;
    document.getElementById('adminEmergencyRequests').textContent = emergencyCount;

    const emergencyChip = document.getElementById('adminEmergencyChip');
    if (emergencyChip) {
      emergencyChip.className = emergencyCount > 0 ? 'metric-chip-alert' : 'metric-chip-neutral';
    }

    const schedEl = document.getElementById('adminScheduledAppointments');
    if (schedEl) schedEl.textContent = stats.scheduledAppointments ?? 0;
    const donEl = document.getElementById('adminCompletedDonations');
    if (donEl) donEl.textContent = stats.completedDonations ?? 0;
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to load admin KPI statistics.', 'error');
  }
}

async function loadInventoryDataAndChart({ silent = false } = {}) {
  const container = document.getElementById('adminInventoryTable');
  if (!silent && container && !container.innerHTML.trim()) {
    window.OBMS_UI.UIState.renderLoading(container, 'Loading inventory ledger...');
  }

  try {
    const res = await window.OBMS_API.getAdminInventory({ limit: 500 });
    cachedInventory = Array.isArray(res) ? res : (res?.data || []);
    renderInventoryChart(cachedInventory);
    renderInventoryTable();
    if (cachedRequests.length) renderRequestsTable();
  } catch (err) {
    renderInventoryChart([]);
    if (container) {
      window.OBMS_UI.UIState.renderError(container, 'Unable to Load Inventory', err.message || 'Inventory fetch failed.');
    }
  }
}

function renderInventoryChart(items) {
  const canvas = document.getElementById('inventoryChart');
  const wrapper = document.getElementById('inventoryChartWrapper');
  const emptyBox = document.getElementById('inventoryChartEmpty');
  if (!canvas || !wrapper || !emptyBox) return;

  const bloodGroups = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
  const counts = Object.fromEntries(bloodGroups.map((g) => [g, 0]));
  const verifiedBankIds = new Set(cachedBanks.filter((b) => b.isVerified === true && b.isActive !== false).map((b) => b.id));
  const enforceVerifiedBanks = cachedBanks.length > 0;
  const now = Date.now();

  (items || []).forEach((item) => {
    const status = String(item.status || '').toUpperCase();
    if (status !== 'AVAILABLE') return;
    if (item.screeningStatus !== 'CLEARED') return;
    if (enforceVerifiedBanks && !verifiedBankIds.has(item.bloodBankId)) return;
    const exp = item.expiryDate ? Date.parse(item.expiryDate) : NaN;
    if (!Number.isNaN(exp) && exp < now) return;

    const bg = String(item.bloodGroup || item.blood_group || '').toUpperCase();
    if (counts[bg] !== undefined) {
      counts[bg] += Number(item.unitsAvailable ?? item.quantity ?? item.units_available ?? 0);
    }
  });

  const series = bloodGroups.map((g) => counts[g]);
  const totalUnits = series.reduce((sum, v) => sum + v, 0);

  if (totalUnits <= 0) {
    if (adminChartInstance) {
      adminChartInstance.destroy();
      adminChartInstance = null;
    }
    wrapper.classList.add('d-none');
    emptyBox.classList.remove('d-none');
    const zeroGrid = document.getElementById('inventoryZeroGroupGrid');
    if (zeroGrid) {
      zeroGrid.innerHTML = bloodGroups.map((g) => `
        <div class="zero-stock-group-pill">
          <span class="zero-stock-group-label">${g}</span>
          <span class="zero-stock-group-val">${formatUnits(0)}</span>
        </div>
      `).join('');
    }
    return;
  }

  emptyBox.classList.add('d-none');
  wrapper.classList.remove('d-none');

  if (typeof Chart === 'undefined') return;

  if (adminChartInstance && adminChartInstance.canvas === canvas) {
    adminChartInstance.data.datasets[0].data = series;
    adminChartInstance.update('none');
    return;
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
        data: series,
        backgroundColor: ['#C1121F', '#DC2626', '#334155', '#64748B', '#9B111E', '#475569', '#EF4444', '#1E293B'],
        borderRadius: 6,
        maxBarThickness: 36
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: { legend: { display: false } },
      scales: {
        y: { beginAtZero: true, ticks: { precision: 0 } },
        x: { grid: { display: false } }
      }
    }
  });
}

function renderOverviewSummaries() {
  const facilityEl = document.getElementById('adminFacilitySummary');
  if (facilityEl) {
    const activeBanks = cachedBanks.filter((b) => b.isActive !== false);
    const verifiedOpen = activeBanks.filter((b) => b.isVerified === true && String(b.operatingStatus || 'OPEN').toUpperCase() === 'OPEN').length;
    const verifiedClosed = activeBanks.filter((b) => b.isVerified === true && String(b.operatingStatus || 'OPEN').toUpperCase() !== 'OPEN').length;
    const unverifiedCount = activeBanks.filter((b) => b.isVerified !== true).length;
    const testFixturesCount = activeBanks.filter((b) => b.isTestFacility === true).length;

    facilityEl.innerHTML = `
      <div class="summary-kv-list">
        <div class="summary-kv-row">
          <span class="summary-kv-label">Verified Operational Facilities (Open)</span>
          <span class="summary-kv-value text-success">${verifiedOpen}</span>
        </div>
        <div class="summary-kv-row">
          <span class="summary-kv-label">Verified Facilities (Closed)</span>
          <span class="summary-kv-value">${verifiedClosed}</span>
        </div>
        <div class="summary-kv-row">
          <span class="summary-kv-label">Unverified / Pending Verification</span>
          <span class="summary-kv-value text-warning">${unverifiedCount}</span>
        </div>
        <div class="summary-kv-row">
          <span class="summary-kv-label">Total Active Registered Records</span>
          <span class="summary-kv-value">${activeBanks.length}${testFixturesCount ? ` <small class="text-muted">(${testFixturesCount} test fixture)</small>` : ''}</span>
        </div>
      </div>
    `;
  }

  const quarantineEl = document.getElementById('adminQuarantineSummary');
  if (quarantineEl) {
    // Authoritative calculation: read normalized backend summary fields first so KPI & summary never diverge.
    let clearedUnits = cachedStats?.clearedAvailableUnits ?? cachedStats?.totalBloodUnits;
    let activeQuarantinedUnits = cachedStats?.activeQuarantinedUnits ?? cachedStats?.quarantinedBloodUnits;
    let activeQuarantinedBatches = cachedStats?.activeQuarantinedBatches ?? cachedStats?.quarantinedBatches;
    let expiredQuarantinedUnits = cachedStats?.expiredQuarantinedUnits;
    let expiredQuarantinedBatches = cachedStats?.expiredQuarantinedBatches;
    let expiredClearedUnits = cachedStats?.expiredClearedUnits;
    let expiredClearedBatches = cachedStats?.expiredClearedBatches;

    const hasBackendBreakdown =
      clearedUnits !== undefined &&
      activeQuarantinedUnits !== undefined &&
      expiredQuarantinedUnits !== undefined;

    if (!hasBackendBreakdown) {
      clearedUnits = 0;
      activeQuarantinedUnits = 0;
      activeQuarantinedBatches = 0;
      expiredQuarantinedUnits = 0;
      expiredQuarantinedBatches = 0;
      expiredClearedUnits = 0;
      expiredClearedBatches = 0;
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const todayTime = today.getTime();

      cachedInventory.forEach((item) => {
        const rawStatus = String(item.rawStatus || item.status || '').toUpperCase();
        const screeningStatus = String(item.screeningStatus || 'PENDING_SCREENING').toUpperCase();
        const qty = Number(item.unitsAvailable ?? item.quantity ?? 0);
        const exp = item.expiryDate ? Date.parse(item.expiryDate) : NaN;
        const isExpired = Boolean(item.isExpired) || (!Number.isNaN(exp) && exp < todayTime) || String(item.status || '').toUpperCase() === 'EXPIRED';
        const isUnscreenedOrQuarantined =
          Boolean(item.isQuarantinedOrUnscreened) ||
          rawStatus === 'QUARANTINE' ||
          rawStatus === 'PENDING_SCREENING' ||
          (rawStatus === 'AVAILABLE' && screeningStatus !== 'CLEARED');

        if (!isExpired && rawStatus === 'AVAILABLE' && screeningStatus === 'CLEARED') {
          clearedUnits += qty;
        } else if (!isExpired && isUnscreenedOrQuarantined) {
          activeQuarantinedBatches += 1;
          activeQuarantinedUnits += qty;
        } else if (isExpired && (rawStatus === 'QUARANTINE' || rawStatus === 'PENDING_SCREENING' || (rawStatus !== 'USED' && rawStatus !== 'DISCARDED' && screeningStatus !== 'CLEARED'))) {
          expiredQuarantinedBatches += 1;
          expiredQuarantinedUnits += qty;
        } else if (isExpired && rawStatus !== 'USED' && rawStatus !== 'DISCARDED') {
          expiredClearedBatches += 1;
          expiredClearedUnits += qty;
        }
      });
    }

    quarantineEl.innerHTML = `
      <div class="summary-kv-list">
        <div class="summary-kv-row">
          <span class="summary-kv-label">Screening-Cleared Active Stock</span>
          <span class="summary-kv-value text-success">${formatUnits(clearedUnits)}</span>
        </div>
        <div class="summary-kv-row">
          <span class="summary-kv-label">Active Quarantined (Unexpired)</span>
          <span class="summary-kv-value text-warning">${formatBatches(activeQuarantinedBatches)} &middot; ${formatUnits(activeQuarantinedUnits)}</span>
        </div>
        <div class="summary-kv-row">
          <span class="summary-kv-label">Expired Quarantined / Unscreened</span>
          <span class="summary-kv-value text-danger">${formatBatches(expiredQuarantinedBatches)} &middot; ${formatUnits(expiredQuarantinedUnits)}</span>
        </div>
        <div class="summary-kv-row">
          <span class="summary-kv-label">Expired Cleared / Other Stock</span>
          <span class="summary-kv-value text-muted">${formatBatches(expiredClearedBatches)} &middot; ${formatUnits(expiredClearedUnits)}</span>
        </div>
      </div>
    `;
  }
}

async function loadBloodBanksPanel({ silent = false } = {}) {
  const container = document.getElementById('adminBanksTable');
  if (!silent && container && !container.innerHTML.trim()) {
    window.OBMS_UI.UIState.renderLoading(container, 'Loading blood banks...');
  }

  try {
    const res = await window.OBMS_API.getBloodBanks({ limit: 200 });
    cachedBanks = Array.isArray(res) ? res : (res?.data || []);
    populateBankSelects();
    renderBanksTable();
    if (cachedRequests.length) renderRequestsTable();
  } catch (err) {
    if (container) {
      window.OBMS_UI.UIState.renderError(container, 'Failed to Load Blood Banks', err.message || 'Unable to load blood banks.');
    }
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
  if (!container) return;

  const verifyFilter = document.getElementById('adminBankVerifyFilter')?.value || '';
  const list = cachedBanks.filter((b) => {
    if (verifyFilter === 'VERIFIED') return b.isVerified === true;
    if (verifyFilter === 'UNVERIFIED') return b.isVerified !== true;
    return true;
  });

  if (!list.length) {
    if (!cachedBanks.length) {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Organizations Registered', 'No blood bank facilities are registered yet.');
    } else if (verifyFilter === 'VERIFIED') {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Verified Facilities Available', 'No blood banks have completed administrator verification yet.');
    } else {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Matching Search Results', 'No registered facilities match the selected verification filter.');
    }
    return;
  }

  const e = window.OBMS_UI.escapeHtml;
  const rows = list.map((b) => {
    const verified = b.isVerified === true;
    const opStatus = String(b.operatingStatus || (b.isActive === false ? 'CLOSED' : 'OPEN')).toUpperCase();
    const safeId = e(b.id);
    const city = b.address?.city || b.city || '—';
    const nextOp = opStatus === 'OPEN' ? 'CLOSED' : 'OPEN';
    const opLabel = opStatus === 'OPEN' ? 'Close Bank' : 'Reopen Bank';
    const isTest = b.isTestFacility === true;
    const testBadge = isTest
      ? ' <span class="badge bg-light text-muted border ms-1">TEST RECORD</span>'
      : '';
    const canToggleVerify = !(isTest && !verified);

    return `
      <tr>
        <td class="font-monospace small text-nowrap">${safeId}</td>
        <td><span class="fw-semibold">${e(b.name || 'Unnamed Bank')}</span>${testBadge}<div class="small text-muted">${e(city)}</div></td>
        <td class="small text-nowrap">${e(b.contactNumber || b.phone || '—')}</td>
        <td class="text-nowrap">${window.OBMS_UI.renderStatusBadge(verified ? 'VERIFIED' : 'UNVERIFIED')}</td>
        <td class="text-nowrap">${window.OBMS_UI.renderStatusBadge(opStatus)}</td>
        <td class="text-end text-nowrap">
          <div class="d-inline-flex gap-1 align-items-center flex-wrap justify-content-end">
            ${canToggleVerify ? `
              <button type="button" class="btn btn-table-action ${verified ? 'btn-outline-warning' : 'btn-outline-success'}"
                onclick="adminToggleBankVerify('${safeId}', ${!verified})">
                ${verified ? 'Unverify' : 'Verify'}
              </button>
            ` : '<span class="badge bg-light text-secondary border">Test record &mdash; cannot be verified</span>'}
            <button type="button" class="btn btn-table-action btn-outline-secondary"
              onclick="adminToggleBankOpStatus('${safeId}', '${nextOp}')">
              ${opLabel}
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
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

function formatReadableInventoryLabels(item) {
  const rawStatus = String(item.rawStatus || item.status || 'QUARANTINE').toUpperCase();
  const status = String(item.status || rawStatus).toUpperCase();
  const screeningStatus = String(item.screeningStatus || 'PENDING_SCREENING').toUpperCase();
  const isExpired = Boolean(item.isExpired) || status === 'EXPIRED';

  let scrLabel = 'Screening Pending';
  if (screeningStatus === 'CLEARED') scrLabel = 'TTI Cleared';
  else if (screeningStatus === 'FAILED') scrLabel = 'TTI Failed';

  let stLabel = status;
  if (isExpired && (rawStatus === 'QUARANTINE' || rawStatus === 'PENDING_SCREENING' || screeningStatus !== 'CLEARED')) {
    stLabel = 'Expired Quarantine';
  } else if (isExpired) {
    stLabel = 'Expired Cleared';
  } else if (rawStatus === 'QUARANTINE' || rawStatus === 'PENDING_SCREENING') {
    stLabel = 'Active Quarantine';
  } else if (status === 'AVAILABLE' && screeningStatus === 'CLEARED') {
    stLabel = 'Cleared Available';
  }

  return { rawStatus, status, screeningStatus, scrLabel, stLabel, isExpired };
}

function renderInventoryTable() {
  const container = document.getElementById('adminInventoryTable');
  if (!container) return;

  const statusFilter = document.getElementById('adminInvStatusFilter')?.value || '';
  const groupFilter = document.getElementById('adminInvGroupFilter')?.value || '';

  const list = cachedInventory.filter((item) => {
    const st = String(item.status || '').toUpperCase();
    const bg = String(item.bloodGroup || item.blood_group || '').toUpperCase();
    if (statusFilter && st !== statusFilter) return false;
    if (groupFilter && bg !== groupFilter) return false;
    return true;
  });

  if (!list.length) {
    if (!cachedInventory.length) {
      window.OBMS_UI.UIState.renderEmpty(container, 'Insufficient Eligible Stock', 'No inventory batches are recorded across facilities yet.');
    } else {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Matching Search Results', 'No blood inventory batches match the selected filters.');
    }
    return;
  }

  const bankNameMap = Object.fromEntries(cachedBanks.map((b) => [b.id, b.name]));
  const e = window.OBMS_UI.escapeHtml;
  const rows = list.map((item) => {
    const labels = formatReadableInventoryLabels(item);
    const exp = item.expiryDate ? String(item.expiryDate).slice(0, 10) : '—';
    const bankLabel = bankNameMap[item.bloodBankId] || item.bloodBankId || '—';
    const batchText = String(item.batchNumber || item.id || '—');

    return `
      <tr>
        <td class="font-monospace small"><span class="d-inline-block text-truncate" style="max-width:96px;" title="${e(batchText)}">${e(batchText)}</span></td>
        <td class="small"><span class="d-inline-block text-truncate" style="max-width:140px;" title="${e(bankLabel)}">${e(bankLabel)}</span></td>
        <td class="text-nowrap">${window.OBMS_UI.renderBloodBadge(item.bloodGroup || '—')}</td>
        <td class="small text-nowrap">${e(item.componentType || item.component || 'Whole Blood')}</td>
        <td class="fw-bold text-nowrap">${e(formatUnits(item.unitsAvailable ?? item.quantity ?? 0))}</td>
        <td class="text-nowrap" title="Enum: ${e(labels.screeningStatus)}">${window.OBMS_UI.renderStatusBadge(labels.screeningStatus).replace(e(labels.screeningStatus), e(labels.scrLabel))}</td>
        <td class="text-nowrap" title="Status: ${e(labels.status)} / Raw: ${e(labels.rawStatus)}">${window.OBMS_UI.renderStatusBadge(labels.status).replace(e(labels.status), e(labels.stLabel))}</td>
        <td class="small text-muted text-nowrap">${e(exp)}</td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
        <thead>
          <tr>
            <th>Batch / ID</th>
            <th>Blood Bank</th>
            <th>Group</th>
            <th>Component</th>
            <th>Qty</th>
            <th>Screening</th>
            <th>Status</th>
            <th>Expiry</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

async function loadUsersTable({ silent = false } = {}) {
  const container = document.getElementById('adminUsersTable');
  if (!container) return;
  if (!silent && !container.innerHTML.trim()) {
    window.OBMS_UI.UIState.renderLoading(container, 'Loading user registry...');
  }

  const search = document.getElementById('adminUserSearch')?.value.trim() || '';
  const role = document.getElementById('adminUserRoleFilter')?.value || '';
  const status = document.getElementById('adminUserStatusFilter')?.value || '';
  const isVerified = document.getElementById('adminUserVerifyFilter')?.value || '';

  try {
    const res = await window.OBMS_API.getAdminUsers({ search, role, status, isVerified });
    cachedUsers = Array.isArray(res) ? res : (res?.data || []);

    if (!cachedUsers.length) {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Users Found', 'Try adjusting the search or role filter.');
      return;
    }

    const e = window.OBMS_UI.escapeHtml;
    const currentAdminId = window.OBMS_AUTH.getCurrentUser()?.id;
    const rows = cachedUsers.map((u) => {
      const safeId = e(u.id);
      const isActive = u.isActive !== false;
      const acctStatus = u.accountStatus || (isActive ? 'ACTIVE' : 'SUSPENDED');
      const verified = u.isVerified !== false;
      const isSelf = currentAdminId && String(u.id) === String(currentAdminId);
      const isAdminRole = String(u.role || '').toUpperCase() === 'ADMIN';
      const disableSelfSuspend = isSelf && isActive;

      return `
        <tr>
          <td>
            <div class="fw-semibold text-dark">${e(u.name || 'User')}${isSelf ? ' <span class="badge bg-light text-muted border ms-1">You</span>' : ''}</div>
            <div class="small text-muted">${e(u.email || '—')}</div>
          </td>
          <td class="text-nowrap">
            <span class="badge bg-light text-dark border">${e(u.role === 'USER' ? 'USER (Public)' : (u.role || 'USER'))}</span>
            ${(u.hasDonorProfile || u.bloodGroup) ? `<span class="badge ms-1" style="background:var(--primary-light);color:var(--primary-color);border:1px solid var(--primary-border);">${e(u.bloodGroup || 'Donor Onboarded')}</span>` : ''}
          </td>
          <td class="font-monospace small text-nowrap">${e(u.bloodBankId || '—')}</td>
          <td class="text-nowrap">
            <div class="d-inline-flex align-items-center gap-1 flex-wrap">
              ${window.OBMS_UI.renderStatusBadge(acctStatus === 'DEACTIVATED' ? 'CANCELLED' : acctStatus)}
              ${acctStatus !== 'ACTIVE' ? `<span class="badge bg-light text-secondary border">${e(acctStatus)}</span>` : ''}
              <span class="badge ${verified ? 'bg-light text-success border' : 'bg-warning-subtle text-warning border'}">${verified ? 'Email Verified' : 'Verification Pending'}</span>
            </div>
          </td>
          <td class="small text-muted text-nowrap">${e(u.joined || (u.createdAt ? String(u.createdAt).slice(0, 10) : '—'))}</td>
          <td class="text-end text-nowrap">
            <div class="d-inline-flex gap-1 align-items-center flex-wrap justify-content-end">
              <button type="button" class="btn btn-table-action btn-outline-primary" onclick="openModerateUserModal('${safeId}')">Manage</button>
              ${disableSelfSuspend
                ? '<span class="small text-muted px-1">Current session</span>'
                : `<button type="button" class="btn btn-table-action ${isActive ? 'btn-outline-danger' : 'btn-outline-success'}" onclick="adminQuickToggleActive('${safeId}', ${!isActive})">${isActive ? 'Suspend' : 'Activate'}</button>`
              }
              ${(!isSelf && !isAdminRole)
                ? `<button type="button" class="btn btn-table-action btn-outline-danger" onclick="openDeleteUserModal('${safeId}', '${e(u.email || u.name || u.id)}')">Delete</button>`
                : ''
              }
            </div>
          </td>
        </tr>
      `;
    }).join('');

    container.innerHTML = `
      <div class="table-responsive">
        <table class="obms-table obms-table-compact">
          <thead>
            <tr>
              <th>User</th>
              <th>Role</th>
              <th>Assigned Bank</th>
              <th>Account &amp; Verification</th>
              <th>Joined</th>
              <th class="text-end">Actions</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  } catch (err) {
    window.OBMS_UI.UIState.renderError(container, 'Failed to Load Users', err.message || 'Failed to load users.');
  }
}

async function loadRequestsPanel({ silent = false } = {}) {
  const container = document.getElementById('adminRequestsTable');
  if (!silent && container && !container.innerHTML.trim()) {
    window.OBMS_UI.UIState.renderLoading(container, 'Loading blood requests...');
  }
  try {
    const res = await window.OBMS_API.getAdminBloodRequests({ limit: 100 });
    cachedRequests = Array.isArray(res) ? res : (res?.data || []);
    renderRequestsTable();
    renderOverviewRequestsPreview();
  } catch (err) {
    if (container) {
      window.OBMS_UI.UIState.renderError(container, 'Unable to Load Requests', err.message || 'Unable to load blood requests.');
    }
  }
}

function renderOverviewRequestsPreview() {
  const container = document.getElementById('adminOverviewRequestsTable');
  if (!container) return;

  const preview = cachedRequests.slice(0, 5);
  if (!preview.length) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No Blood Requests', 'No active blood component requisitions exist yet.');
    return;
  }

  const e = window.OBMS_UI.escapeHtml;
  const rows = preview.map((r) => {
    const qty = Number(r.unitsNeeded ?? r.unitsRequired ?? r.units ?? 1);
    const requesterLabel = r.patientName || r.recipient_name || r.requesterName || (r.requesterId ? 'Legacy requester' : 'Requester not listed');
    const hospitalLabel = r.hospitalName || r.hospital || r.bloodBankName || 'Hospital not specified';
    return `
      <tr>
        <td>
          <div class="fw-semibold text-truncate" style="max-width: 190px;">${e(requesterLabel)}</div>
          <div class="small text-muted text-truncate" style="max-width: 190px;">${e(hospitalLabel)}</div>
        </td>
        <td>
          <div class="d-inline-flex align-items-center gap-2">
            ${window.OBMS_UI.renderBloodBadge(r.bloodGroup || r.blood_group || '—')}
            <span class="fw-semibold small">${e(formatUnits(qty))}</span>
          </div>
        </td>
        <td>${window.OBMS_UI.renderUrgencyBadge(r.urgency || 'MEDIUM')}</td>
        <td>${window.OBMS_UI.renderStatusBadge(String(r.status || 'PENDING').toUpperCase())}</td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
        <thead>
          <tr>
            <th>Recipient / Hospital</th>
            <th>Group &amp; Qty</th>
            <th>Urgency</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderRequestsTable() {
  const container = document.getElementById('adminRequestsTable');
  if (!container) return;
  const filter = document.getElementById('adminRequestStatusFilter')?.value || '';
  const list = filter
    ? cachedRequests.filter((r) => String(r.status || '').toUpperCase() === filter)
    : cachedRequests;

  if (!list.length) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No Blood Requests', 'No requests match the selected filter.');
    return;
  }

  const e = window.OBMS_UI.escapeHtml;
  const verifiedBankIds = new Set(
    cachedBanks.filter((b) => b.isVerified === true && b.isActive !== false && b.isTestFacility !== true).map((b) => b.id)
  );
  const enforceVerifiedBanks = cachedBanks.length > 0;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayTime = today.getTime();

  const getEligibleUnitsForRequest = (reqItem) => {
    const targetGroup = String(reqItem.bloodGroup || reqItem.blood_group || '').toUpperCase();
    const targetComp = String(reqItem.componentType || reqItem.component || 'Whole Blood').toUpperCase();
    const targetBankId = reqItem.bloodBankId || reqItem.blood_bank_id || null;
    let sum = 0;
    cachedInventory.forEach((inv) => {
      if (String(inv.status || '').toUpperCase() !== 'AVAILABLE') return;
      if (String(inv.screeningStatus || '').toUpperCase() !== 'CLEARED') return;
      if (enforceVerifiedBanks && !verifiedBankIds.has(inv.bloodBankId)) return;
      if (targetBankId && String(inv.bloodBankId) !== String(targetBankId)) return;
      const exp = inv.expiryDate ? Date.parse(inv.expiryDate) : NaN;
      if (!Number.isNaN(exp) && exp < todayTime) return;
      if (String(inv.bloodGroup || inv.blood_group || '').toUpperCase() !== targetGroup) return;
      if (String(inv.componentType || inv.component || 'Whole Blood').toUpperCase() !== targetComp) return;
      sum += Number(inv.unitsAvailable ?? inv.quantity ?? 0);
    });
    return sum;
  };

  const canCheckEligibility = cachedInventory.length > 0 || cachedStats !== null;

  const rows = list.map((r) => {
    const st = String(r.status || 'PENDING').toUpperCase();
    const coord = String(r.coordinationStatus || st).replace(/_/g, ' ');
    const safeId = e(r.id);
    const reqQty = Number(r.unitsNeeded ?? r.unitsRequired ?? r.units ?? 1);
    const eligibleQty = canCheckEligibility ? getEligibleUnitsForRequest(r) : reqQty;
    const hasStock = eligibleQty >= reqQty;

    const actions = [
      `<button type="button" class="btn btn-table-action ${st === 'PENDING' && !hasStock ? 'btn-blood-outline' : 'btn-outline-secondary'}" onclick="openAdminRequestDetailModal('${safeId}')">Details &amp; Respond</button>`
    ];
    let restrictionNote = '';
    if (st === 'PENDING') {
      if (hasStock) {
        actions.push(`<button type="button" class="btn btn-table-action btn-outline-primary" onclick="adminUpdateRequest('${safeId}', 'APPROVED')">Approve</button>`);
      } else {
        restrictionNote = `<div class="small text-danger mt-1">Insufficient eligible stock (${eligibleQty}/${reqQty} u cleared) &mdash; respond or refer</div>`;
      }
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-danger" onclick="adminUpdateRequest('${safeId}', 'REJECTED')">Reject</button>`);
    } else if (st === 'APPROVED') {
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-success" onclick="adminUpdateRequest('${safeId}', 'FULFILLED')">Fulfill</button>`);
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-danger" onclick="adminUpdateRequest('${safeId}', 'REJECTED')">Reject</button>`);
    }

    const requesterLabel = r.patientName || r.recipient_name || r.requesterName || (r.requesterId ? 'Legacy requester' : 'Requester not listed');
    const hospitalLabel = r.hospitalName || r.hospital || r.bloodBankName || 'Hospital not specified';

    return `
      <tr>
        <td><span class="fw-semibold">${e(requesterLabel)}</span><div class="small text-muted">${e(hospitalLabel)}</div></td>
        <td class="text-nowrap">${window.OBMS_UI.renderBloodBadge(r.bloodGroup || r.blood_group || '—')} <span class="fw-bold ms-1">${e(formatUnits(reqQty))}</span></td>
        <td class="text-nowrap">${window.OBMS_UI.renderUrgencyBadge(r.urgency || 'MEDIUM')}</td>
        <td class="text-nowrap">${window.OBMS_UI.renderStatusBadge(st)}<div class="small text-muted">${e(coord)}</div></td>
        <td class="text-end"><div class="d-inline-flex gap-1 align-items-center flex-wrap justify-content-end">${actions.join('') || '<span class="text-muted small">—</span>'}</div>${restrictionNote}</td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
        <thead>
          <tr>
            <th>Patient / Hospital</th>
            <th>Group &amp; Units</th>
            <th>Urgency</th>
            <th>Status &amp; Stage</th>
            <th class="text-end">Actions &amp; Coordination</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

async function loadDonationsPanel({ silent = false } = {}) {
  const container = document.getElementById('adminDonationsTable');
  if (!container) return;
  if (!silent && !container.innerHTML.trim()) {
    window.OBMS_UI.UIState.renderLoading(container, 'Loading donations ledger...');
  }

  try {
    const res = await window.OBMS_API.getAdminDonations({ limit: 100 });
    cachedDonations = Array.isArray(res) ? res : (res?.data || []);
    if (!cachedDonations.length) {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Donations', 'No donation records exist in the database yet.');
      return;
    }

    const e = window.OBMS_UI.escapeHtml;
    const todayStr = new Date().toISOString().split('T')[0];
    const rows = cachedDonations.map((d) => {
      const st = String(d.status || d.donationStatus || 'COMPLETED').toUpperCase();
      const dateStr = d.donationDate || d.donation_date ? String(d.donationDate || d.donation_date).slice(0, 10) : '—';
      const isOverdue = Boolean(d.isOverdue) || (dateStr !== '—' && dateStr < todayStr && st === 'SCHEDULED');
      return `
        <tr>
          <td class="font-monospace small text-nowrap">${e(d.id)}</td>
          <td class="font-monospace small text-nowrap">${e(d.donorId || 'Walk-In')}</td>
          <td class="text-nowrap">${window.OBMS_UI.renderBloodBadge(d.bloodGroup || d.blood_group || '—')}</td>
          <td class="small text-nowrap">${e(d.component || d.componentType || 'Whole Blood')}</td>
          <td class="fw-bold text-nowrap">${e(formatUnits(d.units ?? d.quantity ?? 1))}</td>
          <td class="small text-nowrap">${e(dateStr)}</td>
          <td class="text-nowrap">
            ${window.OBMS_UI.renderStatusBadge(st)}
            ${isOverdue ? '<span class="badge bg-warning-subtle text-warning border ms-1">OVERDUE</span>' : ''}
          </td>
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
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  } catch (err) {
    window.OBMS_UI.UIState.renderError(container, 'Unable to Load Donations', err.message || 'Unable to load donations ledger.');
  }
}

async function loadAppointmentsPanel({ silent = false } = {}) {
  const container = document.getElementById('adminAppointmentsTable');
  if (!container) return;
  if (!silent && !container.innerHTML.trim()) {
    window.OBMS_UI.UIState.renderLoading(container, 'Loading appointments...');
  }

  try {
    const res = await window.OBMS_API.getAppointments();
    cachedAppointments = Array.isArray(res) ? res : (res?.data || []);
    renderAppointmentsTable();
  } catch (err) {
    window.OBMS_UI.UIState.renderError(container, 'Unable to Load Appointments', err.message || 'Unable to load appointments.');
  }
}

function renderAppointmentsTable() {
  const container = document.getElementById('adminAppointmentsTable');
  if (!container) return;
  const filter = document.getElementById('adminApptStatusFilter')?.value || '';
  const list = filter
    ? cachedAppointments.filter((a) => String(a.appointmentStatus || a.status || '').toUpperCase() === filter)
    : cachedAppointments;

  if (!list.length) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No Appointments Found', 'No scheduled donor appointments match the selected filter.');
    return;
  }

  const bankMap = Object.fromEntries(cachedBanks.map((b) => [b.id, b.name]));
  const e = window.OBMS_UI.escapeHtml;
  const todayStr = new Date().toISOString().split('T')[0];
  const rows = list.map((a) => {
    const st = String(a.status || a.appointmentStatus || 'SCHEDULED').toUpperCase();
    const safeId = e(a.id);
    const dateStr = a.appointmentDate ? String(a.appointmentDate).slice(0, 10) : '—';
    const isOverdue = Boolean(a.isOverdue) || (dateStr !== '—' && dateStr < todayStr && ['BOOKED', 'SCHEDULED', 'CONFIRMED'].includes(st));
    const canConfirm = !isOverdue && (dateStr === '—' || dateStr >= todayStr);

    const actions = [
      `<button type="button" class="btn btn-table-action btn-outline-secondary" onclick="openAdminApptDetailModal('${safeId}')">Details</button>`
    ];
    if (st === 'SCHEDULED' || st === 'BOOKED') {
      if (canConfirm) {
        actions.push(`<button type="button" class="btn btn-table-action btn-outline-primary" onclick="adminUpdateAppointment('${safeId}', 'CONFIRMED')">Confirm</button>`);
      } else {
        actions.push(`<button type="button" class="btn btn-table-action btn-outline-primary" onclick="openAdminApptDetailModal('${safeId}', true)">Reschedule</button>`);
      }
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-danger" onclick="adminUpdateAppointment('${safeId}', 'CANCELLED')">Cancel</button>`);
    } else if (st === 'CONFIRMED') {
      if (isOverdue) {
        actions.push(`<button type="button" class="btn btn-table-action btn-outline-primary" onclick="openAdminApptDetailModal('${safeId}', true)">Reschedule</button>`);
      }
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-success" onclick="adminUpdateAppointment('${safeId}', 'COMPLETED')">Complete</button>`);
      actions.push(`<button type="button" class="btn btn-table-action btn-outline-danger" onclick="adminUpdateAppointment('${safeId}', 'CANCELLED')">Cancel</button>`);
    }

    return `
      <tr>
        <td>
          <div class="fw-semibold">${e(a.donorName || 'Donor')}</div>
          <div class="small text-muted font-monospace text-truncate" style="max-width:130px;" title="${e(a.donorId || '')}">${e(a.donorId || '—')}</div>
        </td>
        <td>
          <div class="small fw-medium">${e(bankMap[a.bloodBankId] || a.bloodBankName || a.bloodBankId || '—')}</div>
          <div class="small text-muted font-monospace text-truncate" style="max-width:120px;" title="${safeId}">${safeId}</div>
        </td>
        <td class="small text-nowrap">${e(dateStr)}<div class="text-muted">${e(a.appointmentTime || '—')}</div></td>
        <td>
          <div>${window.OBMS_UI.renderStatusBadge(st)}${isOverdue ? ' <span class="badge bg-warning-subtle text-warning border ms-1">OVERDUE</span>' : ''}</div>
          ${isOverdue ? '<div class="small text-warning-emphasis mt-1">Expired slot &mdash; reschedule or cancel</div>' : ''}
        </td>
        <td class="text-end text-nowrap"><div class="d-inline-flex gap-1 align-items-center flex-wrap justify-content-end">${actions.join('')}</div></td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
        <thead>
          <tr>
            <th>Donor</th>
            <th>Facility &amp; Ref</th>
            <th>Scheduled Slot</th>
            <th>Status</th>
            <th class="text-end">Actions</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

async function loadAuditLogsTable({ silent = false } = {}) {
  const container = document.getElementById('adminAuditLogsTable');
  if (!silent && container && !container.innerHTML.trim()) {
    window.OBMS_UI.UIState.renderLoading(container, 'Loading audit logs...');
  }
  const entity = document.getElementById('adminAuditEntityFilter')?.value || '';
  const startDate = document.getElementById('adminAuditStartDate')?.value || '';
  const endDate = document.getElementById('adminAuditEndDate')?.value || '';

  try {
    const res = await window.OBMS_API.getAdminAuditLogs({ entity, startDate, endDate, limit: 250 });
    cachedAuditLogs = Array.isArray(res) ? res : (res?.data || []);
    renderOverviewActivityPreview();
    renderAuditLogsTable();
  } catch (err) {
    if (container) {
      window.OBMS_UI.UIState.renderError(container, 'Unable to Load Audit Logs', err.message || 'Unable to load audit logs.');
    }
  }
}

function renderAuditLogsTable() {
  const container = document.getElementById('adminAuditLogsTable');
  if (!container) return;

  const q = document.getElementById('adminAuditSearch')?.value.trim().toLowerCase() || '';
  const filtered = q
    ? cachedAuditLogs.filter((l) =>
        [l.action, formatAuditActionLabel(l.action), l.entity, l.entityId, l.userId, l.actorName, l.actorRole]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
    : cachedAuditLogs;

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE));
  if (auditCurrentPage > totalPages) auditCurrentPage = totalPages;
  if (auditCurrentPage < 1) auditCurrentPage = 1;
  const start = (auditCurrentPage - 1) * AUDIT_PAGE_SIZE;
  const pageItems = filtered.slice(start, start + AUDIT_PAGE_SIZE);

  const infoEl = document.getElementById('adminAuditPageInfo');
  const prevBtn = document.getElementById('adminAuditPrevBtn');
  const nextBtn = document.getElementById('adminAuditNextBtn');
  if (infoEl) infoEl.textContent = total ? `Showing ${start + 1}–${Math.min(start + AUDIT_PAGE_SIZE, total)} of ${total} entries (Page ${auditCurrentPage}/${totalPages})` : 'Showing 0 entries';
  if (prevBtn) prevBtn.disabled = auditCurrentPage <= 1;
  if (nextBtn) nextBtn.disabled = auditCurrentPage >= totalPages;

  if (!pageItems.length) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No Audit Logs', 'No audit events match your current filters.');
    return;
  }

  const e = window.OBMS_UI.escapeHtml;
  const rows = pageItems.map((log) => {
    const formattedTime = formatAuditTimestamp(log);
    const safeId = e(log.id || log.logId);
    const actorDisplay = log.actorName
      ? `${log.actorName}${log.actorRole ? ` (${log.actorRole})` : ''}`
      : (log.userId || 'SYSTEM');

    return `
      <tr>
        <td class="small text-muted text-nowrap">${formattedTime ? e(formattedTime) : 'Timestamp unavailable'}</td>
        <td>
          <div class="fw-semibold small text-dark">${e(formatAuditActionLabel(log.action))}</div>
          <div class="small text-muted font-monospace">${e(log.action || 'EVENT')}</div>
        </td>
        <td>
          <span class="badge bg-light text-dark border">${e(formatAuditEntityLabel(log.entity))}</span>
          <div class="small text-muted font-monospace text-truncate" style="max-width:130px;" title="${e(log.entityId || '')}">${e(log.entityId || '—')}</div>
        </td>
        <td class="small">
          <div class="fw-medium text-truncate" style="max-width:150px;">${e(actorDisplay)}</div>
          <div class="small text-muted font-monospace text-truncate" style="max-width:140px;">${e(log.userId || 'SYSTEM')}</div>
        </td>
        <td class="text-end text-nowrap">
          <button type="button" class="btn btn-table-action btn-outline-primary" onclick="openAuditDetailModal('${safeId}')">View Details</button>
        </td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
        <thead>
          <tr>
            <th>Timestamp (UTC)</th>
            <th>Action Event</th>
            <th>Category &amp; Record</th>
            <th>Actor</th>
            <th class="text-end">Details</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

window.openAuditDetailModal = function (logId) {
  const log = cachedAuditLogs.find((l) => String(l.id || l.logId) === String(logId));
  const body = document.getElementById('auditDetailModalBody');
  if (!log || !body) return;

  const e = window.OBMS_UI.escapeHtml;
  const sensitivePattern = /(password|passhash|token|secret|authorization|privatekey|apikey|cookie|invitecode|invitetoken|tokenhash|otp|codehash)/i;
  const meta = log.metadata && typeof log.metadata === 'object' ? log.metadata : {};
  const entries = Object.entries(meta).filter(([, v]) => v !== undefined);

  const kvRows = entries.length
    ? entries.map(([k, v]) => {
        const displayVal = sensitivePattern.test(k)
          ? '[REDACTED]'
          : typeof v === 'object' && v !== null
          ? JSON.stringify(v)
          : String(v);
        const label = k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
        return `<tr><th>${e(label)}</th><td class="font-monospace">${e(displayVal)}</td></tr>`;
      }).join('')
    : '<tr><td colspan="2" class="text-muted text-center">No additional metadata recorded for this event.</td></tr>';

  body.innerHTML = `
    <div class="audit-modal-meta-grid">
      <div class="audit-modal-meta-card">
        <div class="small text-muted">Event</div>
        <div class="fw-bold">${e(formatAuditActionLabel(log.action))}</div>
        <div class="small font-monospace text-muted">${e(log.action)}</div>
      </div>
      <div class="audit-modal-meta-card">
        <div class="small text-muted">Timestamp (UTC)</div>
        <div class="fw-semibold">${e(formatAuditTimestamp(log) || 'Unavailable')}</div>
        <div class="small font-monospace text-muted">Log ID: ${e(log.id || log.logId)}</div>
      </div>
      <div class="audit-modal-meta-card">
        <div class="small text-muted">Actor</div>
        <div class="fw-semibold">${e(log.actorName || log.userId || 'SYSTEM')} ${log.actorRole ? `(${e(log.actorRole)})` : ''}</div>
        <div class="small font-monospace text-muted">${e(log.userId || 'SYSTEM')}</div>
      </div>
      <div class="audit-modal-meta-card">
        <div class="small text-muted">Affected Category &amp; Record</div>
        <div class="fw-semibold">${e(formatAuditEntityLabel(log.entity))}</div>
        <div class="small font-monospace text-muted">${e(log.entityId || '—')}</div>
      </div>
    </div>
    <h4 class="h6 fw-bold mb-2">Event Metadata (Sensitive Fields Redacted)</h4>
    <div class="border rounded overflow-hidden">
      <table class="audit-modal-kv-table"><tbody>${kvRows}</tbody></table>
    </div>
  `;
  window.OBMS_UI.openModal('auditDetailModal');
};

function renderOverviewActivityPreview() {
  const container = document.getElementById('adminOverviewActivityTable');
  if (!container) return;
  const recent = cachedAuditLogs.slice(0, 5);
  if (!recent.length) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No Recent Activity', 'Governance and operational events will appear here.');
    return;
  }

  const e = window.OBMS_UI.escapeHtml;
  const rows = recent.map((log) => {
    const formattedTime = formatAuditTimestamp(log);
    return `
      <tr>
        <td class="small fw-medium">${e(formatAuditActionLabel(log.action))}</td>
        <td class="small text-secondary">${e(formatAuditEntityLabel(log.entity))}</td>
        <td class="small text-muted text-nowrap">${formattedTime ? e(formattedTime) : 'Timestamp unavailable'}</td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
        <thead>
          <tr>
            <th>Activity</th>
            <th>Area</th>
            <th>Time (UTC)</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

async function loadAdminProfile() {
  try {
    const profile = await window.OBMS_API.getProfile();
    const u = profile?.user || profile;
    if (u) {
      document.getElementById('adminProfileName').value = u.name || '';
      document.getElementById('adminProfilePhone').value = u.phone || '';
      document.getElementById('adminProfileEmail').value = u.email || '';
      document.getElementById('adminProfileRole').value = `${u.role || 'ADMIN'} (${u.isVerified ? 'VERIFIED' : 'PENDING'})`;
    }
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to load administrator profile.', 'error');
  }
}

async function handleSaveAdminProfile(e) {
  e.preventDefault();
  const btn = document.getElementById('adminProfileSaveBtn');
  btn.disabled = true;
  try {
    const name = document.getElementById('adminProfileName').value.trim();
    const phone = document.getElementById('adminProfilePhone').value.trim();
    const res = await window.OBMS_API.updateUserProfile({ name, phone });
    const updatedUser = res?.user || res;
    if (updatedUser && updatedUser.role) {
      window.OBMS_AUTH.setCurrentUser(updatedUser);
      document.querySelectorAll('.user-display-name').forEach((el) => { el.textContent = updatedUser.name; });
    }
    window.OBMS_UI.showToast('Administrator profile updated successfully.', 'success');
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to update profile.', 'error');
  } finally {
    btn.disabled = false;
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
    await Promise.all([loadUsersTable({ silent: true }), loadAdminMetrics(), loadAuditLogsTable({ silent: true })]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to provision user.', 'error');
  } finally {
    btn.disabled = false;
  }
}

window.openModerateUserModal = function (userId) {
  const user = cachedUsers.find((u) => u.id === userId);
  if (!user) return;
  const currentAdminId = window.OBMS_AUTH.getCurrentUser()?.id;
  const isSelf = Boolean(currentAdminId && String(user.id) === String(currentAdminId));
  const roleSelect = document.getElementById('modUserRole');
  const activeCheckbox = document.getElementById('modUserActive');

  document.getElementById('modUserId').value = user.id;
  document.getElementById('modUserSummary').textContent = `${user.name || 'User'} (${user.email || user.id})${isSelf ? ' — Current Session' : ''}`;
  roleSelect.value = String(user.role || 'USER').toUpperCase();
  roleSelect.disabled = isSelf;
  roleSelect.title = isSelf ? 'Cannot change your own administrator role' : '';
  document.getElementById('modUserBankId').value = user.bloodBankId || '';
  activeCheckbox.checked = user.isActive !== false;
  activeCheckbox.disabled = isSelf;
  activeCheckbox.title = isSelf ? 'Cannot deactivate your own administrator session' : '';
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
    await Promise.all([loadUsersTable({ silent: true }), loadAuditLogsTable({ silent: true })]);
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
    await Promise.all([loadUsersTable({ silent: true }), loadAccountLifecyclePanel({ silent: true }), loadAuditLogsTable({ silent: true })]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Action failed.', 'error');
  }
};

window.openDeleteUserModal = function (userId, label) {
  document.getElementById('delUserId').value = userId;
  document.getElementById('delUserSummary').textContent = `Target Account: ${label || userId} (UID: ${userId})`;
  document.getElementById('delUserReason').value = '';
  document.getElementById('delConfirmText').value = '';
  document.getElementById('delAllowReReg').checked = true;
  window.OBMS_UI.openModal('deleteUserModal');
};

async function handlePermanentDeleteUser(e) {
  e.preventDefault();
  const btn = document.getElementById('delUserSubmitBtn');
  const userId = document.getElementById('delUserId').value.trim();
  const reason = document.getElementById('delUserReason').value.trim();
  const confirmText = document.getElementById('delConfirmText').value.trim().toUpperCase();
  const allowReRegistration = Boolean(document.getElementById('delAllowReReg').checked);

  if (confirmText !== 'DELETE') {
    window.OBMS_UI.showToast('Please type DELETE to confirm permanent account deletion.', 'error');
    return;
  }

  btn.disabled = true;
  try {
    await window.OBMS_API.permanentlyDeleteUser(userId, {
      confirmText: 'DELETE',
      confirmTargetId: userId,
      reason,
      allowReRegistration
    });
    window.OBMS_UI.closeModal('deleteUserModal');
    window.OBMS_UI.showToast('Account permanently deleted; clinical & audit history preserved.', 'success');
    await Promise.all([loadUsersTable({ silent: true }), loadAccountLifecyclePanel({ silent: true }), loadAdminMetrics(), loadAuditLogsTable({ silent: true })]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to delete account.', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function loadAccountLifecyclePanel({ silent = true } = {}) {
  const reqEl = document.getElementById('adminRecoveryRequestsPanel');
  const missEl = document.getElementById('adminMissingProfilesPanel');
  const tombEl = document.getElementById('adminDeletedTombstonesPanel');
  const badgeEl = document.getElementById('adminPendingRecoveryCount');
  if (!reqEl || !missEl || !tombEl) return;

  if (!silent) {
    window.OBMS_UI.UIState.renderLoading(reqEl, 'Loading recovery requests...');
    window.OBMS_UI.UIState.renderLoading(missEl, 'Checking Firebase Authentication...');
  }

  try {
    const lifecycle = await window.OBMS_API.getAdminAccountLifecycle();
    const e = window.OBMS_UI.escapeHtml;
    const reqs = lifecycle.recoveryRequests || [];
    const missing = lifecycle.missingProfileAccounts || [];
    const tombs = lifecycle.deletedAccounts || [];
    const pendingCount = Number(lifecycle.summary?.pendingRecoveryCount || 0);

    if (badgeEl) {
      badgeEl.textContent = `${pendingCount} pending`;
    }

    if (!reqs.length) {
      reqEl.innerHTML = '<div class="p-3 border rounded bg-light text-muted">No profile recovery requests submitted yet.</div>';
    } else {
      reqEl.innerHTML = reqs.map((r) => {
        const isPending = r.status === 'PENDING';
        const rec = r.linkedRecordsSummary || {};
        return `
          <div class="p-3 border rounded mb-2 bg-white">
            <div class="d-flex justify-content-between align-items-start gap-2">
              <div>
                <div class="fw-semibold text-dark">${e(r.requestedName || r.email || r.uid)}</div>
                <div class="text-muted">${e(r.email || '—')} &middot; <span class="font-monospace">${e(r.uid)}</span></div>
              </div>
              ${window.OBMS_UI.renderStatusBadge(r.status)}
            </div>
            <div class="mt-2 text-secondary">
              ${r.reason ? `<div>Reason: ${e(r.reason)}</div>` : ''}
              <div>Linked records: Donor=${rec.hasDonorProfile ? (rec.bloodGroup || 'Yes') : 'No'}, Requests=${rec.requests || 0}, Donations=${rec.donations || 0}, Appts=${rec.appointments || 0}</div>
            </div>
            ${isPending ? `
              <div class="d-flex gap-2 mt-2">
                <button type="button" class="btn btn-table-action btn-outline-success" onclick="reviewRecoveryDecision('${e(r.uid)}', 'APPROVE')">Approve &amp; Restore</button>
                <button type="button" class="btn btn-table-action btn-outline-danger" onclick="reviewRecoveryDecision('${e(r.uid)}', 'REJECT')">Reject</button>
              </div>
            ` : ''}
          </div>
        `;
      }).join('');
    }

    if (!missing.length) {
      missEl.innerHTML = '<div class="p-3 border rounded bg-light text-success">All Firebase Authentication accounts have active Firestore profiles.</div>';
    } else {
      missEl.innerHTML = missing.map((m) => {
        const eligible = m.eligibility === 'ELIGIBLE_PUBLIC';
        const rec = m.linkedRecordsSummary || {};
        return `
          <div class="p-3 border rounded mb-2 bg-white">
            <div class="d-flex justify-content-between align-items-start gap-2">
              <div>
                <div class="fw-semibold text-dark">${e(m.email || m.displayName || m.uid)}</div>
                <div class="text-muted font-monospace">${e(m.uid)}</div>
              </div>
              <span class="badge ${eligible ? 'bg-warning-subtle text-warning border' : 'bg-danger-subtle text-danger border'}">${e(m.eligibility)}</span>
            </div>
            <div class="mt-1 text-secondary">
              Email Verified: <strong>${m.emailVerified ? 'Yes' : 'No'}</strong> &middot; Requests=${rec.requests || 0}, Donations=${rec.donations || 0}
            </div>
            <div class="d-flex gap-2 flex-wrap mt-2">
              ${eligible
                ? `<button type="button" class="btn btn-table-action btn-outline-success" onclick="adminRestoreMissingProfile('${e(m.uid)}', '${e(m.email || m.uid)}')">Restore Public Profile</button>`
                : '<span class="text-muted">Self-service/UI restoration blocked by safety policy.</span>'}
              ${!m.hadPrivilegedHistory
                ? `<button type="button" class="btn btn-table-action btn-outline-danger" onclick="openDeleteUserModal('${e(m.uid)}', '${e(m.email || m.uid)}')">Delete Auth Account</button>`
                : ''}
            </div>
          </div>
        `;
      }).join('');
    }

    if (!tombs.length) {
      tombEl.innerHTML = '<div class="p-3 border rounded bg-light text-muted">No deletion or deactivation tombstones recorded.</div>';
    } else {
      tombEl.innerHTML = `
        <div class="table-responsive">
          <table class="obms-table obms-table-compact">
            <thead><tr><th>UID</th><th>Type</th><th>Prev Role</th><th>Auth State</th><th>Re-Registration</th><th>Reason</th><th>Acted At</th><th class="text-end">Action</th></tr></thead>
            <tbody>
              ${tombs.slice(0, 25).map((t) => `
                <tr>
                  <td class="font-monospace">${e(t.uid)}</td>
                  <td><span class="badge bg-light text-dark border">${e(t.deletionType)}</span></td>
                  <td>${e(t.previousRole)}</td>
                  <td>${t.reconciliationRequired ? '<span class="badge bg-warning-subtle text-warning border">Reconciliation Needed</span>' : '<span class="badge bg-light text-success border">Clean</span>'}</td>
                  <td>${t.allowReRegistration ? '<span class="text-success fw-semibold">Allowed</span>' : '<span class="text-danger">Blocked</span>'}</td>
                  <td>${e(t.reason || '—')}</td>
                  <td class="text-nowrap">${e(t.actedAt ? String(t.actedAt).slice(0, 16).replace('T', ' ') : '—')}</td>
                  <td class="text-end">${t.reconciliationRequired ? `<button type="button" class="btn btn-table-action btn-outline-warning" onclick="adminReconcileDeletion('${e(t.uid)}')">Retry Auth Cleanup</button>` : '—'}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    }
  } catch (err) {
    reqEl.innerHTML = `<span class="text-danger">${window.OBMS_UI.escapeHtml(err.message || 'Unable to load lifecycle overview.')}</span>`;
  }
}

window.reviewRecoveryDecision = async function (uid, decision) {
  const verb = decision === 'APPROVE' ? 'approve and restore public profile for' : 'reject recovery request for';
  const note = window.prompt(`Optional administrator note to ${verb} UID ${uid}:`, '');
  if (note === null) return;
  try {
    await window.OBMS_API.reviewRecoveryRequest(uid, { decision, note: note.trim() || undefined });
    window.OBMS_UI.showToast(`Recovery request ${decision === 'APPROVE' ? 'approved & profile restored' : 'rejected'}.`, 'success');
    await Promise.all([loadUsersTable({ silent: true }), loadAccountLifecyclePanel({ silent: true }), loadAdminMetrics(), loadAuditLogsTable({ silent: true })]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Recovery review failed.', 'error');
  }
};

window.adminRestoreMissingProfile = async function (uid, label) {
  if (!window.confirm(`Restore verified public USER profile for ${label} (UID: ${uid}) under its original UID?`)) return;
  try {
    await window.OBMS_API.restoreMissingProfileByAdmin(uid, { note: 'Verified restoration from Account Lifecycle Console' });
    window.OBMS_UI.showToast('Missing public profile restored cleanly.', 'success');
    await Promise.all([loadUsersTable({ silent: true }), loadAccountLifecyclePanel({ silent: true }), loadAdminMetrics(), loadAuditLogsTable({ silent: true })]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Profile restoration failed.', 'error');
  }
};

window.adminReconcileDeletion = async function (uid) {
  if (!window.confirm(`Retry Firebase Auth deletion cleanup for tombstone UID ${uid}?`)) return;
  try {
    await window.OBMS_API.reconcileUserDeletion(uid);
    window.OBMS_UI.showToast('Interrupted account deletion reconciled cleanly.', 'success');
    await Promise.all([loadAccountLifecyclePanel({ silent: true }), loadAuditLogsTable({ silent: true })]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Deletion reconciliation failed.', 'error');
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
    await Promise.all([loadBloodBanksPanel({ silent: true }), loadAdminMetrics(), loadAuditLogsTable({ silent: true })]);
    renderOverviewSummaries();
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
    await Promise.all([loadBloodBanksPanel({ silent: true }), loadAdminMetrics(), loadInventoryDataAndChart({ silent: true }), loadAuditLogsTable({ silent: true })]);
    renderOverviewSummaries();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to update blood bank verification.', 'error');
  }
};

window.adminToggleBankOpStatus = async function (id, nextOp) {
  const actionVerb = nextOp === 'CLOSED' ? 'close' : 'reopen';
  if (!window.confirm(`Confirm: ${actionVerb} blood bank ${id}?`)) return;
  try {
    await window.OBMS_API.updateBloodBank(id, { operatingStatus: nextOp });
    window.OBMS_UI.showToast(`Blood bank ${nextOp === 'CLOSED' ? 'closed' : 'reopened'} successfully.`, 'success');
    await Promise.all([loadBloodBanksPanel({ silent: true }), loadAuditLogsTable({ silent: true })]);
    renderOverviewSummaries();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to update blood bank status.', 'error');
  }
};

window.adminUpdateRequest = async function (id, nextStatus) {
  let rejectionReason = '';
  if (nextStatus === 'REJECTED') {
    const reasonPrompt = window.prompt(`Optional rejection reason for blood request ${id}:`, 'Unable to fulfill requested units');
    if (reasonPrompt === null) return;
    rejectionReason = String(reasonPrompt).trim();
  } else {
    if (!window.confirm(`Mark blood request ${id} as ${nextStatus}?`)) return;
  }
  try {
    await window.OBMS_API.updateBloodRequest(id, {
      status: nextStatus,
      ...(rejectionReason ? { rejectionReason } : {})
    });
    window.OBMS_UI.showToast(`Blood request updated to ${nextStatus}.`, 'success');
    await Promise.all([loadRequestsPanel({ silent: true }), loadAdminMetrics(), loadInventoryDataAndChart({ silent: true }), loadAuditLogsTable({ silent: true })]);
    renderOverviewSummaries();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to update blood request.', 'error');
  }
};

window.adminUpdateAppointment = async function (id, nextStatus) {
  let reason = '';
  if (nextStatus === 'CANCELLED') {
    const promptVal = window.prompt(`Optional cancellation reason for appointment ${id}:`, 'Cancelled by administration');
    if (promptVal === null) return;
    reason = String(promptVal).trim();
  } else {
    if (!window.confirm(`Update appointment ${id} to ${nextStatus}?`)) return;
  }
  try {
    await window.OBMS_API.updateAppointment(id, { status: nextStatus, ...(reason ? { cancellationReason: reason } : {}) });
    window.OBMS_UI.showToast(`Appointment updated to ${nextStatus}.`, 'success');
    await Promise.all([loadAppointmentsPanel({ silent: true }), loadAdminMetrics(), loadAuditLogsTable({ silent: true })]);
    renderOverviewSummaries();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to update appointment.', 'error');
  }
};

/* ==========================================================================
   OBMS 3.3 Organization Onboarding Review Queue, Request Coordination & Appointment Details
   ========================================================================== */

async function loadOrganizationsPanel({ silent = false } = {}) {
  const container = document.getElementById('adminOrganizationsTable');
  if (!container) return;
  if (!silent && !container.innerHTML.trim()) {
    window.OBMS_UI.UIState.renderLoading(container, 'Loading organization applications...');
  }
  try {
    const res = await window.OBMS_API.getOrganizations();
    cachedOrgs = Array.isArray(res) ? res : (res?.data || []);
    renderOrganizationsTable();
  } catch (err) {
    window.OBMS_UI.UIState.renderError(container, 'Unable to Load Organizations', err.message || 'Unable to fetch organizations.');
  }
}

function renderOrganizationsTable() {
  const container = document.getElementById('adminOrganizationsTable');
  if (!container) return;
  const filter = document.getElementById('adminOrgStatusFilter')?.value || '';
  const list = filter
    ? cachedOrgs.filter((o) => String(o.status || '').toUpperCase() === filter)
    : cachedOrgs;

  if (!list.length) {
    if (!cachedOrgs.length) {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Organizations Registered', 'No blood banks or hospitals have applied for onboarding yet.');
    } else {
      window.OBMS_UI.UIState.renderEmpty(container, 'No Matching Search Results', 'No organization applications match the selected status filter.');
    }
    return;
  }

  const e = window.OBMS_UI.escapeHtml;
  const rows = list.map((org) => `
    <tr>
      <td>
        <div class="fw-semibold">${e(org.name)}</div>
        <div class="small text-muted font-monospace">Lic: ${e(org.licenseNumber || '—')}</div>
      </td>
      <td class="text-nowrap"><span class="badge bg-light text-dark border">${e(String(org.organizationType || '').replace(/_/g, ' '))}</span></td>
      <td class="small">${e(org.city || '—')}<div class="text-muted">${e(org.officialEmail || '')}</div></td>
      <td class="text-nowrap">${window.OBMS_UI.renderStatusBadge(org.status)}</td>
      <td class="text-end text-nowrap">
        <button type="button" class="btn btn-table-action btn-outline-primary" onclick="openAdminOrgReviewModal('${e(org.id)}')">Review &amp; Act</button>
      </td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
        <thead>
          <tr>
            <th>Organization &amp; License</th>
            <th>Type</th>
            <th>Location &amp; Email</th>
            <th>Status</th>
            <th class="text-end">Governance</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

window.openAdminOrgReviewModal = function (orgId) {
  const org = cachedOrgs.find((o) => o.id === orgId);
  const body = document.getElementById('adminOrgReviewBody');
  if (!org || !body) return;
  const e = window.OBMS_UI.escapeHtml;
  const st = String(org.status || 'PENDING_VERIFICATION').toUpperCase();
  const isSuspended = st === 'SUSPENDED';

  const historyHtml = (org.reviewHistory || []).length
    ? org.reviewHistory.slice().reverse().map((h) => `
        <div class="small border-bottom py-2">
          <strong>${e(h.action || h.status)}</strong> by ${e(h.actorName || h.actorId || 'System')}
          <span class="text-muted ms-1">${e(h.timestamp ? String(h.timestamp).slice(0, 16).replace('T', ' ') + ' UTC' : '')}</span>
          <div class="text-secondary">${e(h.note || '')}</div>
        </div>
      `).join('')
    : '<p class="text-muted small mb-0">No prior review events.</p>';

  body.innerHTML = `
    <div class="audit-modal-meta-grid">
      <div class="audit-modal-meta-card">
        <div class="small text-muted">Organization</div>
        <div class="fw-bold">${e(org.name)}</div>
        <div class="small text-muted">${e(org.organizationType)}${org.facilitySubType ? ` &middot; ${e(org.facilitySubType.replace(/_/g, ' '))}` : ''}</div>
        <div class="small text-muted">${e(org.formattedAddress || [org.city, org.district, org.state].filter(Boolean).join(', '))}</div>
      </div>
      <div class="audit-modal-meta-card">
        <div class="small text-muted">License &amp; Authorized Representative</div>
        <div class="font-monospace small">${e(org.licenseNumber || '—')}${org.licenseValidUntil ? ` (Valid: ${e(org.licenseValidUntil)})` : ''}</div>
        <div class="small text-muted">${e(org.registrationAuthority || 'Authority N/A')}</div>
        <div class="small text-muted">${e(org.authorizedContact?.name || '')}${org.authorizedContact?.title ? ` (${e(org.authorizedContact.title)})` : ''} &middot; ${e(org.phone || '')}</div>
      </div>
    </div>

    ${org.isTestFixture ? '<div class="alert alert-warning small py-2">Synthetic/test facility detected — promotion to VERIFIED is blocked.</div>' : ''}

    <div class="mb-3">
      <label for="orgReviewNoteInput" class="form-label fw-semibold small">Administrator Verification Note / Decision Reason</label>
      <textarea id="orgReviewNoteInput" class="form-control form-control-sm" rows="2" placeholder="Record license check observations, correction guidance, or suspension reason..." maxlength="800">${e(org.verificationNotes || '')}</textarea>
    </div>

    <div class="d-flex gap-2 flex-wrap mb-3 align-items-center">
      ${st !== 'VERIFIED' ? (org.isTestFixture ? '<span class="badge bg-warning-subtle text-dark border py-2 px-3">Test record &mdash; cannot be verified</span>' : `<button type="button" class="btn btn-sm btn-success" onclick="submitAdminOrgDecision('${e(org.id)}', 'VERIFY')"><i class="fa-solid fa-circle-check"></i> Verify &amp; Activate Manager</button>`) : ''}
      ${!isSuspended && st !== 'REJECTED' ? `<button type="button" class="btn btn-sm btn-outline-warning" onclick="submitAdminOrgDecision('${e(org.id)}', 'REQUEST_CORRECTION')">Request Correction</button>` : ''}
      ${st !== 'REJECTED' && !isSuspended ? `<button type="button" class="btn btn-sm btn-outline-danger" onclick="submitAdminOrgDecision('${e(org.id)}', 'REJECT')">Reject</button>` : ''}
      ${st === 'VERIFIED' ? `<button type="button" class="btn btn-sm btn-danger" onclick="submitAdminOrgDecision('${e(org.id)}', 'SUSPEND')">Suspend Organization</button>` : ''}
      ${isSuspended ? `<button type="button" class="btn btn-sm btn-outline-success" onclick="submitAdminOrgDecision('${e(org.id)}', 'REACTIVATE')">Reactivate Organization</button>` : ''}
    </div>

    <h4 class="h6 fw-bold mb-1">Review Audit History</h4>
    <div class="border rounded p-2 bg-light" style="max-height:180px;overflow-y:auto;">${historyHtml}</div>
  `;
  window.OBMS_UI.openModal('adminOrgReviewModal');
};

window.submitAdminOrgDecision = async function (orgId, decision) {
  const note = document.getElementById('orgReviewNoteInput')?.value.trim() || '';
  if (['REQUEST_CORRECTION', 'REJECT', 'SUSPEND'].includes(decision) && !note) {
    window.OBMS_UI.showToast(`Please enter an administrator note/reason for ${decision}.`, 'error');
    return;
  }
  try {
    await window.OBMS_API.reviewOrganization(orgId, { decision, note });
    window.OBMS_UI.showToast(`Organization decision '${decision}' applied.`, 'success');
    window.OBMS_UI.closeModal('adminOrgReviewModal');
    await Promise.all([loadOrganizationsPanel({ silent: true }), loadBloodBanksPanel({ silent: true }), loadUsersTable({ silent: true }), loadAdminMetrics(), loadAuditLogsTable({ silent: true })]);
    renderOverviewSummaries();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Organization review update failed.', 'error');
  }
};

window.openAdminRequestDetailModal = async function (reqId) {
  const body = document.getElementById('adminRequestDetailBody');
  if (!body) return;
  window.OBMS_UI.UIState.renderLoading(body, 'Loading request coordination details...');
  window.OBMS_UI.openModal('adminRequestDetailModal');

  try {
    const details = await window.OBMS_API.getBloodRequestDetails(reqId);
    const req = details.request;
    const avail = details.inventoryAvailability || {};
    const messages = details.messages || [];
    const e = window.OBMS_UI.escapeHtml;
    const verifiedBanks = cachedBanks.filter((b) => b.isVerified === true && b.isActive !== false && b.isTestFacility !== true);
    const altOptions = verifiedBanks.map((b) => {
      const altMatch = (avail.alternativesFromVerifiedBanks || []).find((a) => a.bankId === b.id);
      const stockInfo = altMatch ? `${altMatch.availableUnits} matching units` : '0 matching units listed';
      return `<option value="${e(b.id)}">${e(b.name)} (${e(b.city || '')}) — ${stockInfo}</option>`;
    }).join('');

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
      : '<p class="text-muted small mb-0">No coordination responses recorded yet.</p>';

    body.innerHTML = `
      <div class="audit-modal-meta-grid">
        <div class="audit-modal-meta-card">
          <div class="small text-muted">Request Reference &amp; Spec</div>
          <div class="fw-bold">${e(req.bloodGroup)} &middot; ${e(req.requiredQuantity)} unit(s) (${e(req.componentType)})</div>
          <div class="small font-monospace text-muted">${e(req.id)}</div>
        </div>
        <div class="audit-modal-meta-card">
          <div class="small text-muted">Requester &amp; Hospital</div>
          <div class="fw-bold">${e(req.recipient_name || 'Requester')} (${e(req.recipient_phone || req.recipient_email || 'No phone')})</div>
          <div class="small text-muted">${e(req.hospital || '—')} (${e(req.location || '—')})</div>
        </div>
        <div class="audit-modal-meta-card">
          <div class="small text-muted">Assigned Blood Bank</div>
          <div class="fw-semibold">${e(details.facilityContact?.name || req.bloodBankId || 'Open / Unassigned')}</div>
          <div class="small text-muted">Eligible stock here: <strong>${avail.eligibleUnitsHere ?? 0} units</strong> (Network total: ${avail.eligibleUnitsTotal ?? 0})</div>
        </div>
        <div class="audit-modal-meta-card">
          <div class="small text-muted">Status &amp; Coordination</div>
          <div>${window.OBMS_UI.renderStatusBadge(req.requestStatus)}</div>
          <div class="small text-muted mt-1">Stage: <strong>${e(String(req.coordinationStatus || req.requestStatus).replace(/_/g, ' '))}</strong></div>
        </div>
      </div>

      ${!avail.hasEnoughAtAssignedBank ? `
        <div class="alert alert-warning small py-2 mb-3">
          <strong>Stock Unavailable Notice:</strong> Assigned bank has ${avail.eligibleUnitsHere ?? 0} eligible cleared units for ${e(req.bloodGroup)} (${e(req.componentType)}), below requested ${e(req.requiredQuantity)} units. Acknowledge, mark waiting for stock, or refer to a verified facility below instead of leaving unresponded.
        </div>
      ` : ''}

      <div class="border rounded p-3 mb-3 bg-light">
        <h4 class="h6 fw-bold mb-2">Administrative Acknowledgement, Referral &amp; Response</h4>
        <textarea id="adminRespMsgInput" class="form-control form-control-sm mb-2" rows="2" placeholder="Enter response note for requester (acknowledgement, stock wait explanation, collection instructions, or rejection reason)..."></textarea>
        <div class="d-flex gap-2 flex-wrap align-items-center mb-2">
          <button type="button" class="btn btn-sm btn-outline-primary" onclick="submitAdminRequestResponse('${e(req.id)}', 'ACKNOWLEDGE')">Acknowledge</button>
          <button type="button" class="btn btn-sm btn-outline-warning" onclick="submitAdminRequestResponse('${e(req.id)}', 'WAITING_FOR_STOCK')">Waiting for Stock</button>
          <button type="button" class="btn btn-sm btn-outline-secondary" onclick="submitAdminRequestResponse('${e(req.id)}', 'REQUEST_INFO')">Request Info</button>
          <button type="button" class="btn btn-sm btn-outline-success" onclick="submitAdminRequestResponse('${e(req.id)}', 'READY_FOR_COLLECTION')">Ready for Collection</button>
        </div>
        <div class="d-flex gap-2 flex-wrap align-items-center">
          <select id="adminReferBankSelect" class="form-select form-select-sm flex-fill" style="min-width:210px;" aria-label="Refer to verified blood bank">
            <option value="">Select verified facility for referral...</option>
            ${altOptions}
          </select>
          <button type="button" class="btn btn-sm btn-blood-outline" onclick="submitAdminRequestResponse('${e(req.id)}', 'REFER')">Refer / Reassign</button>
        </div>
      </div>

      <h4 class="h6 fw-bold mb-2">Request Communication History</h4>
      <div class="request-thread-list">${threadHtml}</div>
    `;
  } catch (err) {
    window.OBMS_UI.UIState.renderError(body, 'Unable to Load Request Details', err.message || 'Fetch error.');
  }
};

window.submitAdminRequestResponse = async function (reqId, action) {
  const msg = document.getElementById('adminRespMsgInput')?.value.trim() || '';
  const referToBankId = action === 'REFER' ? document.getElementById('adminReferBankSelect')?.value : '';
  if (action === 'REFER' && !referToBankId) {
    window.OBMS_UI.showToast('Select a verified blood bank for referral.', 'error');
    return;
  }
  try {
    await window.OBMS_API.respondToBloodRequest(reqId, { action, message: msg, ...(referToBankId ? { referToBankId } : {}) });
    window.OBMS_UI.showToast(`Response '${action}' saved and requester notified.`, 'success');
    await openAdminRequestDetailModal(reqId);
    await Promise.all([loadRequestsPanel({ silent: true }), loadAuditLogsTable({ silent: true })]);
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to record request response.', 'error');
  }
};

window.openAdminApptDetailModal = function (apptId, focusReschedule = false) {
  const appt = cachedAppointments.find((a) => a.id === apptId);
  const body = document.getElementById('adminApptDetailBody');
  if (!appt || !body) return;
  const e = window.OBMS_UI.escapeHtml;
  const bankName = cachedBanks.find((b) => b.id === appt.bloodBankId)?.name || appt.bloodBankName || appt.bloodBankId;
  const st = String(appt.appointmentStatus || appt.status || 'SCHEDULED').toUpperCase();
  const todayStr = new Date().toISOString().split('T')[0];
  const canModifySlot = ['SCHEDULED', 'BOOKED', 'CONFIRMED'].includes(st);

  body.innerHTML = `
    <div class="audit-modal-meta-grid">
      <div class="audit-modal-meta-card">
        <div class="small text-muted">Donor &amp; Appointment ID</div>
        <div class="fw-bold">${e(appt.donorName || 'Donor')}</div>
        <div class="small font-monospace text-muted">${e(appt.id)} &middot; ${e(appt.donorId)}</div>
      </div>
      <div class="audit-modal-meta-card">
        <div class="small text-muted">Assigned Blood Bank</div>
        <div class="fw-bold">${e(bankName)}</div>
        <div class="small text-muted">${e(appt.bloodBankPhone || 'Phone N/A')}</div>
      </div>
    </div>
    ${appt.isOverdue ? `<div class="alert alert-warning small py-2 mb-3"><strong>Overdue Slot:</strong> ${e(appt.overdueReason || 'Cannot confirm past appointments. Reschedule to a future date or cancel.')}</div>` : ''}
    ${appt.cancellationReason ? `<div class="alert alert-light border small py-2 mb-3"><strong>Cancellation Reason:</strong> ${e(appt.cancellationReason)}</div>` : ''}
    ${canModifySlot ? `
      <form id="adminRescheduleApptForm" class="border rounded p-3 bg-light">
        <h4 class="h6 fw-bold mb-2">Reschedule Appointment</h4>
        <div class="row g-2 mb-2">
          <div class="col-md-6">
            <label for="adminReschedDate" class="form-label small fw-semibold">New Date</label>
            <input type="date" id="adminReschedDate" class="form-control form-control-sm" min="${todayStr}" required value="${appt.appointmentDate && appt.appointmentDate >= todayStr ? e(appt.appointmentDate) : todayStr}">
          </div>
          <div class="col-md-6">
            <label for="adminReschedTime" class="form-label small fw-semibold">New Time (HH:mm)</label>
            <input type="time" id="adminReschedTime" class="form-control form-control-sm" required value="${e(appt.appointmentTime || '10:00')}">
          </div>
        </div>
        <button type="submit" class="btn btn-sm btn-blood-primary">Save Rescheduled Slot</button>
      </form>
    ` : '<p class="small text-muted mb-0">Finalized appointments cannot be rescheduled.</p>'}
  `;

  document.getElementById('adminRescheduleApptForm')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await window.OBMS_API.updateAppointment(appt.id, {
        appointmentDate: document.getElementById('adminReschedDate').value,
        appointmentTime: document.getElementById('adminReschedTime').value
      });
      window.OBMS_UI.showToast('Appointment rescheduled and donor notified.', 'success');
      window.OBMS_UI.closeModal('adminApptDetailModal');
      await Promise.all([loadAppointmentsPanel({ silent: true }), loadAuditLogsTable({ silent: true })]);
    } catch (err) {
      window.OBMS_UI.showToast(err.message || 'Reschedule failed.', 'error');
    }
  });
  window.OBMS_UI.openModal('adminApptDetailModal');
  if (focusReschedule) {
    setTimeout(() => document.getElementById('adminReschedDate')?.focus(), 80);
  }
};

async function loadAdminOrgOperations({ silent = false } = {}) {
  const body = document.getElementById('adminOrgOpsBody');
  const select = document.getElementById('adminOrgOpsSelect');
  if (!body || !select) return;
  if (!silent && !body.innerHTML.trim()) {
    window.OBMS_UI.UIState.renderLoading(body, 'Loading verified organizations...');
  }
  try {
    const [orgsRes, banksRes, reqsRes, invRes, apptsRes] = await Promise.all([
      window.OBMS_API.getOrganizations(),
      window.OBMS_API.getBloodBanks({ limit: 200 }),
      window.OBMS_API.getAdminBloodRequests({ limit: 150 }),
      window.OBMS_API.getAdminInventory({ limit: 250 }),
      window.OBMS_API.getAppointments()
    ]);
    cachedOrgs = Array.isArray(orgsRes) ? orgsRes : (orgsRes?.data || []);
    cachedBanks = Array.isArray(banksRes) ? banksRes : (banksRes?.data || []);
    cachedRequests = Array.isArray(reqsRes) ? reqsRes : (reqsRes?.data || []);
    cachedInventory = Array.isArray(invRes) ? invRes : (invRes?.data || []);
    cachedAppointments = Array.isArray(apptsRes) ? apptsRes : (apptsRes?.data || []);

    const verifiedOrgs = cachedOrgs.filter((o) => o.status === 'VERIFIED' && o.isActive !== false && !o.isTestFixture);
    const e = window.OBMS_UI.escapeHtml;
    const prevVal = select.value;

    if (!cachedOrgs.length) {
      select.innerHTML = '<option value="">No organizations registered</option>';
      window.OBMS_UI.UIState.renderEmpty(body, 'No Organizations Registered', 'No blood bank or hospital applications have been registered on OBMS yet.');
      return;
    }
    if (!verifiedOrgs.length) {
      select.innerHTML = '<option value="">No verified facilities available</option>';
      window.OBMS_UI.UIState.renderEmpty(body, 'No Verified Facilities Available', 'Approve eligible organizations in the Organizations queue to inspect their operations.');
      return;
    }

    select.innerHTML = verifiedOrgs
      .map((o) => `<option value="${e(o.id)}">[${e(o.organizationType === 'HOSPITAL' ? 'Hospital' : 'Blood Bank')}] ${e(o.name)} (${e(o.city || '—')})</option>`)
      .join('');
    if (prevVal && verifiedOrgs.some((o) => o.id === prevVal)) {
      select.value = prevVal;
    }
    await renderSelectedOrgOperations();
  } catch (err) {
    window.OBMS_UI.UIState.renderError(body, 'Unable to Load Organization Operations', err.message || 'Network or server error loading organization operations.', loadAdminOrgOperations);
  }
}

async function renderSelectedOrgOperations() {
  const select = document.getElementById('adminOrgOpsSelect');
  const body = document.getElementById('adminOrgOpsBody');
  if (!select || !body) return;
  const orgId = select.value;
  const org = cachedOrgs.find((o) => o.id === orgId);
  if (!org) {
    window.OBMS_UI.UIState.renderEmpty(body, 'No Verified Organization Selected', 'Select a verified organization above.');
    return;
  }

  const e = window.OBMS_UI.escapeHtml;
  const staffLink = document.getElementById('adminOpenStaffOversightLink');
  const hospLink = document.getElementById('adminOpenHospOversightLink');
  if (staffLink) {
    staffLink.href = org.linkedBloodBankId ? `staff.html?bankId=${encodeURIComponent(org.linkedBloodBankId)}` : 'staff.html';
  }
  if (hospLink) {
    hospLink.href = org.organizationType === 'HOSPITAL' ? `hospital.html?orgId=${encodeURIComponent(org.id)}` : 'hospital.html';
  }

  let members = [];
  let invites = [];
  try {
    const [mRes, iRes] = await Promise.all([
      window.OBMS_API.getOrganizationMembers(org.id),
      window.OBMS_API.getOrganizationInvitations(org.id)
    ]);
    members = Array.isArray(mRes) ? mRes : (mRes?.data || []);
    invites = Array.isArray(iRes) ? iRes : (iRes?.data || []);
  } catch (_) {}

  const isBank = org.organizationType === 'BLOOD_BANK';
  const linkedBank = isBank && org.linkedBloodBankId ? cachedBanks.find((b) => b.id === org.linkedBloodBankId) : null;
  const scopedInv = isBank && org.linkedBloodBankId ? cachedInventory.filter((i) => i.bloodBankId === org.linkedBloodBankId) : [];
  const scopedReqs = isBank
    ? cachedRequests.filter((r) => r.bloodBankId === org.linkedBloodBankId)
    : cachedRequests.filter((r) => r.requesterOrgId === org.id);
  const scopedAppts = isBank && org.linkedBloodBankId ? cachedAppointments.filter((a) => a.bloodBankId === org.linkedBloodBankId) : [];

  const clearedUnits = scopedInv
    .filter((i) => String(i.status || '').toUpperCase() === 'AVAILABLE' && String(i.screeningStatus || '').toUpperCase() === 'CLEARED')
    .reduce((s, i) => s + Number(i.unitsAvailable ?? i.quantity ?? 0), 0);

  const membersHtml = members.length
    ? members.map((m) => `
        <div class="d-flex justify-content-between align-items-center border-bottom py-1 small">
          <div><strong>${e(m.name || m.email)}</strong> (${e(m.systemRole)}) <span class="text-muted">${e(m.email)}</span></div>
          <div class="d-flex gap-1 align-items-center">
            ${window.OBMS_UI.renderStatusBadge(m.status)}
            ${m.status === 'ACTIVE' ? `<button type="button" class="btn btn-xs btn-outline-danger py-0 px-2" onclick="adminRevokeOrgMember('${e(org.id)}','${e(m.id)}')">Revoke</button>` : ''}
          </div>
        </div>
      `).join('')
    : '<p class="text-muted small mb-0">No active organization members recorded.</p>';

  const invitesHtml = invites.filter((i) => i.status === 'PENDING').length
    ? `<div class="mt-2 pt-2 border-top"><div class="small fw-semibold mb-1">Pending Invitations</div>${invites.filter((i) => i.status === 'PENDING').map((i) => `
        <div class="d-flex justify-content-between align-items-center py-1 small">
          <span>${e(i.email)} (${e(i.role)})</span>
          <button type="button" class="btn btn-xs btn-outline-danger py-0 px-2" onclick="adminRevokeOrgInvite('${e(org.id)}','${e(i.id)}')">Revoke Invite</button>
        </div>`).join('')}</div>`
    : '';

  body.innerHTML = `
    <div class="audit-modal-meta-grid mb-3">
      <div class="audit-modal-meta-card">
        <div class="small text-muted">Verified Organization (${e(org.organizationType)})</div>
        <div class="fw-bold">${e(org.name)}</div>
        <div class="small text-muted">${e(org.city || '—')} &middot; Lic: ${e(org.licenseNumber || '—')}</div>
      </div>
      <div class="audit-modal-meta-card">
        <div class="small text-muted">Operational Scope &amp; Roster</div>
        <div class="fw-semibold">${members.length} Active Member(s) &middot; ${invites.filter((i) => i.status === 'PENDING').length} Pending Invite(s)</div>
        <div class="small text-muted">${isBank ? `Linked Bank: ${e(linkedBank?.name || org.linkedBloodBankId || 'None')}` : `Hospital Requisitions Scoped by Org ID: ${e(org.id)}`}</div>
      </div>
    </div>

    <div class="row g-3 mb-3 small">
      ${isBank ? `
        <div class="col-6 col-md-3"><div class="p-3 rounded border bg-light"><div class="text-muted">Cleared Units</div><div class="fs-5 fw-bold text-success">${clearedUnits}</div></div></div>
        <div class="col-6 col-md-3"><div class="p-3 rounded border bg-light"><div class="text-muted">Inventory Batches</div><div class="fs-5 fw-bold">${scopedInv.length}</div></div></div>
        <div class="col-6 col-md-3"><div class="p-3 rounded border bg-light"><div class="text-muted">Appointments</div><div class="fs-5 fw-bold">${scopedAppts.length}</div></div></div>
        <div class="col-6 col-md-3"><div class="p-3 rounded border bg-light"><div class="text-muted">Incoming Requests</div><div class="fs-5 fw-bold">${scopedReqs.length}</div></div></div>
      ` : `
        <div class="col-6 col-md-4"><div class="p-3 rounded border bg-light"><div class="text-muted">Hospital Requisitions</div><div class="fs-5 fw-bold">${scopedReqs.length}</div></div></div>
        <div class="col-6 col-md-4"><div class="p-3 rounded border bg-light"><div class="text-muted">Pending / Allocated</div><div class="fs-5 fw-bold">${scopedReqs.filter((r) => ['PENDING', 'APPROVED'].includes(String(r.status || '').toUpperCase())).length}</div></div></div>
        <div class="col-6 col-md-4"><div class="p-3 rounded border bg-light"><div class="text-muted">Fulfilled Requisitions</div><div class="fs-5 fw-bold text-success">${scopedReqs.filter((r) => String(r.status || '').toUpperCase() === 'FULFILLED').length}</div></div></div>
      `}
    </div>

    <div class="row g-3">
      <div class="col-lg-6">
        <div class="border rounded p-3 bg-white h-100">
          <h4 class="h6 fw-bold mb-2">Authorized Organization Roster</h4>
          ${membersHtml}
          ${invitesHtml}
        </div>
      </div>
      <div class="col-lg-6">
        <div class="border rounded p-3 bg-white h-100">
          <h4 class="h6 fw-bold mb-2">Recent ${isBank ? 'Facility' : 'Hospital'} Blood Requests</h4>
          ${scopedReqs.length
            ? scopedReqs.slice(0, 5).map((r) => `
                <div class="d-flex justify-content-between align-items-center border-bottom py-1 small">
                  <div><strong>${e(r.bloodGroup)} &middot; ${e(r.unitsNeeded || r.requiredQuantity || 1)} u</strong> <span class="text-muted">(${e(r.hospital || r.bloodBankName || '—')})</span></div>
                  ${window.OBMS_UI.renderStatusBadge(r.status)}
                </div>
              `).join('')
            : '<p class="text-muted small mb-0">No blood requests currently scoped to this organization.</p>'
          }
        </div>
      </div>
    </div>
  `;
}

window.adminRevokeOrgMember = async function (orgId, memberId) {
  if (!window.confirm('Revoke this member\'s organization privileges immediately?')) return;
  try {
    await window.OBMS_API.revokeOrganizationMember(orgId, memberId);
    window.OBMS_UI.showToast('Member access revoked.', 'success');
    await renderSelectedOrgOperations();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Member revocation failed.', 'error');
  }
};

window.adminRevokeOrgInvite = async function (orgId, inviteId) {
  try {
    await window.OBMS_API.revokeOrganizationInvitation(orgId, inviteId);
    window.OBMS_UI.showToast('Organization invitation revoked.', 'success');
    await renderSelectedOrgOperations();
  } catch (err) {
    window.OBMS_UI.showToast(err.message || 'Failed to revoke invitation.', 'error');
  }
};

function exportAdminAuditCsv() {
  const list = cachedAuditLogs || [];
  if (!list.length) {
    window.OBMS_UI.showToast('No audit events to export.', 'info');
    return;
  }
  const csvSafe = (val) => {
    const s = String(val ?? '');
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const header = ['Timestamp', 'Action', 'Entity', 'EntityID', 'Actor', 'Role'];
  const lines = [
    header.join(','),
    ...list.map((l) => [
      csvSafe(l.timestamp || l.createdAt || ''),
      csvSafe(l.action),
      csvSafe(l.entity),
      csvSafe(l.entityId),
      csvSafe(l.actorName || l.userId),
      csvSafe(l.actorRole || '')
    ].join(','))
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `obms-audit-logs-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

async function loadAdminIntegrityDiagnostics() {
  const panel = document.getElementById('adminIntegrityPanel');
  if (!panel) return;
  panel.textContent = 'Scanning collection integrity and notification delivery logs...';
  try {
    const [integrity, failures] = await Promise.all([
      window.OBMS_API.getAdminIntegrityReport(),
      window.OBMS_API.getAdminNotificationFailures()
    ]);
    const e = window.OBMS_UI.escapeHtml;
    const sum = integrity.summary || integrity || {};
    const fList = Array.isArray(failures) ? failures : (failures?.data || []);
    panel.innerHTML = `
      <div class="row g-2 mb-2">
        <div class="col-md-4"><strong>Active Admins:</strong> ${e(String(sum.activeAdmins ?? 0))}</div>
        <div class="col-md-4"><strong>Orphaned Donors / Reqs:</strong> ${e(String((sum.orphanedDonors || 0) + (sum.orphanedRequests || 0)))}</div>
        <div class="col-md-4"><strong>Orphaned Notifs / Appts:</strong> ${e(String((sum.orphanedNotifications || 0) + (sum.orphanedAppointments || 0)))}</div>
      </div>
      <div class="mb-2"><strong>Synthetic Test Records Detected:</strong> ${e(String(sum.syntheticFixtures ?? 0))} | <strong>Recent Notification Failures:</strong> ${e(String(fList.length))}</div>
      ${fList.length ? `<div class="border-top pt-2 mt-2">${fList.slice(0, 5).map((f) => `<div class="small text-danger">${e(f.createdAt || '')} · ${e(f.channel || 'IN_APP')}: ${e(f.reason || 'Delivery error')}</div>`).join('')}</div>` : ''}
    `;
  } catch (err) {
    panel.innerHTML = `<span class="text-danger">${window.OBMS_UI.escapeHtml(err.message || 'Integrity scan failed.')}</span>`;
  }
}
