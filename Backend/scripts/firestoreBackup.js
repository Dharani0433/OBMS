const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const readline = require('readline');
const { execFileSync } = require('child_process');
const dotenv = require('dotenv');
dotenv.config();

const { Timestamp, GeoPoint } = require('firebase-admin/firestore');
const { resolveDatabaseConfig, createFirebaseContext } = require('../src/config/firebase');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_BACKUP_DIR = path.join(os.homedir(), '.obms-backups');

const assertOutsideRepository = (targetPath) => {
  const resolved = path.resolve(targetPath);
  const rel = path.relative(REPO_ROOT, resolved);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    throw new Error(
      `Security violation: backup files must be stored OUTSIDE the repository directory (${REPO_ROOT}). Got: ${resolved}`
    );
  }
  return resolved;
};

const promptSecret = (label) =>
  new Promise((resolve) => {
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.question(label, (ans) => {
        rl.close();
        resolve(ans);
      });
      return;
    }

    process.stdout.write(label);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolve(value);
      } else if (ch === '\u0003') {
        stdin.setRawMode(false);
        stdin.pause();
        process.stdout.write('\n');
        process.exit(130);
      } else if (ch === '\u007f' || ch === '\b') {
        if (value.length > 0) value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on('data', onData);
  });

const resolvePassphrase = async (explicitPassphrase) => {
  const pass = explicitPassphrase || process.env.BACKUP_ENCRYPTION_KEY || (await promptSecret('Backup Encryption Passphrase (min 12 chars): '));
  if (!pass || String(pass).length < 12) {
    throw new Error('BACKUP_ENCRYPTION_KEY (minimum 12 characters) is required for AES-256-GCM encryption.');
  }
  return String(pass);
};

const serializeFirestoreValue = (val) => {
  if (val === null || val === undefined) return val;
  if (val instanceof Timestamp || (typeof val === 'object' && typeof val.toDate === 'function' && typeof val.seconds === 'number')) {
    return { __obmsType: 'Timestamp', seconds: val.seconds, nanoseconds: val.nanoseconds || 0 };
  }
  if (val instanceof GeoPoint || (typeof val === 'object' && val.constructor?.name === 'GeoPoint' && typeof val.latitude === 'number')) {
    return { __obmsType: 'GeoPoint', latitude: val.latitude, longitude: val.longitude };
  }
  if (typeof val === 'object' && typeof val.path === 'string' && typeof val.firestore === 'object' && typeof val.collection === 'function') {
    return { __obmsType: 'DocumentReference', path: val.path };
  }
  if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
    return { __obmsType: 'Bytes', base64: Buffer.from(val).toString('base64') };
  }
  if (val instanceof Date) {
    return { __obmsType: 'Date', iso: val.toISOString() };
  }
  if (Array.isArray(val)) {
    return val.map(serializeFirestoreValue);
  }
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) out[k] = serializeFirestoreValue(v);
    }
    return out;
  }
  return val;
};

const deserializeFirestoreValue = (val, db) => {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) {
    return val.map((item) => deserializeFirestoreValue(item, db));
  }
  if (typeof val === 'object') {
    switch (val.__obmsType) {
      case 'Timestamp':
        return new Timestamp(Number(val.seconds), Number(val.nanoseconds || 0));
      case 'GeoPoint':
        return new GeoPoint(Number(val.latitude), Number(val.longitude));
      case 'DocumentReference':
        if (!db || typeof db.doc !== 'function') {
          throw new Error(`Cannot deserialize DocumentReference '${val.path}' without Firestore instance.`);
        }
        return db.doc(String(val.path));
      case 'Bytes':
        return Buffer.from(String(val.base64), 'base64');
      case 'Date':
        return new Date(String(val.iso));
      default: {
        const out = {};
        for (const [k, v] of Object.entries(val)) {
          out[k] = deserializeFirestoreValue(v, db);
        }
        return out;
      }
    }
  }
  return val;
};

const encryptBackupPayload = (plainObject, passphrase) => {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase, salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(plainObject), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    version: 1,
    algorithm: 'aes-256-gcm',
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64')
  };
};

const decryptBackupPayload = (envelope, passphrase) => {
  if (!envelope || envelope.algorithm !== 'aes-256-gcm') {
    throw new Error('Unsupported or corrupted backup envelope.');
  }
  const salt = Buffer.from(envelope.salt, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  const key = crypto.scryptSync(passphrase, salt, 32);

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8'));
};

const exportCollectionRecursive = async (colRef) => {
  const docs = {};
  const snapshot = await colRef.get();
  for (const docSnap of snapshot.docs) {
    const subcollections = {};
    if (typeof docSnap.ref.listCollections === 'function') {
      const subRefs = await docSnap.ref.listCollections();
      for (const subRef of subRefs) {
        subcollections[subRef.id] = await exportCollectionRecursive(subRef);
      }
    }
    docs[docSnap.id] = {
      data: serializeFirestoreValue(docSnap.data()),
      subcollections
    };
  }
  return docs;
};

const exportFirestoreTree = async (db, rootCollectionNames = null) => {
  const collections = {};
  let colRefs = [];
  if (Array.isArray(rootCollectionNames) && rootCollectionNames.length > 0) {
    colRefs = rootCollectionNames.map((name) => db.collection(name));
  } else if (typeof db.listCollections === 'function') {
    colRefs = await db.listCollections();
  }

  for (const colRef of colRefs) {
    collections[colRef.id] = await exportCollectionRecursive(colRef);
  }
  return collections;
};

const importCollectionRecursive = async (db, colRef, docsMap) => {
  let count = 0;
  for (const [docId, entry] of Object.entries(docsMap || {})) {
    const docRef = colRef.doc(String(docId));
    const restoredData = deserializeFirestoreValue(entry.data || {}, db);
    await docRef.set(restoredData);
    count += 1;
    for (const [subName, subDocs] of Object.entries(entry.subcollections || {})) {
      count += await importCollectionRecursive(db, docRef.collection(subName), subDocs);
    }
  }
  return count;
};

const importFirestoreTree = async (db, collectionsTree) => {
  let restoredCount = 0;
  for (const [colName, docsMap] of Object.entries(collectionsTree || {})) {
    restoredCount += await importCollectionRecursive(db, db.collection(colName), docsMap);
  }
  return restoredCount;
};

async function backupFirestore({ outFile, passphrase, projectId, collections = null, env = process.env } = {}) {
  const effectivePass = await resolvePassphrase(passphrase);
  const config = resolveDatabaseConfig({ ...env, ...(projectId ? { FIREBASE_PROJECT_ID: projectId } : {}) });
  if (!config.isReady || config.mode === 'mock') {
    throw new Error('Backup requires DB_MODE=cloud (with valid read access) or DB_MODE=emulator.');
  }

  const { db } = createFirebaseContext({ ...env, ...(projectId ? { FIREBASE_PROJECT_ID: projectId } : {}) }, { throwOnUnconfigured: true });
  const targetFile = assertOutsideRepository(
    outFile || path.join(DEFAULT_BACKUP_DIR, `obms-backup-${config.projectId}-${Date.now()}.enc.json`)
  );
  fs.mkdirSync(path.dirname(targetFile), { recursive: true, mode: 0o700 });

  const tree = await exportFirestoreTree(db, collections);
  const payload = {
    metadata: {
      projectId: config.projectId,
      mode: config.mode,
      exportedAt: new Date().toISOString(),
      collections: Object.keys(tree)
    },
    collections: tree
  };

  const envelope = encryptBackupPayload(payload, effectivePass);
  fs.writeFileSync(targetFile, JSON.stringify(envelope, null, 2), { mode: 0o600 });
  protectWindowsFileAcl(path.dirname(targetFile));
  protectWindowsFileAcl(targetFile);
  return { file: targetFile, collections: payload.metadata.collections };
}

function protectWindowsFileAcl(targetPath) {
  if (process.platform !== 'win32') return false;
  try {
    const userPrincipal = process.env.USERDOMAIN && process.env.USERNAME
      ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
      : process.env.USERNAME;
    if (!userPrincipal) return false;
    execFileSync('icacls', [targetPath, '/inheritance:r', '/grant:r', `${userPrincipal}:(F)`, 'SYSTEM:(F)'], {
      stdio: 'ignore',
      timeout: 4000
    });
    return true;
  } catch (_) {
    return false;
  }
}

async function restoreFirestore({ inFile, passphrase, projectId, allowLiveRestore = false, confirmProject = '', env = process.env } = {}) {
  if (!inFile) throw new Error('Input backup file path (--file=...) is required.');
  const sourceFile = assertOutsideRepository(inFile);
  const effectivePass = await resolvePassphrase(passphrase);
  const config = resolveDatabaseConfig({ ...env, ...(projectId ? { FIREBASE_PROJECT_ID: projectId } : {}) });

  if (config.mode !== 'emulator') {
    if (!allowLiveRestore || confirmProject !== config.projectId) {
      throw new Error(
        'Restore is restricted to the Firebase Emulator by default. To restore live Firestore, pass --allow-live-restore --confirm=<projectId>.'
      );
    }
  }

  const { db } = createFirebaseContext({ ...env, ...(projectId ? { FIREBASE_PROJECT_ID: projectId } : {}) }, { throwOnUnconfigured: true });
  const envelope = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
  const payload = decryptBackupPayload(envelope, effectivePass);
  const restoredDocs = await importFirestoreTree(db, payload.collections);
  return { restoredDocs, sourceProject: payload.metadata?.projectId, targetProject: config.projectId };
}

const countTreeDocs = (docsMap) => {
  let rootDocs = 0;
  let nestedDocs = 0;
  for (const entry of Object.values(docsMap || {})) {
    rootDocs += 1;
    for (const subDocs of Object.values(entry.subcollections || {})) {
      const subCounts = countTreeDocs(subDocs);
      nestedDocs += subCounts.rootDocs + subCounts.nestedDocs;
    }
  }
  return { rootDocs, nestedDocs };
};

async function verifyBackupIntegrity({ inFile, passphrase } = {}) {
  if (!inFile) throw new Error('Input backup file path (--file=...) is required.');
  const sourceFile = assertOutsideRepository(inFile);
  const effectivePass = await resolvePassphrase(passphrase);
  const envelope = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
  const payload = decryptBackupPayload(envelope, effectivePass);

  const summary = {};
  let totalRootDocs = 0;
  let totalNestedDocs = 0;
  for (const [colName, docsMap] of Object.entries(payload.collections || {})) {
    const { rootDocs, nestedDocs } = countTreeDocs(docsMap);
    summary[colName] = { documents: rootDocs, nestedSubdocuments: nestedDocs };
    totalRootDocs += rootDocs;
    totalNestedDocs += nestedDocs;
  }

  return {
    file: sourceFile,
    metadata: payload.metadata,
    totalDocuments: totalRootDocs,
    totalNestedDocuments: totalNestedDocs,
    collections: summary
  };
}

if (require.main === module) {
  (async () => {
    const argv = process.argv.slice(2);
    const isRestore = argv.includes('--restore');
    const isVerify = argv.includes('--verify');
    const outArg = argv.find((a) => a.startsWith('--out='))?.split('=')[1];
    const fileArg = argv.find((a) => a.startsWith('--file='))?.split('=')[1];
    const confirmArg = argv.find((a) => a.startsWith('--confirm='))?.split('=')[1] || '';
    const projectArg = argv.find((a) => a.startsWith('--project='))?.split('=')[1];

    if (isVerify) {
      const res = await verifyBackupIntegrity({ inFile: fileArg });
      console.log(`Backup verified cleanly (project: ${res.metadata?.projectId}, exportedAt: ${res.metadata?.exportedAt}).`);
      console.table(res.collections);
    } else if (isRestore) {
      const res = await restoreFirestore({
        inFile: fileArg,
        projectId: projectArg,
        allowLiveRestore: argv.includes('--allow-live-restore'),
        confirmProject: confirmArg
      });
      console.log(`Restored ${res.restoredDocs} document(s) cleanly to ${res.targetProject}.`);
    } else {
      const res = await backupFirestore({ outFile: outArg, projectId: projectArg });
      console.log(`Encrypted Spark-compatible backup saved outside repository: ${res.file}`);
    }
    process.exit(0);
  })().catch((err) => {
    console.error(`[Firestore Backup/Restore Error] ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_BACKUP_DIR,
  assertOutsideRepository,
  promptSecret,
  resolvePassphrase,
  serializeFirestoreValue,
  deserializeFirestoreValue,
  encryptBackupPayload,
  decryptBackupPayload,
  exportFirestoreTree,
  importFirestoreTree,
  backupFirestore,
  restoreFirestore,
  verifyBackupIntegrity
};
