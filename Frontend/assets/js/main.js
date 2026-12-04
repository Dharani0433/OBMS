/**
 * OBMS - Online Blood Management System
 * Core UI Utilities, XSS Escaping, Notifications & Role-Aware Navigation
 */

document.addEventListener('DOMContentLoaded', () => {
  initNavbar();
  initSidebar();
  initUserSessionBadges();
  initRoleScopedSidebar();
  initNotificationWidgets();
});

/**
 * Escape HTML special characters before interpolating untrusted values into HTML templates
 */
function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function initNavbar() {
  const toggleBtn = document.querySelector('.mobile-toggle-btn');
  const navLinks = document.querySelector('.nav-links-public');

  if (toggleBtn && navLinks) {
    toggleBtn.addEventListener('click', () => {
      navLinks.classList.toggle('open');
      const isExpanded = navLinks.classList.contains('open');
      toggleBtn.setAttribute('aria-expanded', isExpanded);
    });

    document.addEventListener('click', (e) => {
      if (!toggleBtn.contains(e.target) && !navLinks.contains(e.target)) {
        navLinks.classList.remove('open');
      }
    });
  }
}

function initSidebar() {
  const sidebarToggle = document.getElementById('sidebarToggle');
  const sidebar = document.querySelector('.dashboard-sidebar');
  const backdrop = document.querySelector('.sidebar-backdrop');

  if (sidebarToggle && sidebar) {
    sidebarToggle.addEventListener('click', () => {
      sidebar.classList.toggle('show-mobile');
      if (backdrop) backdrop.classList.toggle('show');
    });

    if (backdrop) {
      backdrop.addEventListener('click', () => {
        sidebar.classList.remove('show-mobile');
        backdrop.classList.remove('show');
      });
    }
  }
}

function initUserSessionBadges() {
  const user = window.OBMS_AUTH ? window.OBMS_AUTH.getCurrentUser() : null;

  const userNameElements = document.querySelectorAll('.user-display-name');
  const userRoleElements = document.querySelectorAll('.user-display-role');
  const userBloodElements = document.querySelectorAll('.user-display-blood');
  const userAvatarElements = document.querySelectorAll('.user-display-avatar');

  if (user) {
    userNameElements.forEach((el) => {
      el.textContent = user.name || 'User';
    });
    userRoleElements.forEach((el) => {
      el.textContent = user.role || 'Member';
    });
    userBloodElements.forEach((el) => {
      el.textContent = user.bloodGroup || user.blood_group || '—';
    });
    userAvatarElements.forEach((el) => {
      const initial = user.name && user.name[0] ? user.name[0].toUpperCase() : 'U';
      el.textContent = initial;
    });

    document.querySelectorAll('.sidebar-auth-only').forEach((el) => {
      el.classList.remove('d-none');
    });
    document.querySelectorAll('.sidebar-guest-only').forEach((el) => {
      el.classList.add('d-none');
    });

    const publicNavAuth = document.querySelector('.nav-actions-auth');
    if (publicNavAuth) {
      const isPages = window.location.pathname.includes('/pages/');
      const portalFile = window.OBMS_AUTH.getDefaultPortalForRole
        ? window.OBMS_AUTH.getDefaultPortalForRole(user.role)
        : 'dashboard.html';
      const dashUrl = isPages ? portalFile : `pages/${portalFile}`;
      publicNavAuth.innerHTML = `
        <a href="${escapeHtml(dashUrl)}" class="btn-blood-outline btn-sm">
          <i class="fa-solid fa-gauge"></i> My Portal
        </a>
        <button type="button" id="navLogoutBtn" class="btn-blood-ghost btn-sm" title="Log Out">
          <i class="fa-solid fa-arrow-right-from-bracket"></i>
        </button>
      `;
      const btn = document.getElementById('navLogoutBtn');
      if (btn) btn.addEventListener('click', () => window.OBMS_AUTH.logout());
    }
  } else {
    userNameElements.forEach((el) => {
      el.textContent = 'Guest Visitor';
    });
    userRoleElements.forEach((el) => {
      el.textContent = 'Public Access';
    });
    userBloodElements.forEach((el) => {
      el.textContent = '—';
    });
    document.querySelectorAll('.sidebar-auth-only').forEach((el) => {
      el.classList.add('d-none');
    });
    document.querySelectorAll('.sidebar-guest-only').forEach((el) => {
      el.classList.remove('d-none');
    });
  }
}

/**
 * Hide sidebar links that do not apply to the signed-in user's role
 */
function initRoleScopedSidebar() {
  const user = window.OBMS_AUTH ? window.OBMS_AUTH.getCurrentUser() : null;
  const role = user && user.role ? String(user.role).toUpperCase() : null;
  const links = document.querySelectorAll('.dashboard-sidebar .sidebar-link[href]');
  if (!links.length) return;

  const allowedByRole = {
    DONOR: ['dashboard.html', 'donor.html', 'donation.html', 'inventory.html', 'blood-banks.html'],
    RECIPIENT: ['dashboard.html', 'recipient.html', 'blood-request.html', 'inventory.html', 'blood-banks.html'],
    HOSPITAL: ['dashboard.html', 'recipient.html', 'blood-request.html', 'inventory.html', 'blood-banks.html'],
    STAFF: ['staff.html', 'inventory.html', 'blood-banks.html', 'dashboard.html'],
    BLOOD_BANK: ['staff.html', 'inventory.html', 'blood-banks.html', 'dashboard.html'],
    ADMIN: ['admin.html', 'inventory.html', 'blood-banks.html']
  };

  const allowedList = role ? allowedByRole[role] : ['inventory.html', 'blood-banks.html', 'login.html', 'register.html', 'index.html'];

  links.forEach((link) => {
    const href = link.getAttribute('href') || '';
    if (href.startsWith('#')) return;
    const fileName = href.split('?')[0].split('/').pop();
    if (fileName === 'index.html') return;
    if (allowedList && !allowedList.includes(fileName)) {
      const li = link.closest('li');
      if (li) li.style.display = 'none';
    }
  });
}

/**
 * Load real user notifications into any `[data-obms-notifications]` container or badge
 */
async function initNotificationWidgets() {
  const user = window.OBMS_AUTH ? window.OBMS_AUTH.getCurrentUser() : null;
  if (!user || !window.OBMS_API || typeof window.OBMS_API.getNotifications !== 'function') return;

  const badgeEls = document.querySelectorAll('.obms-notif-count');
  const listContainers = document.querySelectorAll('[data-obms-notifications]');
  if (!badgeEls.length && !listContainers.length) return;

  try {
    const notifications = await window.OBMS_API.getNotifications();
    const unread = (notifications || []).filter((n) => !n.read);

    badgeEls.forEach((el) => {
      el.textContent = String(unread.length);
      el.style.display = unread.length > 0 ? 'inline-flex' : 'none';
    });

    document.querySelectorAll('.obms-notif-dot').forEach((el) => {
      el.classList.toggle('d-none', unread.length === 0);
    });

    listContainers.forEach((container) => renderNotificationsList(container, notifications));
  } catch (_) {
    listContainers.forEach((container) => {
      UIState.renderError(container, 'Unable to load notifications', 'Could not fetch notifications from server.');
    });
  }
}

function renderNotificationsList(container, notifications) {
  if (!container) return;
  if (!notifications || notifications.length === 0) {
    UIState.renderEmpty(container, 'No Notifications', 'You have no notifications at this time.');
    return;
  }

  container.innerHTML = notifications
    .map(
      (n) => `
      <div class="d-flex justify-content-between align-items-start gap-2 p-3 border-bottom ${n.read ? 'opacity-75' : 'bg-light'}">
        <div>
          <div class="fw-semibold small">${escapeHtml(n.title)} ${!n.read ? '<span class="badge bg-danger ms-1">New</span>' : ''}</div>
          <div class="text-secondary small">${escapeHtml(n.message)}</div>
          <div class="text-muted" style="font-size:0.75rem;">${escapeHtml(n.createdAt ? n.createdAt.split('T')[0] : '')}</div>
        </div>
        ${
          !n.read
            ? `<button type="button" class="btn-blood-ghost btn-sm obms-mark-read-btn" data-notif-id="${escapeHtml(n.id)}">Mark Read</button>`
            : '<span class="text-muted small">Read</span>'
        }
      </div>
    `
    )
    .join('');

  container.querySelectorAll('.obms-mark-read-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-notif-id');
      btn.disabled = true;
      try {
        await window.OBMS_API.markNotificationRead(id);
        await initNotificationWidgets();
      } catch (err) {
        showToast(err.message || 'Failed to update notification', 'error');
        btn.disabled = false;
      }
    });
  });
}

/**
 * XSS-safe Toast Notification System
 */
function showToast(message, type = 'info') {
  let container = document.getElementById('obmsToastContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'obmsToastContainer';
    document.body.appendChild(container);
  }

  const iconClass =
    type === 'success'
      ? 'fa-circle-check text-success'
      : type === 'error'
      ? 'fa-circle-xmark text-danger'
      : 'fa-circle-info text-primary';

  const toast = document.createElement('div');
  toast.className = `obms-toast toast-${type}`;

  const icon = document.createElement('i');
  icon.className = `fa-solid ${iconClass}`;

  const msgDiv = document.createElement('div');
  msgDiv.style.flex = '1';
  msgDiv.textContent = String(message || '');

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.style.cssText = 'background:none;border:none;color:#94a3b8;cursor:pointer;';
  closeBtn.innerHTML = '<i class="fa-solid fa-xmark"></i>';
  closeBtn.addEventListener('click', () => toast.remove());

  toast.appendChild(icon);
  toast.appendChild(msgDiv);
  toast.appendChild(closeBtn);
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(30px)';
    toast.style.transition = 'all 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 4500);
}

const ValidationUtils = {
  validateEmail(email) {
    const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return re.test(String(email).toLowerCase());
  },

  validatePhone(phone) {
    const re = /^[0-9+\-\s()]{7,20}$/;
    return re.test(String(phone).trim());
  },

  checkPasswordStrength(password) {
    let score = 0;
    if (!password) return { score: 0, text: 'Empty', class: '' };
    if (password.length >= 8) score++;
    if (/[A-Z]/.test(password)) score++;
    if (/[0-9]/.test(password)) score++;
    if (/[^A-Za-z0-9]/.test(password)) score++;

    if (score <= 1) return { score: 1, text: 'Weak', class: 'weak' };
    if (score <= 3) return { score: 2, text: 'Medium', class: 'medium' };
    return { score: 4, text: 'Strong', class: 'strong' };
  },

  showError(inputElement, message) {
    if (!inputElement) return;
    inputElement.classList.add('is-invalid');
    const formGroup = inputElement.closest('.obms-form-group');
    if (formGroup) {
      let errSpan = formGroup.querySelector('.input-error-msg');
      if (!errSpan) {
        errSpan = document.createElement('div');
        errSpan.className = 'input-error-msg';
        formGroup.appendChild(errSpan);
      }
      errSpan.textContent = message;
      errSpan.style.display = 'block';
    }
  },

  clearError(inputElement) {
    if (!inputElement) return;
    inputElement.classList.remove('is-invalid');
    const formGroup = inputElement.closest('.obms-form-group');
    if (formGroup) {
      const errSpan = formGroup.querySelector('.input-error-msg');
      if (errSpan) {
        errSpan.style.display = 'none';
        errSpan.textContent = '';
      }
    }
  },

  clearAllErrors(formElement) {
    if (!formElement) return;
    formElement.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
    formElement.querySelectorAll('.input-error-msg').forEach((el) => {
      el.style.display = 'none';
      el.textContent = '';
    });
  }
};

const UIState = {
  renderLoading(container, text = 'Loading data...') {
    if (!container) return;
    container.innerHTML = `
      <div class="state-box">
        <div class="state-spinner"></div>
        <h4 class="state-title">${escapeHtml(text)}</h4>
        <p class="state-desc">Connecting to OBMS service...</p>
      </div>
    `;
  },

  renderEmpty(container, title = 'No records found', desc = 'There are no active records in this view.') {
    if (!container) return;
    container.innerHTML = `
      <div class="state-box">
        <div class="state-icon-empty"><i class="fa-solid fa-inbox"></i></div>
        <h4 class="state-title">${escapeHtml(title)}</h4>
        <p class="state-desc">${escapeHtml(desc)}</p>
      </div>
    `;
  },

  renderError(container, title = 'Unable to load data', desc = 'There was an error communicating with the API service.', retryFn = null) {
    if (!container) return;
    container.innerHTML = `
      <div class="state-box">
        <div class="state-icon-error"><i class="fa-solid fa-triangle-exclamation"></i></div>
        <h4 class="state-title">${escapeHtml(title)}</h4>
        <p class="state-desc">${escapeHtml(desc)}</p>
        ${retryFn ? '<button type="button" class="btn-blood-outline btn-sm obms-retry-btn" style="margin-top:1rem;"><i class="fa-solid fa-rotate-right"></i> Try Again</button>' : ''}
      </div>
    `;
    if (typeof retryFn === 'function') {
      const btn = container.querySelector('.obms-retry-btn');
      if (btn) btn.addEventListener('click', retryFn);
    } else if (typeof retryFn === 'string' && typeof window[retryFn.replace('()', '')] === 'function') {
      const btn = container.querySelector('.obms-retry-btn');
      if (btn) btn.addEventListener('click', window[retryFn.replace('()', '')]);
    }
  }
};

function renderBloodBadge(group) {
  return `<span class="badge-blood badge-blood-type">${escapeHtml(group || 'N/A')}</span>`;
}

function renderStatusBadge(status) {
  const s = String(status || '').toUpperCase();
  if (['AVAILABLE', 'APPROVED', 'FULFILLED', 'COMPLETED', 'ACTIVE', 'CONFIRMED', 'VERIFIED', 'CLEARED'].includes(s)) {
    return `<span class="badge-blood badge-status-available"><i class="fa-solid fa-circle-check"></i> ${escapeHtml(s)}</span>`;
  }
  if (['LOW', 'QUARANTINE', 'PENDING_SCREENING', 'RESERVED', 'BOOKED', 'SCHEDULED', 'COLLECTED', 'IN PROGRESS'].includes(s)) {
    return `<span class="badge-blood badge-status-low"><i class="fa-solid fa-clock"></i> ${escapeHtml(s)}</span>`;
  }
  if (['OUT OF STOCK', 'REJECTED', 'CANCELLED', 'EXPIRED', 'DISCARDED', 'DEFERRED', 'NO_SHOW', 'INACTIVE', 'UNVERIFIED', 'USED'].includes(s)) {
    return `<span class="badge-blood badge-status-out"><i class="fa-solid fa-circle-xmark"></i> ${escapeHtml(s)}</span>`;
  }
  return `<span class="badge-blood badge-status-pending"><i class="fa-solid fa-hourglass-half"></i> ${escapeHtml(s || 'PENDING')}</span>`;
}

function renderUrgencyBadge(urgency) {
  const u = String(urgency || 'MEDIUM').toUpperCase();
  if (u === 'EMERGENCY' || u === 'CRITICAL') {
    return `<span class="badge-blood badge-urgency-emergency"><i class="fa-solid fa-truck-medical"></i> ${escapeHtml(u)}</span>`;
  }
  if (u === 'URGENT' || u === 'HIGH') {
    return `<span class="badge-blood badge-urgency-urgent"><i class="fa-solid fa-bolt"></i> ${escapeHtml(u)}</span>`;
  }
  return `<span class="badge-blood badge-urgency-normal">${escapeHtml(u)}</span>`;
}

function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.add('show');
    document.body.style.overflow = 'hidden';
  }
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.remove('show');
    document.body.style.overflow = '';
  }
}

window.OBMS_UI = {
  escapeHtml,
  showToast,
  ValidationUtils,
  UIState,
  renderBloodBadge,
  renderStatusBadge,
  renderUrgencyBadge,
  openModal,
  closeModal,
  refreshNotifications: initNotificationWidgets
};
