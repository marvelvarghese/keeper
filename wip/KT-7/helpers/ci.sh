#!/bin/bash
# ci.sh KEY "message": commit with trailers
git add -A && git commit -q -m "$2" -m "Orun-Task: $1
Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>" && git log --oneline -1
