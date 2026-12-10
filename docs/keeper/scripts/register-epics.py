#!/usr/bin/env python3
"""Register Keeper's roadmap epics in Orunbase from specs/epics/*/epic.yaml.

Idempotent: an existing epic slug is adopted, an existing milestone name is
reused, an existing task key is skipped. Run from the repository root with
ORUN_BACKEND_URL, ORUN_WORKSPACE and ORUN_NO_TUI set. Usage:
  register-epics.py <epic-slug> [<epic-slug> ...]
"""
import json
import re
import subprocess
import sys


def run(args):
    r = subprocess.run(args, capture_output=True, text=True)
    return r.returncode, r.stdout, r.stderr


def parse_epic(path):
    text = open(path).read()
    title = re.search(r'^\s+title:\s*"?(.*?)"?\s*$', text, re.M).group(1)
    summary = re.search(r'^\s+summary:\s*"?(.*?)"?\s*$', text, re.M)
    summary = summary.group(1) if summary else title
    key = re.search(r'^\s+key:\s*(\S+)', text, re.M).group(1)
    milestones, cur, in_ec = [], None, False
    for line in text.splitlines():
        m = re.match(r'^\s+- name:\s*"?(.*?)"?\s*$', line)
        if m:
            cur = {"name": m.group(1), "ec": [], "tasks": []}
            milestones.append(cur)
            in_ec = False
            continue
        if cur is None:
            continue
        if re.match(r'^\s+exitCriteria:', line):
            in_ec = True
            continue
        t = re.match(r'^\s+tasks:\s*\[(.*)\]', line)
        if t:
            cur["tasks"] = [x.strip() for x in t.group(1).split(",") if x.strip()]
            in_ec = False
            continue
        if in_ec:
            e = re.match(r'^\s+-\s*"?(.*?)"?\s*$', line)
            if e:
                cur["ec"].append(e.group(1))
    return title, summary, key, milestones


def contract_goal(key):
    try:
        text = open(f"tasks/{key}.TaskContract.yaml").read()
    except FileNotFoundError:
        return None
    m = re.search(r'^\s+goal:\s*"?(.*?)"?\s*$', text, re.M)
    return m.group(1) if m else None


def main(slugs):
    for slug in slugs:
        title, summary, code, milestones = parse_epic(f"specs/epics/{slug}/epic.yaml")
        rc, out, err = run(["orun", "task", "epic", "create", "--slug", slug, "--name", title,
                            "--owner", "me", "--description", summary[:900], "--json"])
        if rc != 0:
            print("EPIC FAIL", slug, err.strip()[:300]); continue
        epic = json.loads(out)["epic"]
        print(f"epic {slug} {epic['key']} {epic['id']} existed={json.loads(out).get('existed')}")
        rc, out, _ = run(["orun", "task", "epic", "show", slug, "--json"])
        existing = {}
        try:
            data = json.loads(out)
            for ph in data.get("milestones") or data.get("phases") or []:
                existing[ph.get("name")] = ph.get("id")
        except Exception:
            pass
        prev = None
        for ms in milestones:
            mid = existing.get(ms["name"])
            if not mid:
                args = ["orun", "task", "milestone", "create", "--epic", slug, "--name", ms["name"], "--json"]
                for c in ms["ec"]:
                    args += ["--exit-criteria", c]
                if prev:
                    args += ["--after", prev]
                rc, out, err = run(args)
                if rc != 0:
                    print("  MILESTONE FAIL", ms["name"], err.strip()[:300]); break
                j = json.loads(out); mid = j.get("milestone", j)["id"]
            prev = mid
            print(f"  {ms['name']} {mid}")
            for key in ms["tasks"]:
                rc, out, _ = run(["orun", "task", "show", key])
                if rc == 0 and key in out:
                    print(f"    {key} exists"); continue
                goal = contract_goal(key) or ms["name"]
                rc, out, err = run(["orun", "task", "create", "--prefix", code, "--adopt", key,
                                    "--milestone", mid, "--title", f"{key}: {goal[:90]}",
                                    "--brief", goal, "--contract", f"tasks/{key}.TaskContract.yaml"])
                line = (out.strip().splitlines() or [""])[0]
                print(f"    {key} -> {line[:110]}" if rc == 0 else f"    {key} FAIL {err.strip()[:200]}")


if __name__ == "__main__":
    main(sys.argv[1:])
