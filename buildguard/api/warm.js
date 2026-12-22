import { originAllowed, modalHeaders, MODAL_ANALYZE_URL, PROXY_TIMEOUT_MS } from "../lib/proxy.js";
import { rateLimit } from "../lib/ratelimit.js";

// One wake-up per 2 minutes for the whole site, not per visitor: the analyze container
// stays up for 5 minutes, so more would only cost money.
const WARM_RULES = [{ name: "2min", limit: 1, windowMs: 120_000 }];
const WHOLE_SITE = { headers: { "x-real-ip": "whole-site" } };

// Starts the backend while someone is still finding their bill. The empty body is refused
// with a 400 before any OCR, which is all it takes to start the container.
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ detail: "Method not allowed" });
  }
  if (!originAllowed(req)) {
    return res.status(403).json({ detail: "Forbidden" });
  }
  const { allowed, durable } = await rateLimit(WHOLE_SITE, "warm", WARM_RULES);
  // Without the shared counter every instance would allow its own, so skip it instead.
  if (allowed && durable) {
    // Only a head start: if it fails, the upload itself still waits for the server.
    await fetch(MODAL_ANALYZE_URL, {
      method: "POST",
      headers: modalHeaders(),
      signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
    }).catch(() => {});
  }
  return res.status(204).end();
}
