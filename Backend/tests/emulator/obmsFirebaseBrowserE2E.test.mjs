import { describe, test, before, after } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const DEMO_PROJECT_ID = 'demo-obms-local';
process.env.NODE_ENV = 'test';
process.env.DB_MODE = 'emulator';
process.env.FIREBASE_PROJECT_ID = DEMO_PROJECT_ID;
process.env.FIREBASE_AUTH_ENABLED = 'true';
process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION = 'true';
process.env.JWT_SECRET = 'emulator_browser_e2e_secret_key_over_32_chars';

const app = require('../../src/app');
const { db, auth, admin, getDatabaseMode } = require('../../src/config/firebase');

const AUTH_EMU_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FRONTEND_ROOT = path.resolve(process.cwd(), '..', 'Frontend');
const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function createStaticFrontendServer() {
  return http.createServer((req, res) => {
    const rawPath = (req.url || '/').split('?')[0];
    let relPath = decodeURIComponent(rawPath);
    if (relPath === '/' || relPath === '') relPath = '/index.html';

    const resolved = path.normalize(path.join(FRONTEND_ROOT, relPath));
    if (!resolved.startsWith(FRONTEND_ROOT)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    fs.readFile(resolved, (err, content) => {
      if (err) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      res.end(content);
    });
  });
}

async function getEmulatorOobCodes() {
  const res = await fetch(`http://${AUTH_EMU_HOST}/emulator/v1/projects/${DEMO_PROJECT_ID}/oobCodes`);
  const data = await res.json();
  return Array.isArray(data.oobCodes) ? data.oobCodes : [];
}

async function applyEmulatorOobVerification(email) {
  const codes = await getEmulatorOobCodes();
  const match = [...codes]
    .reverse()
    .find((c) => String(c.email || '').toLowerCase() === email.toLowerCase() && c.requestType === 'VERIFY_EMAIL');
  assert.ok(match && match.oobCode, `Expected VERIFY_EMAIL oobCode in emulator for ${email}`);

  const applyRes = await fetch(
    `http://${AUTH_EMU_HOST}/identitytoolkit.googleapis.com/v1/accounts:update?key=demo-obms-local-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oobCode: match.oobCode })
    }
  );
  assert.strictEqual(applyRes.status, 200);
}

class CDPBrowser {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.msgId = 0;
    this.pending = new Map();
    this.exceptions = [];
    this.consoleErrors = [];
    this.apiRequests = [];
    this.openPromise = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method === 'Network.requestWillBeSent') {
        const req = msg.params?.request;
        if (req && req.url && req.url.includes('/api/')) {
          this.apiRequests.push({ method: req.method, url: req.url });
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const det = msg.params?.exceptionDetails;
        this.exceptions.push(det?.exception?.description || det?.text || 'Runtime exception');
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params?.args || []).map((a) => a.value || a.description || '').join(' ');
        this.consoleErrors.push(text);
      }
    });
    this.ws.addEventListener('close', () => {
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error('CDP WebSocket closed unexpectedly'));
      }
      this.pending.clear();
    });
  }

  async connect() {
    await this.openPromise;
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable');
  }

  send(method, params = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState !== 1) {
        return reject(new Error(`CDP WebSocket not open (state=${this.ws.readyState}) for ${method}`));
      }
      const id = ++this.msgId;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP command timed out after ${timeoutMs}ms: ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
        timer
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async addInitScript(source) {
    return await this.send('Page.addScriptToEvaluateOnNewDocument', { source });
  }

  async removeInitScript(identifier) {
    if (identifier) {
      await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {});
    }
  }

  async navigate(url) {
    await this.send('Page.navigate', { url });
    await this.waitFor(async () => {
      const ready = await this.eval('document.readyState');
      return ready === 'complete';
    }, 15000);
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || 'Eval exception');
    }
    return res.result?.value;
  }

  async waitFor(fn, timeoutMs = 15000, intervalMs = 120) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await fn()) return;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for browser condition`);
  }

  async waitForFirebaseReady(timeoutMs = 15000) {
    await this.waitFor(async () => {
      return await this.eval('Boolean(window.OBMS_AUTH && window.OBMS_AUTH.getFirebaseAuth())');
    }, timeoutMs);
  }

  async waitForUrl(fragment, timeoutMs = 15000) {
    await this.waitFor(async () => {
      const target = String(fragment || '').includes('?')
        ? await this.eval('window.location.href')
        : await this.eval('window.location.pathname');
      const ready = await this.eval('document.readyState');
      return String(target || '').includes(fragment) && ready === 'complete';
    }, timeoutMs);
  }

  async waitForText(selector, text, timeoutMs = 15000) {
    await this.waitFor(async () => {
      const content = await this.eval(`document.querySelector(${JSON.stringify(selector)})?.innerText || ''`);
      return String(content).includes(text);
    }, timeoutMs);
  }

  async setValue(selector, val) {
    await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Missing element: ' + ${JSON.stringify(selector)});
      el.value = ${JSON.stringify(val)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  }

  async click(selector) {
    await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Missing clickable element: ' + ${JSON.stringify(selector)});
      el.click();
    })()`);
  }

  close() {
    try {
      this.ws.close();
    } catch (_) {}
  }
}

describe('OBMS Firebase-Enabled Browser E2E Suite (Auth & Firestore Emulators)', () => {
  let apiServer;
  let feServer;
  let apiPort;
  let fePort;
  let edgeProc;
  let userDataDir;
  let browser;

  before(async () => {
    assert.strictEqual(getDatabaseMode(), 'emulator');
    assert.ok(fs.existsSync(EDGE_PATH), `Microsoft Edge binary not found at ${EDGE_PATH}`);

    apiServer = http.createServer(app);
    await new Promise((r) => apiServer.listen(0, '127.0.0.1', r));
    apiPort = apiServer.address().port;

    feServer = createStaticFrontendServer();
    await new Promise((r) => feServer.listen(0, '127.0.0.1', r));
    fePort = feServer.address().port;

    const cdpPort = await getFreePort();
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'obms-fb-edge-e2e-'));

    edgeProc = spawn(
      EDGE_PATH,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${userDataDir}`,
        'about:blank'
      ],
      { stdio: 'ignore' }
    );

    let wsUrl = null;
    for (let i = 0; i < 40; i++) {
      try {
        const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const page = targets.find((t) => t.type === 'page');
        if (page?.webSocketDebuggerUrl) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch (_) {}
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(wsUrl, 'Failed to connect to headless Edge DevTools target');

    browser = new CDPBrowser(wsUrl);
    await browser.connect();
    await browser.addInitScript(`window.OBMS_API_BASE_URL = "http://127.0.0.1:${apiPort}/api";`);
  });

  after(async () => {
    browser?.close();
    if (edgeProc && !edgeProc.killed) edgeProc.kill('SIGKILL');
    if (apiServer) {
      apiServer.closeAllConnections?.();
      await new Promise((r) => apiServer.close(r));
    }
    if (feServer) {
      feServer.closeAllConnections?.();
      await new Promise((r) => feServer.close(r));
    }
    if (userDataDir) {
      await new Promise((r) => setTimeout(r, 400));
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (_) {}
    }
  });

  test('Admin signs in via Firebase Auth on login.html, syncs ADMIN profile, reloads session, logs out (revoked)', async () => {
    const adminEmail = `fb.e2e.admin.${Date.now()}@obms.test`;
    const adminPass = 'AdminPass@123!';
    const fbAdmin = await auth.createUser({
      email: adminEmail,
      password: adminPass,
      displayName: 'FB E2E Admin',
      emailVerified: true,
      disabled: false
    });
    await auth.setCustomUserClaims(fbAdmin.uid, { role: 'ADMIN', bloodBankId: null });
    await db.collection('users').doc(fbAdmin.uid).set({
      userId: fbAdmin.uid,
      firebaseUid: fbAdmin.uid,
      name: 'FB E2E Admin',
      email: adminEmail,
      phone: '9800000999',
      role: 'ADMIN',
      bloodBankId: null,
      isActive: true,
      isVerified: false,
      tokenVersion: 0,
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });

    browser.apiRequests = [];
    browser.exceptions = [];
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html`);
    await browser.waitForFirebaseReady();

    await browser.setValue('#loginEmail', adminEmail);
    await browser.setValue('#loginPassword', adminPass);
    await browser.click('#loginSubmitBtn');

    await browser.waitForUrl('admin.html');
    await browser.click('[data-admin-view-target="profile"]');
    await browser.waitForText('#adminSystemHealthBadge', 'Firebase Auth');
    await browser.click('[data-admin-view-target="overview"]');

    // Verify POST /api/auth/login was NEVER called
    assert.strictEqual(
      browser.apiRequests.some((r) => r.method === 'POST' && r.url.includes('/auth/login')),
      false,
      'POST /api/auth/login must NEVER be called when Firebase Auth is enabled'
    );
    assert.strictEqual(
      browser.apiRequests.some((r) => r.method === 'POST' && r.url.includes('/auth/firebase-sync')),
      true,
      'POST /api/auth/firebase-sync must be called on login'
    );

    // Reload protected dashboard to verify session restoration & token refresh
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitForUrl('admin.html');
    await browser.click('[data-admin-view-target="profile"]');
    await browser.waitForText('#adminSystemHealthBadge', 'Firebase Auth');

    const storedUser = await db.collection('users').doc(fbAdmin.uid).get();
    assert.strictEqual(storedUser.data().isVerified, true);

    // Logout via permanent footer button -> confirmation modal -> POST /api/auth/logout -> redirects to login.html & clears session
    await browser.click('#sidebarFooterLogoutBtn');
    await browser.click('#confirmAdminLogoutBtn');
    await browser.waitForUrl('login.html');
    const tokenAfterLogout = await browser.eval('localStorage.getItem("obms_token")');
    assert.strictEqual(tokenAfterLogout, null);
    assert.strictEqual(browser.exceptions.length, 0);
  });

  test('Public member registers via unified register.html in Firebase Auth, verifies email + resend, and logs into dashboard.html', async () => {
    const memberEmail = `fb.e2e.member.${Date.now()}@obms.test`;
    const memberPass = 'MemberPass@123!';

    browser.apiRequests = [];
    browser.exceptions = [];
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/register.html`);
    await browser.waitForFirebaseReady();

    assert.strictEqual(
      await browser.eval('Boolean(document.querySelector("input[name=role]"))'),
      false,
      'Unified register page must not ask for permanent Donor vs Recipient role'
    );

    await browser.setValue('#regFullName', 'E2E Firebase Member');
    await browser.setValue('#regEmail', memberEmail);
    await browser.setValue('#regPhone', '+91 9811122233');
    await browser.setValue('#regCity', 'Pune');
    await browser.setValue('#regPassword', memberPass);
    await browser.setValue('#regConfirmPassword', memberPass);
    await browser.eval('document.getElementById("termsConsent").checked = true;');
    await browser.click('#registerSubmitBtn');

    await browser.waitForUrl('verify-email.html');
    await browser.waitForText('#verifyOtpPageTitle', 'Verify Your Email');

    assert.strictEqual(
      browser.apiRequests.some((r) => r.method === 'POST' && r.url.includes('/auth/register')),
      false,
      'POST /api/auth/register must NEVER be called when Firebase Auth is enabled'
    );

    // Navigate to login.html BEFORE verifying email -> blocked with Resend Verification action
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html`);
    await browser.waitForFirebaseReady();
    await browser.setValue('#loginEmail', memberEmail);
    await browser.setValue('#loginPassword', memberPass);
    await browser.click('#loginSubmitBtn');
    await browser.waitForText('#loginAlertMsg', 'not been verified');

    const resendVisible = await browser.eval(
      'getComputedStyle(document.getElementById("resendVerificationWrap")).display !== "none"'
    );
    assert.strictEqual(resendVisible, true);

    await browser.click('#resendVerificationBtn');
    await browser.waitForText('#loginAlertMsg', 'Verification email sent');

    // Apply genuine Firebase Auth Emulator verification code from OOB log
    await applyEmulatorOobVerification(memberEmail);

    // Now login succeeds and redirects to unified dashboard.html
    await browser.click('#loginSubmitBtn');
    await browser.waitForUrl('dashboard.html');
    await browser.waitForText('#dashWelcomeName', 'E2E');
    assert.strictEqual(
      await browser.eval('Boolean(document.getElementById("topbarDonateBtn")) && Boolean(document.getElementById("topbarRequestBtn")) && document.querySelectorAll("#dashWelcomeCard a").length === 0'),
      true,
      'Unified Dashboard must show Donate & Request CTAs in topbar without duplicating inside welcome card'
    );
    assert.strictEqual(browser.exceptions.length, 0);

    // Clean logout via shared #obmsSignOutModal before next test
    await browser.click('[data-obms-signout="true"]');
    await browser.click('#confirmObmsSignOutBtn');
    await browser.waitForUrl('login.html');
  });

  test('Public member preserves blood-request returnUrl intent, tests forgot-password via Firebase Auth, and completes request access', async () => {
    const reqEmail = `fb.e2e.req.${Date.now()}@obms.test`;
    const reqPass = 'ReqPass@123!';

    browser.apiRequests = [];
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/register.html?returnUrl=${encodeURIComponent('/pages/blood-request.html')}`);
    await browser.waitForFirebaseReady();

    await browser.setValue('#regFullName', 'E2E Firebase Intent User');
    await browser.setValue('#regEmail', reqEmail);
    await browser.setValue('#regPhone', '+91 9822233344');
    await browser.setValue('#regCity', 'Mumbai');
    await browser.setValue('#regPassword', reqPass);
    await browser.setValue('#regConfirmPassword', reqPass);
    await browser.eval('document.getElementById("termsConsent").checked = true;');
    await browser.click('#registerSubmitBtn');
    await browser.waitForUrl('verify-email.html');

    // Test Forgot Password via Firebase SDK
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/forgot-password.html`);
    await browser.waitForFirebaseReady();
    await browser.setValue('#resetEmail', reqEmail);
    await browser.click('#resetSubmitBtn');
    await browser.waitForText('#forgotAlertMsg', 'password reset email has been sent');
    assert.strictEqual(
      browser.apiRequests.some((r) => r.method === 'POST' && r.url.includes('/auth/forgot-password')),
      false
    );

    const oobCodes = await getEmulatorOobCodes();
    assert.ok(
      oobCodes.some((c) => c.email === reqEmail && c.requestType === 'PASSWORD_RESET'),
      'Expected PASSWORD_RESET OOB code in Firebase Auth Emulator'
    );

    await applyEmulatorOobVerification(reqEmail);

    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html?returnUrl=${encodeURIComponent('/pages/blood-request.html')}`);
    await browser.waitForFirebaseReady();
    await browser.setValue('#loginEmail', reqEmail);
    await browser.setValue('#loginPassword', reqPass);
    await browser.click('#loginSubmitBtn');
    await browser.waitForUrl('blood-request.html');

    assert.strictEqual(
      browser.apiRequests.some((r) => r.method === 'POST' && r.url.includes('/auth/login')),
      false
    );

    await browser.click('[data-obms-signout="true"]');
    await browser.click('#confirmObmsSignOutBtn');
    await browser.waitForUrl('login.html');
  });

  test('Firebase initialization failure fails closed and NEVER falls back to legacy POST /api/auth/login', async () => {
    browser.apiRequests = [];
    const { identifier } = await browser.addInitScript(`
      const origFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const u = typeof input === 'string' ? input : (input && input.url) || '';
        if (u.includes('/api/auth/config')) {
          return Promise.resolve(new Response(JSON.stringify({ success: false, message: 'Auth config unavailable' }), { status: 503, headers: { 'Content-Type': 'application/json' } }));
        }
        return origFetch(input, init);
      };
    `);

    try {
      await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html`);
      await browser.waitForText('#loginAlertMsg', 'Auth config unavailable');

      const retryVisible = await browser.eval(
        '!document.getElementById("retryAuthInitBtn").classList.contains("d-none")'
      );
      assert.strictEqual(retryVisible, true);

      await browser.setValue('#loginEmail', 'failclosed@obms.test');
      await browser.setValue('#loginPassword', 'Password@123');
      await browser.click('#loginSubmitBtn');
      await browser.waitForText('#loginAlertMsg', 'Auth config unavailable');

      assert.strictEqual(
        browser.apiRequests.some((r) => r.method === 'POST' && r.url.includes('/auth/login')),
        false,
        'Legacy POST /api/auth/login must NEVER be called when /api/auth/config fails'
      );
    } finally {
      await browser.removeInitScript(identifier);
    }
  });

  test('Admin dashboard layout stays bounded, switches all 10 sidebar views, handles empty/populated data, responsive widths, and holds bottom scroll for 62s without upward jumps', { timeout: 150000 }, async () => {
    const adminEmail = `fb.e2e.layout.admin.${Date.now()}@obms.test`;
    const adminPass = 'AdminPass@123!';
    const fbAdmin = await auth.createUser({
      email: adminEmail,
      password: adminPass,
      displayName: 'Layout Audit Admin',
      emailVerified: true,
      disabled: false
    });
    await auth.setCustomUserClaims(fbAdmin.uid, { role: 'ADMIN', bloodBankId: null });
    await db.collection('users').doc(fbAdmin.uid).set({
      userId: fbAdmin.uid,
      firebaseUid: fbAdmin.uid,
      name: 'Layout Audit Admin',
      email: adminEmail,
      phone: '9800000777',
      role: 'ADMIN',
      bloodBankId: null,
      isActive: true,
      isVerified: true,
      tokenVersion: 0,
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });

    browser.exceptions = [];
    browser.consoleErrors = [];

    // 1. Clear emulator operational collections so EMPTY dataset compact state is deterministic
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    for (const colName of ['bloodInventory', 'bloodBanks', 'bloodRequests', 'donations', 'appointments', 'auditLogs']) {
      const snap = await db.collection(colName).get();
      if (!snap.empty) {
        const batch = db.batch();
        snap.docs.forEach((docSnap) => batch.delete(docSnap.ref));
        await batch.commit();
      }
    }

    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html`);
    await browser.waitForFirebaseReady();
    await browser.setValue('#loginEmail', adminEmail);
    await browser.setValue('#loginPassword', adminPass);
    await browser.click('#loginSubmitBtn');
    await browser.waitForUrl('admin.html');
    await browser.waitForText('#adminWelcomeName', 'Layout Audit Admin');
    await browser.click('[data-admin-view-target="profile"]');
    await browser.waitForText('#adminSystemHealthBadge', 'Firebase Auth');
    await browser.click('[data-admin-view-target="overview"]');
    await browser.waitFor(async () => {
      return await browser.eval(`!document.getElementById('inventoryChartEmpty').classList.contains('d-none')`);
    });

    const emptyDims = await browser.eval(`JSON.stringify({
      scrollHeight: document.documentElement.scrollHeight,
      emptyVisible: !document.getElementById('inventoryChartEmpty').classList.contains('d-none'),
      wrapperHidden: document.getElementById('inventoryChartWrapper').classList.contains('d-none'),
      zeroGroupsCount: document.querySelectorAll('#inventoryZeroGroupGrid .zero-stock-group-pill').length
    })`);
    const parsedEmpty = JSON.parse(emptyDims);
    assert.strictEqual(parsedEmpty.emptyVisible, true);
    assert.strictEqual(parsedEmpty.wrapperHidden, true);
    assert.strictEqual(parsedEmpty.zeroGroupsCount, 8);
    assert.ok(parsedEmpty.scrollHeight < 2200, `Empty admin overview too tall: ${parsedEmpty.scrollHeight}`);

    // 2. Seed synthetic dataset (TEST_BANK_001 + verified bank + cleared stock + active & expired quarantine + request + appointment + audit log)
    const exp = admin.firestore.Timestamp.fromDate(new Date(Date.now() + 20 * 86400000));
    const pastExp = admin.firestore.Timestamp.fromDate(new Date(Date.now() - 4 * 86400000));
    await db.collection('bloodBanks').doc('TEST_BANK_001').set({
      id: 'TEST_BANK_001', name: 'Test Seed Blood Bank', city: 'Pune', contactNumber: '9800000000',
      isVerified: false, isActive: true, operatingStatus: 'OPEN', createdAt: admin.firestore.Timestamp.now(), updatedAt: admin.firestore.Timestamp.now()
    });
    await db.collection('bloodBanks').doc('emu_verified_bank').set({
      id: 'emu_verified_bank', name: 'Metro Verified Bank', city: 'Pune', contactNumber: '9800000123',
      isVerified: true, isActive: true, operatingStatus: 'OPEN', createdAt: admin.firestore.Timestamp.now(), updatedAt: admin.firestore.Timestamp.now()
    });
    await db.collection('bloodInventory').doc('emu_cleared_1').set({
      inventoryId: 'emu_cleared_1', bloodBankId: 'emu_verified_bank', bloodGroup: 'O+', componentType: 'Whole Blood',
      quantity: 18, status: 'AVAILABLE', screeningStatus: 'CLEARED', expiryDate: exp, createdAt: admin.firestore.Timestamp.now(), updatedAt: admin.firestore.Timestamp.now()
    });
    await db.collection('bloodInventory').doc('emu_quar_1').set({
      inventoryId: 'emu_quar_1', bloodBankId: 'emu_verified_bank', bloodGroup: 'AB-', componentType: 'Plasma',
      quantity: 6, status: 'QUARANTINE', screeningStatus: 'PENDING_SCREENING', expiryDate: exp, createdAt: admin.firestore.Timestamp.now(), updatedAt: admin.firestore.Timestamp.now()
    });
    await db.collection('bloodInventory').doc('emu_exp_quar_1').set({
      inventoryId: 'emu_exp_quar_1', bloodBankId: 'TEST_BANK_001', bloodGroup: 'B+', componentType: 'Whole Blood',
      quantity: 1, status: 'QUARANTINE', screeningStatus: 'PENDING_SCREENING', expiryDate: pastExp, createdAt: admin.firestore.Timestamp.now(), updatedAt: admin.firestore.Timestamp.now()
    });
    await db.collection('bloodRequests').doc('emu_req_1').set({
      requestId: 'emu_req_1', requesterId: fbAdmin.uid, patientName: 'Layout Patient', hospital: 'Metro General',
      bloodGroup: 'O+', componentType: 'Whole Blood', unitsRequired: 2, requestStatus: 'PENDING', urgency: 'HIGH',
      createdAt: admin.firestore.Timestamp.now(), updatedAt: admin.firestore.Timestamp.now()
    });
    await db.collection('bloodRequests').doc('emu_req_unavail').set({
      requestId: 'emu_req_unavail', requesterId: fbAdmin.uid, patientName: 'No Stock Patient', hospital: 'City Care',
      bloodGroup: 'AB+', componentType: 'Whole Blood', unitsRequired: 4, requestStatus: 'PENDING', urgency: 'NORMAL',
      createdAt: admin.firestore.Timestamp.now(), updatedAt: admin.firestore.Timestamp.now()
    });
    await db.collection('appointments').doc('emu_appt_1').set({
      appointmentId: 'emu_appt_1', donorId: fbAdmin.uid, bloodBankId: 'emu_verified_bank',
      appointmentDate: '2026-12-20', appointmentTime: '10:00', appointmentStatus: 'SCHEDULED', status: 'SCHEDULED', createdAt: admin.firestore.Timestamp.now(), updatedAt: admin.firestore.Timestamp.now()
    });
    await db.collection('appointments').doc('emu_appt_past').set({
      appointmentId: 'emu_appt_past', donorId: fbAdmin.uid, bloodBankId: 'emu_verified_bank',
      appointmentDate: '2020-02-10', appointmentTime: '09:30', appointmentStatus: 'SCHEDULED', status: 'SCHEDULED', createdAt: admin.firestore.Timestamp.now(), updatedAt: admin.firestore.Timestamp.now()
    });
    await db.collection('donations').doc('emu_don_past').set({
      appointmentId: null,
      donationId: 'emu_don_past', donorId: fbAdmin.uid, bloodBankId: 'emu_verified_bank',
      bloodGroup: 'O+', componentType: 'Whole Blood', unitsDonated: 1,
      donationDate: '2020-02-10', donationStatus: 'SCHEDULED', status: 'SCHEDULED', createdAt: admin.firestore.Timestamp.now(), updatedAt: admin.firestore.Timestamp.now()
    });
    await db.collection('auditLogs').doc('emu_audit_1').set({
      logId: 'emu_audit_1', userId: fbAdmin.uid, action: 'PROVISION_ADMIN_FIREBASE', entity: 'users', entityId: fbAdmin.uid,
      metadata: { source: 'emulator-seed', updatedField: 'role', password: 'secret_should_be_redacted' },
      timestamp: admin.firestore.Timestamp.now(), createdAt: admin.firestore.Timestamp.now()
    });

    await browser.click('#adminRefreshBtn');
    await browser.waitFor(async () => {
      return await browser.eval(`!document.getElementById('inventoryChartWrapper').classList.contains('d-none')`);
    });
    await browser.waitForText('#adminQuarantineSummary', 'Expired Quarantined');
    await browser.waitForText('#adminOverviewActivityTable', 'Administrator account created');

    const metricConsistency = JSON.parse(await browser.eval(`JSON.stringify({
      kpiQuarantineText: document.getElementById('adminQuarantinedUnits')?.innerText || '',
      summaryText: document.getElementById('adminQuarantineSummary')?.innerText || '',
      activityText: document.getElementById('adminOverviewActivityTable')?.innerText || ''
    })`));
    assert.ok(metricConsistency.kpiQuarantineText.includes('6 units'), `Expected active KPI quarantine '6 units', got '${metricConsistency.kpiQuarantineText}'`);
    assert.ok(metricConsistency.summaryText.includes('1 batch') && metricConsistency.summaryText.includes('6 units'), `Summary missing active quarantine match: ${metricConsistency.summaryText}`);
    assert.ok(metricConsistency.summaryText.includes('1 unit'), `Summary missing singular '1 unit' for expired quarantine: ${metricConsistency.summaryText}`);
    assert.ok(metricConsistency.activityText.includes('UTC'), `Expected resolved UTC timestamp in overview activity, got: ${metricConsistency.activityText}`);

    // Verify bounded chart dimensions, request panel decoupling, and no height growth across refreshes
    const dim1 = JSON.parse(await browser.eval(`JSON.stringify({
      scrollHeight: document.documentElement.scrollHeight,
      chartHeight: document.getElementById('inventoryChart')?.getBoundingClientRect().height || 0,
      wrapperHeight: document.getElementById('inventoryChartWrapper')?.getBoundingClientRect().height || 0,
      requestsCardHeight: document.getElementById('adminOverviewRequestsTable')?.closest('.dashboard-panel')?.getBoundingClientRect().height || 0
    })`));
    assert.ok(dim1.wrapperHeight >= 200 && dim1.wrapperHeight <= 300, `Chart wrapper height out of bounds: ${dim1.wrapperHeight}`);
    assert.ok(dim1.chartHeight >= 200 && dim1.chartHeight <= 300, `Chart canvas height out of bounds: ${dim1.chartHeight}`);
    assert.ok(dim1.requestsCardHeight < 360, `Overview request card should not stretch excessively: ${dim1.requestsCardHeight}`);
    assert.ok(dim1.scrollHeight < 2200, `Overview scrollHeight excessive: ${dim1.scrollHeight}`);

    // Trigger manual refresh & verify height & chart count stability
    await browser.click('#adminRefreshBtn');
    await new Promise((r) => setTimeout(r, 800));
    const dim2 = JSON.parse(await browser.eval(`JSON.stringify({
      scrollHeight: document.documentElement.scrollHeight,
      chartHeight: document.getElementById('inventoryChart')?.getBoundingClientRect().height || 0
    })`));
    assert.ok(Math.abs(dim2.scrollHeight - dim1.scrollHeight) <= 10, `ScrollHeight drifted after refresh: ${dim1.scrollHeight} -> ${dim2.scrollHeight}`);
    assert.ok(Math.abs(dim2.chartHeight - dim1.chartHeight) <= 5, `Chart height drifted: ${dim1.chartHeight} -> ${dim2.chartHeight}`);

    // 3. 62-second bottom scroll stability test (spans 3x 20s automatic background refreshes!)
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 680, deviceScaleFactor: 1, mobile: false });
    await browser.eval(`window.scrollTo(0, document.documentElement.scrollHeight);`);
    await new Promise((r) => setTimeout(r, 200));
    const initialBottomY = await browser.eval(`window.scrollY`);
    assert.ok(initialBottomY > 50, `Expected scrollable overview content, scrollY=${initialBottomY}`);

    const scrollSamples = [];
    for (let s = 0; s < 12; s++) {
      await new Promise((r) => setTimeout(r, 5200));
      const snap = JSON.parse(await browser.eval(`JSON.stringify({
        y: window.scrollY,
        maxY: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
        activeTag: document.activeElement?.tagName || '',
        chartHeight: document.getElementById('inventoryChart')?.getBoundingClientRect().height || 0
      })`));
      scrollSamples.push(snap);
      assert.ok(Math.abs(snap.y - initialBottomY) <= 5, `Unexpected scroll jump at sample ${s}: initial=${initialBottomY}, current=${snap.y}`);
      assert.ok(snap.chartHeight >= 200 && snap.chartHeight <= 300, `Chart grew during auto-refresh: ${snap.chartHeight}`);
      assert.notStrictEqual(snap.activeTag, 'INPUT', 'Unexpected focus steal during background refresh');
    }

    // 4. Test "View All Requests" button & ALL 10 sidebar views + raw identifier preservation in Audit Logs view
    await browser.click('#overviewViewAllRequestsBtn');
    await browser.waitForText('#adminRequestsTable', 'Metro General');

    const sidebarViews = ['users', 'banks', 'organizations', 'org-operations', 'inventory', 'requests', 'donations', 'appointments', 'audit-logs', 'notifications', 'profile', 'overview'];
    for (const v of sidebarViews) {
      await browser.click(`[data-admin-view-target="${v}"]`);
      const visible = await browser.eval(`!document.querySelector('[data-admin-view="${v}"]').classList.contains('d-none')`);
      assert.strictEqual(visible, true, `Sidebar click failed to reveal view ${v}`);
    }
    const adminSidebarFit = await browser.eval(`(() => {
      const el = document.querySelector('.dashboard-sidebar .sidebar-content');
      return el ? (el.scrollHeight <= el.clientHeight + 2) : true;
    })()`);
    assert.strictEqual(adminSidebarFit, true, 'Admin sidebar should fit compactly without scrolling on laptop viewport');

    // Users governance checks: Email Verified distinct badge + self-Suspend replaced with explicit visible explanation
    await browser.click('[data-admin-view-target="users"]');
    await browser.waitForText('#adminUsersTable', 'Email Verified');
    const selfSuspendGuarded = await browser.eval(`(() => {
      const rows = Array.from(document.querySelectorAll('#adminUsersTable tr'));
      const selfRow = rows.find((r) => r.innerText.includes('You'));
      const suspendBtn = selfRow ? Array.from(selfRow.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Suspend') : null;
      return !suspendBtn && Boolean(selfRow && /Current session/i.test(selfRow.innerText));
    })()`);
    assert.strictEqual(selfSuspendGuarded, true, 'Logged-in admin row must explain current session restriction instead of rendering an actionable or confusing Suspend button');

    // Audit logs checks: non-wrapping UTC time, raw action ID, structured modal details with redacted sensitive key, accurate wording
    await browser.click('[data-admin-view-target="audit-logs"]');
    await browser.waitForText('#adminAuditLogsTable', 'PROVISION_ADMIN_FIREBASE');
    await browser.eval(`(() => {
      const rows = Array.from(document.querySelectorAll('#adminAuditLogsTable tr'));
      const targetRow = rows.find((r) => r.innerText.includes('PROVISION_ADMIN_FIREBASE'));
      targetRow?.querySelector('button')?.click();
    })()`);
    await browser.waitFor(async () => await browser.eval(`document.getElementById('auditDetailModal')?.classList.contains('show') === true`));
    const auditChecks = JSON.parse(await browser.eval(`JSON.stringify({
      hasDetails: !!document.querySelector('#auditDetailModal .audit-modal-kv-table'),
      detailsText: document.getElementById('auditDetailModalBody')?.innerText || '',
      hasImmutableClaim: /\\bimmutable\\b/i.test(document.querySelector('[data-admin-view="audit-logs"]')?.innerText || '')
    })`));
    assert.strictEqual(auditChecks.hasDetails, true, 'Expected structured metadata details in Audit Detail Modal');
    assert.ok(auditChecks.detailsText.includes('[REDACTED]'), 'Sensitive metadata value must render as [REDACTED]');
    assert.ok(!auditChecks.detailsText.includes('secret_should_be_redacted'), 'Sensitive metadata value must be redacted');
    assert.strictEqual(auditChecks.hasImmutableClaim, false, 'Audit Logs UI must not overclaim absolute immutability');
    await browser.click('#auditDetailModal .modal-close-btn');

    // Blood Banks checks: Close Bank label + explicit Test record explanation (no confusing disabled Verify button)
    await browser.click('[data-admin-view-target="banks"]');
    await browser.waitForText('#adminBanksTable', 'TEST RECORD');
    const bankChecks = JSON.parse(await browser.eval(`JSON.stringify({
      text: document.getElementById('adminBanksTable')?.innerText || '',
      hasTestExplanation: (() => {
        const rows = Array.from(document.querySelectorAll('#adminBanksTable tr'));
        const testRow = rows.find((r) => r.innerText.includes('TEST_BANK_001') || r.innerText.includes('TEST RECORD'));
        const txt = testRow ? testRow.innerText : '';
        return /Test record/i.test(txt) && /cannot be verified/i.test(txt);
      })(),
      hasVerifyButtonOnTestRow: (() => {
        const rows = Array.from(document.querySelectorAll('#adminBanksTable tr'));
        const testRow = rows.find((r) => r.innerText.includes('TEST_BANK_001') || r.innerText.includes('TEST RECORD'));
        return Boolean(testRow && Array.from(testRow.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Verify'));
      })()
    })`));
    assert.ok(bankChecks.text.includes('Close Bank'), `Expected readable Close Bank action label, got: ${bankChecks.text}`);
    assert.strictEqual(bankChecks.hasTestExplanation, true, 'TEST_BANK_001 row must display clear visible Test record explanation');
    assert.strictEqual(bankChecks.hasVerifyButtonOnTestRow, false, 'TEST_BANK_001 row must not render a confusing disabled Verify button');

    // Inventory Monitoring checks at 1280x720 & 1366x768: readable labels + zero desktop horizontal scroll
    await browser.click('[data-admin-view-target="inventory"]');
    await browser.waitForText('#adminInventoryTable', 'ACTIVE QUARANTINE');
    await browser.waitForText('#adminInventoryTable', 'EXPIRED QUARANTINE');
    for (const laptopVp of [{ w: 1280, h: 720 }, { w: 1366, h: 768 }]) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width: laptopVp.w, height: laptopVp.h, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, 200));
      const invOverflow = JSON.parse(await browser.eval(`JSON.stringify({
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        tableOverflow: (() => {
          const el = document.querySelector('#adminInventoryTable .table-responsive');
          return el ? (el.scrollWidth - el.clientWidth) : 0;
        })()
      })`));
      assert.ok(invOverflow.docOverflow <= 2, `Inventory view document overflow at ${laptopVp.w}x${laptopVp.h}: ${invOverflow.docOverflow}`);
      assert.ok(invOverflow.tableOverflow <= 2, `Inventory table horizontal overflow at ${laptopVp.w}x${laptopVp.h}: ${invOverflow.tableOverflow}`);
    }

    // Blood Requests checks: clear visible Insufficient eligible stock notice for AB+ request, active Approve for O+ request
    await browser.click('[data-admin-view-target="requests"]');
    await browser.waitForText('#adminRequestsTable', 'Insufficient eligible stock');
    await browser.waitForText('#adminRequestsTable', 'Approve');
    const reqBtnsOk = await browser.eval(`(() => {
      const rows = Array.from(document.querySelectorAll('#adminRequestsTable tr'));
      const noStockRow = rows.find((r) => r.innerText.includes('City Care'));
      const okRow = rows.find((r) => r.innerText.includes('Metro General'));
      const hasStockNote = Boolean(noStockRow && /Insufficient eligible stock/i.test(noStockRow.innerText) && noStockRow.innerText.includes('Details & Respond'));
      const hasFakeApproveOnNoStock = Boolean(noStockRow && Array.from(noStockRow.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Approve'));
      const enBtn = Array.from(okRow?.querySelectorAll('button') || []).find((b) => b.textContent.trim() === 'Approve');
      return hasStockNote && !hasFakeApproveOnNoStock && !!enBtn && !enBtn.disabled;
    })()`);
    assert.strictEqual(reqBtnsOk, true, 'Expected clear Insufficient eligible stock explanation on unstocked request and enabled Approve on O+ request');

    // Donations & Appointments OVERDUE checks + Reschedule action replaces disabled Confirm on past appointment
    await browser.click('[data-admin-view-target="donations"]');
    await browser.waitForText('#adminDonationsTable', 'OVERDUE');
    await browser.click('[data-admin-view-target="appointments"]');
    await browser.waitForText('#adminAppointmentsTable', 'SCHEDULED');
    await browser.waitForText('#adminAppointmentsTable', 'OVERDUE');
    const pastApptActionCheck = JSON.parse(await browser.eval(`JSON.stringify((() => {
      const rows = Array.from(document.querySelectorAll('#adminAppointmentsTable tr'));
      const pastRow = rows.find((r) => r.innerText.includes('2020-02-10') || r.innerText.includes('OVERDUE'));
      const confirmBtn = Array.from(pastRow?.querySelectorAll('button') || []).find((b) => b.textContent.trim() === 'Confirm');
      const reschedBtn = Array.from(pastRow?.querySelectorAll('button') || []).find((b) => b.textContent.trim() === 'Reschedule');
      return {
        hasConfirmBtn: Boolean(confirmBtn),
        hasReschedBtn: Boolean(reschedBtn && !reschedBtn.disabled),
        hasExpiredNote: Boolean(pastRow && /Expired slot/i.test(pastRow.innerText))
      };
    })())`));
    assert.strictEqual(pastApptActionCheck.hasConfirmBtn, false, 'Past OVERDUE appointment must not display a confusing disabled Confirm button');
    assert.strictEqual(pastApptActionCheck.hasReschedBtn, true, 'Past OVERDUE appointment must display a clearly visible Reschedule button');
    assert.strictEqual(pastApptActionCheck.hasExpiredNote, true, 'Past OVERDUE appointment must show readable expired-slot guidance');

    // 5. Verify responsive widths across laptop (1280x720, 1366x768), desktop (1440x900, 1920x1080), tablet (768x1024), mobile (390x844)
    await browser.click('[data-admin-view-target="overview"]');
    const matrix = [
      { w: 390, h: 844, mobile: true, desktop: false },
      { w: 768, h: 1024, mobile: false, desktop: false },
      { w: 1280, h: 720, mobile: false, desktop: true },
      { w: 1366, h: 768, mobile: false, desktop: true },
      { w: 1440, h: 900, mobile: false, desktop: true },
      { w: 1920, h: 1080, mobile: false, desktop: true }
    ];
    for (const vp of matrix) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: 1, mobile: vp.mobile });
      await new Promise((r) => setTimeout(r, 250));
      const ov = JSON.parse(await browser.eval(`JSON.stringify({
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
        ch: document.getElementById('inventoryChartWrapper')?.getBoundingClientRect().height || 0,
        sidebarW: document.querySelector('.dashboard-sidebar')?.getBoundingClientRect().width || 0,
        topbarH: document.querySelector('.dashboard-topbar')?.getBoundingClientRect().height || 0,
        reqTableOverflow: (() => {
          const el = document.querySelector('#adminOverviewRequestsTable .table-responsive');
          return el ? (el.scrollWidth - el.clientWidth) : 0;
        })(),
        actTableOverflow: (() => {
          const el = document.querySelector('#adminOverviewActivityTable .table-responsive');
          return el ? (el.scrollWidth - el.clientWidth) : 0;
        })()
      })`));
      assert.ok(ov.sw <= ov.cw + 2, `Horizontal overflow at ${vp.w}x${vp.h}: scrollWidth=${ov.sw} > clientWidth=${ov.cw}`);
      assert.ok(ov.ch >= 200 && ov.ch <= 300, `Chart height out of bounds at ${vp.w}x${vp.h}: ${ov.ch}`);
      if (vp.desktop) {
        assert.ok(ov.sidebarW >= 220 && ov.sidebarW <= 240, `Sidebar width outside 220-240px target at ${vp.w}x${vp.h}: ${ov.sidebarW}`);
        assert.ok(ov.topbarH <= 76, `Topbar wrapped taller than single row at ${vp.w}x${vp.h}: ${ov.topbarH}`);
        assert.ok(ov.reqTableOverflow <= 2, `Requests overview table overflowed internally at ${vp.w}x${vp.h}: ${ov.reqTableOverflow}px`);
        assert.ok(ov.actTableOverflow <= 2, `Activity overview table overflowed internally at ${vp.w}x${vp.h}: ${ov.actTableOverflow}px`);
      }
    }
    await browser.send('Emulation.clearDeviceMetricsOverride');

    assert.strictEqual(browser.exceptions.length, 0);
    assert.strictEqual(browser.consoleErrors.length, 0, `Browser console errors: ${browser.consoleErrors.join('; ')}`);

    // Verify no duplicate Appointments button inside Quick Actions panel header
    const quickHeaderApptBtns = await browser.eval(`document.querySelectorAll('.quick-actions-grid').length > 0 && Array.from(document.querySelectorAll('.quick-actions-grid')[0].closest('.dashboard-panel').querySelectorAll('.panel-header button')).length`);
    assert.strictEqual(quickHeaderApptBtns, 0);

    // 6. Verify shared directory pages (inventory.html & blood-banks.html) unified compact shell, role-scoped sidebar, & test facility exclusion
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/inventory.html`);
    await browser.waitForText('#inventoryTableContainer', 'Metro Verified Bank');
    const invDirectoryCheck = JSON.parse(await browser.eval(`(() => {
      const adminLink = document.querySelector('.dashboard-sidebar .sidebar-link[href*="admin.html"]');
      const donorLink = document.querySelector('.dashboard-sidebar .sidebar-link[href*="donor.html"]');
      const footerLogout = document.querySelector('.dashboard-sidebar .sidebar-footer-logout');
      const isVisible = (el) => !!el && getComputedStyle(el).display !== 'none' && (!el.closest('li') || getComputedStyle(el.closest('li')).display !== 'none');
      return JSON.stringify({
        hasTestBank: document.body.innerText.includes('Test Seed Blood Bank') || document.body.innerText.includes('TEST_BANK_001'),
        placeholder: document.getElementById('inventorySearch')?.getAttribute('placeholder') || '',
        sidebarW: document.querySelector('.dashboard-sidebar')?.getBoundingClientRect().width || 0,
        hasVisibleAdminLink: isVisible(adminLink),
        hidesDonorLinkForAdmin: donorLink ? donorLink.closest('li')?.style.display === 'none' : false,
        hasVisibleFooterLogout: !!footerLogout && !footerLogout.classList.contains('d-none') && getComputedStyle(footerLogout).display !== 'none'
      });
    })()`));
    assert.strictEqual(invDirectoryCheck.hasTestBank, false, 'inventory.html must exclude TEST_BANK_001');
    assert.strictEqual(invDirectoryCheck.placeholder, 'Search group or bank...');
    assert.ok(invDirectoryCheck.sidebarW >= 220 && invDirectoryCheck.sidebarW <= 240, `Shared directory sidebar width mismatch: ${invDirectoryCheck.sidebarW}`);
    assert.strictEqual(invDirectoryCheck.hasVisibleAdminLink, true, 'Admin user should see visible Admin Console link in directory sidebar');
    assert.strictEqual(invDirectoryCheck.hidesDonorLinkForAdmin, true, 'Admin user should not see Donor Portal link in directory sidebar');
    assert.strictEqual(invDirectoryCheck.hasVisibleFooterLogout, true, 'Authenticated directory view must show sidebar footer Logout');

    await browser.navigate(`http://127.0.0.1:${fePort}/pages/blood-banks.html`);
    await browser.waitForText('#bloodBanksGrid', 'Metro Verified Bank');
    const banksDirectoryCheck = JSON.parse(await browser.eval(`JSON.stringify({
      hasTestBank: document.body.innerText.includes('Test Seed Blood Bank') || document.body.innerText.includes('TEST_BANK_001'),
      placeholder: document.getElementById('bankSearchInput')?.getAttribute('placeholder') || '',
      sidebarW: document.querySelector('.dashboard-sidebar')?.getBoundingClientRect().width || 0
    })`));
    assert.strictEqual(banksDirectoryCheck.hasTestBank, false, 'blood-banks.html must exclude TEST_BANK_001');
    assert.strictEqual(banksDirectoryCheck.placeholder, 'Search name or city...');
    assert.ok(banksDirectoryCheck.sidebarW >= 220 && banksDirectoryCheck.sidebarW <= 240);

    // Return to admin.html to complete Admin logout flow cleanly + inspect opaque modal styling
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/admin.html`);
    await browser.waitForText('#adminWelcomeName', 'Layout Audit Admin');
    await browser.click('#sidebarFooterLogoutBtn');
    await browser.waitFor(async () => await browser.eval(`document.getElementById('adminLogoutModal')?.classList.contains('show') === true`));
    const emuLogoutModal = JSON.parse(await browser.eval(`JSON.stringify({
      hdrBg: getComputedStyle(document.querySelector('#adminLogoutModal .obms-modal-header')).backgroundColor,
      bodyBg: getComputedStyle(document.querySelector('#adminLogoutModal .obms-modal-body')).backgroundColor,
      zIndex: Number(getComputedStyle(document.getElementById('adminLogoutModal')).zIndex || 0)
    })`));
    assert.strictEqual(emuLogoutModal.hdrBg, 'rgb(255, 255, 255)');
    assert.strictEqual(emuLogoutModal.bodyBg, 'rgb(255, 255, 255)');
    assert.ok(emuLogoutModal.zIndex >= 1090);
    await browser.click('#confirmAdminLogoutBtn');
    await browser.waitForUrl('login.html');

    // Guest check on blood-banks.html: footer logout hidden, login link visible
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/blood-banks.html`);
    await browser.waitForText('#bloodBanksGrid', 'Metro Verified Bank');
    const guestCheck = JSON.parse(await browser.eval(`(() => {
      const loginLink = document.querySelector('.dashboard-sidebar .sidebar-link[href*="login.html"]');
      const footerLogout = document.querySelector('.dashboard-sidebar .sidebar-footer-logout');
      return JSON.stringify({
        hasVisibleGuestLoginLink: !!loginLink && !loginLink.closest('li')?.classList.contains('d-none') && getComputedStyle(loginLink.closest('li')).display !== 'none',
        hasVisibleFooterLogout: !!footerLogout && !footerLogout.classList.contains('d-none') && getComputedStyle(footerLogout).display !== 'none'
      });
    })()`));
    assert.strictEqual(guestCheck.hasVisibleGuestLoginLink, true, 'Guest visitor should see Sign In in directory sidebar');
    assert.strictEqual(guestCheck.hasVisibleFooterLogout, false, 'Guest visitor should not see footer Logout');
    await browser.send('Emulation.clearDeviceMetricsOverride');
  });
});
