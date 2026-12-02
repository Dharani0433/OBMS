const readline = require('readline');
const dotenv = require('dotenv');
dotenv.config();

const { resolveDatabaseConfig } = require('../src/config/firebase');
const { createUserAccount } = require('../src/services/authService');
const { ROLES } = require('../src/middleware/roleMiddleware');

const EXPECTED_PROJECT_ID = 'obms-d42fd';

const promptInput = (question) =>
  new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });

/**
 * Secure initial ADMIN provisioning script.
 * Never embeds hardcoded passwords and never allows public privileged registration.
 * Usage:
 *   node scripts/provisionAdmin.js --confirm-project=obms-d42fd
 */
async function provisionInitialAdmin() {
  const argv = process.argv.slice(2);
  const confirmArg = argv.find((a) => a.startsWith('--confirm-project='));
  const confirmed = confirmArg ? confirmArg.split('=')[1] : '';

  const config = resolveDatabaseConfig(process.env);
  if (config.projectId !== EXPECTED_PROJECT_ID || confirmed !== EXPECTED_PROJECT_ID) {
    throw new Error(
      `Explicit confirmation required: node scripts/provisionAdmin.js --confirm-project=${EXPECTED_PROJECT_ID}`
    );
  }

  const name = process.env.ADMIN_INIT_NAME || (await promptInput('Admin Full Name: '));
  const email = process.env.ADMIN_INIT_EMAIL || (await promptInput('Admin Email: '));
  const phone = process.env.ADMIN_INIT_PHONE || (await promptInput('Admin Phone: '));
  const password =
    process.env.ADMIN_INIT_PASSWORD || (await promptInput('Admin Password (min 10 chars): '));

  if (!name || !email || !phone || !password || password.length < 10) {
    throw new Error('Name, email, phone, and a strong password (10+ characters) are required.');
  }

  const result = await createUserAccount({
    name,
    email,
    phone,
    password,
    role: ROLES.ADMIN,
    isVerified: true,
    actorId: 'CLI_BOOTSTRAP'
  });

  console.log(`Initial ADMIN provisioned safely (userId: ${result.user.id}).`);
  process.exit(0);
}

if (require.main === module) {
  provisionInitialAdmin().catch((err) => {
    console.error(`[Provision Admin Error] ${err.message}`);
    process.exit(1);
  });
}

module.exports = { provisionInitialAdmin };
