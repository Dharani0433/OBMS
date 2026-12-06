/**
 * OBMS - Blood Banks Directory Controller
 * Clearly distinguishes VERIFIED vs UNVERIFIED institutions and escapes all rendered fields.
 */

let allBloodBanks = [];

document.addEventListener('DOMContentLoaded', () => {
  loadBloodBanks();
  setupBankFilters();
});

async function loadBloodBanks() {
  const gridContainer = document.getElementById('bloodBanksGrid');
  if (gridContainer) {
    window.OBMS_UI.UIState.renderLoading(gridContainer, 'Loading blood banks...');
  }

  try {
    const data = await window.OBMS_API.getBloodBanks();
    allBloodBanks = (data || []).filter(
      (b) => b.isActive !== false && b.isTestFacility !== true && !/^(test|demo|sample|dummy)[_-]?bank/i.test(String(b.id || ''))
    );
    populateCityDropdown(allBloodBanks);
    applyBankFilters();
  } catch (error) {
    if (gridContainer) {
      window.OBMS_UI.UIState.renderError(
        gridContainer,
        'Failed to load blood banks',
        error.message,
        loadBloodBanks
      );
    }
  }
}

function formatOperatingHours(hours) {
  if (!hours) return 'Not specified';
  if (typeof hours === 'string') return hours;
  if (hours.open && hours.close) return `${hours.open} - ${hours.close}`;
  if (hours.weekdays) return `Weekdays: ${hours.weekdays}${hours.weekends ? `, Weekends: ${hours.weekends}` : ''}`;
  return JSON.stringify(hours);
}

function renderBloodBanks(banks) {
  const gridContainer = document.getElementById('bloodBanksGrid');
  if (!gridContainer) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!banks || banks.length === 0) {
    const verFilter = document.getElementById('bankVerifiedFilter')?.value || '';
    if (allBloodBanks.length === 0) {
      window.OBMS_UI.UIState.renderEmpty(
        gridContainer,
        'No Organizations Registered',
        'No blood banks are currently registered in the public directory.'
      );
    } else if (verFilter === 'VERIFIED' && !allBloodBanks.some((b) => b.isVerified === true)) {
      window.OBMS_UI.UIState.renderEmpty(
        gridContainer,
        'No Verified Facilities Available',
        'Registered blood banks are pending administrator verification and are excluded from verified availability.'
      );
    } else {
      window.OBMS_UI.UIState.renderEmpty(
        gridContainer,
        'No Matching Search Results',
        'Try adjusting your search keywords, city, or verification filter.'
      );
    }
    return;
  }

  gridContainer.innerHTML = banks
    .map(
      (bank) => `
      <article class="blood-bank-card">
        <div class="bb-header">
          <div>
            <h3 class="bb-title">${esc(bank.name)}</h3>
            <div class="d-flex gap-1 flex-wrap mt-1">
              <span class="badge bg-light text-muted border"><i class="fa-solid fa-location-dot text-danger"></i> ${esc(bank.city || '—')}</span>
              ${window.OBMS_UI.renderStatusBadge(bank.verificationStatus || (bank.isVerified ? 'VERIFIED' : 'UNVERIFIED'))}
            </div>
          </div>
          ${window.OBMS_UI.renderStatusBadge(bank.operatingStatus === 'CLOSED' ? 'REJECTED' : 'AVAILABLE').replace(
            bank.operatingStatus === 'CLOSED' ? 'REJECTED' : 'AVAILABLE',
            esc(bank.operatingStatus || 'OPEN')
          )}
        </div>

        <ul class="bb-meta-list">
          <li><i class="fa-solid fa-map-pin"></i><span>${esc(bank.formattedAddress || bank.address || 'Address unavailable')}</span></li>
          <li><i class="fa-solid fa-phone"></i><span>${esc(bank.contactNumber || bank.phone || 'Not provided')}</span></li>
          <li><i class="fa-solid fa-envelope"></i><span>${esc(bank.email || 'Not provided')}</span></li>
          <li><i class="fa-regular fa-clock"></i><span>Hours: ${esc(formatOperatingHours(bank.operatingHours))}</span></li>
        </ul>

        <div style="background:var(--bg-body);padding:0.65rem 0.85rem;border-radius:var(--radius-sm);margin-bottom:1rem;display:flex;align-items:center;justify-content:space-between;">
          <span style="font-size:0.825rem;color:var(--text-muted);font-weight:600;">Cleared Stock:</span>
          <span style="font-size:1.05rem;font-weight:800;color:var(--primary-color);">${esc(bank.availableUnits ?? 0)} <small style="font-size:0.75rem;font-weight:500;">Units</small></span>
        </div>

        <div class="bb-footer">
          <button type="button" class="btn-blood-ghost btn-sm bank-detail-btn" data-bank-id="${esc(bank.id)}">
            <i class="fa-regular fa-eye"></i> Details
          </button>
          ${
            bank.isVerified && String(bank.operatingStatus || 'OPEN').toUpperCase() !== 'CLOSED'
              ? `<a href="blood-request.html?bankId=${encodeURIComponent(bank.id)}&bankName=${encodeURIComponent(bank.name)}" class="btn-blood-primary btn-sm"><i class="fa-solid fa-hand-holding-droplet"></i> Request Blood</a>`
              : bank.isVerified
              ? '<span class="text-muted small">Currently closed</span>'
              : '<span class="text-muted small">Pending verification</span>'
          }
        </div>
      </article>
    `
    )
    .join('');

  gridContainer.querySelectorAll('.bank-detail-btn').forEach((btn) => {
    btn.addEventListener('click', () => showBankDetails(btn.getAttribute('data-bank-id')));
  });
}

function populateCityDropdown(banks) {
  const citySelect = document.getElementById('bankCityFilter');
  if (!citySelect) return;
  const esc = window.OBMS_UI.escapeHtml;

  const cities = Array.from(new Set(banks.map((b) => b.city).filter(Boolean))).sort();
  citySelect.innerHTML =
    '<option value="">All Cities</option>' +
    cities.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
}

function applyBankFilters() {
  const q = (document.getElementById('bankSearchInput')?.value || '').toLowerCase().trim();
  const city = document.getElementById('bankCityFilter')?.value || '';
  const ver = document.getElementById('bankVerifiedFilter')?.value || '';

  const filtered = allBloodBanks.filter((b) => {
    const addr = String(b.formattedAddress || b.address || '').toLowerCase();
    const matchSearch =
      !q ||
      String(b.name || '').toLowerCase().includes(q) ||
      String(b.city || '').toLowerCase().includes(q) ||
      addr.includes(q);
    const matchCity = !city || b.city === city;
    const matchVer =
      !ver ||
      (ver === 'VERIFIED' && b.isVerified === true) ||
      (ver === 'UNVERIFIED' && b.isVerified !== true);
    return matchSearch && matchCity && matchVer;
  });

  renderBloodBanks(filtered);
}

function setupBankFilters() {
  ['bankSearchInput', 'bankCityFilter', 'bankVerifiedFilter'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener(id === 'bankSearchInput' ? 'input' : 'change', applyBankFilters);
  });
}

function showBankDetails(bankId) {
  const bank = allBloodBanks.find((b) => b.id === bankId);
  const modalBody = document.getElementById('bankModalBody');
  if (!bank || !modalBody) return;
  const esc = window.OBMS_UI.escapeHtml;

  modalBody.innerHTML = `
    <div style="text-align:center;margin-bottom:1.25rem;">
      <h4 style="font-weight:800;font-size:1.3rem;margin-bottom:0.35rem;">${esc(bank.name)}</h4>
      ${window.OBMS_UI.renderStatusBadge(bank.isVerified ? 'VERIFIED' : 'UNVERIFIED')}
    </div>
    <div style="background:var(--bg-body);padding:1rem;border-radius:var(--radius-sm);font-size:0.9rem;">
      <p class="mb-2"><strong>Address:</strong> ${esc(bank.formattedAddress || bank.address || '—')}</p>
      <p class="mb-2"><strong>City / State:</strong> ${esc(bank.city || '—')}, ${esc(bank.state || '—')}</p>
      <p class="mb-2"><strong>Phone:</strong> ${esc(bank.contactNumber || bank.phone || '—')}</p>
      <p class="mb-2"><strong>Email:</strong> ${esc(bank.email || '—')}</p>
      <p class="mb-2"><strong>Operating Status:</strong> ${esc(bank.operatingStatus || 'OPEN')}</p>
      <p class="mb-2"><strong>Hours:</strong> ${esc(formatOperatingHours(bank.operatingHours))}</p>
      <p class="mb-0"><strong>Cleared Stock Available:</strong> ${esc(bank.availableUnits ?? 0)} Units</p>
    </div>
  `;
  window.OBMS_UI.openModal('bankDetailModal');
}
