// Router tests: a fake OpenAI-compatible server, no real keys or network.
// Run: node test/router-tests.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0, failed = 0;
const ok = (c, n) => { if (c) { passed++; console.log('  ✓ ' + n); } else { failed++; console.log('  ✗ ' + n); } };

const R = await import(pathToFileURL(path.join(KIT, '.lanes/router.mjs')).href);

console.log('model facts');
ok(R.parseSize('openai/gpt-oss-120b').params === 120, 'size from id: 120b');
ok(R.parseSize('qwen3-235b-a22b-instruct').params === 235 && R.parseSize('qwen3-235b-a22b-instruct').active === 22, 'MoE total + active');
ok(R.parseSize('llama-3.1-8b-instant').params === 8, 'size ignores version numbers');
ok(R.parseSize('mixtral-8x7b').params === 56, 'NxMb experts');
ok(R.parseSize('gemini-2.5-flash').params === null, 'closed model: undisclosed');
ok(R.profile('llama-3.2-1b').never.includes('code'), 'tiny model never codes');
ok(R.profile('qwen2.5-coder-7b').never.includes('code') === false, 'small coder may code');
ok(R.profile('llama-guard-4-12b').never.includes('chat'), 'guard model only classifies');
ok(R.profile('gpt-oss-120b').prior.reason > R.profile('llama-3.3-70b').prior.reason, 'reasoning tag bumps reason');

console.log('parse model lists');
const orList = R.parseModelList({ name: 'openrouter', freeOnly: true }, { data: [
  { id: 'meta/llama-3.3-70b:free', context_length: 131072 },
  { id: 'paid/model', pricing: { prompt: '0.000001', completion: '0.000002' } },
  { id: 'text-embedding-3', context_length: 8000 },
] });
ok(orList.length === 1 && orList[0].context === 131072, 'openrouter: free chat models only, context read');
const gm = R.parseModelList({ name: 'gemini' }, { models: [
  { name: 'models/gemini-2.5-flash', inputTokenLimit: 1048576, supportedGenerationMethods: ['generateContent'] },
  { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
] });
ok(gm.length === 1 && gm[0].id === 'gemini-2.5-flash' && gm[0].context === 1048576, 'gemini native list parsed');

const cf = R.parseModelList({ name: 'cloudflare' }, { result: [
  { id: '9d2ab560-065e-4d0d-a789-d4bc7468d33e', name: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', properties: [{ property_id: 'context_window', value: '24000' }] },
] });
ok(cf.length === 1 && cf[0].id === '@cf/meta/llama-3.3-70b-instruct-fp8-fast' && cf[0].context === 24000, 'cloudflare: uses @cf name, not UUID; reads context');

console.log('scoring');
const m = { id: 'x-70b', provider: 'p', profile: R.profile('x-70b') };
let sc = {};
ok(R.scoreOf(m, 'code', sc).src === 'prior', 'no runs -> prior');
for (let i = 0; i < 12; i++) R.recordResult(sc, 'p', 'x-70b', 'code', i < 3, 100);
ok(R.verdict(m, sc).died.includes('code'), '3/12 on code -> code revoked (Perform or Die)');
for (let i = 0; i < 12; i++) R.recordResult(sc, 'p', 'x-70b', 'chat', false, 100);
ok(R.verdict(m, sc).benched, 'mostly failing overall -> benched');

// ---- e2e against a fake provider ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lanes-router-'));
let hits = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.url.endsWith('/models')) {
      return res.end(JSON.stringify({ data: [{ id: 'big-120b', context_length: 32000 }, { id: 'mid-30b', context_length: 8000 }, { id: 'tiny-1b', context_length: 4000 }] }));
    }
    const j = JSON.parse(body);
    hits.push(j.model);
    if (j.model === 'big-120b') { res.writeHead(429, { 'retry-after': '30' }); return res.end('{"error":{"message":"slow down"}}'); }
    res.end(JSON.stringify({ choices: [{ message: { content: `hello from ${j.model}` } }], usage: { total_tokens: 42 } }));
  });
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/v1`;
fs.copyFileSync(path.join(KIT, '.lanes/router.mjs'), path.join(tmp, 'router.mjs'));
fs.writeFileSync(path.join(tmp, 'providers.json'), JSON.stringify({ providers: {
  fake: { base, keys: ['FAKE_KEY'], limits: { rpd: 2, scope: 'model' }, trainsOnData: 'unknown' },
} }));
fs.writeFileSync(path.join(tmp, 'keys.env'), 'FAKE_KEY=abc\n');

const run = (args, input) => new Promise((resolve) => {
  const p = spawn('node', [path.join(tmp, 'router.mjs'), ...args], { cwd: tmp, env: { ...process.env, LANES_DIR: tmp } });
  let so = '', se = '';
  p.stdout.on('data', (d) => (so += d)); p.stderr.on('data', (d) => (se += d));
  if (input) p.stdin.end(input); else p.stdin.end();
  p.on('close', (code) => resolve({ code, so, se }));
});

console.log('e2e');
let r = await run(['keys']);
ok(/fake\s+key ✓/.test(r.so) && !r.so.includes('abc'), 'keys: shows presence, never the key');
r = await run(['sync']);
ok(r.code === 0 && /3 models/.test(r.so), 'sync pulls catalog');
r = await run(['ask', '--task', 'code', 'write a function']);
ok(r.code === 0 && r.so.includes('hello from mid-30b'), 'ask: 429 on top model falls back to next');
ok(hits[0] === 'big-120b' && hits[1] === 'mid-30b', 'tried best model first');
ok(!hits.includes('tiny-1b'), 'tiny model never used for code');
const cd = JSON.parse(fs.readFileSync(path.join(tmp, 'state/cooldown.json'), 'utf8'));
ok(Object.keys(cd).some((k) => k.startsWith('fake::')), '429 sets a cooldown');
const runId = r.se.match(/run ([0-9a-f]{8})/)[1];
r = await run(['rate', runId, 'good']);
ok(r.code === 0, 'rate records feedback');
r = await run(['rate', runId, 'bad']);
ok(r.code === 1, 'cannot rate the same run twice');
r = await run(['ask', '--private', 'secret stuff']);
ok(r.code === 2 && /private task/.test(r.se), '--private refuses non-local providers');
r = await run(['ask', '--task', 'code', 'two']);
ok(r.code === 0 && r.so.includes('mid-30b'), 'per-model 429 cools only that model');
r = await run(['ask', '--task', 'code', 'three']);
ok(r.code === 2 && /daily request cap/.test(r.se), 'daily quota enforced (rpd 2 per model)');
r = await run(['board']);
const md = fs.readFileSync(path.join(tmp, '..', 'MODELS.md'), 'utf8');
ok(/fake\/mid-30b \| 8K \| 30B/.test(md) && /prior/.test(md), 'board writes MODELS.md with context + size');
fs.rmSync(path.join(tmp, '..', 'MODELS.md'));

fs.writeFileSync(path.join(tmp, 'providers.json'), '{ "providers": { "x": { "a": 1 "b": 2 } } }');
r = await run(['keys']);
ok(r.code === 1 && /not valid JSON/.test(r.se), 'broken providers.json fails loudly instead of silently');

server.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
