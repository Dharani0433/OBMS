/**
 * OBMS - Donation Appointment Booking Controller
 * Uses /api/appointments for scheduling/cancelling visits and /api/donations for recorded donations.
 */

let donorOnboardingComplete = false;

document.addEventListener('DOMContentLoaded', () => {
  const allowedRoles = window.OBMS_AUTH && window.OBMS_AUTH.PUBLIC_ROLES
    ? [...window.OBMS_AUTH.PUBLIC_ROLES, 'ADMIN', 'STAFF', 'BLOOD_BANK']
    : ['USER', 'DONOR', 'RECIPIENT', 'ADMIN', 'STAFF', 'BLOOD_BANK'];
  if (window.OBMS_AUTH && !window.OBMS_AUTH.requireAuth(allowedRoles)) {
    return;
  }
  resetDefaultDate();
  setupDonorOnboardingForm();
  loadDonationPageData();
  setupAppointmentForm();
  setupEligibilityChecker();
});

function applyDonorOnboardingState(donorProfile, currentUser, isPublic) {
  const onboardingPanel = document.getElementById('donorOnboardingPanel');
  const readyBanner = document.getElementById('donorProfileReadyBanner');
  const readyBadge = document.getElementById('donorReadyBloodBadge');
  const readyNote = document.getElementById('donorReadyNote');
  const requiredNote = document.getElementById('donorOnboardingRequiredNote');
  const submitBtn = document.getElementById('apptSubmitBtn');
  const bgSelect = document.getElementById('onboardBloodGroup');
  const cityInput = document.getElementById('onboardCity');

  const hasProfile = !isPublic || Boolean(donorProfile && donorProfile.hasDonorProfile && donorProfile.bloodGroup);
  donorOnboardingComplete = hasProfile;

  if (onboardingPanel) onboardingPanel.style.display = hasProfile ? 'none' : 'block';
  if (requiredNote) requiredNote.style.display = hasProfile ? 'none' : 'block';
  if (readyBanner) readyBanner.style.display = isPublic && hasProfile ? 'flex' : 'none';
  if (submitBtn) submitBtn.disabled = !hasProfile;

  if (!hasProfile) {
    if (bgSelect && donorProfile?.bloodGroup) bgSelect.value = donorProfile.bloodGroup;
    if (cityInput && !cityInput.value && (donorProfile?.city || currentUser?.city)) {
      cityInput.value = donorProfile?.city || currentUser?.city || '';
    }
  } else if (isPublic && donorProfile) {
    if (readyBadge) {
      readyBadge.textContent = `Donor Profile Active • ${donorProfile.bloodGroup}`;
    }
    if (readyNote) {
      readyNote.textContent = donorProfile.isEligibleToDonate === false
        ? 'Interval waiting period active — clinical clearance checked on-site.'
        : 'Ready to book — clinical hemoglobin screening is performed on-site.';
    }
  }
}

function setupDonorOnboardingForm() {
  const form = document.getElementById('donorOnboardingForm');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('donorOnboardingSubmitBtn');
    const msgBox = document.getElementById('donorOnboardingMsg');
    const bloodGroup = document.getElementById('onboardBloodGroup')?.value || '';
    const weightVal = document.getElementById('onboardWeightKg')?.value || '';
    const cityVal = document.getElementById('onboardCity')?.value?.trim() || '';

    if (msgBox) msgBox.innerHTML = '';
    if (!bloodGroup) {
      if (msgBox) {
        msgBox.innerHTML = '<div class="auth-alert auth-alert-error show"><i class="fa-solid fa-circle-exclamation"></i><span>Please select your blood group to complete donor onboarding.</span></div>';
      }
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Saving Profile...';
    }

    try {
      const payload = { bloodGroup };
      if (weightVal) payload.weightKg = Number(weightVal);
      if (cityVal) payload.city = cityVal;

      const updated = await window.OBMS_API.updateDonorProfile(payload);
      const user = window.OBMS_AUTH?.getCurrentUser?.();
      if (user) {
        user.bloodGroup = updated?.bloodGroup || bloodGroup;
        if (cityVal) user.city = cityVal;
        window.OBMS_AUTH?.setCurrentUser?.(user);
      }

      applyDonorOnboardingState(
        { ...(updated || {}), hasDonorProfile: true, bloodGroup: updated?.bloodGroup || bloodGroup },
        user,
        true
      );
      window.OBMS_UI.showToast('Donor profile saved. You can now book a donation slot.', 'success');
      document.getElementById('apptBankSelect')?.focus();
    } catch (err) {
      if (msgBox) {
        const esc = window.OBMS_UI?.escapeHtml || ((s) => String(s));
        msgBox.innerHTML = `<div class="auth-alert auth-alert-error show"><i class="fa-solid fa-circle-exclamation"></i><span>${esc(err?.message || 'Unable to save donor profile.')}</span></div>`;
      }
      window.OBMS_UI?.showToast?.(err?.message || 'Unable to save donor profile.', 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<i class="fa-solid fa-check"></i> Save Donor Profile';
      }
    }
  });
}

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
    const user = window.OBMS_AUTH ? window.OBMS_AUTH.getCurrentUser() : null;
    const isPublic = !user || (window.OBMS_AUTH && window.OBMS_AUTH.isPublicRole ? window.OBMS_AUTH.isPublicRole(user.role) : ['USER', 'DONOR', 'RECIPIENT'].includes(String(user?.role || '').toUpperCase()));

    const [appointments, donations, banks, donorProfile] = await Promise.all([
      window.OBMS_API.getAppointments(),
      window.OBMS_API.getDonations(),
      window.OBMS_API.getBloodBanks({ verifiedOnly: 'true' }),
      isPublic ? window.OBMS_API.getDonorProfile().catch(() => null) : Promise.resolve({ hasDonorProfile: true, bloodGroup: user?.bloodGroup || '' })
    ]);

    applyDonorOnboardingState(donorProfile, user, isPublic);

    if (bankDropdown) {
      const openBanks = (banks || []).filter(
        (b) =>
          b.isActive !== false &&
          b.isVerified === true &&
          b.isTestFacility !== true &&
          !/^(test|demo|sample|dummy)[_-]?bank/i.test(String(b.id || '')) &&
          String(b.operatingStatus || '').toUpperCase() !== 'CLOSED'
      );
      let noBankNotice = document.getElementById('noVerifiedBanksDonationAlert');
      if (openBanks.length === 0) {
        bankDropdown.innerHTML = '<option value="">No verified facilities available</option>';
        if (!noBankNotice && bankDropdown.parentNode) {
          noBankNotice = document.createElement('div');
          noBankNotice.id = 'noVerifiedBanksDonationAlert';
          noBankNotice.className = 'alert alert-warning small py-2 mt-2 mb-0';
          noBankNotice.setAttribute('role', 'status');
          bankDropdown.parentNode.appendChild(noBankNotice);
        }
        if (noBankNotice) {
          noBankNotice.innerHTML = '<strong>No Verified Facilities Available:</strong> Donation bookings require at least one administrator-verified open blood bank.';
        }
      } else {
        if (noBankNotice) noBankNotice.remove();
        bankDropdown.innerHTML =
          '<option value="">-- Choose Verified Blood Bank --</option>' +
          openBanks
            .map((b) => `<option value="${esc(b.id)}">${esc(b.name)} (${esc(b.city)})</option>`)
            .join('');
        bankDropdown.addEventListener('change', async () => {
          const selectedId = bankDropdown.value;
          const dateEl = document.getElementById('apptDate');
          if (dateEl && !dateEl.min) {
            dateEl.min = new Date().toISOString().split('T')[0];
          }
          let hint = document.getElementById('apptSlotConfigHint');
          if (!selectedId || typeof window.OBMS_API.getBankAppointmentSlots !== 'function') {
            if (hint) hint.remove();
            return;
          }
          try {
            const slotsCfg = await window.OBMS_API.getBankAppointmentSlots(selectedId);
            if (!hint && bankDropdown.parentNode) {
              hint = document.createElement('div');
              hint.id = 'apptSlotConfigHint';
              hint.className = 'small text-muted mt-1';
              bankDropdown.parentNode.appendChild(hint);
            }
            if (hint) {
              const times = Array.isArray(slotsCfg.slots) && slotsCfg.slots.length ? slotsCfg.slots.join(', ') : 'Standard clinic hours';
              const blackouts = Array.isArray(slotsCfg.blackoutDates) && slotsCfg.blackoutDates.length ? ` · Closed on: ${slotsCfg.blackoutDates.slice(0, 4).join(', ')}` : '';
              hint.textContent = `Available slots: ${times}${blackouts}`;
            }
          } catch (_) {}
        });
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

  const todayStr = new Date().toISOString().split('T')[0];
  const rows = appointments
    .map((a) => {
      const st = String(a.appointmentStatus || a.status || 'SCHEDULED').toUpperCase();
      const dateStr = a.appointmentDate ? String(a.appointmentDate).slice(0, 10) : '—';
      const isOverdue = Boolean(a.isOverdue) || (dateStr !== '—' && dateStr < todayStr && ['SCHEDULED', 'BOOKED', 'CONFIRMED'].includes(st));
      const canCancel = ['SCHEDULED', 'BOOKED', 'CONFIRMED'].includes(st);
      return `
        <tr>
          <td class="fw-semibold text-nowrap">${esc(dateStr)}<div class="small text-muted">${esc(a.appointmentTime || '')}</div></td>
          <td class="small"><span class="fw-semibold">${esc(a.bloodBankName || a.bloodBankId)}</span></td>
          <td class="text-nowrap">
            ${window.OBMS_UI.renderStatusBadge(st)}
            ${isOverdue ? '<span class="badge bg-warning-subtle text-warning border ms-1">OVERDUE</span>' : ''}
          </td>
          <td style="text-align:right;" class="text-nowrap">
            ${
              canCancel
                ? `<button type="button" class="btn btn-table-action btn-outline-danger cancel-appt-btn" data-id="${esc(a.id)}">Cancel</button>`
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
            <th>Slot</th>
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
    if (!donorOnboardingComplete) {
      window.OBMS_UI.showToast('Complete your donor profile above before booking a slot.', 'error');
      document.getElementById('donorOnboardingPanel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      document.getElementById('onboardBloodGroup')?.focus();
      return;
    }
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

      const confirmCard = document.getElementById('appointmentConfirmationCard');
      if (confirmCard) {
        const bankSelect = document.getElementById('apptBankSelect');
        const bankLabel =
          (bankSelect && bankSelect.options[bankSelect.selectedIndex] && bankSelect.options[bankSelect.selectedIndex].text) ||
          bloodBankId;
        const apptIdEl = document.getElementById('apptConfirmId');
        const apptBankEl = document.getElementById('apptConfirmBank');
        const apptSlotEl = document.getElementById('apptConfirmSlot');
        const step3Chip = document.getElementById('bookStep3Chip');
        const anotherBtn = document.getElementById('apptConfirmAnotherBtn');

        if (apptIdEl) apptIdEl.textContent = (res && (res.id || res.appointmentId || (res.data && res.data.id))) || 'BOOKED';
        if (apptBankEl) apptBankEl.textContent = bankLabel;
        if (apptSlotEl) apptSlotEl.textContent = `${appointmentDate} at ${appointmentTime}`;
        if (step3Chip) step3Chip.classList.add('done');
        confirmCard.style.display = 'block';
        confirmCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (anotherBtn) {
          anotherBtn.onclick = () => {
            confirmCard.style.display = 'none';
            document.getElementById('apptBankSelect')?.focus();
          };
        }
      }

      form.reset();
      resetDefaultDate();
      await loadDonationPageData();
    } catch (err) {
      if (err && (err.code === 'DONOR_PROFILE_REQUIRED' || String(err.message || '').toLowerCase().includes('donor profile'))) {
        applyDonorOnboardingState({ hasDonorProfile: false }, window.OBMS_AUTH?.getCurrentUser?.(), true);
        document.getElementById('donorOnboardingPanel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        document.getElementById('onboardBloodGroup')?.focus();
      }
      window.OBMS_UI.showToast(err.message || 'Failed to book appointment', 'error');
    } finally {
      submitBtn.disabled = !donorOnboardingComplete;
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
