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

process.env.NODE_ENV = 'test';
process.env.DB_MODE = 'mock';
process.env.JWT_SECRET = 'e2e_browser_test_secret_key_for_obms_123456';

const app = require('../../src/app');
const { db, admin } = require('../../src/config/firebase');
const { createUserAccount } = require('../../src/services/authService');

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
    if (relPath === '/' || relPath === '') relPath = '/pages/index.html';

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
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(content);
    });
  });
}

class CDPBrowser {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.msgId = 0;
    this.pending = new Map();
    this.exceptions = [];
    this.dialogs = [];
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
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const det = msg.params?.exceptionDetails;
        this.exceptions.push(det?.exception?.description || det?.text || 'Runtime exception');
      } else if (msg.method === 'Page.javascriptDialogOpening') {
        this.dialogs.push(msg.params?.message || '');
        this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      }
    });
  }

  async connect() {
    await this.openPromise;
    await this.send('Page.enable');
    await this.send('Runtime.enable');
  }

  send(method, params = {}) {
    const id = ++this.msgId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async injectApiBase(apiUrl) {
    await this.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.OBMS_API_BASE_URL = ${JSON.stringify(apiUrl)};`
    });
  }

  async navigate(url) {
    await this.send('Page.navigate', { url });
    await this.waitFor(() => this.eval('document.readyState === "complete"'));
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed');
    }
    return res?.result?.value;
  }

  async waitFor(predicateFn, timeoutMs = 10000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const ok = await predicateFn();
      if (ok) return true;
      await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for browser condition`);
  }

  async waitForUrlIncludes(fragment, timeoutMs = 10000) {
    await this.waitFor(async () => {
      const state = await this.eval('JSON.stringify({ href: window.location.href, ready: document.readyState })');
      const parsed = JSON.parse(state || '{}');
      return String(parsed.href || '').includes(fragment) && parsed.ready === 'complete';
    }, timeoutMs);
  }

  async waitForText(selector, text, timeoutMs = 10000) {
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

describe('OBMS Browser E2E Suite (Edge Headless + Mock Backend)', () => {
  let apiServer;
  let feServer;
  let apiPort;
  let fePort;
  let edgeProc;
  let userDataDir;
  let browser;

  before(async () => {
    assert.ok(fs.existsSync(EDGE_PATH), `Microsoft Edge binary not found at ${EDGE_PATH}`);

    // Seed verified and unverified blood banks + initial inventory for public/staff tests
    await db.collection('bloodBanks').doc('e2e_bank_verified').set({
      id: 'e2e_bank_verified',
      name: 'E2E Verified Medical Bank',
      address: { street: '10 Health Ave', city: 'Pune', state: 'MH', pincode: '411001' },
      city: 'Pune',
      contactNumber: '9800000001',
      email: 'verified@bank.test',
      isVerified: true,
      isActive: true,
      operatingStatus: 'OPEN',
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });

    await db.collection('bloodBanks').doc('e2e_bank_unverified').set({
      id: 'e2e_bank_unverified',
      name: 'E2E Unverified Facility',
      address: { street: '20 Test Rd', city: 'Pune', state: 'MH', pincode: '411002' },
      city: 'Pune',
      contactNumber: '9800000002',
      isVerified: false,
      isActive: true,
      operatingStatus: 'OPEN',
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });

    const futureExp = admin.firestore.Timestamp.fromDate(new Date(Date.now() + 20 * 86400000));
    await db.collection('bloodInventory').doc('e2e_inv_avail').set({
      id: 'e2e_inv_avail',
      bloodBankId: 'e2e_bank_verified',
      bloodGroup: 'O+',
      componentType: 'Whole Blood',
      quantity: 5,
      status: 'AVAILABLE',
      screeningStatus: 'CLEARED',
      expiryDate: futureExp,
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });
    await db.collection('bloodInventory').doc('e2e_inv_quar').set({
      id: 'e2e_inv_quar',
      bloodBankId: 'e2e_bank_verified',
      bloodGroup: 'AB-',
      componentType: 'Plasma',
      quantity: 9,
      status: 'QUARANTINE',
      screeningStatus: 'PENDING_SCREENING',
      expiryDate: futureExp,
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });

    await createUserAccount({
      name: 'E2E Staff Member',
      email: 'staff.e2e@obms.test',
      phone: '9811111111',
      password: 'Password@123',
      role: 'STAFF',
      bloodBankId: 'e2e_bank_verified',
      isVerified: true,
      actorId: 'E2E_SEED'
    });

    await createUserAccount({
      name: 'E2E System Admin',
      email: 'admin.e2e@obms.test',
      phone: '9822222222',
      password: 'Password@123',
      role: 'ADMIN',
      isVerified: true,
      actorId: 'E2E_SEED'
    });

    apiServer = http.createServer(app);
    await new Promise((r) => apiServer.listen(0, '127.0.0.1', r));
    apiPort = apiServer.address().port;

    feServer = createStaticFrontendServer();
    await new Promise((r) => feServer.listen(0, '127.0.0.1', r));
    fePort = feServer.address().port;

    const cdpPort = await getFreePort();
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'obms-edge-e2e-'));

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
        const targetsRes = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
        const targets = await targetsRes.json();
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
    await browser.injectApiBase(`http://127.0.0.1:${apiPort}/api`);
  });

  after(async () => {
    browser?.close();
    if (edgeProc && !edgeProc.killed) {
      edgeProc.kill();
    }
    if (apiServer) await new Promise((r) => apiServer.close(r));
    if (feServer) await new Promise((r) => feServer.close(r));
    if (userDataDir) {
      await new Promise((r) => setTimeout(r, 400));
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (_) {}
    }
  });

  test('Public Landing, Blood Banks directory, and Public Inventory exclude fake stats and quarantined units', async () => {
    browser.exceptions = [];
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/index.html`);
    await browser.waitFor(async () => {
      const val = await browser.eval('document.getElementById("statBloodBanks")?.innerText || ""');
      return val && val !== '—';
    });

    const bodyText = await browser.eval('document.body.innerText');
    assert.strictEqual(bodyText.includes('128,450'), false);
    assert.strictEqual(bodyText.includes('412'), false);
    assert.strictEqual(browser.exceptions.length, 0);

    await browser.navigate(`http://127.0.0.1:${fePort}/pages/blood-banks.html`);
    await browser.waitForText('body', 'E2E Verified Medical Bank');
    await browser.waitForText('body', 'VERIFIED');
    assert.strictEqual(browser.exceptions.length, 0);

    await browser.navigate(`http://127.0.0.1:${fePort}/pages/inventory.html`);
    await browser.waitForText('body', 'E2E Verified Medical Bank');
    const invText = await browser.eval('document.body.innerText');
    assert.strictEqual(invText.includes('QUARANTINE'), false);
    assert.strictEqual(invText.includes('E2E Unverified Facility'), false);
    assert.strictEqual(browser.exceptions.length, 0);
  });

  test('Login removes quick-test-profile autofills & Donor registers, edits profile, books & cancels appointment', async () => {
    browser.exceptions = [];
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html`);
    const loginHtml = await browser.eval('document.body.innerText');
    assert.strictEqual(loginHtml.includes('TestPass@123'), false);
    assert.strictEqual(loginHtml.includes('Quick Test Profiles'), false);

    await browser.navigate(`http://127.0.0.1:${fePort}/pages/register.html`);
    await browser.setValue('#regFullName', 'E2E Donor User');
    await browser.setValue('#regEmail', 'donor.e2e@obms.test');
    await browser.setValue('#regPhone', '9833333333');
    await browser.setValue('#regDob', '1995-05-15');
    await browser.setValue('#regGender', 'MALE');
    await browser.eval(`document.querySelector('input[name="bloodGroup"][value="O+"]').checked = true;`);
    await browser.setValue('#regAddress', '123 Health Street');
    await browser.setValue('#regCity', 'Pune');
    await browser.setValue('#regState', 'Maharashtra');
    await browser.setValue('#regPincode', '411001');
    await browser.setValue('#regPassword', 'Password@123');
    await browser.setValue('#regConfirmPassword', 'Password@123');
    await browser.eval(`document.getElementById('termsConsent').checked = true;`);
    await browser.click('#registerSubmitBtn');

    await browser.waitForUrlIncludes('login.html');
    await browser.setValue('#loginEmail', 'donor.e2e@obms.test');
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');

    await browser.waitForUrlIncludes('donor.html');
    await browser.waitForText('#donorProfileName', 'E2E Donor User');

    // Edit donor profile via modal
    await browser.eval(`window.OBMS_UI.openModal('editDonorProfileModal')`);
    await browser.setValue('#editDonorWeight', '70');
    await browser.setValue('#editDonorCity', 'Mumbai');
    await browser.click('#saveDonorProfileBtn');
    await browser.waitForText('#donorProfileMeta', 'Mumbai');

    // Book donation appointment via modal
    const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];
    await browser.eval(`window.OBMS_UI.openModal('bookAppointmentModal')`);
    await browser.waitFor(async () => {
      const opts = await browser.eval('document.querySelectorAll("#apptModalBank option").length');
      return opts > 0;
    });
    await browser.setValue('#apptModalBank', 'e2e_bank_verified');
    await browser.setValue('#apptModalDate', tomorrow);
    await browser.setValue('#apptModalTime', '11:30');
    await browser.click('#apptModalSubmitBtn');

    await browser.waitForText('#donorAppointmentsTable', 'E2E Verified Medical Bank');
    await browser.waitForText('#donorAppointmentsTable', 'BOOKED');

    // Cancel appointment (dialog auto-accepted by CDP handler)
    await browser.click('#donorAppointmentsTable .donor-cancel-appt-btn');
    await browser.waitForText('#donorAppointmentsTable', 'CANCELLED');

    // Logout clears session and navigates to login.html
    await browser.eval('window.OBMS_AUTH.logout()');
    await browser.waitForUrlIncludes('login.html');
    const tokenAfter = await browser.eval('localStorage.getItem("obms_token")');
    assert.strictEqual(tokenAfter, null);
    assert.strictEqual(browser.exceptions.length, 0);
  });

  test('Recipient registers, submits blood request safely with XSS escaping, and cancels it', async () => {
    browser.exceptions = [];
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/register.html`);
    await browser.click('input[name="role"][value="RECIPIENT"]');
    await browser.setValue('#regFullName', 'E2E Recipient User');
    await browser.setValue('#regEmail', 'recipient.e2e@obms.test');
    await browser.setValue('#regPhone', '9844444444');
    await browser.setValue('#regDob', '1992-08-20');
    await browser.setValue('#regGender', 'FEMALE');
    await browser.setValue('#regAddress', '456 Patient Ave');
    await browser.setValue('#regCity', 'Pune');
    await browser.setValue('#regState', 'Maharashtra');
    await browser.setValue('#regPincode', '411002');
    await browser.setValue('#regPassword', 'Password@123');
    await browser.setValue('#regConfirmPassword', 'Password@123');
    await browser.eval(`document.getElementById('termsConsent').checked = true;`);
    await browser.click('#registerSubmitBtn');

    await browser.waitForUrlIncludes('login.html');
    await browser.setValue('#loginEmail', 'recipient.e2e@obms.test');
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');

    await browser.waitForUrlIncludes('recipient.html');
    await browser.waitForText('#recipientProfileName', 'E2E Recipient User');

    await browser.navigate(`http://127.0.0.1:${fePort}/pages/blood-request.html`);
    const reqDate = new Date(Date.now() + 2 * 86400000).toISOString().split('T')[0];
    await browser.click('input[name="urgency"][value="HIGH"]');
    await browser.setValue('#reqBloodGroup', 'O+');
    await browser.setValue('#reqUnits', '2');
    await browser.waitFor(async () => {
      const len = await browser.eval('document.querySelectorAll("#reqBloodBank option").length');
      return len > 1;
    });
    await browser.setValue('#reqBloodBank', 'e2e_bank_verified');
    await browser.setValue('#reqHospital', '<img src=x onerror="window.__xssTriggered=1"> City General');
    await browser.setValue('#reqLocation', 'Pune');
    await browser.setValue('#reqDate', reqDate);
    await browser.setValue('#reqNotes', 'Urgent surgery check');
    await browser.eval(`document.getElementById('reqDoctorVerified').checked = true;`);
    await browser.click('#submitRequestBtn');

    await browser.waitForUrlIncludes('recipient.html');
    await browser.waitForText('#recipientCurrentRequests', 'City General');
    const xssFlag = await browser.eval('window.__xssTriggered');
    assert.strictEqual(xssFlag, undefined);

    // Cancel request
    await browser.click('#recipientCurrentRequests .recip-cancel-btn');
    await browser.waitForText('#recipientRequestHistory', 'CANCELLED');

    await browser.eval('window.OBMS_AUTH.logout()');
    await browser.waitForUrlIncludes('login.html');
    assert.strictEqual(browser.exceptions.length, 0);
  });

  test('Staff logs into staff.html, adds quarantined batch, and releases it via screening gate', async () => {
    browser.exceptions = [];
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html`);
    await browser.setValue('#loginEmail', 'staff.e2e@obms.test');
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');

    await browser.waitForUrlIncludes('staff.html');
    await browser.waitForText('#staffBankContextLabel', 'E2E Verified Medical Bank');
    await browser.waitForText('#staffInventoryTable', 'QUARANTINE');

    // Add a new inventory batch
    await browser.eval(`window.OBMS_UI.openModal('addInventoryModal')`);
    await browser.setValue('#addInvBloodGroup', 'A+');
    await browser.setValue('#addInvComponent', 'PLASMA');
    await browser.setValue('#addInvQuantity', '3');
    await browser.setValue('#addInvBatchNumber', 'E2E-BATCH-99');
    await browser.click('#addInvSubmitBtn');

    await browser.waitForText('#staffInventoryTable', 'E2E-BATCH-99');

    // Open Screen & Release modal for the first quarantined row with E2E-BATCH-99 or AB-
    await browser.eval(`(() => {
      const rows = Array.from(document.querySelectorAll('#staffInventoryTable tbody tr'));
      const row = rows.find(r => r.innerText.includes('E2E-BATCH-99'));
      const btn = row.querySelector('button');
      btn.click();
    })()`);

    await browser.setValue('#releaseScreeningNotes', 'E2E lab panel TTI negative');
    await browser.eval(`document.getElementById('releaseConfirmCheck').checked = true;`);
    await browser.click('#releaseInvSubmitBtn');

    await browser.waitFor(async () => {
      const rowText = await browser.eval(`(() => {
        const rows = Array.from(document.querySelectorAll('#staffInventoryTable tbody tr'));
        const row = rows.find(r => r.innerText.includes('E2E-BATCH-99'));
        return row ? row.innerText : '';
      })()`);
      return rowText.includes('AVAILABLE');
    });

    await browser.eval('window.OBMS_AUTH.logout()');
    await browser.waitForUrlIncludes('login.html');
    assert.strictEqual(browser.exceptions.length, 0);
  });

  test('Admin logs into admin.html, verifies live health/KPIs, registers bank, and views audit logs', async () => {
    browser.exceptions = [];
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html`);
    await browser.setValue('#loginEmail', 'admin.e2e@obms.test');
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');

    await browser.waitForUrlIncludes('admin.html');
    await browser.waitForText('#adminSystemHealthBadge', 'MOCK');
    await browser.waitFor(async () => {
      const v = await browser.eval('document.getElementById("adminTotalUsers")?.innerText || "—"');
      return v !== '—' && Number(v) >= 2;
    });

    // Register new Blood Bank from Admin modal
    await browser.eval(`window.OBMS_UI.openModal('createBloodBankModal')`);
    await browser.setValue('#bankName', 'E2E Admin Created Bank');
    await browser.setValue('#bankCity', 'Nagpur');
    await browser.setValue('#bankContact', '9855555555');
    await browser.click('#createBankSubmitBtn');

    await browser.waitForText('#adminBanksTable', 'E2E Admin Created Bank');
    await browser.waitForText('#adminAuditLogsTable', 'CREATE_BLOOD_BANK');

    await browser.eval('window.OBMS_AUTH.logout()');
    await browser.waitForUrlIncludes('login.html');
    assert.strictEqual(browser.exceptions.length, 0);
  });
});
