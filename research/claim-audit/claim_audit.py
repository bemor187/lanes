#!/usr/bin/env python3
"""claim-audit: check the claim-by-comment rule against a GitHub repo's history.

Reads issue/PR comments, PR file lists, PR commits and default-branch commits,
rebuilds every CLAIM / RELEASE / hand-off, and reports:

  * claim events (claim, release, hand-off, withdraw, extend, waiting)
  * contested claims: a claim on a file another agent already held (lost race)
  * missing claims: a file changed with no active claim by its author
  * trespass: a file changed while another agent held an active claim on it
  * late claims: claimed only after the first commit that touched the file
  * expiry: a claim whose Expires time had passed before its files were changed
  * unreleased claims: never released, handed off, or ended by a merge/close

Standard library only. Live mode shells out to the GitHub CLI (`gh api`), which
uses your own login; dry mode (`--snapshot`) reads a saved snapshot and needs no
network and no account. Nothing is written back to GitHub.

  python3 research/claim-audit/claim_audit.py --repo owner/name --out out/
  python3 research/claim-audit/claim_audit.py --repo owner/name --save-snapshot snap.json
  python3 research/claim-audit/claim_audit.py --snapshot snap.json --out out/
  python3 research/claim-audit/claim_audit.py --snapshot snap.json --anonymize --repo-label repo-A --out out/

--anonymize keeps only structure: repo label, agent-A/agent-B names, file-01 ids,
issue/PR numbers, event types and times. No comment text, paths, logins or names.
"""
import argparse, fnmatch, json, os, re, subprocess, sys
from collections import Counter
from datetime import datetime, timezone
EVENT_RE = re.compile(
    r"^\s*(?:[-*]\s+)?(?:\*\*)?(CLAIM|RELEASED|RELEASE|WITHDRAWN|HANDED TO PR|TAKING OVER|EXTEND|WAITING)\b(.*)$")


def ts(s):
    if not s:
        return None
    s = s.strip().replace("Z", "+00:00")
    try:
        d = datetime.fromisoformat(s)
    except ValueError:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.astimezone(timezone.utc)


def iso(d):
    return d.strftime("%Y-%m-%dT%H:%M:%SZ") if d else None


# ---------------------------------------------------------------- fetching
def gh_json(path, paginate=True):
    cmd = ["gh", "api", "-H", "Accept: application/vnd.github+json", path]
    if paginate:
        cmd[1:2] = ["api", "--paginate", "--slurp"]
    out = subprocess.run(cmd, check=True, capture_output=True, text=True).stdout
    data = json.loads(out)
    if paginate:
        flat = []
        for page in data:
            flat.extend(page if isinstance(page, list) else [page])
        return flat
    return data


def fetch(repo):
    snap = {"repo": repo, "fetched_at": iso(datetime.now(timezone.utc))}
    info = gh_json(f"repos/{repo}", paginate=False)
    snap["default_branch"] = info["default_branch"]
    snap["visibility"] = info.get("visibility")
    issues = gh_json(f"repos/{repo}/issues?state=all&per_page=100")
    snap["threads"] = [{
        "number": i["number"], "is_pr": "pull_request" in i, "state": i["state"],
        "created_at": i["created_at"], "closed_at": i.get("closed_at"),
        "body": i.get("body") or "",
    } for i in issues]
    snap["comments"] = [{
        "thread": int(c["issue_url"].rstrip("/").split("/")[-1]),
        "created_at": c["created_at"], "body": c.get("body") or "",
    } for c in gh_json(f"repos/{repo}/issues/comments?per_page=100")]
    snap["review_comments"] = [{
        "thread": int(c["pull_request_url"].rstrip("/").split("/")[-1]),
        "created_at": c["created_at"], "body": c.get("body") or "",
    } for c in gh_json(f"repos/{repo}/pulls/comments?per_page=100")]
    prs = []
    for p in gh_json(f"repos/{repo}/pulls?state=all&per_page=100"):
        n = p["number"]
        files = [f["filename"] for f in gh_json(f"repos/{repo}/pulls/{n}/files?per_page=100")]
        commits = gh_json(f"repos/{repo}/pulls/{n}/commits?per_page=100")
        prs.append({
            "number": n, "head": p["head"]["ref"], "state": p["state"],
            "created_at": p["created_at"], "merged_at": p.get("merged_at"),
            "closed_at": p.get("closed_at"), "body": p.get("body") or "",
            "files": files,
            "commits": [{"sha": c["sha"], "date": c["commit"]["author"]["date"],
                         "files": [f["filename"] for f in gh_json(f"repos/{repo}/commits/{c['sha']}", paginate=False)["files"]]}
                        for c in commits],
        })
    snap["pulls"] = prs
    try:
        b = gh_json(f"repos/{repo}/contents/events.jsonl?ref=lanes", paginate=False)
        import base64
        snap["board_events"] = base64.b64decode(b["content"]).decode().splitlines()
    except subprocess.CalledProcessError:
        snap["board_events"] = []
    commits = []
    for c in gh_json(f"repos/{repo}/commits?sha={snap['default_branch']}&per_page=100"):
        full = gh_json(f"repos/{repo}/commits/{c['sha']}", paginate=False)
        commits.append({"sha": c["sha"], "date": c["commit"]["author"]["date"],
                        "parents": len(c["parents"]), "message": c["commit"]["message"],
                        "files": [f["filename"] for f in full.get("files", [])]})
    snap["default_commits"] = commits
    return snap


# ---------------------------------------------------------------- parsing
def split_paths(text):
    text = text.strip().strip(":").strip()
    text = re.sub(r"\(.*?\)", "", text)
    parts = re.split(r"[,\s]+", text.replace("`", " "))
    return [p.strip(" .;`") for p in parts if p.strip(" .;`") and ("/" in p or "." in p or p.strip(" .;`").endswith("/"))]


def parse_comment(body):
    """Return a list of events found in one comment body."""
    events = []
    lines = body.split("\n")
    i = 0
    while i < len(lines):
        m = EVENT_RE.match(lines[i])
        if not m:
            i += 1
            continue
        kind, rest = m.group(1), m.group(2)
        ev = {"kind": kind, "paths": [], "agent": None, "branch": None, "expires": None, "pr": None}
        if kind == "CLAIM" and "agent:" in rest:
            # lanes AGENT_CLAIMS.md form: "CLAIM agent:<name> branch:<branch>" then "files:" list
            a = re.search(r"agent:(\S+)", rest)
            b = re.search(r"branch:(\S+)", rest)
            ev["agent"] = a.group(1) if a else None
            ev["branch"] = b.group(1) if b else None
            j = i + 1
            while j < len(lines) and (lines[j].strip().startswith("-") or lines[j].strip().lower().startswith("files")):
                if lines[j].strip().startswith("-"):
                    ev["paths"].append(lines[j].strip()[1:].strip().strip("`"))
                j += 1
            i = j - 1
        elif kind == "CLAIM":
            ev["paths"] = split_paths(rest)
            j = i + 1
            while j < len(lines) and j <= i + 6:
                l = lines[j].strip()
                if l.lower().startswith("agent:"):
                    ev["agent"] = l.split(":", 1)[1].strip()
                elif l.lower().startswith("expires:"):
                    ev["expires"] = l.split(":", 1)[1].strip()
                elif l.lower().startswith("branch:"):
                    ev["branch"] = l.split(":", 1)[1].strip()
                j += 1
        elif kind == "HANDED TO PR":
            p = re.search(r"#(\d+)", rest)
            ev["pr"] = int(p.group(1)) if p else None
            ev["paths"] = split_paths(rest.split(":", 1)[1] if ":" in rest else "")
        elif kind in ("RELEASE", "RELEASED", "WITHDRAWN"):
            a = re.search(r"agent:(\S+)", rest)
            ev["agent"] = a.group(1) if a else None
            ev["paths"] = split_paths(re.sub(r"agent:\S+", "", rest))
        elif kind == "WAITING":
            a = re.search(r"agent:(\S+)\s+on\s+(\S+)", rest)
            if a:
                ev["agent"], ev["paths"] = a.group(1), [a.group(2)]
        events.append(ev)
        i += 1
    return events


def norm_agent(name):
    if not name:
        return None
    n = re.sub(r"\s*\(.*?\)\s*", "", name).strip().lower()
    return re.sub(r"[\s_]+", "-", n)


def covers(claim_path, f):
    cp = claim_path.strip()
    if cp.endswith("/"):
        return f.startswith(cp)
    if any(ch in cp for ch in "*?["):
        if cp.endswith("/**"):
            return f.startswith(cp[:-3] + "/") or f == cp[:-3]
        return fnmatch.fnmatch(f, cp)
    return f == cp or f.startswith(cp + "/")


def is_shared(f, shared):
    for s in shared:
        if s.endswith("/") and f.startswith(s):
            return True
        if any(ch in s for ch in "*?[") and fnmatch.fnmatch(f, s):
            return True
        if f == s:
            return True
    return False


def branch_agent(branch):
    parts = branch.split("/")
    if parts[0] == "agent" and len(parts) >= 3:
        return parts[1].lower()
    if len(parts) >= 2 and parts[0] in ("claude", "grok", "codex", "claude-code"):
        return parts[0]
    return None


def branch_issue(branch):
    m = re.match(r"agent/[^/]+/(\d+)-", branch)
    return int(m.group(1)) if m else None


# ---------------------------------------------------------------- analysis
class Claim:
    def __init__(self, **kw):
        self.__dict__.update(kw)
        self.end = None
        self.end_reason = None
        self.contested_by = None


def board_claims(snap):
    """Claims recorded on a Lanes claim-board branch (events.jsonl), if the snapshot has one."""
    res = []
    for line in snap.get("board_events", []):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        res.append(e)
    return res


def analyse(snap, shared=(), since=None):
    since_d = ts(since) if since else None
    out = []
    comments = sorted(snap["comments"] + snap.get("review_comments", []), key=lambda c: c["created_at"])
    pulls = {p["number"]: p for p in snap["pulls"]}

    # thread -> linked PRs (via "HANDED TO PR #N", branch issue number, or the thread being the PR)
    links = {}
    raw = []
    for c in comments:
        for ev in parse_comment(c["body"]):
            raw.append((ts(c["created_at"]), c["thread"], ev))
            if ev["kind"] == "HANDED TO PR" and ev["pr"]:
                links.setdefault(c["thread"], set()).add(ev["pr"])
    for p in snap["pulls"]:
        iss = branch_issue(p["head"])
        if iss:
            links.setdefault(iss, set()).add(p["number"])
        links.setdefault(p["number"], set()).add(p["number"])

    claims = []
    for t, thread, ev in raw:
        if since_d and t < since_d:
            continue
        rec = {"event": ev["kind"].lower().replace(" ", "_"), "at": iso(t), "thread": thread}
        if ev["paths"]:
            rec["paths"] = ev["paths"]
        if ev["agent"]:
            rec["agent"] = norm_agent(ev["agent"])
        if ev["pr"]:
            rec["pr"] = ev["pr"]
        out.append(rec)
        if ev["kind"] == "CLAIM":
            claims.append(Claim(at=t, thread=thread, agent=norm_agent(ev["agent"]), branch=ev["branch"],
                                paths=ev["paths"], expires=ts(ev["expires"]) if ev["expires"] else None))
        elif ev["kind"] in ("RELEASE", "RELEASED", "WITHDRAWN", "HANDED TO PR"):
            for cl in claims:
                if cl.thread != thread or cl.end is not None or cl.at > t:
                    continue
                if ev["paths"] and not any(covers(p, q) or covers(q, p) for p in ev["paths"] for q in cl.paths):
                    continue
                if ev["kind"] in ("RELEASE",) and ev["agent"] and cl.agent and norm_agent(ev["agent"]) != cl.agent:
                    continue
                cl.end = t
                cl.end_reason = {"RELEASE": "released", "RELEASED": "released", "WITHDRAWN": "withdrawn",
                                 "HANDED TO PR": f"handed to PR #{ev['pr']}"}[ev["kind"]]
                if ev["kind"] == "HANDED TO PR" and ev["pr"] in pulls:
                    p = pulls[ev["pr"]]
                    # the PR holds its files until it is merged or closed; if still open, hold until the snapshot
                    cl.pr_end = ts(p.get("merged_at") or p.get("closed_at")) or ts(snap.get("fetched_at")) or datetime.now(timezone.utc)
                    cl.pr = ev["pr"]
    # a PR's files are held by its author until merge/close: extend hand-off to PR end
    for cl in claims:
        if getattr(cl, "pr_end", None):
            cl.hold_until = cl.pr_end
        else:
            cl.hold_until = cl.end

    def active(cl, t):
        if t < cl.at:
            return False
        return cl.hold_until is None or t <= cl.hold_until

    # contested claims: later claim overlaps an earlier active claim by a different agent
    for idx, cl in enumerate(claims):
        for prev in claims[:idx]:
            if prev.agent != cl.agent and active(prev, cl.at) and any(
                    covers(a, b) or covers(b, a) for a in prev.paths for b in cl.paths):
                cl.contested_by = prev
                out.append({"event": "contested_claim", "at": iso(cl.at), "thread": cl.thread,
                            "agent": cl.agent, "holder": prev.agent, "paths": cl.paths})

    # board claims (Lanes claim board on the `lanes` branch), matched to PRs by branch <agent>/<id>
    board = []
    bev = board_claims(snap)
    for e in bev:
        t = ts(e.get("ts"))
        if e.get("type") == "claim":
            board.append({"id": e.get("id"), "agent": norm_agent(e.get("agent")), "paths": e.get("paths", []),
                          "at": t, "end": None, "denied": False})
            out.append({"event": "board_claim", "at": iso(t), "agent": norm_agent(e.get("agent")),
                        "board_id": e.get("id"), "paths": e.get("paths", [])})
        elif e.get("type") == "denied":
            out.append({"event": "board_denied", "at": iso(t), "agent": norm_agent(e.get("agent")),
                        "board_id": e.get("id"), "paths": e.get("paths", [])})
        elif e.get("type") == "release":
            ids = e.get("ids") or [e.get("id")]
            for b in board:
                if b["id"] in ids and b["end"] is None and b["agent"] == norm_agent(e.get("agent")):
                    b["end"] = t
            out.append({"event": "board_release", "at": iso(t), "agent": norm_agent(e.get("agent")), "ids": ids})

    # map PRs to agents
    def pr_agent(p):
        a = branch_agent(p["head"])
        if a:
            return a
        for th, prs in links.items():
            if p["number"] in prs:
                for cl in claims:
                    if cl.thread == th and cl.agent:
                        return cl.agent
        return None

    def pr_claims(p):
        threads = {th for th, prs in links.items() if p["number"] in prs}
        return [cl for cl in claims if cl.thread in threads]

    findings = []
    in_pr = set()
    for p in snap["pulls"]:
        for c in p["commits"]:
            in_pr.add(c["sha"])

    for p in snap["pulls"]:
        agent = pr_agent(p)
        cls = pr_claims(p)
        for c in sorted(p["commits"], key=lambda c: c["date"]):
            ct = ts(c["date"])
            if since_d and ct < since_d:
                continue
            for f in c["files"]:
                if is_shared(f, shared):
                    continue
                check_file(out, findings, "pr", p["number"], agent, f, ct, cls, claims, active)

    # default-branch commits that are not part of any PR (direct pushes)
    for c in snap["default_commits"]:
        if c["sha"] in in_pr or c["parents"] == 0 or c["parents"] > 1:
            continue
        m = re.search(r"\(#(\d+)\)\s*$", c["message"].split("\n")[0])
        if m and int(m.group(1)) in pulls:
            continue  # squash merge of a PR
        ct = ts(c["date"])
        if since_d and ct < since_d:
            continue
        msg = c["message"]
        am = re.search(r"\((claude-code|claude|grok|codex|grokbot[^)]*)\)\s*$", msg.strip(), re.I)
        agent = am.group(1).lower() if am else None
        out.append({"event": "direct_push", "at": iso(ct), "sha": c["sha"][:7], "agent": agent,
                    "n_files": len(c["files"])})
        for f in c["files"]:
            if is_shared(f, shared):
                continue
            check_file(out, findings, "direct_push", c["sha"][:7], agent, f, ct, [], claims, active)

    # one record per (unit, file): the earliest commit in that unit that touched the file
    first = {}
    for rec in findings:
        k = (rec["unit"], rec["id"], rec["file"])
        if k not in first or rec["at"] < first[k]["at"]:
            first[k] = rec
    keep = set(id(v) for v in first.values())
    out = [e for e in out if "unit" not in e or id(e) in keep]
    findings = [v for v in first.values()]

    # board check: for repos with a Lanes board, was each PR file covered by a board claim of its branch?
    board_results = Counter()
    if board:
        for p in snap["pulls"]:
            parts = p["head"].split("/")
            bid = parts[1] if len(parts) >= 2 else None
            bagent = branch_agent(p["head"])
            for c in p["commits"]:
                ct = ts(c["date"])
                for f in c["files"]:
                    if is_shared(f, shared):
                        board_results["shared_exempt"] += 1
                        continue
                    mine = [b for b in board if b["id"] == bid and b["at"] <= ct and (b["end"] is None or ct <= b["end"])
                            and any(covers(x, f) for x in b["paths"])]
                    later = [b for b in board if b["id"] == bid and any(covers(x, f) for x in b["paths"])]
                    others = [b for b in board if b["id"] != bid and b["at"] <= ct and (b["end"] is None or ct <= b["end"])
                              and any(covers(x, f) for x in b["paths"])]
                    if mine:
                        st = "board_claimed"
                    elif others:
                        st = "board_trespass"
                    elif later:
                        st = "board_late_or_released"
                    else:
                        st = "board_missing_claim"
                    board_results[(p["number"], f)] = st
        per = Counter(v for k, v in board_results.items() if isinstance(k, tuple))
        board_summary = {"board_events": len(bev), "file_results_per_pr": dict(sorted(per.items())),
                         "shared_file_changes_exempt": board_results.get("shared_exempt", 0)}
    else:
        board_summary = None

    # parallel-PR overlaps: the same file changed by two different PRs whose open windows overlap.
    # On a shared log file this is allowed (each PR adds its own entry); elsewhere it is the
    # double-edit the claim rule is meant to prevent, even when one agent wrote both PRs.
    pr_files = {}
    for p in snap["pulls"]:
        if since_d and ts(p.get("merged_at") or p.get("closed_at") or snap.get("fetched_at")) < since_d:
            continue
        for f in p["files"]:
            pr_files.setdefault(f, []).append(p)
    overlaps = 0
    for f, ps in pr_files.items():
        for i, a in enumerate(ps):
            for b in ps[i + 1:]:
                a0, b0 = ts(a["created_at"]), ts(b["created_at"])
                a1 = ts(a.get("merged_at") or a.get("closed_at"))
                b1 = ts(b.get("merged_at") or b.get("closed_at"))
                if (a1 is None or a1 >= b0) and (b1 is None or b1 >= a0):
                    overlaps += 1
                    out.append({"event": "parallel_pr_overlap", "file": f, "shared": is_shared(f, shared),
                                "prs": sorted([a["number"], b["number"]])})

    # unreleased claims
    now = ts(snap.get("fetched_at")) or datetime.now(timezone.utc)
    for cl in claims:
        if cl.end is None:
            linked_done = False
            for pr in links.get(cl.thread, set()):
                p = pulls.get(pr)
                if p and (p.get("merged_at") or p.get("closed_at")):
                    linked_done = True
            if not linked_done:
                out.append({"event": "open_claim", "at": iso(cl.at), "thread": cl.thread, "agent": cl.agent,
                            "paths": cl.paths})
        elif cl.end_reason:
            pass

    summary = summarize(snap, claims, out, findings)
    if board_summary:
        summary["lanes_board"] = board_summary
    return out, summary


def check_file(out, findings, unit_kind, unit, agent, f, ct, own_claims, all_claims, active):
    mine = [cl for cl in own_claims if any(covers(p, f) for p in cl.paths)]
    if not mine and agent:
        mine = [cl for cl in all_claims if cl.agent == agent and any(covers(p, f) for p in cl.paths)]
    held_by_other = [cl for cl in all_claims if active(cl, ct) and cl.agent != agent and (agent is not None or True)
                     and any(covers(p, f) for p in cl.paths) and cl not in mine]
    rec = {"unit": unit_kind, "id": unit, "file": f, "agent": agent, "at": iso(ct)}
    before = [cl for cl in mine if cl.at <= ct]
    if before:
        live = [cl for cl in before if active(cl, ct) or (cl.end and cl.end >= ct)]
        if live:
            status = "claimed"
            exp = [cl for cl in live if cl.expires and cl.expires < ct]
            if exp and len(exp) == len(live):
                status = "claim_expired"
        else:
            status = "claim_ended_before_edit"
    elif mine:
        status = "late_claim"
    else:
        status = "missing_claim"
    if held_by_other and status != "claimed":
        status = "trespass"
    rec["event"] = status
    if status == "late_claim":
        rec["claimed_at"] = iso(min(cl.at for cl in mine))
    out.append(rec)
    findings.append(rec)


def summarize(snap, claims, out, findings):
    ev = Counter(e["event"] for e in out)
    files = Counter(f["event"] for f in findings)
    agents = sorted({cl.agent for cl in claims if cl.agent})
    checked = len(findings)
    breaks = sum(v for k, v in files.items() if k != "claimed")
    return {
        "repo": snap.get("repo"),
        "fetched_at": snap.get("fetched_at"),
        "threads": len(snap["threads"]),
        "comments_scanned": len(snap["comments"]) + len(snap.get("review_comments", [])),
        "pulls": len(snap["pulls"]),
        "claim_events": {k: v for k, v in sorted(ev.items()) if k in (
            "claim", "released", "release", "handed_to_pr", "withdrawn", "taking_over", "extend", "waiting",
            "contested_claim", "open_claim", "direct_push")},
        "claims": len(claims),
        "agents_named_in_claims": len(agents),
        "file_changes_checked": checked,
        "file_change_results": dict(sorted(files.items())),
        "rule_breaks": breaks,
        "rule_break_rate": round(breaks / checked, 3) if checked else None,
    }


# ---------------------------------------------------------------- anonymize
class Anon:
    def __init__(self, label):
        self.label = label
        self.agents, self.files = {}, {}

    def agent(self, a):
        if a is None:
            return None
        if a not in self.agents:
            self.agents[a] = f"agent-{chr(ord('A') + len(self.agents))}"
        return self.agents[a]

    def file(self, f):
        if f not in self.files:
            self.files[f] = f"file-{len(self.files) + 1:02d}"
        return self.files[f]

    def rec(self, r):
        o = {}
        for k, v in r.items():
            if k in ("agent", "holder"):
                o[k] = self.agent(v)
            elif k == "paths":
                o["n_paths"] = len(v)
                o["files"] = [self.file(p) for p in v]
            elif k == "file":
                o[k] = self.file(v)
            elif k == "sha":
                continue
            elif k == "id" and r.get("unit") == "direct_push":
                o[k] = "direct-push"
            else:
                o[k] = v
        return o


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--repo", help="owner/name to fetch with the gh CLI (live mode)")
    ap.add_argument("--snapshot", help="read a saved snapshot instead of calling GitHub (dry mode)")
    ap.add_argument("--save-snapshot", help="save the fetched snapshot here (keep private snapshots private)")
    ap.add_argument("--out", default="claim-audit-out", help="output folder")
    ap.add_argument("--shared", action="append", default=[], help="shared log file that is never claimed (repeatable)")
    ap.add_argument("--since", help="ignore comments and commits before this ISO time")
    ap.add_argument("--anonymize", action="store_true", help="write only structure: no paths, text or names")
    ap.add_argument("--repo-label", help="name to use for the repo in anonymized output")
    a = ap.parse_args()

    if a.snapshot:
        snap = json.load(open(a.snapshot))
    elif a.repo:
        snap = fetch(a.repo)
    else:
        ap.error("give --repo or --snapshot")
    if a.save_snapshot:
        json.dump(snap, open(a.save_snapshot, "w"), indent=1)

    events, summary = analyse(snap, shared=set(a.shared), since=a.since)
    if a.since:
        summary["since"] = a.since
    summary["shared_files_exempt"] = len(a.shared)
    os.makedirs(a.out, exist_ok=True)
    if a.anonymize:
        an = Anon(a.repo_label or "repo")
        events = [an.rec(e) for e in events]
        summary["repo"] = a.repo_label or "repo"
        summary["anonymized"] = True
    label = summary["repo"].replace("/", "__")
    with open(os.path.join(a.out, f"{label}.events.jsonl"), "w") as fh:
        for e in events:
            fh.write(json.dumps(e) + "\n")
    json.dump(summary, open(os.path.join(a.out, f"{label}.summary.json"), "w"), indent=2)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
