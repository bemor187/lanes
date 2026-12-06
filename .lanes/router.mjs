#!/usr/bin/env node
// Lanes router: every free model in one place. It picks a model by task score,
// respects each provider's free quota, falls back when a call fails, and learns
// from results ("Perform or Die"). Zero dependencies, Node 18+.
//
//   node .lanes/router.mjs keys                 which providers have keys
//   node .lanes/router.mjs sync                 pull live model lists + context sizes
//   node .lanes/router.mjs models --task code   ranked models for a task
//   node .lanes/router.mjs ask --task code "…"  route a prompt (stdin works too)
//   node .lanes/router.mjs rate <run> good|bad  feed back a result
//   node .lanes/router.mjs quota                today's usage vs free limits
//   node .lanes/router.mjs doctor               one tiny live call per provider
//   node .lanes/router.mjs board                write MODELS.md (the single source of truth)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = process.env.LANES_DIR || HERE;
const STATE = path.join(DIR, 'state');
const P = {
  providers: path.join(DIR, 'providers.json'),
  localProviders: path.join(DIR, 'providers.local.json'),
  keys: path.join(DIR, 'keys.env'),
  catalog: path.join(STATE, 'catalog.json'),
  scores: path.join(STATE, 'scores.json'),
  ledger: path.join(STATE, 'ledger.jsonl'),
  runs: path.join(STATE, 'runs.jsonl'),
  cooldown: path.join(STATE, 'cooldown.json'),
};

export const TASKS = ['code', 'reason', 'write', 'summarize', 'extract', 'classify', 'chat'];
const TASK_HELP = {
  code: 'write/fix code', reason: 'math, logic, planning', write: 'prose, docs, posts',
  summarize: 'condense text', extract: 'pull fields/JSON from text', classify: 'label/route/triage', chat: 'quick Q&A',
};
const K = 5;               // prior weight, in "virtual runs"
const DIE_MIN = 10;        // runs before a task can be revoked
const DIE_RATE = 0.5;      // below this success rate on a task -> that task goes on the never list
const BENCH_MIN = 20, BENCH_RATE = 0.4; // overall -> model benched

// ---------- small utils ----------
const readJson = (f, d, { required = false } = {}) => {
  let text;
  try { text = fs.readFileSync(f, 'utf8'); } catch { return d; } // missing file -> default
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch (e) {
    if (!required) return d;
    throw new Error(`${path.basename(f)} is not valid JSON (${e.message}). Fix it or restore it from git: git checkout -- .lanes/${path.basename(f)}`);
  }
};
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n'); };
const appendLine = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, JSON.stringify(v) + '\n'); };
const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const today = () => new Date().toISOString().slice(0, 10);
const now = () => Date.now();
export const estTokens = (s) => Math.ceil(String(s || '').length / 4);
const out = (s = '') => process.stdout.write(s + '\n');
const err = (s = '') => process.stderr.write(s + '\n');

export function loadKeys(file = P.keys) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

// "{VAR}" or "{VAR|default}" -> env value
const fill = (s) => String(s).replace(/\{([A-Z0-9_]+)(?:\|([^}]*))?\}/g, (_, v, d) => process.env[v] || d || '');

export function loadProviders() {
  const base = readJson(P.providers, { providers: {} }, { required: true }).providers;
  const local = readJson(P.localProviders, { providers: {} }).providers || {};
  const all = { ...base, ...local };
  for (const [name, p] of Object.entries(all)) {
    p.name = name;
    p.keys = p.keys || [];
    p.hasKeys = p.keys.every((k) => !!process.env[k]);
    p.limits = { ...(p.limits || {}) };
    for (const l of ['rpm', 'rpd', 'tpm', 'tpd']) {
      const v = process.env[`LANES_LIMIT_${name.toUpperCase()}_${l.toUpperCase()}`];
      if (v) p.limits[l] = Number(v);
    }
  }
  return all;
}
const usable = (p) => p.hasKeys && (p.keys.length > 0 || p.local);

// ---------- model facts ----------
// Parameter count from the model id (open-weight ids usually say it). Closed models -> null.
export function parseSize(id) {
  const s = String(id).toLowerCase();
  const total = [...s.matchAll(/(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)\s*b(?![a-z])/g)].map((m) => Number(m[1]));
  const active = s.match(/(?:^|[-_])a(\d+(?:\.\d+)?)b(?![a-z])/);
  const moe = s.match(/(\d+)x(\d+(?:\.\d+)?)b/);
  let params = null;
  if (moe) params = Number(moe[1]) * Number(moe[2]);
  else if (total.length) params = Math.max(...total.filter((n) => !active || n !== Number(active[1])), 0) || null;
  return { params, active: active ? Number(active[1]) : null };
}
export function sizeClass(params) {
  if (params == null) return 'undisclosed';
  if (params < 4) return 'tiny';
  if (params < 15) return 'small';
  if (params < 40) return 'mid';
  if (params < 150) return 'large';
  return 'xl';
}

// PRIORS: starting guesses (0-10), not measurements. Real runs replace them.
// Order: code, reason, write, summarize, extract, classify, chat
const CLASS_PRIOR = {
  tiny:        [2, 2, 3, 5, 5, 6, 4],
  small:       [4, 4, 5, 6, 7, 7, 6],
  mid:         [6, 6, 6, 7, 7, 7, 7],
  large:       [7, 7, 7, 8, 8, 8, 8],
  xl:          [8, 8, 8, 8, 8, 8, 8],
  undisclosed: [7, 7, 7, 7, 7, 7, 7],
};
const TAGS = [
  { re: /coder|codestral|devstral|codellama|starcoder/, tag: 'coder', bump: { code: 2 } },
  { re: /(^|[-_/])r1|reason|think|qwq|magistral|gpt-oss|o\d-mini/, tag: 'reasoning', bump: { reason: 1.5 } },
  { re: /instant|lite|mini|nano|flash|haiku|small|tiny/, tag: 'fast' },
  { re: /vision|vl\b|-vl|llava|pixtral/, tag: 'vision' },
  { re: /guard|safety|shield/, tag: 'safety-filter', only: ['classify'] },
];
const NON_CHAT = /embed|whisper|tts|audio|speech|rerank|moderation|image|imagen|veo|dall|clip|bge|e5-|transcri|stable-?diffusion|flux|lyria/;

export function profile(id, ctx) {
  const s = String(id).toLowerCase();
  const { params, active } = parseSize(s);
  const cls = sizeClass(params);
  const prior = Object.fromEntries(TASKS.map((t, i) => [t, CLASS_PRIOR[cls][i]]));
  const tags = [];
  let only = null;
  for (const t of TAGS) if (t.re.test(s)) {
    tags.push(t.tag);
    for (const [k, v] of Object.entries(t.bump || {})) prior[k] = Math.min(10, prior[k] + v);
    if (t.only) only = t.only;
  }
  if (ctx && ctx >= 500000) tags.push('long-context');
  const never = [];
  if (only) never.push(...TASKS.filter((t) => !only.includes(t)));
  else {
    if (cls === 'tiny') never.push('code', 'reason', 'write');
    if (cls === 'small' && !tags.includes('coder')) never.push('code');
    if (cls === 'small') never.push('reason');
  }
  const best = TASKS.filter((t) => !never.includes(t)).sort((a, b) => prior[b] - prior[a]).slice(0, 3);
  return { params, active, sizeClass: cls, tags, prior, never: [...new Set(never)], best };
}

// ---------- catalog (sync) ----------
const pickCtx = (m) => m.context_length ?? m.context_window ?? m.max_context_length ?? m.max_model_len
  ?? m.top_provider?.context_length ?? m.inputTokenLimit ?? m.properties?.find?.((x) => x.property_id === 'context_window')?.value ?? null;

export function parseModelList(provider, body) {
  const list = body?.data || body?.result || body?.models || [];
  const outList = [];
  for (const m of list) {
    // Cloudflare's search API gives a UUID as id and the callable '@cf/...' name as name.
    let id = (typeof m.name === 'string' && m.name.startsWith('@')) ? m.name : (m.id || m.name);
    if (!id) continue;
    id = String(id).replace(/^models\//, '');
    if (NON_CHAT.test(id.toLowerCase())) continue;
    if (m.supportedGenerationMethods && !m.supportedGenerationMethods.includes('generateContent')) continue;
    if (provider.freeOnly) {
      const free = id.endsWith(':free') || (m.pricing && Number(m.pricing.prompt) === 0 && Number(m.pricing.completion) === 0);
      if (!free) continue;
    }
    const ctx = pickCtx(m);
    outList.push({ id, provider: provider.name, context: ctx != null ? Number(ctx) : null });
  }
  return outList;
}

function authHeaders(p, mode = 'bearer') {
  const key = process.env[p.keys.find((k) => !/ACCOUNT_ID/.test(k)) || ''];
  if (!key) return {};
  return mode === 'x-goog-api-key' ? { 'x-goog-api-key': key } : { authorization: `Bearer ${key}` };
}

async function cmdSync() {
  const provs = Object.values(loadProviders()).filter(usable);
  if (!provs.length) return err('No provider keys found. Copy .lanes/keys.env.example to .lanes/keys.env and fill it in.'), 1;
  const old = readJson(P.catalog, { models: [] });
  const keep = old.models.filter((m) => !provs.some((p) => p.name === m.provider));
  const fresh = [];
  for (const p of provs) {
    const url = fill(p.modelsUrl || `${p.base}/models`);
    try {
      const r = await fetch(url, { headers: authHeaders(p, p.modelsAuth), signal: AbortSignal.timeout(20000) });
      if (!r.ok) { err(`  ✗ ${p.name}: HTTP ${r.status}`); continue; }
      const got = parseModelList(p, await r.json());
      fresh.push(...got.map((m) => ({ ...m, synced: today() })));
      err(`  ✓ ${p.name}: ${got.length} chat models`);
    } catch (e) { err(`  ✗ ${p.name}: ${e.message}`); }
  }
  writeJson(P.catalog, { updated: new Date().toISOString(), models: [...keep, ...fresh] });
  out(`Catalog: ${keep.length + fresh.length} models. Run 'board' to refresh MODELS.md.`);
  return 0;
}

// ---------- usage, quota, cooldowns ----------
export function usageToday(ledger = readLines(P.ledger)) {
  const d = today(), cutoff = now() - 60000;
  const u = {};
  for (const e of ledger) {
    if (!e.ts || new Date(e.ts).toISOString().slice(0, 10) !== d) continue;
    for (const key of [e.provider, `${e.provider}::${e.model}`]) {
      const x = (u[key] ||= { req: 0, tok: 0, reqMin: 0, tokMin: 0 });
      x.req++; x.tok += e.tokens || 0;
      if (e.ts >= cutoff) { x.reqMin++; x.tokMin += e.tokens || 0; }
    }
  }
  return u;
}
export function quotaOk(p, model, need, usage) {
  const L = p.limits || {};
  const u = usage[L.scope === 'model' ? `${p.name}::${model}` : p.name] || { req: 0, tok: 0, reqMin: 0, tokMin: 0 };
  if (L.rpd != null && u.req + 1 > L.rpd) return 'daily request cap';
  if (L.tpd != null && u.tok + need > L.tpd) return 'daily token cap';
  if (L.rpm != null && u.reqMin + 1 > L.rpm) return 'per-minute request cap';
  if (L.tpm != null && u.tokMin + need > L.tpm) return 'per-minute token cap';
  if (p.budgetTokens != null) {
    const spent = readLines(P.ledger).filter((e) => e.provider === p.name).reduce((a, e) => a + (e.tokens || 0), 0);
    if (spent + need > p.budgetTokens) return 'signup credit used up';
  }
  return null;
}
const coolKey = (p, m) => `${p}::${m}`;
function coolingDown(p, m, cd) {
  const t = Math.max(cd[coolKey(p, m)] || 0, cd[coolKey(p, '*')] || 0);
  return t > now() ? Math.ceil((t - now()) / 1000) : 0;
}

// ---------- scores ("Perform or Die") ----------
export function scoreOf(model, task, scores) {
  const s = scores[`${model.provider}::${model.id}`]?.[task];
  const prior = model.profile.prior[task] / 10;
  if (!s || !s.n) return { score: prior * 10, n: 0, src: 'prior' };
  return { score: ((prior * K + s.ok) / (K + s.n)) * 10, n: s.n, rate: s.ok / s.n, src: 'learned' };
}
export function verdict(model, scores) {
  const rec = scores[`${model.provider}::${model.id}`] || {};
  const died = TASKS.filter((t) => rec[t]?.n >= DIE_MIN && rec[t].ok / rec[t].n < DIE_RATE);
  const n = TASKS.reduce((a, t) => a + (rec[t]?.n || 0), 0);
  const ok = TASKS.reduce((a, t) => a + (rec[t]?.ok || 0), 0);
  return { died, benched: n >= BENCH_MIN && ok / n < BENCH_RATE, n, ok };
}
export function recordResult(scores, provider, model, task, good, ms) {
  const key = `${provider}::${model}`;
  const s = ((scores[key] ||= {})[task] ||= { n: 0, ok: 0, ms: 0 });
  s.n++; if (good) s.ok++;
  if (ms) s.ms = Math.round(s.ms ? s.ms * 0.8 + ms * 0.2 : ms);
  return scores;
}

// ---------- candidate list ----------
export function catalogModels(providers = loadProviders(), catalog = readJson(P.catalog, { models: [] })) {
  return catalog.models
    .filter((m) => providers[m.provider])
    .map((m) => ({ ...m, profile: profile(m.id, m.context) }));
}

export function rank({ task = 'chat', need = 0, private: priv = false, force = false, model: pin = null,
  providers = loadProviders(), catalog, scores = readJson(P.scores, {}), usage = usageToday(), cooldown = readJson(P.cooldown, {}) } = {}) {
  const all = catalogModels(providers, catalog);
  const ok = [], skipped = [];
  for (const m of all) {
    const p = providers[m.provider];
    const why = (r) => skipped.push({ id: m.id, provider: m.provider, why: r });
    if (pin && m.id !== pin && `${m.provider}/${m.id}` !== pin) continue;
    if (!usable(p)) { why('no key'); continue; }
    if (priv && p.trainsOnData !== false) { why('private task, provider may keep/train on data'); continue; }
    const v = verdict(m, scores);
    if (!force && v.benched) { why('benched (Perform or Die)'); continue; }
    if (!force && (m.profile.never.includes(task) || v.died.includes(task))) { why(`never: ${task}`); continue; }
    if (m.context && need > m.context) { why(`context ${m.context} < ${need}`); continue; }
    const cd = coolingDown(m.provider, m.id, cooldown);
    if (cd) { why(`cooling down ${cd}s`); continue; }
    const q = quotaOk(p, m.id, need, usage);
    if (q) { why(q); continue; }
    const sc = scoreOf(m, task, scores);
    ok.push({ ...m, score: sc.score, n: sc.n, src: sc.src, local: !!p.local });
  }
  // Highest score first; on ties prefer local (free, private), then bigger context.
  ok.sort((a, b) => b.score - a.score || (b.local - a.local) || ((b.context || 0) - (a.context || 0)));
  return { ok, skipped };
}

// ---------- calling ----------
async function chat(p, model, prompt, { maxTokens = 2048, system, jsonOut } = {}) {
  const body = { model, max_tokens: maxTokens, messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }] };
  if (jsonOut) body.response_format = { type: 'json_object' };
  const t0 = now();
  const r = await fetch(`${fill(p.base)}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders(p) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Number(process.env.LANES_TIMEOUT_MS || 120000)),
  });
  const ms = now() - t0;
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  if (!r.ok) {
    const e = new Error(`HTTP ${r.status}: ${(j?.error?.message || text).slice(0, 200)}`);
    e.status = r.status; e.retryAfter = Number(r.headers.get('retry-after')) || null; e.ms = ms;
    throw e;
  }
  const content = j?.choices?.[0]?.message?.content ?? '';
  const tokens = j?.usage?.total_tokens ?? estTokens(prompt) + estTokens(content);
  return { content, tokens, ms };
}

export function autoJudge(content, { jsonOut } = {}) {
  if (!String(content).trim()) return { good: false, why: 'empty output' };
  if (jsonOut) { try { JSON.parse(content); } catch { return { good: false, why: 'invalid JSON' }; } }
  return null; // undecided: wait for `rate`
}

async function cmdAsk(pos, f) {
  let prompt = pos.join(' ');
  if (!prompt && !process.stdin.isTTY) prompt = fs.readFileSync(0, 'utf8');
  if (!prompt.trim()) return err('Usage: ask [--task code] [--private] [--json] [--model id] "prompt"'), 1;
  const task = f.task || 'chat';
  if (!TASKS.includes(task)) return err(`Unknown task '${task}'. Tasks: ${TASKS.join(', ')}`), 1;
  const maxTokens = Number(f['max-tokens'] || 2048);
  const need = estTokens(prompt) + maxTokens;
  const providers = loadProviders();
  const { ok, skipped } = rank({ task, need, private: !!f.private, force: !!f.force, model: f.model, providers });
  if (!ok.length) {
    err(`No model available for task '${task}'.`);
    for (const s of skipped.slice(0, 15)) err(`  - ${s.provider}/${s.id}: ${s.why}`);
    if (!readJson(P.catalog, { models: [] }).models.length) err("Catalog is empty: run 'sync' first.");
    return 2;
  }
  const tries = Number(f.tries || 4);
  const cooldown = readJson(P.cooldown, {});
  const scores = readJson(P.scores, {});
  for (const m of ok.slice(0, tries)) {
    const p = providers[m.provider];
    const run = crypto.randomBytes(4).toString('hex');
    try {
      const r = await chat(p, m.id, prompt, { maxTokens, system: f.system, jsonOut: !!f.json });
      appendLine(P.ledger, { ts: now(), provider: m.provider, model: m.id, tokens: r.tokens });
      const j = autoJudge(r.content, { jsonOut: !!f.json });
      appendLine(P.runs, { run, ts: now(), provider: m.provider, model: m.id, task, ms: r.ms, tokens: r.tokens, judged: j ? (j.good ? 'good' : 'bad') : null });
      if (j) { recordResult(scores, m.provider, m.id, task, j.good, r.ms); writeJson(P.scores, scores); }
      if (j && !j.good) { err(`  ✗ ${m.provider}/${m.id}: ${j.why}, trying next`); continue; }
      out(r.content);
      err(`\n[lanes] ${m.provider}/${m.id} · task ${task} · ${r.tokens} tok · ${r.ms} ms · run ${run}`);
      err(`[lanes] rate it: node .lanes/router.mjs rate ${run} good|bad`);
      return 0;
    } catch (e) {
      appendLine(P.ledger, { ts: now(), provider: m.provider, model: m.id, tokens: 0, error: e.status || 'network' });
      if (e.status === 429) {
        cooldown[coolKey(m.provider, p.limits?.scope === 'model' ? m.id : '*')] = now() + (e.retryAfter || 60) * 1000;
        writeJson(P.cooldown, cooldown);
      } else if (!e.status || e.status >= 500 || e.status === 404 || e.status === 400) {
        recordResult(scores, m.provider, m.id, task, false, e.ms); writeJson(P.scores, scores);
      }
      err(`  ✗ ${m.provider}/${m.id}: ${e.message}, trying next`);
    }
  }
  err(`All ${Math.min(tries, ok.length)} attempts failed.`);
  return 2;
}

function cmdRate(pos) {
  const [run, v] = pos;
  if (!run || !['good', 'bad'].includes(v)) return err('Usage: rate <run-id> good|bad'), 1;
  const runs = readLines(P.runs);
  const r = runs.find((x) => x.run === run);
  if (!r) return err(`No run ${run}.`), 1;
  if (r.judged) return err(`Run ${run} was already scored (${r.judged}).`), 1;
  const scores = recordResult(readJson(P.scores, {}), r.provider, r.model, r.task, v === 'good', r.ms);
  writeJson(P.scores, scores);
  fs.writeFileSync(P.runs, runs.map((x) => JSON.stringify(x.run === run ? { ...x, judged: v } : x)).join('\n') + '\n');
  out(`Scored ${r.provider}/${r.model} on ${r.task}: ${v}.`);
  return 0;
}

// ---------- reporting ----------
const fmtCtx = (c) => (c == null ? '?' : c >= 1e6 ? `${+(c / 1e6).toFixed(1)}M` : `${Math.round(c / 1000)}K`);
const fmtSize = (pr) => (pr.params == null ? 'undisclosed' : `${pr.params}B${pr.active ? ` (${pr.active}B active)` : ''}`);

function cmdKeys() {
  for (const p of Object.values(loadProviders())) {
    const st = p.local ? 'local' : p.hasKeys ? 'key ✓' : `missing ${p.keys.filter((k) => !process.env[k]).join(', ')}`;
    out(`${p.name.padEnd(12)} ${st.padEnd(40)} ${p.signup || ''}`);
  }
  return 0;
}

function cmdModels(f) {
  const task = f.task || 'chat';
  const { ok, skipped } = rank({ task, force: !!f.all });
  if (f.json) return out(JSON.stringify({ task, ok, skipped }, null, 2)), 0;
  out(`Task: ${task} (${TASK_HELP[task] || ''})  ·  ${ok.length} usable, ${skipped.length} skipped\n`);
  out('score  runs  context  size                provider/model');
  for (const m of ok) out(`${m.score.toFixed(1).padStart(5)}  ${String(m.n).padStart(4)}  ${fmtCtx(m.context).padStart(7)}  ${fmtSize(m.profile).padEnd(18)}  ${m.provider}/${m.id}`);
  if (f.why) { out('\nSkipped:'); for (const s of skipped) out(`  ${s.provider}/${s.id}: ${s.why}`); }
  return 0;
}

function cmdQuota() {
  const u = usageToday();
  for (const p of Object.values(loadProviders()).filter(usable)) {
    const x = u[p.name] || { req: 0, tok: 0 };
    const L = p.limits || {};
    const per = L.scope === 'model' ? ' (per model)' : '';
    out(`${p.name.padEnd(12)} ${String(x.req).padStart(5)} req${L.rpd ? ` / ${L.rpd}` : ''}${per}   ${String(x.tok).padStart(8)} tok${L.tpd ? ` / ${L.tpd}` : ''}`);
  }
  return 0;
}

async function cmdDoctor() {
  const provs = Object.values(loadProviders()).filter(usable);
  const cat = catalogModels();
  for (const p of provs) {
    // Try up to 3 models, smallest first: one bad or overloaded model shouldn't fail the whole provider.
    const cands = cat.filter((x) => x.provider === p.name).sort((a, b) => (a.profile.params ?? 999) - (b.profile.params ?? 999)).slice(0, 3);
    if (!cands.length) { out(`? ${p.name}: no models in catalog (run sync)`); continue; }
    const fails = [];
    let passed = false;
    for (const m of cands) {
      try {
        const r = await chat(p, m.id, 'Reply with the single word: ok', { maxTokens: 8 });
        out(`✓ ${p.name} (${m.id}): "${r.content.trim().slice(0, 20)}" ${r.ms} ms`);
        passed = true; break;
      } catch (e) {
        fails.push(`${m.id}: ${e.message}`);
        if (e.status === 401 || e.status === 402 || e.status === 403) break; // account problem, not a model problem
      }
    }
    if (!passed) out(`✗ ${p.name}: ${fails.join(' | ')}`);
  }
  return 0;
}

export function renderBoard({ providers = loadProviders(), catalog = readJson(P.catalog, { models: [] }), scores = readJson(P.scores, {}) } = {}) {
  const models = catalogModels(providers, catalog);
  const L = [];
  L.push('# MODELS', '', 'Generated by `node .lanes/router.mjs board`. Don\'t edit by hand.', '');
  L.push(`Updated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · catalog synced ${catalog.updated ? catalog.updated.slice(0, 10) : 'never'} · ${models.length} models`, '');
  L.push('**How to read scores:** 0–10. `prior` = a starting guess from model size and name, not a measurement. `learned` = blended with real results from `ask`/`rate`. Models that keep failing a task lose it ("died"); models that fail overall get benched.', '');
  L.push('## Providers', '', '| Provider | Key | Free limits | May keep/train on data | Card | Source (checked) |', '|---|---|---|---|---|---|');
  for (const p of Object.values(providers)) {
    const l = p.limits || {};
    const lim = ['rpm', 'rpd', 'tpm', 'tpd'].filter((k) => l[k] != null).map((k) => `${l[k]} ${k}`).join(', ') || '—';
    L.push(`| [${p.name}](${p.signup || '#'}) | ${p.local ? 'local' : p.hasKeys ? '✓' : '✗'} | ${lim}${l.scope === 'model' ? ' (per model)' : ''}${p.budgetTokens ? `, ${p.budgetTokens / 1e6}M token credit` : ''} | ${p.trainsOnData === false ? 'no' : p.trainsOnData === true ? 'yes' : 'unknown'} | ${p.card ? 'yes' : 'no'} | ${p.limitsSource || ''} (${p.checked || '?'}) |`);
  }
  L.push('', '## Models', '', '| Provider / model | Context | Size | Best at | Never | ' + TASKS.join(' | ') + ' | Status |', '|---|---|---|---|---|' + TASKS.map(() => '---|').join('') + '---|');
  const rows = models.map((m) => {
    const v = verdict(m, scores);
    const sc = TASKS.map((t) => { const s = scoreOf(m, t, scores); return s.src === 'learned' ? `**${s.score.toFixed(1)}** (${s.n})` : s.score.toFixed(0); });
    const never = [...new Set([...m.profile.never, ...v.died])];
    const status = v.benched ? 'benched' : v.died.length ? `died: ${v.died.join(', ')}` : v.n ? `${v.ok}/${v.n} good` : 'prior only';
    return { m, line: `| ${m.provider}/${m.id} | ${fmtCtx(m.context)} | ${fmtSize(m.profile)} | ${m.profile.best.join(', ')} | ${never.join(', ') || '—'} | ${sc.join(' | ')} | ${status} |` };
  });
  rows.sort((a, b) => a.m.provider.localeCompare(b.m.provider) || a.m.id.localeCompare(b.m.id));
  for (const r of rows) L.push(r.line);
  L.push('', '**Universal never-dos:** never send secrets or private code to a provider marked "yes" or "unknown" for data (use `--private`, which routes only to local models). Never trust a small model\'s final answer on math or multi-step logic without a check.', '');
  return L.join('\n');
}
function cmdBoard(f) {
  const file = path.resolve(f.out || path.join(DIR, '..', 'MODELS.md'));
  fs.writeFileSync(file, renderBoard());
  out(`Wrote ${file}`);
  return 0;
}

// ---------- main ----------
function parseArgs(argv) {
  const pos = [], f = {};
  const VAL = new Set(['task', 'model', 'max-tokens', 'system', 'tries', 'out']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); f[k] = VAL.has(k) ? argv[++i] : true; } else pos.push(a);
  }
  return { pos, f };
}
const HELP = `Lanes router: every free model in one place.
  keys                      which providers have keys (and where to sign up)
  sync                      pull live model lists + context sizes from each provider
  models [--task t] [--why] ranked models for a task (--why shows skipped and why)
  ask [--task t] [--private] [--json] [--model id] [--max-tokens n] "prompt"
  rate <run> good|bad       feed back a result (drives Perform or Die)
  quota                     today's usage vs free limits
  doctor                    one tiny live call per provider
  board [--out file]        write MODELS.md
Tasks: ${TASKS.join(', ')}`;

async function main() {
  loadKeys();
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, f } = parseArgs(rest);
  switch (cmd) {
    case 'keys': return cmdKeys();
    case 'sync': return cmdSync();
    case 'models': return cmdModels(f);
    case 'ask': return cmdAsk(pos, f);
    case 'rate': return cmdRate(pos);
    case 'quota': return cmdQuota();
    case 'doctor': return cmdDoctor();
    case 'board': return cmdBoard(f);
    default: out(HELP); return cmd ? 1 : 0;
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => process.exit(c || 0), (e) => { err(e.stack || e.message); process.exit(1); });
}
