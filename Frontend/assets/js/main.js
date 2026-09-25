/**
 * OBMS - Online Blood Management System
 * Core UI Utilities & Global Application Logic
 */

document.addEventListener('DOMContentLoaded', () => {
  initNavbar();
  initSidebar();
  initUserSessionBadges();
});

/**
 * Public Navbar Mobile Toggle
 */
function initNavbar() {
  const toggleBtn = document.querySelector('.mobile-toggle-btn');
  const navLinks = document.querySelector('.nav-links-public');

  if (toggleBtn && navLinks) {
    toggleBtn.addEventListener('click', () => {
      navLinks.classList.toggle('open');
      const isExpanded = navLinks.classList.contains('open');
      toggleBtn.setAttribute('aria-expanded', isExpanded);
    });

    // Close when clicking outside
    document.addEventListener('click', (e) => {
      if (!toggleBtn.contains(e.target) && !navLinks.contains(e.target)) {
        navLinks.classList.remove('open');
      }
    });
  }
}

/**
 * Dashboard Sidebar Drawer for Mobile
 */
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

/**
 * Display User Info across Dashboard or Navbar
 */
function initUserSessionBadges() {
  const user = window.OBMS_AUTH ? window.OBMS_AUTH.getCurrentUser() : null;

  // Update topbar / sidebar user profile if elements present
  const userNameElements = document.querySelectorAll('.user-display-name');
  const userRoleElements = document.querySelectorAll('.user-display-role');
  const userBloodElements = document.querySelectorAll('.user-display-blood');
  const userAvatarElements = document.querySelectorAll('.user-display-avatar');

  if (user) {
    userNameElements.forEach(el => el.textContent = user.name || 'User');
    userRoleElements.forEach(el => el.textContent = user.role || 'Member');
    userBloodElements.forEach(el => el.textContent = user.bloodGroup || 'O+');
    userAvatarElements.forEach(el => {
      const initial = (user.name && user.name[0]) ? user.name[0].toUpperCase() : 'U';
      el.textContent = initial;
    });

    // If on public nav, show Dashboard link instead of Login
    const publicNavAuth = document.querySelector('.nav-actions-auth');
    if (publicNavAuth) {
      const isPages = window.location.pathname.includes('/pages/');
      const dashUrl = isPages ? 'dashboard.html' : 'pages/dashboard.html';
      publicNavAuth.innerHTML = `
        <a href="${dashUrl}" class="btn-blood-outline btn-sm">
          <i class="fa-solid fa-gauge"></i> My Dashboard
        </a>
        <button onclick="window.OBMS_AUTH.logout()" class="btn-blood-ghost btn-sm" title="Log Out">
          <i class="fa-solid fa-arrow-right-from-bracket"></i>
        </button>
      `;
    }
  }
}

/**
 * Toast Notification System
 * @param {string} message 
 * @param {'success'|'error'|'info'} [type='info'] 
 */
function showToast(message, type = 'info') {
  let container = document.getElementById('obmsToastContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'obmsToastContainer';
    document.body.appendChild(container);
  }

  const iconClass = type === 'success' 
    ? 'fa-circle-check text-success' 
    : type === 'error' 
      ? 'fa-circle-xmark text-danger' 
      : 'fa-circle-info text-primary';

  const toast = document.createElement('div');
  toast.className = `obms-toast toast-${type}`;
  toast.innerHTML = `
    <i class="fa-solid ${iconClass}"></i>
    <div style="flex:1;">${message}</div>
    <button style="background:none;border:none;color:#94a3b8;cursor:pointer;" onclick="this.parentElement.remove()">
      <i class="fa-solid fa-xmark"></i>
    </button>
  `;

  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(30px)';
    toast.style.transition = 'all 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 4500);
}

/**
 * Form Validation Utilities
 */
const ValidationUtils = {
  validateEmail(email) {
    const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return re.test(String(email).toLowerCase());
  },

  validatePhone(phone) {
    // Basic phone validation allowing 10-15 digits, spaces, dashes, +
    const re = /^[+]?[(]?[0-9]{1,4}[)]?[-\s./0-9]{8,15}$/;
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
    formElement.querySelectorAll('.is-invalid').forEach(el => el.classList.remove('is-invalid'));
    formElement.querySelectorAll('.input-error-msg').forEach(el => {
      el.style.display = 'none';
      el.textContent = '';
    });
  }
};

/**
 * UI State Renderers
 */
const UIState = {
  renderLoading(container, text = 'Loading data...') {
    if (!container) return;
    container.innerHTML = `
      <div class="state-box">
        <div class="state-spinner"></div>
        <h4 class="state-title">${text}</h4>
        <p class="state-desc">Connecting to OBMS health server...</p>
      </div>
    `;
  },

  renderEmpty(container, title = 'No records found', desc = 'There are no active records in this view.') {
    if (!container) return;
    container.innerHTML = `
      <div class="state-box">
        <div class="state-icon-empty"><i class="fa-solid fa-inbox"></i></div>
        <h4 class="state-title">${title}</h4>
        <p class="state-desc">${desc}</p>
      </div>
    `;
  },

  renderError(container, title = 'Unable to load data', desc = 'There was an error communicating with the API service.', retryFnName = null) {
    if (!container) return;
    const retryBtn = retryFnName 
      ? `<button class="btn-blood-outline btn-sm" style="margin-top:1rem;" onclick="${retryFnName}"><i class="fa-solid fa-rotate-right"></i> Try Again</button>` 
      : '';
    container.innerHTML = `
      <div class="state-box">
        <div class="state-icon-error"><i class="fa-solid fa-triangle-exclamation"></i></div>
        <h4 class="state-title">${title}</h4>
        <p class="state-desc">${desc}</p>
        ${retryBtn}
      </div>
    `;
  }
};

/**
 * UI Badge Formatter Helpers
 */
function renderBloodBadge(group) {
  return `<span class="badge-blood badge-blood-type">${group || 'N/A'}</span>`;
}

function renderStatusBadge(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'AVAILABLE' || s === 'APPROVED' || s === 'COMPLETED' || s === 'ACTIVE') {
    return `<span class="badge-blood badge-status-available"><i class="fa-solid fa-circle-check"></i> ${s}</span>`;
  }
  if (s === 'LOW' || s === 'IN PROGRESS') {
    return `<span class="badge-blood badge-status-low"><i class="fa-solid fa-clock"></i> ${s}</span>`;
  }
  if (s === 'OUT OF STOCK' || s === 'REJECTED' || s === 'CANCELLED') {
    return `<span class="badge-blood badge-status-out"><i class="fa-solid fa-circle-xmark"></i> ${s}</span>`;
  }
  return `<span class="badge-blood badge-status-pending"><i class="fa-solid fa-hourglass-half"></i> ${s || 'PENDING'}</span>`;
}

function renderUrgencyBadge(urgency) {
  const u = String(urgency || 'NORMAL').toUpperCase();
  if (u === 'EMERGENCY') {
    return `<span class="badge-blood badge-urgency-emergency"><i class="fa-solid fa-truck-medical"></i> EMERGENCY</span>`;
  }
  if (u === 'URGENT') {
    return `<span class="badge-blood badge-urgency-urgent"><i class="fa-solid fa-bolt"></i> URGENT</span>`;
  }
  return `<span class="badge-blood badge-urgency-normal">NORMAL</span>`;
}

/**
 * Modal Dialog Helpers
 */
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

// Global exposure
window.OBMS_UI = {
  showToast,
  ValidationUtils,
  UIState,
  renderBloodBadge,
  renderStatusBadge,
  renderUrgencyBadge,
  openModal,
  closeModal
};
