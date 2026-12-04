const { spawnSync } = require('child_process');
const path = require('path');

const backendDir = path.resolve(__dirname, '..');
const env = {
  ...process.env,
  NODE_ENV: 'test',
  DB_MODE: 'mock',
  FIREBASE_AUTH_ENABLED: 'false'
};

const result = spawnSync(
  process.execPath,
  ['--test', 'tests/**/*.test.js'],
  {
    cwd: backendDir,
    env,
    stdio: 'inherit'
  }
);

process.exit(result.status === null ? 1 : result.status);
