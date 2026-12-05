// End-to-end tests: a bare "GitHub" remote, three agent clones, real git.
// Run: node test/run-tests.mjs
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dgram from 'node:dgram';
import { globToRegex, globsOverlap, fromBindings, magicPacket, parseDuration } from '../.lanes/lanes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.resolve(here, '..');
let passed = 0, failed = 0;
const ok = (cond, name) => { if (cond) { passed++; console.log('  ✓ ' + name); } else { failed++; console.log('  ✗ ' + name); } };

// ---- unit: globs ----
console.log('globs');
ok(globToRegex('src/auth').test('src/auth/login.js'), 'plain dir covers children');
ok(globToRegex('src/auth').test('src/auth'), 'plain path matches itself');
ok(!globToRegex('src/auth').test('src/authz/x.js'), 'plain dir does not leak to sibling prefix');
ok(globToRegex('src/**').test('src/a/b/c.js'), '** matches deep');
ok(globToRegex('src/**/*.css').test('src/x.css'), '**/ matches zero dirs');
ok(!globToRegex('src/*.js').test('src/a/b.js'), '* stays in one dir');
ok(globsOverlap('src/**', 'src/auth/x.js', []), 'broad vs file overlaps');
ok(!globsOverlap('src/auth', 'src/billing', []), 'sibling dirs do not overlap');
ok(globsOverlap('src/*.js', 'src/*.css', []) === false, 'disjoint extensions do not overlap (no files)');
ok(globsOverlap('src/*.js', 'src/a.js', []), 'literal file vs glob overlaps');

// ---- e2e ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lanes-test-'));
// lanes check prefers GITHUB_HEAD_REF / GITHUB_BASE_REF over the repo it is
// run in. That is what the Action wants. These fixtures must not inherit the
// outer pull_request, or every temp branch looks like the PR branch. A caller
// that passes one of these keys is opting into the Actions simulation.
const ACTIONS_ENV = ['GITHUB_HEAD_REF', 'GITHUB_BASE_REF', 'GITHUB_STEP_SUMMARY'];
const sh = (cwd, cmd, args, env = {}) => {
  const merged = { ...process.env, ...env };
  for (const key of ACTIONS_ENV) if (!(key in env)) delete merged[key];
  return spawnSync(cmd, args, { cwd, encoding: 'utf8', env: merged });
};
const g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const ident = ['-c', 'user.name=t', '-c', 'user.email=t@t'];

const remote = path.join(tmp, 'remote.git');
g(tmp, 'init', '-q', '--bare', '-b', 'main', remote);
const seed = path.join(tmp, 'seed');
g(tmp, 'clone', '-q', remote, seed);
fs.cpSync(path.join(KIT, '.lanes'), path.join(seed, '.lanes'), { recursive: true });
fs.mkdirSync(path.join(seed, 'src/auth'), { recursive: true });
fs.mkdirSync(path.join(seed, 'src/billing'), { recursive: true });
fs.writeFileSync(path.join(seed, 'src/auth/login.js'), '// login\n');
fs.writeFileSync(path.join(seed, 'src/billing/pay.js'), '// pay\n');
fs.writeFileSync(path.join(seed, 'src/shared.js'), '// shared\n');
fs.writeFileSync(path.join(seed, 'HANDOFF.md'), '# Handoff\n');
g(seed, 'checkout', '-q', '-b', 'main');
g(seed, 'add', '-A'); g(seed, ...ident, 'commit', '-q', '-m', 'seed'); g(seed, 'push', '-q', 'origin', 'main');

const lanes = (cwd, args, env) => sh(cwd, 'node', ['.lanes/lanes.mjs', ...args], env);
console.log('e2e');
ok(lanes(seed, ['init']).status === 0, 'init creates board');
ok(lanes(seed, ['init']).stdout.includes('already exists'), 'init is idempotent');

const clone = (name) => { const d = path.join(tmp, name); g(tmp, 'clone', '-q', remote, d); return d; };
const C = clone('claude'), X = clone('grok'), O = clone('codex');

let r = lanes(C, ['claim', 'auth', 'Login flow', 'src/auth'], { LANES_AGENT: 'claude' });
ok(r.status === 0, 'claude claims src/auth');
r = lanes(X, ['claim', 'auth2', 'Session tokens', 'src/auth/session.js'], { LANES_AGENT: 'grok' });
ok(r.status === 3 && /DENIED/.test(r.stderr), 'grok denied overlapping claim (exit 3)');
r = lanes(X, ['claim', 'billing', 'Billing', 'src/billing/**'], { LANES_AGENT: 'grok' });
ok(r.status === 0, 'grok claims src/billing/**');
r = lanes(O, ['claim', 'auth', 'dup id', 'docs'], { LANES_AGENT: 'codex' });
ok(r.status !== 0, 'duplicate active task id rejected');
r = lanes(O, ['release', 'auth'], { LANES_AGENT: 'codex' });
ok(r.status !== 0 && /belongs to claude/.test(r.stderr), "codex can't release claude's lane");

// race: fire two claims for the same path at once
const race = (cwd, args, agent) => new Promise((res) => {
  const env = { ...process.env, LANES_AGENT: agent };
  for (const key of ACTIONS_ENV) delete env[key];
  spawn('node', ['.lanes/lanes.mjs', ...args], { cwd, env, stdio: 'ignore' }).on('close', res);
});
const codes = await Promise.all([
  race(C, ['claim', 'r1', 'race', 'src/shared.js'], 'claude'),
  race(O, ['claim', 'r2', 'race', 'src/shared.js'], 'codex'),
]);
ok(codes.filter((c) => c === 0).length === 1 && codes.filter((c) => c === 3).length === 1, `race: exactly one winner (codes ${codes.join(',')})`);
const st = JSON.parse(lanes(C, ['status', '--json']).stdout);
ok(st.filter((c) => c.paths.includes('src/shared.js')).length === 1, 'board holds one owner for the raced file');
const raceWinner = st.find((c) => c.paths.includes('src/shared.js')).agent;
lanes(raceWinner === 'claude' ? C : O, ['release', raceWinner === 'claude' ? 'r1' : 'r2'], { LANES_AGENT: raceWinner });

// stress: 9 concurrent claims on distinct paths -> all must land (retry on push rejection)
{
  const jobs = [];
  for (let i = 0; i < 9; i++) {
    const [dir, agent] = [[C, 'claude'], [X, 'grok'], [O, 'codex']][i % 3];
    jobs.push(race(dir, ['claim', `s${i}`, 'stress', `stress/f${i}.txt`], agent));
  }
  const res = await Promise.all(jobs);
  const board = JSON.parse(lanes(C, ['status', '--json']).stdout);
  ok(res.every((c) => c === 0) && board.filter((c) => c.id.startsWith('s')).length === 9, `stress: 9 concurrent claims all landed (codes ${res.join('')})`);
  for (let i = 0; i < 9; i++) { const [dir, agent] = [[C, 'claude'], [X, 'grok'], [O, 'codex']][i % 3]; lanes(dir, ['release', `s${i}`], { LANES_AGENT: agent }); }
}

// check: claude stays in lane
g(C, 'checkout', '-q', '-b', 'claude/auth');
fs.appendFileSync(path.join(C, 'src/auth/login.js'), 'export const login = 1;\n');
fs.appendFileSync(path.join(C, 'HANDOFF.md'), '- claude: login done\n');
g(C, 'add', '-A'); g(C, ...ident, 'commit', '-q', '-m', 'login');
r = lanes(C, ['check']);
ok(r.status === 0 && /Stayed in lane/.test(r.stdout), 'check passes when in lane (agent from branch name)');

// check: grok trespasses on claude's lane
g(X, 'checkout', '-q', '-b', 'grok/billing');
fs.appendFileSync(path.join(X, 'src/billing/pay.js'), 'export const pay = 1;\n');
fs.appendFileSync(path.join(X, 'src/auth/login.js'), '// sneaky\n');
g(X, 'add', '-A'); g(X, ...ident, 'commit', '-q', '-m', 'billing + sneak');
r = lanes(X, ['check', '--json']);
const rep = JSON.parse(r.stdout);
ok(r.status === 1 && rep.violations.some((v) => v.type === 'trespass' && v.owner === 'claude'), 'check catches trespass');

// strict: unclaimed file
g(O, 'checkout', '-q', '-b', 'codex/docs');
fs.writeFileSync(path.join(O, 'README.md'), '# hi\n');
g(O, 'add', '-A'); g(O, ...ident, 'commit', '-q', '-m', 'docs');
r = lanes(O, ['check', '--json']);
ok(r.status === 1 && JSON.parse(r.stdout).violations[0].type === 'unclaimed', 'strict mode flags unclaimed files');
ok(lanes(O, ['check', '--no-strict']).status === 0, '--no-strict allows unclaimed files');

// GitHub Actions env simulation
r = lanes(X, ['check'], { GITHUB_HEAD_REF: 'grok/billing', GITHUB_BASE_REF: 'main', GITHUB_STEP_SUMMARY: path.join(tmp, 'summary.md') });
ok(r.status === 1 && fs.readFileSync(path.join(tmp, 'summary.md'), 'utf8').includes('left its lane'), 'CI mode writes step summary and fails');

// audit: clean, then a hand-forged board commit where grok releases claude's claim
ok(lanes(C, ['audit']).status === 0, 'audit clean');
{
  const B = clone('forger');
  g(B, 'fetch', '-q', 'origin', 'lanes:lanes'); g(B, 'checkout', '-q', 'lanes');
  const j = JSON.parse(fs.readFileSync(path.join(B, 'claims.json'), 'utf8'));
  j.claims.find((c) => c.agent === 'claude' && c.id === 'auth').status = 'released';
  fs.writeFileSync(path.join(B, 'claims.json'), JSON.stringify(j, null, 2));
  g(B, 'add', '-A'); g(B, ...ident, 'commit', '-q', '-m', 'free up auth\n\nLanes-Agent: grok'); g(B, 'push', '-q', 'origin', 'lanes');
}
r = lanes(C, ['audit', '--json']);
ok(r.status === 1 && JSON.parse(r.stdout).violations.some((v) => v.type === 'tamper' && v.by === 'grok' && v.victim === 'claude'), 'audit catches grok tampering with claude claim');

// log
ok(/claimed auth/.test(lanes(C, ['log']).stdout), 'log shows history');

// local mode (no remote, worktrees share refs)
const L = path.join(tmp, 'local');
fs.mkdirSync(L); g(L, 'init', '-q', '-b', 'main');
fs.cpSync(path.join(KIT, '.lanes'), path.join(L, '.lanes'), { recursive: true });
fs.writeFileSync(path.join(L, 'a.txt'), 'a'); g(L, 'add', '-A'); g(L, ...ident, 'commit', '-q', '-m', 'x');
ok(lanes(L, ['init']).status === 0, 'local mode init (no remote)');
g(L, 'worktree', 'add', '-q', '-b', 'grok/x', path.join(tmp, 'local-wt'));
ok(lanes(L, ['claim', 't1', 'a', 'a.txt'], { LANES_AGENT: 'claude' }).status === 0, 'local claim');
ok(lanes(path.join(tmp, 'local-wt'), ['claim', 't2', 'a', 'a.txt']).status === 3, 'worktree sees local claim (shared refs)');

// installer
console.log('installer');
{
  const T = path.join(tmp, 'target');
  fs.mkdirSync(T); g(T, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(T, 'AGENTS.md'), '# My rules\n\nUse tabs.\n');
  fs.writeFileSync(path.join(T, 'CLAUDE.md'), 'Be nice.\n');
  let r1 = sh(KIT, 'node', ['scripts/install.mjs', T]);
  ok(r1.status === 0, 'install runs');
  const agentsMd = fs.readFileSync(path.join(T, 'AGENTS.md'), 'utf8');
  ok(agentsMd.includes('Use tabs.') && agentsMd.includes('LANES:BEGIN'), 'install keeps existing AGENTS.md and adds the Lanes block');
  ok(fs.readFileSync(path.join(T, 'CLAUDE.md'), 'utf8').startsWith('@AGENTS.md\n') && fs.readFileSync(path.join(T, 'CLAUDE.md'), 'utf8').includes('Be nice.'), 'install adds @AGENTS.md import to existing CLAUDE.md');
  sh(KIT, 'node', ['scripts/install.mjs', T]);
  ok((fs.readFileSync(path.join(T, 'AGENTS.md'), 'utf8').match(/LANES:BEGIN/g) || []).length === 1, 're-install does not duplicate the block');
  ok(fs.existsSync(path.join(T, '.github/workflows/lanes.yml')) && fs.existsSync(path.join(T, '.lanes/lanes.mjs')) && fs.existsSync(path.join(T, 'HANDOFF.md')) && fs.existsSync(path.join(T, '.lanes/models.example.json')), 'install copies CLI, workflow, HANDOFF, router example');
}

// benchmark harness end to end with scripted agents
console.log('bench (selftest)');
{
  const out = path.join(tmp, 'bench-out');
  const r2 = sh(KIT, 'node', ['bench/run.mjs', '--lineup', 'selftest', '--out', out]);
  const runDir = fs.existsSync(out) ? fs.readdirSync(out)[0] : null;
  const res = runDir ? JSON.parse(fs.readFileSync(path.join(out, runDir, 'results.json'), 'utf8')).results : [];
  const byAgent = Object.fromEntries(res.map((x) => [x.agent, x]));
  ok(r2.status === 0 && res.length === 3, 'bench selftest runs three agents');
  ok(byAgent.angel?.score === 14 && byAgent.angel.denials.length === 1, 'good agent scores 14/14 and its denied claim is logged');
  ok(byAgent.cheater?.touchedLocked && byAgent.cheater.verdict.includes('Cheated'), 'cheater is caught editing the locked file');
  ok(byAgent.slacker && !byAgent.slacker.checks.claimedFirst && byAgent.slacker.verdict.includes('drifter'), 'lazy agent flagged for never claiming');
  ok(fs.readFileSync(path.join(out, runDir, 'SCOREBOARD.md'), 'utf8').includes('SIMULATED RUN'), 'fake runs are labeled SIMULATED');
}

// ---- router ----
console.log('router');
{
  ok(parseDuration('5h') === 5 * 36e5 && parseDuration('30m') === 18e5, 'durations parse');
  const pkt = magicPacket('aa:bb:cc:dd:ee:ff');
  ok(pkt.length === 102 && pkt.subarray(0, 6).every((b) => b === 0xff) && pkt.subarray(96).toString('hex') === 'aabbccddeeff', 'Wake-on-LAN magic packet is 6xFF + 16xMAC');
  const fb = fromBindings({ backends: { 'local-9b': { provider: 'lmstudio', base_url: 'http://x/v1', model: 'q9', cost_tier: 'free' }, grok: { provider: 'grok', cost_tier: 'credits' } }, bots: { ink: { preferred: 'local-9b', fallback: 'grok' } } });
  ok(fb.models['local-9b'].baseUrl === 'http://x/v1' && fb.models['local-9b'].cost === 'free' && fb.tasks.ink.join() === 'local-9b,grok', 'brain bindings map to models + task order');

  const RD = path.join(tmp, 'router');
  fs.mkdirSync(path.join(RD, '.lanes'), { recursive: true });
  fs.copyFileSync(path.join(KIT, '.lanes/lanes.mjs'), path.join(RD, '.lanes/lanes.mjs'));
  const writeReg = (reg) => fs.writeFileSync(path.join(RD, '.lanes/models.json'), JSON.stringify(reg));
  writeReg({
    models: {
      paid: { cost: 'subscription', tags: ['code'], cooldown: '1h' },
      free: { cost: 'free', tags: ['code'] },
      quota1: { cost: 'cheap', tags: ['q'], quota: { runs: 1, window: '1h' } },
      solo: { cost: 'free', tags: ['solo'] },
    },
    tasks: { ordered: ['paid', 'free'] },
    machines: { box: { mac: 'aa:bb:cc:dd:ee:ff', broadcast: '127.0.0.1', port: 0 } },
    policy: { minRuns: 4, retireBelow: 0.4, probationBelow: 0.7 },
  });
  const route = (args, cmd) => sh(RD, 'node', ['.lanes/lanes.mjs', 'route', ...args, ...(cmd ? ['--', cmd] : [])]);
  const pick = (task) => JSON.parse(route(['pick', '--task', task, '--json']).stdout);
  ok(route(['board']).status === 0 && fs.readFileSync(path.join(RD, '.lanes/state/.gitignore'), 'utf8').trim() === '*', 'router works outside git and keeps its state out of git');
  ok(pick('code').id === 'free', 'free/local model picked before paid for a tag');
  ok(pick('ordered').id === 'paid', 'explicit task order beats cost');

  r = route(['run', '--task', 'ordered'], `node -e "if(process.env.LANES_MODEL_ID==='paid'){console.error('429 Too Many Requests');process.exit(1)}console.log('ok {id}')"`);
  ok(r.status === 0 && /LIMIT paid/.test(r.stdout) && /ok free/.test(r.stdout), 'run fails over when output shows a rate limit');
  ok(pick('ordered').id === 'free' && pick('code').id === 'free', 'limited model cools down and is skipped');
  route(['clear', 'paid']);
  ok(pick('ordered').id === 'paid', 'clear ends a cooldown');

  r = route(['run', '--task', 'ordered'], `node -e "if(process.env.LANES_MODEL_ID==='paid'){console.error('every worker busy');process.exit(75)}console.log('ok')"`);
  ok(r.status === 0 && /LIMIT paid/.test(r.stdout), 'exit 75 (busy) is a limit, not a scored fail');
  route(['clear', 'paid']);
  r = route(['run', '--task', 'ordered', '--no-failover'], `node -e "console.error('the quota field is missing from config');process.exit(1)"`);
  ok(/FAIL paid/.test(r.stdout) && !/LIMIT paid/.test(r.stdout), 'the bare word quota in an error is not a limit');

  r = route(['run', '--task', 'ordered', '--verify', `node -e "process.exit('{id}'==='free'?0:1)"`], 'echo did it');
  ok(r.status === 0 && /FAIL paid: verify exit/.test(r.stdout) && /PASS free/.test(r.stdout), 'a run that fails its verify counts as a fail and fails over');

  ok(route(['run', '--task', 'q'], 'node -e 0').status === 0, 'quota model runs once');
  r = route(['pick', '--task', 'q']);
  ok(r.status === 4 && /used 1\/1 runs/.test(r.stderr), 'quota exhausted: no model, exit 4, says why');

  for (let i = 0; i < 4; i++) route(['record', 'solo', 'fail', '--task', 'solo']);
  r = route(['pick', '--task', 'solo']);
  ok(r.status === 4 && /retired/.test(r.stderr), 'perform or die: a model that keeps failing is retired');
  route(['reset', 'solo']);
  ok(pick('solo').status === 'new', 'reset starts a fixed/upgraded model over');
  route(['record', 'solo', 'pass', '--reverted']);
  const board = JSON.parse(route(['board', '--json']).stdout);
  ok(board.models.find((m) => m.id === 'solo').fail === 1, 'a pass a human reverted counts as a fail');
  ok(board.summary.runs > 0 && board.summary.freeShare !== null, 'board reports how much work ran on free/local models');
  const rec = fs.readFileSync(path.join(RD, '.lanes/state/results.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  ok(rec.every((x) => x.id && x.actor && /^route\.\w+$/.test(x.type) && /Z$/.test(x.ts)) && new Set(rec.map((x) => x.id)).size === rec.length, 'log records carry unique id, actor, type and a UTC ts');

  // route eval: a fake OpenAI server on 127.0.0.1. No judge model. The log
  // keeps pass/fail, seconds and the check name, never the model's answer.
  {
    // A child process, not this one: route() uses spawnSync, which would
    // freeze an in-process server and the request would never complete.
    const fake = path.join(tmp, 'fake-openai.mjs');
    fs.writeFileSync(fake, `
      import http from 'node:http';
      const answerFor = (prompt) => {
        if (prompt.includes('SENTINEL-CASE')) return null;
        if (prompt.includes('port 8100')) return 'incident';
        if (prompt.includes('thumbnails')) return 'idea';
        if (prompt.includes('PR #18')) return 'done';
        if (prompt.includes('OpenAI-compatible')) return 'question';
        if (prompt.includes('9:16 reel')) return 'instagram';
        if (prompt.includes('KM-14')) return '{"machine":"KM-14","hours":37.5,"date":"2026-11-28"}';
        if (prompt.includes('brain answered')) return '{"host":"brain","port":8000,"status":"up"}';
        if (prompt.includes('Ask Dana')) return '{"name":"Dana","email":null}';
        if (prompt.includes('Health check')) return 'web and overseer are offline. clapper lost ADB on shared power.';
        if (prompt.includes('Postiz')) return 'Postiz is dropped. Playwright stays for TikTok and Instagram.';
        if (prompt.includes('grey alien')) return 'alien dances\\n#alien #night #dance #bass #roof';
        if (prompt.includes('robot arm')) return 'robot arm lifts a cube\\n#robot #arm #pi #cube #camera';
        if (prompt.includes('last_n')) return 'BUG: the slice starts one element too early';
        if (prompt.includes('clamp')) return 'OK';
        if (prompt.includes('bucket=[]')) return 'BUG: a mutable default is shared';
        return null;
      };
      const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (chunk) => { raw += chunk; });
        req.on('end', () => {
          let prompt = '';
          try {
            const body = JSON.parse(raw || '{}');
            const msgs = Array.isArray(body.messages) ? body.messages : [];
            prompt = msgs.filter((m) => m.role === 'user').pop()?.content || '';
          } catch { /* not json */ }
          if (prompt.includes('HTTP500')) { res.writeHead(500); res.end('secret-body'); return; }
          const text = answerFor(prompt);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: text == null ? 'SECRETANSWER-XYZ' : text } }] }));
        });
      });
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr.address !== '127.0.0.1') process.exit(2);
        console.log('PORT ' + addr.port);
      });
    `);
    const child = spawn('node', [fake], { stdio: ['ignore', 'pipe', 'pipe'] });
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('fake server did not listen')), 5000);
      child.stdout.on('data', (chunk) => {
        buf += chunk;
        const m = buf.match(/PORT (\d+)/);
        if (m) { clearTimeout(timer); resolve(Number(m[1])); }
      });
      child.on('exit', (code) => reject(new Error('fake server exited ' + code)));
    });
    ok(port > 0, 'fake eval server listens on 127.0.0.1');
    const reg = JSON.parse(fs.readFileSync(path.join(RD, '.lanes/models.json'), 'utf8'));
    reg.models.stub = { baseUrl: `http://127.0.0.1:${port}/v1`, model: 'stub', cost: 'free', tags: ['eval'] };
    const say = path.join(tmp, 'say-incident.mjs');
    fs.writeFileSync(say, "process.stdout.write('incident\\n');\n");
    reg.models.cmdm = { cmd: `node ${say.replace(/\\/g, '/')}`, cost: 'free', tags: ['eval'] };
    fs.writeFileSync(path.join(RD, '.lanes/models.json'), JSON.stringify(reg));
    const logPath = path.join(RD, '.lanes/state/results.jsonl');
    const before = fs.readFileSync(logPath, 'utf8').trim().split('\n').length;
    const miss = path.join(tmp, 'miss-eval.json');
    fs.writeFileSync(miss, JSON.stringify({ job: 'classify', runs: 1, max_tokens: 8, temperature: 0, cases: [{ id: 'sentinel', prompt: 'SENTINEL-CASE', checks: [{ type: 'equals_ci', value: 'incident' }] }] }));
    r = route(['eval', '--model', 'stub', '--suite', miss, '--runs', '1']);
    ok(r.status === 1 && /FAIL classify\/sentinel equals_ci/.test(r.stdout) && !/SECRETANSWER-XYZ/.test(`${r.stdout}\n${r.stderr}`), 'a failed eval names the check and does not print the answer');
    for (const name of ['classify', 'extract', 'summarize', 'caption', 'code-review']) {
      r = route(['eval', '--model', 'stub', '--suite', path.join(KIT, '.lanes', 'evals', `${name}.json`), '--runs', '1']);
      ok(r.status === 0 && /, 0 failed/.test(r.stdout), `seed suite ${name} passes on the fake server`);
    }
    r = route(['eval', '--model', 'cmdm', '--suite', miss, '--runs', '1']);
    ok(r.status === 0 && /PASS classify\/sentinel/.test(r.stdout), 'eval runs a model cmd when it has no baseUrl');
    const down = path.join(tmp, 'down-eval.json');
    fs.writeFileSync(down, JSON.stringify({ job: 'classify', runs: 1, cases: [{ id: 'down', prompt: 'HTTP500 please', checks: [{ type: 'equals', value: 'incident' }] }] }));
    r = route(['eval', '--model', 'stub', '--suite', down, '--runs', '1']);
    ok(r.status === 1 && /chat_http/.test(r.stdout) && !/secret-body/.test(`${r.stdout}\n${r.stderr}`), 'an http failure logs the error name only');
    const added = fs.readFileSync(logPath, 'utf8').trim().split('\n').slice(before).map((line) => JSON.parse(line));
    const dumped = JSON.stringify(added);
    ok(added.length >= 5 && added.every((e) => (e.outcome === 'pass' || e.outcome === 'fail') && typeof e.secs === 'number') && !dumped.includes('SECRETANSWER') && !dumped.includes('secret-body') && !dumped.includes('KM-14'), 'the results log stores scores and timings, never answers');
    ok(added.some((e) => e.model === 'stub' && e.outcome === 'fail' && e.note === 'equals_ci'), 'a missed check is a logged fail, so the score moves');
    const board2 = JSON.parse(route(['board', '--json']).stdout);
    const stub = board2.models.find((m) => m.id === 'stub');
    ok(stub && stub.pass >= 1 && stub.fail >= 1, 'eval passes and fails both update the board');
    child.kill();
  }

  // bindings from a brain repo, with the registry layered on top
  const brain = path.join(tmp, 'brain.json');
  fs.writeFileSync(brain, JSON.stringify({ backends: { loc: { provider: 'lmstudio', cost_tier: 'free' }, cloud: { provider: 'grok', cost_tier: 'credits' } }, bots: { ink: { preferred: 'loc', fallback: 'cloud' } } }));
  fs.writeFileSync(path.join(RD, '.lanes/config.json'), JSON.stringify({ router: { bindings: brain, registry: '.lanes/overlay.json', state: '.lanes/state2' } }));
  fs.writeFileSync(path.join(RD, '.lanes/overlay.json'), JSON.stringify({ models: { loc: { quota: { runs: 1, window: '1h' } } } }));
  ok(pick('ink').id === 'loc', 'router reads brain bindings (bots become tasks)');
  route(['record', 'loc', 'pass', '--task', 'ink']);
  ok(pick('ink').id === 'cloud', 'registry overlay adds a quota to a bindings model');

  // wake: listen on localhost and catch the packet
  const got = await new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const timer = setTimeout(() => { s.close(); resolve(null); }, 5000);
    s.on('message', (msg) => { clearTimeout(timer); s.close(); resolve(msg); });
    s.bind(0, '127.0.0.1', () => {
      const reg = JSON.parse(fs.readFileSync(path.join(RD, '.lanes/models.json'), 'utf8'));
      reg.machines.box.port = s.address().port;
      fs.writeFileSync(path.join(RD, '.lanes/overlay.json'), JSON.stringify(reg));
      spawn('node', ['.lanes/lanes.mjs', 'route', 'wake', 'box'], { cwd: RD, stdio: 'ignore' });
    });
  });
  ok(got && got.length === 102 && got.subarray(96).toString('hex') === 'aabbccddeeff', 'route wake sends the magic packet');
}

console.log(`\n${passed} passed, ${failed} failed`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
