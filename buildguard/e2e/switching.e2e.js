import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

// Moving between a bill, the sample and typed codes: nothing chosen is lost without warning, and
// each message is about what's happening now.
const LINE = { code: "99213", charged: 250, found_in_fee_schedule: true, rate_source: "physician_fee_schedule", medicare_rate: 91, overcharge_amount: 159, overcharge_multiple: 2.75 };
const found = (...lines) => ({ json: { status: "ok", request_id: "e2e", line_items_found: lines.length, line_items: lines } });
const FAIL = { status: 500, json: { detail: "The check failed." } };
const BILL = { name: "bill.png", mimeType: "image/png", buffer: Buffer.from("\x89PNG\r\n\x1a\nfake") };

const picker = (page) => page.locator('input[type="file"]');
const zone = (page) => page.locator("label", { hasText: "PNG, JPEG, or PDF" });
const analyze = (page) => page.getByRole("button", { name: "Analyze bill" });
const typeCodes = (page) => page.getByRole("button", { name: "Type the codes in yourself" });
const check = (page) => page.getByRole("button", { name: "Check these codes" });
const selected = (page) => page.getByText("Selected: bill.png");

async function open(page) {
  // Playwright starts catching file pickers at the first listener, but a key press can beat it there.
  page.on("filechooser", () => {});
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/api/warm", (route) => route.fulfill({ status: 204, body: "" }));
  await page.goto("/analyze");
}

async function fillCodes(page) {
  await typeCodes(page).click();
  await page.getByLabel("Code").fill("99213");
  await page.getByLabel("Amount charged").fill("250");
}

test.describe("picking the same bill again", () => {
  test.use({ hasTouch: true });
  for (const [how, openPicker] of [
    ["mouse", (page) => zone(page).click()],
    ["touch", (page) => zone(page).tap()],
    ["keyboard", (page) => picker(page).press("Enter")],
  ]) {
    test(`by ${how} works after the sample, typed codes and a refused file`, async ({ page }, testInfo) => {
      await open(page);
      await page.route("**/api/lookup", (route) => route.fulfill(found(LINE)));
      // Files on disk, so the browser sees the very same file each time.
      const bill = testInfo.outputPath("bill.png");
      const notes = testInfo.outputPath("notes.txt");
      await writeFile(bill, BILL.buffer);
      await writeFile(notes, "made up");
      const pick = async (path) => {
        const chooser = page.waitForEvent("filechooser");
        await openPicker(page);
        await (await chooser).setFiles(path);
      };
      const pickBill = async () => {
        await pick(bill);
        await expect(selected(page)).toBeVisible();
        await expect(analyze(page)).toBeEnabled();
      };
      await pickBill();
      await page.getByRole("button", { name: "See a sample analysis" }).click();
      await expect(analyze(page)).toBeDisabled();
      await pickBill();
      await fillCodes(page);
      await check(page).click();
      await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
      await expect(analyze(page)).toBeDisabled();
      await pickBill();
      await pick(notes);
      await expect(page.getByRole("alert")).toContainText("notes.txt");
      await pickBill();
    });
  }
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    test("checking codes during a slow bill analysis starts its own wait", async ({ page }) => {
      await page.clock.install();
      await open(page);
      await page.route("**/api/analyze", () => {}); // never answers
      await page.route("**/api/lookup", () => {});
      await fillCodes(page);
      await picker(page).setInputFiles(BILL);
      await analyze(page).click();
      await page.clock.runFor(9000);
      await expect(page.getByText(/Still working/)).toBeVisible();

      await check(page).click();
      await expect(page.getByText("Checking your codes…")).toBeVisible();
      await page.clock.runFor(7000);
      await expect(page.getByText("Checking your codes…")).toBeVisible();
      await page.clock.runFor(2000);
      await expect(page.getByText(/Still working/)).toBeVisible();
    });

    test("analyzing the bill again during a slow code check starts its own wait, in view", async ({ page }) => {
      await page.clock.install();
      await open(page);
      const held = [];
      await page.route("**/api/analyze", (route) => void held.push(route));
      await page.route("**/api/lookup", () => {});
      await picker(page).setInputFiles(BILL);
      await analyze(page).click();
      await expect.poll(() => held.length).toBe(1);
      await held[0].fulfill(found(LINE));
      await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
      await fillCodes(page);
      await check(page).click();
      await page.clock.runFor(9000);
      await expect(page.getByText(/Still working/)).toBeVisible();

      await analyze(page).click();
      await expect(page.getByText(/Analyzing your bill…/)).toBeVisible();
      await page.clock.runFor(1000); // let the scroll finish
      await expect(page.getByText(/Analyzing your bill…/)).toBeInViewport({ ratio: 1 });
      await page.clock.runFor(6000);
      await expect(page.getByText(/Analyzing your bill…/)).toBeVisible();
      await page.clock.runFor(2000);
      await expect(page.getByText(/Still working/)).toBeVisible();
    });
  });
}

test("opening the typed codes form keeps a bill that's chosen but not analyzed yet", async ({ page }) => {
  await open(page);
  await picker(page).setInputFiles(BILL);
  await typeCodes(page).click();
  await expect(page.getByLabel("Code")).toBeFocused();
  await expect(selected(page)).toBeVisible();
  await typeCodes(page).click();
  await expect(analyze(page)).toBeEnabled();
});

test("a failed check of typed codes keeps a chosen bill; one that works replaces it", async ({ page }) => {
  await open(page);
  const held = [];
  await page.route("**/api/lookup", (route) => void held.push(route));
  await fillCodes(page);
  await picker(page).setInputFiles(BILL);
  await check(page).click();
  await expect.poll(() => held.length).toBe(1);
  await held[0].fulfill(FAIL);
  await expect(page.getByText("The check failed.")).toBeVisible();
  await expect(selected(page)).toBeVisible();
  await expect(analyze(page)).toBeEnabled();

  await check(page).click();
  await expect.poll(() => held.length).toBe(2);
  await held[1].fulfill(found(LINE));
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  await expect(selected(page)).toHaveCount(0);
});

test("closing and reopening the form during a check keeps the bill named, even one with no billing lines", async ({ page }) => {
  await open(page);
  await page.route("**/api/analyze", (route) => route.fulfill(found()));
  await page.route("**/api/lookup", () => {}); // never answers
  await fillCodes(page);
  await picker(page).setInputFiles(BILL);
  await analyze(page).click();
  await expect(page.getByRole("heading", { name: "No billing lines found" })).toBeVisible();
  await check(page).click();
  await expect(page.getByText("Checking your codes…")).toBeVisible();
  await typeCodes(page).click();
  await expect(page.getByLabel("Code")).toBeHidden();
  await typeCodes(page).click();
  await expect(page.getByLabel("Code")).toBeFocused();
  await expect(selected(page)).toBeVisible();
  await expect(analyze(page)).toBeEnabled();
});

test("a failed check after a bill with no billing lines doesn't promise earlier results", async ({ page }) => {
  await open(page);
  await page.route("**/api/analyze", (route) => route.fulfill(found()));
  await page.route("**/api/lookup", (route) => route.fulfill(FAIL));
  await fillCodes(page);
  await picker(page).setInputFiles(BILL);
  await analyze(page).click();
  await expect(page.getByRole("heading", { name: "No billing lines found" })).toBeVisible();
  await check(page).click();
  await expect(page.getByText("The check failed.")).toBeVisible();
  await expect(page.getByText(/earlier results/)).toHaveCount(0);
  await expect(page.getByText("We couldn't find any billing lines in that file.")).toBeVisible();
});
