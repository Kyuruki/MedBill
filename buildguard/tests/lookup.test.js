import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handler from "../api/lookup.js";

const savedEnv = { ...process.env };
let nextIp = 1;

function fakeRes() {
  const res = { statusCode: null, headers: {}, body: null };
  res.setHeader = (k, v) => {
    res.headers[k] = v;
  };
  res.status = (c) => {
    res.statusCode = c;
    return res;
  };
  res.json = (b) => {
    res.body = b;
    return res;
  };
  return res;
}

// Each test gets a fresh IP so the module-level rate limiter never interferes.
function fakeReq(body, overrides = {}) {
  return {
    method: "POST",
    headers: { "x-real-ip": `172.16.0.${nextIp++}` },
    body,
    ...overrides,
  };
}

const VALID_BODY = { line_items: [{ code: "99213", charged: 250 }] };

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ status: 200, json: async () => ({ status: "ok", line_items: [] }) })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...savedEnv };
});

describe("POST /api/lookup", () => {
  it("rejects non-POST methods and disallowed origins without calling Modal", async () => {
    let res = fakeRes();
    await handler(fakeReq(VALID_BODY, { method: "GET" }), res);
    expect(res.statusCode).toBe(405);
    res = fakeRes();
    const req = fakeReq(VALID_BODY);
    req.headers.origin = "https://evil.example";
    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects malformed, empty and oversized bodies", async () => {
    const tooMany = Array.from({ length: 51 }, () => ({ code: "99213", charged: 1 }));
    for (const body of [undefined, "text", { line_items: "nope" }, { line_items: [] }, { line_items: tooMany }]) {
      const res = fakeRes();
      await handler(fakeReq(body), res);
      expect(res.statusCode).toBe(400);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("forwards only code, charged and units, with the secret, to the lookup endpoint", async () => {
    process.env.PROXY_SHARED_SECRET = "s3cret";
    const res = fakeRes();
    await handler(
      fakeReq({
        line_items: [
          { code: "99213", charged: 250, medicare_rate: 0.01, evil: true },
          { code: "85025", charged: 36, units: 3 },
        ],
        patient_name: "not needed here",
      }),
      res,
    );
    expect(res.statusCode).toBe(200);
    const [url, opts] = fetch.mock.calls[0];
    expect(url).toBe("https://kyuruki--billguard-lookup.modal.run");
    expect(opts.headers["x-proxy-secret"]).toBe("s3cret");
    expect(JSON.parse(opts.body)).toEqual({
      line_items: [
        { code: "99213", charged: 250 },
        { code: "85025", charged: 36, units: 3 },
      ],
    });
  });

  it("propagates upstream status; maps timeouts to 504 and network errors to 502", async () => {
    fetch.mockResolvedValueOnce({ status: 400, json: async () => ({ detail: "Invalid request body." }) });
    let res = fakeRes();
    await handler(fakeReq(VALID_BODY), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ detail: "Invalid request body." });

    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    fetch.mockRejectedValueOnce(timeout);
    res = fakeRes();
    await handler(fakeReq(VALID_BODY), res);
    expect(res.statusCode).toBe(504);
    expect(res.body.detail).toMatch(/may have been starting up.*try again/);

    fetch.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    res = fakeRes();
    await handler(fakeReq(VALID_BODY), res);
    expect(res.statusCode).toBe(502);
  });

  it("rate limits after 20 lookups a minute from one IP", async () => {
    const ip = "172.16.98.1";
    let last;
    for (let i = 0; i < 21; i++) {
      last = fakeRes();
      await handler(fakeReq(VALID_BODY, { headers: { "x-real-ip": ip } }), last);
    }
    expect(last.statusCode).toBe(429);
    expect(Number(last.headers["Retry-After"])).toBeGreaterThan(0);
    expect(fetch).toHaveBeenCalledTimes(20);
  });
});
