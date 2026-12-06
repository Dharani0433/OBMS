const net = require('net');
const tls = require('tls');

const SUPPORTED_REAL_PROVIDERS = ['resend', 'sendgrid', 'brevo', 'smtp'];

const capturedTestEmails = [];
let forceTestDeliveryFailure = false;

const isTestRuntime = (env = process.env) =>
  String(env.NODE_ENV || '').toLowerCase() === 'test' || Boolean(env.NODE_TEST_CONTEXT);

const maskEmailAddress = (email = '') => {
  const normalized = String(email || '').trim();
  const atIndex = normalized.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  if (local.length <= 2) {
    return `${local[0] || '*'}***@${domain}`;
  }
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
};

/**
 * Resolve transactional email delivery provider strictly from environment variables.
 * In production, NEVER allows test-capture mode or silent bypasses.
 */
const resolveEmailProviderConfig = (env = process.env) => {
  const explicit = String(env.EMAIL_PROVIDER || '').trim().toLowerCase();
  const from = String(env.EMAIL_FROM || '').trim();
  const replyTo = String(env.EMAIL_REPLY_TO || '').trim();
  const testRuntime = isTestRuntime(env);

  if (explicit === 'disabled' || env.EMAIL_OTP_TEST_MODE === 'unconfigured') {
    return { configured: false, provider: 'unconfigured', from, replyTo };
  }

  if (explicit === 'test-capture') {
    if (!testRuntime) {
      return { configured: false, provider: 'unconfigured', from, replyTo };
    }
    return {
      configured: true,
      provider: 'test-capture',
      from: from || 'OBMS Verification <no-reply@obms.local>',
      replyTo
    };
  }

  const detectOrder = explicit && SUPPORTED_REAL_PROVIDERS.includes(explicit)
    ? [explicit]
    : SUPPORTED_REAL_PROVIDERS;

  for (const candidate of detectOrder) {
    if (candidate === 'resend' && env.RESEND_API_KEY && from) {
      return {
        configured: true,
        provider: 'resend',
        apiKey: String(env.RESEND_API_KEY).trim(),
        from,
        replyTo
      };
    }
    if (candidate === 'sendgrid' && env.SENDGRID_API_KEY && from) {
      return {
        configured: true,
        provider: 'sendgrid',
        apiKey: String(env.SENDGRID_API_KEY).trim(),
        from,
        replyTo
      };
    }
    if (candidate === 'brevo' && env.BREVO_API_KEY && from) {
      return {
        configured: true,
        provider: 'brevo',
        apiKey: String(env.BREVO_API_KEY).trim(),
        from,
        replyTo
      };
    }
    if (candidate === 'smtp' && env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS && from) {
      return {
        configured: true,
        provider: 'smtp',
        host: String(env.SMTP_HOST).trim(),
        port: Number.parseInt(env.SMTP_PORT || '587', 10) || 587,
        secure: String(env.SMTP_SECURE || '').toLowerCase() === 'true' || Number.parseInt(env.SMTP_PORT || '587', 10) === 465,
        user: String(env.SMTP_USER).trim(),
        pass: String(env.SMTP_PASS),
        from,
        replyTo
      };
    }
  }

  return { configured: false, provider: 'unconfigured', from, replyTo };
};

const isEmailDeliveryConfigured = (env = process.env) => resolveEmailProviderConfig(env).configured;

const createEmailServiceError = (message, statusCode = 503, code = 'EMAIL_DELIVERY_UNAVAILABLE') => {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
};

/**
 * Send raw email over Resend HTTPS API.
 */
const sendViaResend = async (cfg, payload) => {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: cfg.from,
      to: [payload.to],
      subject: payload.subject,
      html: payload.html,
      text: payload.text,
      ...(cfg.replyTo ? { reply_to: cfg.replyTo } : {})
    })
  });
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw createEmailServiceError(
      `Email delivery failed via Resend (${response.status}): ${errText.slice(0, 140)}`,
      502,
      'EMAIL_DELIVERY_FAILED'
    );
  }
  return response.json().catch(() => ({ accepted: true }));
};

/**
 * Send raw email over SendGrid v3 HTTPS API.
 */
const sendViaSendGrid = async (cfg, payload) => {
  const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: payload.to }] }],
      from: { email: cfg.from.includes('<') ? cfg.from.match(/<([^>]+)>/)?.[1] || cfg.from : cfg.from, name: 'OBMS Blood Management' },
      subject: payload.subject,
      content: [
        { type: 'text/plain', value: payload.text },
        { type: 'text/html', value: payload.html }
      ]
    })
  });
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw createEmailServiceError(
      `Email delivery failed via SendGrid (${response.status}): ${errText.slice(0, 140)}`,
      502,
      'EMAIL_DELIVERY_FAILED'
    );
  }
  return { accepted: true };
};

/**
 * Send raw email over Brevo v3 HTTPS API.
 */
const sendViaBrevo = async (cfg, payload) => {
  const fromEmail = cfg.from.includes('<') ? cfg.from.match(/<([^>]+)>/)?.[1] || cfg.from : cfg.from;
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': cfg.apiKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      sender: { email: fromEmail, name: 'OBMS Blood Management' },
      to: [{ email: payload.to }],
      subject: payload.subject,
      htmlContent: payload.html,
      textContent: payload.text
    })
  });
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw createEmailServiceError(
      `Email delivery failed via Brevo (${response.status}): ${errText.slice(0, 140)}`,
      502,
      'EMAIL_DELIVERY_FAILED'
    );
  }
  return { accepted: true };
};

/**
 * Minimal RFC-5321 SMTP client (zero third-party dependencies).
 */
const sendViaSmtp = (cfg, payload) => {
  return new Promise((resolve, reject) => {
    const envelopeFrom = cfg.from.includes('<') ? cfg.from.match(/<([^>]+)>/)?.[1] || cfg.from : cfg.from;
    const connectSocket = cfg.secure
      ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
      : net.createConnection({ host: cfg.host, port: cfg.port });

    connectSocket.setTimeout(12000);
    let buffer = '';
    let step = 0;

    const fail = (msg) => {
      connectSocket.destroy();
      reject(createEmailServiceError(msg, 502, 'EMAIL_DELIVERY_FAILED'));
    };

    connectSocket.on('error', (err) => fail(`SMTP connection error: ${err.message}`));
    connectSocket.on('timeout', () => fail('SMTP connection timed out.'));

    const sendLine = (line) => connectSocket.write(`${line}\r\n`);

    connectSocket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line) continue;
        const code = Number.parseInt(line.slice(0, 3), 10);
        const isMultiline = line[3] === '-';
        if (isMultiline) continue;

        if (code >= 400) {
          return fail(`SMTP error ${code}: ${line}`);
        }

        if (step === 0 && code === 220) {
          step = 1;
          sendLine('EHLO obms.local');
        } else if (step === 1 && code === 250) {
          step = 2;
          sendLine('AUTH LOGIN');
        } else if (step === 2 && code === 334) {
          step = 3;
          sendLine(Buffer.from(cfg.user).toString('base64'));
        } else if (step === 3 && code === 334) {
          step = 4;
          sendLine(Buffer.from(cfg.pass).toString('base64'));
        } else if (step === 4 && code === 235) {
          step = 5;
          sendLine(`MAIL FROM:<${envelopeFrom}>`);
        } else if (step === 5 && code === 250) {
          step = 6;
          sendLine(`RCPT TO:<${payload.to}>`);
        } else if (step === 6 && code === 250) {
          step = 7;
          sendLine('DATA');
        } else if (step === 7 && code === 354) {
          step = 8;
          const safeText = String(payload.text || '').replace(/^\./gm, '..');
          const mime = [
            `From: ${cfg.from}`,
            `To: <${payload.to}>`,
            `Subject: ${payload.subject}`,
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=UTF-8',
            '',
            safeText,
            '.'
          ].join('\r\n');
          sendLine(mime);
        } else if (step === 8 && code === 250) {
          step = 9;
          sendLine('QUIT');
          connectSocket.end();
          resolve({ accepted: true });
        }
      }
    });
  });
};

const sendTransactionalEmail = async (payload, env = process.env) => {
  const cfg = resolveEmailProviderConfig(env);
  if (!cfg.configured) {
    throw createEmailServiceError(
      'Transactional email delivery is not configured on this server. Use your verification link or contact system administration.',
      503,
      'EMAIL_DELIVERY_NOT_CONFIGURED'
    );
  }

  if (cfg.provider === 'test-capture') {
    if (!isTestRuntime(env)) {
      throw createEmailServiceError('Test capture mode is disabled outside test environments.', 503);
    }
    if (forceTestDeliveryFailure) {
      throw createEmailServiceError('Simulated email transport failure.', 502, 'EMAIL_DELIVERY_FAILED');
    }
    capturedTestEmails.push({
      to: String(payload.to).toLowerCase(),
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      otpCode: payload.metaOtpForTestHarness || null,
      capturedAt: new Date().toISOString()
    });
    return { accepted: true, provider: 'test-capture' };
  }

  if (cfg.provider === 'resend') return sendViaResend(cfg, payload);
  if (cfg.provider === 'sendgrid') return sendViaSendGrid(cfg, payload);
  if (cfg.provider === 'brevo') return sendViaBrevo(cfg, payload);
  if (cfg.provider === 'smtp') return sendViaSmtp(cfg, payload);

  throw createEmailServiceError('Unsupported email provider configuration.', 503);
};

const buildOtpEmailTemplate = ({ recipientName, otpCode, expiresInMinutes = 5 }) => {
  const safeName = String(recipientName || 'OBMS User').replace(/[<>]/g, '');
  const subject = 'Verify your OBMS email address';
  const text = [
    `Hello ${safeName},`,
    '',
    `Your OBMS 6-digit email verification code is: ${otpCode}`,
    '',
    `This code expires in ${expiresInMinutes} minutes. Never share this code with anyone.`,
    'If you did not request this verification, you may safely ignore this email.',
    '',
    'Online Blood Management System (OBMS)'
  ].join('\n');

  const html = `
    <div style="font-family: 'Plus Jakarta Sans', Arial, sans-serif; max-width: 520px; margin: 0 auto; background: #F5F7FA; padding: 24px;">
      <div style="background: #FFFFFF; border: 1px solid #CBD5E1; border-radius: 12px; padding: 28px;">
        <div style="display: inline-block; background: linear-gradient(135deg, #0369A1, #0F766E); color: #FFFFFF; font-weight: 700; padding: 6px 12px; border-radius: 8px; font-size: 13px;">OBMS</div>
        <h2 style="color: #0F172A; margin: 18px 0 8px; font-size: 20px;">Verify your email address</h2>
        <p style="color: #475569; font-size: 14px; line-height: 1.55;">Hello ${safeName}, enter the 6-digit verification code below to activate your OBMS account:</p>
        <div style="margin: 22px 0; text-align: center; background: #F0F9FF; border: 1px solid #BAE6FD; border-radius: 10px; padding: 16px;">
          <span style="font-family: monospace; font-size: 30px; font-weight: 800; letter-spacing: 8px; color: #0F172A;">${otpCode}</span>
        </div>
        <p style="color: #475569; font-size: 13px;">This code expires in <strong>${expiresInMinutes} minutes</strong> and can only be used once.</p>
        <p style="color: #64748B; font-size: 12px; margin-top: 20px; border-top: 1px solid #E2E8F0; padding-top: 14px;">Online Blood Management System &bull; Safe &bull; Verified &bull; Transparent</p>
      </div>
    </div>
  `.trim();

  return { subject, text, html };
};

const sendVerificationOtpEmail = async ({ to, recipientName, otpCode, expiresInMinutes = 5 }, env = process.env) => {
  const { subject, text, html } = buildOtpEmailTemplate({ recipientName, otpCode, expiresInMinutes });
  return sendTransactionalEmail(
    {
      to,
      subject,
      text,
      html,
      metaOtpForTestHarness: isTestRuntime(env) ? otpCode : null
    },
    env
  );
};

// Strictly test-only helpers (no-op / empty outside test runtimes)
const getCapturedEmails = () => (isTestRuntime() ? [...capturedTestEmails] : []);
const clearCapturedEmails = () => {
  if (isTestRuntime()) {
    capturedTestEmails.length = 0;
  }
};
const setTestEmailFailure = (shouldFail) => {
  if (isTestRuntime()) {
    forceTestDeliveryFailure = Boolean(shouldFail);
  }
};

module.exports = {
  isEmailDeliveryConfigured,
  resolveEmailProviderConfig,
  sendTransactionalEmail,
  sendVerificationOtpEmail,
  maskEmailAddress,
  getCapturedEmails,
  clearCapturedEmails,
  setTestEmailFailure
};
