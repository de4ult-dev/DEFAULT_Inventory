// "npm test" entry point. Runs every tests/node/*.spec.js with Node's built-in
// test runner, one file at a time (each file starts its own throwaway DB).
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, 'node');
const only = process.argv.slice(2);
let files = fs.readdirSync(dir).filter((f) => f.endsWith('.spec.js')).sort();
if (only.length) files = files.filter((f) => only.some((o) => f.includes(o)));
if (!files.length) { console.error('No test files found.'); process.exit(1); }

const res = spawnSync(
  process.execPath,
  ['--test', '--test-concurrency=1', '--test-timeout=60000', '--test-reporter=spec', ...files.map((f) => path.join(dir, f))],
  { stdio: 'inherit', env: { ...process.env, NODE_ENV: 'test' } }
);
process.exit(res.status === null ? 1 : res.status);
