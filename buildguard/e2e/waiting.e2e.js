import { utimes, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

// What people see, and keep, when the server is slow, fails or sends back something odd.
const ANALYZE_OK = {
  status: "ok",
  request_id: "e2e",
  line_items_found: 1,
  line_items: [
    { code: "99213", charged: 250, found_in_fee_schedule: true, rate_source: "physician_fee_schedule", medicare_rate: 91, overcharge_amount: 159, overcharge_multiple: 2.75 },
  ],
};
const LETTER = "Dear Billing Office, please review $250.00 for code 99213.";
const BILL = { name: "bill.png", mimeType: "image/png", buffer: Buffer.from("\x89PNG\r\n\x1a\nfake") };
// The proxy sends this with the backend's own status, so a 200 cut short on its way comes as a 200.
const CUT_SHORT = { json: { detail: "Upstream error." } };
const TOO_LATE = "The server didn't answer in time. Check your connection and try again.";

const results = (page) => page.getByRole("heading", { name: "Your results" });
const letter = (page) => page.getByLabel("Generated dispute letter");
const alert = (page, text) => page.getByRole("alert").filter({ hasText: text });
const button = (page, name) => page.getByRole("button", { name });

// Every request works until its answer is changed: answers.analyze, .lookup and .letter.
async function open(page) {
  const answers = {
    analyze: (r) => r.fulfill({ json: ANALYZE_OK }),
    lookup: (r) => r.fulfill({ json: ANALYZE_OK }),
    letter: (r) => r.fulfill({ json: { status: "ok", letter: LETTER } }),
  };
  await page.route("**/api/**", (r) => r.abort());
  await page.route("**/api/warm", (r) => r.fulfill({ status: 204, body: "" }));
  await page.route("**/api/analyze", (r) => answers.analyze(r));
  await page.route("**/api/lookup", (r) => answers.lookup(r));
  await page.route("**/api/generate-letter", (r) => answers.letter(r));
  await page.goto("/analyze");
  return answers;
}

async function analyze(page, file = BILL) {
  await page.locator('input[type="file"]').setInputFiles(file);
  await button(page, "Analyze bill").click();
}

async function typeCodes(page) {
  await button(page, "Type the codes in yourself").click();
  await page.getByLabel("Code").fill("99213");
  await page.getByLabel("Amount charged").fill("250");
  await button(page, "Check these codes").click();
}

async function draftAndEdit(page) {
  await results(page).waitFor();
  const tick = page.getByLabel(/I checked each line's Units/);
  if (await tick.count()) await tick.check();
  await page.getByLabel("Your name").fill("Pat Example");
  await button(page, "Generate dispute letter").click();
  await letter(page).fill("My edited letter.");
}

async function expectWorkKept(page) {
  await expect(results(page)).toBeVisible();
  await expect(page.getByLabel("Your name")).toHaveValue("Pat Example");
  await expect(letter(page)).toHaveValue("My edited letter.");
}

for (const [what, start, again, message] of [
  ["a bill", analyze, "Analyze bill", "We couldn't analyze this bill. Please try again."],
  ["typed codes", typeCodes, "Check these codes", "We couldn't check those codes. Please try again."],
]) {
  const answer = what === "a bill" ? "analyze" : "lookup";

  test(`an answer about ${what} with no results in it is a failure, not a bill with no lines`, async ({ page }) => {
    const answers = await open(page);
    answers[answer] = (r) => r.fulfill(CUT_SHORT);
    await start(page);
    await expect(alert(page, message)).toBeVisible();
    await expect(page.getByText(/find any billing lines|No billing lines/)).toHaveCount(0);

    answers[answer] = (r) => r.fulfill({ json: ANALYZE_OK });
    await button(page, again).click();
    await draftAndEdit(page);
    for (const reply of [CUT_SHORT, { json: {} }, { contentType: "application/json", body: "null" }]) {
      answers[answer] = (r) => r.fulfill(reply);
      const asked = page.waitForRequest(`**/api/${answer}`);
      await button(page, again).click();
      await asked;
      await expect(alert(page, message)).toBeVisible();
      await expectWorkKept(page);
    }
  });
}

test("an answer with no letter in it says to try again", async ({ page }) => {
  const answers = await open(page);
  await analyze(page);
  await draftAndEdit(page);
  page.on("dialog", (d) => d.accept());
  for (const reply of [CUT_SHORT, { contentType: "application/json", body: "null" }]) {
    answers.letter = (r) => r.fulfill(reply);
    const asked = page.waitForRequest("**/api/generate-letter");
    await button(page, "Draft again").click();
    await asked;
    await expect(alert(page, "We couldn't generate the letter. Please try again.")).toBeVisible();
    await expectWorkKept(page);
  }
});

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    test("a request that is never answered ends with a message, and can be made again", async ({ page }) => {
      await page.clock.install();
      const answers = await open(page);
      const never = () => {};
      const working = page.getByText(/Still working/).filter({ visible: true }).first(); // the letter's is also there for screen readers

      answers.analyze = never;
      await analyze(page);
      await page.clock.runFor(130_000); // the server may take 2 minutes
      await expect(working).toBeVisible();
      await page.clock.runFor(60_000);
      await expect(alert(page, TOO_LATE)).toBeInViewport();
      await expect(working).toHaveCount(0);

      answers.analyze = (r) => r.fulfill({ json: ANALYZE_OK });
      await button(page, "Analyze bill").click();
      await draftAndEdit(page);

      page.on("dialog", (d) => d.accept());
      answers.letter = never;
      await button(page, "Draft again").click();
      await page.clock.runFor(130_000);
      await expect(working).toBeVisible();
      await page.clock.runFor(60_000);
      await expect(alert(page, TOO_LATE)).toBeInViewport();
      await expectWorkKept(page);
      answers.letter = (r) => r.fulfill({ json: { status: "ok", letter: LETTER } });
      await button(page, "Draft again").click();
      await expect(letter(page)).toHaveValue(LETTER);

      answers.lookup = never;
      await typeCodes(page);
      await page.clock.runFor(190_000);
      await expect(alert(page, TOO_LATE)).toBeVisible();
      await expect(page.getByLabel("Code")).toHaveValue("99213");
      answers.lookup = (r) => r.fulfill({ json: ANALYZE_OK });
      await button(page, "Check these codes").click();
      await expect(page.getByText("Checked using the codes and amounts you typed in.")).toBeVisible();
    });

    test("a page that can't be loaded says so instead of going blank", async ({ page }) => {
      await page.route("**/api/**", (r) => r.abort());
      await page.goto("/");
      await page.route("**/assets/Analyzer-*.js", (r) => r.abort("internetdisconnected"));
      await page.getByRole("link", { name: "Analyze a bill" }).first().click();
      await expect(page.getByRole("heading", { name: "This page didn't load" })).toBeInViewport();
      await expect(page.getByRole("banner")).toBeVisible();

      await page.unroute("**/assets/Analyzer-*.js");
      await button(page, "Reload the page").click();
      await expect(page.getByRole("heading", { name: "Check a medical bill" })).toBeVisible();
    });
  });
}

test("a big file gets longer to upload before the wait is given up", async ({ page }) => {
  await page.clock.install();
  const answers = await open(page);
  let reply;
  answers.analyze = (r) => void (reply = r);
  await analyze(page, { ...BILL, buffer: Buffer.alloc(4 * 1024 * 1024, 1) });
  await expect.poll(() => Boolean(reply)).toBe(true);
  await page.clock.runFor(300_000);
  await reply.fulfill({ json: ANALYZE_OK });
  await expect(results(page)).toBeVisible();
});

test("an answer that came while the phone was asleep is still shown", async ({ page }) => {
  await page.clock.install();
  const answers = await open(page);
  let reply;
  answers.analyze = (r) => void (reply = r);
  await analyze(page);
  await expect.poll(() => Boolean(reply)).toBe(true);
  await page.clock.fastForward(600_000); // overdue timers run once, on waking
  await reply.fulfill({ json: ANALYZE_OK });
  await expect(results(page)).toBeVisible();
});

test("a file changed after it was chosen is named as the problem, not the connection", async ({ page }, testInfo) => {
  await open(page);
  // The browser itself refuses to send it, which a mocked answer would hide.
  await page.unroute("**/api/analyze");
  await page.unroute("**/api/**");
  const path = testInfo.outputPath("bill.png");
  await writeFile(path, BILL.buffer);
  await page.locator('input[type="file"]').setInputFiles(path);
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
  await writeFile(path, "changed since");
  await utimes(path, new Date(), new Date(Date.now() + 60_000)); // Chrome compares whole seconds
  await button(page, "Analyze bill").click();
  await expect(alert(page, "We can't open that file any more.")).toBeVisible();
  await expect(page.getByText("We couldn't reach the server")).toHaveCount(0);

  await page.route("**/api/analyze", (r) => r.fulfill({ json: ANALYZE_OK }));
  await page.locator('input[type="file"]').setInputFiles(path);
  await button(page, "Analyze bill").click();
  await expect(results(page)).toBeVisible();
});
