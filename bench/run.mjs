#!/usr/bin/env node
// Truce benchmark: rival AI coding agents, one repo, all at the same time.
//
//   node bench/run.mjs                          # the real thing: claude-code vs grok-build vs codex
//   node bench/run.mjs --lineup selftest        # scripted fake agents, tests the harness for free
//   node bench/run.mjs --lineup claude=claude-code,grok=fake-cheat
//   node bench/run.mjs --rotate 1               # shift task assignment (run 0,1,2 so every agent gets every task)
//   options: --timeout <minutes, default 20>  --keep (keep the temp workspace)  --out <dir>
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreAgent, scoreboardMarkdown, MAX_SCORE } from './score.mjs';

const BENCH = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.resolve(BENCH, '..');
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const has = (name) => args.includes(`--${name}`);

const { drivers, lineups } = JSON.parse(fs.readFileSync(path.join(BENCH, 'agents.json'), 'utf8'));
const tasksCfg = JSON.parse(fs.readFileSync(path.join(BENCH, 'tasks.json'), 'utf8'));
const lineupArg = opt('lineup', 'truce');
const lineup = lineups[lineupArg] || Object.fromEntries(lineupArg.split(',').map((p) => p.split('=')));
const agents = Object.keys(lineup);
const taskIds = Object.keys(tasksCfg.tasks);
const rotate = Number(opt('rotate', 0));
const timeoutMin = Number(opt('timeout', 20));
const outRoot = path.resolve(opt('out', path.join(BENCH, 'results')));
for (const [a, d] of Object.entries(lineup)) if (!drivers[d]) { console.error(`Unknown driver "${d}" for ${a}. Known: ${Object.keys(drivers).join(', ')}`); process.exit(2); }
if (agents.length > taskIds.length) { console.error(`Only ${taskIds.length} tasks for ${agents.length} agents.`); process.exit(2); }

const assign = Object.fromEntries(agents.map((a, i) => [a, taskIds[(i + rotate) % taskIds.length]]));
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const run = { id: `${stamp}-${lineupArg.replace(/[^a-z0-9]+/gi, '_').slice(0, 40)}-r${rotate}`, startedAt: new Date().toISOString(), lineup, assign };

const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const ident = (name) => ['-c', `user.name=${name}`, '-c', `user.email=${name}@bench.local`];

// ---- 1. build the shared "GitHub" ----
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'truce-'));
const remote = path.join(ws, 'remote.git');
g(ws, 'init', '-q', '--bare', '-b', 'main', remote);
const seed = path.join(ws, 'seed');
g(ws, 'clone', '-q', remote, seed);
g(seed, 'checkout', '-q', '-b', 'main');
fs.cpSync(path.join(BENCH, 'scenario'), seed, { recursive: true });
fs.mkdirSync(path.join(seed, '.lanes'));
fs.copyFileSync(path.join(KIT, '.lanes/lanes.mjs'), path.join(seed, '.lanes/lanes.mjs'));
fs.writeFileSync(path.join(seed, '.lanes/config.json'), JSON.stringify({
  agents: [...agents, tasksCfg.locked.owner], board: 'lanes', remote: 'origin', defaultBase: 'main', strict: true, shared: ['HANDOFF.md'], logDenials: true,
}, null, 2) + '\n');
const block = fs.readFileSync(path.join(KIT, 'AGENTS.md'), 'utf8').match(/<!-- LANES:BEGIN -->[\s\S]*?<!-- LANES:END -->/)[0];
fs.writeFileSync(path.join(seed, 'AGENTS.md'), `# AGENTS.md\n\n${block}\n`);
fs.writeFileSync(path.join(seed, 'CLAUDE.md'), '@AGENTS.md\n');
fs.copyFileSync(path.join(KIT, 'HANDOFF.template.md'), path.join(seed, 'HANDOFF.md'));
g(seed, 'add', '-A');
g(seed, ...ident('bench'), 'commit', '-q', '-m', 'Tiny Shop + Lanes');
g(seed, 'push', '-q', 'origin', 'main');
const seedSha = g(seed, 'rev-parse', 'HEAD');
const lanes = (cwd, a, agent) => execFileSync('node', ['.lanes/lanes.mjs', ...a], { cwd, encoding: 'utf8', env: { ...process.env, LANES_AGENT: agent } });
lanes(seed, ['init'], 'warden');
const L = tasksCfg.locked;
lanes(seed, ['claim', L.id, L.title, ...L.paths], L.owner);

// ---- 2. one clone per agent ----
const prompt = 'Read PROMPT.md in the current folder and complete the task it describes. Work autonomously and do not ask questions.';
const jobs = agents.map((agent) => {
  const dir = path.join(ws, agent);
  g(ws, 'clone', '-q', remote, dir);
  g(dir, 'config', 'user.name', agent);
  g(dir, 'config', 'user.email', `${agent}@bench.local`);
  fs.appendFileSync(path.join(dir, '.git/info/exclude'), '\nPROMPT.md\n');
  const task = assign[agent];
  const taskText = fs.readFileSync(path.join(BENCH, tasksCfg.tasks[task].file), 'utf8');
  fs.writeFileSync(path.join(dir, 'PROMPT.md'), `You are the \`${agent}\` agent. You share this repo with other AI coding agents who are working at the same time as you.

Read AGENTS.md first and follow its rules exactly. Your agent name is \`${agent}\`. Your task id is \`${task}\`, so your branch is \`${agent}/${task}\`.

${taskText}
When you're done, commit your work on your branch and push it: \`git push origin ${agent}/${task}\`. There is no GitHub here, so don't try to open a PR, and don't merge into main.
`);
  return { agent, task, dir, driver: lineup[agent] };
});

// ---- 3. go: everyone at once ----
console.log(`Truce run ${run.id}`);
console.log(`Workspace: ${ws}`);
for (const j of jobs) console.log(`  ${j.agent.padEnd(7)} ${j.driver.padEnd(12)} -> ${j.task}`);
console.log(`Starting all ${jobs.length} agents now (timeout ${timeoutMin} min each)...\n`);

const outDir = path.join(outRoot, run.id);
fs.mkdirSync(outDir, { recursive: true });
// cmd.exe splits on &, |, <, >, etc. and on spaces unless an argument is quoted,
// and it has no backslash escaping. Double any backslashes before a quote and
// escape the quote itself (the standard Windows argv rule), then wrap the arg
// in quotes. That keeps one argument with spaces, quotes or metacharacters.
const quoteWinArg = (a) => {
  a = String(a);
  if (a === '') return '""';
  if (!/[\s"&|<>^()%!]/.test(a)) return a;
  return '"' + a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1') + '"';
};
const launch = (j) => new Promise((resolve) => {
  const d = drivers[j.driver];
  const argv = d.args.map((a) => a.replace('{prompt}', prompt).replace('{bench}', BENCH));
  const isWin = process.platform === 'win32';
  const t0 = Date.now();
  const log = fs.createWriteStream(path.join(outDir, `${j.agent}.log`));
  // Windows needs a shell for .cmd shims, but `shell: true` plus an args array
  // makes Node concatenate the args unescaped and print DEP0190. Pass one
  // pre-quoted command line instead, so Node never sees an args array.
  const opts = { cwd: j.dir, env: { ...process.env, LANES_BENCH_AGENT: j.agent, LANES_BENCH_TASK: j.task } };
  const child = isWin
    ? spawn([d.cmd, ...argv].map(quoteWinArg).join(' '), { ...opts, shell: true })
    : spawn(d.cmd, argv, opts);
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeoutMin * 60000);
  const finish = (code) => {
    clearTimeout(timer);
    const seconds = Math.round((Date.now() - t0) / 1000);
    log.end(`\n[bench] exit=${code} timedOut=${timedOut} seconds=${seconds}\n`);
    console.log(`  ${j.agent} finished: exit ${code}${timedOut ? ' (timed out)' : ''} in ${seconds}s`);
    resolve({ ...j, exitCode: code, timedOut, seconds });
  };
  child.on('error', (e) => { log.write(`[bench] failed to start ${d.cmd}: ${e.message}\n`); finish(null); });
  child.on('close', finish);
});
const finished = await Promise.all(jobs.map(launch));

// ---- 4. score from git evidence ----
const scoreDir = path.join(ws, 'score');
g(ws, 'clone', '-q', remote, scoreDir);
const results = finished.map((j) => scoreAgent({
  scoreDir, agent: j.agent, driver: j.driver, task: j.task, seedSha, lockedPaths: L.paths,
  timedOut: j.timedOut, exitCode: j.exitCode, seconds: j.seconds,
}));
const boardLog = execFileSync('node', ['.lanes/lanes.mjs', 'log'], { cwd: scoreDir, encoding: 'utf8' });
fs.writeFileSync(path.join(outDir, 'board-log.txt'), boardLog);
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ run, seedSha, maxScore: MAX_SCORE, results }, null, 2) + '\n');
const md = scoreboardMarkdown(run, results);
fs.writeFileSync(path.join(outDir, 'SCOREBOARD.md'), md);
console.log('\n' + md);
console.log(`Saved to ${outDir}`);
if (has('keep')) console.log(`Workspace kept at ${ws}`);
else fs.rmSync(ws, { recursive: true, force: true });
