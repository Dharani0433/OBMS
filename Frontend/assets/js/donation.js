/**
 * OBMS - Donation Appointment Booking Controller
 * Uses /api/appointments for scheduling/cancelling visits and /api/donations for recorded donations.
 */

document.addEventListener('DOMContentLoaded', () => {
  if (window.OBMS_AUTH && !window.OBMS_AUTH.requireAuth(['DONOR', 'ADMIN', 'STAFF', 'BLOOD_BANK'])) {
    return;
  }
  resetDefaultDate();
  loadDonationPageData();
  setupAppointmentForm();
  setupEligibilityChecker();
});

function resetDefaultDate() {
  const d = new Date(Date.now() + 86400000);
  const dateStr = d.toISOString().split('T')[0];
  const dInput = document.getElementById('apptDate');
  if (dInput) {
    dInput.value = dateStr;
    dInput.min = dateStr;
  }
}

async function loadDonationPageData() {
  const apptContainer = document.getElementById('appointmentsListSection');
  const historyContainer = document.getElementById('donationHistorySection');
  const bankDropdown = document.getElementById('apptBankSelect');
  const esc = window.OBMS_UI.escapeHtml;

  if (apptContainer) window.OBMS_UI.UIState.renderLoading(apptContainer, 'Loading appointments...');
  if (historyContainer) window.OBMS_UI.UIState.renderLoading(historyContainer, 'Loading recorded donations...');

  try {
    const [appointments, donations, banks] = await Promise.all([
      window.OBMS_API.getAppointments(),
      window.OBMS_API.getDonations(),
      window.OBMS_API.getBloodBanks({ verifiedOnly: 'true' })
    ]);

    if (bankDropdown) {
      const openBanks = (banks || []).filter((b) => String(b.operatingStatus || '').toUpperCase() !== 'CLOSED');
      if (openBanks.length === 0) {
        bankDropdown.innerHTML = '<option value="">No verified open blood banks available</option>';
      } else {
        bankDropdown.innerHTML =
          '<option value="">-- Choose Verified Blood Bank --</option>' +
          openBanks
            .map((b) => `<option value="${esc(b.id)}">${esc(b.name)} (${esc(b.city)})</option>`)
            .join('');
      }
    }

    renderAppointments(appointments || []);
    renderDonations(donations || []);
  } catch (error) {
    if (apptContainer) {
      window.OBMS_UI.UIState.renderError(apptContainer, 'Error loading appointments', error.message, loadDonationPageData);
    }
    if (historyContainer) {
      window.OBMS_UI.UIState.renderError(historyContainer, 'Error loading donation records', error.message, loadDonationPageData);
    }
  }
}

function renderAppointments(appointments) {
  const container = document.getElementById('appointmentsListSection');
  if (!container) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!appointments || appointments.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(
      container,
      'No Appointments Scheduled',
      'Use the form on the left to book an appointment at a verified blood bank.'
    );
    return;
  }

  const rows = appointments
    .map((a) => {
      const st = String(a.appointmentStatus || a.status || 'SCHEDULED').toUpperCase();
      const canCancel = ['SCHEDULED', 'BOOKED', 'CONFIRMED'].includes(st);
      return `
        <tr>
          <td style="font-weight:600;">${esc(a.appointmentDate)} ${esc(a.appointmentTime)}</td>
          <td><strong>${esc(a.bloodBankName || a.bloodBankId)}</strong></td>
          <td>${window.OBMS_UI.renderStatusBadge(st)}</td>
          <td style="text-align:right;">
            ${
              canCancel
                ? `<button type="button" class="btn-blood-ghost btn-sm text-danger cancel-appt-btn" data-id="${esc(a.id)}">Cancel</button>`
                : '<span class="text-muted small">—</span>'
            }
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
            <th>Date &amp; Time</th>
            <th>Blood Bank</th>
            <th>Status</th>
            <th style="text-align:right;">Action</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;

  container.querySelectorAll('.cancel-appt-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-id');
      if (!window.confirm('Are you sure you want to cancel this appointment?')) return;
      btn.disabled = true;
      try {
        await window.OBMS_API.cancelAppointment(id);
        window.OBMS_UI.showToast('Appointment cancelled.', 'success');
        await loadDonationPageData();
      } catch (err) {
        window.OBMS_UI.showToast(err.message || 'Failed to cancel appointment', 'error');
        btn.disabled = false;
      }
    });
  });
}

function renderDonations(donations) {
  const container = document.getElementById('donationHistorySection');
  if (!container) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!donations || donations.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(
      container,
      'No Recorded Donations',
      'Completed donations recorded by authorized blood bank personnel will appear here.'
    );
    return;
  }

  const rows = donations
    .map(
      (d) => `
      <tr>
        <td style="font-weight:600;">${esc(d.donationDate || d.date)}</td>
        <td><strong>${esc(d.bloodBankName || d.bloodBank || d.bloodBankId)}</strong></td>
        <td>${window.OBMS_UI.renderBloodBadge(d.bloodGroup)}</td>
        <td>${esc(d.componentType || 'Whole Blood')}</td>
        <td>${esc(d.quantity || d.units || 1)} Unit(s)</td>
        <td>${window.OBMS_UI.renderStatusBadge(d.donationStatus || d.status)}</td>
      </tr>
    `
    )
    .join('');

  container.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Blood Bank</th>
            <th>Blood Group</th>
            <th>Component</th>
            <th>Units</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function setupAppointmentForm() {
  const form = document.getElementById('appointmentBookingForm');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('apptSubmitBtn');
    if (submitBtn.disabled) return;

    const bloodBankId = document.getElementById('apptBankSelect').value;
    const appointmentDate = document.getElementById('apptDate').value;
    const appointmentTime = document.getElementById('apptTime').value;
    const notes = document.getElementById('apptNotes').value.trim();
    const agree = document.getElementById('eligibilityConsent').checked;

    if (!agree) {
      window.OBMS_UI.showToast('Please acknowledge the screening notice before booking.', 'error');
      return;
    }
    if (!bloodBankId || !appointmentDate || !appointmentTime) {
      window.OBMS_UI.showToast('Please select a blood bank, date, and time.', 'error');
      return;
    }

    submitBtn.disabled = true;
    const orig = submitBtn.innerHTML;
    submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Booking...';

    try {
      const res = await window.OBMS_API.createAppointment({
        bloodBankId,
        appointmentDate,
        appointmentTime,
        notes
      });
      window.OBMS_UI.showToast(res.message || 'Appointment booked successfully!', 'success');
      form.reset();
      resetDefaultDate();
      await loadDonationPageData();
    } catch (err) {
      window.OBMS_UI.showToast(err.message || 'Failed to book appointment', 'error');
    } finally {
      submitBtn.disabled = false;
      submitBtn.innerHTML = orig;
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
      resBox.innerHTML =
        '<div class="auth-alert auth-alert-error show"><i class="fa-solid fa-circle-exclamation"></i> Enter both age and weight.</div>';
      return;
    }

    if (age >= 18 && age <= 65 && weight >= 45 && healthy) {
      resBox.innerHTML =
        '<div class="auth-alert auth-alert-success show"><i class="fa-solid fa-circle-check"></i><div><strong>Preliminary criteria met.</strong> Final medical clearance is performed in person at the blood bank.</div></div>';
    } else {
      resBox.innerHTML =
        '<div class="auth-alert auth-alert-error show"><i class="fa-solid fa-circle-xmark"></i><div><strong>Preliminary criteria not met:</strong> Basic guidelines require age 18–65, weight 45 kg+, and good current health.</div></div>';
    }
  });
}
