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

## 2026-12-05 · grok · evals
- Did: added `route eval`. It runs the fixed suites in `.lanes/evals/` (classify, extract, summarize, caption, code-review, seeded from hive-brain `aa2a6d1` `tools/evals/`) against a model's `baseUrl` or `cmd`, checks the answer with no judge model, and appends pass/fail, seconds and the failed check name to `results.jsonl`. Answers are not printed or logged. Tests: 75/75 here, including a fake OpenAI server on 127.0.0.1.
- Next: Brian reviews the PR. Do not merge it from this session.
- Gotchas: a model `cmd` receives the prompt on stdin. `route pick --task tally` still follows bindings `preferred` (`local-3.5b`) and ignores `bots.*.route`, so tally does not select the overseer command.
