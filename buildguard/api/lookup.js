import { originAllowed, modalHeaders, lineItemsFrom, MODAL_LOOKUP_URL, PROXY_TIMEOUT_MS } from "../lib/proxy.js";
import { rateLimit, clientIp } from "../lib/ratelimit.js";

// Manual entry: codes the patient typed in, checked against the CMS tables. No upload
// and no AI, so the limits are looser than analyze's, but still per-IP and durable.
const LOOKUP_RULES = [
  { name: "min", limit: 20, windowMs: 60_000 },
  { name: "day", limit: 200, windowMs: 86_400_000 },
];

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ detail: "Method not allowed" });
  }
  if (!originAllowed(req)) {
    return res.status(403).json({ detail: "Forbidden" });
  }
  const rl = await rateLimit(req, "lookup", LOOKUP_RULES);
  if (!rl.allowed) {
    res.setHeader("Retry-After", String(rl.retryAfterSec));
    return res.status(429).json({ detail: "You've hit the lookup limit. Please wait a moment and try again." });
  }

  const { items, error } = lineItemsFrom(req.body);
  if (error) return res.status(400).json({ detail: error });

  try {
    const modalResponse = await fetch(MODAL_LOOKUP_URL, {
      method: "POST",
      headers: modalHeaders({ "Content-Type": "application/json", "x-client-ip": clientIp(req) }),
      body: JSON.stringify({ line_items: items }),
      signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
    });
    const data = await modalResponse.json().catch(() => ({ detail: "Upstream error." }));
    return res.status(modalResponse.status).json(data);
  } catch (err) {
    if (err && (err.name === "TimeoutError" || err.name === "AbortError")) {
      return res.status(504).json({ detail: "The lookup took too long. The server may have been starting up, so please try again." });
    }
    return res.status(502).json({ detail: "Failed to reach the lookup backend." });
  }
}
