#!/bin/sh
# Runs the files listed in remaining.txt five at a time, one log per batch.
cd "$(dirname "$0")/.."
i=0
xargs -n 5 < .test-logs/remaining.txt | while read -r files; do
  i=$((i+1))
  npx vitest run $files > .test-logs/batch-$i.log 2>&1
  echo "EXIT $?" >> .test-logs/batch-$i.log
done
echo ALL-DONE > .test-logs/batches-done
