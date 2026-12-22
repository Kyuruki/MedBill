#!/bin/bash
# Stop hook: Claude can't finish while scripts/check.sh fails.
# Exit 0 lets Claude stop. Exit 2 sends it back with stderr as the reason.
# (Exit 1 would count as a broken hook and let it stop.)
input=$(cat)
cd "$CLAUDE_PROJECT_DIR" || exit 2
state=$(git rev-parse --absolute-git-dir) || exit 2
tries="$state/agent-check-tries"   # ponytail: shared by parallel sessions in one checkout; key by session_id if that bites

# A new turn starts the count again.
grep -Eq '"stop_hook_active": *true' <<<"$input" || rm -f "$tries"

# Skip when nothing that affects the checks changed since they last passed. Docs don't count.
paths=(buildguard scripts)
fingerprint=$(
  {
    git ls-tree -r HEAD -- "${paths[@]}" | grep -v '\.md$'
    git diff --binary HEAD -- "${paths[@]}" ':!*.md'
    git ls-files -z --others --exclude-standard -- "${paths[@]}" ':!*.md' | xargs -0r sha256sum
  } 2>/dev/null | sha256sum
)
[ "$fingerprint" = "$(cat "$state/agent-check-passed" 2>/dev/null)" ] && exit 0

log=$(mktemp) || exit 2
trap 'rm -f "$log"' EXIT
if bash scripts/check.sh >"$log" 2>&1 </dev/null; then
  echo "$fingerprint" >"$state/agent-check-passed"
  rm -f "$tries"
  exit 0
fi

echo try >>"$tries"
if [ "$(wc -l <"$tries")" -gt 3 ]; then
  rm -f "$tries"
  echo '{"systemMessage": "scripts/check.sh is STILL FAILING after three tries, so Claude was allowed to stop. Do not merge this as is."}'
  exit 0
fi

echo "Checks failed"   # keep: with empty stdout, "no such file" in stderr is read as a missing hook script
{
  echo "scripts/check.sh failed:"
  tail -n 80 "$log" | tail -c 8000
  echo "Fix the cause. If a check itself is wrong or you can't reach something, say what is blocking you instead of working around it."
} >&2
exit 2
