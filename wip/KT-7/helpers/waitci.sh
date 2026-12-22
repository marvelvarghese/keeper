#!/bin/bash
# waitci.sh <pr>: wait until every check of the PR's current head has finished
for i in $(seq 1 90); do
  out=$(gh pr checks "$1" 2>&1); n=$(echo "$out" | grep -c $'\t'); p=$(echo "$out" | awk -F'\t' '$2=="pending"' | wc -l)
  if [ "$n" -ge 3 ] && [ "$p" -eq 0 ]; then break; fi
  sleep 30
done
echo "head $(gh pr view "$1" --json headRefOid,mergeStateStatus -q '.headRefOid+" "+.mergeStateStatus')"
echo "$out" | awk -F'\t' '{print $2}' | sort | uniq -c
echo "$out" | awk -F'\t' '$2=="fail"{print $1,$4}'
