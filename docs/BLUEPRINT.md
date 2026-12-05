# The blueprint

How to build a knowledge base for your AI workers and use many kinds of compute at once: fast, efficient, with no bad work merged and a feedback loop you can read.

Lanes is the public half of this. The private half is a repo you keep yourself. Ours is called Hive Brain.

## Two layers, one connection

| | Knowledge layer (private) | Execution layer (public: Lanes) |
|---|---|---|
| Answers | What can each agent do? Where may it work? What did we decide? | Who does this task, when, on which machine? Did it work? |
| Holds | Models and machines, skills, tools, rules, decisions, project notes | The router, claims, the CI referee, the results log |
| Changes when | You learn something | Work happens |
| Shared? | Never. It holds your setup and your know-how | Yes. Anyone can point it at their own brain |

The connection is files, nothing else:

- **Brain → Lanes:** a model list (`models.json`, or your brain's own bindings file through `router.bindings`). It says which models and machines exist, what each is for, what it costs, and its limits.
- **Lanes → Brain:** `results.jsonl`. One line per pass, fail, limit, reset and human revert. Point `router.state` at a folder in your brain repo and the history lives with your knowledge.

Neither side reaches into the other. Lanes never stores private data, and the brain never routes or locks anything. Either can change as long as those two files keep their shape.

## The loop

```
   task ──► route pick ──► run on the chosen model/machine ──► verify (tests, checks)
              ▲                                                      │
              │                                                      ▼
        scores rebuilt  ◄──────────  results.jsonl  ◄──────  pass / fail / limit / revert
```

1. **Route.** Pick the model that is free to work, cheapest first, best record next.
2. **Run.** Hand it the task. If it hits a limit, it cools down and the next model takes over.
3. **Verify.** A task is only a pass when your check passes: tests, a linter, `lanes check`, anything with an exit code. "Looks done" doesn't count.
4. **Record.** Every outcome is logged, including passes a human later reverts.
5. **Score.** Scores come from the log every time, so they can't drift from the evidence. Models that keep failing go on probation, then get retired.
6. **Improve.** Fix or upgrade a retired model, `route reset` it, and it earns its place again.

## Rules that make it work

- **No mistakes merged.** Every task has a verify step, and every PR goes through `lanes check` in CI. Agents can make mistakes. Mistakes can't land.
- **Perform or die.** Scores are public on `route board`. No model keeps work because of its brand.
- **Free before paid.** Local and free models take everything they can handle. Paid plans are kept for work that needs them, which is how the same plans go further.
- **Parallel without collisions.** Fan a job out to several models with `route pick --n K`, and give each one a claim, so no two edit the same files.
- **Evidence over memory.** Scores come from the log, decisions live in the brain, and handoffs are written down. No worker relies on its own chat history.
- **Play fair.** Stretch usage across providers and your own hardware, inside each provider's terms.

## Growing the compute

Start with what you have: a workstation, a laptop, a few Raspberry Pis running small local models, and your existing subscriptions. Every machine goes in `machines` and every model in `models`.

When bigger servers arrive (128 GB+ of memory for large local models), add them with `enabled: false` and a `mac` address. `route wake` brings one up when the work justifies it. Then set it to `enabled: true` and give it `"tags": ["*"]` so it can take anything. Because local runs cost nothing per task, each server you add shifts more of the work off paid plans, and `route board` shows exactly how much.

## Setting up your own brain

A brain repo needs, at minimum:

- `AGENTS.md`: the rules every worker reads first.
- A model list in Lanes' format, or a bindings file Lanes can read.
- `skills/`: step-by-step workflows that worked, so the next agent doesn't rediscover them.
- `tools/`: the scripts your agents use.
- `decisions.md`: choices already made, so no agent reopens them.
- A folder for the router's log.
- No secrets, ever. Refer to a secret by name and location only.
