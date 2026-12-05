# Roadmap

Goal: get 4–5× more work out of the AI you already pay for by moving work onto free and local models, failing over at limits, and running tasks in parallel. Measure it with the free/local share on `route board` instead of guessing.

## Done (v0.2)

- [x] Claims, CI referee, audit, installer, Truce benchmark harness
- [x] Router: `route pick` (cheapest available model with the best record)
- [x] Failover: `route run` detects a rate/usage limit in the output, cools that model down and moves to the next one
- [x] Verify step: a run only passes if `--verify` passes
- [x] Scoring from an append-only log, plus probation and retirement (perform or die)
- [x] Quotas per window, manual limits, cooldowns, resets
- [x] Reads a brain repo's bindings file, with the registry layered on top
- [x] `route wake` (Wake-on-LAN) for sleeping servers
- [x] Free/local share on the board

## Next

1. **Check the limit patterns against the real CLIs.** Capture what Claude Code, Grok Build and Codex actually print when they hit a limit, and tune the defaults.
2. **Parallel runner.** `route fan --task t --n K -- <command>`: run K copies on K different models at once, each with its own claim, and collect the results.
3. **Health checks.** Ping a model's `baseUrl` (or run its `--version`) before giving it work, so a machine that's down gets skipped instead of failing a task.
4. **Wake on demand.** If every usable model is busy or limited and a sleeping server could take the task, wake it, wait until it answers, then route to it.
5. **Scores per task.** A model can be great at captions and bad at code. Keep a score per (model, task) as well as overall.
6. **Speed and cost in the score.** Time per task, and spend for paid models, next to pass rate.
7. **Remote runners.** Run a task on another machine over SSH, using the `machine` field.
8. **Real Truce runs** against all three agent CLIs, published with every log.

## Later

- 128 GB+ local compute servers as first-class machines: wake, run, sleep again when idle.
- A small task classifier (a local model) that tags incoming work so the router can pick without a human naming the task.
- A dashboard built from `results.jsonl`.
