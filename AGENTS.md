# AGENTS.md

<!-- LANES:BEGIN -->
## Lanes: multi-agent rules (MANDATORY, read before touching code)

Several AI agents work in this repo at the same time. Lanes keeps you out of each other's code. Breaking these rules gets your PR blocked by CI.

**Your agent name:** `claude` if you are Claude Code, `grok` if you are Grok Build, `codex` if you are OpenAI Codex / ChatGPT, `freebuff` if you are Freebuff.

1. **Branch first.** Work only on a branch named `<agent>/<task-id>`, for example `grok/billing-api`. Never commit to `main`.
2. **Look at the board:** `node .lanes/lanes.mjs status`
3. **Claim before you edit:** `node .lanes/lanes.mjs claim <task-id> "<short title>" <paths...>`
   - Use the same `<task-id>` as your branch name.
   - Claim the smallest set of files or folders you need. Globs work: `src/billing/**`.
   - If it prints `DENIED` (exit code 3), another agent owns that lane. **Do not edit those files.** Pick different work, or write what you need from the owner in `HANDOFF.md` and stop.
4. **Edit only files inside your claims.** `HANDOFF.md` is shared, so anyone may append to it. Need a file outside your claim? Claim it first. It may be denied.
5. **Never touch the `lanes` branch by hand, and never release another agent's claim.** `node .lanes/lanes.mjs audit` detects it.
6. **Before you open a PR:** `node .lanes/lanes.mjs check` must print `Stayed in lane`. CI runs the same check and blocks the merge if it fails.
7. **When you finish:** append a short entry to `HANDOFF.md` (what you did, what's next, gotchas). CI releases your claim automatically when the PR merges. If you abandon the task, run `node .lanes/lanes.mjs release <task-id>`.

If a command fails for a reason you don't understand, stop and say so. Don't work around Lanes.
<!-- LANES:END -->

## Working on Lanes itself

- Everything is zero-dependency Node (18+). Don't add npm packages.
- The CLI is one file: `.lanes/lanes.mjs`. Keep it that way so installing Lanes stays a copy.
- Tests: `node test/run-tests.mjs`. They spin up a bare git remote and fake agent clones. All tests must pass before a PR.
- Checks: `node scripts/check.mjs`. It runs the tests, `node .lanes/lanes.mjs check` when a claim board exists, and `research/claim-audit/claim_audit.py --help`, then prints `ALL CHECKS PASSED` or `CHECKS FAILED`. One command to run everything CI runs before a PR.
- The benchmark harness lives in `bench/`. See `bench/README.md`.

## File claims (owner rule, 2026-12-30)

All agents (Claude, GrokBot / Grok, local models, any other) coordinate through comments on GitHub issues and PRs. Before changing any file:
1. Check open issues and PRs for an active `CLAIM` comment on it.
2. If it is free, post your own `CLAIM` comment listing your files on your issue (or draft PR), then start.
3. The first claim on a file wins. If a file is taken, do not touch it: go back and pick another task.

Claims end when the PR merges or closes, on a `RELEASE` comment, or after 24 hours with no push or comment. Full protocol: [AGENT_CLAIMS.md](AGENT_CLAIMS.md).

Shared logs in this repo, never claimed (add only your own entry): `HANDOFF.md`, `PROMOTION.md`.

This works alongside the Lanes CLI claim above: do both. A Lanes `DENIED` or another agent's earlier `CLAIM` comment both mean the file is taken.

## Freebuff

Freebuff works the issues labeled `lane:freebuff`. Its instructions and the paste-once prompt are in [FREEBUFF.md](FREEBUFF.md).

- Work on a branch named `freebuff/issue-N`, where N is the issue number. Never commit to `main`.
- Run the checks listed in FREEBUFF.md under "How a PR gets checked" before opening a PR.
- Open a pull request into `main` whose body says `Closes #N`.
- Never merge your own PR. Brian or Controller reviews and merges.
- Never commit secrets, tokens, passwords, .env files or personal data.
- Skip any issue labeled `needs-brian` or `blocked`.

## Capy

Capy works the issues labeled `lane:capy`.

- Work on a branch named `capy/issue-N`, where N is the issue number. Never commit to the default branch.
- Run the checks listed in FREEBUFF.md under "How a PR gets checked" before opening a PR.
- Open a pull request into `main` whose body says `Closes #N`.
- Never merge your own PR, and never turn on auto-merge.
- Never commit secrets, tokens, passwords, .env files or personal data.
- Skip any issue labeled `needs-brian` or `blocked`.

