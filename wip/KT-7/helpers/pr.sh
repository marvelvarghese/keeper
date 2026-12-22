#!/bin/bash
# pr.sh KEY "title" bodyfile [base]
{ cat "$3"; printf '\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n\n<!-- orun:manifest {"version":1,"task":"%s","epic":"keeper-teams"} -->\n' "$1"; } > "$3.full"
git push -q -u origin HEAD && gh pr create --base "${4:-main}" --title "$2" --body-file "$3.full"
