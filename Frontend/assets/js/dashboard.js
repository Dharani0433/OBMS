/**
 * OBMS - Online Blood Management System
 * User Dashboard Controller
 */

document.addEventListener('DOMContentLoaded', () => {
  // If not logged in, auth is verified or fallback user is set for development
  loadDashboardData();
  setupEventListeners();
});

async function loadDashboardData() {
  const tableContainer = document.getElementById('recentActivityBody');
  if (tableContainer) {
    window.OBMS_UI.UIState.renderLoading(tableContainer, 'Loading recent activities...');
  }

  try {
    // Concurrent fetch for dashboard overview
    const [requests, donations, inventory] = await Promise.all([
      window.OBMS_API.getBloodRequests(),
      window.OBMS_API.getDonations(),
      window.OBMS_API.getBloodInventory()
    ]);

    // Calculate metrics
    const totalRequests = requests ? requests.length : 0;
    const totalDonations = donations ? donations.length : 0;
    const pendingRequests = requests ? requests.filter(r => r.status === 'PENDING').length : 0;
    const availableUnits = inventory ? inventory.reduce((acc, curr) => acc + (curr.availableUnits || 0), 0) : 0;

    // Render Metrics
    updateCount('statBloodRequests', totalRequests);
    updateCount('statDonations', totalDonations);
    updateCount('statAvailableBlood', availableUnits);
    updateCount('statPendingRequests', pendingRequests);

    // Merge recent activities
    const activities = [];
    if (requests && requests.length) {
      requests.forEach(r => {
        activities.push({
          date: r.date || 'Recent',
          activity: `Blood Request for ${r.bloodGroup} (${r.units} unit${r.units > 1 ? 's' : ''}) at ${r.hospital}`,
          status: r.status,
          type: 'request'
        });
      });
    }

    if (donations && donations.length) {
      donations.forEach(d => {
        activities.push({
          date: d.date || 'Recent',
          activity: `Donated ${d.units} unit of ${d.bloodGroup} at ${d.bloodBank}`,
          status: d.status,
          type: 'donation'
        });
      });
    }

    renderRecentActivity(activities);
  } catch (error) {
    console.error('Failed to load dashboard data', error);
    if (tableContainer) {
      window.OBMS_UI.UIState.renderError(tableContainer, 'Failed to load activity', error.message, 'loadDashboardData()');
    }
  }
}

function updateCount(elementId, value) {
  const el = document.getElementById(elementId);
  if (el) el.textContent = value.toLocaleString();
}

function renderRecentActivity(activities) {
  const tableBody = document.getElementById('recentActivityBody');
  if (!tableBody) return;

  if (!activities || activities.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(tableBody, 'No recent activity', 'Activities will show here once you make requests or donations.');
    return;
  }

  // Sort by date descending if possible
  const rows = activities.slice(0, 7).map(item => `
    <tr>
      <td style="white-space:nowrap;font-weight:500;">
        <i class="fa-regular fa-calendar" style="color:var(--text-light);margin-right:6px;"></i>
        ${item.date}
      </td>
      <td>
        <span style="font-weight:600;color:var(--text-primary);">${item.activity}</span>
      </td>
      <td>${window.OBMS_UI.renderStatusBadge(item.status)}</td>
      <td style="text-align:right;">
        <button class="btn-blood-ghost btn-sm" onclick="viewActivityDetails('${escape(item.activity)}')">
          Details
        </button>
      </td>
    </tr>
  `).join('');

  tableBody.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Activity Summary</th>
            <th>Status</th>
            <th style="text-align:right;">Action</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>
    </div>
  `;
}

function viewActivityDetails(encodedActivity) {
  const title = unescape(encodedActivity);
  alert(`Activity Record:\n\n${title}`);
}

function setupEventListeners() {
  const searchInput = document.getElementById('dashboardSearch');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase().trim();
      const rows = document.querySelectorAll('.obms-table tbody tr');
      rows.forEach(tr => {
        tr.style.display = tr.textContent.toLowerCase().includes(q) ? '' : 'none';
      });
    });
  }
}
