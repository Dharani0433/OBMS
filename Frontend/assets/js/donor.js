/**
 * OBMS - Donor Portal Controller
 * Integrates real donor profile, preliminary eligibility, blood banks, appointments, donations, and notifications.
 */

document.addEventListener('DOMContentLoaded', () => {
  const allowedRoles = window.OBMS_AUTH && window.OBMS_AUTH.PUBLIC_ROLES
    ? [...window.OBMS_AUTH.PUBLIC_ROLES, 'ADMIN']
    : ['USER', 'DONOR', 'RECIPIENT', 'ADMIN'];
  if (window.OBMS_AUTH && !window.OBMS_AUTH.requireAuth(allowedRoles)) {
    return;
  }
  initDateDefaults();
  loadDonorPortal();
  setupAppointmentBookingModal();
  setupDonorProfileEditForm();
});

function initDateDefaults() {
  const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];
  const dateInput = document.getElementById('apptModalDate');
  if (dateInput) {
    dateInput.value = tomorrow;
    dateInput.min = tomorrow;
  }
}

async function loadDonorPortal() {
  const prevScrollY = window.scrollY;
  const apptContainer = document.getElementById('donorAppointmentsTable');
  const historyContainer = document.getElementById('donorHistoryTable');
  const esc = window.OBMS_UI.escapeHtml;

  if (apptContainer && !apptContainer.innerHTML.trim()) window.OBMS_UI.UIState.renderLoading(apptContainer, 'Loading appointments...');
  if (historyContainer && !historyContainer.innerHTML.trim()) window.OBMS_UI.UIState.renderLoading(historyContainer, 'Loading donation history...');

  try {
    const [profile, eligibility, donations, appointments, banks] = await Promise.all([
      window.OBMS_API.getDonorProfile(),
      window.OBMS_API.getDonorEligibility(),
      window.OBMS_API.getDonations(),
      window.OBMS_API.getAppointments(),
      window.OBMS_API.getBloodBanks({ verifiedOnly: 'true' })
    ]);

    // Update profile UI
    const currentUser = window.OBMS_AUTH.getCurrentUser();
    if (currentUser && profile) {
      window.OBMS_AUTH.setCurrentUser({ ...currentUser, name: profile.name, bloodGroup: profile.bloodGroup });
    }

    setText('donorProfileName', profile.name || 'Donor');
    setText('donorProfileMeta', `${profile.email || ''} • ${profile.city || 'Location not set'}`);
    setText('donorBloodGroup', profile.bloodGroup || '—');

    const completedDonations = (donations || []).filter(
      (d) => String(d.donationStatus || d.status || '').toUpperCase() === 'COMPLETED'
    );
    const totalUnits = completedDonations.reduce((sum, d) => sum + (Number(d.units) || Number(d.quantity) || 0), 0);

    setText('donorTotalDonations', String(profile.totalDonations || completedDonations.length || 0));
    setText('donorTotalUnits', String(totalUnits));

    const lastDate =
      (eligibility && eligibility.lastDonationDate) ||
      (profile.lastDonationDate ? profile.lastDonationDate.split('T')[0] : null) ||
      'None recorded';
    setText('donorLastDonation', lastDate);

    const eligBadge = document.getElementById('donorEligibilityBadge');
    if (eligBadge && eligibility) {
      if (profile && profile.hasDonorProfile === false) {
        eligBadge.className = 'badge-blood badge-status-low';
        eligBadge.textContent = 'Profile Setup Required';
      } else if (eligibility.isEligible) {
        eligBadge.className = 'badge-blood badge-status-available';
        eligBadge.textContent = 'Preliminary Interval Eligible';
      } else {
        eligBadge.className = 'badge-blood badge-status-low';
        eligBadge.textContent = `Wait ${eligibility.daysUntilEligible} day(s)`;
      }
    }

    setText(
      'donorNextEligible',
      eligibility && eligibility.nextEligibleDate ? eligibility.nextEligibleDate : 'Unavailable'
    );
    if (eligibility && eligibility.disclaimer) {
      setText('donorEligibilityDisclaimer', eligibility.disclaimer);
    }

    // Hydrate Edit Profile form
    setVal('editDonorName', profile.name || '');
    setVal('editDonorPhone', profile.phone || '');
    setVal('editDonorBloodGroup', profile.bloodGroup || '');
    setVal('editDonorWeight', profile.weightKg || '');
    setVal('editDonorCity', profile.city || '');

    // Populate verified blood banks dropdown
    const bankSelect = document.getElementById('apptModalBank');
    if (bankSelect) {
      const openBanks = (banks || []).filter((b) => String(b.operatingStatus || '').toUpperCase() !== 'CLOSED');
      if (openBanks.length === 0) {
        bankSelect.innerHTML = '<option value="">No verified open blood banks available</option>';
      } else {
        bankSelect.innerHTML =
          '<option value="">-- Select Verified Blood Bank --</option>' +
          openBanks
            .map(
              (b) =>
                `<option value="${esc(b.id)}">${esc(b.name)} (${esc(b.city)})</option>`
            )
            .join('');
      }
    }

    renderAppointmentsTable(appointments || []);
    renderDonationHistory(donations || []);
    if (window.OBMS_UI.refreshNotifications) {
      window.OBMS_UI.refreshNotifications();
    }
    if (prevScrollY > 0) {
      requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
    }
  } catch (error) {
    if (apptContainer) {
      window.OBMS_UI.UIState.renderError(apptContainer, 'Failed to load appointments', error.message, loadDonorPortal);
    }
    if (historyContainer) {
      window.OBMS_UI.UIState.renderError(historyContainer, 'Failed to load donation history', error.message, loadDonorPortal);
    }
  }
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function setVal(id, value) {
  const el = document.getElementById(id);
  if (el) el.value = value;
}

function renderAppointmentsTable(appointments) {
  const container = document.getElementById('donorAppointmentsTable');
  if (!container) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!appointments || appointments.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(
      container,
      'No Appointments Booked',
      'Book an appointment at a verified blood bank to schedule a donation.'
    );
    return;
  }

  const todayStr = new Date().toISOString().split('T')[0];
  const rows = appointments
    .map((a) => {
      const st = String(a.appointmentStatus || a.status || 'SCHEDULED').toUpperCase();
      const dateStr = a.appointmentDate ? String(a.appointmentDate).slice(0, 10) : '—';
      const isOverdue = Boolean(a.isOverdue) || (dateStr !== '—' && dateStr < todayStr && ['SCHEDULED', 'BOOKED', 'CONFIRMED'].includes(st));
      const canCancel = ['SCHEDULED', 'BOOKED', 'CONFIRMED'].includes(st);
      return `
        <tr>
          <td class="text-nowrap" style="font-weight:600;">${esc(dateStr)} ${esc(a.appointmentTime || '')}</td>
          <td><strong>${esc(a.bloodBankName || a.bloodBankId)}</strong>${a.bloodBankCity ? ` <small class="text-muted">(${esc(a.bloodBankCity)})</small>` : ''}</td>
          <td class="text-nowrap">
            ${window.OBMS_UI.renderStatusBadge(st)}
            ${isOverdue ? '<span class="badge bg-warning-subtle text-warning border ms-1">OVERDUE</span>' : ''}
          </td>
          <td class="text-muted small">${esc(a.notes || '—')}</td>
          <td style="text-align:right;" class="text-nowrap">
            ${
              canCancel
                ? `<button type="button" class="btn btn-table-action btn-outline-danger donor-cancel-appt-btn" data-appt-id="${esc(a.id)}">Cancel</button>`
                : '<span class="text-muted small">—</span>'
            }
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
            <th>Date &amp; Time</th>
            <th>Blood Bank</th>
            <th>Status</th>
            <th>Notes</th>
            <th style="text-align:right;">Action</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;

  container.querySelectorAll('.donor-cancel-appt-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-appt-id');
      if (!window.confirm('Cancel this donation appointment?')) return;
      btn.disabled = true;
      try {
        await window.OBMS_API.cancelAppointment(id);
        window.OBMS_UI.showToast('Appointment cancelled.', 'success');
        await loadDonorPortal();
      } catch (err) {
        window.OBMS_UI.showToast(err.message || 'Failed to cancel appointment', 'error');
        btn.disabled = false;
      }
    });
  });
}

function renderDonationHistory(donations) {
  const container = document.getElementById('donorHistoryTable');
  if (!container) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!donations || donations.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(
      container,
      'No Recorded Donations',
      'Completed or scheduled donations recorded by blood bank staff will appear here.'
    );
    return;
  }

  const rows = donations
    .map(
      (item) => `
      <tr>
        <td style="font-weight:600;">${esc(item.donationDate || item.date || '—')}</td>
        <td><strong>${esc(item.bloodBankName || item.bloodBank || item.bloodBankId)}</strong></td>
        <td>${window.OBMS_UI.renderBloodBadge(item.bloodGroup)}</td>
        <td>${esc(item.componentType || 'Whole Blood')}</td>
        <td><span class="badge bg-light text-dark border">${esc(item.quantity || item.units || 1)} Unit(s)</span></td>
        <td>${window.OBMS_UI.renderStatusBadge(item.donationStatus || item.status)}</td>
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

function setupAppointmentBookingModal() {
  const form = document.getElementById('quickAppointmentForm');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('apptModalSubmitBtn');
    if (submitBtn.disabled) return;

    const bloodBankId = document.getElementById('apptModalBank').value;
    const appointmentDate = document.getElementById('apptModalDate').value;
    const appointmentTime = document.getElementById('apptModalTime').value;
    const notes = document.getElementById('apptModalNotes').value.trim();

    if (!bloodBankId || !appointmentDate || !appointmentTime) {
      window.OBMS_UI.showToast('Please select a blood bank, date, and time.', 'error');
      return;
    }

    submitBtn.disabled = true;
    const orig = submitBtn.innerHTML;
    submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Booking...';

    try {
      await window.OBMS_API.createAppointment({
        bloodBankId,
        appointmentDate,
        appointmentTime,
        notes
      });
      window.OBMS_UI.closeModal('bookAppointmentModal');
      window.OBMS_UI.showToast('Appointment booked successfully!', 'success');
      form.reset();
      initDateDefaults();
      await loadDonorPortal();
    } catch (err) {
      window.OBMS_UI.showToast(err.message || 'Failed to book appointment', 'error');
    } finally {
      submitBtn.disabled = false;
      submitBtn.innerHTML = orig;
    }
  });
}

function setupDonorProfileEditForm() {
  const form = document.getElementById('editDonorProfileForm');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('saveDonorProfileBtn');
    if (btn.disabled) return;

    const payload = {
      name: document.getElementById('editDonorName').value.trim(),
      phone: document.getElementById('editDonorPhone').value.trim(),
      blood_group: document.getElementById('editDonorBloodGroup').value || undefined,
      bloodGroup: document.getElementById('editDonorBloodGroup').value || undefined,
      city: document.getElementById('editDonorCity').value.trim() || undefined
    };
    const weight = document.getElementById('editDonorWeight').value;
    if (weight) payload.weightKg = Number(weight);

    btn.disabled = true;
    btn.textContent = 'Saving...';

    try {
      await window.OBMS_API.updateDonorProfile(payload);
      window.OBMS_UI.closeModal('editDonorProfileModal');
      window.OBMS_UI.showToast('Donor profile updated.', 'success');
      await loadDonorPortal();
    } catch (err) {
      window.OBMS_UI.showToast(err.message || 'Failed to update profile', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Changes';
    }
  });
}
