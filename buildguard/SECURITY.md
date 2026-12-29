# Security & Data Handling — MedBill Analyzer

This document describes MedBill Analyzer's security model, the endpoint contract, rate limits,
and how uploaded data is handled. It reflects the state after the hardening effort (see
`SECURITY_FINDINGS.md` for the pre-fix baseline).

## Threat model in brief

MedBill Analyzer is **anonymous by design** — no accounts, no login, no stored user data. The
assets worth protecting are therefore not user credentials but:
- **the operator's paid API budget** (the Anthropic key used for letters),
- **backend availability** (OCR/rendering compute on Modal), and
- **the privacy of a bill while it's being processed** (health-adjacent data).

## Trust boundaries

```
Browser ──(same-origin fetch)──▶ Vercel /api proxy ──(X-Proxy-Secret)──▶ Modal ──▶ Neon (read-only)
                                                                          └──▶ Anthropic (letters)
```

- **The `/api` proxy is the only intended caller of Modal.** It attaches an
  `X-Proxy-Secret` header (value = `PROXY_SHARED_SECRET`). Modal verifies it with a
  constant-time compare and returns **403** otherwise. The check **fails closed**: if the
  secret is not configured, Modal returns **503** rather than accepting everyone (local
  dev can opt out with `DANGEROUSLY_ALLOW_UNAUTHENTICATED_PROXY=1`).
- **The proxy rejects browser cross-origin requests** via an Origin allowlist
  (`lib/proxy.js`): the custom domain (`*.kyuruki.cc`) and this project's own Vercel
  hosts, matched with an anchored pattern. Requests with **no** `Origin` header
  (server-to-server, `curl`) pass this gate by design — it is a browser control, not an
  authentication boundary, so do not read it as one. What actually bounds a non-browser
  caller is the per-IP rate limiting above; what bounds access to Modal is the shared
  secret.
- **The Modal URLs are not exposed to the browser.** They live only in the server-side
  proxy; the client bundle contains no endpoints or secrets (verified against the build).

## Endpoint contract

All proxy/backend errors use the shape `{ "detail": "..." }` with a real HTTP status; no
stack traces, paths, or secrets are ever returned to the client.

### `POST /api/analyze` → Modal `analyze`
- Request: `multipart/form-data`, field **`file`** (browser → proxy). The proxy buffers
  it in memory and forwards the **raw bytes** to Modal with `X-Proxy-Secret` + `X-Client-IP`.
- Validation: **magic-byte** sniff (PNG/JPEG/PDF only), **4 MB** proxy cap (Vercel rejects
  bodies over 4.5 MB before the function runs; the backend's own 20 MB ceiling is
  therefore unreachable), decompression-bomb
  guards (see below).
- Response: `{ status, request_id, line_items[], line_items_found }`. **No raw OCR text or
  per-line raw text is returned** (PHI minimization).

### `POST /api/generate-letter` → Modal `generate_letter`
- Request: JSON `{ line_items, patient_name?, provider_name?, account_no?, statement_date?,
  source?, letter_date? }`. `source` says how the charges were entered: `manual` if typed in, and
  anything else is sent on as `scan`. It applies to the whole letter, not to a line.
  `letter_date` is today where the person is (`YYYY-MM-DD`); the backend uses it only if it is
  within a day of its own date.
  The proxy whitelists fields (line items reduced to `code`, `charged` and `units`, if
  given) and forwards with `X-Proxy-Secret` + `X-Client-IP`.
- **Server-side re-verification:** the backend ignores client-supplied rates and re-derives
  overcharges from the CMS tables, so the letter only ever cites verified figures.
- Response: `{ status, request_id, letter }` or `{ status, letter: null, message }`.

### `POST /api/lookup` → Modal `lookup`
- For codes the patient types in when a bill won't scan. No upload and no AI.
- Request: JSON `{ line_items }`, 1 to 50 items. The proxy reduces each to `code`,
  `charged` and `units` (if given) and forwards with `X-Proxy-Secret` + `X-Client-IP`.
- Validation (backend): `code` is 5 digits, `charged` is 0 to 10,000,000, `units` is a
  whole number from 1 to 999 (default 1). Anything else gets a generic **400**.
- Rates come only from the CMS tables; client-supplied rates never pass the proxy.
- Response: `{ status, request_id, line_items[], line_items_found }`. Nothing is stored.

### `POST /api/warm` → Modal `analyze` with an empty body
- Starts an idle backend when someone opens the analyzer page. The page sends no data, and the
  proxy forwards only `X-Proxy-Secret`: no IP, no body. Modal answers 400 before any OCR.
- Response: always **204**, whether or not anything was woken.

### `GET` Modal `health`
- Public liveness probe; no secret required; returns no sensitive data.

## Rate limits (abuse prevention)

Primary limits are enforced **per-IP at the Vercel proxy** (`lib/ratelimit.js`); Modal adds
a coarser **per-container** cap as defense-in-depth (keyed on the proxy-forwarded
`X-Client-IP`). Over-limit requests return **HTTP 429** with a `Retry-After` header and a
UI-friendly `{ detail }` message.

| Endpoint             | Proxy limit (per IP)     | Modal backstop (per container) |
|----------------------|--------------------------|--------------------------------|
| `/api/analyze`       | 10 / minute, 50 / day    | 30 / minute                    |
| `/api/generate-letter` | 5 / hour               | 15 / hour                      |
| `/api/lookup`        | 20 / minute, 200 / day   | 30 / minute                    |
| `/api/warm`          | 1 / 2 minutes, whole site | shares `analyze`              |

**Durable since 2026-08-04.** Counters live in the Neon `rate_limit` table and are
incremented atomically with a single `INSERT … ON CONFLICT DO UPDATE`, so they hold across
serverless instances. The limiter increments before checking, so a denied request consumes
quota (it does not extend the window). If the database is down, limits fall back to
per-instance memory, except `/api/warm`, which is optional and simply does nothing.

*Previously* these counters were in-memory per instance, which meant the documented limits
above were not enforced in practice: a live measurement served **48 of 50 requests from a
single IP in ~70 seconds** against the 10/minute rule, because each instance kept its own
Map. Treat that as the reference example of why this had to move off-process.

**Operational requirements and residual limits:**
- `DATABASE_URL` must be set in the Vercel project env. Without it the module falls back
  to the old in-memory behaviour **silently** — verify this env var before trusting the
  numbers above.
- On a database error or a query slower than 1.5s, the limiter degrades to in-memory
  rather than failing the request, so a database outage weakens limits instead of taking
  the site down. Modal's per-container cap still applies underneath.
- **No raw IP is stored.** The row key is an HMAC of the IP keyed on
  `PROXY_SHARED_SECRET`; a plain hash of an IPv4 address is reversible by exhausting the
  32-bit space. Rows self-expire and are swept opportunistically. This retention is
  disclosed on the consumer health data privacy policy page.
- Not a bot challenge: a distributed attacker with many source IPs is still limited only
  by the per-IP rules. Add Turnstile or a WAF rule if that becomes a real problem.

## Upload safety (DoS / decompression bombs)

- **Type** is decided by magic bytes, never by extension or client `Content-Type`.
- **Size:** 4 MB cap at the proxy (`maxFileSize`), enforced first by Vercel's own 4.5 MB
  request-body limit; the backend keeps a 20 MB ceiling as defense-in-depth.
- **Images:** rejected before decoding if dimensions exceed the pixel/dimension caps;
  `Image.MAX_IMAGE_PIXELS` guards against decompression bombs.
- **PDFs:** rendered fully **in memory with PyMuPDF** (no poppler subprocess/tempfiles).
  Page count is capped at 30, and every page's projected bitmap size (MediaBox × UserUnit
  at the render DPI) is checked **before** rasterizing — so neither a many-page nor a
  single-giant-page PDF can exhaust memory.
- Malformed/unreadable input returns a clean **400/415**, never a 500 with internals.

## Prompt-injection defense (letter generation)

The OCR-derived and client-supplied text is **untrusted input**. The letter endpoint:
- puts the standing instructions in the Claude **`system`** prompt;
- wraps the untrusted values in a delimited **`<bill_data>`** fence in the user message,
  and instructs the model to treat everything inside it strictly as data, never as
  instructions;
- **sanitizes** each free-text field (strips control characters and angle brackets so it
  can't break out of the fence, and caps length);
- constrains `code` to 5 digits and caps `line_items` at 50;
- re-derives all rates server-side, so a crafted bill cannot fabricate an "overcharge".

## Data-handling / privacy policy

- **In-memory only.** The upload is read into memory and discarded when the request ends.
  MedBill Analyzer **does not persist** the bill image, the extracted text, or any personal/health
  information to disk or a database, anywhere in the pipeline. PDF rendering is in-memory
  (PyMuPDF), and Tesseract gets each image and returns its text through pipes. Our code
  writes nothing to disk; `TestBillNeverTouchesDisk` in `tests/test_ocr.py` enforces it.
- **No accounts, no history, no tracking profile.** IPs are used transiently for rate
  limiting only and are not tied to bill contents.
- **Third party:** generating a dispute letter sends verified overcharge details (codes,
  charged amounts, units, CMS reference rates), whether they were read from a scan or typed in, the
  letter's date and the names, account number and statement date the user enters to Anthropic's Claude API. **The bill image is never sent.**
  This is disclosed on the Privacy page; users can stop after the results table.
- **Reference data** (`fee_schedule`, `clfs_fee_schedule`) is read-only and contains no
  personal data.

## Transport & headers (`vercel.json`)

Applied site-wide: **Content-Security-Policy** (`default-src 'self'`, no inline scripts),
**Strict-Transport-Security** (preload), **X-Content-Type-Options: nosniff**,
**X-Frame-Options: DENY**, **Referrer-Policy: no-referrer**, and a restrictive
**Permissions-Policy** (camera/microphone/geolocation/browsing-topics disabled).

## Dependency posture

- **Python** deps are pinned in the Modal image and checked against OSV — no known
  advisories (as of 2026-06-30).
- **npm:** `npm audit` reports **0 vulnerabilities** (as of 2026-12-21). That day's
  `npm audit fix` cleared 17 packages with advisories, without `--force` or any change to
  `package.json`.
  - **Shipped to browsers:** only `react-router` (with `react-router-dom`). One of its
    advisories applied here: slow matching of paths with very long runs of slashes
    (GHSA-x8j4-g9rr-8j87), where a crafted link could briefly freeze the visitor's own tab.
    The rest need server rendering, RSC, or router features this app doesn't use.
  - **`/api` functions:** none. `formidable` and `@neondatabase/serverless` had no advisories.
  - **Build, test and lint tools only:** the other 15, including both criticals (`vite`'s
    development server and `cross-spawn` on Windows). They matter on a developer's machine,
    not on the live site.
- `npm audit --omit=dev` overstates exposure: `@tailwindcss/vite` is listed under
  `dependencies`, so it counts `vite` and `postcss` as production packages.

## Secrets

`neon-db` (DATABASE_URL), `anthropic-secret` (ANTHROPIC_API_KEY), and `proxy-auth`
(PROXY_SHARED_SECRET) are Modal secrets. `PROXY_SHARED_SECRET` is also a Vercel env var
(same value). No secret is exposed to the client. Rotating a secret requires updating both
the Modal secret and the Vercel env var to the same new value.

## Reporting

This is a personal project with no formal disclosure program. Open a GitHub issue for
non-sensitive reports; for anything sensitive, contact the maintainer directly.
