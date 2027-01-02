#!/usr/bin/env node
// One command for the local checks CI runs:  node scripts/check.mjs
// Runs the test suite, the Lanes lane check (when a claim board exists) and
// the claim-audit help check. Zero dependencies; works on Windows, macOS and
// Linux. Prints ALL CHECKS PASSED or CHECKS FAILED and exits non-zero on failure.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = false;

function section(title) {
  console.log(`\n== ${title}`);
}

// Run a command with inherited output. Returns the exit status, or null when
// the command is not installed (ENOENT). Marks the run failed on non-zero.
function run(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  if (r.error && r.error.code === 'ENOENT') return null;
  if (r.error) {
    console.error(`  ${cmd}: ${r.error.message}`);
    failed = true;
    return null;
  }
  if (r.status !== 0) failed = true;
  return r.status;
}

function gitStatus(args) {
  return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

// True when ROOT is inside a git repo that has a Lanes claim board.
function lanesBoard() {
  if (!fs.existsSync(path.join(ROOT, '.lanes', 'lanes.mjs'))) return { board: false, reason: '.lanes/lanes.mjs not found' };
  if (gitStatus(['rev-parse', '--is-inside-work-tree']).status !== 0) return { board: false, reason: 'not inside a git repository' };
  let cfg = {};
  const cfgFile = path.join(ROOT, '.lanes', 'config.json');
  try {
    if (fs.existsSync(cfgFile)) cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  } catch (e) {
    return { board: false, reason: `.lanes/config.json is not valid JSON: ${e.message}` };
  }
  const board = cfg.board || 'lanes';
  const remote = cfg.remote || 'origin';
  for (const ref of [`refs/heads/${board}`, `refs/remotes/${remote}/${board}`]) {
    if (gitStatus(['rev-parse', '--verify', '--quiet', ref]).status === 0) return { board: true };
  }
  return { board: false, reason: `no Lanes board yet (branch "${board}")` };
}

function findPython() {
  const candidates = process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
  for (const cmd of candidates) {
    const probe = spawnSync(cmd, ['--version'], { encoding: 'utf8', stdio: 'ignore' });
    if (!probe.error && probe.status === 0) return cmd;
  }
  return null;
}

// 1. Automated tests.
section('tests: node test/run-tests.mjs');
if (run(process.execPath, [path.join(ROOT, 'test', 'run-tests.mjs')]) === null) {
  console.error('  node not found');
}

// 2. Lanes lane check, only when there is a board to check against.
section('lanes check: node .lanes/lanes.mjs check');
const lanes = lanesBoard();
if (!lanes.board) {
  console.log(`  skipped: ${lanes.reason}`);
} else {
  run(process.execPath, [path.join(ROOT, '.lanes', 'lanes.mjs'), 'check']);
}

// 3. Confirm the research script loads.
section('python: research/claim-audit/claim_audit.py --help');
const py = findPython();
if (!py) {
  console.log('  skipped: Python not installed');
} else {
  const script = path.join(ROOT, 'research', 'claim-audit', 'claim_audit.py');
  run(py, [script, '--help']);
}

console.log(`\n${failed ? 'CHECKS FAILED' : 'ALL CHECKS PASSED'}`);
process.exitCode = failed ? 1 : 0;
