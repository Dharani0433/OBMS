/**
 * OBMS - Recipient Portal Controller
 * Fixes FULFILLED status filtering, urgency rendering, request cancellation, and XSS escaping.
 */

let recipientRequestsCache = [];

document.addEventListener('DOMContentLoaded', () => {
  if (window.OBMS_AUTH && !window.OBMS_AUTH.requireAuth(['RECIPIENT', 'HOSPITAL', 'ADMIN'])) {
    return;
  }
  loadRecipientData();
  setupRecipientProfileForm();
});

async function loadRecipientData() {
  const currentReqContainer = document.getElementById('recipientCurrentRequests');
  const historyContainer = document.getElementById('recipientRequestHistory');
  const inventorySnapshot = document.getElementById('recipientBloodAvailability');

  if (currentReqContainer) window.OBMS_UI.UIState.renderLoading(currentReqContainer, 'Loading active requests...');
  if (historyContainer) window.OBMS_UI.UIState.renderLoading(historyContainer, 'Loading request history...');
  if (inventorySnapshot) window.OBMS_UI.UIState.renderLoading(inventorySnapshot, 'Loading verified stock...');

  try {
    const [profile, requests, inventory] = await Promise.all([
      window.OBMS_API.getRecipientProfile().catch(() => null),
      window.OBMS_API.getBloodRequests(),
      window.OBMS_API.getBloodInventory()
    ]);

    if (profile) {
      const nameEl = document.getElementById('recipientProfileName');
      const metaEl = document.getElementById('recipientProfileMeta');
      if (nameEl) nameEl.textContent = profile.name || 'Recipient';
      if (metaEl) metaEl.textContent = `${profile.email || ''} • ${profile.city || 'Location not set'}`;

      const editName = document.getElementById('editRecipName');
      const editPhone = document.getElementById('editRecipPhone');
      const editCity = document.getElementById('editRecipCity');
      if (editName) editName.value = profile.name || '';
      if (editPhone) editPhone.value = profile.phone || '';
      if (editCity) editCity.value = profile.city || '';
    }

    recipientRequestsCache = requests || [];

    const activeList = recipientRequestsCache.filter((r) => {
      const st = String(r.requestStatus || r.status || '').toUpperCase();
      return st === 'PENDING' || st === 'APPROVED';
    });

    const historyList = recipientRequestsCache.filter((r) => {
      const st = String(r.requestStatus || r.status || '').toUpperCase();
      return st === 'FULFILLED' || st === 'REJECTED' || st === 'CANCELLED';
    });

    renderActiveRequests(activeList);
    renderRequestHistory(historyList);
    renderInventorySnapshot(inventory || []);
    if (window.OBMS_UI.refreshNotifications) {
      window.OBMS_UI.refreshNotifications();
    }
  } catch (error) {
    if (currentReqContainer) {
      window.OBMS_UI.UIState.renderError(currentReqContainer, 'Unable to load requests', error.message, loadRecipientData);
    }
    if (historyContainer) {
      window.OBMS_UI.UIState.renderError(historyContainer, 'Unable to load history', error.message, loadRecipientData);
    }
    if (inventorySnapshot) {
      window.OBMS_UI.UIState.renderError(inventorySnapshot, 'Availability unavailable', error.message, loadRecipientData);
    }
  }
}

function renderActiveRequests(requests) {
  const container = document.getElementById('recipientCurrentRequests');
  if (!container) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!requests || requests.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(
      container,
      'No Active Blood Requests',
      'You currently have no PENDING or APPROVED blood requests.'
    );
    return;
  }

  const rows = requests
    .map((r) => {
      const st = String(r.requestStatus || r.status || 'PENDING').toUpperCase();
      return `
        <tr>
          <td><strong>${esc(r.id)}</strong></td>
          <td>${window.OBMS_UI.renderBloodBadge(r.bloodGroup)}</td>
          <td>${esc(r.componentType || r.component || 'Whole Blood')}</td>
          <td><span class="badge bg-light text-dark border">${esc(r.requiredQuantity || r.units || 1)} Unit(s)</span></td>
          <td>${esc(r.hospital || '—')}</td>
          <td>${esc(r.bloodBankName || r.bloodBankId || 'Any Verified Bank')}</td>
          <td>${window.OBMS_UI.renderUrgencyBadge(r.urgency)}</td>
          <td>${window.OBMS_UI.renderStatusBadge(st)}</td>
          <td style="text-align:right;white-space:nowrap;">
            <button type="button" class="btn-blood-ghost btn-sm recip-detail-btn" data-id="${esc(r.id)}">Details</button>
            <button type="button" class="btn-blood-ghost btn-sm text-danger recip-cancel-btn" data-id="${esc(r.id)}">Cancel</button>
          </td>
        </tr>
      `;
    })
    .join('');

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
            <th>Blood Bank</th>
            <th>Urgency</th>
            <th>Status</th>
            <th style="text-align:right;">Actions</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;

  bindRequestRowActions(container);
}

function renderRequestHistory(requests) {
  const container = document.getElementById('recipientRequestHistory');
  if (!container) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!requests || requests.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(
      container,
      'No Past History',
      'Fulfilled, rejected, and cancelled requests will appear here.'
    );
    return;
  }

  const rows = requests
    .map((r) => {
      const st = String(r.requestStatus || r.status || '').toUpperCase();
      return `
        <tr>
          <td>${esc(r.required_date || (r.requestedAt ? r.requestedAt.split('T')[0] : '—'))}</td>
          <td><strong>${esc(r.id)}</strong></td>
          <td>${window.OBMS_UI.renderBloodBadge(r.bloodGroup)}</td>
          <td>${esc(r.componentType || r.component || 'Whole Blood')}</td>
          <td>${esc(r.requiredQuantity || r.units || 1)} Unit(s)</td>
          <td>${esc(r.hospital || '—')}</td>
          <td>${window.OBMS_UI.renderStatusBadge(st)}</td>
          <td style="text-align:right;">
            <button type="button" class="btn-blood-ghost btn-sm recip-detail-btn" data-id="${esc(r.id)}">Details</button>
          </td>
        </tr>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Request ID</th>
            <th>Blood Group</th>
            <th>Component</th>
            <th>Units</th>
            <th>Hospital</th>
            <th>Status</th>
            <th style="text-align:right;">Details</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;

  bindRequestRowActions(container);
}

function bindRequestRowActions(container) {
  container.querySelectorAll('.recip-detail-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-id');
      showRequestDetailModal(id);
    });
  });

  container.querySelectorAll('.recip-cancel-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-id');
      if (!window.confirm('Are you sure you want to cancel this blood request?')) return;
      btn.disabled = true;
      try {
        await window.OBMS_API.updateBloodRequest(id, { status: 'CANCELLED' });
        window.OBMS_UI.showToast(`Request ${id} cancelled.`, 'success');
        await loadRecipientData();
      } catch (err) {
        window.OBMS_UI.showToast(err.message || 'Failed to cancel blood request', 'error');
        btn.disabled = false;
      }
    });
  });
}

function showRequestDetailModal(requestId) {
  const req = recipientRequestsCache.find((r) => r.id === requestId);
  const body = document.getElementById('requestDetailBody');
  if (!req || !body) return;
  const esc = window.OBMS_UI.escapeHtml;

  body.innerHTML = `
    <div style="background:var(--bg-body);padding:1rem;border-radius:var(--radius-sm);font-size:0.9rem;">
      <p class="mb-2"><strong>Request ID:</strong> ${esc(req.id)}</p>
      <p class="mb-2"><strong>Blood Group &amp; Component:</strong> ${esc(req.bloodGroup)} (${esc(req.componentType)})</p>
      <p class="mb-2"><strong>Required Units:</strong> ${esc(req.requiredQuantity)}</p>
      <p class="mb-2"><strong>Hospital:</strong> ${esc(req.hospital || '—')} (${esc(req.location || '—')})</p>
      <p class="mb-2"><strong>Blood Bank:</strong> ${esc(req.bloodBankName || req.bloodBankId || 'Any Verified Bank')}</p>
      <p class="mb-2"><strong>Urgency:</strong> ${window.OBMS_UI.renderUrgencyBadge(req.urgency)}</p>
      <p class="mb-2"><strong>Status:</strong> ${window.OBMS_UI.renderStatusBadge(req.requestStatus || req.status)}</p>
      <p class="mb-2"><strong>Requested At:</strong> ${esc(req.requestedAt || '—')}</p>
      <p class="mb-2"><strong>Approved At:</strong> ${esc(req.approvedAt || '—')}</p>
      <p class="mb-2"><strong>Fulfilled At:</strong> ${esc(req.fulfilledAt || '—')}</p>
      <p class="mb-0"><strong>Clinical Notes:</strong> ${esc(req.requestReason || req.notes || '—')}</p>
    </div>
  `;
  window.OBMS_UI.openModal('requestDetailModal');
}

function renderInventorySnapshot(inventory) {
  const container = document.getElementById('recipientBloodAvailability');
  if (!container) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!inventory || inventory.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(
      container,
      'No Verified Stock Listed',
      'No cleared units from verified blood banks are currently listed. Confirm availability directly with a blood bank.'
    );
    return;
  }

  const cardsHtml = inventory
    .slice(0, 6)
    .map(
      (item) => `
      <div style="background:#ffffff;border:1px solid var(--border-color);border-radius:var(--radius-sm);padding:0.75rem 1rem;display:flex;align-items:center;justify-content:space-between;">
        <div>
          ${window.OBMS_UI.renderBloodBadge(item.bloodGroup)}
          <div style="font-size:0.75rem;color:var(--text-muted);margin-top:2px;">${esc(item.componentType || item.component)}</div>
          <div style="font-size:0.72rem;color:var(--text-light);">${esc(item.blood_bank_name || item.bloodBankId)}</div>
        </div>
        <div style="text-align:right;">
          <span style="font-weight:700;font-size:1.05rem;color:var(--text-primary);">${esc(item.availableUnits)}</span> <span style="font-size:0.75rem;color:var(--text-muted);">Units</span>
          <div>${window.OBMS_UI.renderStatusBadge(item.status)}</div>
        </div>
      </div>
    `
    )
    .join('');

  container.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fill, minmax(230px, 1fr));gap:0.75rem;">
      ${cardsHtml}
    </div>
  `;
}

function setupRecipientProfileForm() {
  const form = document.getElementById('editRecipientProfileForm');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('saveRecipProfileBtn');
    if (btn.disabled) return;

    btn.disabled = true;
    btn.textContent = 'Saving...';

    try {
      await window.OBMS_API.updateRecipientProfile({
        name: document.getElementById('editRecipName').value.trim(),
        phone: document.getElementById('editRecipPhone').value.trim(),
        city: document.getElementById('editRecipCity').value.trim()
      });
      window.OBMS_UI.closeModal('editRecipientProfileModal');
      window.OBMS_UI.showToast('Profile updated successfully.', 'success');
      await loadRecipientData();
    } catch (err) {
      window.OBMS_UI.showToast(err.message || 'Failed to update profile', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Changes';
    }
  });
}
