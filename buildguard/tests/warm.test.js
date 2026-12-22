import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queryMock = vi.fn();
vi.mock("@neondatabase/serverless", () => ({ neon: () => ({ query: queryMock }) }));

// Stands in for the shared counter in Postgres.
function sharedCounter() {
  const rows = new Map();
  queryMock.mockImplementation(async (sql, params) => {
    if (sql.startsWith("DELETE")) return [];
    return params[0].map((key, i) => {
      const old = rows.get(key);
      const row = old && Date.now() < old.resetAt ? { ...old, count: old.count + 1 } : { count: 1, resetAt: Date.now() + params[1][i] };
      rows.set(key, row);
      return { key, count: row.count, retry_after: 1 };
    });
  });
}

function fakeRes() {
  const res = { statusCode: null, headers: {}, body: null, ended: false };
  res.setHeader = (k, v) => void (res.headers[k] = v);
  res.status = (c) => ((res.statusCode = c), res);
  res.json = (b) => ((res.body = b), res);
  res.end = () => ((res.ended = true), res);
  return res;
}
const req = (ip = "172.18.0.1", overrides = {}) => ({ method: "POST", headers: { "x-real-ip": ip }, ...overrides });
const savedEnv = { ...process.env };
let handler;

beforeEach(async () => {
  vi.resetModules(); // a fresh limiter for each test
  process.env.DATABASE_URL = "postgres://made-up";
  sharedCounter();
  vi.stubGlobal("fetch", vi.fn(async () => ({ status: 400, json: async () => ({ detail: "Empty upload." }) })));
  handler = (await import("../api/warm.js")).default;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  process.env = { ...savedEnv };
});

describe("POST /api/warm", () => {
  it("wakes the analyze container with an empty, authenticated request", async () => {
    process.env.PROXY_SHARED_SECRET = "s3cret";
    const res = fakeRes();
    await handler(req(), res);
    const [url, opts] = fetch.mock.calls[0];
    expect(url).toBe("https://kyuruki--billguard-analyze.modal.run");
    expect(opts.method).toBe("POST");
    expect(opts.body).toBeUndefined();
    expect(opts.headers).toEqual({ "x-proxy-secret": "s3cret" }); // nothing about the visitor
    expect(res.statusCode).toBe(204);
  });

  it("wakes it at most once every 2 minutes, however many people visit", async () => {
    vi.useFakeTimers();
    for (let i = 1; i <= 5; i++) {
      const res = fakeRes();
      await handler(req(`172.18.1.${i}`), res);
      expect(res.statusCode).toBe(204);
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(121_000);
    await handler(req("172.18.1.9"), fakeRes());
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("skips the wake-up when it can't be limited across the whole site", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    queryMock.mockRejectedValue(new Error("neon unreachable"));
    const res = fakeRes();
    await handler(req(), res);
    expect(res.statusCode).toBe(204);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses other methods and other sites", async () => {
    let res = fakeRes();
    await handler(req(undefined, { method: "GET" }), res);
    expect(res.statusCode).toBe(405);
    res = fakeRes();
    await handler(req(undefined, { headers: { origin: "https://evil.example" } }), res);
    expect(res.statusCode).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stays quiet when the backend is down", async () => {
    fetch.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const res = fakeRes();
    await handler(req(), res);
    expect(res.statusCode).toBe(204);
  });
});

describe("time limits", () => {
  it("waits long enough for a cold start, and gives up before Vercel does", async () => {
    const { PROXY_TIMEOUT_MS } = await import("../lib/proxy.js");
    expect(PROXY_TIMEOUT_MS).toBeGreaterThan(92_000); // the slowest first upload seen
    const { functions } = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
    for (const name of ["analyze", "lookup", "generate-letter", "warm"]) {
      const seconds = functions[`api/${name}.js`].maxDuration;
      expect(seconds * 1000).toBeGreaterThan(PROXY_TIMEOUT_MS);
      expect(seconds).toBeLessThanOrEqual(120); // the page says "up to 2 minutes"
    }
  });

  it.each(["analyze", "lookup", "generate-letter"])("%s uses the shared limit", (name) => {
    const source = readFileSync(new URL(`../api/${name}.js`, import.meta.url), "utf8");
    expect(source).toContain("AbortSignal.timeout(PROXY_TIMEOUT_MS)");
  });
});
