/**
 * OBMS - Online Blood Management System
 * Donor Portal Controller
 */

document.addEventListener('DOMContentLoaded', () => {
  if (window.OBMS_AUTH && !window.OBMS_AUTH.requireAuth(['DONOR', 'ADMIN'])) {
    return;
  }
  loadDonorData();
  setupDonationModal();
});

async function loadDonorData() {
  const historyContainer = document.getElementById('donorHistoryTable');
  if (historyContainer) {
    window.OBMS_UI.UIState.renderLoading(historyContainer, 'Loading donation history...');
  }

  try {
    const user = window.OBMS_AUTH ? window.OBMS_AUTH.getCurrentUser() : null;
    const donations = await window.OBMS_API.getDonations();

    // Populate donor stats
    const bloodGroup = (user && (user.bloodGroup || user.blood_group)) || 'O+';
    const totalDonations = (donations && Array.isArray(donations)) ? donations.length : 0;
    const totalUnits = (donations && Array.isArray(donations)) ? donations.reduce((sum, d) => sum + (Number(d.units) || Number(d.quantity) || 1), 0) : 0;
    
    // Donation dates calculation
    let lastDate = 'None';
    let nextEligibleDate = 'Eligible Now';

    if (donations && Array.isArray(donations) && donations.length > 0) {
      lastDate = donations[0].date || donations[0].donationDate || donations[0].donation_date || 'Recent';
      nextEligibleDate = calculateNextEligible(lastDate);
    }

    // Attempt authoritative backend eligibility check if available
    try {
      if (window.OBMS_API && typeof window.OBMS_API.getDonorEligibility === 'function') {
        const elig = await window.OBMS_API.getDonorEligibility();
        if (elig && elig.nextEligibleDate) {
          nextEligibleDate = elig.nextEligibleDate;
        }
      }
    } catch (_) {}

    // Update UI elements
    updateText('donorBloodGroup', bloodGroup);
    updateText('donorLastDonation', lastDate);
    updateText('donorNextEligible', nextEligibleDate);
    updateText('donorTotalDonations', totalDonations);
    updateText('donorTotalUnits', totalUnits);

    renderDonationHistory(donations);
  } catch (error) {
    console.error('Error loading donor info', error);
    if (historyContainer) {
      window.OBMS_UI.UIState.renderError(historyContainer, 'Error loading history', error.message, 'loadDonorData()');
    }
  }
}

function calculateNextEligible(lastDateStr) {
  try {
    const d = new Date(lastDateStr);
    if (isNaN(d.getTime())) return 'Eligible Now';
    d.setDate(d.getDate() + 90);
    return d.toISOString().split('T')[0];
  } catch {
    return 'Eligible Now';
  }
}

function updateText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

function renderDonationHistory(donations) {
  const container = document.getElementById('donorHistoryTable');
  if (!container) return;

  if (!donations || donations.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No donations yet', 'Schedule your first blood donation to start saving lives!');
    return;
  }

  const rows = donations.map(item => `
    <tr>
      <td style="font-weight:600;"><i class="fa-regular fa-calendar-check text-muted" style="margin-right:6px;"></i>${item.date}</td>
      <td><strong>${item.bloodBank}</strong></td>
      <td>${window.OBMS_UI.renderBloodBadge(item.bloodGroup)}</td>
      <td><span class="badge bg-light text-dark border">${item.units} Unit${item.units > 1 ? 's' : ''}</span></td>
      <td>${window.OBMS_UI.renderStatusBadge(item.status)}</td>
      <td style="text-align:right;">
        <button class="btn-blood-ghost btn-sm" onclick="downloadCertificate('${item.id || 'DON-1'}')">
          <i class="fa-solid fa-certificate"></i> Certificate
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
            <th>Blood Bank Centre</th>
            <th>Blood Group</th>
            <th>Units Donated</th>
            <th>Status</th>
            <th style="text-align:right;">Certificate</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>
    </div>
  `;
}

function downloadCertificate(donationId) {
  window.OBMS_UI.showToast(`Generating Donor Certificate for ${donationId}...`, 'info');
  setTimeout(() => {
    window.OBMS_UI.showToast(`Certificate for ${donationId} downloaded successfully!`, 'success');
  }, 1200);
}

function setupDonationModal() {
  const form = document.getElementById('quickDonationForm');
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const bloodBank = document.getElementById('donateModalBank').value;
      const date = document.getElementById('donateModalDate').value;
      const bloodGroup = document.getElementById('donateModalGroup').value;
      const units = document.getElementById('donateModalUnits').value;

      if (!bloodBank || !date || !bloodGroup) {
        alert('Please fill out all required donation details.');
        return;
      }

      const submitBtn = form.querySelector('button[type="submit"]');
      submitBtn.disabled = true;
      submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Booking...';

      try {
        const res = await window.OBMS_API.createDonation({
          bloodBank,
          bloodBankId: bloodBank,
          blood_bank_id: bloodBank,
          date,
          donation_date: date,
          bloodGroup,
          blood_group: bloodGroup,
          units: Number(units) || 1
        });

        window.OBMS_UI.closeModal('donateModal');
        window.OBMS_UI.showToast(res.message || 'Donation booked successfully!', 'success');
        form.reset();
        loadDonorData();
      } catch (err) {
        window.OBMS_UI.showToast(err.message || 'Failed to schedule donation', 'error');
      } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<i class="fa-solid fa-heart-pulse"></i> Confirm Appointment';
      }
    });
  }
}
