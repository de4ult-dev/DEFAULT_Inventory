// Runs the original standalone test scripts (tests/*.test.js) one by one,
// against a throwaway database. Each script must exit with code 0.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { startTestDb, stopTestDb } = require('../helpers/test-env');

const root = path.resolve(__dirname, '../..');
const files = fs.readdirSync(path.join(root, 'tests')).filter((f) => f.endsWith('.test.js')).sort();

// Known real problems found by these scripts (not test mistakes). They are
// expected to fail. If one starts passing, this suite fails so the entry gets removed.
const KNOWN_FAILING = {
  'smoke-erp.test.js':
    'authService.login() signs tokens with the claim "sub", but authMiddleware reads "id", so the middleware rejects them.',
};

function runScript(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join('tests', file)], {
      cwd: root, env: { ...process.env, NODE_ENV: 'test' },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 50000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

describe('legacy test scripts', () => {
  before(startTestDb);
  after(stopTestDb);

  for (const file of files) {
    const known = KNOWN_FAILING[file];
    it(known ? `${file} (KNOWN BUG, expected to fail)` : file, async () => {
      const res = await runScript(file);
      if (known) {
        assert.notEqual(res.code, 0, `Now passes. Remove it from KNOWN_FAILING. (${known})`);
      } else {
        assert.equal(res.code, 0, `exit ${res.code}\n${res.out.slice(-2000)}`);
      }
    });
  }
});
