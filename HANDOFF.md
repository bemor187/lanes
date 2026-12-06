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

## 2026-12-06 · grok · router-live
- Did: branched `grok/router-live` from `origin/main` (local main was 5 commits behind). Added `.lanes/router.mjs`, `providers.json`, `keys.env.example`, and `test/router-tests.mjs`. Fixed the router test import so Windows `import()` gets a `file://` URL. `node test/run-tests.mjs` 63/63 and `node test/router-tests.mjs` 26/26. The first Lanes run failed until `GIT_CEILING_DIRECTORIES=C:\Users\NewAdmin`, because this home directory is an empty git repo and `route` outside a repo walks up into it. Synced catalogs and ran doctor. Rated 15 checked asks. `board` wrote `MODELS.md`.
- Works: Gemini. Doctor passed on `gemma-4-26b-a4b-it` (the reply was cut off inside a thought tag at 8 tokens, but the call returned HTTP 200). Asks were served by `gemini-flash-lite-latest` after `gemini-flash-latest` timed out. Keys present and not printed: `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`.
- Failed: DeepSeek `deepseek-flash` doctor 2026-12-06: HTTP 402 Insufficient Balance. Ollama doctor 2026-12-06: sync fetch failed (ECONNREFUSED 127.0.0.1:11434); no models in catalog.
- Not tested (no key in the environment or `.lanes/keys.env`): Groq, Cerebras, OpenRouter, SambaNova, Cloudflare (`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`), Mistral, xAI, NVIDIA, Hugging Face.
- Top 3 the router would pick right now (`node .lanes/router.mjs models --task …`). Scores of 7.0 with 0 runs are priors, not measurements.
  - code: gemini-flash-lite-latest 8.1 (3), gemini-pro-latest 7.0 prior, gemini-2.5-pro 7.0 prior
  - reason: same three
  - summarize: same three
  - extract: gemini-pro-latest 7.0 prior, gemini-2.5-pro 7.0 prior, gemini-2.5-flash 7.0 prior. Measured `gemini-flash-lite-latest` is 6.9 (3 runs, 2 good / 1 bad) so the priors still outrank it.
  - classify: same as code
- The bad extract: asked for `{name, year}` on "Linux was released by Linus Torvalds in 1991" and got `"name": "Linux"` instead of Linus Torvalds. The other 14 asks were right.
- `gemini-flash-latest` is 5.8 and 0/5 after those timeouts. It is still in the catalog.
- Next: add the missing keys to gitignored `.lanes/keys.env` (do not paste them into chat), then re-run `sync`, `doctor`, and a few asks. Do not raise limits or retry through a 429.
- Needs human:
  - No password was available, and Chrome is already open on this machine, so this session did not log in or create keys. Gmail for bemorGrok@gmail.com is connected. Mistral already sent "Welcome to Mistral AI!" on 2026-12-06; the key is not in that mail. Sign in and create keys at the links below, or say this session may close Chrome and use Profile 1.
  - Groq: https://console.groq.com
  - OpenRouter: https://openrouter.ai
  - SambaNova: https://cloud.sambanova.ai
  - Cloudflare: https://dash.cloudflare.com
  - Mistral: https://console.mistral.ai
  - NVIDIA: https://build.nvidia.com
  - Cerebras needs a payment method before the API turns on: https://cloud.cerebras.ai
  - xAI needs a payment method and prepaid credits: https://console.x.ai
  - Hugging Face free accounts no longer get inference credits: https://huggingface.co/join
  - Do not add a card, solve a CAPTCHA, or create a new account from this agent.
- Gotchas: claim ids cannot grow. `router-live` was released and re-claimed so the test, installer, README, AGENTS.md, and `.gitignore` were in the lane. `grok/evals` still owns `.lanes/lanes.mjs`, `.lanes/evals`, `README.md`, and `test/run-tests.mjs`. This branch also edits `README.md` (same agent, so check allows it) and will conflict with that PR if both land. `.lanes/state/` and `keys.env` are gitignored. `lanes.zip` in the worktree is not part of this change.

## 2026-12-06 · grok · router-live
- Did: Removed OpenRouter from `.lanes/providers.json`, the README, and `keys.env.example`. It is a paid account and can be added back later. Copied the other names from `D:\keys\keysbro.txt` into gitignored `.lanes/keys.env`. OpenRouter's value was not copied. No key value was printed. This session has no secret-card tool, so the keys live only in `keys.env`.
- Doctor after that: Groq passed (`allam-2-7b`). SambaNova passed (`gemma-4-31B-it`). Gemini HTTP 503 high demand on `gemma-4-26b-a4b-it`. Cloudflare HTTP 400 no such model. Mistral HTTP 402 subscription required. DeepSeek HTTP 402 Insufficient Balance. NVIDIA HTTP 404 model not found. Ollama still has no local server.
- Still missing a key: Cerebras, xAI, Hugging Face.
- Next: do not commit `keys.env`. Add OpenRouter back only when the paid account should be used. Mistral needs a subscription before its key will answer. Cerebras, xAI, and Hugging Face still need a human because they require a payment method or paid credits.
- Gotcha: a missing comma in `providers.json` makes `keys` and `doctor` print nothing and `sync` say "No provider keys found." The router now exits with the JSON error instead. Cloudflare model ids use the `@cf/...` name, not the UUID.
