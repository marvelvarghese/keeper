#!/bin/bash
# tc.sh <tasks> <pkg>... : names without a scope get @saas/; says so when nothing matched
t=$1; shift; f=(); for x in "$@"; do case $x in @*|\**) ;; *) x="@saas/$x";; esac; f+=(--filter="$x"); done
pnpm exec turbo run $t "${f[@]}" --continue --concurrency=5 --output-logs=errors-only 2>&1 | grep -E "error|✖|ERROR|Failed|Tasks|TS[0-9]|No package" | tail -${L:-40}
