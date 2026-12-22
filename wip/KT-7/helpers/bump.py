"""bump.py KEY old_migration new_number stamp: resolve redeploy markers and the manifest against main,
and renumber our migration (files that name it included)."""
import re, subprocess, hashlib, sys, glob
key, old, num, stamp = sys.argv[1:5]
new = num + old[3:]
B = re.compile(r"<<<<<<< HEAD\n(.*?)=======\n(.*?)>>>>>>> origin/main\n", re.S)
for p in glob.glob("apps/*/component.yaml"):
    s = open(p).read()
    if "<<<<<<<" in s:
        s = B.sub(f"# orun: redeploy {key} {stamp}\n", s)
        assert "<<<<<<<" not in s
        open(p, "w").write(s)
d = "packages/db/src/migrations/"
subprocess.check_call(["git", "mv", d + old, d + new])
p = d + new + "/up.sql"
sql = open(p).read().replace(old, new)
open(p, "w").write(sql)
h = hashlib.sha256(sql.encode()).hexdigest()
m = "packages/db/src/manifest.ts"
t = open(m).read()
t = B.sub(lambda x: x.group(2) + "    },\n    {\n" + x.group(1), t)
E = re.compile(r"    \{\n      id: \"(\w+)\".*?\n    \},\n", re.S)
e = next(x for x in E.finditer(t) if x.group(1) == old)
body = re.sub(r'"[0-9a-f]{64}"', f'"{h}"', e.group(0).replace(old, new))
t = t[: e.start()] + t[e.end():]
assert t.endswith("  ],\n};\n")
t = t[: -len("  ],\n};\n")] + body + "  ],\n};\n"
assert "<<<<<<<" not in t
open(m, "w").write(t)
for f in subprocess.run(["git", "grep", "-l", old, "--", "specs", "docs", "apps", "tests", "packages"], capture_output=True, text=True).stdout.split():
    s = open(f).read()
    open(f, "w").write(s.replace(old, new))
    print("renamed in", f)
print([x.group(1) for x in E.finditer(t)][-4:])
