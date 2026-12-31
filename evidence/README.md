# Evidence: claim-rule checks on real repo history

**Date:** 2026-12-31 (snapshots fetched 19:31 to 19:48 UTC, 2:31 to 2:48 PM ET).
**Tool:** [`research/claim-audit/claim_audit.py`](../research/claim-audit/claim_audit.py).
**Cost:** $0. Read-only GitHub API calls through the `gh` CLI; no model calls.

## Method

1. Save a snapshot of each repo: issues and PRs, their comments and review comments, each PR's files and commits, default-branch commits, and the Lanes claim board (`events.jsonl` on the `lanes` branch) if there is one.
2. Run the checker on the snapshot. It pairs each `CLAIM` comment with its release or hand-off, then checks every file changed in each PR commit, and every direct push to the default branch, against the claims that were active at that time.
3. Private repos are written with `--anonymize`: repo labels `repo-A` / `repo-B`, agents as `agent-A`, files as `file-01`. Issue and PR numbers, event types and times stay. No paths, comment text, commit messages, logins or personal details are included. Snapshots of private repos are not committed.

| Label | Repo | Rule in force | Shared files exempt |
|---|---|---|---|
| `bemor187/lanes` | this repo (public) | claim board since 2026-11-30; comment rule since 2026-12-30 | `HANDOFF.md` |
| `repo-A` | a private repo of the owner's that uses the comment rule | comment rule (`CLAIM:` form) since the repo was created, 2026-12-31 | `HANDOFF.md` |
| `repo-B` | a private knowledge-base repo of the owner's | comment rule since 2026-12-30 18:28 UTC; checked from then on (`--since`) | its bot-only shared files (`NOW.md`, `inbox/`, ...) |

Reproduce (the private snapshots stay on the owner's machine):

```bash
python3 research/claim-audit/claim_audit.py --repo bemor187/lanes --out evidence --shared HANDOFF.md
python3 research/claim-audit/claim_audit.py --snapshot <repo-A snapshot> --out evidence --shared HANDOFF.md --anonymize --repo-label repo-A
python3 research/claim-audit/claim_audit.py --snapshot <repo-B snapshot> --out evidence --since 2026-12-30T18:28:33Z --shared NOW.md --shared STATE.md --shared 'inbox/' --shared 'incidents/' --shared logs/router.jsonl --shared HANDOFF.md --shared promotion.md --anonymize --repo-label repo-B
```

## Results

| | lanes | repo-A | repo-B |
|---|---|---|---|
| Comment claims found | 1 | 13 | 0 |
| Releases / hand-offs by comment | 0 | 1 / 8 | 0 |
| Contested claims (lost races) | 0 | 0 | 0 |
| Agents named in claims | 1 | 1 | 0 |
| File changes checked against comment claims | 35 | 26 | 0 |
| ... covered by an active claim | 3 | 17 | 0 |
| ... missing a claim | 32 | 9 | 0 |
| Board claims | 8 | none | none |
| PR file changes covered by a board claim | 31 of 35 | n/a | n/a |
| Files changed by two PRs open at the same time | 1 pair (plus 5 pairs on shared `HANDOFF.md`) | 16 pairs, all on 2 shared index files | 3 files, 1 PR pair |

### What the numbers mean

- **repo-A** is the only repo where agents used comment claims in daily work: 13 claims by one agent in about 25 minutes. Every file that agent changed in its claimed PRs was claimed first (17 of 17). The 9 missing claims are: 1 new file in a claimed PR that was not on the claim (it was named later in the hand-off comment), 1 file in a PR from a branch with no agent name and no claim, and 7 files in one direct push to the default branch with no claim and no agent name, made before the first claim comment. Counting only changes inside claimed agent PRs, 1 of 18 file changes lacked a claim.
- **repo-A overlaps:** 6 PRs by the same agent were open together and changed the same shared index file (15 pairs), and 2 of them also changed a second shared index file. Each PR did claim the file, one after another, but the claims were handed to PRs that stayed open, so several open PRs held the same file. That is the merge-conflict risk the rule is meant to avoid. It is a gap in how the rule handles shared files, not one agent taking another's file.
- **lanes:** the comment rule was added on 2026-12-30 and used once (1 claim, plus 1 `WAITING` comment). Judged by comments alone, 32 of 35 file changes look unclaimed, but most of that work predates the comment rule and used the claim board instead. Judged by the board, 31 of 35 PR file changes were covered. The 4 that were not are files in 2 PRs that the board claim for that branch did not list. Three board claims are still active: two belong to PRs #4 and #5, which are still open, and one (for #6) was not released when that PR merged. The one comment claim was released on the board but never by a comment.
- **repo-B:** no comment claims at all since the rule was added. The only changes were 4 direct pushes by one agent, all to shared log files that the rule exempts. So there is nothing to score yet.
- No trespass (editing a file another agent held) and no lost race was found anywhere. With one active agent per repo in this period, there was little chance of either.

## Limits

- Small sample: three repos, one or two days of comment-rule use, mostly one agent. These are counts, not rates for any model.
- All agents post through the owner's GitHub account, so the agent is read from the claim or branch name.
- The checker sees pushed history only.
- Truce benchmark runs with real models are still pending (see [`docs/RESEARCH.md`](../docs/RESEARCH.md)).
