import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// What /api/analyze returns for the mocked bill: one line in each status band.
const ANALYZE_OK = {
  status: "ok",
  request_id: "e2e",
  line_items_found: 4,
  line_items: [
    { code: "99213", charged: 250, found_in_fee_schedule: true, rate_source: "physician_fee_schedule", medicare_rate: 91, overcharge_amount: 159, overcharge_multiple: 2.75 },
    { code: "70450", charged: 1450, found_in_fee_schedule: true, rate_source: "physician_fee_schedule", medicare_rate: 106.55, overcharge_amount: 1343.45, overcharge_multiple: 13.61 },
    { code: "85025", charged: 12, found_in_fee_schedule: true, rate_source: "clinical_lab_fee_schedule", medicare_rate: 7.77, overcharge_amount: 4.23, overcharge_multiple: 1.54 },
    { code: "99999", charged: 80, found_in_fee_schedule: false, rate_source: null, medicare_rate: null, overcharge_amount: null, overcharge_multiple: null },
  ],
};

const BILL = { name: "bill.png", mimeType: "image/png", buffer: Buffer.from("\x89PNG\r\n\x1a\nfake") };

function mockApi(page, route, { status = 200, json, body, contentType } = {}) {
  const requests = [];
  page.route(`**/api/${route}`, (r) => {
    requests.push(r.request());
    return json !== undefined ? r.fulfill({ status, json }) : r.fulfill({ status, body, contentType });
  });
  return requests;
}

// Uploaded bills ask the person to confirm units before drafting; typed-in ones don't.
async function draftLetter(page) {
  const button = page.getByRole("button", { name: "Generate dispute letter" });
  await button.waitFor(); // the form renders after the results
  const tick = page.getByLabel(/I checked each line's Units/);
  if (await tick.count()) await tick.check();
  await button.click();
}

async function upload(page, file = BILL) {
  await page.goto("/analyze");
  await page.locator('input[type="file"]').setInputFiles(file);
  await expect(page.getByText(`Selected: ${file.name}`)).toBeVisible();
}

test("upload -> results -> dispute letter, end to end", async ({ page }) => {
  const analyzeCalls = mockApi(page, "analyze", { json: ANALYZE_OK });
  const letterCalls = mockApi(page, "generate-letter", { json: { status: "ok", request_id: "e2e", letter: "Dear Billing Office,\n\nI am writing to request a review." } });

  await page.goto("/");
  await page.getByRole("link", { name: "Analyze a bill" }).first().click();
  await expect(page).toHaveURL(/\/analyze$/);
  await expect(page.getByRole("button", { name: "Analyze bill" })).toBeDisabled();

  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();

  await expect(page.getByText("Analysis complete: 4 line items, 3 checked against CMS rates.")).toBeVisible();
  expect(analyzeCalls[0].headers()["content-type"]).toContain("multipart/form-data");

  const rows = page.getByRole("region", { name: /Line items compared/ }).locator("tbody tr");
  await expect(rows).toHaveCount(4);
  // Bill order: 99213, 70450, 85025, 99999.
  await expect(rows.nth(0)).toContainText("Above reference");
  await expect(rows.nth(1)).toContainText("Far above reference");
  await expect(rows.nth(2)).toContainText("Near reference");
  await expect(rows.nth(3)).toContainText("Unverified");
  await expect(page.getByText("13.61×").first()).toBeVisible(); // "Highest vs. reference" summary
  await expect(page.getByText("3 / 4")).toBeVisible();

  // Before drafting, the form says where the data goes and how often you can draft.
  await expect(page.getByText(/sends the codes, amounts, units and anything you type above to Anthropic's Claude/)).toBeVisible();
  await expect(page.getByText(/up to 5 letters an hour/)).toBeVisible();
  await page.getByLabel("Your name").fill("Jane Doe");
  await page.getByLabel("Account number").fill("A-1234");
  await page.getByLabel("Statement date").fill("March 4, 2026");
  await draftLetter(page);

  const letter = page.getByLabel("Generated dispute letter");
  await expect(letter).toHaveValue(/I am writing to request a review\./);
  await expect(letter).toBeFocused(); // keyboard / screen-reader users land on it
  const sent = letterCalls[0].postDataJSON();
  expect(sent.patient_name).toBe("Jane Doe");
  expect(sent.account_no).toBe("A-1234");
  expect(sent.statement_date).toBe("March 4, 2026");
  expect(sent.provider_name).toBeNull(); // blank fields go as null so the backend uses placeholders
  expect(sent.line_items.map((li) => li.code)).toEqual(["99213", "70450", "85025", "99999"]);

  // The letter is editable, and the download carries the edit.
  await letter.fill("Edited by me.");
  await expect(letter).toBeFocused();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download .txt" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("dispute-letter.txt");
  const { readFile } = await import("node:fs/promises");
  expect(await readFile(await file.path(), "utf8")).toBe("Edited by me.");
});

test("files over 4 MB are refused in the browser without an upload", async ({ page }) => {
  const calls = mockApi(page, "analyze", { json: ANALYZE_OK });
  await upload(page, { name: "huge.png", mimeType: "image/png", buffer: Buffer.alloc(4 * 1024 * 1024 + 1) });

  await expect(page.getByRole("alert")).toContainText("That file is too large to upload");
  await page.getByRole("button", { name: "Analyze bill" }).click();
  expect(calls).toHaveLength(0);
});

test("Vercel's plain-text 413 becomes the friendly size message, not a JSON error", async ({ page }) => {
  mockApi(page, "analyze", { status: 413, body: "Request Entity Too Large", contentType: "text/plain" });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("alert")).toContainText("the limit is 4 MB");
});

test("backend error detail is shown to the user (e.g. rate limited)", async ({ page }) => {
  mockApi(page, "analyze", { status: 429, json: { detail: "Too many requests. Try again in a minute." } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("alert")).toContainText("Too many requests. Try again in a minute.");
});

test("no verified overcharge means no letter button", async ({ page }) => {
  mockApi(page, "analyze", { json: { ...ANALYZE_OK, line_items: [ANALYZE_OK.line_items[3]], line_items_found: 1 } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByText(/2× or more of the CMS reference rate, which is where we start/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Generate dispute letter" })).toHaveCount(0);
});

test("an empty extraction shows guidance instead of a table", async ({ page }) => {
  mockApi(page, "analyze", { json: { status: "ok", request_id: "e2e", line_items: [], line_items_found: 0 } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("heading", { name: "No billing lines found" })).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
});

test("results scroll into view and take focus", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  mockApi(page, "analyze", { json: ANALYZE_OK });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const heading = page.getByRole("heading", { name: "Your results" });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
});

test("phones get cards with the multiple and status visible, not a sideways table", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  mockApi(page, "analyze", { json: ANALYZE_OK });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("table")).toBeHidden();
  const cards = page.getByRole("list", { name: /Line items compared/ }).getByRole("listitem");
  await expect(cards).toHaveCount(4);
  await expect(cards.nth(1)).toContainText("70450");
  await expect(cards.nth(1)).toContainText("13.61×");
  await expect(cards.nth(1)).toContainText("$1,450.00");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});

test("a slow first analysis explains the wait", async ({ page }) => {
  await page.clock.install();
  page.route("**/api/analyze", () => {}); // never answers
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByText("Analyzing your bill…")).toBeVisible();
  await page.clock.runFor(9000);
  await expect(page.getByText(/can take up to 2 minutes/)).toBeVisible();
});

test("a network failure shows a readable message, not the browser's", async ({ page }) => {
  page.route("**/api/analyze", (r) => r.abort("internetdisconnected"));
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("alert")).toHaveText("We couldn't reach the server. Check your connection and try again.");
});

test("choosing a new file clears the previous results", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles({ ...BILL, name: "other.png" });
  await expect(page.getByRole("heading", { name: "Your results" })).toHaveCount(0);
});

test("the sample analysis works with no upload and never calls the API", async ({ page }) => {
  const analyzeCalls = mockApi(page, "analyze", { json: ANALYZE_OK });
  const letterCalls = mockApi(page, "generate-letter", { json: {} });
  await page.goto("/analyze");
  await page.getByRole("button", { name: "See a sample analysis" }).click();
  await expect(page.getByRole("heading", { name: "Sample results" })).toBeFocused();
  await expect(page.getByText("Illustrative charges, not a real bill.")).toBeVisible();
  await expect(page.getByRole("region", { name: /Line items compared/ }).locator("tbody tr")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Generate dispute letter" })).toHaveCount(0);
  expect(analyzeCalls).toHaveLength(0);
  expect(letterCalls).toHaveLength(0);
});

test("an empty extraction offers a way to try again", async ({ page }) => {
  mockApi(page, "analyze", { json: { status: "ok", request_id: "e2e", line_items: [], line_items_found: 0 } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByText(/patient portal/)).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Try another file" }).click();
  await chooser;
});

test("printing with a letter on screen prints only the full letter", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  const long = Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of the letter.`).join("\n");
  mockApi(page, "generate-letter", { json: { status: "ok", letter: long } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await draftLetter(page);
  await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.getByLabel("Generated dispute letter")).toBeHidden(); // the clipped textarea
  const printed = page.getByText("Line 80 of the letter.").filter({ visible: true });
  await expect(printed).toHaveCount(1);
  await expect(printed).toBeVisible();
  await expect(page.getByRole("heading", { name: "Check a medical bill" })).toBeHidden();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Print" })).toBeHidden();
});

for (const [label, viewport] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]]) {
  test(`results and letter on ${label} have no WCAG 2.1 AA violations`, async ({ page }) => {
    await page.setViewportSize(viewport);
    mockApi(page, "analyze", { json: ANALYZE_OK });
    mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office,\n\nPlease review." } });
    await upload(page);
    await page.getByRole("button", { name: "Analyze bill" }).click();
    await draftLetter(page);
    await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
}

test("charges above Medicare but under 2x get no letter button", async ({ page }) => {
  // 85025 at 1.54x is "Near reference": above Medicare, below the letter bar.
  mockApi(page, "analyze", { json: { ...ANALYZE_OK, line_items: [ANALYZE_OK.line_items[2]], line_items_found: 1 } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByText(/where we start drafting a\s+letter/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Generate dispute letter" })).toHaveCount(0);
});

test("manual entry: validates, sends code/amount/units, shows units, and marks the letter as typed in", async ({ page }) => {
  const lookupCalls = mockApi(page, "lookup", {
    json: {
      status: "ok",
      request_id: "e2e",
      line_items_found: 2,
      line_items: [
        { code: "85025", charged: 90, units: 3, found_in_fee_schedule: true, rate_source: "clinical_lab_fee_schedule", medicare_rate: 7.77, overcharge_amount: 66.69, overcharge_multiple: 3.86 },
        { code: "70450", charged: 1450, units: 1, found_in_fee_schedule: true, rate_source: "physician_fee_schedule", medicare_rate: 106.55, overcharge_amount: 1343.45, overcharge_multiple: 13.61 },
      ],
    },
  });
  const letterCalls = mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
  await page.goto("/analyze");
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await expect(page.getByLabel("Code")).toBeFocused();

  // Bad input is caught in the browser, focus goes to the first bad field, nothing is sent.
  await page.getByLabel("Code").fill("9921");
  await page.getByRole("button", { name: "Check these codes" }).click();
  await expect(page.getByLabel("Code")).toBeFocused();
  await expect(page.getByLabel("Code")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Enter the 5-digit code")).toBeVisible();
  await expect(page.getByText("Enter the amount charged")).toBeVisible();
  expect(lookupCalls).toHaveLength(0);

  await page.getByLabel("Code").fill("85025");
  await page.getByLabel("Amount charged").fill("$90.00");
  await page.getByLabel("Units").fill("3");
  await page.getByRole("button", { name: "Add another line" }).click();
  await expect(page.getByLabel("Code (line 2)")).toBeFocused();
  await page.getByLabel("Code (line 2)").fill("70450");
  await page.getByLabel("Amount charged").nth(1).fill("1,450");
  await page.getByRole("button", { name: "Check these codes" }).click();

  await expect(page.getByRole("heading", { name: "Your results" })).toBeFocused();
  expect(lookupCalls[0].postDataJSON()).toEqual({
    line_items: [
      { code: "85025", charged: 90, units: 3 },
      { code: "70450", charged: 1450, units: 1 },
    ],
  });
  await expect(page.getByText("Checked using the codes and amounts you typed in.")).toBeVisible();
  const row = page.getByRole("region", { name: /Line items compared/ }).locator("tbody tr", { hasText: "85025" });
  await expect(row.getByLabel("Units for 85025")).toHaveValue("3");
  await expect(row).toContainText("$23.31"); // 3 x $7.77, the reference for the whole line

  await draftLetter(page);
  await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
  const sent = letterCalls[0].postDataJSON();
  expect(sent.source).toBe("manual");
  expect(sent.line_items[0]).toMatchObject({ code: "85025", charged: 90, units: 3 });
});

test("scanned results point to manual entry for multi-unit lines, and the empty state offers it", async ({ page }) => {
  mockApi(page, "analyze", { json: { status: "ok", request_id: "e2e", line_items: [], line_items_found: 0 } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await page.getByRole("button", { name: "Type the codes in instead" }).click();
  await expect(page.getByLabel("Code")).toBeFocused();
});

test("the manual entry form with errors showing has no WCAG 2.1 AA violations", async ({ page }) => {
  await page.goto("/analyze");
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await page.getByRole("button", { name: "Add another line" }).click();
  await page.getByRole("button", { name: "Check these codes" }).click();
  await expect(page.getByText("Enter the 5-digit code").first()).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
});

test("setting Units on an uploaded line re-compares it, and the letter sends the units", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  const letterCalls = mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByText("What the labels mean")).toBeVisible();
  await expect(page.getByText(/under 2×\. Below what private insurers typically pay/)).toBeVisible();

  // 99213: $250 vs $91 is 2.75x "Above"; at 2 units it is 1.37x "Near".
  const row = page.getByRole("region", { name: /Line items compared/ }).locator("tbody tr", { hasText: "99213" });
  await expect(row).toContainText("2.75×");
  await row.getByLabel("Units for 99213").fill("2");
  await expect(row).toContainText("1.37×");
  await expect(row).toContainText("Near reference");
  await expect(row).toContainText("$182.00"); // reference for 2 units
  await expect(row).toContainText("2 × $91.00");

  await draftLetter(page);
  await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
  const sent = letterCalls[0].postDataJSON();
  expect(sent.line_items.find((li) => li.code === "99213").units).toBe(2);
});

test("a new analysis starts with fresh Units boxes", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const units = page.getByRole("region", { name: /Line items compared/ }).getByLabel("Units for 99213");
  await units.fill("4");
  await page.unrouteAll();
  mockApi(page, "analyze", { json: { ...ANALYZE_OK, request_id: "e2e-2" } });
  await page.locator('input[type="file"]').setInputFiles({ ...BILL, name: "again.png" });
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(units).toHaveValue("1");
});

test("opening manual entry after an empty result clears it", async ({ page }) => {
  mockApi(page, "analyze", { json: { status: "ok", request_id: "e2e", line_items: [], line_items_found: 0 } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("heading", { name: "No billing lines found" })).toBeVisible();
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await expect(page.getByRole("heading", { name: "No billing lines found" })).toHaveCount(0);
  await expect(page.getByText(/Analysis complete/)).toHaveCount(0);
});

test("Copy confirms on the button itself", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  mockApi(page, "analyze", { json: ANALYZE_OK });
  mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await draftLetter(page);
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.getByRole("button", { name: "Copied ✓" })).toBeVisible();
});

test("a likely quantity is offered, not applied, and one tap applies it", async ({ page }) => {
  const items = ANALYZE_OK.line_items.map((li) => (li.code === "85025" ? { ...li, charged: 90, overcharge_multiple: 11.58, units_hint: 3 } : li));
  mockApi(page, "analyze", { json: { ...ANALYZE_OK, line_items: items } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByText("Check the units on each line")).toBeVisible();
  const row = page.getByRole("region", { name: /Line items compared/ }).locator("tbody tr", { hasText: "85025" });
  await expect(row).toContainText("11.58×"); // not applied on its own
  await expect(row).toContainText("Check units"); // and not shown as a verdict
  await expect(row).not.toContainText("Far above reference");
  await expect(row).toContainText("Your bill may show 3 units on this line.");
  await row.getByRole("button", { name: "Use 3 units" }).click();
  await expect(row.getByLabel("Units for 85025")).toHaveValue("3");
  await expect(row).toContainText("3.86×");
  await expect(row.getByRole("button", { name: "Use 3 units" })).toHaveCount(0);
});

test("an invalid Units entry is flagged and the line keeps its last good units", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const row = page.getByRole("region", { name: /Line items compared/ }).locator("tbody tr", { hasText: "99213" });
  const units = row.getByLabel("Units for 99213");
  await units.fill("2");
  await expect(row).toContainText("1.37×");
  await units.fill("0");
  await expect(units).toHaveAttribute("aria-invalid", "true");
  await expect(row).toContainText("Whole number, 1 to 999");
  await expect(row).toContainText("1.37×"); // still the last valid count
  await units.blur();
  await expect(units).toHaveValue("2");
  // Unverified lines have no Units box.
  await expect(page.getByLabel("Units for 99999")).toHaveCount(0);
});

test("Draft again is secondary and asks before replacing an edited letter", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  const letterCalls = mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await draftLetter(page);
  await expect(page.getByLabel("Generated dispute letter")).toBeVisible();

  // Unedited: redrafts straight away, no question asked.
  const dialogs = [];
  page.on("dialog", (d) => dialogs.push(d.message()));
  await page.getByRole("button", { name: "Draft again" }).click();
  await expect.poll(() => letterCalls.length).toBe(2);
  expect(dialogs).toEqual([]);
  page.removeAllListeners("dialog");

  await page.getByLabel("Generated dispute letter").fill("My edited letter.");
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("button", { name: "Draft again" }).click();
  await expect(page.getByLabel("Generated dispute letter")).toHaveValue("My edited letter.");
  expect(letterCalls).toHaveLength(2);

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Draft again" }).click();
  await expect(page.getByLabel("Generated dispute letter")).toHaveValue("Dear Billing Office,");
  expect(letterCalls).toHaveLength(3);
});

test("an empty result says nothing was found, not 'complete'", async ({ page }) => {
  mockApi(page, "analyze", { json: { status: "ok", request_id: "e2e", line_items: [], line_items_found: 0 } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByText("We couldn't find any billing lines in that file.")).toBeVisible();
  await expect(page.getByText(/Analysis complete/)).toHaveCount(0);
});

test("a rate-limit message says how long to wait", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  await page.route("**/api/generate-letter", (r) =>
    r.fulfill({ status: 429, headers: { "Retry-After": "1089" }, json: { detail: "You've reached the dispute-letter limit for now. Please try again later." } }),
  );
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await draftLetter(page);
  await expect(page.getByRole("alert").filter({ hasText: "limit" })).toContainText("You can try again in about 19 minutes.");
});

test("an empty result is headed as such, not 'Your results'", async ({ page }) => {
  mockApi(page, "analyze", { json: { status: "ok", request_id: "e2e", line_items: [], line_items_found: 0 } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("heading", { name: "No billing lines found" })).toBeFocused();
});

test("unconfirmed units hold back the summary and the letter until confirmed", async ({ page }) => {
  // 85025 reads 20x for 1 unit with a Qty hint of 3, above 70450's 13.61x; the summary must
  // not crown an unconfirmed line.
  const items = ANALYZE_OK.line_items.map((li) => (li.code === "85025" ? { ...li, charged: 155.4, overcharge_multiple: 20, units_hint: 3 } : li));
  mockApi(page, "analyze", { json: { ...ANALYZE_OK, line_items: items } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByText(/First confirm the units on the line marked Check units/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Generate dispute letter" })).toHaveCount(0);
  await expect(page.getByText("code 70450")).toBeVisible();

  const row = page.getByRole("region", { name: /Line items compared/ }).locator("tbody tr", { hasText: "85025" });
  await row.getByRole("button", { name: "It's 1 unit" }).click();
  await expect(row).toContainText("Far above reference"); // confirmed at 1 unit
  await expect(page.getByRole("button", { name: "Generate dispute letter" })).toBeVisible();
});

test("the bracket tip only appears when the letter has brackets", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office,\n\nSincerely,\nJane" } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await draftLetter(page);
  await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
  await expect(page.getByText(/square brackets/)).toHaveCount(0);
  await page.getByLabel("Generated dispute letter").fill("Dear [Provider Name],");
  await expect(page.getByText(/replace anything in \[square brackets\]/)).toBeVisible();
  await expect(page.getByText("Each new draft counts toward your 5 letters an hour.")).toBeVisible();
});

test("while analyzing, a visible status box explains the wait", async ({ page }) => {
  await page.clock.install();
  page.route("**/api/analyze", () => {});
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByText(/usually 5 to 20 seconds, longer if the server has been idle/)).toBeVisible();
  await page.clock.runFor(9000);
  await expect(page.getByText(/starting up, which can take up to 2 minutes\. Keep this page open/)).toBeVisible();
});

test("an uploaded bill's letter waits until the units are confirmed as checked", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  const letterCalls = mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const button = page.getByRole("button", { name: "Generate dispute letter" });
  await expect(button).toBeDisabled();
  await page.getByLabel(/I checked each line's Units/).check();
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
  expect(letterCalls).toHaveLength(1);
});

test("files that aren't PNG, JPEG or PDF are refused before upload", async ({ page }) => {
  const calls = mockApi(page, "analyze", { json: ANALYZE_OK });
  await upload(page, { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.getByRole("alert")).toContainText("That file type isn't supported");
  await page.getByRole("button", { name: "Analyze bill" }).click();
  expect(calls).toHaveLength(0);
});

test("switching to typed-in codes after an empty result drops the failed file", async ({ page }) => {
  mockApi(page, "analyze", { json: { status: "ok", request_id: "e2e", line_items: [], line_items_found: 0 } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await page.getByRole("button", { name: "Type the codes in instead" }).click();
  await expect(page.getByText(/Selected:/)).toHaveCount(0);
});

test("Try another file analyzes the new file straight away", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/analyze", (r) => {
    calls += 1;
    return r.fulfill({ json: calls === 1 ? { status: "ok", request_id: "e2e", line_items: [], line_items_found: 0 } : ANALYZE_OK });
  });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Try another file" }).click();
  await (await chooser).setFiles({ ...BILL, name: "better.png" });
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  expect(calls).toBe(2);
});

test("Draft again sits below the letter, apart from Copy, Download and Print", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await draftLetter(page);
  const letterBox = await page.getByLabel("Generated dispute letter").boundingBox();
  const again = await page.getByRole("button", { name: "Draft again" }).boundingBox();
  const copy = await page.getByRole("button", { name: "Copy", exact: true }).boundingBox();
  expect(again.y).toBeGreaterThan(letterBox.y + letterBox.height);
  expect(copy.y).toBeLessThan(letterBox.y);
  await expect(page.getByRole("button", { name: "Generate dispute letter" })).toHaveCount(0);
});
