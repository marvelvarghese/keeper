#!/bin/bash
# t.sh <suite>... : run test suites at most 3 at a time, print failures and totals
one() { s=$1; d=tests/$s; [ "$s" = sdk ] && d=packages/sdk
  if [ "$s" = sdk ]; then out=$(cd $d && pnpm test 2>&1); else out=$(cd $d && pnpm test --maxWorkers=4 2>&1); fi; printf '== %s\n%s\n' "$s" "$(echo "$out" | grep -E "●.*›|FAIL|^Tests|^Test Suites|error TS|TS[0-9]+:|Tests  |Test Files|× |✗" | sort -u | head -40)"; }
export -f one; printf '%s\n' "$@" | xargs -P 2 -I{} bash -c 'one {}'
