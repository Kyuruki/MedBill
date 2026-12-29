import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// The finished letter is written by a language model, so the page compares it with the lines that
// were sent. /api is mocked, and every bill, name and letter here is made up.
const BILL = { name: "bill.png", mimeType: "image/png", buffer: Buffer.from("\x89PNG\r\n\x1a\nfake") };
const RESULT = {
  status: "ok",
  line_items: [
    { code: "99213", charged: 1250, found_in_fee_schedule: true, rate_source: "physician_fee_schedule", medicare_rate: 91, overcharge_amount: 1159, overcharge_multiple: 13.74 },
    { code: "70450", charged: 1450.5, found_in_fee_schedule: true, rate_source: "physician_fee_schedule", medicare_rate: 106.55, overcharge_amount: 1343.95, overcharge_multiple: 13.61 },
    { code: "85025", charged: 12, found_in_fee_schedule: true, rate_source: "clinical_lab_fee_schedule", medicare_rate: 7.77, overcharge_amount: 4.23, overcharge_multiple: 1.54 },
  ],
};
const GOOD = "Dear Billing Office,\n\nCPT 99213: billed $1,250.00.\nCPT 70450: billed $1450.50.\n\nPlease reply within 30 days.";
const WRONG_AMOUNT = GOOD.replace("$1,250.00", "$1,520.00");
const LEFT_OUT = GOOD.replace("CPT 70450: billed $1450.50.\n", "").replace("$1,250.00", "$1,520.00");
const TITLE = "Something may be missing from this letter";
const FULL = "This box is full (200 characters), so check that nothing was cut off.";

const note = (page) => page.getByRole("complementary").filter({ hasText: TITLE });
const letterBox = (page) => page.getByLabel("Generated dispute letter");

async function openResults(page, result = RESULT) {
  await page.route("**/api/warm", (r) => r.fulfill({ status: 204 }));
  await page.route("**/api/analyze", (r) => r.fulfill({ json: result }));
  await page.goto("/analyze");
  await page.locator('input[type="file"]').setInputFiles(BILL);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await page.getByLabel(/I checked each line's Units/).check();
}

// Each letter request gets the next of `letters`.
async function draft(page, letters, result) {
  await openResults(page, result);
  await page.route("**/api/generate-letter", (r) => r.fulfill({ json: { status: "ok", letter: letters.shift() } }));
  await page.getByRole("button", { name: "Generate dispute letter" }).click();
  await expect(letterBox(page)).toBeVisible();
}

// Every text put into a live region.
async function listen(page) {
  await page.addInitScript(() => {
    window.told = [];
    new MutationObserver((changes) => {
      const regions = new Set(changes.map((c) => (c.target.closest ? c.target : c.target.parentElement)?.closest("[aria-live], [role=alert], [role=status]")));
      for (const el of regions) if (el?.innerText.trim()) window.told.push(el.innerText.trim());
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  return () => page.evaluate(() => window.told);
}

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    test("a letter with a wrong amount and a missing charge names both, in view", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" }); // no scroll still going when it's measured
      await draft(page, [LEFT_OUT]);
      await expect(letterBox(page)).toHaveValue(LEFT_OUT);
      await expect(note(page)).toContainText("$1,250.00 for code 99213 and code 70450 ($1,450.50)");
      await expect(letterBox(page)).toBeFocused();
      await expect(note(page)).toBeInViewport({ ratio: 1 });
      expect((await note(page).getByText(TITLE).boundingBox()).y).toBeGreaterThan(65); // clear of the header
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(axe.violations).toEqual([]);
    });

    test("a note about many charges is in view too, clear of the header", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      const line_items = Array.from({ length: 9 }, (_, i) => ({ ...RESULT.line_items[0], code: `7045${i}`, charged: 1250.5 + i }));
      await draft(page, ["Dear Billing Office,"], { ...RESULT, line_items });
      await expect(note(page)).toContainText("and 4 more");
      await expect(letterBox(page)).toBeFocused();
      await expect(note(page)).toBeInViewport({ ratio: 1 });
      expect((await note(page).getByText(TITLE).boundingBox()).y).toBeGreaterThan(65);
    });

    test("correcting the letter clears the note without moving the letter", async ({ page }) => {
      await draft(page, [LEFT_OUT]);
      const top = () => letterBox(page).evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
      const before = await top();
      await letterBox(page).fill(WRONG_AMOUNT);
      await expect(note(page)).toContainText("$1,250.00 for code 99213");
      await expect(note(page).getByText("70450").filter({ visible: true })).toHaveCount(0);
      expect(await top()).toBe(before);
      await letterBox(page).fill(GOOD);
      await expect(note(page)).toBeHidden();
      expect(await top()).toBe(before);
    });

    test("a details box says when it's full, and only then", async ({ page }) => {
      await openResults(page);
      const name = page.getByLabel("Your name");
      const told = page.getByText(FULL);
      await name.fill("x".repeat(199));
      await expect(told).toHaveCount(0);
      await name.focus();
      await page.keyboard.press("End");
      await page.keyboard.insertText("yz"); // as pasting does
      await expect(name).toHaveValue(`${"x".repeat(199)}y`);
      await expect(told).toHaveCount(1);
      await expect(told).toBeInViewport({ ratio: 1 });
      await expect(name).toHaveAccessibleDescription(FULL);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      await page.keyboard.press("Backspace");
      await expect(told).toHaveCount(0);
      await expect(name).toHaveAccessibleDescription("");
    });
  });
}

test("a full details box is announced once, politely", async ({ page }) => {
  const told = await listen(page);
  await openResults(page);
  await page.getByLabel("Provider name").focus();
  await page.keyboard.insertText("x".repeat(250));
  await page.keyboard.type("abc");
  await expect(page.locator('[aria-live="polite"]', { hasText: FULL })).toHaveCount(1);
  expect((await told()).filter((t) => t === FULL)).toHaveLength(1);
});

test("a complete letter gets no note, before or after the person edits it", async ({ page }) => {
  const told = await listen(page);
  await draft(page, [GOOD]);
  await expect(note(page)).toHaveCount(0);
  await letterBox(page).fill("I'd rather write my own.");
  await expect(note(page)).toHaveCount(0);
  expect((await told()).filter((t) => t.includes("letter is ready"))).toEqual(["Your letter is ready."]);
});

test("the note is announced once, with the letter's arrival, and edits say nothing more", async ({ page }) => {
  const told = await listen(page);
  await draft(page, [LEFT_OUT]);
  await expect(note(page)).toBeVisible();
  await letterBox(page).fill(WRONG_AMOUNT);
  await letterBox(page).fill(GOOD);
  await letterBox(page).fill("");
  await expect(note(page)).toBeVisible();
  expect((await told()).filter((t) => /missing|doesn't seem/.test(t))).toEqual([
    "Your letter is ready. It doesn't seem to include $1,250.00 for code 99213 and code 70450 ($1,450.50). Check it before you send it.",
  ]);
});

test("the note stays out of what is copied, downloaded, printed and sent", async ({ page }) => {
  const sent = [];
  page.on("request", (r) => sent.push(r.url()));
  await draft(page, [LEFT_OUT]);
  await expect(note(page)).toBeVisible();
  const atArrival = sent.length;
  await page.evaluate(() => (navigator.clipboard.writeText = (text) => ((window.copied = text), Promise.resolve())));
  await page.getByRole("button", { name: "Copy" }).click();
  expect(await page.evaluate(() => window.copied)).toBe(LEFT_OUT);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download .txt" }).click();
  expect(await readFile(await (await download).path(), "utf8")).toBe(LEFT_OUT);
  await page.emulateMedia({ media: "print" });
  await expect(note(page)).toBeHidden();
  await expect(page.getByText(/doesn't seem to include/).filter({ visible: true })).toHaveCount(0);
  expect(sent.slice(atArrival).filter((url) => !url.startsWith("blob:"))).toEqual([]);
});

test("a new draft is checked afresh, and a new bill clears the note", async ({ page }) => {
  await draft(page, [WRONG_AMOUNT, GOOD, WRONG_AMOUNT]);
  await expect(note(page)).toBeVisible();
  const again = page.getByRole("button", { name: "Draft again" });
  await again.click();
  await expect(letterBox(page)).toHaveValue(GOOD);
  await expect(note(page)).toHaveCount(0);
  await again.click();
  await expect(note(page)).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles({ ...BILL, name: "other.png" });
  await expect(note(page)).toHaveCount(0);
});

test("a charge that new units take out of the letter is no longer asked for", async ({ page }) => {
  await draft(page, [WRONG_AMOUNT]);
  await expect(note(page)).toBeVisible();
  const units = page.getByRole("region", { name: /Line items compared/ }).getByLabel("Units for 99213");
  await units.fill("14"); // under 2x now
  await expect(page.getByText("This letter is out of date")).toBeVisible();
  await expect(note(page)).toBeHidden();
  await units.fill("2"); // still argued, so its amount still belongs there
  await expect(note(page)).toBeVisible();
});
