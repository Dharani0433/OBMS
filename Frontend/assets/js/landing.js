/**
 * OBMS 3.2 - Public Landing Page Controller
 * Fetches genuine aggregate platform counts from GET /api/public/stats,
 * animates real metrics safely on viewport entry, and powers scroll reveal + sticky navbar elevation.
 */

document.addEventListener('DOMContentLoaded', () => {
  initStickyNavbarElevation();
  initLandingScrollReveal();
  loadPublicLandingStats();
});

function prefersReducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function initStickyNavbarElevation() {
  const navbar = document.getElementById('landingNavbar') || document.querySelector('.obms-navbar');
  if (!navbar) return;

  const onScroll = () => {
    navbar.classList.toggle('scrolled', window.scrollY > 12);
  };
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
}

function initLandingScrollReveal() {
  const targets = Array.from(document.querySelectorAll('[data-reveal]'));
  if (!targets.length) return;

  if (prefersReducedMotion() || typeof IntersectionObserver !== 'function') {
    targets.forEach((el) => el.classList.add('is-visible'));
    return;
  }

  document.documentElement.classList.add('obms-anim-ready');

  const observer = new IntersectionObserver(
    (entries, obs) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          obs.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.1, rootMargin: '0px 0px -30px 0px' }
  );

  targets.forEach((el) => {
    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.92) {
      el.classList.add('is-visible');
    } else {
      observer.observe(el);
    }
  });
}

function animateNumericStat(el, finalValue) {
  if (!el) return;
  const target = Math.max(0, Math.round(Number(finalValue) || 0));

  if (target === 0 || prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
    el.textContent = target.toLocaleString();
    return;
  }

  const duration = 650;
  const start = performance.now();

  const tick = (now) => {
    const elapsed = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - elapsed, 3);
    const current = Math.round(target * eased);
    el.textContent = current.toLocaleString();
    if (elapsed < 1) {
      requestAnimationFrame(tick);
    } else {
      el.textContent = target.toLocaleString();
    }
  };

  requestAnimationFrame(tick);
}

async function loadPublicLandingStats() {
  const donorsEl = document.getElementById('statRegisteredDonors');
  const banksEl = document.getElementById('statBloodBanks');
  const unitsEl = document.getElementById('statBloodUnits');
  const donationsEl = document.getElementById('statSuccessfulDonations');
  const statusNoteEl = document.getElementById('landingStatsStatus');
  const statsSection = document.getElementById('platform-stats');

  if (statusNoteEl) {
    statusNoteEl.textContent = 'Connecting to live platform figures (first server wake-up may take a few seconds)...';
  }

  try {
    const stats = await window.OBMS_API.getPublicStats();
    const pairs = [
      [donorsEl, Number(stats.registeredDonors || 0)],
      [banksEl, Number(stats.verifiedBloodBanks || 0)],
      [unitsEl, Number(stats.availableBloodUnits || 0)],
      [donationsEl, Number(stats.completedDonations || 0)]
    ];

    let animated = false;
    const triggerCountUp = () => {
      if (animated) return;
      animated = true;
      pairs.forEach(([el, val]) => animateNumericStat(el, val));
    };

    if (statsSection && typeof IntersectionObserver === 'function' && !prefersReducedMotion()) {
      const rect = statsSection.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.95) {
        triggerCountUp();
      } else {
        // Show genuine final numbers gently once scrolled into view
        const obs = new IntersectionObserver((entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            triggerCountUp();
            obs.disconnect();
          }
        }, { threshold: 0.15 });
        obs.observe(statsSection);
        // Set exact values immediately as fallback in case observer doesn't trigger
        pairs.forEach(([el, val]) => {
          if (el) el.textContent = val.toLocaleString();
        });
      }
    } else {
      triggerCountUp();
    }

    if (statusNoteEl) {
      statusNoteEl.textContent = stats.isLiveData
        ? 'Live platform figures across verified blood banks and cleared blood stock.'
        : 'Live test-environment platform figures (non-production mode).';
    }
  } catch (err) {
    if (donorsEl) donorsEl.textContent = 'Unavailable';
    if (banksEl) banksEl.textContent = 'Unavailable';
    if (unitsEl) unitsEl.textContent = 'Unavailable';
    if (donationsEl) donationsEl.textContent = 'Unavailable';
    if (statusNoteEl) {
      statusNoteEl.textContent =
        (err && err.message) ||
        'Platform counts are temporarily unavailable while the server wakes up. Please refresh shortly.';
    }
  }
}
