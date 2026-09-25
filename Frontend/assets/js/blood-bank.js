/**
 * OBMS - Online Blood Management System
 * Blood Banks Directory & Locator Controller
 */

let allBloodBanks = [];

document.addEventListener('DOMContentLoaded', () => {
  loadBloodBanks();
  setupBankFilters();
});

async function loadBloodBanks() {
  const gridContainer = document.getElementById('bloodBanksGrid');
  if (gridContainer) {
    window.OBMS_UI.UIState.renderLoading(gridContainer, 'Loading authorized blood banks...');
  }

  try {
    const data = await window.OBMS_API.getBloodBanks();
    allBloodBanks = data || [];
    renderBloodBanks(allBloodBanks);
    populateCityDropdown(allBloodBanks);
  } catch (error) {
    console.error('Error fetching blood banks', error);
    if (gridContainer) {
      window.OBMS_UI.UIState.renderError(gridContainer, 'Failed to load blood banks', error.message, 'loadBloodBanks()');
    }
  }
}

function renderBloodBanks(banks) {
  const gridContainer = document.getElementById('bloodBanksGrid');
  if (!gridContainer) return;

  if (!banks || banks.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(gridContainer, 'No Blood Banks Found', 'Try adjusting your city filter or search keywords.');
    return;
  }

  const cardsHtml = banks.map(bank => `
    <article class="blood-bank-card">
      <div class="bb-header">
        <div>
          <h3 class="bb-title">${bank.name}</h3>
          <span class="badge bg-light text-muted border"><i class="fa-solid fa-location-dot text-danger"></i> ${bank.city}</span>
        </div>
        <span class="badge-blood badge-status-available">
          <i class="fa-solid fa-clock"></i> ${bank.operatingStatus}
        </span>
      </div>

      <ul class="bb-meta-list">
        <li>
          <i class="fa-solid fa-map-pin"></i>
          <span>${bank.address}</span>
        </li>
        <li>
          <i class="fa-solid fa-phone"></i>
          <a href="tel:${bank.phone}" style="color:var(--text-secondary);font-weight:500;">${bank.phone}</a>
        </li>
        <li>
          <i class="fa-solid fa-envelope"></i>
          <a href="mailto:${bank.email}" style="color:var(--text-secondary);">${bank.email}</a>
        </li>
      </ul>

      <div style="background:var(--bg-body);padding:0.65rem 0.85rem;border-radius:var(--radius-sm);margin-bottom:1rem;display:flex;align-items:center;justify-content:space-between;">
        <span style="font-size:0.825rem;color:var(--text-muted);font-weight:600;">Stock Available:</span>
        <span style="font-size:1.1rem;font-weight:800;color:var(--primary-color);">${bank.availableUnits} <small style="font-size:0.75rem;font-weight:500;">Units</small></span>
      </div>

      <div class="bb-footer">
        <button class="btn-blood-ghost btn-sm" onclick="showBankDetails('${bank.id}')">
          <i class="fa-regular fa-eye"></i> Details
        </button>
        <a href="blood-request.html?bankId=${bank.id}&bankName=${encodeURIComponent(bank.name)}" class="btn-blood-primary btn-sm">
          <i class="fa-solid fa-hand-holding-droplet"></i> Request Blood
        </a>
      </div>
    </article>
  `).join('');

  gridContainer.innerHTML = cardsHtml;
}

function populateCityDropdown(banks) {
  const citySelect = document.getElementById('bankCityFilter');
  if (!citySelect) return;

  const cities = Array.from(new Set(banks.map(b => b.city).filter(Boolean)));
  citySelect.innerHTML = '<option value="">All Cities</option>' + 
    cities.map(c => `<option value="${c}">${c}</option>`).join('');
}

function setupBankFilters() {
  const searchInput = document.getElementById('bankSearchInput');
  const citySelect = document.getElementById('bankCityFilter');

  function applyFilters() {
    const q = (searchInput ? searchInput.value : '').toLowerCase().trim();
    const city = citySelect ? citySelect.value : '';

    const filtered = allBloodBanks.filter(b => {
      const matchSearch = !q || b.name.toLowerCase().includes(q) || b.address.toLowerCase().includes(q);
      const matchCity = !city || b.city === city;
      return matchSearch && matchCity;
    });

    renderBloodBanks(filtered);
  }

  if (searchInput) searchInput.addEventListener('input', applyFilters);
  if (citySelect) citySelect.addEventListener('change', applyFilters);
}

function showBankDetails(bankId) {
  const bank = allBloodBanks.find(b => b.id === bankId);
  if (!bank) return;

  const modalBody = document.getElementById('bankModalBody');
  if (modalBody) {
    modalBody.innerHTML = `
      <div style="text-align:center;margin-bottom:1.5rem;">
        <div class="blood-drop-avatar" style="margin:0 auto 1rem;">
          <i class="fa-solid fa-hospital"></i>
        </div>
        <h4 style="font-weight:800;font-size:1.35rem;margin-bottom:0.25rem;">${bank.name}</h4>
        <span class="badge bg-light text-dark border">${bank.city} Branch</span>
      </div>

      <div style="background:var(--bg-body);padding:1rem;border-radius:var(--radius-sm);margin-bottom:1.25rem;">
        <div style="font-size:0.825rem;color:var(--text-muted);text-transform:uppercase;font-weight:700;margin-bottom:0.5rem;">Centre Contact Details</div>
        <p style="margin-bottom:0.4rem;font-size:0.9rem;"><strong>Address:</strong> ${bank.address}</p>
        <p style="margin-bottom:0.4rem;font-size:0.9rem;"><strong>Hotline:</strong> ${bank.phone}</p>
        <p style="margin-bottom:0.4rem;font-size:0.9rem;"><strong>Email:</strong> ${bank.email}</p>
        <p style="margin-bottom:0;font-size:0.9rem;"><strong>Hours:</strong> ${bank.operatingStatus}</p>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;background:var(--primary-light);padding:1rem;border-radius:var(--radius-sm);border:1px solid var(--primary-border);">
        <div>
          <div style="font-weight:700;color:var(--primary-color);">Total Available Stock</div>
          <div style="font-size:0.8rem;color:var(--text-secondary);">Verified by central laboratory</div>
        </div>
        <div style="font-size:1.6rem;font-weight:800;color:var(--primary-color);">${bank.availableUnits} Units</div>
      </div>
    `;
    window.OBMS_UI.openModal('bankDetailModal');
  }
}
