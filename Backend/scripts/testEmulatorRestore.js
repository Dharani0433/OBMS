const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const { spawn, spawnSync } = require('child_process');

const DEMO_PROJECT_ID = 'demo-obms-local';
const DEFAULT_LIVE_BACKUP = path.join(os.homedir(), '.obms-backups', 'obms-live-pre-migration.enc.json');
const REPO_ROOT = path.resolve(__dirname, '..', '..');

/**
 * Refresh PATH on Windows from Machine/User registry & auto-detect OpenJDK 21
 * so already-open PowerShell sessions pick up newly installed Java/gcloud/Node binaries.
 */
function buildUpdatedProcessEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  if (process.platform === 'win32') {
    const pathEntries = new Set(
      String(env.PATH || env.Path || '')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
    );

    try {
      const psOut = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          '[Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")'
        ],
        { encoding: 'utf8', timeout: 5000 }
      );
      if (psOut.status === 0 && psOut.stdout) {
        for (const p of psOut.stdout.trim().split(';')) {
          if (p && p.trim()) pathEntries.add(p.trim());
        }
      }
    } catch (_) {}

    // Fallback scan for Microsoft / Adoptium OpenJDK 21 installs
    for (const baseDir of ['C:\\Program Files\\Microsoft', 'C:\\Program Files\\Eclipse Adoptium', 'C:\\Program Files\\Java']) {
      try {
        if (fs.existsSync(baseDir)) {
          for (const entry of fs.readdirSync(baseDir)) {
            if (entry.toLowerCase().includes('jdk-21') || entry.toLowerCase().includes('jdk')) {
              const binDir = path.join(baseDir, entry, 'bin');
              if (fs.existsSync(path.join(binDir, 'java.exe'))) {
                pathEntries.add(binDir);
                if (!env.JAVA_HOME) env.JAVA_HOME = path.join(baseDir, entry);
              }
            }
          }
        }
      } catch (_) {}
    }

    const joined = Array.from(pathEntries).join(';');
    env.PATH = joined;
    env.Path = joined;
  }
  return env;
}

function getFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, host, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const getSerializedShapeType = (val) => {
  if (val === null) return 'null';
  if (val === undefined) return 'undefined';
  if (Array.isArray(val)) return `array(${val.length})`;
  if (typeof val === 'object') {
    if (val.__obmsType) return val.__obmsType;
    const sub = {};
    for (const [k, v] of Object.entries(val)) {
      sub[k] = getSerializedShapeType(v);
    }
    return sub;
  }
  return typeof val;
};

const compareCollectionTreesNoPII = (expectedTree, actualTree) => {
  const report = {};
  const expectedCols = Object.keys(expectedTree || {}).sort();
  const actualCols = Object.keys(actualTree || {}).sort();

  if (JSON.stringify(expectedCols) !== JSON.stringify(actualCols)) {
    throw new Error(
      `Collection mismatch. Expected [${expectedCols.join(', ')}], got [${actualCols.join(', ')}]`
    );
  }

  let totalDocs = 0;
  let totalNested = 0;

  const verifyLevel = (colPath, expDocs, actDocs) => {
    const expIds = Object.keys(expDocs || {}).sort();
    const actIds = Object.keys(actDocs || {}).sort();
    if (JSON.stringify(expIds) !== JSON.stringify(actIds)) {
      throw new Error(
        `Document ID mismatch in ${colPath}. Expected ${expIds.length} IDs, got ${actIds.length} IDs.`
      );
    }

    for (const docId of expIds) {
      const expEntry = expDocs[docId];
      const actEntry = actDocs[docId];
      const expTypes = getSerializedShapeType(expEntry.data || {});
      const actTypes = getSerializedShapeType(actEntry.data || {});

      if (JSON.stringify(expTypes) !== JSON.stringify(actTypes)) {
        throw new Error(
          `Field type mismatch on ${colPath}/${docId}. Expected ${JSON.stringify(expTypes)}, got ${JSON.stringify(actTypes)}`
        );
      }

      const expSubs = Object.keys(expEntry.subcollections || {}).sort();
      const actSubs = Object.keys(actEntry.subcollections || {}).sort();
      if (JSON.stringify(expSubs) !== JSON.stringify(actSubs)) {
        throw new Error(
          `Subcollection mismatch on ${colPath}/${docId}. Expected [${expSubs.join(', ')}], got [${actSubs.join(', ')}]`
        );
      }

      for (const subName of expSubs) {
        const subStats = verifyLevel(
          `${colPath}/${docId}/${subName}`,
          expEntry.subcollections[subName],
          actEntry.subcollections[subName]
        );
        totalNested += subStats.docs + subStats.nested;
      }
    }

    return { docs: expIds.length, nested: 0 };
  };

  for (const colName of expectedCols) {
    const stats = verifyLevel(colName, expectedTree[colName], actualTree[colName]);
    totalDocs += stats.docs;
    report[colName] = { documents: stats.docs, verifiedDocIdsAndFieldTypes: true };
  }

  return { totalDocs, totalNested, collections: report };
};

async function isFirestoreEmulatorReady(emuHost) {
  try {
    const rootRes = await fetch(`http://${emuHost}/`);
    if (!rootRes.ok) return false;
    const rootBody = (await rootRes.text()).trim();
    if (rootBody !== 'Ok') return false;

    // Confirm real Firestore REST API responds (403 PERMISSION_DENIED under default-deny rules or 200)
    const restRes = await fetch(
      `http://${emuHost}/v1/projects/${DEMO_PROJECT_ID}/databases/(default)/documents/users`
    );
    return restRes.status === 403 || restRes.status === 200;
  } catch (_) {
    return false;
  }
}

async function clearEmulatorDatabase(emuHost) {
  const clearUrl = `http://${emuHost}/emulator/v1/projects/${DEMO_PROJECT_ID}/databases/(default)/documents`;
  const res = await fetch(clearUrl, { method: 'DELETE' });
  if (!res.ok) {
    throw new Error(`Failed to clear emulator documents (HTTP ${res.status})`);
  }
}

function stopProcessTree(proc) {
  if (!proc || !proc.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      proc.kill('SIGTERM');
    } catch (_) {}
  }
}

async function runEmulatorRestoreTest(argv = process.argv.slice(2)) {
  const runtimeEnv = buildUpdatedProcessEnv(process.env);
  process.env.PATH = runtimeEnv.PATH;
  if (runtimeEnv.Path) process.env.Path = runtimeEnv.Path;
  if (runtimeEnv.JAVA_HOME) process.env.JAVA_HOME = runtimeEnv.JAVA_HOME;

  // Allocate isolated IPv4 loopback ports to avoid conflicts with other processes on 8080/4400
  const fsPort = await getFreePort('127.0.0.1');
  const hubPort = await getFreePort('127.0.0.1');
  const emuHost = `127.0.0.1:${fsPort}`;

  // Lock Firebase env BEFORE loading firebase.js / firestoreBackup.js (never touch obms-d42fd)
  process.env.NODE_ENV = 'test';
  process.env.DB_MODE = 'emulator';
  process.env.FIREBASE_PROJECT_ID = DEMO_PROJECT_ID;
  process.env.FIREBASE_USE_ADC = 'false';
  process.env.FIRESTORE_EMULATOR_HOST = emuHost;

  const { createFirebaseContext, getDatabaseMode } = require('../src/config/firebase');
  const {
    assertOutsideRepository,
    resolvePassphrase,
    decryptBackupPayload,
    importFirestoreTree,
    exportFirestoreTree
  } = require('./firestoreBackup');

  const fileArg = argv.find((a) => a.startsWith('--file='))?.split('=')[1];
  const backupFile = assertOutsideRepository(fileArg || DEFAULT_LIVE_BACKUP);

  if (!fs.existsSync(backupFile)) {
    throw new Error(`Encrypted backup file not found: ${backupFile}`);
  }

  // Verify Java runtime upfront before prompting or spawning emulator
  const javaCheck = spawnSync('java', ['-version'], { env: runtimeEnv, encoding: 'utf8' });
  if (javaCheck.status !== 0) {
    throw new Error(
      `Java 21 runtime was not found on PATH (${javaCheck.error?.message || javaCheck.stderr || 'exit ' + javaCheck.status}). Install Microsoft.OpenJDK.21 and restart terminal.`
    );
  }

  // Prompt passphrase once (masked) & decrypt in memory before booting emulator
  const passphrase = await resolvePassphrase();
  const envelope = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
  const payload = decryptBackupPayload(envelope, passphrase);

  console.log('====================================================');
  console.log(' OBMS Isolated Firestore Emulator Restoration Test');
  console.log(` Source Backup Project : ${payload.metadata?.projectId || 'unknown'}`);
  console.log(` Target Emulator ID    : ${DEMO_PROJECT_ID}`);
  console.log(` FIRESTORE_EMULATOR_HOST: ${process.env.FIRESTORE_EMULATOR_HOST}`);
  console.log('====================================================');

  if (getDatabaseMode() !== 'emulator') {
    throw new Error(`Safety abort: expected DB_MODE=emulator, got ${getDatabaseMode()}`);
  }

  // Create temporary isolated emulator config referencing strict Database/firestore.rules
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'obms-emu-cfg-'));
  const tempCfgPath = path.join(tempDir, 'firebase.emu.json');
  fs.writeFileSync(
    tempCfgPath,
    JSON.stringify(
      {
        firestore: {
          rules: path.join(REPO_ROOT, 'Database', 'firestore.rules'),
          indexes: path.join(REPO_ROOT, 'Database', 'firestore.indexes.json')
        },
        emulators: {
          firestore: { host: '127.0.0.1', port: fsPort },
          hub: { host: '127.0.0.1', port: hubPort },
          ui: { enabled: false }
        }
      },
      null,
      2
    )
  );

  let emuProc = null;
  const outputLines = [];
  let earlyExitCode = null;
  const recordOutput = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (line.trim()) {
        outputLines.push(line);
        if (outputLines.length > 60) outputLines.shift();
      }
    }
  };

  try {
    console.log(`Starting isolated Firestore Emulator (${emuHost}, project ${DEMO_PROJECT_ID})...`);
    const spawnCmd = process.platform === 'win32' ? 'cmd.exe' : 'npx';
    const spawnArgs =
      process.platform === 'win32'
        ? ['/c', 'npx', '--yes', 'firebase-tools', 'emulators:start', '--config', tempCfgPath, '--project', DEMO_PROJECT_ID, '--only', 'firestore']
        : ['--yes', 'firebase-tools', 'emulators:start', '--config', tempCfgPath, '--project', DEMO_PROJECT_ID, '--only', 'firestore'];

    emuProc = spawn(spawnCmd, spawnArgs, {
      cwd: REPO_ROOT,
      env: { ...runtimeEnv, FIRESTORE_EMULATOR_HOST: emuHost },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    emuProc.stdout.on('data', recordOutput);
    emuProc.stderr.on('data', recordOutput);
    emuProc.on('exit', (code) => {
      earlyExitCode = code;
    });

    let ready = false;
    const timeoutMs = 90000;
    const startMs = Date.now();
    while (Date.now() - startMs < timeoutMs) {
      if (earlyExitCode !== null) {
        throw new Error(
          `Firestore Emulator exited prematurely with code ${earlyExitCode}.\nCaptured output:\n${outputLines.join('\n')}`
        );
      }
      if (await isFirestoreEmulatorReady(emuHost)) {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 750));
    }

    if (!ready) {
      throw new Error(
        `Firestore Emulator did not become ready at http://${emuHost} within ${timeoutMs / 1000}s.\nCaptured output:\n${outputLines.join('\n')}`
      );
    }

    const ctx = createFirebaseContext(
      {
        NODE_ENV: 'test',
        DB_MODE: 'emulator',
        FIREBASE_PROJECT_ID: DEMO_PROJECT_ID,
        FIRESTORE_EMULATOR_HOST: emuHost,
        FIREBASE_USE_ADC: 'false'
      },
      { throwOnUnconfigured: true }
    );

    if (ctx.config.mode !== 'emulator' || ctx.config.projectId !== DEMO_PROJECT_ID) {
      throw new Error('Safety abort: context is not strictly isolated to demo-obms-local emulator.');
    }

    await clearEmulatorDatabase(emuHost);
    const restoredCount = await importFirestoreTree(ctx.db, payload.collections);
    const exportedFromEmu = await exportFirestoreTree(ctx.db, Object.keys(payload.collections || {}));
    const verification = compareCollectionTreesNoPII(payload.collections, exportedFromEmu);

    console.log('\nRestoration & Field-Type Verification Summary (NO PII logged):');
    console.table(verification.collections);
    console.log(`Total documents restored : ${restoredCount}`);
    console.log(`Total documents verified : ${verification.totalDocs} (nested: ${verification.totalNested})`);

    await clearEmulatorDatabase(emuHost);
    const remainingAfterCleanup = await exportFirestoreTree(ctx.db, Object.keys(payload.collections || {}));
    const remainingCount = Object.values(remainingAfterCleanup).reduce(
      (sum, docsMap) => sum + Object.keys(docsMap || {}).length,
      0
    );
    if (remainingCount !== 0) {
      throw new Error(`Emulator cleanup check failed: ${remainingCount} document(s) remain.`);
    }
    console.log('Temporary emulator data cleared cleanly (0 documents remaining).');
    return verification;
  } finally {
    if (emuProc) {
      stopProcessTree(emuProc);
      console.log('Isolated Firestore Emulator stopped.');
    }
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

if (require.main === module) {
  runEmulatorRestoreTest()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`[Emulator Restore Test Error] ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  runEmulatorRestoreTest,
  compareCollectionTreesNoPII,
  buildUpdatedProcessEnv,
  isFirestoreEmulatorReady
};
