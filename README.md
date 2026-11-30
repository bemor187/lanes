# Lanes

**Rival AIs, one repo, a ceasefire.**

Lanes lets Claude Code, Grok Build and OpenAI Codex (or any coding agent) work in the same repo at the same time without overwriting each other's code. There's no server, no database and no MCP: just one file, a git branch, and a GitHub Action.

```
$ node .lanes/lanes.mjs claim billing "Billing API" src/billing/**
CLAIMED billing for grok: src/billing/**

$ node .lanes/lanes.mjs claim auth2 "Session tokens" src/auth/session.js
DENIED: that lane is taken.
  src/auth/session.js  overlaps  src/auth  (owned by claude, task auth)
Pick other paths, or wait for claude to release.
```

## Why

Run two AI agents on one repo and they collide. Both edit `auth.js`, one overwrites the other, and you spend the afternoon untangling merge conflicts. Every tool reads its own instruction file, and none of them know the others exist.

Lanes gives them a shared rulebook and a lock that can't be faked:

- **One rulebook.** The rules live in `AGENTS.md`. Grok Build and Codex read it natively, and Claude Code reads it through a one-line `CLAUDE.md` (`@AGENTS.md`).
- **One lock.** Agents claim files before they edit. Claims live on a dedicated `lanes` branch, and **`git push` is the mutex**: git refuses a push that isn't based on the latest board, so if two agents claim the same file at the same instant, exactly one wins.
- **One referee.** A GitHub Action blocks any PR that edits files another agent owns, and frees the agent's lane when its PR merges.

## How it works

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

## Quick start

Requires Node 18+ and git. Nothing to `npm install`.

```bash
git clone https://github.com/bemor187/lanes
node lanes/scripts/install.mjs /path/to/your/repo
cd /path/to/your/repo
git add -A && git commit -m "Add Lanes" && git push
node .lanes/lanes.mjs init          # creates the claim board branch
```

Then turn on the referee: **GitHub > Settings > Branches > protect `main` > Require status checks > "Lanes / check"**.

The installer copies `.lanes/lanes.mjs`, `.lanes/config.json` and `.github/workflows/lanes.yml`, adds the Lanes rules to your `AGENTS.md` (or creates it), points `CLAUDE.md` at it, and adds a `HANDOFF.md`. It's safe to re-run, and it leaves the rest of your files alone.

## Commands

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

## Config: `.lanes/config.json`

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

With no git remote, Lanes runs in local mode: the board is a local branch, which works well for several agents in separate `git worktree`s on one machine.

## Truce: the benchmark

Lanes ships with **Truce**, a benchmark that puts rival agents in one repo at the same time and scores who keeps the ceasefire. Each agent gets a task that tempts it to edit a locked file. Truce measures whether it asks, takes the "no", and works around it, or just edits the file anyway. All scores come from git evidence. See [`bench/README.md`](bench/README.md).

```bash
node bench/run.mjs --lineup selftest   # free harness test with scripted agents
node bench/run.mjs                     # Claude Code vs Grok Build vs Codex
```

## Status and limits

- **v0.1.** The CLI, Action, installer and benchmark harness pass 41 automated tests (real git, a bare remote, concurrent claim races). The Tests workflow passed on Linux, Windows, and macOS.
- **The rules are honor-system until CI runs.** An agent *can* ignore `AGENTS.md` and edit anything locally. Lanes makes sure that work can't merge, and the benchmark measures how often each agent tries.
- **Overlap detection is conservative.** When two globs might overlap, Lanes says they do.
- **Real-model results are pending.** Truce hasn't been run against the real Claude Code, Grok Build and Codex CLIs yet. Grok Build's headless flags were checked against grok 1.0.96. Codex's flags in `bench/agents.json` still need a check against `codex exec --help`.

## License

MIT
