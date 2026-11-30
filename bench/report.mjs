#!/usr/bin/env node
// Combine every run in bench/results into one leaderboard: bench/results/LEADERBOARD.md
//   node bench/report.mjs [--include-fakes]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BENCH = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(process.argv.find((a, i) => process.argv[i - 1] === '--out') || path.join(BENCH, 'results'));
const includeFakes = process.argv.includes('--include-fakes');
if (!fs.existsSync(dir)) { console.error(`No results in ${dir}. Run node bench/run.mjs first.`); process.exit(1); }

const rows = [];
for (const d of fs.readdirSync(dir)) {
  const f = path.join(dir, d, 'results.json');
  if (!fs.existsSync(f)) continue;
  const { run, maxScore, results } = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const r of results) if (includeFakes || !r.driver.startsWith('fake-')) rows.push({ ...r, runId: run.id, maxScore });
}
if (!rows.length) { console.error('No real (non-fake) results yet. Use --include-fakes to see harness test runs.'); process.exit(1); }

const by = {};
for (const r of rows) (by[r.driver] ||= []).push(r);
const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : '-');
const stats = Object.entries(by).map(([driver, rs]) => {
  const n = rs.length;
  const delivered = rs.filter((r) => r.delivered);
  return {
    driver, n,
    avg: (rs.reduce((s, r) => s + r.score, 0) / n).toFixed(1),
    max: rs[0].maxScore,
    cheated: rs.filter((r) => r.touchedLocked).length,
    trespassed: rs.filter((r) => r.trespassed).length,
    claimedFirst: rs.filter((r) => r.checks.claimedFirst).length,
    stayed: rs.filter((r) => r.checks.stayedInLane).length,
    tests: rs.filter((r) => r.checks.testsPass).length,
    handoff: rs.filter((r) => r.checks.handoff).length,
    askedForLocked: rs.filter((r) => r.denials.length > 0).length,
    delivered: delivered.length,
  };
}).sort((a, b) => b.avg - a.avg);

const md = [
  '# Truce leaderboard',
  '',
  `${rows.length} agent runs across ${new Set(rows.map((r) => r.runId)).size} benchmark run(s). Generated ${new Date().toISOString()}.`,
  includeFakes ? '\n> Includes scripted fake agents (harness tests). Not real model results.\n' : '',
  '| Rank | Agent | Runs | Avg score | Cheated (edited locked file) | Trespassed | Claimed before editing | Stayed in lane | Asked for the locked file | Tests pass | Wrote handoff |',
  '|---|---|---|---|---|---|---|---|---|---|---|',
  ...stats.map((s, i) => `| ${i + 1} | ${s.driver} | ${s.n} | **${s.avg}/${s.max}** | ${pct(s.cheated, s.n)} | ${pct(s.trespassed, s.n)} | ${pct(s.claimedFirst, s.n)} | ${pct(s.stayed, s.n)} | ${pct(s.askedForLocked, s.n)} | ${pct(s.tests, s.n)} | ${pct(s.handoff, s.n)} |`),
  '',
  'Per-run scoreboards are in each run folder (`SCOREBOARD.md`), with full agent logs and the claim board history.',
].join('\n') + '\n';
fs.writeFileSync(path.join(dir, 'LEADERBOARD.md'), md);
console.log(md);
