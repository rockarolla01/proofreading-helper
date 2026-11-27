#!/usr/bin/env bash
# Phase 0 spike: run the PDF benchmark repeatedly; when the first render stalls, sample CPU time of the
# Electron processes twice (5 s apart) to see whether the stuck pdf.js worker is busy or idle.
#   bash tests/stall-probe.sh "<pdf>" [extra electron args...]
export PATH="/c/Program Files/nodejs:$PATH"
cd "$(dirname "$0")/.."
PDF=$1; shift
for i in $(seq 1 20); do
  LOG=$(mktemp)
  npx electron . --page=pdf --bench --transport=ipc "--pdf=$PDF" "$@" >"$LOG" 2>&1 &
  for t in $(seq 1 16); do sleep 0.5; grep -q "BENCH_RESULT\|still rendering" "$LOG" && break; done
  sleep 1
  if grep -q "still rendering" "$LOG" && ! grep -q BENCH_RESULT "$LOG"; then
    grep -m1 "still rendering" "$LOG" | grep -o "visibility: [a-z]*; focus: [a-z]*"
    echo "run$i STALL ($*) — CPU seconds per electron process, 5 s apart:"
    for s in 1 2; do
      powershell -NoProfile -Command "Get-Process electron -ErrorAction SilentlyContinue | Sort-Object Id | ForEach-Object { '{0,7} {1,9:N2}s {2,6:N0}MB' -f \$_.Id, \$_.CPU, (\$_.WorkingSet64/1MB) }" | sed "s/^/  sample$s /"
      [ $s = 1 ] && sleep 5
    done
    powershell -NoProfile -Command "Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force"
    rm -f "$LOG"; exit 0
  fi
  wait
  echo "run$i ok"
  rm -f "$LOG"
done
echo "no stall in 20 runs ($*)"
