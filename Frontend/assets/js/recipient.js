/**
 * OBMS - Online Blood Management System
 * Recipient Portal Controller
 */

document.addEventListener('DOMContentLoaded', () => {
  if (window.OBMS_AUTH && !window.OBMS_AUTH.requireAuth(['RECIPIENT', 'ADMIN'])) {
    return;
  }
  loadRecipientData();
  setupFilters();
});

async function loadRecipientData() {
  const currentReqContainer = document.getElementById('recipientCurrentRequests');
  const historyContainer = document.getElementById('recipientRequestHistory');
  const inventorySnapshot = document.getElementById('recipientBloodAvailability');

  if (currentReqContainer) window.OBMS_UI.UIState.renderLoading(currentReqContainer, 'Loading active requests...');
  if (historyContainer) window.OBMS_UI.UIState.renderLoading(historyContainer, 'Loading request history...');

  try {
    const [requests, inventory] = await Promise.all([
      window.OBMS_API.getBloodRequests(),
      window.OBMS_API.getBloodInventory()
    ]);

    // Active requests (PENDING, APPROVED, IN PROGRESS)
    const activeList = requests ? requests.filter(r => r.status === 'PENDING' || r.status === 'APPROVED') : [];
    // Past requests (COMPLETED, REJECTED)
    const historyList = requests ? requests.filter(r => r.status === 'COMPLETED' || r.status === 'REJECTED') : [];

    renderActiveRequests(activeList);
    renderRequestHistory(historyList);
    renderInventorySnapshot(inventory);
  } catch (error) {
    console.error('Error loading recipient data', error);
    if (currentReqContainer) {
      window.OBMS_UI.UIState.renderError(currentReqContainer, 'Unable to load requests', error.message, 'loadRecipientData()');
    }
  }
}

function renderActiveRequests(requests) {
  const container = document.getElementById('recipientCurrentRequests');
  if (!container) return;

  if (!requests || requests.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No Active Blood Requests', 'You currently do not have any pending or urgent requests in progress.');
    return;
  }

  const rows = requests.map(r => `
    <tr>
      <td><strong>${r.id}</strong></td>
      <td>${window.OBMS_UI.renderBloodBadge(r.bloodGroup)}</td>
      <td>${r.component || 'Whole Blood'}</td>
      <td><span class="badge bg-light text-dark border">${r.units} Unit${r.units > 1 ? 's' : ''}</span></td>
      <td>${r.hospital}</td>
      <td>${window.OBMS_UI.renderUrgencyBadge(r.urgency)}</td>
      <td>${window.OBMS_UI.renderStatusBadge(r.status)}</td>
      <td style="text-align:right;">
        <button class="btn-blood-outline btn-sm" onclick="trackLiveStatus('${r.id}')">
          <i class="fa-solid fa-location-crosshairs"></i> Track
        </button>
      </td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr>
            <th>Request ID</th>
            <th>Blood Group</th>
            <th>Component</th>
            <th>Units</th>
            <th>Hospital</th>
            <th>Urgency</th>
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

function renderRequestHistory(requests) {
  const container = document.getElementById('recipientRequestHistory');
  if (!container) return;

  if (!requests || requests.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No Past History', 'Past completed requests will appear here for record-keeping.');
    return;
  }

  const rows = requests.map(r => `
    <tr>
      <td>${r.date || 'Recent'}</td>
      <td><strong>${r.id}</strong></td>
      <td>${window.OBMS_UI.renderBloodBadge(r.bloodGroup)}</td>
      <td>${r.units} Unit${r.units > 1 ? 's' : ''}</td>
      <td>${r.hospital}</td>
      <td>${window.OBMS_UI.renderStatusBadge(r.status)}</td>
      <td style="text-align:right;">
        <button class="btn-blood-ghost btn-sm" onclick="downloadInvoice('${r.id}')">
          <i class="fa-solid fa-file-invoice"></i> Receipt
        </button>
      </td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Request ID</th>
            <th>Blood Group</th>
            <th>Units</th>
            <th>Hospital</th>
            <th>Status</th>
            <th style="text-align:right;">Receipt</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>
    </div>
  `;
}

function renderInventorySnapshot(inventory) {
  const container = document.getElementById('recipientBloodAvailability');
  if (!container || !inventory) return;

  const cardsHtml = inventory.slice(0, 6).map(item => `
    <div style="background:#ffffff;border:1px solid var(--border-color);border-radius:var(--radius-sm);padding:0.75rem 1rem;display:flex;align-items:center;justify-content:space-between;">
      <div>
        ${window.OBMS_UI.renderBloodBadge(item.bloodGroup)}
        <div style="font-size:0.75rem;color:var(--text-muted);margin-top:2px;">${item.component}</div>
      </div>
      <div style="text-align:right;">
        <span style="font-weight:700;font-size:1.05rem;color:var(--text-primary);">${item.availableUnits}</span> <span style="font-size:0.75rem;color:var(--text-muted);">Units</span>
        <div>${window.OBMS_UI.renderStatusBadge(item.status)}</div>
      </div>
    </div>
  `).join('');

  container.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fill, minmax(220px, 1fr));gap:0.75rem;">
      ${cardsHtml}
    </div>
  `;
}

function trackLiveStatus(requestId) {
  window.OBMS_UI.showToast(`Request ${requestId} is currently being processed by nearest Blood Bank. ETA: 45 mins`, 'info');
}

function downloadInvoice(requestId) {
  window.OBMS_UI.showToast(`Downloading digital receipt for ${requestId}...`, 'success');
}

function setupFilters() {
  // Setup if additional search filters exist on page
}
