// Shared helpers for the Vercel /api proxy layer.
//
// The proxy is the only client allowed to reach Modal. It (a) rejects browser
// cross-origin requests via an Origin allowlist and (b) attaches a shared secret
// so Modal can verify the caller. Modal URLs and the allowlist are env-overridable.

const DEFAULT_ALLOWED_ORIGINS = [
  "https://medbill.kyuruki.cc",
  "https://buildguard-alpha.vercel.app",
  "https://buildguard-kyurukis-projects.vercel.app",
  "https://buildguard-git-main-kyurukis-projects.vercel.app",
];

export function allowedOrigins() {
  const env = process.env.ALLOWED_ORIGINS;
  if (env) return env.split(",").map((s) => s.trim()).filter(Boolean);
  return DEFAULT_ALLOWED_ORIGINS;
}

// Reject browser cross-origin requests. A request with no Origin header
// (server-to-server, curl, same-origin GET) passes this check; the real backend
// protection is the shared secret to Modal, not this Origin gate.
export function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (allowedOrigins().includes(origin)) return true;
  try {
    const { hostname, protocol } = new URL(origin);
    if (protocol !== "https:") return false;
    // The owned custom domain (any subdomain) and THIS project's own Vercel
    // production/preview deployments only.
    if (hostname === "kyuruki.cc" || hostname.endsWith(".kyuruki.cc")) return true;
    if (hostname === "buildguard-alpha.vercel.app") return true;
    // Anchored, and scoped to this project rather than the whole team. The previous
    // `endsWith("-kyurukis-projects.vercel.app")` matched any prefix, so
    // `x-attacker-kyurukis-projects.vercel.app` passed (verified live). That was not
    // exploitable — the team slug is globally unique and already owned, so nobody else
    // can register such a host — but the control did not do what its comment claimed.
    // Preview hosts look like buildguard-git-<branch>- or buildguard-<hash>-.
    if (/^buildguard-[a-z0-9-]+-kyurukis-projects\.vercel\.app$/.test(hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

export function modalHeaders(extra = {}) {
  const headers = { ...extra };
  const secret = process.env.PROXY_SHARED_SECRET;
  if (secret) headers["x-proxy-secret"] = secret;
  return headers;
}

export const MODAL_ANALYZE_URL =
  process.env.MODAL_ANALYZE_URL || "https://kyuruki--billguard-analyze.modal.run";
export const MODAL_LETTER_URL =
  process.env.MODAL_LETTER_URL || "https://kyuruki--billguard-generate-letter.modal.run";
export const MODAL_LOOKUP_URL =
  process.env.MODAL_LOOKUP_URL || "https://kyuruki--billguard-lookup.modal.run";

// Long enough for Modal to start from idle (92 s is the slowest seen), and under the 120 s
// maxDuration in vercel.json, so people get our message rather than a platform error.
export const PROXY_TIMEOUT_MS = 115_000;

export const MAX_LINE_ITEMS = 50;

// Whitelist a JSON body's line items down to what the backend trusts: code, charged,
// and units when given. Client-supplied rates never pass. The backend validates the
// values themselves; this only shapes the request and bounds its size.
export function lineItemsFrom(body) {
  if (!body || typeof body !== "object" || !Array.isArray(body.line_items)) {
    return { error: "Invalid request body." };
  }
  if (body.line_items.length === 0 || body.line_items.length > MAX_LINE_ITEMS) {
    return { error: `Request must include between 1 and ${MAX_LINE_ITEMS} line items.` };
  }
  return {
    items: body.line_items.map((li) => ({
      code: String(li?.code ?? ""),
      charged: Number(li?.charged ?? 0),
      ...(li?.units != null && { units: Number(li.units) }),
    })),
  };
}
