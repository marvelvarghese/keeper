#!/bin/bash
# j.sh <suite> <pattern>: one test file, failures and totals
(cd tests/$1 && node --experimental-vm-modules node_modules/jest/bin/jest.js $2 2>&1 | grep -E "✕|●|^Tests|error|rror:|Expected|Received|\.ts:[0-9]" | head -${N:-40})
