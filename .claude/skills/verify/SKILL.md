---
name: verify
description: Check a MedBill change by really using the app, not just running tests. Use after changing the UI, the /api proxy or backend.py, and before calling a change done or opening a PR.
---

# Verify a MedBill change

Use made-up bills only. Never use a real bill, even a redacted one.

1. From the repo root, run `bash scripts/check.sh`. It installs what's missing.
2. From `buildguard/`, drive the built app at desktop and phone size:
   ```bash
   npm run build && node ../.claude/skills/verify/drive.mjs test-results/verify
   ```
   On a fresh machine, run `npx playwright install --with-deps chromium` first.
   It types in a bad code, corrects it, uploads a bill, drafts a letter, and takes the server down.
3. Open every screenshot in `test-results/verify/` and look for clipped text, overlaps, wrong numbers and unreadable messages. The sticky header showing mid-page is normal in full-page screenshots.
4. Go through the part you changed as well. If the script doesn't reach it, extend the script. Include one thing that should fail, and check that it fails with a message a patient would understand.
5. For UI changes, also run `npm run test:e2e` (about 45 s).

## What this can't show

- **Proxy (`api/`, `lib/`):** mocked here and covered by vitest. It first runs for real on the PR's Vercel preview.
- **OCR:** needs the `tesseract` binary. If check.sh says those tests were skipped, wait for CI before calling an OCR change done.
- **Backend on Modal:** only a deploy proves it, and deploying needs Karol's go-ahead. Letters on the live site cost money and are limited to 5 an hour.

## Report

Say what you did and saw, show the screenshots of what changed, and name what you couldn't verify.
