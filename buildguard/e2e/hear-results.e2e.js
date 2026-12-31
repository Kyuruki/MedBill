import { expect, test } from "@playwright/test";

// What a screen reader is told about the lines of a bill: which one each control belongs to, and
// what a change of units did. /api is mocked with made-up lines.
const BILL = { name: "bill.png", mimeType: "image/png", buffer: Buffer.from("\x89PNG\r\n\x1a\nfake") };
const checked = (code, charged, medicare_rate, units_hint = null) => ({
  code,
  charged,
  units: 1,
  units_hint,
  found_in_fee_schedule: true,
  rate_source: "physician_fee_schedule",
  medicare_rate,
  overcharge_amount: Math.round((charged - medicare_rate) * 100) / 100,
  overcharge_multiple: Math.round((charged / medicare_rate) * 100) / 100,
});
const LINES = [
  checked("85025", 90, 7.77, 3),
  checked("99213", 1250, 91),
  checked("85025", 45.5, 7.77, 3),
  checked("85025", 90, 7.77, 3),
];

// Notes each text put into a live region that was already showing. Text that appears together
// with its region isn't announced reliably, so it doesn't count.
async function listen(page) {
  await page.addInitScript(() => {
    window.told = [];
    const last = new Map();
    (function look() {
      for (const el of document.querySelectorAll("[aria-live], [role=alert], [role=status]")) {
        const now = { shown: el.checkVisibility(), text: el.innerText.trim() };
        const before = last.get(el);
        if (now.shown && now.text && before?.shown && before.text !== now.text) window.told.push(now.text);
        last.set(el, now);
      }
      requestAnimationFrame(look);
    })();
  });
  // Everything told since the last call.
  return async () => {
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
    return page.evaluate(() => window.told.splice(0));
  };
}

// Shows the results with a clock the test can move on, so nobody waits out the pauses.
async function showResults(page, line_items = LINES) {
  await page.clock.install();
  const told = await listen(page);
  await page.route("**/api/**", (r) => r.abort());
  await page.route("**/api/warm", (r) => r.fulfill({ status: 204, body: "" }));
  await page.route("**/api/analyze", (r) => r.fulfill({ json: { status: "ok", line_items } }));
  await page.goto("/analyze");
  await page.locator('input[type="file"]').setInputFiles(BILL);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await page.getByRole("heading", { name: "Your results" }).waitFor();
  await told();
  return told;
}

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });
    const box = (page, name) => page.getByRole("spinbutton", { name, exact: true });
    const button = (page, name) => page.getByRole("button", { name, exact: true });

    test("lines with the same code have controls named by their charge, and by which one if that's the same too", async ({ page }) => {
      await showResults(page);
      const names = ["85025 charged $90.00, line 1 of 2", "85025 charged $45.50", "85025 charged $90.00, line 2 of 2"];
      for (const name of names) {
        await expect(box(page, `Units for ${name}`)).toHaveCount(1);
        await expect(button(page, `Use 3 units for ${name}`)).toHaveText("Use 3 units");
        await expect(button(page, `It's 1 unit for ${name}`)).toHaveText("It's 1 unit");
      }
      await expect(box(page, "Units for 99213")).toHaveCount(1);
      await button(page, `Use 3 units for ${names[2]}`).click();
      await expect(box(page, `Units for ${names[2]}`)).toHaveValue("3");
      await expect(box(page, `Units for ${names[0]}`)).toHaveValue("1");
    });

    test("a line whose code appears once includes its code in its hint button names", async ({ page }) => {
      await showResults(page, [checked("85025", 90, 7.77, 3), checked("99213", 250, 91)]);
      await expect(box(page, "Units for 85025")).toHaveCount(1);
      await expect(button(page, "Use 3 units for 85025")).toHaveText("Use 3 units");
      await expect(button(page, "It's 1 unit for 85025")).toHaveText("It's 1 unit");
    });

    test("new units are told once, after the typing stops, without moving focus", async ({ page }) => {
      const told = await showResults(page);
      const units = box(page, "Units for 99213");
      await units.focus();
      await page.keyboard.press("Control+A");
      await page.keyboard.type("1");
      await page.clock.runFor(900);
      await page.keyboard.type("0");
      await page.clock.runFor(700); // long enough since the first digit, but not since the last
      expect(await told()).toEqual([]);
      await page.clock.runFor(1000);
      expect(await told()).toEqual(["99213, 10 units: 1.37× the reference rate, Near reference."]);
      await page.clock.runFor(10_000);
      expect(await told()).toEqual([]);
      await expect(units).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.clock.runFor(2000);
      expect(await told()).toEqual(["99213, 8 units: 1.72× the reference rate, Near reference."]);
    });

    test("nothing is told of a number that's still half typed, or that ends as it was", async ({ page }) => {
      const told = await showResults(page);
      const units = box(page, "Units for 99213");
      await units.fill("2");
      await units.fill("");
      await page.clock.runFor(10_000);
      expect(await told()).toEqual([]);
      await units.fill("4");
      await page.clock.runFor(2000);
      expect(await told()).toEqual(["99213, 4 units: 3.43× the reference rate, Above reference."]);
      await units.fill("");
      await units.blur();
      await expect(units).toHaveValue("4");
      await page.clock.runFor(10_000);
      expect(await told()).toEqual([]);
    });

    test("confirming units tells of each line, even when done quickly", async ({ page }) => {
      const told = await showResults(page);
      await button(page, "Use 3 units for 85025 charged $90.00, line 1 of 2").click();
      await button(page, "It's 1 unit for 85025 charged $45.50").click();
      await page.clock.runFor(2000);
      expect(await told()).toEqual([
        "85025 charged $90.00, line 1 of 2, 3 units: 3.86× the reference rate, Above reference. " +
          "85025 charged $45.50, 1 unit: 5.86× the reference rate, Far above reference.",
      ]);
    });

    test("editing units away and back within 1.5s tells nothing when confirmation is unchanged, and still tells when it changed", async ({ page }) => {
      const told = await showResults(page);
      const plain = box(page, "Units for 99213");
      await plain.fill("2");
      await page.clock.runFor(400);
      await plain.fill("1");
      await page.clock.runFor(2000);
      expect(await told()).toEqual([]);

      // When a line is waiting for confirmation, ending back on 1 still confirms it and must be told.
      const hinted = box(page, "Units for 85025 charged $90.00, line 1 of 2");
      await hinted.fill("2");
      await page.clock.runFor(400);
      await hinted.fill("1");
      await page.clock.runFor(2000);
      expect(await told()).toEqual(["85025 charged $90.00, line 1 of 2, 1 unit: 11.58× the reference rate, Far above reference."]);

      // Once confirmed, editing away and back to 1 within 1.5s tells nothing again.
      await hinted.fill("2");
      await page.clock.runFor(400);
      await hinted.fill("1");
      await page.clock.runFor(2000);
      expect(await told()).toEqual([]);

      // Mixed in the same pause: only the line that actually changed is told.
      await plain.fill("2");
      await plain.fill("1");
      await box(page, "Units for 85025 charged $45.50").fill("3");
      await page.clock.runFor(2000);
      expect(await told()).toEqual(["85025 charged $45.50, 3 units: 1.95× the reference rate, Near reference."]);
    });
  });
}
