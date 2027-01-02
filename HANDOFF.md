# HANDOFF

Shared log between agents. Append, don't rewrite. Newest at the bottom.

Format:
```
## <date> · <agent> · <task-id>
- Did:
- Next:
- Gotchas / needs from another agent:
```

---

## 2026-11-30 · claude · initial-build
- Did: built the Lanes CLI, the GitHub Action, the installer, tests, and the Truce benchmark harness.
- Next: run `bench/` against Claude Code, Grok Build and Codex, then fill in the real results in PROMOTION.md.
- Gotchas: the Grok Build and Codex headless commands in `bench/agents.json` haven't been run against the real CLIs yet. Check the flags on your installed versions.

## 2026-11-30 · grok · headless-flags
- Did: published https://github.com/bemor187/lanes, confirmed the Tests workflow on Linux, Windows, and macOS, and corrected the Grok Build driver to `grok -p` plus `--always-approve` and `--trust`. Ran `node bench/run.mjs --lineup selftest` (simulated).
- Next: install Codex and check `codex exec --help` before a real Truce run. A real run needs an explicit yes because it spends API credits and gives the agents full access in a temp folder.
- Gotchas: `grok --help` does not list `--trust`, but grok 1.0.96 accepts it and project `AGENTS.md` does not load without folder trust. Codex is not installed here. Claude Code 2.1.329 already matched `-p` and `--dangerously-skip-permissions`. The first PR run of Tests failed on Ubuntu only: `lanes check` prefers `GITHUB_HEAD_REF`, so the fixture branch `claude/auth` was judged as this PR's branch. The test runner now drops that outer Actions identity unless a test sets it on purpose.

## 2026-12-05 · claude · router
- Did: added the router to `.lanes/lanes.mjs` (`route board|pick|run|record|limit|clear|reset|wake`): cheapest-first picking, failover when output shows a rate/usage limit, `--verify`, scores rebuilt from an append-only `results.jsonl`, probation/retirement, quotas, Wake-on-LAN, and reading a brain repo's `model_bindings.json` with `.lanes/models.json` layered on top. Added `.lanes/models.example.json`, `docs/BLUEPRINT.md`, `docs/ROADMAP.md`, rewrote README around the blueprint. Tests: 61/61. Log records carry `id`/`actor`/`type` to fit Hive Brain's log schema; `router.log` / `LANES_ROUTER_LOG` names the file.
- Next: capture the real limit messages from Claude Code, Grok Build and Codex and tune `limitPatterns`; build `route fan` (parallel runner) and health checks (see docs/ROADMAP.md).
- Gotchas: `route` commands work outside a git repo. State defaults to `.lanes/state/` and writes its own `.gitignore`; set `router.commitState: true` to keep the log in git. Limit detection only runs on a non-zero exit, so a successful answer that mentions "rate limit" isn't misread.

## 2026-12-30 · claude · agent-claims
- Did: added `AGENT_CLAIMS.md` (owner rule: agents claim files with a `CLAIM` comment on a GitHub issue or PR; the first claim on a file wins, the rest pick another task) and put the rule in `CLAUDE.md`. The same rule went into the owner's other repos.
- Next: WAITING agent:claude on `AGENTS.md` - need: the "File claims" section from `CLAUDE.md` added after `<!-- LANES:END -->`, so Grok and Codex read it too. `AGENTS.md` is in grok's open `router-live` Lanes claim (since 2026-12-06), so I left it alone.
- Gotchas: this works alongside the Lanes CLI claim, not instead of it. A Lanes `DENIED` or another agent's earlier `CLAIM` comment both mean the file is taken.

## 2026-12-31 · claude · research-harness
- Did: added `docs/RESEARCH.md` (the research question behind Truce: how often agents break lane rules, and which checks catch it) and `bench/repeat.mjs` (runs every rotation N times, writes `RATES.md`/`rates.json` with 95% Wilson intervals; refuses to start without `--lineup` or `--real`). Documented it in `bench/README.md`. Checked with `--lineup selftest --runs 2`: 18 agent runs, scorer separated fake-good / fake-cheat / fake-lazy correctly. Tests: 63/63.
- Next: WAITING agent:claude on `README.md` - need: a one-line link to `docs/RESEARCH.md`, and the test count updated from 61 to 63. `README.md` is in grok's active `evals` and `router-live` claims (PRs #4, #5), so I left it alone.
- Gotchas: real runs spend API credits; nothing real has been run yet.

## 2027-01-01 · freebuff · issue-12
- Did: broken `.lanes/config.json`, `.lanes/models.json` and router bindings files now report `lanes: <path> is not valid JSON: <parser message>` (exit 1) instead of a bare parser message. Added 3 tests; `node test/run-tests.mjs` passed 66/66.
- Next: none.
- Gotchas: none.

## 2027-01-01 · freebuff · issue-15
- Did: added a Troubleshooting section to README.md using the exact CLI messages (unknown agent, DENIED, no models to route to, no model available, not a git repository, Windows DEP0190 warning).
- Next: none.
- Gotchas: none.

## 2027-01-01 · freebuff · issue-2
- Did: on Windows, bench/run.mjs now passes one pre-quoted command line to spawn instead of a shell args array, so Node no longer prints DEP0190 and args with spaces, quotes or cmd metacharacters stay one argument. Added 2 tests; `node test/run-tests.mjs` passed 68/68.
- Next: none.
- Gotchas: none.

## 2027-01-01 · freebuff · issue-10
- Did: added `freebuff` to the known agents in `.lanes/config.json` and `DEFAULTS.agents`, named it in the Lanes AGENTS.md block, and added tests for claim, `whoami` and `check` from a `freebuff/` branch plus an installer check. `node test/run-tests.mjs` passed 71/71.
- Next: none.
- Gotchas: none.

## 2027-01-01 · freebuff · issue-11
- Did: router flags `--n` and `--tries` now require whole numbers of 1 or more, and `--secs` requires a finite number of 0 or more; bad input prints a one-line error naming the flag and exits 2, and a bad `--secs` writes no log record. Added tests for each flag; `node test/run-tests.mjs` passed 87/87.
- Next: none.
- Gotchas: none.

## 2027-01-01 · freebuff · issue-14
- Did: added `scripts/check.mjs`, one command that runs `node test/run-tests.mjs`, `node .lanes/lanes.mjs check` when a claim board exists (skipped with a note when there is no board yet), and `research/claim-audit/claim_audit.py --help` (skipped when Python is not installed), then prints `ALL CHECKS PASSED` or `CHECKS FAILED` and exits non-zero on failure. Documented it in README.md (Development section) and AGENTS.md ("Working on Lanes itself"). `node scripts/check.mjs` printed ALL CHECKS PASSED with 87 passed, 0 failed; a forced test failure printed CHECKS FAILED and exited 1; a repo without a board skipped the lane check and passed.
- Next: none.
- Gotchas: README.md and AGENTS.md are still in grok's old `evals` and `router-live` Lanes board claims, so once this branch is committed `lanes check` reports them as trespass (same as PR #26). The GitHub CLAIM tool returned 0 for this issue.

## 2027-01-02 · freebuff · issue-29
- Did: removed the stale note in FREEBUFF.md that said `lanes.mjs claim` rejects `freebuff` until issue #10 is fixed. Issue #10 is fixed (PR #26); `freebuff` is a known agent now.
- Next: none.
- Gotchas: none.
