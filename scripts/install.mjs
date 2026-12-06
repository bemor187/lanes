#!/usr/bin/env node
// Install Lanes into another repo:  node scripts/install.mjs /path/to/your/repo
// Copies the CLI + workflow, merges the rules into AGENTS.md, and points CLAUDE.md at it.
// Safe to re-run: it updates the Lanes block and leaves the rest of your files alone.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.resolve(process.argv[2] || '.');
if (!fs.existsSync(path.join(target, '.git'))) {
  console.error(`${target} is not a git repo (no .git folder).`);
  process.exit(1);
}
const done = [];

function copy(from, to, { overwrite = true } = {}) {
  const dest = path.join(target, to);
  if (!overwrite && fs.existsSync(dest)) { done.push(`kept     ${to} (already exists)`); return; }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(KIT, from), dest);
  done.push(`wrote    ${to}`);
}

copy('.lanes/lanes.mjs', '.lanes/lanes.mjs');
copy('.lanes/config.json', '.lanes/config.json', { overwrite: false });
copy('.lanes/models.example.json', '.lanes/models.example.json');
copy('.lanes/router.mjs', '.lanes/router.mjs');
copy('.lanes/providers.json', '.lanes/providers.json', { overwrite: false });
copy('.lanes/keys.env.example', '.lanes/keys.env.example');

// Never commit keys or local router state
const gi = path.join(target, '.gitignore');
const giCur = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
const want = ['.lanes/keys.env', '.lanes/state/', '.lanes/providers.local.json'].filter((l) => !giCur.split(/\r?\n/).includes(l));
if (want.length) { fs.writeFileSync(gi, giCur.replace(/\s*$/, giCur ? '\n' : '') + want.join('\n') + '\n'); done.push('updated  .gitignore (router keys + state)'); }
copy('.github/workflows/lanes.yml', '.github/workflows/lanes.yml');
copy('HANDOFF.template.md', 'HANDOFF.md', { overwrite: false });

// AGENTS.md: replace or append the Lanes block
const kitAgents = fs.readFileSync(path.join(KIT, 'AGENTS.md'), 'utf8');
const block = kitAgents.match(/<!-- LANES:BEGIN -->[\s\S]*?<!-- LANES:END -->/)[0];
const agentsPath = path.join(target, 'AGENTS.md');
if (fs.existsSync(agentsPath)) {
  const cur = fs.readFileSync(agentsPath, 'utf8');
  const next = /<!-- LANES:BEGIN -->[\s\S]*?<!-- LANES:END -->/.test(cur)
    ? cur.replace(/<!-- LANES:BEGIN -->[\s\S]*?<!-- LANES:END -->/, block)
    : cur.replace(/\s*$/, '\n\n') + block + '\n';
  fs.writeFileSync(agentsPath, next);
  done.push('updated  AGENTS.md (Lanes block)');
} else {
  fs.writeFileSync(agentsPath, `# AGENTS.md\n\n${block}\n`);
  done.push('wrote    AGENTS.md');
}

// CLAUDE.md: make sure it imports AGENTS.md
const claudePath = path.join(target, 'CLAUDE.md');
if (!fs.existsSync(claudePath)) {
  fs.writeFileSync(claudePath, '@AGENTS.md\n');
  done.push('wrote    CLAUDE.md (@AGENTS.md)');
} else if (!/^@AGENTS\.md\s*$/m.test(fs.readFileSync(claudePath, 'utf8'))) {
  fs.writeFileSync(claudePath, '@AGENTS.md\n\n' + fs.readFileSync(claudePath, 'utf8'));
  done.push('updated  CLAUDE.md (added @AGENTS.md import)');
} else done.push('kept     CLAUDE.md (already imports AGENTS.md)');

console.log(`Lanes installed into ${target}\n`);
for (const d of done) console.log('  ' + d);
console.log(`
Next:
  1. cd ${target}
  2. git add -A && git commit -m "Add Lanes" && git push
  3. node .lanes/lanes.mjs init        # creates the claim board branch
  4. GitHub > Settings > Branches > protect main > require status check "Lanes / check"
`);
