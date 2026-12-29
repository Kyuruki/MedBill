import { originAllowed, modalHeaders, lineItemsFrom, MODAL_LETTER_URL, PROXY_TIMEOUT_MS } from "../lib/proxy.js";
import { rateLimit, clientIp } from "../lib/ratelimit.js";

const LETTER_RULES = [{ name: "hour", limit: 5, windowMs: 3_600_000 }];

function strOrNull(v) {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, 200) : null; // the page's fields and the backend stop at 200 too
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ detail: "Method not allowed" });
  }
  if (!originAllowed(req)) {
    return res.status(403).json({ detail: "Forbidden" });
  }
  const rl = await rateLimit(req, "letter", LETTER_RULES);
  if (!rl.allowed) {
    res.setHeader("Retry-After", String(rl.retryAfterSec));
    return res.status(429).json({ detail: "You've reached the dispute-letter limit for now. Please try again later." });
  }

  const body = req.body;
  const { items, error } = lineItemsFrom(body);
  if (error) return res.status(400).json({ detail: error });

  // Whitelist only the fields the backend accepts; the backend re-verifies rates.
  const payload = {
    line_items: items,
    patient_name: strOrNull(body.patient_name),
    provider_name: strOrNull(body.provider_name),
    account_no: strOrNull(body.account_no),
    statement_date: strOrNull(body.statement_date),
    source: body.source === "manual" ? "manual" : "scan",
    ...(typeof body.letter_date === "string" && ISO_DATE.test(body.letter_date) && { letter_date: body.letter_date }),
  };

  try {
    const modalResponse = await fetch(MODAL_LETTER_URL, {
      method: "POST",
      headers: modalHeaders({ "Content-Type": "application/json", "x-client-ip": clientIp(req) }),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
    });
    const data = await modalResponse.json().catch(() => ({ detail: "Upstream error." }));
    return res.status(modalResponse.status).json(data);
  } catch (err) {
    if (err && (err.name === "TimeoutError" || err.name === "AbortError")) {
      return res.status(504).json({ detail: "The letter took too long to generate. The server may have been starting up, so please try again." });
    }
    return res.status(502).json({ detail: "Failed to reach letter backend." });
  }
}
