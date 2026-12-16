const { describe, it } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const app = require('../src/app');
const { generateToken, verifyToken } = require('../src/utils/jwt');

describe('Authentication & System APIs', () => {

  it('GET /api/health - should return 200 and system running message', async () => {
    const res = await request(app).get('/api/health');
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.message, 'OBMS API is running');
  });

  it('POST /api/auth/register - should return 400 when required fields are missing', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({});

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
    assert.ok(Array.isArray(res.body.errors));
    assert.ok(res.body.errors.length > 0);
  });

  it('POST /api/auth/register - should return 400 for invalid email format', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'John Doe',
        email: 'invalid-email-format',
        phone: '9876543210',
        password: 'Password123',
        role: 'DONOR'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
    const emailError = res.body.errors.find(e => e.field === 'email');
    assert.ok(emailError);
  });

  it('POST /api/auth/register - should return 400 for password less than 6 characters', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'John Doe',
        email: 'test@example.com',
        phone: '9876543210',
        password: '123',
        role: 'DONOR'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
    const passwordError = res.body.errors.find(e => e.field === 'password');
    assert.ok(passwordError);
  });

  it('POST /api/auth/register - should return 400 for invalid role', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'John Doe',
        email: 'test@example.com',
        phone: '9876543210',
        password: 'Password123',
        role: 'INVALID_ROLE'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
  });

  it('POST /api/auth/login - should return 400 when email or password is missing', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'test@example.com' });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
  });

  it('GET /api/auth/profile - should return 401 when no token is provided', async () => {
    const res = await request(app).get('/api/auth/profile');
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.success, false);
  });

  it('GET /api/auth/profile - should return 401 when invalid token is provided', async () => {
    const res = await request(app)
      .get('/api/auth/profile')
      .set('Authorization', 'Bearer invalid_mock_token_123');

    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.success, false);
  });

  it('JWT Utility - should generate and accurately decode a valid token', () => {
    const payload = { id: 99, email: 'test@obms.org', role: 'DONOR', name: 'Tester' };
    const token = generateToken(payload);
    assert.ok(typeof token === 'string');

    const decoded = verifyToken(token);
    assert.strictEqual(decoded.id, payload.id);
    assert.strictEqual(decoded.email, payload.email);
    assert.strictEqual(decoded.role, payload.role);
  });

  it('Role Authorization - should reject unauthorized role with 403 Forbidden', async () => {
    const donorToken = generateToken({ id: 10, email: 'donor@test.com', role: 'DONOR' });

    // Admin dashboard requires ADMIN role
    const res = await request(app)
      .get('/api/admin/dashboard')
      .set('Authorization', `Bearer ${donorToken}`);

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.success, false);
    assert.ok(res.body.message.includes('not authorized'));
  });

  it('POST /api/auth/register - successfully registers a new donor user', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Suresh Raina',
        email: 'suresh.raina@example.com',
        phone: '+91 98765 22222',
        password: 'Password123',
        role: 'DONOR',
        bloodGroup: 'B+'
      });

    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(res.body.success, true);
    assert.ok(res.body.data.token);
    assert.strictEqual(res.body.data.user.email, 'suresh.raina@example.com');
    assert.strictEqual(res.body.data.user.role, 'DONOR');
  });

  it('POST /api/auth/login - successfully logs in an existing user with valid credentials', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'donor@obms.org',
        password: 'TestPass@123'
      });

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.success, true);
    assert.ok(res.body.data.token);
    assert.strictEqual(res.body.data.user.role, 'DONOR');
  });

});

describe('Frontend returnUrl Open-Redirect Security Validation', () => {
  const obmsAuth = require('../../Frontend/assets/js/auth');
  const ORIGIN = 'http://localhost:5500';

  it('accepts valid internal OBMS URLs and preserves query parameters and fragments as absolute same-origin URLs', () => {
    assert.strictEqual(
      obmsAuth.validateReturnUrl('/', 'DONOR', ORIGIN),
      `${ORIGIN}/`
    );
    assert.strictEqual(
      obmsAuth.validateReturnUrl('/index.html?from=hero#stats', 'DONOR', ORIGIN),
      `${ORIGIN}/index.html?from=hero#stats`
    );
    assert.strictEqual(
      obmsAuth.validateReturnUrl('/pages/donor.html', 'DONOR', ORIGIN),
      `${ORIGIN}/pages/donor.html`
    );
    assert.strictEqual(
      obmsAuth.validateReturnUrl('/pages/donor.html?tab=appointments&blood=O%2B#upcoming', 'DONOR', ORIGIN),
      `${ORIGIN}/pages/donor.html?tab=appointments&blood=O%2B#upcoming`
    );
    assert.strictEqual(
      obmsAuth.validateReturnUrl(`${ORIGIN}/pages/inventory.html?city=Mumbai#results`, 'RECIPIENT', ORIGIN),
      `${ORIGIN}/pages/inventory.html?city=Mumbai#results`
    );
    assert.strictEqual(
      obmsAuth.validateReturnUrl('/pages/admin.html?view=audit-logs#latest', 'ADMIN', ORIGIN),
      `${ORIGIN}/pages/admin.html?view=audit-logs#latest`
    );
  });

  it('rejects external URLs and protocol-relative URLs', () => {
    const vectors = [
      'https://evil.com/pages/donor.html',
      'http://evil.com/',
      'https://localhost:5500@evil.com/pages/donor.html',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      '//evil.com',
      '//evil.com/pages/donor.html',
      '//localhost:5500/pages/donor.html',
      '///evil.com',
      '////evil.com/pages/donor.html'
    ];
    for (const v of vectors) {
      assert.strictEqual(obmsAuth.validateReturnUrl(v, 'ADMIN', ORIGIN), null, `Expected rejection for ${v}`);
      assert.strictEqual(
        obmsAuth.resolveRedirectDestination('ADMIN', v, ORIGIN),
        `${ORIGIN}/pages/admin.html`
      );
    }
  });

  it('rejects backslash, ASCII control-character, and whitespace-based bypasses', () => {
    const vectors = [
      '/\\evil.com',
      '/\\\\evil.com',
      '\\/evil.com',
      '\\evil.com',
      '\\\\evil.com',
      '/pages\\donor.html',
      '/\t/evil.com',
      '/\n/evil.com',
      '/\r/evil.com',
      '/\t\\evil.com',
      '/\x00/evil.com',
      '/pages/donor.html?tab=\t1',
      '/pages/donor.html?tab=%09',
      '/pages/donor.html?tab=%0a',
      '/pages/donor.html?tab=%0d%0a',
      ' /pages/donor.html',
      '/pages/donor.html ',
      '\t/pages/donor.html',
      '/pages/\u00a0donor.html'
    ];
    for (const v of vectors) {
      assert.strictEqual(obmsAuth.validateReturnUrl(v, 'ADMIN', ORIGIN), null, `Expected rejection for ${JSON.stringify(v)}`);
    }
  });

  it('rejects percent-encoded path tricks, repeatedly encoded malicious inputs, and malformed URLs', () => {
    const vectors = [
      '%2Fpages%2Fdonor.html',
      '%2F%2Fevil.com',
      '%252F%252Fevil.com',
      '/%252F%252Fevil.com',
      '/pages/%2fdonor.html',
      '/pages/%64onor.html',
      '/pages/donor.html?next=%252F%252Fevil.com',
      '/pages/donor.html?next=%255cevil.com',
      '/pages/donor.html#%2509%252Fevil.com',
      '/pages/donor.html?bad=%ZZ',
      '/pages/donor.html?bad=%E0%A4%A',
      '/pages/donor.html?bad=\ufffd',
      'donor.html',
      'pages/donor.html',
      'http://[::1/pages/donor.html'
    ];
    for (const v of vectors) {
      assert.strictEqual(obmsAuth.validateReturnUrl(v, 'ADMIN', ORIGIN), null, `Expected rejection for ${v}`);
    }
  });

  it('rejects same-origin URLs containing unsafe double-slash paths, dot-segments, auth loops, or unknown routes', () => {
    const vectors = [
      `${ORIGIN}/pages//donor.html`,
      `${ORIGIN}//pages/donor.html`,
      `${ORIGIN}///pages/donor.html`,
      '/pages//donor.html',
      '/pages///donor.html',
      '/pages/../index.html',
      '/pages/./donor.html',
      '/pages/login.html',
      '/pages/register.html',
      '/pages/forgot-password.html',
      '/pages/index.html',
      '/assets/js/auth.js',
      '/api/admin/dashboard',
      '/unknown-page.html'
    ];
    for (const v of vectors) {
      assert.strictEqual(obmsAuth.validateReturnUrl(v, 'ADMIN', ORIGIN), null, `Expected rejection for ${v}`);
    }
  });

  it('enforces role authorization on returnUrl and falls back to the appropriate role dashboard', () => {
    assert.strictEqual(obmsAuth.validateReturnUrl('/pages/admin.html', 'DONOR', ORIGIN), null);
    assert.strictEqual(obmsAuth.validateReturnUrl('/pages/admin.html', 'USER', ORIGIN), null);
    assert.strictEqual(obmsAuth.validateReturnUrl('/pages/admin.html', 'STAFF', ORIGIN), null);
    assert.strictEqual(obmsAuth.validateReturnUrl('/pages/staff.html', 'RECIPIENT', ORIGIN), null);
    assert.strictEqual(obmsAuth.validateReturnUrl('/pages/staff.html', 'USER', ORIGIN), null);
    assert.strictEqual(obmsAuth.validateReturnUrl('/pages/donor.html', 'HOSPITAL', ORIGIN), null);
    assert.strictEqual(obmsAuth.validateReturnUrl('/pages/donation.html', 'HOSPITAL', ORIGIN), null);
    assert.strictEqual(obmsAuth.validateReturnUrl('/pages/donor.html', null, ORIGIN), null);

    // Unified public roles access both donation & blood request destinations cleanly
    assert.strictEqual(
      obmsAuth.validateReturnUrl('/pages/donor.html', 'RECIPIENT', ORIGIN),
      `${ORIGIN}/pages/donor.html`
    );
    assert.strictEqual(
      obmsAuth.validateReturnUrl('/pages/donation.html', 'USER', ORIGIN),
      `${ORIGIN}/pages/donation.html`
    );
    assert.strictEqual(
      obmsAuth.validateReturnUrl('/pages/blood-request.html', 'DONOR', ORIGIN),
      `${ORIGIN}/pages/blood-request.html`
    );

    // Public destinations remain accessible across authenticated roles
    assert.strictEqual(
      obmsAuth.resolveRedirectDestination('RECIPIENT', '/pages/blood-banks.html?city=Pune', ORIGIN),
      `${ORIGIN}/pages/blood-banks.html?city=Pune`
    );

    // Missing/empty/unauthorized returnUrl falls back to each role's canonical dashboard
    assert.strictEqual(obmsAuth.resolveRedirectDestination('USER', '', ORIGIN), `${ORIGIN}/pages/dashboard.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('DONOR', '', ORIGIN), `${ORIGIN}/pages/dashboard.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('DONOR', null, ORIGIN), `${ORIGIN}/pages/dashboard.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('DONOR', '/pages/admin.html', ORIGIN), `${ORIGIN}/pages/dashboard.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('ADMIN', null, ORIGIN), `${ORIGIN}/pages/admin.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('STAFF', 'https://evil.com', ORIGIN), `${ORIGIN}/pages/staff.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('BLOOD_BANK', '//evil.com', ORIGIN), `${ORIGIN}/pages/staff.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('RECIPIENT', '/pages/staff.html', ORIGIN), `${ORIGIN}/pages/dashboard.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('HOSPITAL', '/\\evil.com', ORIGIN), `${ORIGIN}/pages/hospital.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('UNKNOWN_ROLE', null, ORIGIN), `${ORIGIN}/pages/dashboard.html`);
  });
});

describe('Frontend Environment Config, Script Ordering & Cold-Start Resilience', () => {
  const fs = require('fs');
  const path = require('path');
  const feConfig = require('../../Frontend/assets/js/config');
  const feApi = require('../../Frontend/assets/js/api');

  it('resolves environment API base URLs safely and preserves explicit overrides without duplicate /api', () => {
    assert.strictEqual(
      feConfig.resolveApiBaseUrl({ location: { hostname: 'localhost' } }),
      'http://localhost:5000/api'
    );
    assert.strictEqual(
      feConfig.resolveApiBaseUrl({ location: { hostname: '127.0.0.1' } }),
      'http://localhost:5000/api'
    );
    assert.strictEqual(
      feConfig.resolveApiBaseUrl({ location: { hostname: 'obms-d42fd.web.app' } }),
      'https://obms-backend-0k6j.onrender.com/api'
    );
    assert.strictEqual(
      feConfig.resolveApiBaseUrl({ location: { hostname: 'obms-d42fd.firebaseapp.com' } }),
      'https://obms-backend-0k6j.onrender.com/api'
    );
    assert.strictEqual(
      feConfig.resolveApiBaseUrl({ location: { hostname: 'custom.example.org' } }),
      '/api'
    );

    // Explicit runtime overrides (e.g., E2E or emulator ports) are preserved and deduplicated
    assert.strictEqual(
      feConfig.resolveApiBaseUrl({
        OBMS_API_BASE_URL: 'http://127.0.0.1:49123/api',
        location: { hostname: 'obms-d42fd.web.app' }
      }),
      'http://127.0.0.1:49123/api'
    );
    assert.strictEqual(
      feConfig.resolveApiBaseUrl({
        OBMS_API_BASE_URL: 'https://obms-backend-0k6j.onrender.com/api/api/',
        location: { hostname: 'obms-d42fd.web.app' }
      }),
      'https://obms-backend-0k6j.onrender.com/api'
    );
  });

  it('prevents duplicate /api segments in buildApiUrl across all endpoint forms', () => {
    assert.strictEqual(
      feApi.buildApiUrl('https://obms-backend-0k6j.onrender.com/api', '/api/health'),
      'https://obms-backend-0k6j.onrender.com/api/health'
    );
    assert.strictEqual(
      feApi.buildApiUrl('https://obms-backend-0k6j.onrender.com/api/', 'public/stats'),
      'https://obms-backend-0k6j.onrender.com/api/public/stats'
    );
    assert.strictEqual(
      feApi.buildApiUrl('https://obms-backend-0k6j.onrender.com/api/api', '/auth/config'),
      'https://obms-backend-0k6j.onrender.com/api/auth/config'
    );
    assert.strictEqual(feApi.isIdempotentReadMethod('GET'), true);
    assert.strictEqual(feApi.isIdempotentReadMethod('HEAD'), true);
    assert.strictEqual(feApi.isIdempotentReadMethod('POST'), false);
    assert.strictEqual(feApi.isIdempotentReadMethod('PUT'), false);
    assert.strictEqual(feApi.isIdempotentReadMethod('DELETE'), false);
  });

  it('loads Frontend/assets/js/config.js before api.js and auth.js in every HTML entry point', () => {
    const frontendDir = path.resolve(__dirname, '..', '..', 'Frontend');
    const htmlFiles = [
      path.join(frontendDir, 'index.html'),
      ...fs.readdirSync(path.join(frontendDir, 'pages')).map((f) => path.join(frontendDir, 'pages', f))
    ];

    for (const file of htmlFiles) {
      const html = fs.readFileSync(file, 'utf8');
      const srcs = [...html.matchAll(/<script[^>]*src=["']([^"']+)["'][^>]*>/gi)].map((m) => m[1]);
      const cfgIdx = srcs.findIndex((s) => /assets\/js\/config\.js(\?|$)/.test(s));
      const apiIdx = srcs.findIndex((s) => /assets\/js\/api\.js(\?|$)/.test(s));
      const authIdx = srcs.findIndex((s) => /assets\/js\/auth\.js(\?|$)/.test(s));
      assert.ok(cfgIdx !== -1, `Expected config.js script in ${file}`);
      assert.ok(apiIdx > cfgIdx, `Expected config.js before api.js in ${file}`);
      assert.ok(authIdx > cfgIdx, `Expected config.js before auth.js in ${file}`);
    }
  });

  it('requires consistent release-matched asset version identifiers across HTML entry points and safe Firebase cache headers', () => {
    const repoRoot = path.resolve(__dirname, '..', '..');
    const frontendDir = path.join(repoRoot, 'Frontend');
    const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
    const releaseMatch = readme.match(/^#\s+OBMS\s+[^\n]*\(v([^)]+)\)/m);
    assert.ok(releaseMatch, 'Expected release version header (vX.Y.Z) in README.md');
    const expectedAssetVersion = releaseMatch[1].trim();

    const htmlFiles = [
      path.join(frontendDir, 'index.html'),
      ...fs
        .readdirSync(path.join(frontendDir, 'pages'))
        .filter((f) => f.endsWith('.html'))
        .sort()
        .map((f) => path.join(frontendDir, 'pages', f))
    ];
    assert.strictEqual(htmlFiles.length, 17, 'Expected all 17 HTML entry points');

    for (const file of htmlFiles) {
      const htmlDir = path.dirname(file);
      const html = fs.readFileSync(file, 'utf8');
      const assetRefs = [...html.matchAll(/(?:href|src)=["']([^"']+\.(?:css|js)(?:\?[^"']*)?)["']/gi)].map((m) => m[1]);
      for (const ref of assetRefs) {
        if (/^https?:\/\//i.test(ref)) continue;
        const [cleanRel, qs] = ref.split('?');
        assert.strictEqual(
          qs,
          `v=${expectedAssetVersion}`,
          `Expected release-matched ?v=${expectedAssetVersion} on ${ref} in ${path.relative(repoRoot, file)}`
        );
        assert.ok(
          fs.existsSync(path.resolve(htmlDir, cleanRel)),
          `Missing referenced frontend asset ${cleanRel} in ${path.relative(repoRoot, file)}`
        );
      }
    }

    const fb = JSON.parse(fs.readFileSync(path.join(repoRoot, 'firebase.json'), 'utf8'));
    const rules = fb?.hosting?.headers || [];
    const findCacheControl = (source) => {
      const rule = rules.find((r) => r.source === source);
      const hdr = rule?.headers?.find((h) => String(h.key).toLowerCase() === 'cache-control');
      return hdr ? hdr.value : null;
    };

    assert.match(findCacheControl('/') || '', /no-cache.*must-revalidate/i, 'Root path must revalidate HTML');
    assert.match(findCacheControl('**/*.html') || '', /no-cache.*must-revalidate/i, 'HTML routes must revalidate');

    const cfgIdx = rules.findIndex((r) => r.source === '/assets/js/config.js');
    const jsIdx = rules.findIndex((r) => r.source === '/assets/js/**/*.js');
    const cssIdx = rules.findIndex((r) => r.source === '/assets/css/**/*.css');
    assert.ok(cssIdx !== -1 && jsIdx !== -1, 'CSS/JS static asset cache rules must exist');
    assert.ok(cfgIdx > jsIdx, 'config.js no-store rule must follow JS static asset cache rule');
    assert.match(findCacheControl('/assets/js/config.js') || '', /no-store/i, 'config.js must retain no-store');

    for (const r of rules) {
      const cc = r.headers?.find((h) => String(h.key).toLowerCase() === 'cache-control')?.value || '';
      assert.strictEqual(/immutable/i.test(cc), false, `Must not set unsafe immutable cache header on ${r.source}`);
      const maxAgeMatch = cc.match(/max-age=(\d+)/i);
      if (maxAgeMatch) {
        assert.ok(
          Number(maxAgeMatch[1]) <= 86400,
          `Static asset cache lifetime on ${r.source} must remain conservative (<= 86400s), got ${maxAgeMatch[1]}s`
        );
      }
    }
  });

  it('retries remote idempotent GET on gateway 502 wake-up but never retries non-idempotent writes', async () => {
    const origFetch = global.fetch;
    const origWindow = global.window;
    const origLocalStorage = global.localStorage;
    feApi.CONFIG.COLD_START_RETRY_DELAY_MS = 10;

    try {
      global.localStorage = { getItem: () => null };
      global.window = { OBMS_API_BASE_URL: 'https://obms-backend-0k6j.onrender.com/api' };

      // 1. Remote GET retries once on non-JSON 502 wake-up and succeeds
      let getCalls = 0;
      global.fetch = async () => {
        getCalls += 1;
        if (getCalls === 1) {
          return {
            ok: false,
            status: 502,
            statusText: 'Bad Gateway',
            headers: { get: () => null },
            json: async () => {
              throw new Error('non-json gateway page');
            }
          };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ success: true, data: { registeredDonors: 2 } })
        };
      };

      const stats = await feApi.getPublicStats();
      assert.strictEqual(getCalls, 2);
      assert.strictEqual(stats.registeredDonors, 2);

      // 2. Non-idempotent POST must NEVER be automatically retried even on transient failure
      let postCalls = 0;
      global.fetch = async () => {
        postCalls += 1;
        throw new Error('socket hang up');
      };

      await assert.rejects(
        () => feApi.apiRequest('/blood-requests', { method: 'POST', body: { unitsRequired: 1 }, skipAuth: true }),
        /wake from inactivity|Unable to reach/i
      );
      assert.strictEqual(postCalls, 1, 'Non-idempotent POST write must never retry automatically');
    } finally {
      global.fetch = origFetch;
      global.window = origWindow;
      global.localStorage = origLocalStorage;
      feApi.CONFIG.COLD_START_RETRY_DELAY_MS = 1500;
    }
  });
});
