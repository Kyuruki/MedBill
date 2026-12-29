# MedBill Analyzer

Anonymous medical bill checker, live at https://medbill.kyuruki.cc. OCR reads a bill, each code is compared with CMS Medicare rates, and Claude can draft a letter asking the provider for a review. The app is in `buildguard/` (React on Vercel, `/api` proxy, `backend.py` on Modal, Neon Postgres).

`SECURITY.md` has the endpoint contract, rate limits, trust boundaries and data handling. Read it before touching `api/`, `lib/` or an endpoint, and update it in the same change. Background and decisions: `Projects/BillGuard.md` in Karol's Obsidian vault.

## Commands

- `bash scripts/check.sh` (repo root): lint, vitest, build and pytest. It installs what's missing. A Stop hook runs it whenever code changed, if the session was started at the repo root.
- `npm run test:e2e` (from `buildguard/`): Playwright and axe, about 45 s. CI runs it on every PR.
- `/verify`: use the built app the way a person would.

`/api/*` runs only on Vercel, so locally it is mocked. Runtime pins in `requirements-dev.txt` mirror the Modal image in `backend.py`; bump them together so the tests exercise what ships.

## Ask Karol first

- Merging to `main`, because it deploys the site.
- `modal deploy backend.py`, because it goes live at once.
- Changing a secret, or adding a paid or hosted service.
- Any change to the data in `fee_schedule` or `clfs_fee_schedule`. They are populated and live. `load_fees.py` and `load_clfs.py` truncate them, so never run those; they are kept to show where the data came from. To correct rates, use `fix_fee_schedule_rates.py`: it only updates rows and is a dry run unless given `--apply`. Schema changes are additive only.

`rate_limit` is the only table the app writes to. It holds hashed IPs and no bill data, so clearing it is safe.

## Product decisions

- **No accounts.** The app is anonymous.
- **Nothing from a bill is stored or echoed back.** The image, the OCR text and any raw line stay in memory and never reach disk, the database, logs or a response, because they are health data. This is also why the UI shows our own code-type labels and not the bill's descriptions. CPT descriptions are AMA-licensed, so don't add those either.
- **Framing: show the multiple, never "overcharged" or a total overcharge.** Commercial prices average about 2 to 2.5 times Medicare, so "above Medicare" is true of nearly every charge and tells people nothing. Bands: under 2× Near, 2 to 5× Above, 5× and up Far above.
- **Letters argue only verified charges at 2× or more.** `LETTER_MIN_MULTIPLE` is in both `backend.py` and `Analyzer.jsx`; keep them equal. Letters are in the patient's first person, never say "fraud" or "illegal", and never claim to come from a representative.
- **A code we can't confirm is Unverified.** The app never claims anything about it.
- **Dental isn't supported.** Dental codes (`D####`) don't match the code pattern and there is no CMS rate for them, so don't mention dental in the copy.
- **Extraction and rates use no AI.** Only the letter does, and the server looks the rates up again before writing it.

## Traps

- **Money and code parsing** (`CODE_PATTERN`, `MONEY_PATTERN`, `is_credit`, `NON_ITEM_LINE`, `ZIP_AFTER_STATE`): each odd-looking part fixes a real misread, such as $12,345 read as $345, a credit read as a charge, or a ZIP read as a billing code. Read the comments before simplifying.
- **Units:** `medicare_rate` is per unit. OCR'd lines count as 1 unit, and a spotted quantity is only offered to the user, never applied, because layouts vary too much to trust.
- **`professional_only` codes** price only the interpretation, so they use the lab schedule or come back Unverified.
- **Rates run about 1.7% high**, because they average the 109 Medicare localities. Don't call them "the national rate" without saying so.
- **OCR uses `--psm 4`.** The default mode dropped narrow quantity columns.
- **Tesseract runs over stdin/stdout, not `pytesseract`,** which writes the bill to temp files and breaks the privacy promise.
- **Upload contract:** browser to proxy is multipart field `file`; proxy to Modal is the raw bytes. Vercel rejects bodies over 4.5 MB with a plain-text 413 before our code runs, which `readError()` in `Analyzer.jsx` handles.
- **`DATABASE_URL` must be set in Vercel.** Without it the rate limiter silently falls back to per-instance counters, which limit nothing. Check it first if limits look wrong.
- **Time limits nest:** connecting to the database (15 s) and two Claude attempts (45 s each) fit in Modal's 110 s, which fits in the proxy's 115 s (`PROXY_TIMEOUT_MS`), which fits in Vercel's 120 s (`maxDuration`), so people get our message instead of a platform error. The page itself gives up at 150 s, plus time to upload the file (`GIVE_UP_AFTER_MS` in `Analyzer.jsx`), in case the connection was lost without a word. Modal itself cuts web requests at 150 s. Change them together.
- **Waking the backend:** opening `/analyze` calls `/api/warm`, at most once every 2 minutes for the whole site, and not at all when the shared counter is down. It only helps because `analyze` stays up 5 minutes when idle (`ANALYZE_IDLE_S`). Longer costs more.
- **Home is not lazy-loaded**, and its fonts are preloaded. Changing either makes the page jump on load.
- **`UploadPanel` limits its transition to colours.** Tailwind's `transition-colors` also fades the keyboard focus ring in.
- **Page metadata** comes from `PAGE_META` in `content.js` through `Seo.jsx`. Update `lastmod` in `sitemap.xml` when content changes.

## Deploying the backend

Deploy the backend before merging a frontend that calls a new endpoint. The secrets `neon-db`, `anthropic-secret` and `proxy-auth` must exist in Modal, and `PROXY_SHARED_SECRET` must match the one in Vercel.

Modal is installed on the Windows side. From WSL it crashes on its own output unless UTF-8 is forwarded:

```bash
cd buildguard
MODAL=/mnt/c/Users/karol/AppData/Local/Python/pythoncore-3.14-64/Scripts/modal.exe
WSLENV=PYTHONIOENCODING/w:PYTHONUTF8/w PYTHONIOENCODING=utf-8 PYTHONUTF8=1 "$MODAL" deploy backend.py
```

## Rebuilding the images

- **Icons and share card:** `node render-src/brand/make.mjs` from `buildguard/`, after changing the logo, tagline or hero render.
- **Hero still:** render `render-src/blender/bill.html` to a 2400x3200 PNG and take a 390x844@2x phone screenshot of the sample results. Then run `blender.exe -b --factory-startup -P scene.py -- bill.png phone.png out.png 2000 160` with Windows paths, crop, and save as WebP.
- **Film** (`render-src/hyperframes/`): needs Node 22.19 or later, and `PRODUCER_HEADLESS_SHELL_PATH` set to a local chrome-headless-shell if `unzip` is missing. Copy in `assets/` (the bill without its highlight bar, and the fonts) first. Check the result with `~/videos/qc.py`.
