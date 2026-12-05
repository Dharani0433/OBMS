/**
 * OBMS - Public Landing Page Controller
 * Fetches genuine aggregate platform counts from GET /api/public/stats.
 * Never falls back to fabricated hardcoded numbers when backend is unreachable.
 */

document.addEventListener('DOMContentLoaded', () => {
  loadPublicLandingStats();
});

async function loadPublicLandingStats() {
  const donorsEl = document.getElementById('statRegisteredDonors');
  const banksEl = document.getElementById('statBloodBanks');
  const unitsEl = document.getElementById('statBloodUnits');
  const donationsEl = document.getElementById('statSuccessfulDonations');
  const statusNoteEl = document.getElementById('landingStatsStatus');

  if (statusNoteEl) {
    statusNoteEl.textContent = 'Connecting to live Cloud Firestore metrics (initial wake-up may take up to 50s)...';
  }

  try {
    const stats = await window.OBMS_API.getPublicStats();
    if (donorsEl) donorsEl.textContent = Number(stats.registeredDonors || 0).toLocaleString();
    if (banksEl) banksEl.textContent = Number(stats.verifiedBloodBanks || 0).toLocaleString();
    if (unitsEl) unitsEl.textContent = Number(stats.availableBloodUnits || 0).toLocaleString();
    if (donationsEl) donationsEl.textContent = Number(stats.completedDonations || 0).toLocaleString();

    if (statusNoteEl) {
      statusNoteEl.textContent = stats.isLiveData
        ? 'Live Cloud Firestore counts (verified blood banks & cleared available units only).'
        : `Development mode counts (databaseMode: ${stats.databaseMode || 'unknown'}).`;
    }
  } catch (err) {
    if (donorsEl) donorsEl.textContent = 'Unavailable';
    if (banksEl) banksEl.textContent = 'Unavailable';
    if (unitsEl) unitsEl.textContent = 'Unavailable';
    if (donationsEl) donationsEl.textContent = 'Unavailable';
    if (statusNoteEl) {
      statusNoteEl.textContent =
        (err && err.message) ||
        'Live platform statistics are temporarily unavailable while the backend wakes up. Please refresh in a moment.';
    }
  }
}
