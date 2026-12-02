const dotenv = require('dotenv');
dotenv.config();

const {
  resolveDatabaseConfig,
  createFirebaseContext
} = require('../src/config/firebase');

const COLLECTIONS = [
  'users',
  'donors',
  'bloodBanks',
  'bloodInventory',
  'bloodRequests',
  'donations',
  'appointments',
  'notifications',
  'auditLogs'
];

const classifyFirestoreValue = (val) => {
  if (val === null) return 'null';
  if (val === undefined) return 'undefined';
  if (Array.isArray(val)) return 'array';
  if (typeof val.toDate === 'function') return 'timestamp';
  if (val instanceof Date) return 'date';
  return typeof val;
};

/**
 * Read-only Cloud Firestore connectivity and schema field-type inspection.
 * Never logs personal document values or credentials.
 */
async function verifyCloudConnection() {
  const config = resolveDatabaseConfig({
    ...process.env,
    DB_MODE: 'cloud'
  });

  console.log('====================================================');
  console.log(' OBMS Read-Only Cloud Firestore Verification');
  console.log(` Target Project: ${config.projectId || '(unset)'}`);
  console.log('====================================================');

  if (!config.isReady) {
    console.error(`[FAILED] Configuration incomplete: ${config.error}`);
    process.exit(1);
  }

  const { db } = createFirebaseContext(
    { ...process.env, DB_MODE: 'cloud' },
    { throwOnUnconfigured: true }
  );

  for (const colName of COLLECTIONS) {
    try {
      const countSnap = await db.collection(colName).count().get();
      const count = countSnap.data().count;
      const sampleSnap = await db.collection(colName).limit(1).get();
      const schemaSummary = {};

      if (!sampleSnap.empty) {
        const docData = sampleSnap.docs[0].data();
        for (const [field, val] of Object.entries(docData)) {
          schemaSummary[field] = classifyFirestoreValue(val);
        }
      }

      console.log(`- ${colName}: ${count} doc(s), sample fields: ${JSON.stringify(schemaSummary)}`);
    } catch (err) {
      console.error(`- ${colName}: ERROR (${err.message})`);
    }
  }

  console.log('\nRead-only verification complete.');
  process.exit(0);
}

if (require.main === module) {
  verifyCloudConnection().catch((err) => {
    console.error(`[Verification Error] ${err.message}`);
    process.exit(1);
  });
}

module.exports = { verifyCloudConnection };
