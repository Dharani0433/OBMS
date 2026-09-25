/**
 * OBMS - Online Blood Management System
 * Blood Inventory & Availability Controller
 */

let inventoryItems = [];

document.addEventListener('DOMContentLoaded', () => {
  loadInventory();
  setupInventoryFilters();
});

async function loadInventory() {
  const tableContainer = document.getElementById('inventoryTableContainer');
  if (tableContainer) {
    window.OBMS_UI.UIState.renderLoading(tableContainer, 'Loading real-time blood inventory...');
  }

  try {
    const data = await window.OBMS_API.getBloodInventory();
    inventoryItems = data || [];
    renderInventoryCards(inventoryItems);
    renderInventoryTable(inventoryItems);
  } catch (error) {
    console.error('Error fetching inventory', error);
    if (tableContainer) {
      window.OBMS_UI.UIState.renderError(tableContainer, 'Failed to fetch inventory', error.message, 'loadInventory()');
    }
  }
}

function renderInventoryCards(items) {
  const cardsContainer = document.getElementById('inventoryCardsGrid');
  if (!cardsContainer) return;

  // Group by blood type to summarize total available units
  const bloodGroups = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
  
  const cardsHtml = bloodGroups.map(bg => {
    const matching = items.filter(i => i.bloodGroup === bg);
    const totalUnits = matching.reduce((sum, i) => sum + (Number(i.availableUnits) || 0), 0);
    
    let status = 'AVAILABLE';
    if (totalUnits === 0) status = 'OUT OF STOCK';
    else if (totalUnits < 10) status = 'LOW';

    return `
      <div style="background:#ffffff;border:1px solid var(--border-color);border-radius:var(--radius-md);padding:1.25rem;text-align:center;box-shadow:var(--shadow-sm);transition:transform 0.15s ease;">
        <div style="margin-bottom:0.5rem;">${window.OBMS_UI.renderBloodBadge(bg)}</div>
        <div style="font-size:2rem;font-weight:800;color:var(--text-primary);line-height:1.1;">${totalUnits}</div>
        <div style="font-size:0.75rem;color:var(--text-muted);text-transform:uppercase;font-weight:600;margin-bottom:0.75rem;">Units in Stock</div>
        <div>${window.OBMS_UI.renderStatusBadge(status)}</div>
      </div>
    `;
  }).join('');

  cardsContainer.innerHTML = cardsHtml;
}

function renderInventoryTable(items) {
  const container = document.getElementById('inventoryTableContainer');
  if (!container) return;

  if (!items || items.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No Blood Units Matching Criteria', 'Try clearing your search query or filters to see all available inventory.');
    return;
  }

  const rows = items.map(item => `
    <tr>
      <td>${window.OBMS_UI.renderBloodBadge(item.bloodGroup)}</td>
      <td style="font-weight:600;color:var(--text-primary);">${item.component}</td>
      <td>
        <span style="font-size:1.05rem;font-weight:700;color:${item.availableUnits > 0 ? 'var(--text-primary)' : 'var(--status-out)'};">
          ${item.availableUnits}
        </span>
        <small style="color:var(--text-muted);margin-left:2px;">Units</small>
      </td>
      <td><i class="fa-regular fa-calendar-xmark text-muted" style="margin-right:6px;"></i>${item.expiryDate}</td>
      <td>${window.OBMS_UI.renderStatusBadge(item.status)}</td>
      <td style="color:var(--text-muted);font-size:0.85rem;"><i class="fa-solid fa-clock-rotate-left" style="margin-right:4px;"></i>${item.lastUpdated}</td>
      <td style="text-align:right;">
        <a href="blood-request.html?group=${encodeURIComponent(item.bloodGroup)}&component=${encodeURIComponent(item.component)}" class="btn-blood-outline btn-sm">
          Request
        </a>
      </td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr>
            <th>Blood Group</th>
            <th>Component</th>
            <th>Available Units</th>
            <th>Expiry Date</th>
            <th>Status</th>
            <th>Last Updated</th>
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

function setupInventoryFilters() {
  const searchInput = document.getElementById('inventorySearch');
  const groupFilter = document.getElementById('filterBloodGroup');
  const componentFilter = document.getElementById('filterComponent');
  const statusFilter = document.getElementById('filterStatus');

  function applyFilters() {
    const q = (searchInput ? searchInput.value : '').toLowerCase().trim();
    const group = groupFilter ? groupFilter.value : '';
    const comp = componentFilter ? componentFilter.value : '';
    const status = statusFilter ? statusFilter.value : '';

    const filtered = inventoryItems.filter(item => {
      const matchSearch = !q || item.bloodGroup.toLowerCase().includes(q) || item.component.toLowerCase().includes(q);
      const matchGroup = !group || item.bloodGroup === group;
      const matchComp = !comp || item.component === comp;
      const matchStatus = !status || item.status === status;
      return matchSearch && matchGroup && matchComp && matchStatus;
    });

    renderInventoryTable(filtered);
  }

  if (searchInput) searchInput.addEventListener('input', applyFilters);
  if (groupFilter) groupFilter.addEventListener('change', applyFilters);
  if (componentFilter) componentFilter.addEventListener('change', applyFilters);
  if (statusFilter) statusFilter.addEventListener('change', applyFilters);
}
