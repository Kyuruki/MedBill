import { writeFile } from "node:fs/promises";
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
  // Only the lines the letter can argue: not Near (85025) or Unverified (99999).
  expect(sent.line_items).toEqual([
    { code: "99213", charged: 250, units: 1 },
    { code: "70450", charged: 1450, units: 1 },
  ]);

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
  await page.goto("/analyze");
  await page.locator('input[type="file"]').setInputFiles({ name: "huge.png", mimeType: "image/png", buffer: Buffer.alloc(4 * 1024 * 1024 + 1) });

  await expect(page.getByRole("alert")).toContainText("That file is too large to upload");
  await expect(page.getByRole("button", { name: "Analyze bill" })).toBeDisabled();
  await page.waitForTimeout(300); // long enough for an unwanted upload to start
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

// Without a letter, the results print: everything they say, and none of the page's controls.
async function expectNoControlsPrinted(page) {
  await expect(page.getByText(/PNG, JPEG, or PDF/)).toBeHidden();
  await expect(page.getByText("See a sample analysis")).toBeHidden();
  await expect(page.getByText("Type the codes in yourself")).toBeHidden();
  await expect(page.locator("#manual-entry")).toBeHidden();
  await expect(page.locator("main button").filter({ visible: true })).toHaveCount(0);
}

for (const [label, viewport] of [["wide", { width: 1280, height: 800 }], ["narrow", { width: 390, height: 844 }]]) {
  test(`printing results on ${label} paper leaves out the controls and keeps what they say`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const [first, ...rest] = ANALYZE_OK.line_items;
    mockApi(page, "analyze", { json: { ...ANALYZE_OK, line_items: [{ ...first, units_hint: 3 }, ...rest] } });
    await upload(page);
    await page.getByRole("button", { name: "Analyze bill" }).click();
    const units = page.getByLabel("Units for 70450").filter({ visible: true });
    await units.fill("2");
    await page.getByText("What the labels mean").click(); // closed on screen, still needed on paper
    const meaning = page.getByText("5× or more. An outlier worth questioning.");
    await expect(meaning).toBeHidden();

    await page.emulateMedia({ media: "print" });
    await expectNoControlsPrinted(page);
    await expect(page.getByText(/is an informational tool, not legal/).filter({ visible: true })).toHaveCount(1);
    await expect(page.getByText("Analysis complete: 4 line items, 3 checked against CMS rates.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
    await expect(page.getByText("Check the units on each line")).toBeVisible();
    await expect(meaning).toBeVisible();
    await expect(units).toHaveValue("2");
    await expect(units).toBeVisible();
    await expect(page.getByText("2 × $106.55").filter({ visible: true })).toHaveCount(1);
    await expect(page.getByText(/Your bill may show 3 units on this line/).filter({ visible: true })).toHaveCount(1);
    await expect(page.getByText(/We don't have a Medicare rate we can fairly compare/).filter({ visible: true })).toHaveCount(1);

    // On a long bill, a page break falls between lines and never through one.
    const lines = page.getByLabel(/Line items compared/).filter({ visible: true }).locator("tbody tr, li");
    await expect(lines).toHaveCount(4);
    for (const line of await lines.all()) await expect(line).toHaveCSS("break-inside", "avoid");
    // Nor between the table's heading and its first line.
    await expect(page.locator("tbody")).toHaveCSS("break-before", "avoid");

    // Back on screen, nothing has changed.
    await page.emulateMedia({ media: "screen" });
    await expect(page.getByText(/PNG, JPEG, or PDF/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Use 3 units" })).toBeVisible();
    await expect(meaning).toBeHidden();
  });
}

// Letter and A4 paper with ordinary margins is 640 to 720 pixels wide, just enough for the table layout.
test("printed results fit the paper, with nothing cut off at the right", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  await page.emulateMedia({ media: "print" });
  for (const width of [640, 650, 672, 700, 740]) {
    await page.setViewportSize({ width, height: 900 });
    const spill = await page.locator("table").evaluate((t) => {
      const paper = document.documentElement.clientWidth;
      return Math.max(t.parentElement.scrollWidth - t.parentElement.clientWidth, t.getBoundingClientRect().right - paper);
    });
    expect(spill, `${width}px`).toBeLessThanOrEqual(1);
  }
  await expect(page.locator("details")).toHaveCSS("break-inside", "avoid");
});

test("printing a sample, typed codes or an empty result leaves out the controls", async ({ page }) => {
  mockApi(page, "lookup", { json: { ...ANALYZE_OK, line_items: [ANALYZE_OK.line_items[0]], line_items_found: 1 } });
  mockApi(page, "analyze", { json: { status: "ok", line_items: [], line_items_found: 0 } });
  await page.goto("/analyze");
  await page.emulateMedia({ media: "print" });
  await expect(page.getByText(/PNG, JPEG, or PDF/)).toBeVisible(); // nothing to print instead yet
  await page.emulateMedia({ media: "screen" });

  await page.getByRole("button", { name: "See a sample analysis" }).click();
  await page.emulateMedia({ media: "print" });
  await expect(page.getByText(/Illustrative charges, not a real bill/)).toBeVisible();
  await expectNoControlsPrinted(page);

  await page.emulateMedia({ media: "screen" });
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await page.getByLabel("Code", { exact: true }).fill("99213");
  await page.getByLabel("Amount charged").fill("250");
  await page.getByRole("button", { name: "Check these codes" }).click();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  await page.getByLabel("Amount charged").fill("300");
  await page.emulateMedia({ media: "print" });
  await expectNoControlsPrinted(page);
  await expect(page.getByRole("cell", { name: "$250.00" })).toBeVisible();
  await expect(page.getByText(/You changed the codes, so the results below/)).toBeVisible();

  await page.emulateMedia({ media: "screen" });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("heading", { name: "No billing lines found" })).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expectNoControlsPrinted(page);
  await expect(page.getByText(/patient portal/)).toBeVisible();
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
  await page.getByRole("region", { name: /Line items compared/ }).getByLabel("Units for 70450").fill("3"); // 4.54x

  await draftLetter(page);
  await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
  // 99213 is Near at 2 units, so it's out; 70450 goes with its units.
  expect(letterCalls[0].postDataJSON().line_items).toEqual([{ code: "70450", charged: 1450, units: 3 }]);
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

test("a failed redraft keeps the edited letter and shows why by the button", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  mockApi(page, "analyze", { json: ANALYZE_OK });
  const drafted = Array.from({ length: 30 }, (_, i) => `Made-up line ${i + 1}`).join("\n");
  let answer = (r) => r.fulfill({ json: { status: "ok", letter: drafted } });
  await page.route("**/api/generate-letter", (r) => answer(r));
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await draftLetter(page);
  const letter = page.getByLabel("Generated dispute letter");
  const edited = `${drafted}\nMy own edit`;
  await letter.fill(edited);

  let fail;
  answer = (r) => void (fail = () => r.fulfill({ status: 429, json: { detail: "You've reached the dispute-letter limit for now." } }));
  let asked = 0;
  page.on("dialog", (d) => {
    asked += 1;
    d.accept();
  });
  const again = page.getByRole("button", { name: "Draft again" });
  await again.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => Boolean(fail)).toBe(true);
  await expect(letter).toHaveValue(edited);
  await expect(letter).not.toBeEditable(); // the new draft would overwrite anything typed now
  await fail();

  await expect(page.getByRole("alert").getByText(/dispute-letter limit/)).toBeInViewport();
  await expect(letter).toHaveValue(edited);
  await expect(letter).toBeEditable();

  // Still counts as edited, so the next try asks again; when it works, focus lands on the new letter.
  answer = (r) => r.fulfill({ json: { status: "ok", letter: "A new draft." } });
  await again.click();
  await expect(letter).toHaveValue("A new draft.");
  await expect(letter).toBeFocused();
  expect(asked).toBe(2);
});

// Holds each letter request until the test answers it, so it can act while one is running.
async function heldLetters(page) {
  const held = [];
  await page.route("**/api/generate-letter", (r) => void held.push(r));
  return {
    count: () => held.length,
    fail: () => held.at(-1).fulfill({ status: 500, json: { detail: "The letter service is busy." } }),
    succeed: (letter) => held.at(-1).fulfill({ json: { status: "ok", letter } }),
  };
}

test("a failed draft leaves keyboard focus on its button, and Enter retries", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  const letters = await heldLetters(page);
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await page.getByLabel(/I checked each line's Units/).check();
  const error = page.getByText("The letter service is busy.");
  const letter = page.getByLabel("Generated dispute letter");

  let sent = 0;
  for (const name of ["Generate dispute letter", "Draft again"]) {
    const button = page.getByRole("button", { name });
    await button.focus();
    await page.keyboard.press("Enter");
    await expect.poll(letters.count).toBe(++sent);
    await expect(page.getByRole("button", { name: "Drafting…" })).toBeDisabled();
    await page.keyboard.press("Enter"); // already drafting: must not send another
    await letters.fail();
    await expect(error).toBeVisible();
    await expect(button).toBeFocused();
    expect(letters.count()).toBe(sent);

    await page.keyboard.press("Enter");
    await expect.poll(letters.count).toBe(++sent);
    await letters.succeed(`Letter ${sent}`);
    await expect(letter).toHaveValue(`Letter ${sent}`);
    await expect(letter).toBeFocused();
    await expect(error).toHaveCount(0);
  }
});

test("a draft that finishes doesn't pull focus from where the person moved to", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  const letters = await heldLetters(page);
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await draftLetter(page);
  await expect.poll(letters.count).toBe(1);
  const field = page.getByLabel("Provider name");
  const letter = page.getByLabel("Generated dispute letter");
  await field.focus();
  await letters.succeed("First letter");
  await expect(letter).toHaveValue("First letter");
  await expect(field).toBeFocused();

  const again = page.getByRole("button", { name: "Draft again" });
  await again.click();
  await expect.poll(letters.count).toBe(2);
  await field.focus();
  await letters.fail();
  await expect(page.getByText("The letter service is busy.")).toBeVisible();
  await expect(field).toBeFocused();

  await again.click();
  await expect.poll(letters.count).toBe(3);
  await field.focus();
  await letters.succeed("Third letter");
  await expect(letter).toHaveValue("Third letter");
  await expect(field).toBeFocused();
});

test("on a phone, a redraft error below the fold scrolls into view, unless the person scrolled away", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  mockApi(page, "analyze", { json: ANALYZE_OK });
  const letters = await heldLetters(page);
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await draftLetter(page);
  await expect.poll(letters.count).toBe(1);
  await letters.succeed("Dear Billing Office,");
  const again = page.getByRole("button", { name: "Draft again" });
  await again.focus();
  await again.evaluate((el) => el.scrollIntoView({ block: "end" })); // the button is the last thing on screen
  await page.keyboard.press("Enter");
  await expect.poll(letters.count).toBe(2);
  await letters.fail();
  const error = page.getByText("The letter service is busy.");
  await expect(error).toBeInViewport({ ratio: 1 });
  await expect(again).toBeInViewport({ ratio: 1 });

  await page.keyboard.press("Enter");
  await expect.poll(letters.count).toBe(3);
  await page.evaluate(() => window.scrollTo(0, 300));
  await letters.fail();
  await expect(error).toBeVisible();
  await page.waitForTimeout(300); // long enough for an unwanted scroll to show
  expect(await page.evaluate(() => window.scrollY)).toBe(300);
});

test("the letter looks locked while a new draft is on its way", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  const letters = await heldLetters(page);
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await draftLetter(page);
  await expect.poll(letters.count).toBe(1);
  await letters.succeed("Dear Billing Office,");
  const letter = page.getByLabel("Generated dispute letter");
  const color = () => letter.evaluate((el) => getComputedStyle(el).color);
  const editable = await color();
  await page.getByRole("button", { name: "Draft again" }).click();
  await expect(letter).not.toBeEditable();
  expect(await color()).not.toBe(editable);
  const { violations } = await new AxeBuilder({ page }).include("textarea").withRules(["color-contrast"]).analyze();
  expect(violations).toEqual([]);
  await letters.fail();
  await expect(letter).toBeEditable();
  expect(await color()).toBe(editable);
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
  await page.goto("/analyze");
  await page.locator('input[type="file"]').setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.getByRole("alert")).toContainText("That file type isn't supported");
  await expect(page.getByRole("button", { name: "Analyze bill" })).toBeDisabled();
  await page.waitForTimeout(300); // long enough for an unwanted upload to start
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

const line = (code, charged, rate, extra = {}) => ({
  code, charged, units: 1, found_in_fee_schedule: true, rate_source: "physician_fee_schedule", medicare_rate: rate,
  overcharge_amount: +(charged - rate).toFixed(2), overcharge_multiple: +(charged / rate).toFixed(2), ...extra,
});
const result = (line_items, request_id = "e2e") => ({ status: "ok", request_id, line_items, line_items_found: line_items.length });

test("changing units after drafting flags the letter as out of date and keeps the edits", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await draftLetter(page);
  const letter = page.getByLabel("Generated dispute letter");
  await letter.fill("My edited letter.");
  const warning = page.getByText(/figures no longer match your results/);
  await expect(warning).toHaveCount(0);

  const table = page.getByRole("region", { name: /Line items compared/ });
  await table.getByLabel("Units for 85025").fill("2"); // Near, so it was never in the letter
  await expect(warning).toHaveCount(0);
  await table.getByLabel("Units for 70450").fill("3");
  await expect(warning).toBeVisible();
  await expect(letter).toHaveValue("My edited letter.");
  await table.getByLabel("Units for 70450").fill("1"); // back to what was drafted
  await expect(warning).toHaveCount(0);

  // Nothing left to argue: say so, and don't offer a redraft that can't work.
  await table.getByLabel("Units for 70450").fill("14");
  await table.getByLabel("Units for 99213").fill("2");
  await expect(page.getByText(/no charge is 2× or more any longer/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Draft again" })).toHaveCount(0);
  await expect(letter).toHaveValue("My edited letter.");
});

test("changing your details after drafting, or while drafting, flags the letter", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  let answer;
  await page.route("**/api/generate-letter", (r) => void (answer = () => r.fulfill({ json: { status: "ok", letter: "From Alice Example" } })));
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const name = page.getByLabel("Your name");
  await name.fill("Alice Example");
  await draftLetter(page);
  await expect.poll(() => Boolean(answer)).toBe(true);
  await name.fill("Bob Example"); // the request already left with Alice
  await answer();
  await expect(page.getByLabel("Generated dispute letter")).toHaveValue("From Alice Example");
  const warning = page.getByText(/You changed your details after it was drafted/);
  await expect(warning).toBeVisible();
  await name.fill("Alice Example "); // back to what was sent; spaces don't count
  await expect(warning).toHaveCount(0);
  await page.getByLabel("Account number").fill("A-1");
  await expect(warning).toBeVisible();
});

test("a new bill starts with an empty letter form; redrafting the same bill keeps it", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  const letterCalls = mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const fields = ["Your name", "Provider name", "Account number", "Statement date"];
  for (const f of fields) await page.getByLabel(f).fill(`made-up ${f}`);
  await draftLetter(page);
  await page.getByRole("button", { name: "Draft again" }).click();
  await expect.poll(() => letterCalls.length).toBe(2);
  expect(letterCalls[1].postDataJSON().patient_name).toBe("made-up Your name");

  await page.locator('input[type="file"]').setInputFiles({ ...BILL, name: "someone-else.png" });
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  for (const f of fields) await expect(page.getByLabel(f)).toHaveValue("");
});

test.describe("late in the evening in the US", () => {
  test.use({ timezoneId: "America/Los_Angeles" });
  test("the letter is sent the person's date, not tomorrow's", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-03-05T05:30:00Z")); // 9:30 pm on March 4 there
    mockApi(page, "analyze", { json: ANALYZE_OK });
    const letterCalls = mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
    await upload(page);
    await page.getByRole("button", { name: "Analyze bill" }).click();
    await draftLetter(page);
    await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
    expect(letterCalls[0].postDataJSON().letter_date).toBe("2026-03-04");
  });
});

test("letter details stop at the length the letter can use, where the person can see it", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  for (const f of ["Your name", "Provider name", "Account number", "Statement date"]) {
    await page.getByLabel(f).focus();
    await page.keyboard.insertText("x".repeat(205));
    await expect(page.getByLabel(f)).toHaveValue("x".repeat(200));
  }
});

test("a letter that arrives after switching bills is dropped", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  let answer;
  await page.route("**/api/generate-letter", (r) => void (answer = () => r.fulfill({ json: { status: "ok", letter: "For the first bill." } })));
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await draftLetter(page);
  await expect.poll(() => Boolean(answer)).toBe(true);
  await page.locator('input[type="file"]').setInputFiles({ ...BILL, name: "second.png" });
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  const arrived = page.waitForResponse("**/api/generate-letter");
  await answer();
  await arrived;
  await expect(page.getByRole("button", { name: "Generate dispute letter" })).toBeVisible();
  await expect(page.getByLabel("Generated dispute letter")).toHaveCount(0);
});

test("a bill with more than 50 lines can still get a letter", async ({ page }) => {
  const near = Array.from({ length: 60 }, () => line("99213", 100, 91));
  mockApi(page, "analyze", { json: result([...near, line("70450", 1450, 106.55)]) });
  const letterCalls = mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByText(/covers up to 50 charges/)).toHaveCount(0);
  await draftLetter(page);
  await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
  expect(letterCalls[0].postDataJSON().line_items).toEqual([{ code: "70450", charged: 1450, units: 1 }]);
});

test("with more than 50 charges to argue, the letter takes the 50 highest and says so first", async ({ page }) => {
  mockApi(page, "analyze", { json: result(Array.from({ length: 53 }, (_, i) => line("99213", 300 + i, 100))) });
  const letterCalls = mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByText(/covers up to 50 charges, and 53 of yours qualify/)).toBeVisible();
  await draftLetter(page);
  await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
  const charged = letterCalls[0].postDataJSON().line_items.map((li) => li.charged);
  expect(charged).toHaveLength(50);
  expect(Math.min(...charged)).toBe(303); // the three lowest are left out
  expect(charged).toEqual([...charged].sort((a, b) => a - b)); // still in bill order
});

test("typed amounts: only real thousands separators are accepted", async ({ page }) => {
  const calls = mockApi(page, "lookup", { json: result([line("99213", 1250, 97.78)]) });
  await page.goto("/analyze");
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await page.getByLabel("Code").fill("99213");
  const amount = page.getByLabel("Amount charged");
  for (const bad of ["12,50", "1,2,3", "1,25.00", "12 50", ",250", "1250,00", "1.250,00"]) {
    await amount.fill(bad);
    await page.getByRole("button", { name: "Check these codes" }).click();
    await expect(amount, bad).toHaveAttribute("aria-invalid", "true");
  }
  expect(calls).toHaveLength(0);
  for (const [good, sent] of [["1,250.00", 1250], ["$1,250", 1250], [" $ 1250.5 ", 1250.5], ["1,234,567.89", 1234567.89]]) {
    const before = calls.length;
    await amount.fill(good);
    await page.getByRole("button", { name: "Check these codes" }).click();
    await expect.poll(() => calls.length, { message: good }).toBe(before + 1);
    expect(calls[before].postDataJSON().line_items[0].charged).toBe(sent);
    await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  }
});

test("the highest multiple shows even when every charge is below Medicare", async ({ page }) => {
  mockApi(page, "analyze", { json: result([line("99213", 50, 97.78), line("85025", 3, 7.77)]) });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const stat = page.locator("dl").first();
  await expect(stat).toContainText("0.51×");
  await expect(stat).toContainText("code 99213");
});

test("a comparison that rounds to 0.00× still shows as the highest", async ({ page }) => {
  mockApi(page, "analyze", { json: result([line("99213", 0.01, 97.78)]) });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.locator("dl").first()).toContainText("0.00×");
});

test("opening the analyzer wakes the server once and sends nothing", async ({ page }) => {
  const calls = mockApi(page, "warm", { status: 204, body: "" });
  await page.goto("/analyze");
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0].method()).toBe("POST");
  expect(calls[0].postData()).toBeNull();
  await page.getByRole("button", { name: "See a sample analysis" }).click();
  expect(calls).toHaveLength(1);
});

// Holds each analysis until the test answers it, so it can pick another file while one is running.
async function heldAnalyses(page) {
  const held = [];
  await page.route("**/api/analyze", (r) => void held.push(r));
  return held;
}

test("results for one bill never appear under another file picked while it was being read", async ({ page }) => {
  const held = await heldAnalyses(page);
  await upload(page);
  const analyze = page.getByRole("button", { name: "Analyze bill" });
  await analyze.click();
  await expect.poll(() => held.length).toBe(1);

  // Wrong bill: pick the right one without waiting. It can be analyzed straight away.
  await page.locator('input[type="file"]').setInputFiles({ ...BILL, name: "right-bill.png" });
  await expect(page.getByText("right-bill.png")).toBeVisible();
  await expect(analyze).toBeEnabled();
  await expect(page.getByText("Analyzing your bill…")).toHaveCount(0);

  await analyze.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => held.length).toBe(2);
  const arrived = page.waitForResponse("**/api/analyze");
  await held[0].fulfill({ json: ANALYZE_OK });
  await (await arrived).finished();
  await page.waitForTimeout(300); // long enough for the late reply to show
  await expect(page.getByRole("heading", { name: "Your results" })).toHaveCount(0);
  await expect(page.getByText("Analyzing your bill…")).toBeVisible(); // still reading the right one

  await held[1].fulfill({ json: result([line("85025", 12, 7.77)], "right") });
  await expect(page.getByRole("heading", { name: "Your results" })).toBeFocused();
  await expect(page.getByText("Analysis complete: 1 line item, 1 checked against CMS rates.")).toBeVisible();
});

test("a late error for one bill isn't shown against another file", async ({ page }) => {
  const held = await heldAnalyses(page);
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect.poll(() => held.length).toBe(1);
  await page.locator('input[type="file"]').setInputFiles({ ...BILL, name: "right-bill.png" });
  const arrived = page.waitForResponse("**/api/analyze");
  await held[0].fulfill({ status: 400, json: { detail: "PDF has too many pages. Maximum is 30." } });
  await (await arrived).finished();
  await page.waitForTimeout(300);
  await expect(page.getByText("right-bill.png")).toBeVisible();
  await expect(page.getByText(/too many pages/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Analyze bill" })).toBeEnabled();
});

test("a late reply for typed-in codes doesn't replace what the person opened since", async ({ page }) => {
  let answer;
  await page.route("**/api/lookup", (r) => void (answer = () => r.fulfill({ json: result([line("99213", 250, 91)]) })));
  await page.goto("/analyze");
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await page.getByLabel("Code").fill("99213");
  await page.getByLabel("Amount charged").fill("250");
  await page.getByRole("button", { name: "Check these codes" }).click();
  await expect.poll(() => Boolean(answer)).toBe(true);
  await page.getByRole("button", { name: "See a sample analysis" }).click();
  const arrived = page.waitForResponse("**/api/lookup");
  await answer();
  await (await arrived).finished();
  await page.waitForTimeout(300);
  await expect(page.getByRole("heading", { name: "Sample results" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Check these codes" })).toBeEnabled();
});

// Holds each lookup, like heldAnalyses, with one typed-in line already sent.
async function heldLookup(page) {
  const held = [];
  await page.route("**/api/lookup", (r) => void held.push(r));
  await page.goto("/analyze");
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await page.getByLabel("Code").fill("99213");
  await page.getByLabel("Amount charged").fill("250");
  await page.getByRole("button", { name: "Check these codes" }).click();
  await expect.poll(() => held.length).toBe(1);
  return held;
}

for (const [kind, reply] of [
  ["results", { json: result([line("99213", 250, 91)], "old") }],
  ["errors", { status: 500, json: { detail: "The old check failed." } }],
]) {
  test(`editing typed-in codes while they're checked drops the ${kind} for the old ones`, async ({ page }) => {
    const held = await heldLookup(page);
    const amount = page.getByLabel("Amount charged");
    await amount.focus();
    await page.keyboard.press("End");
    await page.keyboard.type("0.50");
    await expect(amount).toHaveValue("2500.50");
    await expect(amount).toBeFocused();
    await expect(page.getByText("Checking your codes…")).toHaveCount(0);

    const arrived = page.waitForResponse("**/api/lookup");
    await held[0].fulfill(reply);
    await (await arrived).finished();
    await page.waitForTimeout(300); // long enough for the late reply to show
    await expect(page.getByRole("heading", { name: "Your results" })).toHaveCount(0);
    await expect(page.getByText("The old check failed.")).toHaveCount(0);
    await expect(amount).toHaveValue("2500.50");
    await expect(amount).toBeFocused();

    await page.keyboard.press("Enter");
    await expect.poll(() => held.length).toBe(2);
    expect(held[1].request().postDataJSON().line_items).toEqual([{ code: "99213", charged: 2500.5, units: 1 }]);
    await held[1].fulfill({ json: result([line("99213", 2500.5, 91)], "new") });
    await expect(page.getByRole("heading", { name: "Your results" })).toBeFocused();
    await expect(page.locator("dl").first()).toContainText("$2,500.50");
  });
}

test("adding or removing a line while codes are checked drops that check too", async ({ page }) => {
  const held = await heldLookup(page);
  const checking = page.getByText("Checking your codes…");
  await expect(checking).toBeVisible();
  await page.getByRole("button", { name: "Add another line" }).click();
  await expect(checking).toHaveCount(0);
  await expect(page.getByLabel("Code (line 2)")).toBeFocused();
  await page.getByLabel("Code (line 2)").fill("85025");
  await page.getByLabel("Amount charged").nth(1).fill("12");
  await page.getByRole("button", { name: "Check these codes" }).click();
  await expect.poll(() => held.length).toBe(2);
  await expect(checking).toBeVisible();
  await page.getByRole("button", { name: "Remove line 2" }).click();
  await expect(checking).toHaveCount(0);
  await expect(page.getByLabel("Code")).toHaveValue("99213");
});

test("removing a typed-in line moves keyboard focus to the next line, or the one before", async ({ page }) => {
  await page.goto("/analyze");
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  for (const code of ["99213", "80053", "85025"]) {
    if (code !== "99213") await page.getByRole("button", { name: "Add another line" }).click();
    await page.getByLabel("Code").last().fill(code);
  }
  const focused = page.locator("input:focus");
  await page.getByRole("button", { name: "Remove line 2" }).press("Enter");
  await expect(focused).toHaveValue("85025");
  await page.getByRole("button", { name: "Remove line 2" }).press("Enter");
  await expect(focused).toHaveValue("99213");
});

test("a failed code check leaves keyboard focus on its button, and Enter retries", async ({ page }) => {
  const held = await heldLookup(page);
  await expect(page.getByRole("button", { name: "Checking…" })).toBeDisabled();
  await page.keyboard.press("Enter"); // already checking: must not send another
  await held[0].fulfill({ status: 500, json: { detail: "The check failed." } });
  await expect(page.getByText("The check failed.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Check these codes" })).toBeFocused();
  expect(held).toHaveLength(1);
  await page.keyboard.press("Enter");
  await expect.poll(() => held.length).toBe(2);
});

test("clearing the chosen file while it's being read drops its results", async ({ page }) => {
  const held = await heldAnalyses(page);
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect.poll(() => held.length).toBe(1);
  await page.locator('input[type="file"]').setInputFiles([]); // what some browsers do when the picker is cancelled
  await expect(page.getByText(/Selected:/)).toHaveCount(0);
  await expect(page.getByText("Analyzing your bill…")).toHaveCount(0);
  const arrived = page.waitForResponse("**/api/analyze");
  await held[0].fulfill({ json: ANALYZE_OK });
  await (await arrived).finished();
  await page.waitForTimeout(300);
  await expect(page.getByRole("heading", { name: "Your results" })).toHaveCount(0);
});

const NOTES = { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") };
const HUGE = { name: "huge.png", mimeType: "image/png", buffer: Buffer.alloc(4 * 1024 * 1024 + 1) };

// Drops a small made-up file on the upload box.
async function dropFile(page, { name, mimeType, content = "made up", lastModified = Date.now() }) {
  const dataTransfer = await page.evaluateHandle(([n, type, text, modified]) => {
    const dt = new DataTransfer();
    dt.items.add(new File([text], n, { type, lastModified: modified }));
    return dt;
  }, [name, mimeType, content, lastModified]);
  await page.locator("label", { hasText: "PNG, JPEG, or PDF" }).dispatchEvent("drop", { dataTransfer });
}

test("a refused file shows its error and leaves the results, units and edited letter alone", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const units = page.getByRole("region", { name: /Line items compared/ }).getByLabel("Units for 70450");
  await units.fill("3");
  await page.getByLabel("Your name").fill("Made-up Name");
  await draftLetter(page);
  const letter = page.getByLabel("Generated dispute letter");
  await letter.fill("My edited letter.");

  const picker = page.locator('input[type="file"]');
  for (const [refuse, error] of [
    [() => picker.setInputFiles(NOTES), "notes.txt: That file type isn't supported"],
    [() => picker.setInputFiles(HUGE), "huge.png: That file is too large to upload"],
    [() => dropFile(page, NOTES), "notes.txt: That file type isn't supported"],
  ]) {
    await refuse();
    await expect(page.getByRole("alert").filter({ hasText: error })).toBeVisible();
    await expect(page.getByText("Selected: bill.png")).toBeVisible(); // still the file the results came from
    await expect(units).toHaveValue("3");
    await expect(page.getByLabel("Your name")).toHaveValue("Made-up Name");
    await expect(letter).toHaveValue("My edited letter.");
  }
});

test("a refused file doesn't interrupt the bill being read", async ({ page }) => {
  const held = await heldAnalyses(page);
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect.poll(() => held.length).toBe(1);
  await page.locator('input[type="file"]').setInputFiles(NOTES);
  await expect(page.getByRole("alert")).toContainText("notes.txt: That file type isn't supported");
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
  await expect(page.getByText("Analyzing your bill…")).toBeVisible();
  await held[0].fulfill({ json: ANALYZE_OK });
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
});

for (const [file, reason] of [[NOTES, "That file type isn't supported"], [HUGE, "That file is too large to upload"]]) {
  for (const how of ["picked", "dropped"]) {
    test(`on an empty page, ${file.name} ${how} is refused by name and not selected`, async ({ page }) => {
      const calls = mockApi(page, "analyze", { json: ANALYZE_OK });
      await page.goto("/analyze");
      if (how === "picked") await page.locator('input[type="file"]').setInputFiles(file);
      else await dropFile(page, { ...file, content: "x".repeat(file.buffer.length) });
      await expect(page.getByRole("alert")).toContainText(`${file.name}: ${reason}`);
      await expect(page.getByText(/Selected:/)).toHaveCount(0);
      const analyze = page.getByRole("button", { name: "Analyze bill" });
      await expect(analyze).toBeDisabled();
      expect(calls).toHaveLength(0);

      // A good file afterwards clears the refusal and can be analyzed.
      await page.locator('input[type="file"]').setInputFiles(BILL);
      await expect(page.getByText("Selected: bill.png")).toBeVisible();
      await expect(page.getByRole("alert")).toBeEmpty();
      await analyze.click();
      await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
      expect(calls).toHaveLength(1);
    });
  }
}

test("a refused file doesn't replace a bill that's chosen but not analyzed yet", async ({ page }) => {
  await upload(page);
  await page.locator('input[type="file"]').setInputFiles(NOTES);
  await expect(page.getByRole("alert")).toContainText("notes.txt: That file type isn't supported");
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
  await expect(page.getByRole("button", { name: "Analyze bill" })).toBeEnabled();
});

test("the status line shortens a very long file name", async ({ page }) => {
  const long = { ...SAME, name: `March ${"scan ".repeat(45)}page 2.png` };
  const short = "March scan scan scan s…scan page 2.png";
  const status = page.locator('[aria-live="polite"]').first();
  const lookups = await heldLookup(page);
  await dropFile(page, long);
  await expect(status).toHaveText(`Stopped checking your codes because you chose ${short}.`);
  await lookups[0].abort();

  const held = await heldAnalyses(page);
  const analyze = page.getByRole("button", { name: "Analyze bill" });
  await analyze.click();
  await expect.poll(() => held.length).toBe(1);
  await held[0].fulfill({ json: ANALYZE_OK });
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  await dropFile(page, long);
  await expect(status).toContainText(`${short} is already open, so nothing was cleared.`);
  await analyze.click();
  await expect.poll(() => held.length).toBe(2);
  await held[1].fulfill({ status: 500, json: { detail: "The analysis failed." } });
  await expect(status).toHaveText(`Your earlier results for ${short} are still below.`);
});

test("a refused file isn't shown as selected above sample results", async ({ page }) => {
  await page.goto("/analyze");
  await page.getByRole("button", { name: "See a sample analysis" }).click();
  await page.locator('input[type="file"]').setInputFiles(NOTES);
  await expect(page.getByText("notes.txt: That file type isn't supported")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sample results" })).toBeVisible();
  await expect(page.getByText(/Selected:/)).toHaveCount(0);
});

for (const how of ["picked", "dropped"]) {
  test(`after cancelling "Try another file", a file ${how} later waits for Analyze`, async ({ page }) => {
    const calls = mockApi(page, "analyze", { json: result([]) });
    await upload(page);
    await page.getByRole("button", { name: "Analyze bill" }).click();
    let chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Try another file" }).click();
    await chooser; // closed without choosing anything

    const later = { ...BILL, name: "later.png" };
    if (how === "picked") {
      chooser = page.waitForEvent("filechooser");
      await page.getByText("Choose a different file").click();
      await (await chooser).setFiles(later);
    } else await dropFile(page, later);
    await expect(page.getByText("Selected: later.png")).toBeVisible();
    await page.waitForTimeout(300); // long enough for an unwanted upload to start
    expect(calls).toHaveLength(1);
    await page.getByRole("button", { name: "Analyze bill" }).click();
    await expect.poll(() => calls.length).toBe(2);
  });
}

for (const width of [390, 1280]) {
  test(`a very long file name wraps instead of widening the page at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/analyze");
    const name = `${"x".repeat(180)}.png`;
    await page.locator('input[type="file"]').setInputFiles({ ...BILL, name });
    await expect(page.getByText(name)).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

const SAME = { name: "bill.png", mimeType: "image/png", lastModified: 1_700_000_000_000 };

test("dropping the same file again keeps its results, units and edited letter; a different one clears them", async ({ page }) => {
  const calls = mockApi(page, "analyze", { json: ANALYZE_OK });
  mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
  await page.goto("/analyze");
  await dropFile(page, SAME);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const units = page.getByLabel("Units for 70450").filter({ visible: true }); // a card on phones, a table row above that
  await units.fill("3");
  await page.getByLabel("Your name").fill("Made-up Name");
  await draftLetter(page);
  const letter = page.getByLabel("Generated dispute letter");
  await letter.fill("My edited letter.");

  await dropFile(page, NOTES);
  await expect(page.getByText("notes.txt: That file type isn't supported")).toBeVisible();
  await dropFile(page, SAME);
  await expect(page.getByText(/notes.txt/)).toHaveCount(0);
  const kept = page.getByText("bill.png is already open, so nothing was cleared.");
  await expect(kept).toBeVisible();
  await expect(units).toHaveValue("3");
  await expect(page.getByLabel("Your name")).toHaveValue("Made-up Name");
  await expect(letter).toHaveValue("My edited letter.");
  await expect(page.getByText("Selected: bill.png")).toBeVisible();

  // Same name, type and size, but saved at another time: a different bill.
  await dropFile(page, { ...SAME, lastModified: SAME.lastModified + 1000 });
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
  await expect(letter).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Your results" })).toHaveCount(0);
  await expect(kept).toHaveCount(0);
  expect(calls).toHaveLength(1);
});

test("dropping the same file while it's being read doesn't interrupt it", async ({ page }) => {
  const held = await heldAnalyses(page);
  await page.goto("/analyze");
  await dropFile(page, SAME);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect.poll(() => held.length).toBe(1);
  await dropFile(page, SAME);
  await expect(page.getByText("Analyzing your bill…")).toBeVisible();
  await held[0].fulfill({ json: ANALYZE_OK });
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  expect(held).toHaveLength(1);
});

// Picks a file through Chrome's own input code, which, like a person's picker and unlike
// setInputFiles, fires no change event when the input already holds that file.
async function pickFile(page, path) {
  const opened = page.waitForEvent("filechooser");
  await page.locator("label", { hasText: "PNG, JPEG, or PDF" }).click();
  await opened;
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument");
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: 'input[type="file"]' });
  await cdp.send("DOM.setFileInputFiles", { nodeId, files: [path] });
}

test("a file picked before opening the sample can be picked again, and waits for Analyze", async ({ page }, testInfo) => {
  const calls = mockApi(page, "analyze", { json: ANALYZE_OK });
  const path = testInfo.outputPath("bill.png");
  await writeFile(path, BILL.buffer);
  await page.goto("/analyze");
  await pickFile(page, path);
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
  await page.getByRole("button", { name: "See a sample analysis" }).click();
  await expect(page.getByText(/Selected:/)).toHaveCount(0);

  await pickFile(page, path);
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sample results" })).toHaveCount(0);
  await page.waitForTimeout(300); // long enough for an unwanted upload to start
  expect(calls).toHaveLength(0);

  // With results showing, picking it once more keeps them.
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  await pickFile(page, path);
  await page.waitForTimeout(300);
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  expect(calls).toHaveLength(1);
});

test("a refused file leaves a 'no billing lines' result and its file alone", async ({ page }) => {
  mockApi(page, "analyze", { json: result([]) });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const empty = page.getByRole("heading", { name: "No billing lines found" });
  await expect(empty).toBeVisible();
  for (const [file, error] of [
    [NOTES, "notes.txt: That file type isn't supported"],
    [HUGE, "huge.png: That file is too large to upload"],
  ]) {
    await page.locator('input[type="file"]').setInputFiles(file);
    await expect(page.getByRole("alert")).toContainText(error);
    await expect(empty).toBeVisible();
    await expect(page.getByText("Selected: bill.png")).toBeVisible();
  }
});

test("editing after a failed code check clears its error, but not one about a file", async ({ page }) => {
  mockApi(page, "lookup", { status: 500, json: { detail: "The check failed." } });
  await page.goto("/analyze");
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await page.getByLabel("Code").fill("99213");
  const amount = page.getByLabel("Amount charged");
  await amount.fill("250");
  const check = page.getByRole("button", { name: "Check these codes" });
  const failed = page.getByText("The check failed.");
  await check.click();
  await expect(failed).toBeVisible();
  await amount.focus();
  await page.keyboard.press("End");
  await page.keyboard.type("0");
  await expect(failed).toHaveCount(0);
  await expect(amount).toHaveValue("2500");
  await expect(amount).toBeFocused();

  await check.click();
  await expect(failed).toBeVisible();
  await page.getByRole("button", { name: "Add another line" }).click();
  await expect(failed).toHaveCount(0);

  await page.locator('input[type="file"]').setInputFiles(NOTES);
  await amount.first().fill("300");
  await expect(page.getByRole("alert")).toContainText("That file type isn't supported");
});

test("the same error twice in a row is put on the page again, so it's announced, without moving it", async ({ page }) => {
  await page.goto("/analyze");
  await dropFile(page, NOTES);
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("That file type isn't supported");
  // Screen readers announce what's added to an alert, so count that.
  await alert.evaluate((el) => {
    window.added = 0;
    new MutationObserver((changes) => changes.forEach((c) => (window.added += c.addedNodes.length))).observe(el, { childList: true });
  });
  const added = () => page.evaluate(() => window.added);
  const position = () => page.evaluate(() => [window.scrollY, document.querySelector('[role="alert"]').getBoundingClientRect().top]);
  const before = await position();
  await dropFile(page, NOTES);
  await expect.poll(added).toBe(1);
  await expect(alert.locator("p")).toHaveCount(1);
  expect(await position()).toEqual(before);

  // The same from the button: a bill whose analysis fails the same way twice.
  mockApi(page, "analyze", { status: 500, json: { detail: "The analysis failed." } });
  await dropFile(page, SAME);
  const analyze = page.getByRole("button", { name: "Analyze bill" });
  await analyze.focus();
  for (const times of [2, 3]) {
    await page.keyboard.press("Enter");
    await expect.poll(added).toBe(times);
    await expect(alert).toHaveText("The analysis failed.");
    await expect(analyze).toBeFocused();
  }
});

test("choosing a file with a very long name again doesn't widen a phone page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  mockApi(page, "analyze", { json: ANALYZE_OK });
  await page.goto("/analyze");
  const long = { ...SAME, name: `${"x".repeat(180)}.png` };
  await dropFile(page, long);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  await dropFile(page, long);
  await expect(page.getByText(/is already open, so nothing was cleared/)).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

const REPEAT_FAILURES = [
  ["a server error", (r) => r.fulfill({ status: 500, json: { detail: "The analysis failed." } }), "The analysis failed."],
  ["a rate limit", (r) => r.fulfill({ status: 429, headers: { "Retry-After": "600" }, json: { detail: "Too many uploads." } }), "try again in about 10 minutes"],
  ["no signal", (r) => r.abort("internetdisconnected"), "We couldn't reach the server."],
];
const unitsFor = (page, code) => page.getByLabel(`Units for ${code}`).filter({ visible: true }); // a card on phones, a table row above that

// Changes Units, fills in a name, drafts a letter and edits it; returns a check that it's all still there.
async function doWork(page) {
  mockApi(page, "generate-letter", { json: { status: "ok", letter: "Dear Billing Office," } });
  await unitsFor(page, "70450").fill("3");
  await page.getByLabel("Your name").fill("Made-up Name");
  await draftLetter(page);
  await page.getByLabel("Generated dispute letter").fill("My edited letter.");
  return async () => {
    await expect(unitsFor(page, "70450")).toHaveValue("3");
    await expect(page.getByLabel("Your name")).toHaveValue("Made-up Name");
    await expect(page.getByLabel("Generated dispute letter")).toHaveValue("My edited letter.");
  };
}

for (const [why, fail, message] of REPEAT_FAILURES) {
  test(`analyzing the same bill again and failing (${why}) keeps the results, units and edited letter`, async ({ page }) => {
    const held = await heldAnalyses(page);
    await upload(page);
    const analyze = page.getByRole("button", { name: "Analyze bill" });
    await analyze.click();
    await expect.poll(() => held.length).toBe(1);
    await held[0].fulfill({ json: ANALYZE_OK });
    const workIsThere = await doWork(page);

    await analyze.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => held.length).toBe(2);
    await page.keyboard.press("Enter"); // already analyzing: must not send another
    // A new analysis would replace anything changed now, so there's nothing to change.
    await expect(page.getByLabel("Generated dispute letter")).toBeHidden();
    await fail(held[1]);
    await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible();
    await workIsThere();
    await expect(page.getByText("Your earlier results for bill.png are still below.")).toBeVisible();
    await expect(page.getByText(/Analysis complete/)).toHaveCount(0);
    await expect(page.getByText("Selected: bill.png")).toBeVisible();
    await expect(analyze).toBeFocused();
    expect(held).toHaveLength(2);

    // One that works starts afresh, even if the reply carries the same id.
    await page.keyboard.press("Enter");
    await expect.poll(() => held.length).toBe(3);
    await held[2].fulfill({ json: ANALYZE_OK });
    await expect(page.getByRole("heading", { name: "Your results" })).toBeFocused();
    await expect(unitsFor(page, "70450")).toHaveValue("1");
    await expect(page.getByLabel("Your name")).toHaveValue("");
    await expect(page.getByLabel(/I checked each line's Units/)).not.toBeChecked();
    await expect(page.getByLabel("Generated dispute letter")).toHaveCount(0);
    await expect(page.getByText(message)).toHaveCount(0);
  });
}

test("a first analysis that fails leaves keyboard focus on its button", async ({ page }) => {
  mockApi(page, "analyze", { status: 500, json: { detail: "The analysis failed." } });
  await upload(page);
  const analyze = page.getByRole("button", { name: "Analyze bill" });
  await analyze.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("The analysis failed.")).toBeVisible();
  await expect(analyze).toBeFocused();
  await expect(page.getByText(/Your earlier results/)).toHaveCount(0);
});

for (const [which, name, kept] of [["the same", "bill.png", 1], ["a new", "better.png", 0]]) {
  test(`"Try another file" with ${which} file, when it fails, leaves focus on Analyze`, async ({ page }) => {
    const held = await heldAnalyses(page);
    await page.goto("/analyze");
    await dropFile(page, SAME);
    await page.getByRole("button", { name: "Analyze bill" }).click();
    await expect.poll(() => held.length).toBe(1);
    await held[0].fulfill({ json: result([]) });
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Try another file" }).press("Enter");
    await chooser;
    // Hands over the file as the picker would, keeping its saved time.
    await page.locator('input[type="file"]').evaluate((el, [n, f]) => {
      const dt = new DataTransfer();
      dt.items.add(new File(["made up"], n, { type: f.mimeType, lastModified: f.lastModified }));
      el.files = dt.files;
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }, [name, SAME]);
    await expect.poll(() => held.length).toBe(2);
    await held[1].fulfill({ status: 500, json: { detail: "The analysis failed." } });
    await expect(page.getByText("The analysis failed.")).toBeVisible();
    await expect(page.getByText(`Selected: ${name}`)).toBeVisible();
    await expect(page.getByRole("heading", { name: "No billing lines found" })).toHaveCount(kept);
    await expect(page.getByRole("button", { name: "Analyze bill" })).toBeFocused();
  });
}

test("cancelling the file picker while the same bill is analyzed again keeps the earlier work", async ({ page }) => {
  const held = await heldAnalyses(page);
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect.poll(() => held.length).toBe(1);
  await held[0].fulfill({ json: ANALYZE_OK });
  const workIsThere = await doWork(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect.poll(() => held.length).toBe(2);
  await page.locator('input[type="file"]').setInputFiles([]);
  await workIsThere();
});

const EDITED = "You changed the codes, so the results below are for the codes you checked before.";

test("editing typed-in codes after their results says so, until they're checked again", async ({ page }) => {
  mockApi(page, "lookup", { json: result([line("99213", 250, 91)]) });
  await page.goto("/analyze");
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await page.getByLabel("Code").fill("99213");
  await page.getByLabel("Amount charged").fill("250");
  const check = page.getByRole("button", { name: "Check these codes" });
  await check.click();
  await expect(page.getByText(/Analysis complete/)).toBeVisible();
  await page.getByLabel("Amount charged").fill("300");
  await expect(page.getByText(EDITED)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  await check.click();
  await expect(page.getByText(/Analysis complete/)).toBeVisible();
  await expect(page.getByText(EDITED)).toHaveCount(0);
});

test("typed-in codes changed back to the ones checked no longer say they changed", async ({ page }) => {
  mockApi(page, "lookup", { json: result([line("99213", 250, 91)]) });
  await page.goto("/analyze");
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  const code = page.getByLabel(/^Code/).first();
  const amount = page.getByLabel("Amount charged").first();
  const units = page.locator("#manual-entry").getByLabel("Units").first();
  await code.fill("99213");
  await amount.fill("250");
  await page.getByRole("button", { name: "Check these codes" }).click();
  const complete = page.getByText(/Analysis complete/);
  await expect(complete).toBeVisible();
  for (const [field, other, back] of [[code, "9921", "99213"], [amount, "", "250.00"], [amount, "25", "$250"], [units, "2", "1"]]) {
    await field.fill(other);
    await expect(page.getByText(EDITED)).toBeVisible();
    await field.fill(back);
    await expect(complete).toBeVisible();
    await expect(page.getByText(EDITED)).toHaveCount(0);
  }
  await page.getByRole("button", { name: "Add another line" }).click();
  await expect(page.getByText(EDITED)).toBeVisible();
  await page.getByRole("button", { name: "Remove line 2" }).click();
  await expect(complete).toBeVisible();
  await expect(page.getByText(EDITED)).toHaveCount(0);
});

test("choosing the open bill again while typed-in codes are checked goes back to the bill", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  const held = [];
  await page.route("**/api/lookup", (r) => void held.push(r));
  await page.goto("/analyze");
  await dropFile(page, SAME);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const workIsThere = await doWork(page);
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await page.getByLabel("Code").fill("85025");
  await page.getByLabel("Amount charged").fill("90");
  await page.getByRole("button", { name: "Check these codes" }).click();
  await expect.poll(() => held.length).toBe(1);
  await dropFile(page, SAME);
  await expect(page.getByText(/is already open, so nothing was cleared/)).toBeVisible();
  await workIsThere();
  const arrived = page.waitForResponse("**/api/lookup");
  await held[0].fulfill({ json: result([line("85025", 90, 7.77)]) });
  await arrived;
  await workIsThere();
});

test("checking the same codes again and failing keeps the work; other codes don't inherit it", async ({ page }) => {
  const held = [];
  await page.route("**/api/lookup", (r) => void held.push(r));
  await page.goto("/analyze");
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await page.getByLabel("Code").fill("70450");
  const amount = page.getByLabel("Amount charged");
  await amount.fill("1450");
  const check = page.getByRole("button", { name: "Check these codes" });
  const failed = page.getByText("The check failed.");
  const fail = { status: 500, json: { detail: "The check failed." } };
  await check.click();
  await expect.poll(() => held.length).toBe(1);
  await held[0].fulfill({ json: result([line("70450", 1450, 106.55)]) });
  const workIsThere = await doWork(page);

  await check.click();
  await expect.poll(() => held.length).toBe(2);
  await held[1].fulfill(fail);
  await expect(failed).toBeVisible();
  await workIsThere();
  await expect(check).toBeFocused();

  // Editing a line during a repeat only stops that check, and says what the results are for.
  await check.click();
  await expect.poll(() => held.length).toBe(3);
  await amount.fill("1500");
  await workIsThere();
  await expect(page.getByText(EDITED)).toBeVisible();
  await expect(page.getByText(/Analysis complete/)).toHaveCount(0);

  await check.click();
  await expect.poll(() => held.length).toBe(4);
  await held[3].fulfill(fail);
  await expect(failed).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your results" })).toHaveCount(0);
});

test("a failed check of typed-in codes keeps an uploaded bill's work with its file; one that works replaces both", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  const held = [];
  await page.route("**/api/lookup", (r) => void held.push(r));
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const workIsThere = await doWork(page);
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await page.getByLabel("Code").fill("85025");
  await page.getByLabel("Amount charged").fill("90");
  const check = page.getByRole("button", { name: "Check these codes" });
  await check.click();
  await expect.poll(() => held.length).toBe(1);
  await held[0].fulfill({ status: 500, json: { detail: "The check failed." } });
  await expect(page.getByText("The check failed.")).toBeVisible();
  await workIsThere();
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
  await expect(page.getByText("Your earlier results for bill.png are still below.")).toBeVisible();

  await check.click();
  await expect.poll(() => held.length).toBe(2);
  await held[1].fulfill({ json: result([line("85025", 90, 7.77)]) });
  await expect(page.getByText("Checked using the codes and amounts you typed in.")).toBeVisible();
  await expect(page.getByText(/Selected:/)).toHaveCount(0);
  await expect(page.getByLabel("Generated dispute letter")).toHaveCount(0);
  await expect(page.getByLabel("Your name")).toHaveValue("");
});

test("closing the typed-in codes form and opening it again keeps what was typed", async ({ page }) => {
  await page.goto("/analyze");
  const toggle = page.getByRole("button", { name: "Type the codes in yourself" });
  const inputs = page.locator("#manual-entry input");
  const typed = ["99213", "250", "2", "85025", "9o", "1"];
  await toggle.click();
  await inputs.nth(0).fill(typed[0]);
  await inputs.nth(1).fill(typed[1]);
  await inputs.nth(2).fill(typed[2]);
  await page.getByRole("button", { name: "Add another line" }).click();
  await inputs.nth(3).fill(typed[3]);
  await inputs.nth(4).fill(typed[4]);

  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();
  await expect(inputs.filter({ visible: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Check these codes" })).toHaveCount(0);

  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(inputs.filter({ visible: true })).toHaveCount(6);
  await expect(inputs.first()).toBeFocused();
  expect(await inputs.evaluateAll((els) => els.map((el) => el.value))).toEqual(typed);
  // Health and money data: kept by the open page only, never in the browser's storage.
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("a reply that arrives after the form was closed and opened again is under the codes it's for", async ({ page }) => {
  const held = await heldLookup(page);
  const toggle = page.getByRole("button", { name: "Type the codes in yourself" });
  await toggle.click();
  await toggle.click();
  await expect(page.getByText("Checking your codes…")).toBeVisible();
  await held[0].fulfill({ json: result([line("99213", 250, 91)]) });
  await expect(page.getByRole("heading", { name: "Your results" })).toBeFocused();
  await expect(page.getByLabel("Code")).toHaveValue("99213");
  const amount = page.getByLabel("Amount charged");
  await expect(amount).toHaveValue("250");
  // Still tied to those results: changing the codes says so.
  await amount.fill("300");
  await expect(page.getByText(EDITED)).toBeVisible();
  expect(held).toHaveLength(1);
});

test("a failed check still says why when the form is closed and opened again", async ({ page }) => {
  const held = await heldLookup(page);
  const toggle = page.getByRole("button", { name: "Type the codes in yourself" });
  await toggle.click();
  await held[0].fulfill({ status: 500, json: { detail: "The check failed." } });
  await expect(page.getByRole("alert")).toContainText("The check failed.");
  await toggle.click();
  await expect(page.getByLabel("Code")).toBeFocused();
  await expect(page.getByLabel("Code")).toHaveValue("99213");
  await expect(page.getByRole("alert")).toContainText("The check failed.");
  // It was about these codes, so changing them clears it.
  await page.getByLabel("Amount charged").fill("300");
  await expect(page.getByText("The check failed.")).toHaveCount(0);
});

test("on a phone, a refused file with a very long name still shows the reason at once", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  mockApi(page, "analyze", { json: ANALYZE_OK });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles({ ...NOTES, name: `March ${"scan ".repeat(45)}page 2.txt` });
  const message = page.getByRole("alert").locator("p");
  await expect(message).toContainText("That file type isn't supported");
  await expect(message).toContainText(/^March scan .*page 2\.txt: That/); // still says which file
  const linesAbove = await message.evaluate((p) => {
    const text = p.firstChild;
    const reason = document.createRange();
    reason.setStart(text, text.data.indexOf("That file type"));
    reason.setEnd(text, text.data.indexOf("That file type") + 4);
    const lineHeight = parseFloat(getComputedStyle(p).lineHeight);
    return Math.round((reason.getBoundingClientRect().top - p.getBoundingClientRect().top) / lineHeight);
  });
  expect(linesAbove).toBeLessThanOrEqual(1);
});

async function dropFiles(page, files) {
  const dataTransfer = await page.evaluateHandle((list) => {
    const dt = new DataTransfer();
    for (const f of list) {
      dt.items.add(new File(["made up"], f.name, { type: f.mimeType ?? "image/png", lastModified: f.lastModified ?? 1_700_000_000_000 }));
    }
    return dt;
  }, files);
  await page.locator("label", { hasText: "PNG, JPEG, or PDF" }).dispatchEvent("drop", { dataTransfer });
}

test("dropping two files at once refuses both clearly and keeps what is open", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  await page.goto("/analyze");
  await dropFiles(page, [{ name: "first.png" }, { name: "second.png" }]);
  await expect(page.getByRole("alert")).toContainText("Only one file can be checked at a time");
  await expect(page.getByText(/Selected:/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Analyze bill" })).toBeDisabled();

  // With a finished scan open, dropping two files changes nothing.
  await dropFile(page, SAME);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  const units = unitsFor(page, "70450");
  await units.fill("3");
  await dropFiles(page, [{ name: "one.png" }, { name: "two.png" }]);
  await expect(page.getByRole("alert").filter({ hasText: "Only one file can be checked at a time" })).toBeVisible();
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  await expect(units).toHaveValue("3");
});

test("cancelling the file picker after a finished scan changes nothing", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  const workIsThere = await doWork(page);

  // Simulate a browser firing change with an empty file list when the picker is cancelled.
  await page.locator('input[type="file"]').setInputFiles([]);
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
  await expect(page.getByRole("button", { name: "Analyze bill" })).toBeEnabled();
  await workIsThere();

  // A visible error from a refused file stays too when cancelling.
  await page.locator('input[type="file"]').setInputFiles(NOTES);
  const notesAlert = page.getByRole("alert").filter({ hasText: "notes.txt: That file type isn't supported" });
  await expect(notesAlert).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles([]);
  await expect(notesAlert).toBeVisible();
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
});

test("dropping a different file while typed codes are checked says the check stopped", async ({ page }) => {
  const held = await heldLookup(page);
  await expect(page.getByText("Checking your codes…")).toBeVisible();
  await dropFile(page, { name: "replacement.png", mimeType: "image/png" });
  await expect(page.getByText("Selected: replacement.png")).toBeVisible();
  const status = page.locator('[aria-live="polite"]').first();
  await expect(status).toContainText("Stopped checking your codes");
  await expect(status).toContainText("replacement.png");

  // Late reply for the stopped check is still dropped.
  const arrived = page.waitForResponse("**/api/lookup");
  await held[0].fulfill({ json: result([line("99213", 250, 91)]) });
  await (await arrived).finished();
  await page.waitForTimeout(200);
  await expect(page.getByRole("heading", { name: "Your results" })).toHaveCount(0);
});

test("while analyzing, hovering over the Analyze button does not change its colour", async ({ page }) => {
  await heldAnalyses(page);
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const analyzing = page.getByRole("button", { name: "Analyzing…" });
  await expect(analyzing).toHaveAttribute("aria-disabled", "true");
  await page.mouse.move(0, 0);
  await page.waitForTimeout(200);
  const restColor = await analyzing.evaluate((el) => getComputedStyle(el).backgroundColor);
  await analyzing.hover();
  await page.waitForTimeout(200);
  const hoverColor = await analyzing.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(hoverColor).toBe(restColor);
});

test("dropping two files after a failed repeat keeps the earlier-results notice and both errors", async ({ page }) => {
  const held = await heldAnalyses(page);
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect.poll(() => held.length).toBe(1);
  await held[0].fulfill({ json: ANALYZE_OK });
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();

  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect.poll(() => held.length).toBe(2);
  await held[1].fulfill({ status: 500, json: { detail: "The repeat analysis failed." } });

  const status = page.locator('[aria-live="polite"]').first();
  await expect(status).toContainText("Your earlier results for bill.png are still below.");
  await expect(page.getByRole("alert").filter({ hasText: "The repeat analysis failed." })).toBeVisible();

  await dropFiles(page, [{ name: "one.png" }, { name: "two.png" }]);
  await expect(status).toContainText("Your earlier results for bill.png are still below.");
  await expect(status).not.toContainText("Analysis complete");
  const alert = page.getByRole("alert").filter({ hasText: "Only one file can be checked at a time" });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("The repeat analysis failed.");
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();

  // Starting a valid repeat clears the multi-file error.
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect.poll(() => held.length).toBe(3);
  await expect(page.getByText("Only one file can be checked at a time")).toHaveCount(0);
});

test("a refused file and a failed request each keep their own message, whichever comes first", async ({ page }) => {
  const held = await heldAnalyses(page);
  await upload(page);
  const analyze = page.getByRole("button", { name: "Analyze bill" });
  await analyze.click();
  await expect.poll(() => held.length).toBe(1);
  await held[0].fulfill({ json: ANALYZE_OK });
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();

  const alert = page.getByRole("alert").filter({ hasText: "The repeat analysis failed." });
  const status = page.locator('[aria-live="polite"]').first();
  const picker = page.locator('input[type="file"]');
  for (const first of ["failure", "refusal"]) {
    const calls = held.length;
    await analyze.click();
    await expect.poll(() => held.length).toBe(calls + 1);
    await expect(page.getByRole("alert").filter({ hasText: "notes.txt" })).toHaveCount(0);
    const fail = () => held[calls].fulfill({ status: 500, json: { detail: "The repeat analysis failed." } });
    if (first === "failure") {
      await fail();
      await expect(alert).toBeVisible();
      await picker.setInputFiles(NOTES);
    } else {
      await picker.setInputFiles(NOTES);
      await expect(page.getByRole("alert")).toContainText("notes.txt");
      await fail();
    }
    await expect(alert).toContainText("notes.txt: That file type isn't supported");
    await expect(status).toContainText("Your earlier results for bill.png are still below.");
    await expect(page.getByText("Selected: bill.png")).toBeVisible();
  }
});

for (const how of ["not analyzed yet", "whose analysis failed"]) {
  test(`cancelling the file picker keeps a chosen bill ${how}`, async ({ page }) => {
    const calls = mockApi(page, "analyze", { status: 500, json: { detail: "The scan failed." } });
    await upload(page);
    const analyze = page.getByRole("button", { name: "Analyze bill" });
    if (how === "whose analysis failed") {
      await analyze.click();
      await expect(page.getByRole("alert")).toContainText("The scan failed.");
    }
    const before = calls.length;
    await page.locator('input[type="file"]').setInputFiles([]); // what some browsers do when the picker is cancelled
    await page.waitForTimeout(200);
    await expect(page.getByText("Selected: bill.png")).toBeVisible();
    if (before) await expect(page.getByRole("alert")).toContainText("The scan failed.");
    await analyze.click();
    await expect.poll(() => calls.length).toBe(before + 1);
  });
}

// The form goes first: opening it later would drop a bill that isn't analyzed yet.
async function analyzeWithFormOpen(page, held) {
  await page.goto("/analyze");
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await page.locator('input[type="file"]').setInputFiles(BILL);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await expect.poll(() => held.length).toBe(1);
}

test("a bill's results don't pull focus from someone typing codes, and are still announced", async ({ page }) => {
  const held = await heldAnalyses(page);
  await analyzeWithFormOpen(page, held);
  const amount = page.getByLabel("Amount charged");
  await amount.click();
  await page.keyboard.type("12");
  await held[0].fulfill({ json: ANALYZE_OK });
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  await page.keyboard.type("50");
  await expect(amount).toHaveValue("1250");
  await expect(amount).toBeFocused();
  await expect(amount).toBeInViewport();
  await expect(page.locator('[aria-live="polite"]', { hasText: "Analysis complete: 4 line items" })).toBeVisible();
});

for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 720 }]) {
  test(`the field being typed in doesn't move when a bill's results arrive at ${size.width}px`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" }); // a smooth scroll still running would look like a jump
    await page.setViewportSize(size);
    const held = await heldAnalyses(page);
    await analyzeWithFormOpen(page, held);
    const amount = page.getByLabel("Amount charged");
    await amount.click();
    const before = (await amount.boundingBox()).y;
    await held[0].fulfill({ json: ANALYZE_OK });
    await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
    expect(Math.abs((await amount.boundingBox()).y - before)).toBeLessThan(2);
  });
}

for (const where of ["on the Analyze button", "nowhere"]) {
  test(`with the codes form open and focus ${where}, a bill's results still take focus`, async ({ page }) => {
    const held = await heldAnalyses(page);
    await analyzeWithFormOpen(page, held);
    if (where === "nowhere") await page.evaluate(() => document.activeElement.blur());
    await held[0].fulfill({ json: ANALYZE_OK });
    const heading = page.getByRole("heading", { name: "Your results" });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
  });
}

test("scrolling the page with the mouse over a Units box in use leaves its number alone", async ({ page }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const units = page.getByRole("region", { name: /Line items compared/ }).getByLabel("Units for 99213");
  await units.fill("5");
  await units.hover();
  const before = await page.evaluate(() => window.scrollY);
  await page.mouse.wheel(0, -200);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(before);
  await expect(units).toHaveValue("5");
});

for (const { how, width, height, hasTouch } of [
  { how: "clicking", width: 1280, height: 800, hasTouch: false },
  { how: "tapping", width: 390, height: 844, hasTouch: true },
]) {
  test.describe(`${how} at ${width}px`, () => {
    test.use({ viewport: { width, height }, hasTouch });
    test("a button below a half-filled Units box works first time", async ({ page }) => {
      const lines = [ANALYZE_OK.line_items[0], { ...ANALYZE_OK.line_items[1], units_hint: 3 }];
      mockApi(page, "analyze", { json: { ...ANALYZE_OK, line_items: lines } });
      await upload(page);
      await page.getByRole("button", { name: "Analyze bill" }).click();
      const units = page.getByLabel("Units for 99213").locator("visible=true");
      const use = page.getByRole("button", { name: "Use 3 units" }).locator("visible=true");
      await units.fill("");
      await expect(page.getByText("Whole number, 1 to 999").locator("visible=true")).toBeVisible();
      await use.scrollIntoViewIfNeeded();
      const box = await use.boundingBox();
      const at = [box.x + box.width / 2, box.y + box.height / 2];
      await (hasTouch ? page.touchscreen.tap(...at) : page.mouse.click(...at));
      await expect(use).toHaveCount(0);
      await expect(page.getByLabel("Units for 70450").locator("visible=true")).toHaveValue("3");
      // The box left half filled goes back to its last good number, without the error.
      await expect(units).toHaveValue("1");
      await expect(page.getByText("Whole number, 1 to 999")).toHaveCount(0);
    });
  });
}

test("letting go of Shift during a press below a half-filled Units box doesn't lose the press", async ({ page }) => {
  const lines = [ANALYZE_OK.line_items[0], { ...ANALYZE_OK.line_items[1], units_hint: 3 }];
  mockApi(page, "analyze", { json: { ...ANALYZE_OK, line_items: lines } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const table = page.getByRole("region", { name: /Line items compared/ });
  await table.getByLabel("Units for 99213").fill("");
  await page.keyboard.down("Shift");
  await table.getByRole("button", { name: "Use 3 units" }).hover();
  await page.mouse.down();
  await page.keyboard.up("Shift");
  await page.mouse.up();
  await expect(table.getByLabel("Units for 70450")).toHaveValue("3");
});

for (const [how, leave] of [
  ["the mouse wheel", (page) => page.mouse.wheel(0, -50)],
  ["a right-click elsewhere", (page) => page.getByRole("heading", { level: 1 }).click({ button: "right" })],
  ["the Tab key", (page) => page.keyboard.press("Tab")],
]) {
  test(`leaving a half-filled Units box with ${how} leaves no gap under it`, async ({ page }) => {
    mockApi(page, "analyze", { json: ANALYZE_OK });
    await upload(page);
    await page.getByRole("button", { name: "Analyze bill" }).click();
    const units = page.getByRole("region", { name: /Line items compared/ }).getByLabel("Units for 99213");
    await units.fill("");
    await units.hover();
    await leave(page);
    await expect(units).toHaveValue("1");
    await expect(page.getByText("Whole number, 1 to 999")).toHaveCount(0);
  });
}

test("reading why multiples can be high doesn't lose the results, units or edited letter", async ({ page, context }) => {
  mockApi(page, "analyze", { json: ANALYZE_OK });
  mockApi(page, "generate-letter", { json: { letter: "Dear Billing Office," } });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const units = page.getByRole("region", { name: /Line items compared/ }).getByLabel("Units for 70450");
  await units.fill("2");
  await draftLetter(page);
  const letter = page.getByLabel("Generated dispute letter");
  await letter.fill("Edited by me.");

  const opened = context.waitForEvent("page", { timeout: 5000 });
  await page.getByRole("link", { name: "why (opens in a new tab)" }).click();
  await expect(await opened).toHaveURL(/\/faq$/);
  await expect(letter).toHaveValue("Edited by me.");
  await expect(units).toHaveValue("2");
});

const BIG_AMOUNTS = [
  { code: "70450", charged: 12450, found_in_fee_schedule: true, rate_source: "physician_fee_schedule", medicare_rate: 211.02, overcharge_amount: 12238.98, overcharge_multiple: 59 },
  { code: "99285", charged: 69680, found_in_fee_schedule: true, rate_source: "physician_fee_schedule", medicare_rate: 14516.67, overcharge_amount: 55163.33, overcharge_multiple: 4.8 },
];
const HUGE_AMOUNT = { ...BIG_AMOUNTS[0], charged: 1234567, medicare_rate: 123456.7, overcharge_amount: 1111110.3, overcharge_multiple: 10 };

for (const width of [320, 390, 1280]) {
  for (const [size, lines] of [["five-figure", BIG_AMOUNTS], ["seven-figure", [HUGE_AMOUNT]]]) {
    test(`${size} amounts in the results keep clear of each other at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      mockApi(page, "analyze", { json: result(lines) });
      await upload(page);
      await page.getByRole("button", { name: "Analyze bill" }).click();
      await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
      const clashes = await page.evaluate(async () => {
        await document.fonts.ready; // the figures are wider in the page's own font
        const found = [];
        for (const list of document.querySelectorAll("main dl")) {
          if (!list.checkVisibility()) continue;
          const edge = list.getBoundingClientRect().right;
          const figures = [...list.querySelectorAll("dd")].map((dd) => {
            const range = document.createRange();
            range.selectNodeContents(dd);
            // Rows go by each figure's own line: large text can reach a little past it, above or below.
            const { left, right } = range.getBoundingClientRect();
            const { top, bottom } = dd.getBoundingClientRect();
            return { text: dd.textContent, box: { left, right, top, bottom } };
          });
          for (const a of figures) {
            if (a.box.right > edge) found.push(`${a.text} leaves its box`);
            for (const b of figures) {
              const sameRow = a.box.top < b.box.bottom && b.box.top < a.box.bottom;
              if (a !== b && sameRow && a.box.left <= b.box.left && b.box.left - a.box.right < 7) found.push(`${a.text} | ${b.text}`);
            }
          }
        }
        return found;
      });
      expect(clashes).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
}

for (const width of [320, 390, 1280]) {
  for (const [name, key, units] of [["Use 3 units", "Enter", "3"], ["It's 1 unit", "Space", "1"]]) {
    test(`pressing "${name}" by keyboard moves focus to that line's Units box at ${width}px`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 800 });
      const lines = ANALYZE_OK.line_items.map((li) => (li.found_in_fee_schedule ? { ...li, units_hint: 3 } : li));
      mockApi(page, "analyze", { json: result(lines) });
      await upload(page);
      await page.getByRole("button", { name: "Analyze bill" }).click();
      const button = page.getByRole("button", { name }).locator("visible=true").nth(1);
      await button.focus();
      // With the button just under the sticky header, the box above it starts out behind the header.
      await button.evaluate((b) => window.scrollBy(0, b.getBoundingClientRect().top - document.querySelector("header").offsetHeight - 8));
      await page.keyboard.press(key);
      const box = page.getByLabel("Units for 70450").locator("visible=true");
      await expect(box).toBeFocused();
      await expect(box).toHaveValue(units);
      const gap = await box.evaluate((b) => b.getBoundingClientRect().top - document.querySelector("header").getBoundingClientRect().bottom);
      expect(gap).toBeGreaterThanOrEqual(5); // room for the focus ring
    });
  }
}

test("the Units box focused by keyboard is clear of the header after its suggestion goes", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const [checked, hinted] = [ANALYZE_OK.line_items[0], { ...ANALYZE_OK.line_items[1], units_hint: 3 }];
  mockApi(page, "analyze", { json: result([checked, hinted, ...Array(15).fill(checked)]) });
  await upload(page);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const table = page.getByRole("region", { name: /Line items compared/ });
  const box = table.getByLabel("Units for 70450", { exact: true });
  await table.getByRole("button", { name: "Use 3 units" }).focus();
  // On screen now, but the line gets shorter once the suggestion goes, and the box moves up.
  await box.evaluate((b) => window.scrollBy(0, b.getBoundingClientRect().top - 85));
  await page.keyboard.press("Enter");
  await expect(box).toBeFocused();
  await expect(table.getByRole("button", { name: "Use 3 units" })).toHaveCount(0);
  const gap = await box.evaluate((b) => b.getBoundingClientRect().top - document.querySelector("header").getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(5);
});

for (const { how, width, hasTouch, keepsFocus } of [
  { how: "clicking", width: 1280, hasTouch: false, keepsFocus: true },
  { how: "tapping", width: 390, hasTouch: true, keepsFocus: false },
]) {
  test.describe(`${how} a units suggestion`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch });
    test(keepsFocus ? "keeps focus on the Units box" : "doesn't move focus into the Units box", async ({ page }) => {
      mockApi(page, "analyze", { json: result([{ ...ANALYZE_OK.line_items[1], units_hint: 3 }]) });
      await upload(page);
      await page.getByRole("button", { name: "Analyze bill" }).click();
      const use = page.getByRole("button", { name: "Use 3 units for 70450" }).locator("visible=true");
      await (hasTouch ? use.tap() : use.click());
      const box = page.getByLabel("Units for 70450").locator("visible=true");
      await expect(box).toHaveValue("3");
      if (keepsFocus) await expect(box).toBeFocused();
      else await expect(box).not.toBeFocused();
    });
  });
}

for (const width of [320, 390, 1280]) {
  test(`opening the sample again goes back to it at ${width}px`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" }); // so each press starts from a page that has stopped scrolling
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/analyze");
    const open = page.getByRole("button", { name: "See a sample analysis" });
    const heading = page.getByRole("heading", { name: "Sample results" });
    for (let press = 1; press <= 3; press++) {
      await open.click();
      await expect(heading, `press ${press}`).toBeFocused();
      await expect.poll(async () => Math.round((await heading.boundingBox()).y), `press ${press}`).toBe(96);
    }
  });
}

test("a typed amount over the limit says which line and what the limit is", async ({ page }) => {
  const calls = mockApi(page, "lookup", { json: result([ANALYZE_OK.line_items[0]]) });
  await page.goto("/analyze");
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  await page.getByLabel("Code").fill("99213");
  const amounts = page.getByLabel("Amount charged");
  await amounts.first().fill("10,000,000.01");
  const check = page.getByRole("button", { name: "Check these codes" });
  await check.click();
  await expect(amounts.first()).toHaveAccessibleDescription("This line is over the limit of $10,000,000 a line. Check the amount.");
  await expect(amounts.first()).toBeFocused();

  await amounts.first().fill("$10,000,000"); // the limit itself is fine
  await page.getByRole("button", { name: "Add another line" }).click();
  await page.getByLabel("Code (line 2)").fill("70450");
  await amounts.nth(1).fill("145000000");
  await check.click();
  await expect(amounts.nth(1)).toHaveAccessibleDescription("Line 2 is over the limit of $10,000,000 a line. Check the amount.");
  await expect(amounts.first()).toHaveAccessibleDescription("");
  expect(calls).toHaveLength(0);

  await page.getByRole("button", { name: "Remove line 1" }).click(); // the message follows its line
  await expect(amounts).toHaveAccessibleDescription("This line is over the limit of $10,000,000 a line. Check the amount.");
  await amounts.fill("1,450");
  await check.click();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0].postDataJSON().line_items).toEqual([{ code: "70450", charged: 1450, units: 1 }]);
});

test("a typed code that can't be checked says what to do about it", async ({ page }) => {
  const calls = mockApi(page, "lookup", { json: result([ANALYZE_OK.line_items[0]]) });
  await page.goto("/analyze");
  await page.getByRole("button", { name: "Type the codes in yourself" }).click();
  const code = page.getByLabel("Code", { exact: true });
  await page.getByLabel("Amount charged").fill("250");
  const modifier = "Leave off the modifier: enter just 99213.";
  const letters = "We can't check codes with letters. Leave this line out.";
  const digits = "Enter the 5-digit code (CPT/HCPCS), e.g. 99213.";
  for (const [typed, message] of [
    ["99213-25", modifier],
    [" 99213 25 ", modifier],
    ["99213–LT", modifier],
    ["99213tc", modifier],
    ["99213-25-59", modifier],
    ["99213—25", modifier], // some phones turn two hyphens into a long dash
    ["99213−25", modifier],
    ["99213/25", modifier],
    ["J1100", letters],
    ["j1100-JW", letters],
    ["0001U", letters],
    ["9921", digits],
    ["992135", digits],
    ["99213-2512", digits],
    ["visit", digits],
    ["", digits],
  ]) {
    await code.fill(typed);
    await page.getByRole("button", { name: "Check these codes" }).click();
    await expect(code, `"${typed}"`).toHaveAccessibleDescription(message);
    await expect(code).toBeFocused();
  }
  expect(calls).toHaveLength(0);
  await code.fill(" 99213 ");
  await page.getByRole("button", { name: "Check these codes" }).click();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  expect(calls[0].postDataJSON().line_items[0].code).toBe("99213");
});

for (const width of [320, 390, 1280]) {
  test(`an emptied Units box doesn't print its error at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    mockApi(page, "analyze", { json: ANALYZE_OK });
    await upload(page);
    await page.getByRole("button", { name: "Analyze bill" }).click();
    await page.getByLabel("Units for 99213").locator("visible=true").fill("");
    const error = page.getByText("Whole number, 1 to 999").locator("visible=true");
    await expect(error).toBeVisible();
    await page.emulateMedia({ media: "print" });
    await expect(error).toHaveCount(0);
    await page.emulateMedia({ media: "screen" });
    await expect(error).toBeVisible();
  });
}

for (const width of [390, 1280]) {
  test(`a half-filled Units box prints the units its line is compared with at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    mockApi(page, "analyze", { json: ANALYZE_OK });
    await upload(page);
    await page.getByRole("button", { name: "Analyze bill" }).click();
    const box = page.getByLabel("Units for 99213").locator("visible=true");
    const printed = page.locator("tr, li", { hasText: "99213" }).getByText("2", { exact: true }).locator("visible=true");
    await box.fill("2");
    for (const typed of ["", "0"]) {
      await box.fill(typed);
      await expect(printed).toHaveCount(0);
      await page.emulateMedia({ media: "print" });
      await expect(printed).toHaveCount(1);
      await expect(box).toHaveCSS("opacity", "0");
      await page.emulateMedia({ media: "screen" });
      await expect(printed).toHaveCount(0);
      await expect(box).toHaveValue(typed);
      await expect(box).toBeFocused();
    }
    await box.fill("3");
    await page.emulateMedia({ media: "print" });
    await expect(box).toHaveValue("3");
    await expect(box).toHaveCSS("opacity", "1");
  });
}
