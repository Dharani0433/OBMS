const fs = require('fs');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { applicationDefault } = require('firebase-admin/app');

const execFileAsync = promisify(execFile);

const REQUIRED_RECOVERY_GCP_PERMISSIONS = Object.freeze([
  'datastore.entities.get',
  'datastore.entities.create',
  'datastore.entities.update',
  'firebaseauth.users.get',
  'firebaseauth.users.update'
]);

function maskEmail(email = '') {
  const s = String(email || '').trim();
  const atIdx = s.indexOf('@');
  if (atIdx <= 0) return s ? '***' : '';
  const local = s.slice(0, atIdx);
  const domain = s.slice(atIdx + 1);
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}

function parseAllowlist(raw = '') {
  return String(raw || '')
    .split(/[\s,;]+/)
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.includes('@'));
}

function isServiceAccountPrincipal(email = '') {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return true;
  if (normalized.endsWith('.gserviceaccount.com')) return true;
  if (normalized.includes('firebase-adminsdk')) return true;
  if (normalized === 'service_account') return true;
  return false;
}

function inspectCredentialFileForServiceAccount(env = process.env) {
  const credPath = String(env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  if (!credPath) return;
  try {
    const raw = fs.readFileSync(credPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed.type === 'service_account' || isServiceAccountPrincipal(parsed.client_email)) {
      const err = new Error(
        'Recovery rejected: GOOGLE_APPLICATION_CREDENTIALS points to a shared service account key. Authenticated human operator ADC is required.'
      );
      err.code = 'SERVICE_ACCOUNT_FORBIDDEN';
      throw err;
    }
  } catch (e) {
    if (e.code === 'SERVICE_ACCOUNT_FORBIDDEN') throw e;
  }
}

async function defaultTokenVerifier(accessToken) {
  const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`);
  if (!res.ok) {
    const err = new Error(`Google tokeninfo verification failed with HTTP ${res.status}`);
    err.code = 'TOKENINFO_FAILED';
    throw err;
  }
  return res.json();
}

async function defaultIamPermissionVerifier(accessToken, projectId, permissions = REQUIRED_RECOVERY_GCP_PERMISSIONS) {
  const url = `https://cloudresourcemanager.googleapis.com/v1/projects/${encodeURIComponent(projectId)}:testIamPermissions`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ permissions })
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const err = new Error(
      `GCP IAM permission verification failed on project '${projectId}' (HTTP ${res.status}): ${body?.error?.message || res.statusText}`
    );
    err.code = 'IAM_CHECK_FAILED';
    throw err;
  }
  const data = await res.json();
  return Array.isArray(data.permissions) ? data.permissions : [];
}

async function resolveVerifiedGooglePrincipal({
  env = process.env,
  adminApp = null,
  tokenVerifier = defaultTokenVerifier
} = {}) {
  inspectCredentialFileForServiceAccount(env);

  if (env.OBMS_TEST_OPERATOR_EMAIL && env.NODE_ENV === 'test') {
    const em = String(env.OBMS_TEST_OPERATOR_EMAIL).trim().toLowerCase();
    return {
      email: em,
      emailVerified: true,
      accessToken: 'test-access-token',
      source: 'test-injected'
    };
  }

  let accessToken = null;
  try {
    let cred = null;
    if (adminApp && typeof adminApp.credential?.applicationDefault === 'function') {
      cred = adminApp.credential.applicationDefault();
    } else if (typeof applicationDefault === 'function') {
      cred = applicationDefault();
    }
    if (cred) {
      const tokenObj = await cred.getAccessToken();
      accessToken = tokenObj && tokenObj.access_token ? tokenObj.access_token : null;
    }
  } catch (_) {}

  if (!accessToken) {
    const err = new Error(
      'Unable to resolve verified Application Default Credentials access token. Sign in with `gcloud auth application-default login` as an authorized operator.'
    );
    err.code = 'ADC_UNAVAILABLE';
    throw err;
  }

  const info = await tokenVerifier(accessToken);
  const email = String(info.email || '').trim().toLowerCase();
  const verified = info.email_verified === true || String(info.email_verified).toLowerCase() === 'true';

  if (!email || !verified) {
    const err = new Error(
      'Recovery rejected: active ADC credential does not resolve to a verified Google user email (possible service account or scoped credential without email scope).'
    );
    err.code = 'UNVERIFIED_PRINCIPAL';
    throw err;
  }

  if (isServiceAccountPrincipal(email)) {
    const err = new Error(`Recovery rejected: principal ${maskEmail(email)} is a service account, not a human operator.`);
    err.code = 'SERVICE_ACCOUNT_FORBIDDEN';
    throw err;
  }

  // Cross-check active gcloud CLI account when available (defends against mismatched local env)
  try {
    const { stdout } = await execFileAsync('gcloud', ['auth', 'list', '--filter=status:ACTIVE', '--format=value(account)'], {
      timeout: 4000
    });
    const activeCli = String(stdout || '').trim().toLowerCase().split(/\r?\n/)[0] || '';
    if (activeCli && isServiceAccountPrincipal(activeCli)) {
      const err = new Error('Recovery rejected: active gcloud CLI identity is a service account.');
      err.code = 'SERVICE_ACCOUNT_FORBIDDEN';
      throw err;
    }
  } catch (cliErr) {
    if (cliErr.code === 'SERVICE_ACCOUNT_FORBIDDEN') throw cliErr;
  }

  return { email, emailVerified: true, accessToken, source: 'oauth2-tokeninfo' };
}

async function assertAuthorizedRecoveryOperator({
  env = process.env,
  confirmProject = '',
  expectedProject = 'obms-d42fd',
  approvalRef = '',
  reason = '',
  requireApproval = true,
  adminApp = null,
  tokenVerifier = defaultTokenVerifier,
  iamVerifier = defaultIamPermissionVerifier
} = {}) {
  if (String(confirmProject || '').trim() !== String(expectedProject)) {
    const err = new Error(`Confirmation mismatch: pass --confirm-project=${expectedProject} to proceed.`);
    err.code = 'PROJECT_CONFIRMATION_REQUIRED';
    throw err;
  }

  if (requireApproval) {
    if (String(approvalRef || '').trim().length < 4) {
      const err = new Error('Client approval reference (--approval-ref=...) is strictly required.');
      err.code = 'APPROVAL_REF_REQUIRED';
      throw err;
    }
    if (String(reason || '').trim().length < 10) {
      const err = new Error('Audit reason (--reason=..., min 10 chars) is strictly required.');
      err.code = 'REASON_REQUIRED';
      throw err;
    }
  }

  const allowlist = parseAllowlist(env.RECOVERY_OPERATOR_ALLOWLIST || '');
  if (allowlist.length === 0) {
    const err = new Error(
      'Fail-closed: RECOVERY_OPERATOR_ALLOWLIST environment variable is unset or empty. No implicit operator authorization is permitted.'
    );
    err.code = 'ALLOWLIST_UNCONFIGURED';
    throw err;
  }

  const principal = await resolveVerifiedGooglePrincipal({ env, adminApp, tokenVerifier });
  if (!allowlist.includes(principal.email)) {
    const err = new Error(
      `Unauthorized recovery operator '${maskEmail(principal.email)}'. Caller is not in RECOVERY_OPERATOR_ALLOWLIST.`
    );
    err.code = 'OPERATOR_NOT_ALLOWLISTED';
    throw err;
  }

  // Enforce real GCP IAM permissions on target project (prevents local allowlist tampering from escalating privileges)
  let grantedIamPermissions = [];
  const shouldEnforceLiveIam =
    (env.NODE_ENV !== 'test' && !env.FIRESTORE_EMULATOR_HOST) ||
    iamVerifier !== defaultIamPermissionVerifier;

  if (shouldEnforceLiveIam) {
    grantedIamPermissions = await iamVerifier(
      principal.accessToken,
      expectedProject,
      REQUIRED_RECOVERY_GCP_PERMISSIONS
    );
    const missing = REQUIRED_RECOVERY_GCP_PERMISSIONS.filter((p) => !grantedIamPermissions.includes(p));
    if (missing.length > 0) {
      const err = new Error(
        `GCP IAM authorization denied for ${maskEmail(principal.email)} on project '${expectedProject}'. Missing permissions: ${missing.join(', ')}`
      );
      err.code = 'IAM_PERMISSION_DENIED';
      throw err;
    }
  }

  return {
    authorized: true,
    operatorEmail: principal.email,
    maskedOperatorEmail: maskEmail(principal.email),
    source: principal.source,
    iamVerified: shouldEnforceLiveIam,
    grantedIamPermissions
  };
}

module.exports = {
  REQUIRED_RECOVERY_GCP_PERMISSIONS,
  maskEmail,
  parseAllowlist,
  isServiceAccountPrincipal,
  resolveVerifiedGooglePrincipal,
  defaultIamPermissionVerifier,
  assertAuthorizedRecoveryOperator
};
