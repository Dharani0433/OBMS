/**
 * OBMS - Online Blood Management System
 * Admin Dashboard & Oversight Controller
 */

document.addEventListener('DOMContentLoaded', () => {
  if (window.OBMS_AUTH && !window.OBMS_AUTH.requireAuth(['ADMIN'])) {
    return;
  }
  loadAdminDashboard();
});

async function loadAdminDashboard() {
  try {
    const [stats, requests, donations, users, inventory] = await Promise.all([
      window.OBMS_API.getAdminStats(),
      window.OBMS_API.getBloodRequests(),
      window.OBMS_API.getDonations(),
      window.OBMS_API.getAdminUsers(),
      window.OBMS_API.getBloodInventory()
    ]);

    // Populate Statistics
    renderStats(stats);
    renderAdminRequests(requests);
    renderAdminDonations(donations);
    renderAdminUsers(users);

    // Initialize Chart if Chart.js is loaded
    initInventoryChart(inventory);
  } catch (error) {
    console.error('Error loading admin dashboard', error);
  }
}

function renderStats(stats) {
  if (!stats) return;
  const map = {
    adminTotalUsers: stats.totalUsers,
    adminTotalDonors: stats.totalDonors,
    adminTotalRecipients: stats.totalRecipients,
    adminBloodBanks: stats.bloodBanks,
    adminBloodUnits: stats.bloodUnits,
    adminPendingRequests: stats.pendingRequests,
    adminEmergencyRequests: stats.emergencyRequests,
    adminCompletedDonations: stats.completedDonations
  };

  for (const [id, val] of Object.entries(map)) {
    const el = document.getElementById(id);
    if (el) el.textContent = Number(val).toLocaleString();
  }
}

function renderAdminRequests(requests) {
  const container = document.getElementById('adminRequestsTable');
  if (!container) return;

  if (!requests || requests.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No pending blood requests');
    return;
  }

  const rows = requests.slice(0, 5).map(r => `
    <tr>
      <td><strong>${r.id}</strong></td>
      <td>${window.OBMS_UI.renderBloodBadge(r.bloodGroup)}</td>
      <td>${r.units} Units</td>
      <td>${r.hospital} (${r.location})</td>
      <td>${window.OBMS_UI.renderUrgencyBadge(r.urgency)}</td>
      <td>${window.OBMS_UI.renderStatusBadge(r.status)}</td>
      <td style="text-align:right;">
        <button class="btn-blood-primary btn-sm" onclick="approveRequest('${r.id}')">Approve</button>
        <button class="btn-blood-ghost btn-sm" onclick="rejectRequest('${r.id}')">Reject</button>
      </td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr>
            <th>ID</th>
            <th>Group</th>
            <th>Units</th>
            <th>Hospital</th>
            <th>Urgency</th>
            <th>Status</th>
            <th style="text-align:right;">Actions</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderAdminDonations(donations) {
  const container = document.getElementById('adminDonationsTable');
  if (!container) return;

  if (!donations || donations.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No donation records');
    return;
  }

  const rows = donations.slice(0, 5).map(d => `
    <tr>
      <td>${d.date}</td>
      <td><strong>${d.bloodBank}</strong></td>
      <td>${window.OBMS_UI.renderBloodBadge(d.bloodGroup)}</td>
      <td>${d.units} Units</td>
      <td>${window.OBMS_UI.renderStatusBadge(d.status)}</td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Blood Bank</th>
            <th>Group</th>
            <th>Units</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderAdminUsers(users) {
  const container = document.getElementById('adminUsersTable');
  if (!container) return;

  if (!users || users.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No users found');
    return;
  }

  const rows = users.slice(0, 5).map(u => `
    <tr>
      <td style="font-weight:600;">${u.name}</td>
      <td>${u.email}</td>
      <td><span class="badge bg-light text-dark border">${u.role}</span></td>
      <td>${window.OBMS_UI.renderBloodBadge(u.bloodGroup)}</td>
      <td>${u.city}</td>
      <td>${window.OBMS_UI.renderStatusBadge(u.status)}</td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Role</th>
            <th>Blood Group</th>
            <th>City</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function initInventoryChart(inventory) {
  const ctx = document.getElementById('inventoryChart');
  if (!ctx || typeof Chart === 'undefined') return;

  const bloodGroups = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
  const dataUnits = bloodGroups.map(bg => {
    const items = (inventory || []).filter(i => i.bloodGroup === bg);
    return items.reduce((sum, i) => sum + (Number(i.availableUnits) || 0), 0);
  });

  new Chart(ctx, {
    type: 'bar',
    data: {
      labels: bloodGroups,
      datasets: [{
        label: 'Available Units',
        data: dataUnits,
        backgroundColor: '#c8102e',
        borderRadius: 4
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false }
      },
      scales: {
        y: {
          beginAtZero: true,
          grid: { color: '#f1f5f9' }
        },
        x: {
          grid: { display: false }
        }
      }
    }
  });
}

async function approveRequest(id) {
  try {
    if (window.OBMS_API && typeof window.OBMS_API.updateBloodRequest === 'function') {
      await window.OBMS_API.updateBloodRequest(id, { status: 'APPROVED' });
    }
    window.OBMS_UI.showToast(`Request ${id} approved and inventory allocated!`, 'success');
  } catch (err) {
    window.OBMS_UI.showToast(err.message || `Failed to approve request ${id}`, 'error');
  }
  setTimeout(loadAdminDashboard, 800);
}

async function rejectRequest(id) {
  try {
    if (window.OBMS_API && typeof window.OBMS_API.updateBloodRequest === 'function') {
      await window.OBMS_API.updateBloodRequest(id, { status: 'REJECTED' });
    }
    window.OBMS_UI.showToast(`Request ${id} marked as rejected.`, 'info');
  } catch (err) {
    window.OBMS_UI.showToast(err.message || `Failed to reject request ${id}`, 'error');
  }
  setTimeout(loadAdminDashboard, 800);
}
