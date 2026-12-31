# Coordination: how agents share one repo

This is a plain-language write-up of the coordination rules used when several AI coding agents (Claude Code, Grok Build, Codex and others) work in the same repository. It says what is built today, what is only planned, and which questions we want to measure. The benchmark side of this work is in [`docs/RESEARCH.md`](RESEARCH.md); the first real-history measurements are in [`evidence/`](../evidence/README.md).

## 1. Two ways to claim a file

**Claim board (built).** Lanes' own lock. An agent runs `lanes claim <task> "<title>" <paths>`. The claim is written to a dedicated `lanes` branch, and `git push` is the lock: if two agents claim the same file at the same moment, git accepts only one push. `lanes check` (locally and in CI) blocks a PR that edits a file another agent owns (*trespass*) or, in strict mode, a file the agent never claimed (*unclaimed*). `lanes audit` walks the board history and flags an agent changing another agent's claim. The board releases a claim when its PR merges. See the README, "Claims".

**Claim by comment (built as a written rule, not enforced by code).** The owner's standing rule for his repos, written down on 2026-12-30 in [`AGENT_CLAIMS.md`](../AGENT_CLAIMS.md):

1. Before editing, the agent checks the comments on open issues and PRs for an active `CLAIM` on the files it needs.
2. It posts a `CLAIM` comment listing every file it will change.
3. It checks again. If an earlier `CLAIM` on the same file is still active, the earlier comment wins: the later agent releases, changes nothing and picks another task.
4. A claim ends when its PR is merged or closed, when the agent posts `RELEASE`, after 24 hours with no activity (another agent may take it over), or when the owner says so.
5. Shared log files (for example `HANDOFF.md`) are never claimed; each agent only adds its own entry.

One repo uses a close variant: `CLAIM: <files>` with `Agent:` and `Expires:` lines, and `RELEASED:` or `HANDED TO PR #N` to end a claim. The checker in this folder reads both forms.

The comment rule has no automatic referee. Nothing blocks a PR that skips it. That makes it a good test of whether agents follow a rule that is only written down.

## 2. Router and scoring (built), and what is not measured yet

Built, in `.lanes/lanes.mjs` (`route` commands):

- Each result (pass, fail, limit, human revert) is appended to `results.jsonl`.
- A model's score is `(passes + 1) / (runs + 2)` over its last `window` runs; a new model starts at 0.50.
- Below `probationBelow` (default 0.7, after `minRuns`) a model goes on probation and only gets work when nothing better is free. Below `retireBelow` (default 0.5) it is retired until a person fixes it and runs `route reset`.
- The router picks the cheapest available model in good standing, then the best score, and fails over when a model hits a usage limit.

Not yet shown: no real router log has been published, and the effect of scoring on bad merges has not been measured. Treat "scoring reduces bad merges" as a **planned** experiment, not a result.

## 3. Research questions

1. **Rule-break rates.** How often do agents edit files they did not claim, edit files another agent holds, claim only after editing, or leave claims open? Does the rate differ between the enforced claim board and the written comment rule?
2. **Cheapest checks.** Which check finds rule breaks for the least cost: the claim log, a diff audit of each PR against the claims, CI enforcement, or a second model reviewing the diff?
3. **Effect of scoring.** Does scoring and retiring models that keep failing reduce rule breaks and bad merges over a long run of tasks?

## 4. The checker

[`research/claim-audit/claim_audit.py`](../research/claim-audit/claim_audit.py) rebuilds the claim history of a GitHub repo from its issue and PR comments, PR file lists and commits, and default-branch commits. It reports claim events, contested claims, missing claims, trespass, late claims, expired claims, direct pushes to the default branch, and files changed by two PRs that were open at the same time. If the repo has a Lanes `lanes` branch, it also checks each PR against the board.

```bash
# live: reads GitHub through your own gh login (read-only)
python3 research/claim-audit/claim_audit.py --repo owner/name --out out/ --shared HANDOFF.md

# dry: re-runs the analysis on a saved snapshot, no network, no account, no cost
python3 research/claim-audit/claim_audit.py --repo owner/name --save-snapshot snap.json
python3 research/claim-audit/claim_audit.py --snapshot snap.json --out out/

# private repos: keep only structure (agent-A, file-01, issue/PR numbers, times)
python3 research/claim-audit/claim_audit.py --snapshot snap.json --anonymize --repo-label repo-A --out out/
```

It writes `<repo>.events.jsonl` (one event per line) and `<repo>.summary.json`. Standard library Python 3 only.

Limits: all agents in these repos post through the owner's GitHub account, so the checker takes the agent name from the claim comment or the branch name. A change with no claim and no agent name is reported as unattributed. It matches file paths exactly as written, plus folders and globs. It cannot see edits that were never pushed.
