import { expect, test } from "@playwright/test";

// What a screen reader is told about the dispute letter, from asking for it to copying it.
// /api is mocked, and each letter request waits until the test answers it.
const BILL = { name: "bill.png", mimeType: "image/png", buffer: Buffer.from("\x89PNG\r\n\x1a\nfake") };
const RESULT = {
  status: "ok",
  line_items: [
    { code: "70450", charged: 1450, found_in_fee_schedule: true, rate_source: "physician_fee_schedule", medicare_rate: 106.55, overcharge_amount: 1343.45, overcharge_multiple: 13.61 },
  ],
};
const WAITING = /^Drafting your letter\. This usually takes/;
const READY = "Your letter is ready.";
const KEPT = "Your earlier results for bill.png are still below.";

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

// Opens a bill's results, presses "Generate dispute letter" and leaves the reply waiting.
async function askForLetter(page) {
  const told = await listen(page);
  const letters = [];
  const scans = [];
  await page.route("**/api/generate-letter", (r) => void letters.push(r));
  await page.route("**/api/analyze", (r) => (scans.push(r) === 1 ? r.fulfill({ json: RESULT }) : undefined));
  await page.goto("/analyze");
  await page.locator('input[type="file"]').setInputFiles(BILL);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  await page.getByLabel(/I checked each line's Units/).check();
  await told();
  await page.getByRole("button", { name: "Generate dispute letter" }).click();
  await expect.poll(() => letters.length).toBe(1);
  return {
    told,
    letters,
    scans,
    succeed: () => letters.at(-1).fulfill({ json: { status: "ok", letter: "Dear Billing Office,\n\nCPT 70450: billed $1,450.00." } }),
    fail: () => letters.at(-1).fulfill({ status: 500, json: { detail: "The letter service is busy." } }),
  };
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    test("the wait and the letter's arrival are told, even to someone who moved on", async ({ page }) => {
      const { told, letters, succeed, fail } = await askForLetter(page);
      const field = page.getByLabel("Provider name");
      const letter = page.getByLabel("Generated dispute letter");
      expect(await told()).toEqual([expect.stringMatching(WAITING)]);
      await field.focus();
      await succeed();
      await expect(letter).toBeVisible();
      expect(await told()).toEqual([READY]);
      await expect(field).toBeFocused();

      const again = page.getByRole("button", { name: "Draft again" });
      await again.click();
      await expect.poll(() => letters.length).toBe(2);
      expect(await told()).toEqual([expect.stringMatching(WAITING)]);
      await fail(); // told once, by the message itself
      await expect(page.getByRole("alert").getByText("The letter service is busy.")).toBeVisible();
      expect(await told()).toEqual(["The letter service is busy."]);

      await again.click();
      await expect.poll(() => letters.length).toBe(3);
      await field.focus();
      expect(await told()).toEqual([expect.stringMatching(WAITING)]);
      await succeed();
      await expect(letter).toBeEditable();
      expect(await told()).toEqual([READY]);
    });

    test("a long wait for a letter says so once, on screen and aloud, each time", async ({ page }) => {
      await page.clock.install();
      const { told, letters, succeed } = await askForLetter(page);
      const usual = page.locator("p:not([aria-live])", { hasText: /^This usually takes 5 to 15 seconds/ });
      const long = page.locator("p:not([aria-live])", { hasText: /^Still working\..* up to 2 minutes/ });
      for (const again of [false, true]) {
        if (again) {
          await page.getByRole("button", { name: "Draft again" }).click();
          await expect.poll(() => letters.length).toBe(2);
        }
        expect(await told()).toEqual([expect.stringMatching(WAITING)]);
        await page.clock.fastForward(10_000); // still within the usual time
        await expect(usual).toBeVisible();
        expect(await told()).toEqual([]);
        await page.clock.fastForward(6_000);
        await expect(long).toBeVisible();
        await expect(usual).toHaveCount(0);
        expect(await told()).toEqual([`Drafting your letter. ${await long.innerText()}`]);
        await page.clock.fastForward(60_000);
        expect(await told()).toEqual([]);
        await succeed();
        await expect(page.getByLabel("Generated dispute letter")).toBeEditable();
        await expect(long).toHaveCount(0);
        expect(await told()).toEqual([READY]);
      }
    });

    test("a letter that's out of date when it arrives says so", async ({ page }) => {
      const { told, succeed } = await askForLetter(page);
      await page.getByLabel("Provider name").fill("Made-up Clinic");
      await told();
      await succeed();
      await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
      const heard = await told();
      expect(heard).toContain(READY);
      expect(heard.join("\n")).toContain("This letter is out of date");
    });

    for (const outcome of ["succeed", "fail"]) {
      test(`a draft that ${outcome}s while its results are hidden is told when they're back`, async ({ page }) => {
        const asked = await askForLetter(page);
        await page.getByRole("button", { name: "Analyze bill" }).click();
        await expect.poll(() => asked.scans.length).toBe(2);
        await expect(page.getByRole("heading", { name: "Your results" })).toBeHidden();
        await asked.told();
        const arrived = page.waitForResponse("**/api/generate-letter");
        await asked[outcome]();
        await arrived;
        await page.waitForTimeout(200); // long enough for it to be told too soon
        expect(await asked.told()).toEqual([]); // new results would replace it

        await asked.scans.at(-1).fulfill({ status: 500, json: { detail: "The scan failed." } });
        await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
        const late = outcome === "succeed" ? READY : "Your letter wasn't drafted. The letter service is busy.";
        expect((await asked.told()).sort()).toEqual(["The scan failed.", KEPT, late]);
        await expect(page.getByRole("button", { name: "Analyze bill" })).toBeFocused();
        if (outcome === "succeed") return;

        // The next failed scan says nothing more about that letter.
        await page.getByRole("button", { name: "Analyze bill" }).click();
        await expect.poll(() => asked.scans.length).toBe(3);
        await asked.told();
        await asked.scans.at(-1).fulfill({ status: 500, json: { detail: "The scan failed." } });
        await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
        expect((await asked.told()).sort()).toEqual(["The scan failed.", KEPT]);
      });
    }

    test("a letter already told isn't told again when the same bill fails to analyze", async ({ page }) => {
      const { told, scans, succeed } = await askForLetter(page);
      await succeed();
      await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
      expect(await told()).toContain(READY);
      for (const count of [2, 3]) {
        await page.getByRole("button", { name: "Analyze bill" }).click();
        await expect.poll(() => scans.length).toBe(count);
        await told();
        await scans.at(-1).fulfill({ status: 500, json: { detail: "The scan failed." } });
        await expect(page.getByLabel("Generated dispute letter")).toBeVisible();
        expect((await told()).sort()).toEqual(["The scan failed.", KEPT]);
      }
    });

    for (const outcome of ["succeed", "fail"]) {
      test(`a draft that ${outcome}s while hidden is still told if typed codes are checked before it could be`, async ({ page }) => {
        const asked = await askForLetter(page);
        await page.route("**/api/lookup", (r) => r.fulfill({ status: 500, json: { detail: "The check failed." } }));
        await page.getByRole("button", { name: "Type the codes in yourself" }).click();
        await page.getByLabel("Code", { exact: true }).fill("99213");
        await page.getByLabel("Amount charged").fill("250");
        await page.getByRole("button", { name: "Analyze bill" }).click();
        await expect.poll(() => asked.scans.length).toBe(2);
        const arrived = page.waitForResponse("**/api/generate-letter");
        await asked[outcome]();
        await arrived;
        await page.waitForTimeout(200); // long enough for the page to take it in
        await asked.told();
        await page.getByRole("button", { name: "Check these codes" }).click();
        await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
        expect(await asked.told()).toContain(outcome === "succeed" ? READY : "Your letter wasn't drafted. The letter service is busy.");
      });
    }

    test("Copy says whether it worked", async ({ page }) => {
      const { told, succeed } = await askForLetter(page);
      await succeed();
      const copy = page.getByRole("button", { name: "Copy" });
      await copy.waitFor();
      await told();
      await page.evaluate(() => (navigator.clipboard.writeText = () => Promise.reject(new Error("blocked"))));
      await copy.click();
      await expect(page.getByText("Couldn't copy automatically.", { exact: false })).toBeVisible();
      expect(await told()).toEqual(["Couldn't copy automatically. Select the letter and copy manually."]);
      await page.evaluate(() => (navigator.clipboard.writeText = () => Promise.resolve()));
      await copy.click();
      await expect(page.getByText("Copied to clipboard")).toBeVisible();
      expect(await told()).toEqual(["Copied to clipboard"]);
    });

    test("the message after Copy doesn't move the letter or the buttons", async ({ page }) => {
      const { succeed } = await askForLetter(page);
      await succeed();
      const letter = page.getByLabel("Generated dispute letter");
      const copy = page.getByRole("button", { name: /^Cop/ });
      const tops = () =>
        Promise.all([letter, copy, page.getByRole("button", { name: "Print" })].map((l) => l.evaluate((el) => el.getBoundingClientRect().top + window.scrollY)));
      await copy.waitFor();
      for (const width of viewport.width === 390 ? [390, 320, 360, 640, 700] : [1280]) {
        await page.setViewportSize({ width, height: viewport.height });
        const before = await tops();
        for (const [works, message] of [[false, "Couldn't copy automatically."], [true, "Copied to clipboard"]]) {
          await page.evaluate((ok) => (navigator.clipboard.writeText = () => (ok ? Promise.resolve() : Promise.reject(new Error("blocked")))), works);
          await copy.click();
          await expect(page.getByText(message)).toBeInViewport({ ratio: 1 });
          expect(await tops(), `"${message}" at ${width}px`).toEqual(before);
        }
        await expect(page.getByText("Copied to clipboard")).toHaveCount(0);
        expect(await tops(), `after the message at ${width}px`).toEqual(before);
      }
    });
  });
}
