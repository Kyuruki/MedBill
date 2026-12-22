// Drives the production build like a person would and saves screenshots to look at.
// Run from buildguard/ after `npm run build`:  node ../.claude/skills/verify/drive.mjs <out-dir>
// /api/* is mocked with made-up data: the serverless functions don't run under `vite preview`.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium, devices, expect } = createRequire(join(process.cwd(), "package.json"))("@playwright/test");
const out = process.argv[2] || "test-results/verify";
mkdirSync(out, { recursive: true });

const RATES = { 99213: 91, 70450: 106.55, 85025: 7.77 };
const line = ({ code, charged, units = 1 }) => {
  const rate = RATES[code] ?? null;
  return {
    code, charged, units, found_in_fee_schedule: rate !== null, medicare_rate: rate,
    rate_source: rate === null ? null : "physician_fee_schedule",
    overcharge_amount: rate === null ? null : +(charged - rate * units).toFixed(2),
    overcharge_multiple: rate === null ? null : +(charged / (rate * units)).toFixed(2),
  };
};
const reply = (items) => ({ status: "ok", request_id: "verify", line_items_found: items.length, line_items: items.map(line) });
const BILL = { name: "made-up-bill.png", mimeType: "image/png", buffer: Buffer.from("\x89PNG\r\n\x1a\nfake") };

const PORT = 4199;
const server = spawn("npx", ["vite", "preview", "--port", String(PORT), "--strictPort"], { stdio: "inherit", detached: true });
let browser;
try {
  for (let i = 0; ; i++) {
    if (await fetch(`http://localhost:${PORT}`).then((r) => r.ok, () => false)) break;
    if (i > 50) throw new Error("vite preview did not start");
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch();
  for (const [name, device] of [["desktop", devices["Desktop Chrome"]], ["phone", devices["iPhone 13"]]]) {
    const { defaultBrowserType: _, ...options } = device;
    const page = await browser.newPage({ ...options, baseURL: `http://localhost:${PORT}` });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const shot = (step) => page.screenshot({ path: join(out, `${name}-${step}.png`), fullPage: true });

    await page.goto("/");
    await shot("1-home");

    // Typed-in codes: a bad code is refused, then a corrected one is compared.
    await page.route("**/api/lookup", (r) => r.fulfill({ json: reply(r.request().postDataJSON().line_items) }));
    await page.goto("/analyze");
    await page.getByRole("button", { name: "Type the codes in yourself" }).click();
    await page.getByLabel("Code").fill("9921");
    await page.getByRole("button", { name: "Check these codes" }).click();
    await expect(page.getByText("Enter the 5-digit code")).toBeVisible();
    await shot("2-bad-code-refused");
    await page.getByLabel("Code").fill("85025");
    await page.getByLabel("Amount charged").fill("90");
    await page.getByLabel("Units").fill("3");
    await page.getByRole("button", { name: "Check these codes" }).click();
    await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
    await expect(page.getByText("3.86×").filter({ visible: true }).first()).toBeVisible(); // 90 / (7.77 * 3)
    await shot("3-typed-results");

    // Upload: results, then a letter.
    await page.route("**/api/analyze", (r) =>
      r.fulfill({ json: reply([{ code: "99213", charged: 250 }, { code: "70450", charged: 1450 }, { code: "99999", charged: 80 }]) }));
    await page.route("**/api/generate-letter", (r) =>
      r.fulfill({ json: { status: "ok", request_id: "verify", letter: "Dear Billing Office,\n\nI am writing to request a review." } }));
    await page.goto("/analyze");
    await page.locator('input[type="file"]').setInputFiles(BILL);
    await page.getByRole("button", { name: "Analyze bill" }).click();
    await expect(page.getByText("13.61×").filter({ visible: true }).first()).toBeVisible();
    await page.getByLabel(/I checked each line's Units/).check();
    await page.getByRole("button", { name: "Generate dispute letter" }).click();
    await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
    await shot("4-upload-letter");

    // The server being down has to read as a plain message.
    await page.unroute("**/api/analyze");
    await page.route("**/api/analyze", (r) => r.abort());
    await page.goto("/analyze");
    await page.locator('input[type="file"]').setInputFiles(BILL);
    await page.getByRole("button", { name: "Analyze bill" }).click();
    await expect(page.getByRole("alert")).toContainText("We couldn't reach the server");
    await shot("5-server-down");

    if (errors.length) throw new Error(`${name}: page errors: ${errors.join("; ")}`);
    await page.close();
    console.log(`${name}: ok`);
  }
  console.log(`Screenshots: ${out}`);
} finally {
  await browser?.close();
  process.kill(-server.pid); // the whole group: npx and vite
}
