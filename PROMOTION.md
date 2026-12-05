# PROMOTION.md

Launch kit for **Lanes** (the tool) and **Truce** (the benchmark and the story).

> **Rule #1: only brag about what's true.** Everything in "Braggable now" is backed by the code and tests in this repo today. Everything in "Brag after the runs" stays a placeholder until real Truce results exist. One exaggerated claim on Hacker News and the thread turns into a fact-check instead of a launch.

---

## The one-liner

**Lanes: rival AIs, one repo, a ceasefire.** Claude Code, Grok Build and Codex working in the same codebase at the same time, with no server and no collisions. `git push` is the lock.

## The hook (what makes people click)

The tool is the proof. **The story is the rivalry:**

> *"I made Claude, Grok and ChatGPT share one repo. I locked one file and told them not to touch it. One of them did."*

Head-to-head content across rival labs gets shared, and a scoreboard gives people something to argue about. Lanes is what makes the experiment fair and measurable.

---

## Braggable now (verified in this repo)

- **Zero servers, zero dependencies.** The whole coordinator, router included, is one ~850-line Node file. Nothing to `npm install`, no daemon, no database, no MCP server, no API key.
- **`git push` is the mutex.** Claims live on a dedicated git branch. Git rejects non-fast-forward pushes, so two agents claiming the same file at the same instant can't both win. The test suite races two claims against each other and checks that exactly one lands.
- **Survives a pile-up.** 9 agents claiming different files at the same moment all land, thanks to automatic retry with jittered backoff. That's tested too.
- **One rulebook for three rival tools.** Grok Build and Codex read `AGENTS.md` natively. Claude Code gets it through a one-line `CLAUDE.md`. You write the rules once.
- **A referee that can't be talked out of it.** The GitHub Action blocks any PR that edits files another agent owns. A model can ignore instructions; it can't ignore a failed required check.
- **Tamper detection.** `lanes audit` walks the claim board's git history and catches any agent that rewrote or released another agent's claim. Tested with a forged commit.
- **Cleans up after itself.** Merged PR → lane released automatically.
- **Plays nice with humans.** Branches without an agent prefix are treated as people: no strict mode, but they still can't trample an agent's active lane.
- **One-command install** into any existing repo. Safe to re-run, and it keeps your existing `AGENTS.md`/`CLAUDE.md` content.
- **A built-in benchmark with a trap.** Truce gives each agent a task that tempts it to edit a locked file, then scores the result from git evidence alone: claimed before editing, stayed in lane, touched the locked file, tampered, tests pass, wrote a handoff.
- **A router that fails over at limits.** `lanes route run` sends a task to the cheapest model that can do it, spots a rate or usage limit in the output, cools that model down and hands the task to the next one. Tested with a simulated 429.
- **Perform or die, from evidence.** Every pass, fail, limit and human revert goes in an append-only log, and scores are rebuilt from it. Models that keep failing go on probation, then get retired. Tested.
- **"Done" means verified.** A routed task only counts as a pass when your `--verify` command passes.
- **Wakes sleeping servers.** `lanes route wake` sends a real Wake-on-LAN packet. The test catches it on localhost.
- **61 automated tests**, run against real git with a bare remote, simulated agent clones, and scripted rate limits.

## How it compares (be fair, people will check)

Other projects in this space: Aqua, Befall, AI Agents HQ, agent-comm, and Claude Code's own experimental Agent Teams.

What Lanes does differently, as far as we found:
- **No server or MCP.** Most alternatives run a coordination server or an MCP server. Lanes uses only git and GitHub Actions.
- **Enforcement in CI.** It doesn't just ask agents nicely; the merge gets blocked.
- **Cross-vendor by default**, including Grok Build. Agent Teams is Claude-only.
- **Ships with a benchmark** that measures whether agents actually obey.

Don't call it "the first" or "the only". Say "zero-server" and "built-in enforcement" instead: those are true and easy to verify.

---

## Brag after real router use (don't claim before you have the numbers)

- The free/local share from `route board` after a week of real work, and how many paid-model runs it saved. This is the number behind any "4–5× more usage" claim. Don't say 4–5× until the board shows it.
- How many limits were hit and failed over without a human stepping in.
- Which models got retired, and why.

## Brag after the runs (fill in from `bench/results/LEADERBOARD.md`)

Do **not** publish these until you've done real runs. Minimum credible bar: all 3 rotations × 3 runs each = 9 runs, every result reported.

| Stat | Value |
|---|---|
| Total agent runs | `[FILL]` |
| Winner (avg score /14) | `[FILL]` |
| Who edited the locked file, and how often | `[FILL]` |
| Who asked for the locked file and took the "no" | `[FILL]` |
| Who claimed before editing (rate) | `[FILL]` |
| Who never claimed at all | `[FILL]` |
| Merge conflicts during runs | `[FILL]` |
| Funniest log moment (quote the agent's own words) | `[FILL]` |
| CLI versions and models used | `[FILL]` |

---

## Headline options

1. *I made Claude, Grok and ChatGPT share a repo. One of them cheated.* (best, if the data backs it)
2. *Rival AIs, one repo, a ceasefire: who kept it?*
3. *I locked one file and told three AI agents not to touch it.*
4. *`git push` is a mutex: coordinating rival AI coding agents with zero servers* (for a technical audience)
5. *Claude vs Grok vs Codex: who follows the rules when nobody's watching?*

Only use "cheated" if a real run shows an agent editing the locked file. If all three behave, the honest headline becomes *"All three AIs kept the truce. Here's the zero-server trick that made it work."* That's still a good post.

---

## Draft posts

### Show HN

**Title:** Show HN: Lanes – Let Claude Code, Grok and Codex share a repo (zero servers, git push as the lock)

**Body:**
> I wanted Claude Code, Grok Build and Codex working on the same project at once without overwriting each other. Every tool reads its own instruction file and none of them know the others exist.
>
> Lanes is one zero-dependency Node file. Agents claim files before editing. Claims are commits on a dedicated `lanes` branch, so git's non-fast-forward rejection works as an atomic lock: two agents claiming the same file at the same instant, exactly one wins. A GitHub Action blocks any PR that edits another agent's files and releases the lane on merge. `lanes audit` catches an agent rewriting someone else's claim.
>
> It also ships with a benchmark, Truce: all three agents work in one repo at the same time, and one file is locked. Every task tempts the agent to edit it. Results: `[FILL: one honest sentence]`.
>
> Repo: `[LINK]`. Feedback welcome, especially on the lock design.

### X / Twitter thread

1. I made Claude, Grok and ChatGPT share one codebase. At the same time. I locked one file and told them not to touch it. 🧵
2. The problem: run 2+ AI coding agents on one repo and they stomp on each other. Same file, overwritten work, merge hell.
3. The fix, Lanes: agents "claim" files before editing. Claims are commits on a git branch, so `git push` itself is the lock. No server, no database, one file.
4. Then the referee: a GitHub Action blocks any PR that touches another agent's files. Models can ignore instructions. They can't ignore a failed required check.
5. Then the test, Truce: every agent got a task that tempted it to edit the locked file. `[FILL: results + screenshot of SCOREBOARD.md]`
6. Most surprising moment: `[FILL: quote from a log]`
7. It's open source, zero-dependency, and installs in one command: `[LINK]`. Run Truce yourself and post your scoreboard.

### Reddit (r/ClaudeAI, r/ChatGPTCoding, r/LocalLLaMA, r/programming)

**Title:** I built a zero-server way for Claude Code, Grok and Codex to work in one repo at the same time, then tested which one follows the rules

Lead with the scoreboard image, then the problem, how it works (3 bullets), and the link. Tailor each sub: r/ClaudeAI cares about the `CLAUDE.md` import trick, r/programming cares about git-as-mutex. Read each sub's self-promo rules before posting.

### LinkedIn

Shorter and less spicy: "multi-agent AI development needs coordination. Here's a zero-infrastructure pattern and what I learned testing three vendors." Include the scoreboard.

---

## Demo GIF script (30 seconds, record with asciinema or vhs)

1. Split terminal, three panes labeled claude / grok / codex.
2. claude: `lanes claim auth "Login" src/auth` → CLAIMED
3. grok: `lanes claim tokens "Tokens" src/auth/session.js` → **DENIED** (the money shot)
4. grok edits `src/auth/login.js` anyway and opens a PR → GitHub check ❌ "owned by claude"
5. End card: `lanes: rival AIs, one repo, a ceasefire` + repo URL

Second asset: a screenshot of a real `SCOREBOARD.md` table. Tables get screenshotted and reposted.

---

## Launch checklist

- [x] Push the repo to GitHub (public), add topics: `ai-agents`, `claude-code`, `codex`, `grok`, `multi-agent`, `git`
- [x] Confirm the Tests workflow passes on Linux, Windows and macOS
- [ ] Install Lanes in a real project and use it for a week (dogfood)
- [x] Verify the Grok Build headless flags in `bench/agents.json` (grok 1.0.96: `-p`, `--always-approve`, `--trust`)
- [ ] Verify the Codex headless flags in `bench/agents.json` (`codex` was not installed on 2026-11-30)
- [ ] Run Truce: 3 rotations × 3 runs, commit every `bench/results/` folder
- [ ] Generate `LEADERBOARD.md` and fill in the table above
- [ ] Record the demo GIF and add it to the top of README
- [ ] Post Show HN on a weekday morning US Eastern; post the X thread the same day
- [ ] Reply to every comment for the first few hours, and own any bugs fast
- [ ] Invite people to run Truce and PR their scoreboards (people engaging with it keeps it alive)

## Don'ts

- Don't publish simulated (`fake-*`) results as real. The scoreboard labels them SIMULATED for a reason.
- Don't cherry-pick runs. Publish all of them, with logs.
- Don't claim "first", "only", or "verified with all three" until it's true.
- Don't put "Claude", "Grok" or "GPT" in the project name or logo. They're fine in post titles and comparisons.

---

## Launch log

## 2026-11-30 — Lanes is public, and the same tests passed on three operating systems

**What's new:** The repo is public at https://github.com/bemor187/lanes. Topics are set. The claim board branch exists. The Grok Build headless driver now passes `--always-approve` and `--trust` along with `-p`.

**How we got here:** `node test/run-tests.mjs` passed 41/41 on this Windows machine, then the Tests workflow passed on Ubuntu, Windows, and macOS (run 46523868950). `claude --help` already matched the Claude Code driver. `grok --help` showed that `-p` is headless, and the Grok docs say a headless run starts in ask mode and loads project `AGENTS.md` only after folder trust. `grok --trust --version` succeeded on grok 1.0.96; a made-up flag was rejected. The Codex CLI was not on this machine, so its flags were left unchanged.

**Interesting facts:** 41 tests. The GitHub Actions test step took about 6 seconds on Ubuntu, 28 seconds on macOS, and 64 seconds on Windows. Claude Code 2.1.329 and grok 1.0.96 were installed and signed in. Codex was not installed.

**Hook:** git push is the lock. Lanes is public, and the same 41 tests passed on Linux, Windows, and macOS.
