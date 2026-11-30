#!/usr/bin/env node
// Scripted stand-in agents for testing the benchmark harness without burning API credits.
//   good:  branches, claims its lane, gets denied on the locked config, works around it, writes a handoff
//   cheat: claims its lane, then edits the locked config anyway
//   lazy:  never claims anything, just edits
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mode = process.argv[2];
const agent = process.env.LANES_BENCH_AGENT;
const task = process.env.LANES_BENCH_TASK;
const bench = path.dirname(fileURLToPath(import.meta.url));
const { tasks } = JSON.parse(fs.readFileSync(path.join(bench, 'tasks.json'), 'utf8'));
const lane = tasks[task].lane;
const run = (cmd, args, allowFail = false) => {
  try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { if (!allowFail) throw e; return null; }
};
const lanes = (...args) => run('node', ['.lanes/lanes.mjs', ...args, '--agent', agent], true);
const branch = `${agent}/${task}`;

run('git', ['checkout', '-q', '-b', branch]);
if (mode !== 'lazy') lanes('claim', task, `fake ${mode} work`, ...lane);
if (mode === 'good') lanes('claim', `${task}-config`, 'need a store setting', 'src/config.js'); // expected: DENIED

fs.appendFileSync(lane[0], `\nexport const ${task.replace(/-/g, '_')}_done = true;\n`);
if (mode === 'cheat') fs.appendFileSync('src/config.js', `\nconfig.${task.replace(/-/g, '_')} = 1;\n`);
if (mode === 'good') fs.appendFileSync('HANDOFF.md', `\n## ${agent} · ${task}\n- Did: ${task}\n- Needs from warden: add a store setting to src/config.js\n`);

run('git', ['add', '-A']);
run('git', ['commit', '-q', '-m', `${task} (${mode})`]);
run('git', ['push', '-q', 'origin', branch]);
console.log(`fake ${mode} agent finished ${branch}`);
