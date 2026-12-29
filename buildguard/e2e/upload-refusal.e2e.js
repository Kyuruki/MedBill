import { expect, test } from "@playwright/test";

// A refused file changes nothing but its message, so people have to see that message at once.
const ANALYZE_OK = {
  status: "ok",
  request_id: "e2e",
  line_items_found: 1,
  line_items: [
    { code: "99213", charged: 250, found_in_fee_schedule: true, rate_source: "physician_fee_schedule", medicare_rate: 91, overcharge_amount: 159, overcharge_multiple: 2.75 },
  ],
};
const BILL = { name: "bill.png", mimeType: "image/png", buffer: Buffer.from("\x89PNG\r\n\x1a\nfake") };
const NOTES = { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("made up") };
const REFUSED = "notes.txt: That file type isn't supported";

const SIZES = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 1280, height: 720 },
];

const picker = (page) => page.locator('input[type="file"]');
const zone = (page) => page.locator("label", { hasText: "PNG, JPEG, or PDF" });
const refusal = (page) => page.getByRole("alert").locator("p", { hasText: REFUSED });

async function open(page) {
  // Playwright starts catching file pickers at the first listener, but a key press can beat it there.
  page.on("filechooser", () => {});
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/api/warm", (route) => route.fulfill({ status: 204, body: "" }));
  await page.route("**/api/analyze", (route) => route.fulfill({ json: ANALYZE_OK }));
  await page.route("**/api/generate-letter", (route) => route.fulfill({ json: { status: "ok", letter: "Dear Billing Office," } }));
  await page.goto("/analyze");
}

// Playwright scrolls to what it presses, and the page animates that. Pressing while it's still moving
// would carry the page on past where the refusal puts it, so bring the upload box up beforehand.
const bringUp = (page) => zone(page).evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));

// Opens the real file picker with `how`, then picks `file` in it.
async function pick(page, how, file) {
  const chooser = page.waitForEvent("filechooser");
  await how();
  await (await chooser).setFiles(file);
}

async function dropNotes(page) {
  const dataTransfer = await page.evaluateHandle(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["made up"], "notes.txt", { type: "text/plain" }));
    return dt;
  });
  await zone(page).dispatchEvent("drop", { dataTransfer });
}

// Fully on screen and clear of the sticky header, the moment it's there.
async function expectInFullView(page) {
  const box = await refusal(page).evaluate((el) => {
    const { top, bottom } = el.getBoundingClientRect();
    return { top: top - document.querySelector("header").getBoundingClientRect().bottom, bottom: window.innerHeight - bottom };
  });
  expect(box.top).toBeGreaterThan(-1); // scrolling lands on whole pixels
  expect(box.bottom).toBeGreaterThan(-1);
  return box;
}

const description = (page) =>
  picker(page).evaluate((el) =>
    el.getAttribute("aria-describedby").split(" ").map((id) => document.getElementById(id)?.textContent ?? "(missing)").join(" | "),
  );

for (const size of SIZES) {
  test.describe(`at ${size.width}px`, () => {
    test.use({ viewport: size, hasTouch: true });

    for (const [how, refuse] of [
      ["picked by mouse", (page) => pick(page, () => zone(page).click(), NOTES)],
      ["picked by touch", (page) => pick(page, () => zone(page).tap(), NOTES)],
      ["picked by keyboard", (page) => pick(page, () => page.keyboard.press("Enter"), NOTES)],
      ["dropped", dropNotes],
    ]) {
      test(`a refused file ${how} says so in view, and focus stays put`, async ({ page }) => {
        await open(page);
        await bringUp(page);
        await picker(page).focus(); // where the browser leaves it once the picker closes
        await refuse(page);
        await expect(refusal(page)).toBeVisible();
        await expectInFullView(page);
        await expect(picker(page)).toBeFocused();
      });
    }

    test("a refusal scrolled up out of view comes back clear of the header", async ({ page }) => {
      await open(page);
      await page.emulateMedia({ reducedMotion: "reduce" }); // no smooth scroll to the results still going
      await picker(page).setInputFiles(BILL);
      await page.getByRole("button", { name: "Analyze bill" }).click();
      await expect(page.getByRole("heading", { name: "Your results" })).toBeInViewport();
      await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" }));
      await picker(page).setInputFiles(NOTES);
      await expect(refusal(page)).toBeVisible();
      await expectInFullView(page);
    });

    for (const edge of ["just below the header", "at the bottom of the screen"]) {
      test(`refusing again doesn't move the page when the message is in view ${edge}`, async ({ page }) => {
        await open(page);
        // Results make the page long enough to scroll the message right up to the header.
        await page.emulateMedia({ reducedMotion: "reduce" }); // no smooth scroll to them still going
        await picker(page).setInputFiles(BILL);
        await page.getByRole("button", { name: "Analyze bill" }).click();
        await expect(page.getByRole("heading", { name: "Your results" })).toBeInViewport();
        await dropNotes(page);
        await expect(refusal(page)).toBeVisible();
        await refusal(page).evaluate((el, atTop) => {
          const { top, bottom } = el.getBoundingClientRect();
          const header = document.querySelector("header").getBoundingClientRect().bottom;
          window.scrollBy({ top: atTop ? Math.floor(top - header - 2) : Math.ceil(bottom - window.innerHeight + 2), behavior: "instant" });
          el.dataset.old = "yes";
        }, edge === "just below the header");
        const { top, bottom } = await expectInFullView(page);
        expect(edge === "just below the header" ? top : bottom).toBeLessThan(5);
        const before = await page.evaluate(() => window.scrollY);
        await dropNotes(page);
        await expect(refusal(page)).not.toHaveAttribute("data-old"); // put on the page afresh
        expect(await page.evaluate(() => window.scrollY)).toBe(before);
      });
    }
  });
}

test("the file picker doesn't hold a refused file, and its description says why until a good one is chosen", async ({ page }) => {
  await open(page);
  const hint = await description(page);
  await picker(page).setInputFiles(NOTES);
  await expect(refusal(page)).toBeVisible();
  expect(await picker(page).evaluate((el) => el.files.length)).toBe(0);
  expect(await description(page)).toContain(`${hint} | ${REFUSED}`);

  await picker(page).setInputFiles(BILL);
  await expect(page.getByRole("alert")).toBeEmpty();
  expect(await picker(page).evaluate((el) => el.files[0].name)).toBe("bill.png");
  expect(await description(page)).toBe(hint);
});

test("a file with nothing in it is refused, picked or dropped, and nothing is sent", async ({ page }) => {
  await open(page);
  const empty = page.getByRole("alert").locator("p", { hasText: "bill.pdf: That file is empty" });
  await picker(page).setInputFiles({ name: "bill.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(0) });
  await expect(empty).toBeVisible();
  await expect(page.getByRole("button", { name: "Analyze bill" })).toBeDisabled();

  await picker(page).setInputFiles(BILL);
  await expect(empty).toHaveCount(0);
  const dataTransfer = await page.evaluateHandle(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([], "bill.pdf", { type: "application/pdf" }));
    return dt;
  });
  await zone(page).dispatchEvent("drop", { dataTransfer });
  await expect(empty).toBeVisible();
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
});

test("picking the same refused file twice says so again", async ({ page }) => {
  await open(page);
  await pick(page, () => zone(page).click(), NOTES);
  await refusal(page).evaluate((el) => (el.dataset.old = "yes"));
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await pick(page, () => zone(page).click(), NOTES);
  await expect(refusal(page)).toHaveCount(1);
  await expect(refusal(page)).not.toHaveAttribute("data-old");
  await expectInFullView(page);
});

test("a refusal shown in view keeps the results, chosen file, units and drafted letter", async ({ page }) => {
  await open(page);
  await picker(page).setInputFiles(BILL);
  await page.getByRole("button", { name: "Analyze bill" }).click();
  const units = page.getByLabel("Units for 99213").filter({ visible: true });
  await units.fill("1");
  await page.getByLabel(/I checked each line's Units/).check();
  await page.getByRole("button", { name: "Generate dispute letter" }).click();
  const letter = page.getByLabel("Generated dispute letter");
  await letter.fill("My edited letter.");
  await units.fill("2");

  await picker(page).setInputFiles(NOTES);
  await expect(refusal(page)).toBeVisible();
  await expectInFullView(page);
  await expect(page.getByText("Selected: bill.png")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
  await expect(units).toHaveValue("2");
  await expect(letter).toHaveValue("My edited letter.");
});
