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
    const icon = toggleBtn.querySelector('i');
    const syncToggleUi = (isOpen) => {
      toggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      if (icon) {
        icon.classList.toggle('fa-bars', !isOpen);
        icon.classList.toggle('fa-xmark', isOpen);
      }
    };

    const closeMenu = (restoreFocus = false) => {
      if (!navLinks.classList.contains('open')) return;
      navLinks.classList.remove('open');
      syncToggleUi(false);
      if (restoreFocus) {
        toggleBtn.focus({ preventScroll: true });
      }
    };

    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isExpanded = navLinks.classList.toggle('open');
      syncToggleUi(isExpanded);
    });

    navLinks.addEventListener('click', (e) => {
      if (e.target.closest('a, button')) {
        closeMenu(false);
      }
    });

    document.addEventListener('click', (e) => {
      if (!toggleBtn.contains(e.target) && !navLinks.contains(e.target)) {
        closeMenu(false);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && navLinks.classList.contains('open')) {
        closeMenu(true);
      }
    });

    if (typeof window.matchMedia === 'function') {
      const desktopMedia = window.matchMedia('(min-width: 992px)');
      const onMediaChange = (evt) => {
        if (evt.matches) closeMenu(false);
      };
      if (typeof desktopMedia.addEventListener === 'function') {
        desktopMedia.addEventListener('change', onMediaChange);
      } else if (typeof desktopMedia.addListener === 'function') {
        desktopMedia.addListener(onMediaChange);
      }
    }
  }
}

function initSidebar() {
  const sidebarToggle = document.getElementById('sidebarToggle');
  const sidebar = document.querySelector('.dashboard-sidebar');
  const backdrop = document.querySelector('.sidebar-backdrop');

  if (sidebarToggle && sidebar) {
    const syncAria = (open) => sidebarToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    syncAria(sidebar.classList.contains('show-mobile'));

    sidebarToggle.addEventListener('click', () => {
      const isOpen = sidebar.classList.toggle('show-mobile');
      if (backdrop) backdrop.classList.toggle('show', isOpen);
      syncAria(isOpen);
    });

    if (backdrop) {
      backdrop.addEventListener('click', () => {
        sidebar.classList.remove('show-mobile');
        backdrop.classList.remove('show');
        syncAria(false);
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && sidebar.classList.contains('show-mobile')) {
        sidebar.classList.remove('show-mobile');
        if (backdrop) backdrop.classList.remove('show');
        syncAria(false);
        sidebarToggle.focus({ preventScroll: true });
      }
    });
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
        <a href="${escapeHtml(dashUrl)}" class="btn-blood-outline btn-sm nav-portal-btn">
          <i class="fa-solid fa-gauge" aria-hidden="true"></i> <span>My Portal</span>
        </a>
        <button type="button" id="navLogoutBtn" class="btn-blood-ghost btn-sm" title="Log Out" aria-label="Log Out">
          <i class="fa-solid fa-arrow-right-from-bracket" aria-hidden="true"></i>
        </button>
      `;
      const btn = document.getElementById('navLogoutBtn');
      if (btn) btn.addEventListener('click', () => openSignOutModal());
    }

    // Rewrite mobile drawer auth items when signed in so mobile users see direct My Portal & Sign Out
    const mobileNavLinks = document.getElementById('navLinksPublic');
    if (mobileNavLinks) {
      const isPages = window.location.pathname.includes('/pages/');
      const portalFile = window.OBMS_AUTH.getDefaultPortalForRole
        ? window.OBMS_AUTH.getDefaultPortalForRole(user.role)
        : 'dashboard.html';
      const dashUrl = isPages ? portalFile : `pages/${portalFile}`;
      const loginLi = mobileNavLinks.querySelector('a[href*="login.html"]')?.closest('li');
      const regLi = mobileNavLinks.querySelector('a[href*="register.html"]')?.closest('li');
      if (loginLi) {
        loginLi.innerHTML = `<a href="${escapeHtml(dashUrl)}"><i class="fa-solid fa-gauge me-1" aria-hidden="true"></i> My Portal</a>`;
      }
      if (regLi) {
        regLi.innerHTML = `<button type="button" id="mobileNavLogoutBtn" class="btn btn-link text-start p-0 text-danger fw-semibold" style="text-decoration:none;"><i class="fa-solid fa-arrow-right-from-bracket me-1" aria-hidden="true"></i> Sign Out</button>`;
        document.getElementById('mobileNavLogoutBtn')?.addEventListener('click', () => openSignOutModal());
      }
    }

    // Align non-sidebar portal/dashboard back buttons with the authenticated user's default portal
    const portalFile = window.OBMS_AUTH.getDefaultPortalForRole
      ? window.OBMS_AUTH.getDefaultPortalForRole(user.role)
      : 'dashboard.html';
    if (portalFile !== 'dashboard.html') {
      document.querySelectorAll('.dashboard-main a[href="dashboard.html"]').forEach((a) => {
        a.setAttribute('href', portalFile);
        if (/dashboard/i.test(a.textContent || '')) {
          a.textContent = 'My Portal';
        }
      });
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
 * Hide sidebar links that do not apply to the signed-in user's role or unauthenticated guests
 */
function initRoleScopedSidebar() {
  const user = window.OBMS_AUTH ? window.OBMS_AUTH.getCurrentUser() : null;
  const role = user && user.role ? String(user.role).toUpperCase() : null;
  const links = document.querySelectorAll('.dashboard-sidebar .sidebar-link[href]');
  if (!links.length) return;

  const currentFile = String(window.location.pathname || '').split('/').pop();
  const allowedByRole = {
    USER: ['dashboard.html', 'donation.html', 'blood-request.html', 'inventory.html', 'blood-banks.html', 'organization-onboarding.html'],
    DONOR: ['dashboard.html', 'donation.html', 'blood-request.html', 'inventory.html', 'blood-banks.html', 'organization-onboarding.html'],
    RECIPIENT: ['dashboard.html', 'donation.html', 'blood-request.html', 'inventory.html', 'blood-banks.html', 'organization-onboarding.html'],
    HOSPITAL: ['hospital.html', 'blood-request.html', 'inventory.html', 'blood-banks.html'],
    STAFF: ['staff.html', 'inventory.html', 'blood-banks.html'],
    BLOOD_BANK: ['staff.html', 'inventory.html', 'blood-banks.html'],
    ADMIN: ['admin.html', 'hospital.html', 'staff.html', 'inventory.html', 'blood-banks.html', 'organization-onboarding.html']
  };

  const allowedList = role
    ? (allowedByRole[role] || allowedByRole.USER)
    : ['inventory.html', 'blood-banks.html', 'organization-onboarding.html', 'login.html', 'register.html', 'index.html'];

  links.forEach((link) => {
    const href = link.getAttribute('href') || '';
    if (href.startsWith('#')) return;
    const fileName = href.split('?')[0].split('/').pop();
    if (fileName === 'index.html') return;
    // Keep active legacy sub-page highlighted if user explicitly opened donor.html/recipient.html directly
    const allowSelfAlias = (fileName === 'donor.html' || fileName === 'recipient.html') && fileName === currentFile;
    if (allowedList && !allowedList.includes(fileName) && !allowSelfAlias) {
      const li = link.closest('li');
      if (li) li.style.display = 'none';
    }
  });
}

/**
 * Load real user notifications into any `[data-obms-notifications]` container or badge
 */
let notificationsFetchPromise = null;
let notificationsCacheTime = 0;
let notificationsCacheData = null;

async function initNotificationWidgets(options = {}) {
  const user = window.OBMS_AUTH ? window.OBMS_AUTH.getCurrentUser() : null;
  if (!user || !window.OBMS_API || typeof window.OBMS_API.getNotifications !== 'function') return;

  const badgeEls = document.querySelectorAll('.obms-notif-count');
  const listContainers = document.querySelectorAll('[data-obms-notifications]');
  if (!badgeEls.length && !listContainers.length) return;

  const force = Boolean(options && options.force);
  const now = Date.now();
  if (!force && notificationsCacheData && now - notificationsCacheTime < 1500) {
    const unreadCached = notificationsCacheData.filter((n) => !n.read);
    badgeEls.forEach((el) => {
      el.textContent = String(unreadCached.length);
      el.style.display = unreadCached.length > 0 ? 'inline-flex' : 'none';
    });
    document.querySelectorAll('.obms-notif-dot').forEach((el) => {
      el.classList.toggle('d-none', unreadCached.length === 0);
    });
    listContainers.forEach((container) => renderNotificationsList(container, notificationsCacheData));
    return;
  }

  try {
    if (!notificationsFetchPromise || force) {
      notificationsFetchPromise = window.OBMS_API.getNotifications()
        .then((res) => {
          const data = Array.isArray(res) ? res : [];
          notificationsCacheData = data;
          notificationsCacheTime = Date.now();
          return data;
        })
        .finally(() => {
          notificationsFetchPromise = null;
        });
    }
    const notifications = await notificationsFetchPromise;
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
          <div class="fw-semibold small">${escapeHtml(n.title)} ${!n.read ? '<span class="badge ms-1" style="background:#C1121F;color:#ffffff;">New</span>' : ''}</div>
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
        notificationsCacheTime = 0;
        await initNotificationWidgets({ force: true });
      } catch (err) {
        showToast(err.message || 'Failed to update notification', 'error');
        btn.disabled = false;
      }
    });
  });
}

/**
 * Accessible ARIA live-region announcement helper
 */
function announceStatus(message, priority = 'polite') {
  if (!message) return;
  const regionId = priority === 'assertive' ? 'obmsLiveRegionAssertive' : 'obmsLiveRegionPolite';
  let region = document.getElementById(regionId);
  if (!region) {
    region = document.createElement('div');
    region.id = regionId;
    region.className = 'sr-only';
    region.setAttribute('aria-live', priority === 'assertive' ? 'assertive' : 'polite');
    region.setAttribute('aria-atomic', 'true');
    region.style.cssText = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;';
    document.body.appendChild(region);
  }
  region.textContent = '';
  requestAnimationFrame(() => {
    region.textContent = String(message);
  });
}

/**
 * XSS-safe Toast Notification System
 */
function showToast(message, type = 'info') {
  announceStatus(message, type === 'error' ? 'assertive' : 'polite');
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
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

  const icon = document.createElement('i');
  icon.className = `fa-solid ${iconClass}`;
  icon.setAttribute('aria-hidden', 'true');

  const msgDiv = document.createElement('div');
  msgDiv.style.flex = '1';
  msgDiv.textContent = String(message || '');

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Dismiss notification');
  closeBtn.style.cssText = 'background:none;border:none;color:#64748b;cursor:pointer;';
  closeBtn.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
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
  if (['AVAILABLE', 'APPROVED', 'FULFILLED', 'COMPLETED', 'ACTIVE', 'CONFIRMED', 'VERIFIED', 'CLEARED', 'ACCEPTED', 'ALLOCATED', 'READY_FOR_COLLECTION'].includes(s)) {
    return `<span class="badge-blood badge-status-available"><i class="fa-solid fa-circle-check"></i> ${escapeHtml(s.replace(/_/g, ' '))}</span>`;
  }
  if (['LOW', 'QUARANTINE', 'PENDING_SCREENING', 'RESERVED', 'BOOKED', 'SCHEDULED', 'COLLECTED', 'IN PROGRESS', 'ACKNOWLEDGED', 'WAITING_FOR_STOCK', 'REFERRED', 'PENDING_VERIFICATION', 'CORRECTION_REQUESTED'].includes(s)) {
    return `<span class="badge-blood badge-status-low"><i class="fa-solid fa-clock"></i> ${escapeHtml(s.replace(/_/g, ' '))}</span>`;
  }
  if (['OUT OF STOCK', 'REJECTED', 'CANCELLED', 'EXPIRED', 'DISCARDED', 'DEFERRED', 'NO_SHOW', 'INACTIVE', 'UNVERIFIED', 'USED', 'SUSPENDED', 'REVOKED'].includes(s)) {
    return `<span class="badge-blood badge-status-out"><i class="fa-solid fa-circle-xmark"></i> ${escapeHtml(s.replace(/_/g, ' '))}</span>`;
  }
  return `<span class="badge-blood badge-status-pending"><i class="fa-solid fa-hourglass-half"></i> ${escapeHtml((s || 'PENDING').replace(/_/g, ' '))}</span>`;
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

let lastFocusedBeforeModal = null;

function getModalFocusableElements(modal) {
  return Array.from(
    modal.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    lastFocusedBeforeModal = document.activeElement;
    modal.classList.add('show');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    const focusables = getModalFocusableElements(modal);
    const focusTarget = focusables[0] || modal.querySelector('.obms-modal-dialog, .obms-modal');
    if (focusTarget) {
      requestAnimationFrame(() => focusTarget.focus({ preventScroll: true }));
    }
  }
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.remove('show');
    modal.setAttribute('aria-hidden', 'true');
    const anyStillOpen = document.querySelector('.obms-modal-backdrop.show');
    if (!anyStillOpen) {
      document.body.style.overflow = '';
    }
    if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
      lastFocusedBeforeModal.focus({ preventScroll: true });
      lastFocusedBeforeModal = null;
    }
  }
}

function ensureSharedSignOutModal() {
  if (document.getElementById('obmsSignOutModal')) return;
  const wrap = document.createElement('div');
  wrap.className = 'obms-modal-backdrop';
  wrap.id = 'obmsSignOutModal';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.setAttribute('aria-labelledby', 'obmsSignOutModalTitle');
  wrap.setAttribute('aria-hidden', 'true');
  wrap.innerHTML = `
    <div class="obms-modal-dialog" style="max-width:440px;">
      <div class="obms-modal-header">
        <h3 id="obmsSignOutModalTitle"><i class="fa-solid fa-arrow-right-from-bracket me-2" style="color:var(--brand-crimson);" aria-hidden="true"></i>Confirm Sign Out</h3>
        <button type="button" class="modal-close-btn" id="closeObmsSignOutModalBtn" aria-label="Close sign-out dialog">&times;</button>
      </div>
      <div class="obms-modal-body">
        <p class="mb-0" style="color:var(--text-secondary);">Are you sure you want to sign out of your OBMS session and revoke active access tokens on this device?</p>
      </div>
      <div class="obms-modal-footer">
        <button type="button" class="btn-blood-outline btn-sm" id="cancelObmsSignOutBtn">Cancel</button>
        <button type="button" class="btn-blood-primary btn-sm" id="confirmObmsSignOutBtn">
          <i class="fa-solid fa-arrow-right-from-bracket" aria-hidden="true"></i> Sign Out Now
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(wrap);
  document.getElementById('closeObmsSignOutModalBtn')?.addEventListener('click', () => closeModal('obmsSignOutModal'));
  document.getElementById('cancelObmsSignOutBtn')?.addEventListener('click', () => closeModal('obmsSignOutModal'));
  document.getElementById('confirmObmsSignOutBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('confirmObmsSignOutBtn');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>Signing out...';
    }
    if (window.OBMS_AUTH && typeof window.OBMS_AUTH.logout === 'function') {
      await window.OBMS_AUTH.logout();
    }
  });
}

function openSignOutModal() {
  if (document.getElementById('adminLogoutModal')) {
    openModal('adminLogoutModal');
    return;
  }
  ensureSharedSignOutModal();
  openModal('obmsSignOutModal');
}

document.addEventListener('click', (event) => {
  const trigger = event.target.closest('[data-obms-signout], .sidebar-footer-logout');
  if (trigger && trigger.id !== 'confirmAdminLogoutBtn' && trigger.id !== 'confirmObmsSignOutBtn') {
    event.preventDefault();
    event.stopPropagation();
    openSignOutModal();
    return;
  }
  if (event.target.classList && event.target.classList.contains('obms-modal-backdrop') && event.target.classList.contains('show')) {
    if (event.target.id) closeModal(event.target.id);
  }
});

document.addEventListener('keydown', (event) => {
  const openModals = document.querySelectorAll('.obms-modal-backdrop.show');
  if (!openModals.length) return;
  const topModal = openModals[openModals.length - 1];

  if (event.key === 'Escape') {
    if (topModal.id) closeModal(topModal.id);
    return;
  }

  if (event.key === 'Tab') {
    const focusables = getModalFocusableElements(topModal);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey) {
      if (document.activeElement === first || !topModal.contains(document.activeElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !topModal.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  }
});

window.OBMS_UI = {
  escapeHtml,
  announceStatus,
  showToast,
  ValidationUtils,
  UIState,
  renderBloodBadge,
  renderStatusBadge,
  renderUrgencyBadge,
  openModal,
  closeModal,
  openSignOutModal,
  refreshNotifications: initNotificationWidgets
};
