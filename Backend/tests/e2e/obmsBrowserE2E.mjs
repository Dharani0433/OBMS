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
process.env.FIREBASE_AUTH_ENABLED = 'false';
process.env.JWT_SECRET = 'e2e_browser_test_secret_key_for_obms_123456';

const app = require('../../src/app');
const { db, admin } = require('../../src/config/firebase');
const { createUserAccount, loginUser } = require('../../src/services/authService');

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
    this.consoleErrors = [];
    this.failedResponses = [];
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
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params?.args || []).map((a) => a.value || a.description || '').join(' ');
        this.consoleErrors.push(text);
      } else if (msg.method === 'Page.javascriptDialogOpening') {
        this.dialogs.push(msg.params?.message || '');
        this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      } else if (msg.method === 'Network.responseReceived') {
        const res = msg.params?.response;
        if (res && res.status >= 400) {
          this.failedResponses.push({ status: res.status, url: res.url });
        }
      }
    });
  }

  async connect() {
    await this.openPromise;
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable');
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
      name: 'E2E Legacy Recipient',
      email: 'legacy.recipient@obms.test',
      phone: '9844444444',
      password: 'Password@123',
      role: 'RECIPIENT',
      city: 'Pune',
      isVerified: true,
      actorId: 'E2E_SEED'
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
        '--window-size=1366,768',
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

  test('Public Landing (/), real link navigation, canonical URL, and asset checks return zero 404s and exclude fake stats', async () => {
    browser.exceptions = [];
    browser.failedResponses = [];

    // Verify missing root-level HTML returns genuine 404 (no catch-all rewrite masking broken links)
    const missingRootRes = await fetch(`http://127.0.0.1:${fePort}/register.html`);
    assert.strictEqual(missingRootRes.status, 404, 'Direct /register.html must return 404 when Frontend/ is document root');

    // Open root URL '/' directly and click real navigation links
    await browser.navigate(`http://127.0.0.1:${fePort}/`);
    await browser.waitFor(async () => {
      const val = await browser.eval('document.getElementById("statBloodBanks")?.innerText || ""');
      return val && val !== '—' && val !== '...';
    });

    const bodyText = await browser.eval('document.body.innerText');
    assert.strictEqual(bodyText.includes('128,450'), false);
    assert.strictEqual(bodyText.includes('412'), false);
    assert.strictEqual(browser.exceptions.length, 0);

    const landingAudit = JSON.parse(await browser.eval(`(() => {
      const hero = document.querySelector('.hero-section')?.getBoundingClientRect();
      const stats = document.getElementById('platform-stats')?.getBoundingClientRect();
      const svg = document.querySelector('.hero-svg-artwork')?.getBoundingClientRect();
      const b1 = document.getElementById('heroDonateBloodBtn')?.getBoundingClientRect();
      const b2 = document.getElementById('heroRequestBloodBtn')?.getBoundingClientRect();
      const b3 = document.getElementById('heroFindBloodBtn')?.getBoundingClientRect();
      const heroText = document.querySelector('.hero-section')?.innerText || '';
      return JSON.stringify({
        primary: getComputedStyle(document.documentElement).getPropertyValue('--brand-primary').trim(),
        subtleBg: getComputedStyle(document.documentElement).getPropertyValue('--primary-light').trim(),
        statsBelowHero: !!hero && !!stats && stats.top >= hero.bottom - 2,
        svgVisible: !!svg && svg.width >= 200 && svg.height >= 200,
        btnGap12: !!b1 && !!b2 && (b2.left - b1.right >= 12 || b2.top - b1.bottom >= 12),
        btnGap23: !!b2 && !!b3 && (b3.left - b2.right >= 12 || b3.top - b2.bottom >= 12),
        ctaVisibleAboveFold: !!b1 && !!b2 && !!b3 && b1.bottom <= window.innerHeight && b2.bottom <= window.innerHeight && b3.bottom <= window.innerHeight,
        hasJargon: /FEFO|Firestore|transactional/i.test(heroText),
        donateHref: document.getElementById('heroDonateBloodBtn')?.getAttribute('href') || '',
        requestHref: document.getElementById('heroRequestBloodBtn')?.getAttribute('href') || ''
      });
    })()`));
    assert.strictEqual(landingAudit.primary.toUpperCase(), '#C1121F', 'Primary brand color must be true blood red (#C1121F)');
    assert.strictEqual(landingAudit.subtleBg.toUpperCase(), '#FEF2F2', 'Subtle surface token must be #FEF2F2');
    assert.strictEqual(landingAudit.statsBelowHero, true, 'Platform stats must appear below hero section');
    assert.strictEqual(landingAudit.svgVisible, true, 'Hero SVG illustration must render cleanly');
    assert.strictEqual(landingAudit.btnGap12, true, 'Donate and Request hero buttons must have >= 12px gap');
    assert.strictEqual(landingAudit.btnGap23, true, 'Request and Availability hero buttons must have >= 12px gap');
    assert.strictEqual(landingAudit.ctaVisibleAboveFold, true, 'All 3 hero CTA buttons must fit inside initial desktop viewport');
    assert.strictEqual(landingAudit.hasJargon, false, 'Public hero must avoid technical implementation jargon');
    assert.ok(landingAudit.donateHref.includes('donation.html'), 'Landing Donate CTA must carry donation workflow');
    assert.ok(landingAudit.requestHref.includes('blood-request.html'), 'Landing Request CTA must carry blood-request workflow');

    // Scroll to footer and confirm reveal elements become visible cleanly without hiding content
    await browser.eval('window.scrollTo(0, document.body.scrollHeight)');
    await browser.waitFor(async () => {
      return await browser.eval('getComputedStyle(document.querySelector(".emergency-banner")).opacity === "1"');
    });
    await browser.eval('window.scrollTo(0, 0)');

    // Click Register from root '/' -> must reach /pages/register.html (not 404 /register.html)
    await browser.click('#navRegisterBtn');
    await browser.waitForUrlIncludes('/pages/register.html');
    await browser.waitForText('h1', 'Create Your Account');

    // Browser Back returns cleanly to root landing '/'
    await browser.eval('window.history.back()');
    await browser.waitFor(async () => {
      const p = await browser.eval('window.location.pathname');
      return p === '/' || p === '/index.html';
    });

    // Click Login from root '/' -> forgot-password -> Home returns to canonical /index.html
    await browser.click('#navLoginBtn');
    await browser.waitForUrlIncludes('/pages/login.html');
    await browser.click('a[href="forgot-password.html"]');
    await browser.waitForUrlIncludes('/pages/forgot-password.html');
    await browser.click('header a[href="../index.html"]');
    await browser.waitForUrlIncludes('/index.html');

    // Legacy /pages/index.html canonicalizes to /index.html without looping
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/index.html`);
    await browser.waitForUrlIncludes('/index.html');

    // Click Check Availability -> inventory.html -> Blood Banks sidebar link -> blood-banks.html
    await browser.click('#heroFindBloodBtn');
    await browser.waitForUrlIncludes('/pages/inventory.html');
    await browser.waitForText('body', 'E2E Verified Medical Bank');
    const invText = await browser.eval('document.body.innerText');
    assert.strictEqual(invText.includes('QUARANTINE'), false);
    assert.strictEqual(invText.includes('E2E Unverified Facility'), false);

    await browser.click('.dashboard-sidebar a[href="blood-banks.html"]');
    await browser.waitForUrlIncludes('/pages/blood-banks.html');
    await browser.waitForText('body', 'E2E Verified Medical Bank');
    await browser.waitForText('body', 'VERIFIED');

    // Unauthenticated direct access to protected portal redirects to /pages/login.html?returnUrl=...
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/donor.html`);
    await browser.waitForUrlIncludes('/pages/login.html?returnUrl=');

    // Verify environment config & URL builder in browser context
    const configCheck = JSON.parse(await browser.eval(`JSON.stringify({
      activeBase: window.OBMS_API_BASE_URL,
      webAppBase: window.OBMS_CONFIG.resolveApiBaseUrl({ location: { hostname: 'obms-d42fd.web.app' } }),
      firebaseAppBase: window.OBMS_CONFIG.resolveApiBaseUrl({ location: { hostname: 'obms-d42fd.firebaseapp.com' } }),
      localhostBase: window.OBMS_CONFIG.resolveApiBaseUrl({ location: { hostname: 'localhost' } }),
      dedupUrl: window.OBMS_API.buildApiUrl('https://obms-backend-0k6j.onrender.com/api', '/api/health')
    })`));
    assert.strictEqual(configCheck.activeBase, `http://127.0.0.1:${apiPort}/api`);
    assert.strictEqual(configCheck.webAppBase, 'https://obms-backend-0k6j.onrender.com/api');
    assert.strictEqual(configCheck.firebaseAppBase, 'https://obms-backend-0k6j.onrender.com/api');
    assert.strictEqual(configCheck.localhostBase, 'http://localhost:5000/api');
    assert.strictEqual(configCheck.dedupUrl, 'https://obms-backend-0k6j.onrender.com/api/health');

    assert.strictEqual(browser.exceptions.length, 0);
    const feFailures = browser.failedResponses.filter((r) => r.url.includes(`127.0.0.1:${fePort}`));
    assert.deepStrictEqual(feFailures, [], `Unexpected HTTP 4xx/5xx from frontend static server: ${JSON.stringify(feFailures)}`);
  });

  test('Login removes quick-test-profile autofills & Donor registers, edits profile, books & cancels appointment', async () => {
    browser.exceptions = [];
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html`);
    const loginAudit = JSON.parse(await browser.eval(`JSON.stringify({
      text: document.body.innerText,
      innerWidth: window.innerWidth,
      headerCreateBtnRect: document.querySelector('.obms-navbar .nav-actions a[href="register.html"]')?.getBoundingClientRect() || null,
      switchLinkVisible: !!document.querySelector('.auth-footer a[href="register.html"]'),
      rememberMeVisible: !!document.getElementById('rememberMe'),
      toggleTypeBefore: document.getElementById('loginPassword')?.type || ''
    })`));
    assert.strictEqual(loginAudit.text.includes('TestPass@123'), false);
    assert.strictEqual(loginAudit.text.includes('Quick Test Profiles'), false);
    assert.ok(loginAudit.headerCreateBtnRect && loginAudit.headerCreateBtnRect.width > 0 && loginAudit.headerCreateBtnRect.right <= loginAudit.innerWidth + 1, 'Create Account header action must be visible on login page');
    assert.strictEqual(loginAudit.switchLinkVisible, true, 'Register link inside login card footer must be visible');
    assert.strictEqual(loginAudit.rememberMeVisible, true, 'Remember me checkbox must be visible on login page');
    await browser.click('#togglePasswordBtn');
    assert.strictEqual(await browser.eval(`document.getElementById('loginPassword').type`), 'text');
    await browser.click('#togglePasswordBtn');
    assert.strictEqual(await browser.eval(`document.getElementById('loginPassword').type`), 'password');

    await browser.navigate(`http://127.0.0.1:${fePort}/pages/register.html`);
    const regAudit = JSON.parse(await browser.eval(`(() => {
      const card = document.querySelector('.auth-card')?.getBoundingClientRect();
      const nav = document.querySelector('.obms-navbar')?.getBoundingClientRect();
      const signInBtn = document.querySelector('.obms-navbar .nav-actions a[href="login.html"]')?.getBoundingClientRect();
      return JSON.stringify({
        hasRoleSplit: !!document.querySelector('input[name="role"]'),
        noHeaderOverlap: !!card && !!nav && card.top >= nav.bottom - 1,
        headerSignInVisible: !!signInBtn && signInBtn.width > 0 && signInBtn.right <= window.innerWidth + 1,
        switchSignInVisible: !!(document.querySelector('.auth-footer a[href="login.html"]') || document.querySelector('.auth-switch-bar a[href="login.html"]'))
      });
    })()`));
    assert.strictEqual(regAudit.hasRoleSplit, false, 'Unified registration must NOT force Donor vs Recipient split');
    assert.strictEqual(regAudit.noHeaderOverlap, true, 'Registration card top must not overlap or hide behind navbar');
    assert.strictEqual(regAudit.headerSignInVisible, true, 'Sign In header action must be visible on register page');
    assert.strictEqual(regAudit.switchSignInVisible, true);
    await browser.setValue('#regFullName', 'Rohan Kulkarni');
    await browser.setValue('#regEmail', 'member.e2e@obms.test');
    await browser.setValue('#regPhone', '9833333333');
    await browser.setValue('#regCity', 'Pune');
    await browser.setValue('#regPassword', 'Password@123');
    await browser.setValue('#regConfirmPassword', 'Password@123');
    await browser.eval(`document.getElementById('termsConsent').checked = true;`);
    await browser.click('#registerSubmitBtn');

    await browser.waitForUrlIncludes('login.html');
    await browser.setValue('#loginEmail', 'member.e2e@obms.test');
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');

    await browser.waitForUrlIncludes('dashboard.html');
    await browser.waitForText('#dashWelcomeName', 'Rohan');
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    const dashAudit = JSON.parse(await browser.eval(`JSON.stringify({
      topbarDonate: !!document.getElementById('topbarDonateBtn') && getComputedStyle(document.getElementById('topbarDonateBtn')).display !== 'none',
      topbarRequest: !!document.getElementById('topbarRequestBtn') && getComputedStyle(document.getElementById('topbarRequestBtn')).display !== 'none',
      duplicateInWelcome: document.querySelectorAll('#dashWelcomeCard a[href="donation.html"], #dashWelcomeCard a[href="blood-request.html"]').length,
      searchPlaceholderOk: (() => {
        const inp = document.getElementById('dashboardSearch');
        return !!inp && inp.placeholder === 'Search my records...' && inp.clientWidth >= 180;
      })(),
      sidebarHasScroll: (() => {
        const sc = document.querySelector('.dashboard-sidebar .sidebar-content');
        return !!sc && sc.scrollHeight > sc.clientHeight + 2;
      })()
    })`));
    assert.strictEqual(dashAudit.topbarDonate, true, 'Unified Dashboard topbar must show Donate Blood CTA');
    assert.strictEqual(dashAudit.topbarRequest, true, 'Unified Dashboard topbar must show Request Blood CTA');
    assert.strictEqual(dashAudit.duplicateInWelcome, 0, 'Welcome card must NOT duplicate Donate/Request buttons');
    assert.strictEqual(dashAudit.searchPlaceholderOk, true, 'Topbar search placeholder must be accurate and unclipped at 1366x768');
    assert.strictEqual(dashAudit.sidebarHasScroll, false, 'Sidebar navigation must fit comfortably without internal scrollbar at 1366x768');

    // Verify mobile dashboard exposes primary actions cleanly without overflow
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    const mobileDash = JSON.parse(await browser.eval(`JSON.stringify({
      mobileDonateVisible: getComputedStyle(document.getElementById('mobileDonateBtn')).display !== 'none',
      mobileRequestVisible: getComputedStyle(document.getElementById('mobileRequestBtn')).display !== 'none',
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 2
    })`));
    assert.strictEqual(mobileDash.mobileDonateVisible, true, 'Mobile dashboard must keep Donate Blood accessible');
    assert.strictEqual(mobileDash.mobileRequestVisible, true, 'Mobile dashboard must keep Request Blood accessible');
    assert.strictEqual(mobileDash.overflowX, false, 'Mobile dashboard must have zero horizontal overflow');
    await browser.send('Emulation.clearDeviceMetricsOverride');

    // Test shared #obmsSignOutModal: opaque surface + Cancel preserves session
    await browser.click('[data-obms-signout="true"]');
    await browser.waitFor(async () => await browser.eval(`document.getElementById('obmsSignOutModal')?.classList.contains('show') === true`));
    const signOutModalAudit = JSON.parse(await browser.eval(`JSON.stringify({
      hdrBg: getComputedStyle(document.querySelector('#obmsSignOutModal .obms-modal-header')).backgroundColor,
      bodyBg: getComputedStyle(document.querySelector('#obmsSignOutModal .obms-modal-body')).backgroundColor,
      ftrBg: getComputedStyle(document.querySelector('#obmsSignOutModal .obms-modal-footer')).backgroundColor,
      rect: document.querySelector('#obmsSignOutModal .obms-modal-dialog')?.getBoundingClientRect() || null
    })`));
    assert.strictEqual(signOutModalAudit.hdrBg, 'rgb(255, 255, 255)', 'Public sign-out modal header must have solid white surface');
    assert.strictEqual(signOutModalAudit.bodyBg, 'rgb(255, 255, 255)', 'Public sign-out modal body must have solid white surface');
    assert.ok(signOutModalAudit.rect && signOutModalAudit.rect.width >= 260, 'Public sign-out modal dialog must be visibly sized');
    await browser.click('#cancelObmsSignOutBtn');
    assert.strictEqual(await browser.eval(`document.getElementById('obmsSignOutModal')?.classList.contains('show')`), false);
    assert.ok(await browser.eval(`localStorage.getItem('obms_token')`), 'Cancelling sign-out must keep active session');

    // Navigate to Donate Blood -> bare USER sees donor onboarding panel BEFORE booking
    await browser.click('#topbarDonateBtn');
    await browser.waitForUrlIncludes('donation.html');
    await browser.waitFor(async () => await browser.eval(`getComputedStyle(document.getElementById('donorOnboardingPanel')).display !== 'none'`));
    assert.strictEqual(await browser.eval(`document.getElementById('apptSubmitBtn')?.disabled`), true, 'Booking submit must stay gated until donor onboarding saves bloodGroup');

    await browser.setValue('#onboardBloodGroup', 'O+');
    await browser.setValue('#onboardWeightKg', '70');
    await browser.setValue('#onboardCity', 'Mumbai');
    await browser.click('#donorOnboardingSubmitBtn');
    await browser.waitFor(async () => await browser.eval(`getComputedStyle(document.getElementById('donorProfileReadyBanner')).display !== 'none'`));
    assert.strictEqual(await browser.eval(`document.getElementById('apptSubmitBtn')?.disabled`), false, 'Booking submit must unlock immediately after onboarding');

    const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];
    await browser.waitFor(async () => (await browser.eval('document.querySelectorAll("#apptBankSelect option").length')) > 1);
    await browser.setValue('#apptBankSelect', 'e2e_bank_verified');
    await browser.setValue('#apptDate', tomorrow);
    await browser.setValue('#apptTime', '11:30');
    await browser.eval(`document.getElementById('eligibilityConsent').checked = true;`);
    await browser.click('#apptSubmitBtn');

    await browser.waitForText('#appointmentsListSection', 'E2E Verified Medical Bank');
    await browser.waitForText('#appointmentsListSection', 'BOOKED');
    await browser.click('#appointmentsListSection .cancel-appt-btn');
    await browser.waitForText('#appointmentsListSection', 'CANCELLED');

    // SAME unified user submits an XSS-safe Blood Request without creating a second account!
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/blood-request.html`);
    const reqDate = new Date(Date.now() + 2 * 86400000).toISOString().split('T')[0];
    await browser.click('input[name="urgency"][value="HIGH"]');
    await browser.setValue('#reqBloodGroup', 'O+');
    await browser.setValue('#reqUnits', '2');
    await browser.waitFor(async () => (await browser.eval('document.querySelectorAll("#reqBloodBank option").length')) > 1);
    await browser.setValue('#reqBloodBank', 'e2e_bank_verified');
    await browser.setValue('#reqHospital', '<img src=x onerror="window.__xssTriggered=1"> City General');
    await browser.setValue('#reqLocation', 'Pune');
    await browser.setValue('#reqDate', reqDate);
    await browser.setValue('#reqNotes', 'Urgent surgery check');
    await browser.eval(`document.getElementById('reqDoctorVerified').checked = true;`);
    await browser.click('#submitRequestBtn');

    await browser.waitFor(async () => (await browser.eval(`document.getElementById('bloodRequestConfirmationCard')?.style.display || 'none'`)) === 'block');
    assert.strictEqual(await browser.eval('window.__xssTriggered'), undefined);
    await browser.click('#reqConfirmPortalBtn');

    await browser.waitForUrlIncludes('dashboard.html');
    await browser.waitForText('#dashRequestsTable', 'City General');
    assert.strictEqual(await browser.eval('window.__xssTriggered'), undefined);
    await browser.click('#dashRequestsTable .dash-cancel-req-btn');
    await browser.waitForText('#dashRequestsTable', 'CANCELLED');

    // Confirm Sign Out via shared modal clears session and returns to login.html
    await browser.click('[data-obms-signout="true"]');
    await browser.click('#confirmObmsSignOutBtn');
    await browser.waitForUrlIncludes('login.html');
    const tokenAfter = await browser.eval('localStorage.getItem("obms_token")');
    assert.strictEqual(tokenAfter, null);
    assert.strictEqual(browser.exceptions.length, 0);
  });

  test('Legacy RECIPIENT account retains request access, enters unified dashboard, and unlocks donation via onboarding', async () => {
    browser.exceptions = [];
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html`);
    await browser.setValue('#loginEmail', 'legacy.recipient@obms.test');
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');

    await browser.waitForUrlIncludes('dashboard.html');
    await browser.waitForText('#dashWelcomeName', 'E2E');

    // Legacy RECIPIENT still navigates smoothly to donation.html onboarding
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/donation.html`);
    await browser.waitFor(async () => await browser.eval(`getComputedStyle(document.getElementById('donorOnboardingPanel')).display !== 'none'`));
    await browser.setValue('#onboardBloodGroup', 'B+');
    await browser.click('#donorOnboardingSubmitBtn');
    await browser.waitFor(async () => await browser.eval(`getComputedStyle(document.getElementById('donorProfileReadyBanner')).display !== 'none'`));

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
    await browser.waitForText('#staffWelcomeName', 'E2E Staff Member');
    await browser.waitForText('#staffBankContextLabel', 'E2E Verified Medical Bank');
    await browser.waitForText('#staffInventoryTable', 'QUARANTINE');

    // Verify compact portal-shell sidebar (232px), footer logout, Chart.js overview, Donors, Reports, and view switching
    const staffShell = JSON.parse(await browser.eval(`JSON.stringify({
      sidebarW: document.querySelector('.dashboard-sidebar')?.getBoundingClientRect().width || 0,
      hasFooterLogout: !!document.querySelector('.sidebar-footer-logout'),
      hasInventoryDonut: !!document.getElementById('staffInventoryChart'),
      hasLegend: (document.querySelectorAll('#staffInventoryBreakdownLegend .col-6').length === 8)
    })`));
    assert.ok(staffShell.sidebarW >= 220 && staffShell.sidebarW <= 256, `Expected compact staff sidebar width 220-256px, got ${staffShell.sidebarW}`);
    assert.strictEqual(staffShell.hasFooterLogout, true);
    assert.strictEqual(staffShell.hasInventoryDonut, true);
    assert.strictEqual(staffShell.hasLegend, true);
    await browser.click('[data-staff-view-target="donors"]');
    assert.strictEqual(await browser.eval(`document.getElementById('donorsSection')?.classList.contains('d-none')`), false);
    await browser.click('[data-staff-view-target="reports"]');
    assert.strictEqual(await browser.eval(`document.getElementById('reportsSection')?.classList.contains('d-none')`), false);
    assert.strictEqual(await browser.eval(`Boolean(document.getElementById('exportStaffInventoryCsvBtn'))`), true);
    await browser.click('[data-staff-view-target="inventory"]');
    assert.strictEqual(await browser.eval(`document.getElementById('appointmentsSection')?.classList.contains('d-none')`), true);
    await browser.click('[data-staff-view-target="all"]');
    assert.strictEqual(await browser.eval(`document.getElementById('appointmentsSection')?.classList.contains('d-none')`), false);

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
    await browser.waitFor(async () => await browser.eval('document.getElementById("releaseInventoryModal")?.classList.contains("show") === true'));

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
    await browser.waitForText('#adminWelcomeName', 'E2E System Admin');
    const welcomeColor = await browser.eval('getComputedStyle(document.querySelector(".portal-welcome-card .dash-welcome-title")).color');
    assert.strictEqual(welcomeColor, 'rgb(255, 255, 255)', 'Admin blood-red gradient header must use readable white heading text');
    await browser.waitFor(async () => {
      const v = await browser.eval('document.getElementById("adminTotalUsers")?.innerText || "—"');
      return v !== '—' && Number(v) >= 2;
    });
    // System status badge resides cleanly inside Profile & Settings (not cluttering global topbar)
    await browser.click('[data-admin-view-target="profile"]');
    await browser.waitForText('#adminSystemHealthBadge', 'MOCK');
    await browser.click('[data-admin-view-target="overview"]');

    // Verify bounded chart height on Overview before modal actions
    const chartBox = await browser.eval(`JSON.stringify(document.getElementById('inventoryChartWrapper')?.getBoundingClientRect() || {})`);
    const parsedChart = JSON.parse(chartBox);
    assert.ok(parsedChart.height >= 200 && parsedChart.height <= 300, `Expected bounded chart height 200..300, got ${parsedChart.height}`);

    // Register new Blood Bank from Admin modal
    await browser.eval(`window.OBMS_UI.openModal('createBloodBankModal')`);
    await browser.setValue('#bankName', 'E2E Admin Created Bank');
    await browser.setValue('#bankCity', 'Nagpur');
    await browser.setValue('#bankContact', '9855555555');
    await browser.click('#createBankSubmitBtn');

    // Switch to Blood Banks view and verify newly created bank
    await browser.click('[data-admin-view-target="banks"]');
    await browser.waitForText('#adminBanksTable', 'E2E Admin Created Bank');

    // Switch to Audit Logs view and verify CREATE_BLOOD_BANK event + modal Details view
    await browser.click('[data-admin-view-target="audit-logs"]');
    await browser.waitForText('#adminAuditLogsTable', 'CREATE_BLOOD_BANK');
    await browser.eval(`document.querySelector('#adminAuditLogsTable button')?.click()`);
    await browser.waitFor(async () => await browser.eval(`document.getElementById('auditDetailModal')?.classList.contains('show') === true`));
    await browser.click('#auditDetailModal .modal-close-btn');

    // Verify Admin Users view shows Unified USER + Donor Onboarded metadata cleanly
    await browser.click('[data-admin-view-target="users"]');
    await browser.waitForText('#adminUsersTable', 'USER (Public)');

    // Audit opaque #adminLogoutModal header/body/footer + Cancel preserves session + Sign Out clears
    await browser.click('#sidebarFooterLogoutBtn');
    await browser.waitFor(async () => await browser.eval(`document.getElementById('adminLogoutModal')?.classList.contains('show') === true && getComputedStyle(document.querySelector('#adminLogoutModal .obms-modal-dialog')).opacity === '1'`));
    const adminModalAudit = JSON.parse(await browser.eval(`JSON.stringify({
      hdrBg: getComputedStyle(document.querySelector('#adminLogoutModal .obms-modal-header')).backgroundColor,
      bodyBg: getComputedStyle(document.querySelector('#adminLogoutModal .obms-modal-body')).backgroundColor,
      opacity: getComputedStyle(document.querySelector('#adminLogoutModal .obms-modal-dialog')).opacity,
      zIndex: Number(getComputedStyle(document.getElementById('adminLogoutModal')).zIndex || 0)
    })`));
    assert.strictEqual(adminModalAudit.hdrBg, 'rgb(255, 255, 255)', 'Admin logout modal header must have opaque white surface');
    assert.strictEqual(adminModalAudit.bodyBg, 'rgb(255, 255, 255)', 'Admin logout modal body must have opaque white surface');
    assert.strictEqual(adminModalAudit.opacity, '1');
    assert.ok(adminModalAudit.zIndex >= 1090, `Modal backdrop z-index expected >= 1090, got ${adminModalAudit.zIndex}`);
    await browser.click('#adminLogoutModal .btn-blood-outline');
    assert.strictEqual(await browser.eval(`document.getElementById('adminLogoutModal')?.classList.contains('show')`), false);
    assert.ok(await browser.eval(`localStorage.getItem('obms_token')`), 'Cancelling Admin sign-out must keep active session');

    await browser.click('#sidebarFooterLogoutBtn');
    await browser.click('#confirmAdminLogoutBtn');
    await browser.waitForUrlIncludes('login.html');
    assert.strictEqual(browser.exceptions.length, 0);
  });

  test('Login returnUrl security resists open-redirect bypasses and enforces role-safe same-origin navigation', async () => {
    browser.exceptions = [];

    // 1. Malicious encoded-tab returnUrl (%2F%09%2Fevil.com) must NOT leave site; falls back to Staff dashboard
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html?returnUrl=${encodeURIComponent('/\t/evil.com')}`);
    const browserValidationAudit = await browser.eval(`JSON.stringify({
      validWithQueryHash: window.OBMS_AUTH.validateReturnUrl('/pages/donor.html?tab=appointments&blood=O%2B#upcoming', 'DONOR'),
      userDonationReturn: window.OBMS_AUTH.validateReturnUrl('/pages/donation.html', 'USER'),
      userRequestReturn: window.OBMS_AUTH.validateReturnUrl('/pages/blood-request.html', 'USER'),
      extRejected: window.OBMS_AUTH.validateReturnUrl('https://evil.com/pages/donor.html', 'DONOR'),
      protoRelRejected: window.OBMS_AUTH.validateReturnUrl('//evil.com', 'DONOR'),
      backslashRejected: window.OBMS_AUTH.validateReturnUrl('/\\\\evil.com', 'DONOR'),
      encodedTabRejected: window.OBMS_AUTH.validateReturnUrl('/\\t/evil.com', 'DONOR'),
      doubleEncodedRejected: window.OBMS_AUTH.validateReturnUrl('/pages/donor.html?next=%252F%252Fevil.com', 'DONOR'),
      malformedRejected: window.OBMS_AUTH.validateReturnUrl('/pages/donor.html?x=%ZZ', 'DONOR'),
      doubleSlashPathRejected: window.OBMS_AUTH.validateReturnUrl(window.location.origin + '/pages//donor.html', 'DONOR'),
      loopRejected: window.OBMS_AUTH.validateReturnUrl('/pages/login.html', 'DONOR'),
      unauthRoleRejected: window.OBMS_AUTH.validateReturnUrl('/pages/admin.html', 'USER')
    })`);
    const parsedAudit = JSON.parse(browserValidationAudit);
    assert.strictEqual(
      parsedAudit.validWithQueryHash,
      `http://127.0.0.1:${fePort}/pages/donor.html?tab=appointments&blood=O%2B#upcoming`
    );
    assert.strictEqual(parsedAudit.userDonationReturn, `http://127.0.0.1:${fePort}/pages/donation.html`);
    assert.strictEqual(parsedAudit.userRequestReturn, `http://127.0.0.1:${fePort}/pages/blood-request.html`);
    assert.strictEqual(parsedAudit.extRejected, null);
    assert.strictEqual(parsedAudit.protoRelRejected, null);
    assert.strictEqual(parsedAudit.backslashRejected, null);
    assert.strictEqual(parsedAudit.encodedTabRejected, null);
    assert.strictEqual(parsedAudit.doubleEncodedRejected, null);
    assert.strictEqual(parsedAudit.malformedRejected, null);
    assert.strictEqual(parsedAudit.doubleSlashPathRejected, null);
    assert.strictEqual(parsedAudit.loopRejected, null);
    assert.strictEqual(parsedAudit.unauthRoleRejected, null);

    await browser.setValue('#loginEmail', 'staff.e2e@obms.test');
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');
    await browser.waitForUrlIncludes(`http://127.0.0.1:${fePort}/pages/staff.html`);
    await browser.waitForText('#staffBankContextLabel', 'E2E Verified Medical Bank');
    await browser.eval('window.OBMS_AUTH.logout()');
    await browser.waitForUrlIncludes('/pages/login.html');
    await browser.waitFor(async () => await browser.eval('Boolean(window.OBMS_AUTH && document.getElementById("loginEmail"))'));

    // 2. Unauthorized role destination (/pages/admin.html) for STAFF must fall back to /pages/staff.html
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html?returnUrl=${encodeURIComponent('/pages/admin.html')}`);
    await browser.setValue('#loginEmail', 'staff.e2e@obms.test');
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');
    await browser.waitForUrlIncludes(`http://127.0.0.1:${fePort}/pages/staff.html`);
    await browser.waitForText('#staffBankContextLabel', 'E2E Verified Medical Bank');
    await browser.eval('window.OBMS_AUTH.logout()');
    await browser.waitForUrlIncludes('/pages/login.html');
    await browser.waitFor(async () => await browser.eval('Boolean(window.OBMS_AUTH && document.getElementById("loginEmail"))'));

    // 3. Valid authorized internal returnUrl with query params & fragment preserves full destination
    const validAdminReturn = '/pages/admin.html?view=audit-logs#latest';
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html?returnUrl=${encodeURIComponent(validAdminReturn)}`);
    await browser.setValue('#loginEmail', 'admin.e2e@obms.test');
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');
    await browser.waitFor(async () => {
      const href = await browser.eval('window.location.href');
      const ready = await browser.eval('document.readyState === "complete" && !!document.querySelector("[data-admin-view-target=\\"profile\\"]")');
      return href === `http://127.0.0.1:${fePort}${validAdminReturn}` && ready;
    });
    await browser.click('[data-admin-view-target="profile"]');
    await browser.waitForText('#adminSystemHealthBadge', 'MOCK');
    await browser.eval('window.OBMS_AUTH.logout()');
    await browser.waitForUrlIncludes('/pages/login.html');
    await browser.waitFor(async () => await browser.eval('Boolean(window.OBMS_AUTH && document.getElementById("loginEmail"))'));
    assert.strictEqual(browser.exceptions.length, 0);
  });

  const HEADER_GEOMETRY_SCRIPT = `(() => {
    const header = document.querySelector('.obms-navbar, .dashboard-topbar');
    const vw = window.innerWidth;
    const sw = document.documentElement.scrollWidth;
    if (!header) return JSON.stringify({ hasHeader: false, docOverflow: sw > vw + 2, sw, vw, overlaps: [], outOfBounds: [], clipped: [] });

    const hRect = header.getBoundingClientRect();
    const isVisible = (el) => {
      if (!el) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };

    const rawItems = Array.from(header.querySelectorAll(
      '.brand-logo, .nav-links-public a, .nav-actions > a, .nav-actions > button, .mobile-toggle-btn, ' +
      '.topbar-left > button, .topbar-left > .topbar-title, .topbar-left > .topbar-title-group, .topbar-left > .topbar-search, ' +
      '.topbar-right > a, .topbar-right > button, .topbar-right > select'
    ));

    const items = rawItems.filter(isVisible).map((el) => {
      const r = el.getBoundingClientRect();
      let visLeft = r.left;
      let visRight = r.right;
      let visTop = r.top;
      let visBottom = r.bottom;
      if (el.classList.contains('brand-logo') || el.classList.contains('topbar-title-group')) {
        for (const child of el.querySelectorAll('*')) {
          if (!isVisible(child)) continue;
          const cr = child.getBoundingClientRect();
          visLeft = Math.min(visLeft, cr.left);
          visRight = Math.max(visRight, cr.right);
          visTop = Math.min(visTop, cr.top);
          visBottom = Math.max(visBottom, cr.bottom);
        }
      }
      const cls = (el.className || '').toString().trim();
      const label = (el.innerText || el.getAttribute('aria-label') || el.id || cls).trim().replace(/\\s+/g, ' ').slice(0, 48);
      return {
        label,
        cls,
        left: Math.round(visLeft * 10) / 10,
        right: Math.round(visRight * 10) / 10,
        top: Math.round(visTop * 10) / 10,
        bottom: Math.round(visBottom * 10) / 10,
        textClipped: el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflowX !== 'visible'
      };
    });

    const overlaps = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (xOverlap > 1 && yOverlap > 1) {
          overlaps.push({ a: a.label, b: b.label, xOverlap: Math.round(xOverlap), yOverlap: Math.round(yOverlap) });
        }
      }
    }

    const outOfBounds = items.filter((it) => it.right > vw + 1 || it.left < -1 || it.right > hRect.right + 2);
    const clipped = items.filter((it) => it.textClipped).map((it) => it.label);
    return JSON.stringify({
      hasHeader: true,
      sw,
      vw,
      docOverflow: sw > vw + 2,
      headerOverflow: header.scrollWidth > header.clientWidth + 2,
      overlaps,
      outOfBounds,
      clipped
    });
  })()`;

  test('All target viewports (320px-1920px) and zoom levels (100%-200%) render without horizontal overflow, element overlap, or clipped headers', async () => {
    browser.exceptions = [];
    const checks = [
      { w: 320, h: 700, mobile: true },
      { w: 360, h: 800, mobile: true },
      { w: 375, h: 812, mobile: true },
      { w: 390, h: 844, mobile: true },
      { w: 393, h: 851, mobile: true },
      { w: 412, h: 915, mobile: true },
      { w: 430, h: 932, mobile: true },
      { w: 768, h: 1024, mobile: false },
      { w: 1024, h: 768, mobile: false },
      { w: 1280, h: 720, mobile: false },
      { w: 1366, h: 768, mobile: false },
      { w: 1440, h: 900, mobile: false },
      { w: 1536, h: 864, mobile: false },
      { w: 1920, h: 1080, mobile: false }
    ];

    try {
      for (const vp of checks) {
        await browser.send('Emulation.setDeviceMetricsOverride', {
          width: vp.w,
          height: vp.h,
          deviceScaleFactor: vp.mobile ? 2 : 1,
          mobile: vp.mobile
        });
        for (const relUrl of ['/', '/pages/inventory.html', '/pages/blood-banks.html', '/pages/organization-onboarding.html', '/pages/login.html', '/pages/register.html', '/pages/verify-email.html', '/pages/forgot-password.html']) {
          await browser.navigate(`http://127.0.0.1:${fePort}${relUrl}`);
          const parsed = JSON.parse(await browser.eval(HEADER_GEOMETRY_SCRIPT));
          assert.ok(
            !parsed.docOverflow,
            `Horizontal overflow on ${relUrl} at ${vp.w}x${vp.h}: scrollWidth=${parsed.sw} > innerWidth=${parsed.vw}`
          );
          assert.strictEqual(parsed.headerOverflow, false, `Header scroll overflow on ${relUrl} at ${vp.w}x${vp.h}`);
          assert.deepStrictEqual(parsed.overlaps, [], `Header elements overlapped on ${relUrl} at ${vp.w}x${vp.h}: ${JSON.stringify(parsed.overlaps)}`);
          assert.deepStrictEqual(parsed.outOfBounds, [], `Header control clipped/out-of-bounds on ${relUrl} at ${vp.w}x${vp.h}: ${JSON.stringify(parsed.outOfBounds)}`);
          assert.deepStrictEqual(parsed.clipped, [], `Header text clipped on ${relUrl} at ${vp.w}x${vp.h}: ${JSON.stringify(parsed.clipped)}`);
        }
      }

      // Check 125%, 150%, and 200% zoom equivalents (scaled logical desktop viewport widths)
      for (const zoomPct of [100, 125, 150, 200]) {
        const logicalW = Math.round(1440 / (zoomPct / 100));
        await browser.send('Emulation.setDeviceMetricsOverride', {
          width: logicalW,
          height: 900,
          deviceScaleFactor: zoomPct / 100,
          mobile: false
        });
        for (const relUrl of ['/', '/pages/organization-onboarding.html', '/pages/login.html', '/pages/inventory.html', '/pages/blood-banks.html']) {
          await browser.navigate(`http://127.0.0.1:${fePort}${relUrl}`);
          const z = JSON.parse(await browser.eval(HEADER_GEOMETRY_SCRIPT));
          assert.ok(!z.docOverflow, `Horizontal overflow at ${zoomPct}% zoom (${logicalW}px) on ${relUrl}: ${z.sw} > ${z.vw}`);
          assert.deepStrictEqual(z.overlaps, [], `Header overlap at ${zoomPct}% zoom (${logicalW}px) on ${relUrl}: ${JSON.stringify(z.overlaps)}`);
          assert.deepStrictEqual(z.outOfBounds, [], `Header outOfBounds at ${zoomPct}% zoom (${logicalW}px) on ${relUrl}: ${JSON.stringify(z.outOfBounds)}`);
        }
      }
      assert.strictEqual(browser.exceptions.length, 0);
      assert.strictEqual(browser.consoleErrors.length, 0);
    } finally {
      await browser.send('Emulation.clearDeviceMetricsOverride');
    }
  });

  test('Mobile navbar shows Logo, Login, and Hamburger without overlap, preserves desktop navbar, supports text scaling, mobile menu interactions, and authenticated portals', async () => {
    browser.exceptions = [];
    const mobileUserEmail = `mobile.nav.${Date.now()}@obms.test`;
    await createUserAccount({
      name: 'Kiran Verma',
      email: mobileUserEmail,
      phone: '+91 98100 55443',
      password: 'Password@123',
      role: 'USER',
      isVerified: true
    });
    const loginRes = await loginUser(mobileUserEmail, 'Password@123');
    const authToken = loginRes.token;
    const authUser = loginRes.user;

    try {
      // 1. Desktop (1024px, 1440px): desktop navbar design preserved (Logo + inline links + Login + Create Account, no hamburger)
      for (const vp of [{ w: 1024, h: 768 }, { w: 1440, h: 900 }]) {
        await browser.send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: 1, mobile: false });
        for (const relUrl of ['/index.html', '/pages/organization-onboarding.html']) {
          await browser.navigate(`http://127.0.0.1:${fePort}${relUrl}`);
          const desktopVis = JSON.parse(await browser.eval(`(() => {
            const vis = (el) => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
            return JSON.stringify({
              loginVisible: vis(document.querySelector('.nav-actions-auth a[href*="login.html"]')),
              registerVisible: vis(document.querySelector('.nav-actions-auth a[href*="register.html"]')),
              toggleHidden: !vis(document.querySelector('.mobile-toggle-btn')),
              inlineLinks: Array.from(document.querySelectorAll('#navLinksPublic > li:not(.d-lg-none) > a')).filter(vis).length
            });
          })()`));
          const desktopGeo = JSON.parse(await browser.eval(HEADER_GEOMETRY_SCRIPT));
          assert.strictEqual(desktopVis.loginVisible, true, `Desktop Login must be visible on ${relUrl} at ${vp.w}px`);
          assert.strictEqual(desktopVis.registerVisible, true, `Desktop Create Account must be visible on ${relUrl} at ${vp.w}px`);
          assert.strictEqual(desktopVis.toggleHidden, true, `Mobile hamburger must stay hidden on ${relUrl} at ${vp.w}px`);
          assert.ok(desktopVis.inlineLinks >= 4, `Desktop nav links must be visible inline on ${relUrl} at ${vp.w}px`);
          assert.deepStrictEqual(desktopGeo.overlaps, [], `Desktop navbar overlap on ${relUrl} at ${vp.w}px`);
          assert.deepStrictEqual(desktopGeo.outOfBounds, [], `Desktop navbar outOfBounds on ${relUrl} at ${vp.w}px`);
        }
      }

      // 2. Narrow mobile viewports (320px-430px) logged-out: only Logo, Login, Hamburger visible + drawer interaction + text scaling
      for (const vp of [
        { w: 320, h: 700 },
        { w: 360, h: 800 },
        { w: 375, h: 812 },
        { w: 390, h: 844 },
        { w: 393, h: 851 },
        { w: 412, h: 915 },
        { w: 430, h: 932 }
      ]) {
        await browser.send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: 2, mobile: true });
        for (const relUrl of ['/index.html', '/pages/organization-onboarding.html']) {
          await browser.navigate(`http://127.0.0.1:${fePort}${relUrl}`);
          const mobileState = JSON.parse(await browser.eval(`(() => {
            const vis = (el) => !!el && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
            const logo = document.querySelector('.obms-navbar .brand-logo');
            const loginBtn = document.querySelector('.obms-navbar .nav-actions-auth a[href*="login.html"]');
            const regBtn = document.querySelector('.obms-navbar .nav-actions-auth a[href*="register.html"]');
            const toggleBtn = document.querySelector('.obms-navbar .mobile-toggle-btn');
            const drawerReg = document.querySelector('#navLinksPublic a[href*="register.html"]');
            return JSON.stringify({
              logoVisible: vis(logo),
              loginVisible: vis(loginBtn),
              regTopbarHidden: !vis(regBtn),
              toggleVisible: vis(toggleBtn),
              hasDrawerCreateAccount: !!drawerReg
            });
          })()`));
          const mobileGeo = JSON.parse(await browser.eval(HEADER_GEOMETRY_SCRIPT));
          assert.strictEqual(mobileState.logoVisible, true, `Logo missing on ${relUrl} at ${vp.w}px`);
          assert.strictEqual(mobileState.loginVisible, true, `Login button missing on ${relUrl} at ${vp.w}px`);
          assert.strictEqual(mobileState.regTopbarHidden, true, `Create Account must move out of topbar into drawer on ${relUrl} at ${vp.w}px`);
          assert.strictEqual(mobileState.toggleVisible, true, `Hamburger button missing on ${relUrl} at ${vp.w}px`);
          assert.strictEqual(mobileState.hasDrawerCreateAccount, true, `Create Account link must exist in mobile menu on ${relUrl} at ${vp.w}px`);
          assert.strictEqual(mobileGeo.docOverflow, false, `Horizontal overflow on ${relUrl} at ${vp.w}px`);
          assert.deepStrictEqual(mobileGeo.overlaps, [], `Mobile navbar overlap on ${relUrl} at ${vp.w}px`);
          assert.deepStrictEqual(mobileGeo.outOfBounds, [], `Mobile navbar clipping/outOfBounds on ${relUrl} at ${vp.w}px`);
        }
      }

      // 3. Mobile menu open/close accessibility, Escape handling & positioning below sticky navbar (even with notice bar above)
      await browser.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
      await browser.navigate(`http://127.0.0.1:${fePort}/index.html`);
      await browser.click('.mobile-toggle-btn');
      await browser.waitFor(() => browser.eval('(() => { const d = document.getElementById("navLinksPublic"); return !!d && d.classList.contains("open") && parseFloat(getComputedStyle(d).opacity) >= 0.99; })()'));
      const drawerAudit = JSON.parse(await browser.eval(`(() => {
        const nav = document.querySelector('.obms-navbar')?.getBoundingClientRect();
        const drawer = document.getElementById('navLinksPublic')?.getBoundingClientRect();
        const toggle = document.querySelector('.mobile-toggle-btn');
        const createAcc = document.querySelector('#navLinksPublic a[href*="register.html"]');
        const cr = createAcc?.getBoundingClientRect();
        return JSON.stringify({
          expanded: toggle?.getAttribute('aria-expanded'),
          drawerBelowNavbar: !!nav && !!drawer && drawer.top >= nav.bottom - 2,
          drawerFitsWidth: !!drawer && drawer.right <= window.innerWidth + 1 && drawer.left >= -1,
          drawerCreateAccountVisible: !!cr && cr.height >= 36 && cr.right <= window.innerWidth + 1
        });
      })()`));
      assert.strictEqual(drawerAudit.expanded, 'true', 'Hamburger aria-expanded must become true when opened');
      assert.strictEqual(drawerAudit.drawerBelowNavbar, true, 'Mobile menu must open cleanly below .obms-navbar without overlapping it');
      assert.strictEqual(drawerAudit.drawerFitsWidth, true, 'Mobile menu must fit horizontally within 360px viewport');
      assert.strictEqual(drawerAudit.drawerCreateAccountVisible, true, 'Create Account must be reachable inside open mobile menu');
      await browser.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await browser.waitFor(() => browser.eval('!document.getElementById("navLinksPublic")?.classList.contains("open")'));
      assert.strictEqual(await browser.eval('document.querySelector(".mobile-toggle-btn")?.getAttribute("aria-expanded")'), 'false');

      // 4. Increased browser text size (125% = 20px and 150% = 24px root font-size) in both logged-out and logged-in states
      for (const [label, rootPx] of [['125% text', '20px'], ['150% text', '24px']]) {
        for (const vpW of [320, 360, 390]) {
          await browser.send('Emulation.setDeviceMetricsOverride', { width: vpW, height: 800, deviceScaleFactor: 2, mobile: true });
          await browser.navigate(`http://127.0.0.1:${fePort}/index.html`);
          await browser.eval(`document.documentElement.style.fontSize = ${JSON.stringify(rootPx)}`);
          const gOut = JSON.parse(await browser.eval(HEADER_GEOMETRY_SCRIPT));
          assert.strictEqual(gOut.docOverflow, false, `Overflow logged-out at ${vpW}px with ${label}`);
          assert.deepStrictEqual(gOut.overlaps, [], `Overlap logged-out at ${vpW}px with ${label}: ${JSON.stringify(gOut.overlaps)}`);
          assert.deepStrictEqual(gOut.outOfBounds, [], `Out-of-bounds logged-out at ${vpW}px with ${label}`);
        }
      }

      // 5. Logged-in state across mobile/tablet/desktop viewports + text scaling + authenticated portal headers
      await browser.navigate(`http://127.0.0.1:${fePort}/index.html`);
      await browser.eval(`(() => {
        localStorage.setItem('obms_token', ${JSON.stringify(authToken)});
        localStorage.setItem('obms_user', ${JSON.stringify(JSON.stringify(authUser))});
      })()`);

      for (const vpW of [320, 360, 375, 430, 768, 1024, 1440]) {
        await browser.send('Emulation.setDeviceMetricsOverride', { width: vpW, height: 800, deviceScaleFactor: vpW < 768 ? 2 : 1, mobile: vpW < 768 });
        for (const relUrl of ['/index.html', '/pages/organization-onboarding.html', '/pages/dashboard.html', '/pages/donation.html', '/pages/blood-request.html', '/pages/inventory.html', '/pages/blood-banks.html']) {
          await browser.navigate(`http://127.0.0.1:${fePort}${relUrl}`);
          const authGeo = JSON.parse(await browser.eval(HEADER_GEOMETRY_SCRIPT));
          assert.strictEqual(authGeo.docOverflow, false, `Auth overflow on ${relUrl} at ${vpW}px: ${authGeo.sw} > ${authGeo.vw}`);
          assert.deepStrictEqual(authGeo.overlaps, [], `Auth header overlap on ${relUrl} at ${vpW}px: ${JSON.stringify(authGeo.overlaps)}`);
          assert.deepStrictEqual(authGeo.outOfBounds, [], `Auth header outOfBounds on ${relUrl} at ${vpW}px`);
          assert.deepStrictEqual(authGeo.clipped, [], `Auth header text clipped on ${relUrl} at ${vpW}px`);

          if (relUrl === '/index.html' || relUrl === '/pages/organization-onboarding.html') {
            const authNav = JSON.parse(await browser.eval(`(() => {
              const vis = (el) => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
              return JSON.stringify({
                myPortalVisible: vis(document.querySelector('.nav-actions-auth .nav-portal-btn')),
                logoutVisible: vis(document.querySelector('#navLogoutBtn')),
                drawerMyPortal: !!document.querySelector('#navLinksPublic a[href*="dashboard.html"]'),
                drawerSignOut: !!document.querySelector('#mobileNavLogoutBtn')
              });
            })()`));
            assert.strictEqual(authNav.myPortalVisible, true, `My Portal must stay visible on ${relUrl} at ${vpW}px`);
            assert.strictEqual(authNav.logoutVisible, true, `Logout button must stay visible on ${relUrl} at ${vpW}px`);
            assert.strictEqual(authNav.drawerMyPortal, true, `My Portal must exist in drawer on ${relUrl} at ${vpW}px`);
            assert.strictEqual(authNav.drawerSignOut, true, `Sign Out must exist in drawer on ${relUrl} at ${vpW}px`);
          }
        }
      }

      // Logged-in increased text size (125% / 150%) check on mobile index.html
      for (const [label, rootPx] of [['125% text', '20px'], ['150% text', '24px']]) {
        for (const vpW of [320, 360, 390]) {
          await browser.send('Emulation.setDeviceMetricsOverride', { width: vpW, height: 800, deviceScaleFactor: 2, mobile: true });
          await browser.navigate(`http://127.0.0.1:${fePort}/index.html`);
          await browser.eval(`document.documentElement.style.fontSize = ${JSON.stringify(rootPx)}`);
          const gIn = JSON.parse(await browser.eval(HEADER_GEOMETRY_SCRIPT));
          assert.strictEqual(gIn.docOverflow, false, `Overflow logged-in at ${vpW}px with ${label}`);
          assert.deepStrictEqual(gIn.overlaps, [], `Overlap logged-in at ${vpW}px with ${label}: ${JSON.stringify(gIn.overlaps)}`);
          assert.deepStrictEqual(gIn.outOfBounds, [], `Out-of-bounds logged-in at ${vpW}px with ${label}`);
        }
      }

      assert.strictEqual(browser.exceptions.length, 0);
      assert.strictEqual(browser.consoleErrors.length, 0);
    } finally {
      await browser.eval('localStorage.clear()').catch(() => {});
      await browser.send('Emulation.clearDeviceMetricsOverride');
    }
  });

  test('OBMS 3.3 Organization Onboarding -> Admin Verification -> Hospital Portal & Request Coordination E2E', async () => {
    browser.exceptions = [];
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });

    // 1. Public member registers, applies for Hospital onboarding, remains non-privileged until Admin review
    const hospEmail = `hosp.e2e.${Date.now()}@obms.test`;
    await createUserAccount({
      name: 'Dr. Ananya Rao',
      email: hospEmail,
      phone: '+91 98111 22233',
      password: 'Password@123',
      role: 'USER',
      isVerified: true
    });

    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html`);
    await browser.setValue('#loginEmail', hospEmail);
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');
    await browser.waitForUrlIncludes('dashboard.html');

    await browser.navigate(`http://127.0.0.1:${fePort}/pages/organization-onboarding.html`);
    await browser.setValue('#orgName', 'Sahyadri E2E Hospital');
    await browser.setValue('#orgType', 'HOSPITAL');
    await browser.setValue('#orgOfficialEmail', 'blood@sahyadri-e2e.org');
    await browser.setValue('#orgPhone', '+91 20 2400 1122');
    await browser.setValue('#orgLicenseNumber', 'HOSP-LIC-E2E-77');
    await browser.setValue('#orgCity', 'Pune');
    await browser.setValue('#orgHours', '24 Hours');
    await browser.click('#orgSubmitBtn');
    await browser.waitForText('#myApplicationsContainer', 'PENDING VERIFICATION');

    await browser.eval('window.OBMS_AUTH.logout()');
    await browser.waitForUrlIncludes('login.html');

    // 2. Admin verifies hospital application, checks compact sidebar height & desktop table fit
    await browser.setValue('#loginEmail', 'admin.e2e@obms.test');
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');
    await browser.waitForUrlIncludes('admin.html');

    const adminShellAudit = JSON.parse(await browser.eval(`(() => {
      const sb = document.querySelector('.dashboard-sidebar .sidebar-content');
      return JSON.stringify({
        sidebarHasScroll: sb ? sb.scrollHeight > sb.clientHeight + 2 : false,
        topbarHasHealth: !!document.querySelector('.dashboard-topbar #adminSystemHealthBadge')
      });
    })()`));
    assert.strictEqual(adminShellAudit.sidebarHasScroll, false, 'Admin sidebar at 1366x768 must fit without internal scrollbars');
    assert.strictEqual(adminShellAudit.topbarHasHealth, false, 'Technical DB/Auth badge must not clutter Admin topbar');

    await browser.click('[data-admin-view-target="organizations"]');
    await browser.waitForText('#adminOrganizationsTable', 'Sahyadri E2E Hospital');
    await browser.eval(`(() => {
      const row = Array.from(document.querySelectorAll('#adminOrganizationsTable tr')).find(r => r.innerText.includes('Sahyadri E2E Hospital'));
      row?.querySelector('button')?.click();
    })()`);
    await browser.waitFor(async () => await browser.eval('document.getElementById("adminOrgReviewModal")?.classList.contains("show") === true'));
    await browser.setValue('#orgReviewNoteInput', 'Verified E2E Hospital license.');
    await browser.eval(`Array.from(document.querySelectorAll('#adminOrgReviewModal button')).find(b => b.innerText.includes('Verify'))?.click()`);
    await browser.waitForText('#adminOrganizationsTable', 'VERIFIED');

    await browser.eval('window.OBMS_AUTH.logout()');
    await browser.waitForUrlIncludes('login.html');

    // 3. Verified Hospital Coordinator logs in -> lands on hospital.html -> submits blood requisition & opens Coordination modal
    await browser.setValue('#loginEmail', hospEmail);
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');
    await browser.waitForUrlIncludes('hospital.html');
    await browser.waitForText('#hospWelcomeName', 'Dr. Ananya Rao');

    await browser.eval('window.OBMS_UI.openModal("hospCreateReqModal")');
    await browser.setValue('#hReqGroup', 'AB+');
    await browser.setValue('#hReqUnits', '1');
    await browser.setValue('#hReqHospital', 'Sahyadri E2E Hospital');
    await browser.click('#hospReqSubmitBtn');
    await browser.waitForText('#hospOverviewReqsTable', 'AB+');

    await browser.eval(`document.querySelector('#hospOverviewReqsTable button')?.click()`);
    await browser.waitFor(async () => await browser.eval('document.getElementById("hospReqCoordModal")?.classList.contains("show") === true && document.getElementById("hospReqCoordBody")?.innerText.includes("AB+")'));
    await browser.setValue('#hospThreadMsgInput', 'Please confirm cross-match pickup desk timing.');
    await browser.eval(`document.getElementById('hospThreadForm')?.requestSubmit()`);
    await browser.waitForText('#hospReqCoordBody', 'Please confirm cross-match pickup desk timing.');
    await browser.click('#hospReqCoordModal .modal-close-btn');

    // Audit HOSPITAL role-scoped sidebar on blood-banks.html (no Staff/Admin/Dashboard links leaked!)
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/blood-banks.html`);
    await browser.waitForText('#bloodBanksGrid', 'E2E Verified Medical Bank');
    const hospSidebarCheck = JSON.parse(await browser.eval(`(() => {
      const isShown = (sel) => {
        const el = document.querySelector(sel);
        return Boolean(el && el.closest('li')?.style.display !== 'none');
      };
      return JSON.stringify({
        showsHospitalPortal: isShown('.dashboard-sidebar .sidebar-link[href*="hospital.html"]'),
        hidesStaffPortal: !isShown('.dashboard-sidebar .sidebar-link[href*="staff.html"]'),
        hidesAdminConsole: !isShown('.dashboard-sidebar .sidebar-link[href*="admin.html"]'),
        hidesDashboard: !isShown('.dashboard-sidebar .sidebar-link[href*="dashboard.html"]')
      });
    })()`));
    assert.strictEqual(hospSidebarCheck.showsHospitalPortal, true);
    assert.strictEqual(hospSidebarCheck.hidesStaffPortal, true);
    assert.strictEqual(hospSidebarCheck.hidesAdminConsole, true);
    assert.strictEqual(hospSidebarCheck.hidesDashboard, true);

    await browser.eval('window.OBMS_AUTH.logout()');
    await browser.waitForUrlIncludes('login.html');

    // 4. Admin opens Organization Operations to inspect verified hospital operations without impersonation
    await browser.setValue('#loginEmail', 'admin.e2e@obms.test');
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');
    await browser.waitForUrlIncludes('admin.html');
    await browser.click('[data-admin-view-target="org-operations"]');
    await browser.waitForText('#orgOperationsSection', 'Administrator Governance Inspection (Role: ADMIN)');
    await browser.waitForText('#adminOrgOpsSelect', 'Sahyadri E2E Hospital');
    await browser.waitForText('#adminOrgOpsBody', 'AB+');
    await browser.eval('window.OBMS_AUTH.logout()');
    await browser.waitForUrlIncludes('login.html');
    await browser.send('Emulation.clearDeviceMetricsOverride');
    assert.strictEqual(browser.exceptions.length, 0);
  });

  test('OBMS v4.0.1 — Three-Option Registration Accessibility (Individual, Hospital, Blood Bank) across Landing, Mobile Nav, Login & Onboarding', async () => {
    // 1. Desktop landing page displays all 3 registration pathways cleanly
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await browser.navigate(`http://127.0.0.1:${fePort}/`);
    await browser.waitForText('#landingRegistrationChoices', 'Hospital');
    const landingPaths = JSON.parse(await browser.eval(`JSON.stringify({
      hasIndividual: !!document.getElementById('landingRegIndividualBtn'),
      hasHospital: !!document.getElementById('landingRegHospitalBtn'),
      hasBloodBank: !!document.getElementById('landingRegBloodBankBtn')
    })`));
    assert.deepStrictEqual(landingPaths, { hasIndividual: true, hasHospital: true, hasBloodBank: true });

    // 2. Mobile nav drawer (375px) surfaces Individual, Hospital & Blood Bank without overlap
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await browser.click('.mobile-toggle-btn');
    await browser.waitFor(async () => await browser.eval('document.getElementById("navLinksPublic")?.classList.contains("open") === true'));
    const mobileLinks = JSON.parse(await browser.eval(`JSON.stringify({
      individual: !!document.querySelector('#navLinksPublic a[href*="type=individual"]'),
      hospital: !!document.querySelector('#navLinksPublic a[href*="type=hospital"]'),
      bloodBank: !!document.querySelector('#navLinksPublic a[href*="type=blood_bank"]')
    })`));
    assert.deepStrictEqual(mobileLinks, { individual: true, hospital: true, bloodBank: true });

    // 3. Clicking Hospital registration route selects Hospital card, shows 6-step roadmap, dedicated Hospital fields & hides personal donor fields
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/register.html?type=hospital`);
    await browser.waitForText('#registerAccountTypeGrid', 'Hospital');
    const regHospitalState = JSON.parse(await browser.eval(`JSON.stringify({
      hospitalActive: document.getElementById('regOptHospital')?.classList.contains('active'),
      individualHidden: document.getElementById('individualRegistrationPanel')?.classList.contains('d-none'),
      instShown: !document.getElementById('institutionalRegistrationPanel')?.classList.contains('d-none'),
      licValidHidden: document.getElementById('instLicenseValidUntilWrap')?.classList.contains('d-none'),
      licLabel: document.getElementById('instLicenseLabel')?.textContent || '',
      roadmapVisible: !document.getElementById('orgOnboardingRoadmap')?.classList.contains('d-none'),
      roadmapText: document.getElementById('orgOnboardingRoadmap')?.innerText || '',
      loginHref: document.querySelector('.auth-footer a[href*="login.html"]')?.getAttribute('href') || '',
      noOverflow: document.documentElement.scrollWidth <= window.innerWidth
    })`));
    assert.strictEqual(regHospitalState.hospitalActive, true);
    assert.strictEqual(regHospitalState.individualHidden, true);
    assert.strictEqual(regHospitalState.instShown, true);
    assert.strictEqual(regHospitalState.licValidHidden, true);
    assert.match(regHospitalState.licLabel, /Hospital Registration Number/i);
    assert.strictEqual(regHospitalState.roadmapVisible, true);
    assert.match(regHospitalState.roadmapText, /Hospital Info/i);
    assert.match(regHospitalState.loginHref, /organization-onboarding\.html/);
    assert.strictEqual(regHospitalState.noOverflow, true);

    // 4. Switching interactively to Blood Bank updates URL ?type=blood_bank, roadmap & reveals Licence Validity Date
    await browser.click('#regOptBloodBank');
    const regBankState = JSON.parse(await browser.eval(`JSON.stringify({
      urlSearch: window.location.search,
      bankActive: document.getElementById('regOptBloodBank')?.classList.contains('active'),
      licValidShown: !document.getElementById('instLicenseValidUntilWrap')?.classList.contains('d-none'),
      licLabel: document.getElementById('instLicenseLabel')?.textContent || '',
      roadmapText: document.getElementById('orgOnboardingRoadmap')?.innerText || '',
      loginHref: document.querySelector('.auth-footer a[href*="login.html"]')?.getAttribute('href') || ''
    })`));
    assert.match(regBankState.urlSearch, /type=blood_bank/i);
    assert.strictEqual(regBankState.bankActive, true);
    assert.strictEqual(regBankState.licValidShown, true);
    assert.match(regBankState.licLabel, /Blood Bank Licence Number/i);
    assert.match(regBankState.roadmapText, /Blood Bank Info/i);
    assert.match(regBankState.loginHref, /BLOOD_BANK/);

    // Switch back to Individual & verify 375px mobile fit and zero overflow
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await browser.click('#regOptIndividual');
    const regMobileState = JSON.parse(await browser.eval(`JSON.stringify({
      urlSearch: window.location.search,
      individualShown: !document.getElementById('individualRegistrationPanel')?.classList.contains('d-none'),
      instHidden: document.getElementById('institutionalRegistrationPanel')?.classList.contains('d-none'),
      noOverflow: document.documentElement.scrollWidth <= window.innerWidth
    })`));
    assert.match(regMobileState.urlSearch, /type=individual/i);
    assert.strictEqual(regMobileState.individualShown, true);
    assert.strictEqual(regMobileState.instHidden, true);
    assert.strictEqual(regMobileState.noOverflow, true);

    // 5. Institutional Step 1 -> Step 2 Account-Bound Draft Preservation & Explicit Confirmation on organization-onboarding.html
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    const existingEmail = 'auto.hosp.v402@obms.test';
    const unintendedEmail = 'unintended.v402@obms.test';
    await createUserAccount({
      name: 'Dr. Existing Rep',
      email: existingEmail,
      phone: '+919800040200',
      password: 'Password@123',
      role: 'USER',
      isVerified: true,
      actorId: 'E2E_SEED'
    });
    await createUserAccount({
      name: 'Wrong User',
      email: unintendedEmail,
      phone: '+919800040201',
      password: 'Password@123',
      role: 'USER',
      isVerified: true,
      actorId: 'E2E_SEED'
    });
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/register.html?type=hospital`);
    await browser.setValue('#instName', 'Sahyadri V402 Medical Centre');
    await browser.setValue('#instSubType', 'MULTI_SPECIALTY');
    await browser.setValue('#instLicenseNumber', 'MH-CEA-2026-402');
    await browser.setValue('#instAuthority', 'Maharashtra Health Authority');
    await browser.setValue('#instOfficialEmail', 'desk@sahyadri402.org');
    await browser.setValue('#instPhone', '+91 20 2600 4020');
    await browser.setValue('#instStreet', '18 Senapati Bapat Road');
    await browser.setValue('#instCity', 'Pune');
    await browser.setValue('#instDistrict', 'Pune');
    await browser.setValue('#instState', 'Maharashtra');
    await browser.setValue('#instPincode', '411004');
    await browser.setValue('#instHours', '24 Hours Emergency');
    await browser.click('#instStep1NextBtn');
    await browser.waitFor(async () => await browser.eval('!document.getElementById("instStep2Form")?.classList.contains("d-none")'));
    await browser.waitForText('#instDraftSummaryName', 'Sahyadri V402 Medical Centre');

    // Bind draft explicitly to existingEmail before existing-account sign-in
    await browser.setValue('#repEmail', existingEmail);
    await browser.click('#instUseExistingAccountBtn');
    await browser.waitForUrlIncludes('login.html');
    await browser.waitFor(() => browser.eval('Boolean(document.getElementById("loginEmail"))'));
    const onboardingLoginUrl = await browser.eval('window.location.href');

    // Security check: if an unintended account signs in on this browser, draft is withheld and NOT submitted
    await browser.setValue('#loginEmail', unintendedEmail);
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');
    await browser.waitForUrlIncludes('organization-onboarding.html');
    await browser.waitFor(async () => await browser.eval(`(() => {
      const n = document.getElementById("foreignDraftNotice");
      return Boolean(n && !n.classList.contains("d-none") && getComputedStyle(n).display !== "none");
    })()`));
    const unintendedConfirmShown = await browser.eval(`(() => {
      const c = document.getElementById("pendingDraftConfirmCard");
      return Boolean(c && (!c.classList.contains("d-none") || getComputedStyle(c).display !== "none"));
    })()`);
    assert.strictEqual(unintendedConfirmShown, false, 'Unintended user must NEVER see or submit another rep draft');
    await browser.eval('window.OBMS_AUTH.logout()');
    await browser.waitForUrlIncludes('login.html');

    // Now the intended representative opens the onboarding login URL -> sees pre-filled Confirmation Card -> clicks Confirm & Submit
    await browser.navigate(onboardingLoginUrl);
    await browser.waitFor(() => browser.eval('Boolean(document.getElementById("loginEmail"))'));
    await browser.setValue('#loginEmail', existingEmail);
    await browser.setValue('#loginPassword', 'Password@123');
    await browser.click('#loginSubmitBtn');
    await browser.waitForUrlIncludes('organization-onboarding.html');
    await browser.waitFor(async () => await browser.eval(`(() => {
      const c = document.getElementById("pendingDraftConfirmCard");
      return Boolean(c && !c.classList.contains("d-none") && getComputedStyle(c).display !== "none");
    })()`));
    const intendedForeignHidden = await browser.eval(`(() => {
      const n = document.getElementById("foreignDraftNotice");
      return Boolean(n && n.classList.contains("d-none") && getComputedStyle(n).display === "none");
    })()`);
    assert.strictEqual(intendedForeignHidden, true, 'Foreign draft notice must stay hidden for intended account');
    await browser.waitForText('#pendingDraftConfirmCard', 'Sahyadri V402 Medical Centre');
    await browser.click('#confirmSubmitDraftBtn');
    await browser.waitForText('#myApplicationsContainer', 'Sahyadri V402 Medical Centre');
    await browser.waitForText('#myApplicationsContainer', 'PENDING');

    await browser.eval('window.OBMS_AUTH.logout()');
    await browser.waitForUrlIncludes('login.html');

    // 6. Login page surfaces the 3-option quick bar alongside recovery & auth forms
    await browser.navigate(`http://127.0.0.1:${fePort}/pages/login.html`);
    await browser.waitForText('.auth-quick-options', 'Blood Bank');
    const loginQuickCount = await browser.eval('document.querySelectorAll(".auth-quick-options a").length');
    assert.strictEqual(loginQuickCount, 3);
    assert.strictEqual(browser.exceptions.length, 0);
  });
});
