import { expect, test } from "@playwright/test";

// Every figure and sentence on the results has to agree with the lines, and a failure has to say what to do.
const BILL = { name: "bill.png", mimeType: "image/png", buffer: Buffer.from("\x89PNG\r\n\x1a\nfake") };

const checked = (code, charged, medicare_rate, more) => ({
  code,
  charged,
  units: 1,
  found_in_fee_schedule: true,
  rate_source: "physician_fee_schedule",
  medicare_rate,
  overcharge_amount: Math.round((charged - medicare_rate) * 100) / 100,
  overcharge_multiple: Math.round((charged / medicare_rate) * 100) / 100,
  ...more,
});
const unverified = (code, charged) => ({
  code,
  charged,
  units: 1,
  found_in_fee_schedule: false,
  rate_source: null,
  medicare_rate: null,
  overcharge_amount: null,
  overcharge_multiple: null,
});

const button = (page, name) => page.getByRole("button", { name });
const line = (page, code) => page.locator("tr, li", { hasText: code }).locator("visible=true");
const highest = (page) => page.locator("dl > div", { hasText: "Highest vs. reference" });

// Opens the page with every request answered here: `answers.analyze`, `.lookup` and `.letter`.
async function open(page, answers = {}) {
  await page.route("**/api/**", (r) => r.abort());
  await page.route("**/api/warm", (r) => r.fulfill({ status: 204, body: "" }));
  await page.route("**/api/analyze", (r) => answers.analyze(r));
  await page.route("**/api/lookup", (r) => answers.lookup(r));
  await page.route("**/api/generate-letter", (r) => answers.letter(r));
  await page.goto("/analyze");
}

async function analyze(page, file = BILL) {
  await page.locator('input[type="file"]').setInputFiles(file);
  await button(page, "Analyze bill").click();
}

async function showResults(page, line_items, answers = {}) {
  await open(page, { analyze: (r) => r.fulfill({ json: { status: "ok", line_items } }), ...answers });
  await analyze(page);
  await page.getByRole("heading", { name: "Your results" }).waitFor();
}

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    test("when no charge could be checked, nothing is said about how they compare", async ({ page }) => {
      await showResults(page, [unverified("99998", 80), unverified("99999", 120.5)]);
      await expect(page.getByText(/^We couldn't check any of these charges/)).toBeVisible();
      await expect(page.getByText(/None of the charges we could check/)).toHaveCount(0);
      // These lines have no Units box to set.
      await expect(page.getByText("Check the units on each line")).toHaveCount(0);
    });

    test("the highest multiple says which lines it leaves out", async ({ page }) => {
      const hinted = { units_hint: 3 };
      await showResults(page, [
        checked("99213", 250, 91),
        checked("70450", 1450, 106.55, hinted),
        checked("85025", 90, 7.77, hinted),
      ]);
      const note = highest(page).locator("dd").nth(1);
      await expect(highest(page)).toContainText("2.75×");
      await expect(note).toHaveText("code 99213, not counting the 2 lines marked Check units");
      await line(page, "85025").getByRole("button", { name: "Use 3 units" }).click();
      await expect(note).toHaveText("code 85025, not counting the line marked Check units");
      await line(page, "70450").getByRole("button", { name: "It's 1 unit" }).click();
      await expect(highest(page)).toContainText("13.61×");
      await expect(note).toHaveText("code 70450");
    });
  });
}

test("a bill with every line checked isn't told about Unverified ones", async ({ page }) => {
  await showResults(page, [checked("99213", 100, 91)]);
  await expect(page.getByText(/None of the charges we could check are 2× or more/)).toBeVisible();
  await expect(page.getByText(/anything marked Unverified/)).toHaveCount(0);
});

test("a bill with some lines unverified is told they weren't checked", async ({ page }) => {
  await showResults(page, [checked("99213", 100, 91), unverified("99999", 80)]);
  await expect(page.getByText(/None of the charges we could check .* anything marked Unverified wasn't checked at all\./)).toBeVisible();
  await expect(page.getByText("Check the units on each line")).toBeVisible();
});

test("with only unconfirmed lines, the summary says why there is no highest multiple", async ({ page }) => {
  await showResults(page, [checked("85025", 90, 7.77, { units_hint: 3 })]);
  await expect(highest(page).locator("dd")).toHaveText(["-", "not counting the line marked Check units"]);
});

test("the sample promises a letter from the same multiple as everywhere else", async ({ page }) => {
  await open(page);
  await button(page, "See a sample analysis").click();
  await expect(page.getByText(/This is sample data/)).toContainText("if any charges are 2× the CMS reference rate or more, you can draft a review request here");
});

const RETRY = {
  analyze: "We couldn't analyze this bill. Please try again.",
  lookup: "We couldn't check those codes. Please try again.",
  letter: "We couldn't generate the letter. Please try again.",
};
for (const [status, detail] of [
  [500, "Internal server error."],
  [502, "Upstream error."],
  [502, "Failed to reach analysis backend."],
  [502, "Failed to reach the lookup backend."],
  [503, "Server temporarily unavailable."],
]) {
  test(`"${detail}" is put in words that say what to do`, async ({ page }) => {
    const fail = (r) => r.fulfill({ status, json: { detail } });
    const answers = { analyze: fail, lookup: fail, letter: fail };
    const alerts = page.getByRole("alert").filter({ hasText: /./ });
    await open(page, answers);
    await analyze(page);
    await expect(alerts).toHaveText(RETRY.analyze);

    await button(page, "Type the codes in yourself").click();
    await page.getByLabel("Code").fill("99213");
    await page.getByLabel("Amount charged").fill("250");
    await button(page, "Check these codes").click();
    await expect(alerts).toHaveText(RETRY.lookup);

    answers.lookup = (r) => r.fulfill({ json: { line_items: [checked("99213", 250, 91)] } });
    await button(page, "Check these codes").click();
    await button(page, "Generate dispute letter").click();
    await expect(alerts).toHaveText(RETRY.letter);
  });
}

test("a failure the server does explain keeps its explanation", async ({ page }) => {
  const detail = "The letter came back incomplete. Please try again.";
  await open(page, { analyze: (r) => r.fulfill({ status: 502, json: { detail } }) });
  await analyze(page);
  await expect(page.getByRole("alert").filter({ hasText: /./ })).toHaveText(detail);
});

const NETWORK = "(Limits are per network, so others on your Wi-Fi count too.)";
for (const [seconds, wait] of [
  [30, "about a minute"],
  [1089, "about 19 minutes"],
  [7200, "about 120 minutes"],
  [7201, "about 3 hours"],
  [40_000, "about 12 hours"], // 667 minutes
  [86_400, "about 24 hours"],
]) {
  test(`a limit that lifts in ${seconds} seconds says ${wait}, and nothing else about when`, async ({ page }) => {
    const limited = (detail) => (r) => r.fulfill({ status: 429, headers: { "Retry-After": String(seconds) }, json: { detail } });
    const alert = page.getByRole("alert").filter({ hasText: /./ });
    await open(page, { analyze: limited("You've hit the analysis limit. Please wait a moment and try again.") });
    await analyze(page);
    await expect(alert).toHaveText(`You've hit the analysis limit. You can try again in ${wait}. ${NETWORK}`);
  });
}

test("a limit that doesn't say when it lifts keeps the server's own advice", async ({ page }) => {
  const detail = "You've hit the analysis limit. Please wait a moment and try again.";
  await open(page, { analyze: (r) => r.fulfill({ status: 429, json: { detail } }) });
  await analyze(page);
  await expect(page.getByRole("alert").filter({ hasText: /./ })).toHaveText(detail);
});

test("a long wait with a big file doesn't only blame the server", async ({ page }) => {
  await page.clock.install();
  await open(page, { analyze: () => {}, lookup: () => {} });
  await analyze(page, { ...BILL, buffer: Buffer.alloc(3 * 1024 * 1024, 1) });
  await page.clock.runFor(9000);
  await expect(page.getByText(/^Still working\./).first()).toHaveText(
    "Still working. A big file can take a few minutes to upload on a slow connection, and the server can take up to 2 minutes to start if it was idle. Keep this page open.",
  );
});
