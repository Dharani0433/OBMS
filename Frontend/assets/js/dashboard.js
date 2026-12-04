/**
 * OBMS - Role-Scoped Dashboard Controller
 * Calls only endpoints authorized for the logged-in user's role (no 403 cross-role noise).
 */

document.addEventListener('DOMContentLoaded', () => {
  if (window.OBMS_AUTH && !window.OBMS_AUTH.requireAuth()) {
    return;
  }
  loadDashboardData();
  setupEventListeners();
  setupProfileUpdateForm();
});

async function loadDashboardData() {
  const prevScrollY = window.scrollY;
  const tableContainer = document.getElementById('recentActivityBody');
  const user = window.OBMS_AUTH.getCurrentUser();
  const role = user && user.role ? String(user.role).toUpperCase() : 'DONOR';

  if (tableContainer) {
    window.OBMS_UI.UIState.renderLoading(tableContainer, 'Loading account activity...');
  }

  // Render role-specific primary CTA
  const actionWrap = document.getElementById('dashPrimaryAction');
  if (actionWrap) {
    if (role === 'DONOR') {
      actionWrap.innerHTML = '<a href="donation.html" class="btn-blood-primary btn-sm"><i class="fa-solid fa-calendar-plus"></i> Book Appointment</a>';
    } else if (role === 'RECIPIENT' || role === 'HOSPITAL') {
      actionWrap.innerHTML = '<a href="blood-request.html" class="btn-blood-danger btn-sm"><i class="fa-solid fa-truck-medical"></i> Request Blood</a>';
    } else if (role === 'STAFF' || role === 'BLOOD_BANK') {
      actionWrap.innerHTML = '<a href="staff.html" class="btn-blood-primary btn-sm"><i class="fa-solid fa-user-nurse"></i> Open Staff Portal</a>';
    } else if (role === 'ADMIN') {
      actionWrap.innerHTML = '<a href="admin.html" class="btn-blood-primary btn-sm"><i class="fa-solid fa-shield-halved"></i> Open Admin Console</a>';
    }
  }

  try {
    const profilePromise = window.OBMS_API.getProfile().catch(() => null);
    const inventoryPromise = window.OBMS_API.getBloodInventory();

    let requests = [];
    let donations = [];
    let appointments = [];

    if (role === 'DONOR') {
      [donations, appointments] = await Promise.all([
        window.OBMS_API.getDonations(),
        window.OBMS_API.getAppointments()
      ]);
    } else if (role === 'RECIPIENT' || role === 'HOSPITAL') {
      requests = await window.OBMS_API.getBloodRequests();
    } else {
      [requests, donations] = await Promise.all([
        window.OBMS_API.getBloodRequests(),
        window.OBMS_API.getDonations()
      ]);
    }

    const [profile, inventory] = await Promise.all([profilePromise, inventoryPromise]);

    if (profile) {
      const nameInput = document.getElementById('dashProfName');
      const phoneInput = document.getElementById('dashProfPhone');
      const metaDiv = document.getElementById('dashProfMeta');
      if (nameInput) nameInput.value = profile.name || '';
      if (phoneInput) phoneInput.value = profile.phone || '';
      if (metaDiv) {
        metaDiv.textContent = `Role: ${profile.role} • Email: ${profile.email} • Verified: ${profile.isVerified ? 'Yes' : 'No'}`;
      }
    }

    const availableUnits = (inventory || []).reduce((acc, curr) => acc + (Number(curr.availableUnits) || 0), 0);
    const pendingRequests = (requests || []).filter((r) => (r.requestStatus || r.status) === 'PENDING').length;
    const pendingAppointments = (appointments || []).filter((a) =>
      ['BOOKED', 'SCHEDULED', 'CONFIRMED'].includes(String(a.appointmentStatus || a.status || '').toUpperCase())
    ).length;

    updateCount('statBloodRequests', role === 'DONOR' ? (appointments || []).length : (requests || []).length);
    if (role === 'DONOR') {
      const m1 = document.getElementById('metric1Label');
      const m4 = document.getElementById('metric4Label');
      if (m1) m1.textContent = 'Appointments';
      if (m4) m4.textContent = 'Open Appointments';
    }
    updateCount('statDonations', (donations || []).length);
    updateCount('statAvailableBlood', availableUnits);
    updateCount('statPendingRequests', role === 'DONOR' ? pendingAppointments : pendingRequests);

    const activities = [];
    (requests || []).forEach((r) => {
      activities.push({
        date: r.required_date || (r.createdAt ? r.createdAt.split('T')[0] : '—'),
        activity: `Blood Request for ${r.bloodGroup} (${r.requiredQuantity || r.units} unit(s)) at ${r.hospital}`,
        status: r.requestStatus || r.status
      });
    });
    (donations || []).forEach((d) => {
      activities.push({
        date: d.donationDate || d.date || '—',
        activity: `Donation ${d.quantity || d.units} unit(s) of ${d.bloodGroup} at ${d.bloodBankName || d.bloodBank}`,
        status: d.donationStatus || d.status
      });
    });
    (appointments || []).forEach((a) => {
      activities.push({
        date: a.appointmentDate || '—',
        activity: `Appointment at ${a.bloodBankName || a.bloodBankId} (${a.appointmentTime})`,
        status: a.appointmentStatus
      });
    });

    activities.sort((a, b) => new Date(b.date) - new Date(a.date));
    renderRecentActivity(activities);
    if (prevScrollY > 0) {
      requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
    }
  } catch (error) {
    if (tableContainer) {
      window.OBMS_UI.UIState.renderError(tableContainer, 'Failed to load activity', error.message, loadDashboardData);
    }
  }
}

function updateCount(elementId, value) {
  const el = document.getElementById(elementId);
  if (el) el.textContent = Number(value || 0).toLocaleString();
}

function renderRecentActivity(activities) {
  const tableBody = document.getElementById('recentActivityBody');
  if (!tableBody) return;
  const esc = window.OBMS_UI.escapeHtml;

  if (!activities || activities.length === 0) {
    window.OBMS_UI.UIState.renderEmpty(
      tableBody,
      'No Recent Activity',
      'Your requests, appointments, or donations will appear here.'
    );
    return;
  }

  const rows = activities
    .slice(0, 10)
    .map(
      (item) => `
      <tr>
        <td style="white-space:nowrap;font-weight:500;">${esc(item.date)}</td>
        <td><span style="font-weight:600;color:var(--text-primary);">${esc(item.activity)}</span></td>
        <td>${window.OBMS_UI.renderStatusBadge(item.status)}</td>
      </tr>
    `
    )
    .join('');

  tableBody.innerHTML = `
    <div class="table-responsive">
      <table class="obms-table">
        <thead>
          <tr><th>Date</th><th>Activity Summary</th><th>Status</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function setupEventListeners() {
  const searchInput = document.getElementById('dashboardSearch');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase().trim();
      document.querySelectorAll('#recentActivityBody tbody tr').forEach((tr) => {
        tr.style.display = tr.textContent.toLowerCase().includes(q) ? '' : 'none';
      });
    });
  }
}

function setupProfileUpdateForm() {
  const form = document.getElementById('dashProfileForm');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('dashSaveProfBtn');
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
      const updated = await window.OBMS_API.updateUserProfile({
        name: document.getElementById('dashProfName').value.trim(),
        phone: document.getElementById('dashProfPhone').value.trim()
      });
      const current = window.OBMS_AUTH.getCurrentUser();
      if (current && updated) {
        window.OBMS_AUTH.setCurrentUser({ ...current, name: updated.name, phone: updated.phone });
      }
      window.OBMS_UI.closeModal('profileModal');
      window.OBMS_UI.showToast('Profile updated.', 'success');
      await loadDashboardData();
    } catch (err) {
      window.OBMS_UI.showToast(err.message || 'Failed to update profile', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Update Profile';
    }
  });
}
