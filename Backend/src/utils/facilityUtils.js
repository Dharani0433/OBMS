/**
 * Shared blood-bank facility classification helpers to keep test/fixture records
 * excluded from verification, public discovery, bookings, and stock allocation.
 */

const isKnownTestFacility = (docId, data = {}) => {
  const idStr = String(docId || '');
  const nameStr = String(data?.name || '');
  return (
    /^(test|demo|sample|dummy)[_-]?bank/i.test(idStr) ||
    data?.isTestFacility === true ||
    data?.isTest === true ||
    /\b(test\s+blood\s+bank|dummy\s+blood\s+bank|sample\s+blood\s+bank)\b/i.test(nameStr)
  );
};

const isEligibleOperationalBank = (docId, data = {}) => {
  if (!data || data.isActive === false) return false;
  if (isKnownTestFacility(docId, data)) return false;
  if (data.isVerified !== true) return false;
  return true;
};

module.exports = {
  isKnownTestFacility,
  isEligibleOperationalBank
};
