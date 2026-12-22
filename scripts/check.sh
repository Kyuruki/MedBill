#!/bin/bash
# Fast checks that must pass before a PR: lint, vitest, production build, pytest.
# Works from a fresh clone on Ubuntu (installs missing deps) and from any folder.
# Left to CI: Playwright + axe (about 45 s). Run those with `npm run test:e2e`.
set -u
cd "$(dirname "${BASH_SOURCE[0]}")/../buildguard" || exit 1

logs=$(mktemp -d) || exit 1
trap 'rm -rf "$logs"' EXIT

# Reinstall only when missing or older than the lockfile / pins.
if [ ! -e node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  npm ci || { echo "FAILED: npm ci"; exit 1; }
fi
if [ ! -e .venv/.deps-ok ] || [ requirements-dev.txt -nt .venv/.deps-ok ]; then
  { python3 -m venv .venv && .venv/bin/pip install -q -r requirements-dev.txt && touch .venv/.deps-ok; } ||
    { echo "FAILED: Python dependencies"; exit 1; }
fi

names=(lint test build backend)
npm run lint >"$logs/lint" 2>&1 & pids=($!)
npm test >"$logs/test" 2>&1 & pids+=($!)
npm run build >"$logs/build" 2>&1 & pids+=($!)
.venv/bin/python -m pytest -q -ra >"$logs/backend" 2>&1 & pids+=($!)

failed=()
for i in "${!names[@]}"; do
  wait "${pids[$i]}" || failed+=("${names[$i]}")
done

for name in "${failed[@]}"; do
  echo "===== $name ====="
  tail -n 60 "$logs/$name"
done
command -v tesseract >/dev/null || echo "NOTE: tesseract is not installed, so the real-OCR tests were skipped here. CI runs them."

if [ ${#failed[@]} -gt 0 ]; then
  echo "FAILED: ${failed[*]}"
  exit 1
fi
echo "PASSED: ${names[*]}"
