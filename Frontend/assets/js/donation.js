/**
 * OBMS - Online Blood Management System
 * Blood Donation & Appointment Controller
 */

document.addEventListener('DOMContentLoaded', () => {
  loadDonationPageData();
  setupDonationForm();
  setupEligibilityChecker();
});

async function loadDonationPageData() {
  const historyContainer = document.getElementById('donationHistorySection');
  const bankDropdown = document.getElementById('donationBankSelect');

  if (historyContainer) {
    window.OBMS_UI.UIState.renderLoading(historyContainer, 'Loading donation history...');
  }

  try {
    const [donations, banks] = await Promise.all([
      window.OBMS_API.getDonations(),
      window.OBMS_API.getBloodBanks()
    ]);

    // Populate blood bank dropdown
    if (bankDropdown && banks) {
      bankDropdown.innerHTML = '<option value="">-- Choose Blood Bank or Centre --</option>' +
        banks.map(b => `<option value="${b.id || b.bankId || b.name}">${b.name} (${b.city})</option>`).join('');
    }

    renderDonations(donations);
  } catch (error) {
    console.error('Error loading donation page data', error);
    if (historyContainer) {
      window.OBMS_UI.UIState.renderError(historyContainer, 'Error loading donation records', error.message, 'loadDonationPageData()');
    }
  }
}

function renderDonations(donations) {
  const container = document.getElementById('donationHistorySection');
  if (!container) return;

  if (!donations || donations.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(container, 'No Previous Donations', 'Make your first appointment above to register your donation history.');
    return;
  }

  const rows = donations.map(d => `
    <tr>
      <td style="font-weight:600;"><i class="fa-regular fa-calendar-check text-muted" style="margin-right:6px;"></i>${d.date}</td>
      <td><strong>${d.bloodBank}</strong></td>
      <td>${window.OBMS_UI.renderBloodBadge(d.bloodGroup)}</td>
      <td>${d.units} Unit${d.units > 1 ? 's' : ''}</td>
      <td>${window.OBMS_UI.renderStatusBadge(d.status)}</td>
      <td style="text-align:right;">
        <span class="badge bg-light text-success border"><i class="fa-solid fa-heart"></i> Life Saver</span>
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
            <th>Units</th>
            <th>Status</th>
            <th style="text-align:right;">Recognition</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>
    </div>
  `;
}

function setupDonationForm() {
  const form = document.getElementById('donationBookingForm');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    const bank = document.getElementById('donationBankSelect').value;
    const date = document.getElementById('donationDate').value;
    const group = document.getElementById('donationBloodGroup').value;
    const units = document.getElementById('donationUnits').value;
    const agree = document.getElementById('eligibilityConsent').checked;

    if (!agree) {
      alert('Please confirm the eligibility criteria checklist before proceeding.');
      return;
    }

    if (!bank || !date || !group || !units) {
      alert('Please fill in all mandatory appointment fields.');
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Scheduling...';

    try {
      const result = await window.OBMS_API.createDonation({
        bloodBank: bank,
        bloodBankId: bank,
        blood_bank_id: bank,
        date,
        donation_date: date,
        bloodGroup: group,
        blood_group: group,
        units: Number(units)
      });

      window.OBMS_UI.showToast(result.message || 'Donation scheduled successfully!', 'success');
      form.reset();
      loadDonationPageData();
    } catch (err) {
      window.OBMS_UI.showToast(err.message || 'Failed to schedule donation', 'error');
    } finally {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<i class="fa-solid fa-calendar-check"></i> Book Donation Appointment';
    }
  });
}

function setupEligibilityChecker() {
  const btn = document.getElementById('checkEligibilityBtn');
  if (!btn) return;

  btn.addEventListener('click', () => {
    const age = Number(document.getElementById('eligAge').value);
    const weight = Number(document.getElementById('eligWeight').value);
    const healthy = document.getElementById('eligHealthy').checked;
    const resBox = document.getElementById('eligibilityResult');

    if (!resBox) return;

    if (!age || !weight) {
      resBox.innerHTML = `<div class="auth-alert auth-alert-error show"><i class="fa-solid fa-circle-exclamation"></i> Please enter both your age and weight.</div>`;
      return;
    }

    if (age >= 18 && age <= 65 && weight >= 45 && healthy) {
      resBox.innerHTML = `
        <div class="auth-alert auth-alert-success show">
          <i class="fa-solid fa-circle-check"></i>
          <div><strong>You are eligible to donate blood!</strong> Thank you for your commitment to saving lives.</div>
        </div>
      `;
    } else {
      resBox.innerHTML = `
        <div class="auth-alert auth-alert-error show">
          <i class="fa-solid fa-circle-xmark"></i>
          <div><strong>Criteria not met:</strong> Standard eligibility requires age 18-65, weight 45kg+, and no current acute medical conditions.</div>
        </div>
      `;
    }
  });
}
