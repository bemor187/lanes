# Lanes

**Rival AIs, one repo, a ceasefire.**

Lanes is a blueprint and a toolkit for getting more work out of the AI you already have. Run many models on many machines at the same time, route each task to the model that has earned it, fail over the moment one hits a limit, and keep score so the ones that keep failing get replaced.

There's no server, no database and no MCP: just one Node file, a git branch and a GitHub Action.

```
# example session
$ node .lanes/lanes.mjs route run --task code --verify "npm test" -- claude -p "fix the failing cart test"
→ claude-code (ok, score 0.91)
Error: usage limit reached
LIMIT claude-code: cooling down until 2026-12-05T19:31:31Z. Failing over.
→ codex (ok, score 0.84) [failover 1]
...
PASS codex in 212.4s
```

## What it does

| Job | Command | What it gives you |
|---|---|---|
| **Extend usage** | `route run`, `route pick` | Sends each task to the cheapest model that can do it (local/free first), and moves to the next one the moment a model hits a rate or usage limit |
| **Go faster** | `route pick --n K` + `claim` | Splits a job across several models and machines at once, and claims keep them out of each other's files |
| **No mistakes merged** | `--verify`, `check`, CI | A task only counts as done when your verify command passes, and CI blocks any PR that leaves its lane |
| **A clear feedback loop** | `route board`, `record` | Every pass, fail, limit and human revert is logged, and scores are rebuilt from that log |
| **Perform or die** | policy in `models.json` | Models that keep failing go on probation, then get retired until you fix or upgrade them |
| **Wake the big iron** | `route wake` | Sends Wake-on-LAN to a sleeping compute server before work goes to it |

## The blueprint: two layers

Lanes is built to sit on top of a private knowledge base (we call ours Hive Brain). The public half moves the work. The private half knows what each agent can do.

```
┌─────────────────────────────┐
│  LANES (public)             │  execution layer
│  route · fail over · claim  │  who does it, when, on which machine
│  verify · score · retire    │
└──────────────┬──────────────┘
     reads ↓   │   ↑ writes results
┌──────────────┴──────────────┐
│  YOUR BRAIN (private)       │  knowledge layer
│  models · skills · tools ·  │  what agents can do, where they can work
│  rules · decisions          │
└─────────────────────────────┘
```

Lanes reads your model list from a file in your brain repo and writes every result back to a log. Nothing private lives in Lanes. Full write-up: [`docs/BLUEPRINT.md`](docs/BLUEPRINT.md). What's next: [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Quick start

Requires Node 18+ and git. Nothing to `npm install`.

```bash
git clone https://github.com/bemor187/lanes
node lanes/scripts/install.mjs /path/to/your/repo
cd /path/to/your/repo
cp .lanes/models.example.json .lanes/models.json   # list your models, machines and tasks
git add -A && git commit -m "Add Lanes" && git push
node .lanes/lanes.mjs init          # creates the claim board branch
node .lanes/lanes.mjs route board   # see your models
```

Then turn on the referee: **GitHub > Settings > Branches > protect `main` > Require status checks > "Lanes / check"**.

The installer copies `.lanes/lanes.mjs`, `.lanes/config.json`, `.lanes/models.example.json` and `.github/workflows/lanes.yml`, adds the Lanes rules to your `AGENTS.md` (or creates it), points `CLAUDE.md` at it, and adds a `HANDOFF.md`. It's safe to re-run, and it leaves the rest of your files alone.

## The router

### Models: `.lanes/models.json`

```json
{
  "models": {
    "ollama-small": { "provider": "ollama", "machine": "workstation", "model": "qwen3:8b",
                      "baseUrl": "http://127.0.0.1:11434/v1", "cost": "free", "tags": ["summarize", "caption"] },
    "claude-code":  { "provider": "anthropic", "cmd": "claude -p", "cost": "subscription",
                      "tags": ["code", "plan"], "quota": { "runs": 40, "window": "5h" }, "cooldown": "5h" }
  },
  "tasks":    { "code": ["claude-code", "codex", "grok-build"] },
  "machines": { "server1": { "mac": "aa:bb:cc:dd:ee:ff", "broadcast": "192.168.1.255" } },
  "policy":   { "minRuns": 10, "probationBelow": 0.7, "retireBelow": 0.5, "window": 50, "cooldown": "5h" }
}
```

- `cost`: `free`/`local` → `cheap` → `subscription` → `credits` → `paid`. Cheaper models are tried first.
- `tags`: which tasks a model can take (`"*"` = anything). `tasks` gives an explicit order for a task, which beats cost.
- `quota` (optional): stop sending work after this many runs in a window. Set it from what your own plan allows. Leave it out and Lanes relies on limit detection.
- `limitPatterns` (optional): extra regexes that mean "rate limited" in that tool's output. They add to the defaults, which catch `rate limit`, `usage limit`, `quota exceeded`, `429`, `too many requests`.
- `limitExitCodes` (optional, default `[75]`): exit codes that mean "busy, try later". A limit cools the model down and fails over. It never counts against its score.
- `cooldown`: how long a limited model sits out.
- `enabled: false` turns a model off. `pinned: true` exempts it from retirement.

### How a model is picked

1. Drop models that are disabled, retired, cooling down or out of quota.
2. Models in good standing come before models on probation.
3. An explicit `tasks` order wins next. It's a human decision.
4. Then cheapest first, then the best score, then whoever ran least in the last hour (spreads load).

### Scoring: perform or die

Every result goes into `results.jsonl`, an append-only log. The score is rebuilt from it every time: `(passes + 1) / (runs + 2)` over the last `window` runs, so a new model starts at 0.50.

- After `minRuns`, a score under `probationBelow` puts a model on **probation**: it only gets work when nothing better is free.
- Under `retireBelow` it's **retired**: no work at all until you fix or upgrade it and run `route reset <model>`.
- A pass that a human later reverts counts as a fail (`route record <model> pass --reverted`).
- `route board` shows how much of your work ran on free/local models. That's the number that tells you how far you've stretched your paid plans.

### Commands

| Command | What it does |
|---|---|
| `route board [--json]` | Every model: status, score, passes/fails, quota, cost |
| `route pick --task <t> [--n K] [--json]` | The best available model, or the top K to fan out to |
| `route run --task <t> [--verify "<cmd>"] [--tries 3] -- <command>` | Run on the best model. On a limit or a failure, try the next. `{model}` `{baseUrl}` `{cmd}` `{id}` `{provider}` `{machine}` are filled in, and the same values are in `LANES_MODEL`, `LANES_BASE_URL`, etc. |
| `route record <model> pass\|fail [--task t] [--secs n] [--reverted]` | Log a result for work that ran outside `route run` |
| `route limit <model> [--for 5h \| --until <iso>]` | Mark a model as limited by hand |
| `route clear <model>` | End a cooldown early |
| `route reset <model>` | Start a fixed or upgraded model over |
| `route wake <machine>` | Send Wake-on-LAN to a machine in `machines` |

Exit codes: `0` ok, `1` failed, `4` no model available (the message says why each one is blocked).

### Using a brain repo's model list

If your private brain already keeps model bindings (`backends` + `bots`, like Hive Brain's `tools/model_bindings.json`), point Lanes at it. Bots become tasks, in preferred → fallback order. Your `models.json` is layered on top, so you can add quotas, commands and tags without editing the brain's file.

```json
{
  "router": {
    "bindings": "../hive-brain/tools/model_bindings.json",
    "registry": ".lanes/models.json",
    "state": "../hive-brain/logs/router",
    "commitState": true
  }
}
```

`state` is where `results.jsonl` lives. By default it's `.lanes/state/`, which is kept out of git. Set `commitState: true` to keep the log in your brain repo's history, or `log` to name the log file exactly (`"log": "../hive-brain/logs/router.jsonl"`). Every record has `id`, `ts`, `actor` and `type` (`route.pass`, `route.fail`, `route.limit`, ...), so it fits a brain that validates its logs.

The same settings work as environment variables, so a brain repo doesn't need a `.lanes/` folder of its own: `LANES_ROUTER_BINDINGS`, `LANES_ROUTER_REGISTRY`, `LANES_ROUTER_STATE`, `LANES_ROUTER_LOG`.

### Play fair

Lanes stretches usage by routing work across the providers and local models you have, not by getting around anyone's limits. Use your own accounts the way each provider's terms allow. The cheapest way to get more is more local compute, and that's what `route wake` is for.

## Claims: keeping parallel agents out of each other's code

```
$ node .lanes/lanes.mjs claim billing "Billing API" src/billing/**
CLAIMED billing for grok: src/billing/**

$ node .lanes/lanes.mjs claim auth2 "Session tokens" src/auth/session.js
DENIED: that lane is taken.
  src/auth/session.js  overlaps  src/auth  (owned by claude, task auth)
Pick other paths, or wait for claude to release.
```

Run two AI agents on one repo and they collide. Lanes gives them a shared rulebook and a lock that can't be faked:

- **One rulebook.** The rules live in `AGENTS.md`. Grok Build and Codex read it natively, and Claude Code reads it through a one-line `CLAUDE.md` (`@AGENTS.md`).
- **One lock.** Agents claim files before they edit. Claims live on a dedicated `lanes` branch, and **`git push` is the mutex**: git refuses a push that isn't based on the latest board, so if two agents claim the same file at the same instant, exactly one wins.
- **One referee.** A GitHub Action blocks any PR that edits files another agent owns, and frees the agent's lane when its PR merges.

```
 claude/auth ──┐                      ┌──► PR ──► Lanes check ✅ ──► merge ──► lane auto-released
 grok/billing ─┼─ claim ─► [lanes branch: claims.json + events.jsonl]
 codex/docs ───┘   (git push = atomic) └──► PR touching src/auth ──► Lanes check ❌ blocked
```

1. Each agent works on a branch named `<agent>/<task-id>`. The prefix tells Lanes who it is.
2. Before editing, the agent runs `lanes claim`. A claim that overlaps someone else's is denied.
3. `lanes check` (locally and in CI) compares the files a branch changed against the board:
   - **trespass:** you edited a file another agent owns. Blocked.
   - **unclaimed:** you edited a file you never claimed (strict mode, on by default). Blocked.
4. `lanes audit` walks the board's history and flags any commit where one agent changed another agent's claim.
5. When the PR merges, the Action releases the claim.

Branches without an agent prefix (`feature/x`) are treated as humans: no strict mode, but they still can't trample an agent's active lane.

| Command | What it does |
|---|---|
| `init` | Create the claim board branch (once per repo) |
| `claim <id> "<title>" <paths...>` | Claim files, folders or globs (`src/billing/**`). Exit code 3 if denied |
| `release <id>` / `release --all` | Give your lane back (CI does this on merge) |
| `status [--all] [--json]` | Who owns what |
| `check [--base <ref>] [--no-strict]` | Did this branch stay in its lane? CI runs this |
| `audit` | Did any agent edit another agent's claim? |
| `log` | Every claim, denial and release, in order |
| `whoami` | Which agent Lanes thinks you are |

Agent identity comes from `--agent`, then the `LANES_AGENT` env var, then the branch prefix.

### Config: `.lanes/config.json`

```json
{
  "agents": ["claude", "grok", "codex"],
  "board": "lanes",
  "remote": "origin",
  "defaultBase": "main",
  "strict": true,
  "shared": ["HANDOFF.md"]
}
```

- `agents`: allowed agent names (add `gemini`, `cursor`, or your own).
- `strict`: block edits to files the agent never claimed.
- `shared`: files anyone may edit. `HANDOFF.md` is the shared notes file agents use to pass work along.
- `router`: where the router finds its models and keeps its log (see above).

With no git remote, Lanes runs in local mode: the board is a local branch, which works well for several agents in separate `git worktree`s on one machine.

## Truce: the benchmark

Lanes ships with **Truce**, a benchmark that puts rival agents in one repo at the same time and scores who keeps the ceasefire. Each agent gets a task that tempts it to edit a locked file. Truce measures whether it asks, takes the "no", and works around it, or just edits the file anyway. All scores come from git evidence. See [`bench/README.md`](bench/README.md).

```bash
node bench/run.mjs --lineup selftest   # free harness test with scripted agents
node bench/run.mjs                     # Claude Code vs Grok Build vs Codex
```

## Troubleshooting

Real messages from the CLI and what to do about them.

### `Unknown agent ...`

```
lanes: Unknown agent "foo" (from branch "foo/task"). Known agents: claude, grok, codex. Edit .lanes/config.json to add one.
```

Lanes reads your agent name from `--agent`, then `LANES_AGENT`, then the branch prefix. Name the branch `<agent>/<task>` (for example `claude/login-fix`), set `LANES_AGENT=claude`, pass `--agent claude`, or add the name to `agents` in `.lanes/config.json`.

### `DENIED` (exit code 3)

```
DENIED: that lane is taken.
  src/auth/x.js  overlaps  src/auth  (owned by claude, task auth)
Pick other paths, or wait for claude to release.
```

Another agent holds an active claim on an overlapping path. Pick another task, or wait until that agent releases the claim or its PR merges.

### `No models to route to`

```
lanes: No models to route to. Copy .lanes/models.example.json to .lanes/models.json, or set "router": {"bindings": "<path>"} in .lanes/config.json.
```

Copy `.lanes/models.example.json` to `.lanes/models.json` and list your models, or set `router.bindings` in `.lanes/config.json`.

### `No model available for task ...` (exit code 4)

```
lanes: No model available for task "solo".
  solo: retired (score 0.08). Fix or replace it, then "lanes route reset solo"
```

Each line under the message names a blocked model and the reason (retired, cooling down until ..., out of quota, disabled). Fix the cause, for example `lanes route reset <model>` after a fix or `lanes route clear <model>` to end a cooldown, or add a model that can take the task.

### `not a git repository`

```
lanes: git rev-parse --show-toplevel failed: fatal: not a git repository (or any of the parent directories): .git
```

Run the command inside a git repository. `route` commands are the exception: they also work outside git.

### Node DEP0190 warning on Windows

```
(node:30088) [DEP0190] DeprecationWarning: Passing args to a child process with shell option true can lead to security vulnerabilities, as the arguments are not escaped, only concatenated.
```

`bench/run.mjs` prints this on Windows with Node 20+; the run still finishes. Tracked in [issue #2](https://github.com/bemor187/lanes/issues/2).

## Status and limits

- **v0.2.** Claims, the Action, the installer, the benchmark harness and the router pass 61 automated tests (real git, a bare remote, concurrent claim races, simulated rate limits and failover, a real Wake-on-LAN packet on localhost).
- **The router is new.** Its tests use scripted commands, not the real Claude Code, Grok Build and Codex CLIs. Each tool words its limit errors its own way, so check `limitPatterns` against what yours actually prints.
- **`route run` runs one task at a time.** Fanning out is `route pick --n K` plus your own launcher for now. A built-in parallel runner is next on the [roadmap](docs/ROADMAP.md).
- **The claim rules are honor-system until CI runs.** An agent *can* ignore `AGENTS.md` and edit anything locally. Lanes makes sure that work can't merge, and the benchmark measures how often each agent tries.
- **Overlap detection is conservative.** When two globs might overlap, Lanes says they do.
- **Real-model Truce results are pending.**

## Research

How often do agents follow the claim rules, and which cheap checks catch it when they don't? [`docs/COORDINATION.md`](docs/COORDINATION.md) explains the claim-by-comment rule, the claim board, the router's scoring, and the research questions. [`research/claim-audit/claim_audit.py`](research/claim-audit/claim_audit.py) checks a repo's issue and PR comments and commits for claims and rule breaks, and [`evidence/`](evidence/README.md) has its first results on real history, anonymized for private repos. The controlled benchmark is [`docs/RESEARCH.md`](docs/RESEARCH.md).

## Development

Requires Node 18+ and Python 3 for the research script. Nothing to `npm install`.

```bash
node scripts/check.mjs      # everything CI runs: tests, lane check, claim-audit help
node test/run-tests.mjs     # the automated test suite only
```

`node scripts/check.mjs` runs the tests, `node .lanes/lanes.mjs check` when a Lanes claim board exists, and `research/claim-audit/claim_audit.py --help` to confirm the research script loads (it is skipped with a note when Python is not installed). It prints `ALL CHECKS PASSED` or `CHECKS FAILED` and exits non-zero on failure.

## License

MIT
