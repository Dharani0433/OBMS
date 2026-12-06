/**
 * OBMS - Recipient Portal Controller
 * Fixes FULFILLED status filtering, urgency rendering, request cancellation, and XSS escaping.
 */

let recipientRequestsCache = [];

document.addEventListener('DOMContentLoaded', () => {
  const allowedRoles = window.OBMS_AUTH && window.OBMS_AUTH.PUBLIC_ROLES
    ? [...window.OBMS_AUTH.PUBLIC_ROLES, 'HOSPITAL', 'ADMIN']
    : ['USER', 'DONOR', 'RECIPIENT', 'HOSPITAL', 'ADMIN'];
  if (window.OBMS_AUTH && !window.OBMS_AUTH.requireAuth(allowedRoles)) {
    return;
  }
  loadRecipientData();
  setupRecipientProfileForm();
});

async function loadRecipientData() {
  const prevScrollY = window.scrollY;
  const currentReqContainer = document.getElementById('recipientCurrentRequests');
  const historyContainer = document.getElementById('recipientRequestHistory');
  const inventorySnapshot = document.getElementById('recipientBloodAvailability');

  if (currentReqContainer && !currentReqContainer.innerHTML.trim()) window.OBMS_UI.UIState.renderLoading(currentReqContainer, 'Loading active requests...');
  if (historyContainer && !historyContainer.innerHTML.trim()) window.OBMS_UI.UIState.renderLoading(historyContainer, 'Loading request history...');
  if (inventorySnapshot && !inventorySnapshot.innerHTML.trim()) window.OBMS_UI.UIState.renderLoading(inventorySnapshot, 'Loading verified stock...');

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
    if (prevScrollY > 0) {
      requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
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
          <td class="font-monospace small"><span class="d-inline-block text-truncate fw-semibold" style="max-width:96px;" title="${esc(r.id)}">${esc(r.id)}</span></td>
          <td class="text-nowrap">${window.OBMS_UI.renderBloodBadge(r.bloodGroup)}</td>
          <td class="small text-nowrap">${esc(r.componentType || r.component || 'Whole Blood')}</td>
          <td class="text-nowrap"><span class="badge bg-light text-dark border">${esc(r.requiredQuantity || r.units || 1)} Unit(s)</span></td>
          <td class="small">${esc(r.hospital || '—')}</td>
          <td class="small">${esc(r.bloodBankName || r.bloodBankId || 'Any Verified Bank')}</td>
          <td class="text-nowrap">${window.OBMS_UI.renderUrgencyBadge(r.urgency)}</td>
          <td class="text-nowrap">${window.OBMS_UI.renderStatusBadge(st)}</td>
          <td style="text-align:right;white-space:nowrap;">
            <button type="button" class="btn btn-table-action btn-outline-secondary recip-detail-btn" data-id="${esc(r.id)}">Details</button>
            <button type="button" class="btn btn-table-action btn-outline-danger recip-cancel-btn" data-id="${esc(r.id)}">Cancel</button>
          </td>
        </tr>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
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
          <td class="text-nowrap small">${esc(r.required_date || (r.requestedAt ? r.requestedAt.split('T')[0] : '—'))}</td>
          <td class="font-monospace small"><span class="d-inline-block text-truncate fw-semibold" style="max-width:96px;" title="${esc(r.id)}">${esc(r.id)}</span></td>
          <td class="text-nowrap">${window.OBMS_UI.renderBloodBadge(r.bloodGroup)}</td>
          <td class="small text-nowrap">${esc(r.componentType || r.component || 'Whole Blood')}</td>
          <td class="text-nowrap">${esc(r.requiredQuantity || r.units || 1)} Unit(s)</td>
          <td class="small">${esc(r.hospital || '—')}</td>
          <td class="text-nowrap">${window.OBMS_UI.renderStatusBadge(st)}</td>
          <td style="text-align:right;" class="text-nowrap">
            <button type="button" class="btn btn-table-action btn-outline-secondary recip-detail-btn" data-id="${esc(r.id)}">Details</button>
          </td>
        </tr>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table obms-table-compact">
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
  const statusVal = String(req.requestStatus || req.status || 'PENDING').toUpperCase();
  const isRejectedOrCancelled = statusVal === 'REJECTED' || statusVal === 'CANCELLED';
  const step1Cls = 'reached';
  const step2Cls = isRejectedOrCancelled
    ? 'rejected'
    : ['APPROVED', 'FULFILLED', 'COMPLETED'].includes(statusVal)
    ? 'completed'
    : '';
  const step3Cls = isRejectedOrCancelled
    ? ''
    : ['FULFILLED', 'COMPLETED'].includes(statusVal)
    ? 'completed'
    : '';

  body.innerHTML = `
    <div style="background:var(--bg-body);padding:1rem;border-radius:var(--radius-sm);font-size:0.9rem;">
      <div class="mb-3">
        <div class="small fw-semibold text-muted mb-1">Requisition Timeline</div>
        <div class="obms-timeline">
          <span class="obms-timeline-step ${step1Cls}">1. Requested</span>
          <span class="obms-timeline-step ${step2Cls}">${isRejectedOrCancelled ? `2. ${esc(statusVal)}` : '2. Approved'}</span>
          ${isRejectedOrCancelled ? '' : `<span class="obms-timeline-step ${step3Cls}">3. Fulfilled</span>`}
        </div>
      </div>
      <p class="mb-2"><strong>Request ID:</strong> ${esc(req.id)}</p>
      <p class="mb-2"><strong>Blood Group &amp; Component:</strong> ${esc(req.bloodGroup)} (${esc(req.componentType)})</p>
      <p class="mb-2"><strong>Required Units:</strong> ${esc(req.requiredQuantity)}</p>
      <p class="mb-2"><strong>Hospital:</strong> ${esc(req.hospital || '—')} (${esc(req.location || '—')})</p>
      <p class="mb-2"><strong>Blood Bank:</strong> ${esc(req.bloodBankName || req.bloodBankId || 'Any Verified Bank')}</p>
      <p class="mb-2"><strong>Urgency:</strong> ${window.OBMS_UI.renderUrgencyBadge(req.urgency)}</p>
      <p class="mb-2"><strong>Status:</strong> ${window.OBMS_UI.renderStatusBadge(req.requestStatus || req.status)} <span class="badge bg-light text-dark border ms-1">${esc(String(req.coordinationStatus || req.requestStatus || 'SUBMITTED').replace(/_/g, ' '))}</span></p>
      ${req.responseSummary ? `<p class="mb-2"><strong>Facility Response:</strong> ${esc(req.responseSummary)}</p>` : ''}
      ${req.rejectionReason ? `<p class="mb-2 text-danger"><strong>Rejection Reason:</strong> ${esc(req.rejectionReason)}</p>` : ''}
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
  const updatedEl = document.getElementById('recipientAvailabilityUpdatedAt');
  if (updatedEl) {
    updatedEl.textContent = `Last updated: ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }

  if (!inventory || inventory.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(
      container,
      'No Verified Stock Listed',
      'No cleared units from verified blood banks are currently listed. Confirm availability directly with a blood bank.'
    );
    return;
  }

  const cardsHtml = inventory
    .filter((item) => String(item.status || '').toUpperCase() === 'AVAILABLE' && Number(item.availableUnits) > 0 && !/^(test|demo|sample|dummy)[_-]?bank/i.test(String(item.bloodBankId || '')))
    .slice(0, 8)
    .map(
      (item) => `
      <div style="background:#ffffff;border:1px solid var(--border-color);border-radius:var(--radius-sm);padding:0.7rem 0.9rem;display:flex;align-items:center;justify-content:space-between;gap:0.6rem;">
        <div style="min-width:0;flex:1;">
          ${window.OBMS_UI.renderBloodBadge(item.bloodGroup)}
          <div class="text-truncate" style="font-size:0.76rem;color:var(--text-secondary);font-weight:600;margin-top:3px;" title="${esc(item.componentType || item.component)}">${esc(item.componentType || item.component)}</div>
          <div class="text-truncate" style="font-size:0.72rem;color:var(--text-muted);" title="${esc(item.blood_bank_name || item.bloodBankId)}">${esc(item.blood_bank_name || item.bloodBankId)}</div>
        </div>
        <div style="text-align:right;flex-shrink:0;">
          <span style="font-weight:700;font-size:1.05rem;color:var(--text-primary);">${esc(item.availableUnits)}</span> <span style="font-size:0.75rem;color:var(--text-muted);">Units</span>
          <div class="mt-1">${window.OBMS_UI.renderStatusBadge(item.status)}</div>
        </div>
      </div>
    `
    )
    .join('');

  if (!cardsHtml) {
    window.OBMS_UI.UIState.renderEmpty(
      container,
      'No Verified Stock Listed',
      'No cleared units from verified blood banks are currently listed. Confirm availability directly with a blood bank.'
    );
    return;
  }

  container.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fill, minmax(220px, 1fr));gap:0.75rem;">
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
