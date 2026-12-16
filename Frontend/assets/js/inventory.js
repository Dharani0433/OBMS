/**
 * OBMS - Blood Inventory & Availability Controller
 * Excludes expired, quarantined, and unverified stock from public availability; never fakes 0 stock on API errors.
 */

let inventoryItems = [];
let eligibleBanksCount = 0;

document.addEventListener('DOMContentLoaded', () => {
  loadInventory();
  setupInventoryFilters();
});

async function loadInventory() {
  const tableContainer = document.getElementById('inventoryTableContainer');
  const cardsContainer = document.getElementById('inventoryCardsGrid');

  if (tableContainer) {
    window.OBMS_UI.UIState.renderLoading(tableContainer, 'Loading blood inventory...');
  }
  if (cardsContainer) {
    cardsContainer.innerHTML = '<div class="text-muted small">Loading group summary...</div>';
  }

  try {
    const [data, banks] = await Promise.all([
      window.OBMS_API.getBloodInventory({ excludeExpired: 'true' }),
      window.OBMS_API.getBloodBanks({ verifiedOnly: 'true' }).catch(() => [])
    ]);

    const eligibleBanks = (banks || []).filter(
      (b) => b.isActive !== false && b.isVerified === true && b.isTestFacility !== true && !/^(test|demo|sample|dummy)[_-]?bank/i.test(String(b.id || ''))
    );
    eligibleBanksCount = eligibleBanks.length;
    const eligibleBankIds = new Set(eligibleBanks.map((b) => String(b.id)));

    inventoryItems = (data || []).filter((i) => {
      if (String(i.status || '').toUpperCase() !== 'AVAILABLE' || Number(i.availableUnits) <= 0) return false;
      if (/^(test|demo|sample|dummy)[_-]?bank/i.test(String(i.bloodBankId || ''))) return false;
      if (eligibleBanks.length > 0 && !eligibleBankIds.has(String(i.bloodBankId || ''))) return false;
      return true;
    });

    populateBankFilter(eligibleBanks, inventoryItems);
    renderInventoryCards(inventoryItems);
    applyInventoryFilters();
    const updatedEl = document.getElementById('inventoryLastUpdated');
    if (updatedEl) {
      updatedEl.textContent = `Last updated: ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    }
  } catch (error) {
    if (cardsContainer) {
      cardsContainer.innerHTML =
        '<div class="alert alert-warning w-100 mb-0">Stock summary unavailable because the inventory API could not be reached.</div>';
    }
    if (tableContainer) {
      window.OBMS_UI.UIState.renderError(
        tableContainer,
        'Inventory Data Unavailable',
        error.message,
        loadInventory
      );
    }
  }
}

function populateBankFilter(banks, items) {
  const bankFilter = document.getElementById('filterBloodBank');
  if (!bankFilter) return;
  const esc = window.OBMS_UI.escapeHtml;

  const seen = new Map();
  banks.forEach((b) => seen.set(b.id, `${b.name}${b.city ? ` (${b.city})` : ''}`));
  items.forEach((i) => {
    if (i.bloodBankId && !seen.has(i.bloodBankId)) {
      seen.set(i.bloodBankId, i.blood_bank_name || i.bloodBankId);
    }
  });

  const currentVal = bankFilter.value;
  bankFilter.innerHTML =
    '<option value="">All Verified Blood Banks</option>' +
    Array.from(seen.entries())
      .map(([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`)
      .join('');
  if (currentVal && seen.has(currentVal)) bankFilter.value = currentVal;
}

function renderInventoryCards(items) {
  const cardsContainer = document.getElementById('inventoryCardsGrid');
  if (!cardsContainer) return;

  const bloodGroups = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

  cardsContainer.innerHTML = bloodGroups
    .map((bg) => {
      const matching = items.filter((i) => i.bloodGroup === bg);
      const totalUnits = matching.reduce((sum, i) => sum + (Number(i.availableUnits) || 0), 0);
      const badgeStatus = totalUnits === 0 ? 'OUT OF STOCK' : totalUnits < 5 ? 'LOW' : 'AVAILABLE';

      return `
        <div style="background:#ffffff;border:1px solid var(--border-color);border-radius:var(--radius-md);padding:1.1rem;text-align:center;box-shadow:var(--shadow-sm);">
          <div style="margin-bottom:0.5rem;">${window.OBMS_UI.renderBloodBadge(bg)}</div>
          <div style="font-size:1.85rem;font-weight:800;color:var(--text-primary);line-height:1.1;">${totalUnits}</div>
          <div style="font-size:0.75rem;color:var(--text-muted);text-transform:uppercase;font-weight:600;margin-bottom:0.65rem;">Cleared Units</div>
          <div>${window.OBMS_UI.renderStatusBadge(badgeStatus)}</div>
        </div>
      `;
    })
    .join('');
}

function renderInventoryTable(items) {
  const container = document.getElementById('inventoryTableContainer');
  if (!container) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!items || items.length === 0) {
    if (eligibleBanksCount === 0) {
      window.OBMS_UI.UIState.renderEmpty(
        container,
        'No Verified Facilities Available',
        'No administrator-verified blood banks are currently publishing cleared inventory.'
      );
    } else if (inventoryItems.length === 0) {
      window.OBMS_UI.UIState.renderEmpty(
        container,
        'Insufficient Eligible Stock',
        'Verified blood banks do not currently report available screening-cleared, unexpired stock.'
      );
    } else {
      window.OBMS_UI.UIState.renderEmpty(
        container,
        'No Matching Search Results',
        'No available batches matched your search or filter selections.'
      );
    }
    return;
  }

  const rows = items
    .map(
      (item) => `
      <tr>
        <td>${window.OBMS_UI.renderBloodBadge(item.bloodGroup)}</td>
        <td style="font-weight:600;color:var(--text-primary);">${esc(item.componentType || item.component)}</td>
        <td>${esc(item.blood_bank_name || item.bloodBankId)} ${item.blood_bank_city ? `<small class="text-muted">(${esc(item.blood_bank_city)})</small>` : ''}</td>
        <td><strong style="font-size:1.05rem;">${esc(item.availableUnits)}</strong> <small class="text-muted">Units</small></td>
        <td>${esc(item.expiryDate || '—')}</td>
        <td>${window.OBMS_UI.renderStatusBadge(item.status)}</td>
        <td style="color:var(--text-muted);font-size:0.85rem;">${esc(item.updatedAt ? item.updatedAt.split('T')[0] : item.lastUpdated || '—')}</td>
        <td style="text-align:right;">
          <a href="blood-request.html?group=${encodeURIComponent(item.bloodGroup)}&component=${encodeURIComponent(item.componentType || item.component)}&bankId=${encodeURIComponent(item.bloodBankId || '')}" class="btn-blood-outline btn-sm">
            Request
          </a>
        </td>
      </tr>
    `
    )
    .join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr>
            <th>Blood Group</th>
            <th>Component</th>
            <th>Blood Bank</th>
            <th>Cleared Units</th>
            <th>Expiry Date</th>
            <th>Status</th>
            <th>Updated</th>
            <th style="text-align:right;">Action</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function normInventoryComp(v) {
  const s = String(v || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (s === 'WHOLE_BLOOD') return 'WHOLE_BLOOD';
  if (s === 'RBC' || s === 'RED_BLOOD_CELLS' || s === 'PRBC') return 'RED_BLOOD_CELLS';
  if (s === 'PLASMA' || s === 'FFP') return 'PLASMA';
  if (s === 'PLATELETS') return 'PLATELETS';
  return s;
}

function applyInventoryFilters() {
  const q = (document.getElementById('inventorySearch')?.value || '').toLowerCase().trim();
  const group = document.getElementById('filterBloodGroup')?.value || '';
  const comp = document.getElementById('filterComponent')?.value || '';
  const bankId = document.getElementById('filterBloodBank')?.value || '';

  const filtered = inventoryItems.filter((item) => {
    const compName = String(item.componentType || item.component || '');
    const bankName = String(item.blood_bank_name || '');
    const matchSearch =
      !q ||
      String(item.bloodGroup || '').toLowerCase().includes(q) ||
      compName.toLowerCase().includes(q) ||
      bankName.toLowerCase().includes(q);
    const matchGroup = !group || item.bloodGroup === group;
    const matchComp = !comp || normInventoryComp(compName) === normInventoryComp(comp);
    const matchBank = !bankId || String(item.bloodBankId) === String(bankId);
    return matchSearch && matchGroup && matchComp && matchBank;
  });

  renderInventoryTable(filtered);
}

function setupInventoryFilters() {
  ['inventorySearch', 'filterBloodGroup', 'filterComponent', 'filterBloodBank'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener(id === 'inventorySearch' ? 'input' : 'change', applyInventoryFilters);
  });
}
