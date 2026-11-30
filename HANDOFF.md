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
