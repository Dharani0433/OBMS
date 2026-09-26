/**
 * DEPRECATED: OBMS database layer has been fully migrated to Cloud Firestore.
 * This file is retained as a legacy stub during the migration transition phase.
 * All active database operations utilize src/config/firebase.js.
 */

module.exports = {
  testConnection: async () => false,
  query: async () => [],
  getConnection: async () => ({
    execute: async () => [[]],
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {}
  }),
  withTransaction: async (callback) => {
    return await callback({
      execute: async () => [[]]
    });
  }
};
