#!/usr/bin/env node
// Lanes: rival AIs, one repo, a ceasefire.
// Zero-dependency coordination for Claude Code, Grok Build, Codex (or any agent).
//
// The claim board lives on its own git branch (default: "lanes").
// Claiming = a commit pushed to that branch. Git rejects non-fast-forward
// pushes, so if two agents claim at the same moment, exactly one wins.
// git push is the mutex. No server.

import { execFileSync, spawnSync } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import path from 'node:path';

const VERSION = '0.2.0';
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
const VALUE_FLAGS = new Set(['agent', 'base', 'branch', 'task', 'n', 'for', 'until', 'secs', 'verify', 'tries', 'note', 'model', 'suite', 'runs']);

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

// ---------- router ----------
// Picks which model/machine gets a task, fails over when one hits its limit,
// and keeps score from results so models that keep failing drop out.
// Everything lives in one append-only log (results.jsonl), so the score is
// always rebuilt from evidence, never edited by hand.

const COST_RANK = { free: 0, local: 0, cheap: 1, subscription: 2, credits: 3, paid: 4 };
const DEFAULT_LIMIT_PATTERNS = ['rate.?limit', 'usage limit', 'quota (?:exceeded|reached|exhausted)', 'exceeded (?:your |the )?(?:current )?quota', 'too many requests', '\\b429\\b', 'limit reached', 'out of credits'];
// Exit 75 (EX_TEMPFAIL) means "busy, try later": a limit, never a scored fail.
const DEFAULT_LIMIT_EXIT_CODES = [75];
const POLICY_DEFAULTS = { minRuns: 10, probationBelow: 0.7, retireBelow: 0.5, window: 50, cooldown: '5h' };
const USABLE = new Set(['new', 'ok', 'probation']);

function parseDuration(s) {
  const m = String(s).trim().match(/^(\d+(?:\.\d+)?)\s*(s|m|h|d)$/i);
  if (!m) throw new Error(`Bad duration "${s}". Use a number and a unit, like 30m, 5h or 1d.`);
  return Number(m[1]) * { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[m[2].toLowerCase()];
}

// Hive Brain (or any brain) keeps model bindings as backends + bots.
// Turn them into Lanes models + tasks so the router can read them as-is.
function fromBindings(data) {
  const models = {};
  for (const [id, b] of Object.entries(data.backends || {})) {
    models[id] = { provider: b.provider, baseUrl: b.base_url, model: b.model, cost: b.cost_tier, contextBudget: b.context_budget, notes: b.notes, tags: [] };
  }
  const tasks = {};
  for (const [slug, bot] of Object.entries(data.bots || {})) {
    const fb = Array.isArray(bot.fallback) ? bot.fallback : [bot.fallback];
    tasks[slug] = [bot.preferred, ...fb].filter(Boolean);
  }
  return { models, tasks };
}

function loadRouter() {
  const root = git(['rev-parse', '--show-toplevel'], { allowFail: true }) || process.cwd();
  const cfgFile = path.join(root, '.lanes', 'config.json');
  const cfg = fs.existsSync(cfgFile) ? JSON.parse(fs.readFileSync(cfgFile, 'utf8')) : {};
  const rc = { registry: '.lanes/models.json', state: '.lanes/state', log: null, bindings: null, commitState: false, ...(cfg.router || {}) };
  const abs = (p) => (p ? (path.isAbsolute(p) ? p : path.join(root, p)) : null);
  const reg = { models: {}, tasks: {}, machines: {}, policy: {} };
  const layer = (src) => {
    for (const [id, m] of Object.entries(src.models || {})) reg.models[id] = { ...(reg.models[id] || {}), ...m };
    Object.assign(reg.tasks, src.tasks || {});
    Object.assign(reg.machines, src.machines || {});
    Object.assign(reg.policy, src.policy || {});
  };
  let found = false;
  const bindings = abs(process.env.LANES_ROUTER_BINDINGS || rc.bindings);
  if (bindings) {
    if (!fs.existsSync(bindings)) throw new Error(`router.bindings points to ${bindings}, which doesn't exist.`);
    layer(fromBindings(JSON.parse(fs.readFileSync(bindings, 'utf8'))));
    found = true;
  }
  // The registry is layered on top, so it can add quotas, commands and tags
  // to models that came from the bindings without editing that file.
  const registry = abs(process.env.LANES_ROUTER_REGISTRY || rc.registry);
  if (fs.existsSync(registry)) { layer(JSON.parse(fs.readFileSync(registry, 'utf8'))); found = true; }
  if (!found) throw new Error(`No models to route to. Copy .lanes/models.example.json to ${rc.registry}, or set "router": {"bindings": "<path>"} in .lanes/config.json.`);
  const policy = { ...POLICY_DEFAULTS, ...reg.policy, ...(rc.policy || {}) };
  const stateDir = abs(process.env.LANES_ROUTER_STATE || rc.state);
  fs.mkdirSync(stateDir, { recursive: true });
  const gi = path.join(stateDir, '.gitignore');
  if (!rc.commitState && !fs.existsSync(gi)) fs.writeFileSync(gi, '*\n');
  const log = abs(process.env.LANES_ROUTER_LOG || rc.log) || path.join(stateDir, 'results.jsonl');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  return { root, reg, policy, log };
}

function readLog(R) {
  if (!fs.existsSync(R.log)) return [];
  const outp = [];
  for (const line of fs.readFileSync(R.log, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { outp.push(JSON.parse(line)); } catch { /* skip a torn line */ }
  }
  return outp;
}

// Records carry id/actor/type so a brain repo with a strict log schema
// (Hive Brain's logs/<slug>.jsonl) can keep this file as-is.
function appendLog(R, entry) {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const actor = process.env.LANES_AGENT || 'lanes';
  fs.appendFileSync(R.log, JSON.stringify({ id, ts: new Date().toISOString(), actor, type: `route.${entry.outcome}`, ...entry }) + '\n');
}

function modelStats(R, now = Date.now()) {
  const stats = {};
  for (const id of Object.keys(R.reg.models)) stats[id] = { id, runs: [], limitedUntil: 0 };
  for (const e of readLog(R)) {
    const s = stats[e.model];
    if (!s) continue;
    if (e.outcome === 'limit') s.limitedUntil = Math.max(s.limitedUntil, Date.parse(e.until) || 0);
    else if (e.outcome === 'clear') s.limitedUntil = 0;
    else if (e.outcome === 'reset') { s.runs = []; s.limitedUntil = 0; }
    else if (e.outcome === 'pass' || e.outcome === 'fail') s.runs.push(e);
  }
  const P = R.policy;
  for (const s of Object.values(stats)) {
    const m = R.reg.models[s.id];
    const last = s.runs.slice(-P.window);
    s.pass = last.filter((e) => e.outcome === 'pass').length;
    s.fail = last.length - s.pass;
    s.total = s.runs.length;
    s.score = (s.pass + 1) / (last.length + 2); // smoothed: a new model starts at 0.5, not 0 or 1
    s.lastHour = s.runs.filter((e) => Date.parse(e.ts) >= now - 36e5).length;
    s.quota = null;
    if (m.quota && m.quota.runs && m.quota.window) {
      const since = now - parseDuration(m.quota.window);
      s.quota = { used: s.runs.filter((e) => Date.parse(e.ts) >= since).length, max: m.quota.runs, window: m.quota.window };
    }
    const judged = last.length >= P.minRuns && !m.pinned;
    if (m.enabled === false) s.status = 'disabled';
    else if (judged && s.score < P.retireBelow) s.status = 'retired';
    else if (s.limitedUntil > now) s.status = 'cooldown';
    else if (s.quota && s.quota.used >= s.quota.max) s.status = 'quota';
    else if (judged && s.score < P.probationBelow) s.status = 'probation';
    else s.status = last.length < P.minRuns ? 'new' : 'ok';
  }
  return stats;
}

function rankModels(R, task, { exclude = new Set(), now } = {}) {
  const stats = modelStats(R, now);
  const order = task ? R.reg.tasks[task] : null;
  let ids = Object.keys(R.reg.models);
  if (order) ids = order.filter((id) => R.reg.models[id]);
  else if (task) ids = ids.filter((id) => { const t = R.reg.models[id].tags || []; return t.includes(task) || t.includes('*'); });
  const cand = ids.filter((id) => !exclude.has(id)).map((id) => ({ id, m: R.reg.models[id], s: stats[id], pos: order ? order.indexOf(id) : 0 }));
  const statusRank = (c) => (c.s.status === 'probation' ? 1 : 0);
  const costRank = (c) => COST_RANK[c.m.cost] ?? 2;
  const usable = cand.filter((c) => USABLE.has(c.s.status)).sort((a, b) =>
    statusRank(a) - statusRank(b) // performers before models on probation
    || a.pos - b.pos              // an explicit task order is a human decision
    || costRank(a) - costRank(b)  // free/local before paid, to stretch usage
    || b.s.score - a.s.score      // then the best record
    || a.s.lastHour - b.s.lastHour); // then spread load
  return { usable, blocked: cand.filter((c) => !USABLE.has(c.s.status)) };
}

function describeModel(c) {
  const { id, m, s } = c;
  return { id, status: s.status, score: Number(s.score.toFixed(2)), pass: s.pass, fail: s.fail, provider: m.provider || null, machine: m.machine || null, model: m.model || null, baseUrl: m.baseUrl || null, cmd: m.cmd || null, cost: m.cost || null };
}

function whyBlocked(c) {
  if (c.s.status === 'cooldown') return `${c.id}: cooling down until ${new Date(c.s.limitedUntil).toISOString()}`;
  if (c.s.status === 'quota') return `${c.id}: used ${c.s.quota.used}/${c.s.quota.max} runs in the last ${c.s.quota.window}`;
  if (c.s.status === 'retired') return `${c.id}: retired (score ${c.s.score.toFixed(2)}). Fix or replace it, then "lanes route reset ${c.id}"`;
  return `${c.id}: ${c.s.status}`;
}

function noModel(task, blocked) {
  const lines = blocked.map((c) => '  ' + whyBlocked(c));
  const err = new Error(`No model available${task ? ` for task "${task}"` : ''}.${lines.length ? '\n' + lines.join('\n') : ' Nothing in the registry matches it.'}`);
  err.code = 'NOMODEL';
  return err;
}

function fill(template, info) {
  return template.replace(/\{(id|model|baseUrl|provider|cmd|machine)\}/g, (_, k) => (info[k] ?? ''));
}

function modelEnv(info, task) {
  return {
    LANES_MODEL_ID: info.id, LANES_MODEL: info.model || '', LANES_BASE_URL: info.baseUrl || '',
    LANES_PROVIDER: info.provider || '', LANES_MACHINE: info.machine || '', LANES_CMD: info.cmd || '', LANES_TASK: task || '',
  };
}

function cmdRoutePick(R, flags) {
  const task = flags.task || null;
  const n = Math.max(1, Number(flags.n) || 1);
  const { usable, blocked } = rankModels(R, task);
  if (!usable.length) throw noModel(task, blocked);
  const picks = usable.slice(0, n).map(describeModel);
  if (flags.json) { out(JSON.stringify(n === 1 && !flags.all ? picks[0] : picks, null, 2)); return 0; }
  for (const p of picks) out(`${p.id}  (${p.status}, score ${p.score}, ${p.cost || 'cost?'}${p.machine ? `, on ${p.machine}` : ''})`);
  return 0;
}

function cmdRouteRun(R, flags, command) {
  if (!command.length) throw new Error('Usage: lanes route run --task <task> [--verify "<cmd>"] [--tries 3] -- <command with {model} {baseUrl} {cmd} ...>');
  const task = flags.task || null;
  const tries = Math.max(1, Number(flags.tries) || 3);
  const template = command.length === 1 ? command[0] : command.map((a) => (/[\s"'$`]/.test(a) ? `'${a.replace(/'/g, `'\\''`)}'` : a)).join(' ');
  const tried = new Set();
  let lastCode = 4;
  for (let attempt = 1; attempt <= tries; attempt++) {
    const { usable, blocked } = rankModels(R, task, { exclude: tried });
    if (!usable.length) {
      if (attempt === 1) throw noModel(task, blocked);
      out(`lanes route: no more models to fail over to after ${tried.size} tried.`);
      break;
    }
    const c = usable[0];
    const info = describeModel(c);
    tried.add(c.id);
    const env = { ...process.env, ...modelEnv(info, task) };
    out(`→ ${c.id} (${info.status}, score ${info.score})${attempt > 1 ? ` [failover ${attempt - 1}]` : ''}`);
    const t0 = Date.now();
    const r = spawnSync(fill(template, info), { shell: true, encoding: 'utf8', env, maxBuffer: 256 * 1024 * 1024, stdio: ['inherit', 'pipe', 'pipe'] });
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    const code = r.status ?? 1;
    const secs = Math.round((Date.now() - t0) / 100) / 10;
    if (code !== 0) {
      // A model's own limitPatterns add to the defaults; they never replace them.
      const patterns = [...DEFAULT_LIMIT_PATTERNS, ...(c.m.limitPatterns || [])];
      const exitCodes = c.m.limitExitCodes || DEFAULT_LIMIT_EXIT_CODES;
      const text = `${r.stdout || ''}\n${r.stderr || ''}`;
      if (exitCodes.includes(code) || patterns.some((p) => new RegExp(p, 'i').test(text))) {
        const until = new Date(Date.now() + parseDuration(c.m.cooldown || R.policy.cooldown)).toISOString();
        appendLog(R, { model: c.id, task, outcome: 'limit', until, note: exitCodes.includes(code) ? `exit ${code}` : 'detected in output' });
        out(`LIMIT ${c.id}: cooling down until ${until}. Failing over.`);
        lastCode = code;
        continue;
      }
    }
    let pass = code === 0;
    let note = pass ? null : `exit ${code}`;
    if (pass && flags.verify) {
      const v = spawnSync(fill(String(flags.verify), info), { shell: true, env, stdio: 'inherit' });
      pass = v.status === 0;
      if (!pass) note = `verify exit ${v.status}`;
    }
    appendLog(R, { model: c.id, task, outcome: pass ? 'pass' : 'fail', secs, ...(note ? { note } : {}) });
    if (pass) { out(`PASS ${c.id} in ${secs}s`); return 0; }
    out(`FAIL ${c.id}: ${note}.${flags['no-failover'] ? '' : ' Trying the next model.'}`);
    lastCode = code || 1;
    if (flags['no-failover']) break;
  }
  return lastCode || 1;
}

function requireModel(R, id) {
  if (!id) throw new Error('Name a model id (see "lanes route board").');
  if (!R.reg.models[id]) throw new Error(`Unknown model "${id}". Known: ${Object.keys(R.reg.models).join(', ')}`);
}

function cmdRouteRecord(R, pos, flags) {
  const [id, outcome] = pos;
  requireModel(R, id);
  if (!['pass', 'fail'].includes(outcome)) throw new Error('Usage: lanes route record <model> pass|fail [--task t] [--secs n] [--reverted] [--note "..."]');
  const final = flags.reverted ? 'fail' : outcome;
  const note = flags.reverted ? ['reverted by a human', flags.note].filter((x) => typeof x === 'string').join('; ') : flags.note;
  appendLog(R, { model: id, task: flags.task || null, outcome: final, ...(flags.secs ? { secs: Number(flags.secs) } : {}), ...(typeof note === 'string' ? { note } : {}) });
  out(`Recorded ${final} for ${id}.`);
  return 0;
}

function cmdRouteLimit(R, pos, flags) {
  requireModel(R, pos[0]);
  const m = R.reg.models[pos[0]];
  const until = flags.until ? new Date(flags.until) : new Date(Date.now() + parseDuration(flags.for || m.cooldown || R.policy.cooldown));
  if (Number.isNaN(until.getTime())) throw new Error(`Bad --until "${flags.until}". Use an ISO time like 2026-12-05T18:00:00Z.`);
  appendLog(R, { model: pos[0], outcome: 'limit', until: until.toISOString(), note: typeof flags.note === 'string' ? flags.note : 'marked by hand' });
  out(`${pos[0]} is cooling down until ${until.toISOString()}.`);
  return 0;
}

function cmdRouteBoard(R, flags) {
  const stats = modelStats(R);
  const rows = Object.keys(R.reg.models).map((id) => describeModel({ id, m: R.reg.models[id], s: stats[id] }));
  const runs = Object.values(stats).flatMap((s) => s.runs);
  const freeRuns = runs.filter((e) => (COST_RANK[R.reg.models[e.model]?.cost] ?? 2) === 0).length;
  const summary = { runs: runs.length, freeShare: runs.length ? Number((freeRuns / runs.length).toFixed(2)) : null, statuses: {} };
  for (const r of rows) summary.statuses[r.status] = (summary.statuses[r.status] || 0) + 1;
  if (flags.json) { out(JSON.stringify({ summary, models: rows.map((r) => ({ ...r, quota: stats[r.id].quota, limitedUntil: stats[r.id].limitedUntil ? new Date(stats[r.id].limitedUntil).toISOString() : null })) }, null, 2)); return 0; }
  out(`Runs logged: ${summary.runs}${summary.freeShare !== null ? ` · on free/local models: ${Math.round(summary.freeShare * 100)}%` : ''}`);
  out(`${'MODEL'.padEnd(18)} ${'STATUS'.padEnd(10)} SCORE  PASS/FAIL  ${'QUOTA'.padEnd(10)} COST`);
  for (const r of rows) {
    const q = stats[r.id].quota;
    out(`${r.id.padEnd(18)} ${r.status.padEnd(10)} ${r.score.toFixed(2).padEnd(6)} ${`${r.pass}/${r.fail}`.padEnd(10)} ${(q ? `${q.used}/${q.max}` : '-').padEnd(10)} ${r.cost || '-'}`);
  }
  return 0;
}

function magicPacket(mac) {
  const hex = String(mac).replace(/[^0-9a-f]/gi, '');
  if (hex.length !== 12) throw new Error(`Bad MAC address "${mac}". Use the form aa:bb:cc:dd:ee:ff.`);
  const macBuf = Buffer.from(hex, 'hex');
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(macBuf)]);
}

function cmdRouteWake(R, pos) {
  const name = pos[0];
  const mach = R.reg.machines[name];
  if (!mach || !mach.mac) throw new Error(`No machine "${name || ''}" with a "mac" in the registry's "machines".`);
  const packet = magicPacket(mach.mac);
  const host = mach.broadcast || '255.255.255.255';
  const port = mach.port || 9;
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    sock.once('error', (e) => { sock.close(); reject(e); });
    sock.bind(() => {
      sock.setBroadcast(true);
      sock.send(packet, port, host, (e) => {
        sock.close();
        if (e) return reject(e);
        out(`Sent Wake-on-LAN to ${name} (${mach.mac}) via ${host}:${port}. Give it a minute to boot.`);
        resolve(0);
      });
    });
  });
}

function suitePaths(R, which) {
  const dir = path.join(R.root, '.lanes', 'evals');
  if (!which) {
    if (!fs.existsSync(dir)) throw new Error(`No suites in ${dir}.`);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(dir, f));
    if (!files.length) throw new Error(`No suites in ${dir}.`);
    return files;
  }
  if (fs.existsSync(which)) return [path.resolve(which)];
  const named = path.join(dir, String(which).endsWith('.json') ? which : `${which}.json`);
  if (fs.existsSync(named)) return [named];
  throw new Error(`No suite "${which}".`);
}

function compileCheckReg(pattern) {
  let src = String(pattern);
  let flags = '';
  const inline = src.match(/^\(\?([a-z]+)\)/i);
  if (inline) { flags = inline[1]; src = src.slice(inline[0].length); }
  return new RegExp(src, flags);
}

function jsonFromAnswer(text) {
  const t = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(t); } catch { /* the model may wrap the object in a sentence */ }
  const i = t.indexOf('{');
  const j = t.lastIndexOf('}');
  if (i >= 0 && j > i) return JSON.parse(t.slice(i, j + 1));
  const err = new Error('bad_json');
  err.name = 'bad_json';
  throw err;
}

function fieldAt(obj, dotted) {
  let cur = obj;
  for (const part of String(dotted).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

function checkOne(text, check) {
  const values = check.values || (check.value !== undefined ? [check.value] : []);
  const body = String(text);
  switch (check.type) {
    case 'equals': return body.trim() === String(check.value);
    case 'equals_ci': return body.trim().toLowerCase() === String(check.value).toLowerCase();
    case 'contains':
    case 'contains_all': return values.every((v) => body.includes(String(v)));
    case 'contains_any': return values.some((v) => body.includes(String(v)));
    case 'not_contains': return values.every((v) => !body.includes(String(v)));
    case 'regex': return compileCheckReg(check.pattern).test(body);
    case 'not_regex': return !compileCheckReg(check.pattern).test(body);
    case 'max_words': return (body.trim() ? body.trim().split(/\s+/).length : 0) <= Number(check.value);
    case 'max_chars': return body.length <= Number(check.value);
    case 'hashtag_count': {
      const n = (body.match(/#[\p{L}\p{N}_]+/gu) || []).length;
      return n >= (check.min ?? 0) && n <= (check.max ?? Infinity);
    }
    case 'json_valid': {
      try { jsonFromAnswer(body); return true; } catch { return false; }
    }
    case 'json_field': {
      try { return Object.is(fieldAt(jsonFromAnswer(body), check.path), check.equals); } catch { return false; }
    }
    default: {
      const err = new Error('bad_check');
      err.name = 'bad_check';
      throw err;
    }
  }
}

function firstFailedCheck(text, checks) {
  for (const check of checks || []) if (!checkOne(text, check)) return check.type || 'check';
  return null;
}

function namedError(name) {
  const err = new Error(name);
  err.name = name;
  return err;
}

async function chatComplete(model, { system, prompt, maxTokens, temperature }) {
  const base = String(model.baseUrl).replace(/\/$/, '');
  const url = /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
  const body = {
    model: model.model || model.id,
    messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }],
  };
  if (maxTokens != null) body.max_tokens = maxTokens;
  if (temperature != null) body.temperature = temperature;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120000),
    });
  } catch (e) {
    throw namedError(e.name === 'TimeoutError' || e.name === 'AbortError' ? 'chat_timeout' : 'chat_unreachable');
  }
  if (!res.ok) throw namedError('chat_http');
  let data;
  try { data = await res.json(); } catch { throw namedError('chat_parse'); }
  const msg = data?.choices?.[0]?.message?.content;
  const text = Array.isArray(msg) ? msg.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('') : msg;
  if (typeof text !== 'string') throw namedError('chat_parse');
  return text;
}

function runCmdModel(cmd, prompt) {
  const r = spawnSync(cmd, { shell: true, input: prompt, encoding: 'utf8', maxBuffer: 1024 * 1024, windowsHide: true });
  if (r.error || r.status !== 0) throw namedError('cmd_exit');
  return r.stdout || '';
}

async function askModel(model, spec) {
  if (model.baseUrl) return chatComplete(model, spec);
  if (model.cmd) return runCmdModel(model.cmd, spec.prompt);
  throw namedError('no_endpoint');
}

async function cmdRouteEval(R, flags) {
  requireModel(R, flags.model);
  const model = { id: flags.model, ...R.reg.models[flags.model] };
  const files = suitePaths(R, flags.suite);
  const runsFlag = flags.runs != null && flags.runs !== true ? Math.max(1, Number(flags.runs) || 1) : null;
  let pass = 0;
  let fail = 0;
  for (const file of files) {
    const suite = JSON.parse(fs.readFileSync(file, 'utf8'));
    const runs = runsFlag || Math.max(1, Number(suite.runs) || 1);
    const task = suite.job || path.basename(file, '.json');
    for (const cse of suite.cases || []) {
      for (let n = 0; n < runs; n++) {
        const t0 = Date.now();
        let outcome = 'pass';
        let note = null;
        try {
          const text = await askModel(model, {
            system: suite.system || '',
            prompt: cse.prompt,
            maxTokens: suite.max_tokens,
            temperature: suite.temperature,
          });
          note = firstFailedCheck(text, cse.checks);
          if (note) outcome = 'fail';
        } catch (e) {
          outcome = 'fail';
          note = e.name || 'error';
        }
        const secs = Math.round((Date.now() - t0) / 100) / 10;
        appendLog(R, { model: model.id, task, outcome, secs, ...(note ? { note } : {}) });
        if (outcome === 'pass') pass += 1;
        else fail += 1;
        out(`${outcome === 'pass' ? 'PASS' : 'FAIL'} ${task}/${cse.id}${note ? ` ${note}` : ''} ${secs}s`);
      }
    }
  }
  out(`${pass} passed, ${fail} failed`);
  return fail ? 1 : 0;
}

function cmdRoute(sub, pos, flags, command) {
  const R = loadRouter();
  switch (sub) {
    case 'pick': return cmdRoutePick(R, flags);
    case 'run': return cmdRouteRun(R, flags, command);
    case 'record': return cmdRouteRecord(R, pos, flags);
    case 'limit': return cmdRouteLimit(R, pos, flags);
    case 'clear': requireModel(R, pos[0]); appendLog(R, { model: pos[0], outcome: 'clear' }); out(`${pos[0]}: cooldown cleared.`); return 0;
    case 'reset': requireModel(R, pos[0]); appendLog(R, { model: pos[0], outcome: 'reset', note: typeof flags.note === 'string' ? flags.note : null }); out(`${pos[0]}: score history reset (fixed or upgraded). It starts over as new.`); return 0;
    case 'board': case undefined: return cmdRouteBoard(R, flags);
    case 'wake': return cmdRouteWake(R, pos);
    case 'eval': return cmdRouteEval(R, flags);
    default: throw new Error(`Unknown route command "${sub}". Try: pick, run, record, limit, clear, reset, board, wake, eval.`);
  }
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

Router (pick a model, fail over at limits, keep score):
  route board [--json]                  every model: status, score, quota, cost
  route pick --task <t> [--n K] [--json]   best available model(s) for a task
  route run --task <t> [--verify "<cmd>"] [--tries 3] -- <command>
                                        run on the best model; on a limit or failure,
                                        try the next one. {model} {baseUrl} {cmd} {id}
                                        {provider} {machine} are filled in
  route record <model> pass|fail [--task t] [--reverted]   log a result from outside
  route limit <model> [--for 5h | --until <iso>]           mark a model rate-limited
  route clear <model> | reset <model>   end a cooldown | start a fixed model over
  route wake <machine>                  send Wake-on-LAN to a machine in the registry
  route eval --model <id> [--suite name] [--runs N]
                                        run a fixed suite at baseUrl or cmd.
                                        checks are exact (no judge model).
                                        the log stores pass/fail, seconds and
                                        the failed check name, never the answer

Agent identity: --agent > LANES_AGENT env > branch prefix (claude/..., grok/..., codex/...).
`;

function out(s) { process.stdout.write(s + '\n'); }

function main() {
  const [cmd, ...all] = process.argv.slice(2);
  const dd = all.indexOf('--');
  const rest = dd < 0 ? all : all.slice(0, dd);
  const command = dd < 0 ? [] : all.slice(dd + 1);
  const { pos, flags } = parseArgs(rest);
  if (!cmd || cmd === 'help' || flags.help) { out(HELP); return 0; }
  if (cmd === 'version' || cmd === '--version') { out(VERSION); return 0; }
  if (cmd === 'route') return cmdRoute(pos[0], pos.slice(1), flags, command); // works outside git too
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

export { globToRegex, globsOverlap, matches, runCheck, runAudit, fromBindings, magicPacket, parseDuration };

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('lanes.mjs')) {
  const fail = (e) => {
    process.stderr.write((e.code === 'DENIED' ? '' : 'lanes: ') + e.message + '\n');
    process.exitCode = e.code === 'DENIED' ? 3 : e.code === 'NOMODEL' ? 4 : 1;
  };
  try {
    const r = main();
    if (r && typeof r.then === 'function') r.then((c) => { process.exitCode = c; }, fail);
    else process.exitCode = r;
  } catch (e) { fail(e); }
}
