# Lanes claim board

This branch is managed by `.lanes/lanes.mjs`. Don't edit it by hand.

- `claims.json`: who owns which paths right now
- `events.jsonl`: append-only log of every claim and release

Every commit here is one claim or release, and its `Lanes-Agent:` trailer says which agent made it.
