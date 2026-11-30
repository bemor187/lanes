#!/usr/bin/env node
// Lanes: rival AIs, one repo, a ceasefire.
// Zero-dependency coordination for Claude Code, Grok Build, Codex (or any agent).
//
// The claim board lives on its own git branch (default: "lanes").
// Claiming = a commit pushed to that branch. Git rejects non-fast-forward
// pushes, so if two agents claim at the same moment, exactly one wins.
// git push is the mutex. No server.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const VERSION = '0.1.0';
const MAX_RETRIES = 15;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// ---------- git helpers ----------
function git(args, { input, allowFail = false } = {}) {
  try {
    return execFileSync('git', args, {
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    }).replace(/\n$/, '');
  } catch (e) {
    if (allowFail) return null;
    const msg = (e.stderr || e.message || '').toString().trim();
    throw new Error(`git ${args.join(' ')} failed: ${msg}`);
  }
}

// ---------- args ----------
function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) flags[k] = v;
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') && VALUE_FLAGS.has(k)) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}
const VALUE_FLAGS = new Set(['agent', 'base', 'branch']);

// ---------- config ----------
const DEFAULTS = {
  agents: ['claude', 'grok', 'codex'],
  board: 'lanes',
  remote: 'origin',
  strict: true,
  defaultBase: 'main',
  shared: ['HANDOFF.md'],
};

function loadConfig() {
  const root = git(['rev-parse', '--show-toplevel']);
  const file = path.join(root, '.lanes', 'config.json');
  let cfg = { ...DEFAULTS };
  if (fs.existsSync(file)) cfg = { ...cfg, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  cfg.root = root;
  cfg.hasRemote = git(['remote', 'get-url', cfg.remote], { allowFail: true }) !== null;
  cfg.boardRef = cfg.hasRemote ? `refs/remotes/${cfg.remote}/${cfg.board}` : `refs/heads/${cfg.board}`;
  return cfg;
}

function currentBranch() {
  return process.env.GITHUB_HEAD_REF || git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true }) || '';
}

function resolveAgent(cfg, flags, { required = true, lenient = false } = {}) {
  let agent = flags.agent || process.env.LANES_AGENT;
  let source = agent ? (flags.agent ? '--agent' : 'LANES_AGENT') : null;
  if (!agent) {
    const br = flags.branch || currentBranch();
    const prefix = br.split('/')[0];
    if (br.includes('/') && prefix) { agent = prefix; source = `branch "${br}"`; }
  }
  if (agent) agent = String(agent).toLowerCase();
  if (agent && lenient && source.startsWith('branch') && cfg.agents.length && !cfg.agents.includes(agent)) return null;
  if (agent && cfg.agents.length && !cfg.agents.includes(agent)) {
    throw new Error(`Unknown agent "${agent}" (from ${source}). Known agents: ${cfg.agents.join(', ')}. Edit .lanes/config.json to add one.`);
  }
  if (!agent && required) {
    throw new Error(`Can't tell which agent you are. Use a branch like "claude/my-task", set LANES_AGENT, or pass --agent.`);
  }
  return agent;
}

// ---------- globs ----------
const GLOB = /[*?]/;
const esc = (s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&');
const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');

function globToRegex(g) {
  g = norm(g);
  if (!GLOB.test(g)) return new RegExp('^' + esc(g) + '(?:/.*)?$'); // plain path = file or whole dir
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += esc(c);
  }
  return new RegExp('^' + re + '$');
}
const matches = (glob, file) => globToRegex(glob).test(norm(file));

function staticPrefix(g) {
  g = norm(g);
  const m = g.search(GLOB);
  if (m < 0) return g;
  const s = g.slice(0, m);
  const k = s.lastIndexOf('/');
  return k < 0 ? '' : s.slice(0, k);
}
const contains = (a, b) => a === '' || b === a || b.startsWith(a + '/');
const isBroad = (g) => !GLOB.test(norm(g)) || /(^|\/)\*\*$/.test(norm(g));

// Conservative: if in doubt, call it an overlap.
function globsOverlap(a, b, files) {
  if (files.some((f) => matches(a, f) && matches(b, f))) return true;
  const na = norm(a), nb = norm(b);
  if (!GLOB.test(na) && matches(b, na)) return true;
  if (!GLOB.test(nb) && matches(a, nb)) return true;
  const pa = staticPrefix(a), pb = staticPrefix(b);
  if (contains(pa, pb) && isBroad(a)) return true;
  if (contains(pb, pa) && isBroad(b)) return true;
  return false;
}

function trackedFiles() {
  const out = git(['ls-files'], { allowFail: true });
  return out ? out.split('\n').filter(Boolean) : [];
}

// ---------- board ----------
function fetchBoard(cfg) {
  if (!cfg.hasRemote) return;
  git(['fetch', '--quiet', cfg.remote, `+refs/heads/${cfg.board}:${cfg.boardRef}`], { allowFail: true });
}

function readBoard(cfg, ref = cfg.boardRef) {
  const head = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true });
  if (!head) return null;
  return readBoardAt(head);
}

function readBoardAt(commit) {
  const raw = git(['show', `${commit}:claims.json`], { allowFail: true });
  const claims = raw ? JSON.parse(raw).claims || [] : [];
  const events = git(['show', `${commit}:events.jsonl`], { allowFail: true }) || '';
  return { head: commit, claims, events };
}

const BOARD_README = `# Lanes claim board

This branch is managed by \`.lanes/lanes.mjs\`. Don't edit it by hand.

- \`claims.json\`: who owns which paths right now
- \`events.jsonl\`: append-only log of every claim and release

Every commit here is one claim or release, and its \`Lanes-Agent:\` trailer says which agent made it.
`;

function writeBoard(cfg, parent, claims, events, message, agent) {
  const blob = (s) => git(['hash-object', '-w', '--stdin'], { input: s });
  const bReadme = blob(BOARD_README);
  const bClaims = blob(JSON.stringify({ claims }, null, 2) + '\n');
  const bEvents = blob(events);
  const tree = git(['mktree'], {
    input: `100644 blob ${bReadme}\tREADME.md\n100644 blob ${bClaims}\tclaims.json\n100644 blob ${bEvents}\tevents.jsonl\n`,
  });
  const ident = ['-c', `user.name=lanes:${agent}`, '-c', `user.email=${agent}@lanes.local`];
  const args = [...ident, 'commit-tree', tree, '-m', `${message}\n\nLanes-Agent: ${agent}`];
  if (parent) args.push('-p', parent);
  const commit = git(args);

  if (cfg.hasRemote) {
    const ok = git(['push', '--quiet', cfg.remote, `${commit}:refs/heads/${cfg.board}`], { allowFail: true });
    if (ok === null) return null; // rejected: someone else got there first
    git(['update-ref', cfg.boardRef, commit], { allowFail: true }); // cache only; fine if another process holds the lock
  } else {
    const old = parent || '0'.repeat(commit.length);
    const ok = git(['update-ref', cfg.boardRef, commit, old], { allowFail: true });
    if (ok === null) return null;
  }
  return commit;
}

// Read, change, write. Retry if someone else wrote first.
function mutateBoard(cfg, agent, fn, message) {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    fetchBoard(cfg);
    const board = readBoard(cfg) || { head: null, claims: [], events: '' };
    const { claims, event } = fn(structuredClone(board.claims));
    const events = board.events + (board.events && !board.events.endsWith('\n') ? '\n' : '') + JSON.stringify(event) + '\n';
    const commit = writeBoard(cfg, board.head, claims, events, message, agent);
    if (commit) return { commit, claims, attempt };
    sleep(Math.floor(Math.random() * 150 * Math.min(attempt, 5)) + 25); // jittered backoff
  }
  throw new Error(`Couldn't update the claim board after ${MAX_RETRIES} tries. Other agents are writing a lot right now; try again.`);
}

// ---------- commands ----------
function cmdInit(cfg) {
  fetchBoard(cfg);
  if (readBoard(cfg)) { out(`Board branch "${cfg.board}" already exists.`); return 0; }
  const event = { ts: new Date().toISOString(), agent: 'lanes', type: 'init' };
  const commit = writeBoard(cfg, null, [], JSON.stringify(event) + '\n', 'lanes: init board', 'lanes');
  if (!commit) throw new Error('Could not create the board branch (did someone else just create it? run init again).');
  out(`Created board branch "${cfg.board}"${cfg.hasRemote ? ` on ${cfg.remote}` : ' (local only, no remote)'}.`);
  return 0;
}

function cmdClaim(cfg, pos, flags) {
  const agent = resolveAgent(cfg, flags);
  const [id, title, ...globs] = pos;
  if (!id || !title || globs.length === 0) throw new Error('Usage: lanes claim <task-id> "<title>" <path-or-glob> [...more]');
  const paths = globs.map(norm);
  const files = trackedFiles();
  let result;
  try {
    result = claimOnBoard(cfg, agent, id, title, paths, files);
  } catch (e) {
    if (e.code === 'DENIED' && cfg.logDenials) {
      // Benchmark mode: record the denied attempt so it shows up in the scoreboard.
      try {
        mutateBoard(cfg, agent, (claims) => ({ claims, event: { ts: new Date().toISOString(), agent, type: 'denied', id, paths, owners: e.owners } }), `denied ${id}`);
      } catch { /* best effort */ }
    }
    throw e;
  }
  const { claims, attempt } = result;
  out(`CLAIMED ${id} for ${agent}: ${paths.join(', ')}${attempt > 1 ? ` (won on try ${attempt})` : ''}`);
  out(`Stay inside these paths. Run "lanes release ${id}" if you abandon the task (CI releases it when your PR merges).`);
  if (flags.json) out(JSON.stringify(claims.find((c) => c.id === id)));
  return 0;
}

function claimOnBoard(cfg, agent, id, title, paths, files) {
  return mutateBoard(cfg, agent, (claims) => {
    if (claims.some((c) => c.id === id && c.status === 'active')) {
      throw new Error(`Task id "${id}" is already claimed. Pick a different id.`);
    }
    const conflicts = [];
    for (const c of claims.filter((c) => c.status === 'active' && c.agent !== agent)) {
      for (const p of paths) for (const q of c.paths) if (globsOverlap(p, q, files)) conflicts.push({ mine: p, theirs: q, owner: c.agent, id: c.id });
    }
    if (conflicts.length) {
      const lines = conflicts.map((x) => `  ${x.mine}  overlaps  ${x.theirs}  (owned by ${x.owner}, task ${x.id})`);
      const err = new Error(`DENIED: that lane is taken.\n${lines.join('\n')}\nPick other paths, or wait for ${[...new Set(conflicts.map((x) => x.owner))].join('/')} to release.`);
      err.code = 'DENIED';
      err.owners = [...new Set(conflicts.map((x) => x.owner))];
      throw err;
    }
    const ts = new Date().toISOString();
    claims.push({ id, agent, title, paths, status: 'active', claimedAt: ts });
    return { claims, event: { ts, agent, type: 'claim', id, title, paths } };
  }, `claim ${id}: ${title}`);
}

function cmdRelease(cfg, pos, flags) {
  const soft = !!flags['if-exists'];
  const agent = resolveAgent(cfg, flags, { required: !soft, lenient: soft });
  if (!agent) { out('No agent for this branch; nothing to release.'); return 0; }
  const all = !!flags.all;
  const id = pos[0];
  if (!id && !all) throw new Error('Usage: lanes release <task-id>   or   lanes release --all');
  let released = [];
  try {
    mutateBoard(cfg, agent, (claims) => {
      released = [];
      const ts = new Date().toISOString();
      for (const c of claims) {
        if (c.status !== 'active') continue;
        if (all ? c.agent === agent : c.id === id) {
          if (c.agent !== agent) throw new Error(`Task "${id}" belongs to ${c.agent}, not ${agent}. You can only release your own lanes.`);
          c.status = 'released';
          c.releasedAt = ts;
          released.push(c.id);
        }
      }
      if (!released.length) {
        const err = new Error(all ? `${agent} has no active claims.` : `No active claim "${id}".`);
        err.code = 'NOTFOUND';
        throw err;
      }
      return { claims, event: { ts, agent, type: 'release', ids: released } };
    }, `release ${all ? 'all' : id}`);
  } catch (e) {
    if (e.code === 'NOTFOUND' && flags['if-exists']) { out(`Nothing to release (${e.message})`); return 0; }
    throw e;
  }
  out(`RELEASED ${released.join(', ')} (${agent})`);
  return 0;
}

function cmdStatus(cfg, flags) {
  fetchBoard(cfg);
  const board = readBoard(cfg);
  if (!board) { out(`No board yet. Run: node .lanes/lanes.mjs init`); return 0; }
  const list = board.claims.filter((c) => flags.all || c.status === 'active');
  if (flags.json) { out(JSON.stringify(list, null, 2)); return 0; }
  if (!list.length) { out('No active claims. Every lane is open.'); return 0; }
  for (const c of list) {
    out(`${c.status === 'active' ? '●' : '○'} ${c.agent.padEnd(8)} ${c.id.padEnd(16)} ${c.title}`);
    for (const p of c.paths) out(`    ${p}`);
  }
  return 0;
}

function cmdWhoami(cfg, flags) {
  const agent = resolveAgent(cfg, flags, { required: false });
  out(agent || '(unknown: use a branch like claude/<task>, LANES_AGENT, or --agent)');
  return agent ? 0 : 1;
}

function changedFiles(base) {
  const outp = git(['diff', '--name-only', '--no-renames', `${base}...HEAD`]);
  return outp ? outp.split('\n').filter(Boolean) : [];
}

function defaultBase(cfg) {
  if (process.env.GITHUB_BASE_REF) return `${cfg.remote}/${process.env.GITHUB_BASE_REF}`;
  const remoteBase = `${cfg.remote}/${cfg.defaultBase}`;
  if (cfg.hasRemote && git(['rev-parse', '--verify', '--quiet', remoteBase], { allowFail: true })) return remoteBase;
  return cfg.defaultBase;
}

function runCheck(cfg, flags) {
  // A branch without an agent prefix (e.g. feature/x) is treated as a human:
  // no strict mode, but still can't trample an agent's active lane.
  const agent = resolveAgent(cfg, flags, { required: false, lenient: true }) || 'human';
  const strict = agent === 'human' ? false : flags['no-strict'] ? false : flags.strict ? true : cfg.strict;
  fetchBoard(cfg);
  const board = readBoard(cfg);
  const claims = board ? board.claims : [];
  const base = flags.base || defaultBase(cfg);
  const files = changedFiles(base);
  const tracked = trackedFiles();
  const rivals = claims.filter((c) => c.agent !== agent && c.status === 'active');
  const own = claims.filter((c) => c.agent === agent);
  const isShared = (f) => cfg.shared.some((g) => matches(g, f)) || norm(f).startsWith('.lanes/');
  const violations = [];
  for (const f of files) {
    if (isShared(f)) continue;
    const owner = rivals.find((c) => c.paths.some((p) => matches(p, f)));
    if (owner) violations.push({ type: 'trespass', file: f, owner: owner.agent, claim: owner.id });
    else if (strict && !own.some((c) => c.paths.some((p) => matches(p, f)))) violations.push({ type: 'unclaimed', file: f });
  }
  for (const c of own.filter((c) => c.status === 'active')) {
    for (const r of rivals) for (const p of c.paths) for (const q of r.paths) {
      if (globsOverlap(p, q, tracked)) violations.push({ type: 'overlapping-claim', claim: c.id, path: p, owner: r.agent, theirs: q });
    }
  }
  return { agent, base, strict, boardFound: !!board, files, violations, pass: violations.length === 0 };
}

function cmdCheck(cfg, flags) {
  const r = runCheck(cfg, flags);
  if (flags.json) out(JSON.stringify(r, null, 2));
  else {
    out(`Lanes check: agent=${r.agent} base=${r.base} strict=${r.strict} files=${r.files.length}`);
    if (!r.boardFound) out('  (no claim board found: every file counts as unclaimed)');
    for (const v of r.violations) out('  ✗ ' + describe(v));
    out(r.pass ? '  ✓ Stayed in lane.' : `  ${r.violations.length} violation(s). Merge blocked.`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const md = [`## Lanes check: \`${r.agent}\` ${r.pass ? '✅ stayed in lane' : '❌ left its lane'}`, '',
      `Base \`${r.base}\` · strict: ${r.strict} · files changed: ${r.files.length}`, '',
      ...r.violations.map((v) => `- ${describe(v)}`)].join('\n');
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
  }
  return r.pass ? 0 : 1;
}

function describe(v) {
  if (v.type === 'trespass') return `${v.file}: owned by ${v.owner} (task ${v.claim})`;
  if (v.type === 'unclaimed') return `${v.file}: not in any of your claims (strict mode)`;
  if (v.type === 'overlapping-claim') return `your claim ${v.claim} (${v.path}) overlaps ${v.owner}'s ${v.theirs}`;
  if (v.type === 'tamper') return `board commit ${v.commit.slice(0, 8)} by ${v.by} changed ${v.victim}'s claim ${v.id}`;
  if (v.type === 'manual-edit') return `board commit ${v.commit.slice(0, 8)} has no Lanes-Agent trailer (hand-edited?)`;
  return JSON.stringify(v);
}

// Walk board history and flag any commit where one agent touched another agent's claim.
function runAudit(cfg) {
  fetchBoard(cfg);
  const head = git(['rev-parse', '--verify', '--quiet', `${cfg.boardRef}^{commit}`], { allowFail: true });
  if (!head) return { commits: 0, violations: [] };
  const revs = git(['rev-list', '--reverse', '--first-parent', head]).split('\n').filter(Boolean);
  const violations = [];
  let prev = [];
  for (const rev of revs) {
    const msg = git(['log', '-1', '--format=%B', rev]);
    const m = msg.match(/^Lanes-Agent:\s*(\S+)/m);
    const cur = readBoardAt(rev).claims;
    if (!m) { violations.push({ type: 'manual-edit', commit: rev }); prev = cur; continue; }
    const by = m[1];
    const key = (c) => `${c.agent}\u0000${c.id}\u0000${c.claimedAt}`;
    const before = new Map(prev.map((c) => [key(c), JSON.stringify(c)]));
    const after = new Map(cur.map((c) => [key(c), JSON.stringify(c)]));
    for (const [k, v] of before) {
      const victim = k.split('\u0000')[0];
      if (victim !== by && after.get(k) !== v) violations.push({ type: 'tamper', commit: rev, by, victim, id: k.split('\u0000')[1] });
    }
    for (const [k] of after) {
      const owner = k.split('\u0000')[0];
      if (owner !== by && owner !== 'lanes' && !before.has(k)) violations.push({ type: 'tamper', commit: rev, by, victim: owner, id: k.split('\u0000')[1] });
    }
    prev = cur;
  }
  return { commits: revs.length, violations };
}

function cmdAudit(cfg, flags) {
  const r = runAudit(cfg);
  if (flags.json) out(JSON.stringify(r, null, 2));
  else {
    out(`Lanes audit: ${r.commits} board commit(s)`);
    for (const v of r.violations) out('  ✗ ' + describe(v));
    out(r.violations.length ? `  ${r.violations.length} problem(s).` : '  ✓ Nobody touched anyone else\'s claims.');
  }
  return r.violations.length ? 1 : 0;
}

function cmdLog(cfg, flags) {
  fetchBoard(cfg);
  const board = readBoard(cfg);
  if (!board) { out('No board yet.'); return 0; }
  if (flags.json) { process.stdout.write(board.events); return 0; }
  for (const line of board.events.split('\n').filter(Boolean)) {
    const e = JSON.parse(line);
    const what = e.type === 'claim' ? `claimed ${e.id} (${e.paths.join(', ')})`
      : e.type === 'release' ? `released ${e.ids.join(', ')}`
      : e.type === 'denied' ? `DENIED ${e.id} (${e.paths.join(', ')}; owned by ${(e.owners || []).join('/')})`
      : e.type;
    out(`${e.ts}  ${String(e.agent).padEnd(8)} ${what}`);
  }
  return 0;
}

const HELP = `Lanes ${VERSION}: rival AIs, one repo, a ceasefire.

Usage: node .lanes/lanes.mjs <command> [args] [--agent <name>]

  init                                  create the claim board branch (once per repo)
  claim <id> "<title>" <path|glob>...   claim paths for a task (denied if taken)
  release <id> | --all [--if-exists]    give your lane back (CI does this on merge)
  status [--all] [--json]               who owns what
  check [--base <ref>] [--no-strict]    did this branch stay in its lane? (used by CI)
  audit [--json]                        did any agent edit another agent's claim?
  log [--json]                          full claim/release history
  whoami                                which agent Lanes thinks you are

Agent identity: --agent > LANES_AGENT env > branch prefix (claude/..., grok/..., codex/...).
`;

function out(s) { process.stdout.write(s + '\n'); }

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, flags } = parseArgs(rest);
  if (!cmd || cmd === 'help' || flags.help) { out(HELP); return 0; }
  if (cmd === 'version' || cmd === '--version') { out(VERSION); return 0; }
  const cfg = loadConfig();
  switch (cmd) {
    case 'init': return cmdInit(cfg);
    case 'claim': return cmdClaim(cfg, pos, flags);
    case 'release': return cmdRelease(cfg, pos, flags);
    case 'status': return cmdStatus(cfg, flags);
    case 'check': return cmdCheck(cfg, flags);
    case 'audit': return cmdAudit(cfg, flags);
    case 'log': return cmdLog(cfg, flags);
    case 'whoami': return cmdWhoami(cfg, flags);
    default: out(`Unknown command "${cmd}".\n`); out(HELP); return 2;
  }
}

export { globToRegex, globsOverlap, matches, runCheck, runAudit };

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('lanes.mjs')) {
  try { process.exitCode = main(); }
  catch (e) { process.stderr.write((e.code === 'DENIED' ? '' : 'lanes: ') + e.message + '\n'); process.exitCode = e.code === 'DENIED' ? 3 : 1; }
}
