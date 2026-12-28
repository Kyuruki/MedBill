import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const PAGES = [
  ["/", /Check your medical bill against Medicare rates/],
  ["/analyze", "Analyze a bill | MedBill Analyzer"],
  ["/how-it-works", "How it works | MedBill Analyzer"],
  ["/faq", "FAQ | MedBill Analyzer"],
  ["/privacy", "Consumer Health Data Privacy Policy | MedBill Analyzer"],
  ["/about", "About | MedBill Analyzer"],
];

for (const [path, title] of PAGES) {
  test(`${path} deep-links, sets its title, and has no WCAG 2.1 AA violations`, async ({ page }) => {
    await page.goto(path);
    await expect(page).toHaveTitle(title);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
}

test("unknown routes render the 404 page", async ({ page }) => {
  await page.goto("/definitely-not-a-page");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});

test("client-side navigation moves focus to main content", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "FAQ" }).click();
  await expect(page).toHaveTitle("FAQ | MedBill Analyzer");
  await expect(page.locator("main")).toBeFocused();
});

test("mobile menu opens and navigates", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const toggle = page.getByRole("button", { name: "Open menu" });
  await toggle.click();
  await expect(page.getByRole("button", { name: "Close menu" })).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("navigation", { name: "Primary mobile" }).getByRole("link", { name: "About" }).click();
  await expect(page).toHaveURL(/\/about$/);
});

test("skip link is the first tab stop and targets main", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await expect(skip).toHaveAttribute("href", "#main");
});

test("on a phone the menu reaches Privacy, and its processor list isn't cut off", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: /menu/i }).click();
  await page.getByRole("navigation", { name: "Primary mobile" }).getByRole("link", { name: "Privacy" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole("list", { name: "Who processes your data" }).getByText("Anthropic")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});

test("home renders and film load, and the film respects reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const hero = page.getByRole("img", { name: /printed itemized bill/ });
  await expect(hero).toBeVisible();
  // The page can finish loading before the image does.
  await expect.poll(() => hero.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);

  const film = page.locator("video");
  await film.evaluate((v) => v.readyState >= 1 || new Promise((r) => v.addEventListener("loadedmetadata", r, { once: true })));
  expect(await film.evaluate((v) => [Math.round(v.duration), v.muted, v.paused])).toEqual([16, true, true]);
});

test("the privacy policy covers codes typed in by hand", async ({ page }) => {
  await page.goto("/privacy");
  const collected = page.getByRole("region", { name: /What we collect/ });
  await expect(collected).toContainText("codes, amounts and units you type in yourself");
  const processors = page.getByRole("table");
  await expect(processors.getByRole("row", { name: /Vercel/ })).toContainText("codes and amounts you type in");
  await expect(processors.getByRole("row", { name: /Modal/ })).toContainText("codes and amounts you type in");
  await expect(processors.getByRole("row", { name: /Neon/ })).toContainText("billing codes to look up");
});

test("printing the FAQ prints every answer, open or closed", async ({ page }) => {
  await page.goto("/faq");
  const answers = page.locator("details > p");
  await page.locator("summary").first().click();
  const total = await answers.count();
  expect(total).toBeGreaterThan(1);
  await expect(answers.filter({ visible: true })).toHaveCount(1);

  await page.emulateMedia({ media: "print" });
  await expect(answers.filter({ visible: true })).toHaveCount(total);
  await page.emulateMedia({ media: "screen" });
  await expect(answers.filter({ visible: true })).toHaveCount(1);
});

for (const path of ["/faq/", "/FAQ", "/%66aq"]) {
  test(`${path} is the FAQ page, so it has the FAQ title and isn't marked as missing`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Questions, answered plainly" })).toBeVisible();
    await expect(page).toHaveTitle("FAQ | MedBill Analyzer");
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://medbill.kyuruki.cc/faq");
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
  });
}

test("an encoded slash isn't the FAQ page, so it's titled and marked as missing", async ({ page }) => {
  await page.goto("/faq%2F");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page).toHaveTitle("Page not found | MedBill Analyzer");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
});

test("going back to a missing page says that it's missing, not the home page's name", async ({ page }) => {
  await page.goto("/nowhere");
  await page.getByRole("link", { name: "MedBill" }).first().click();
  const spoken = page.locator("div.sr-only[aria-live=polite]");
  await expect(spoken).toHaveText(/^MedBill Analyzer/);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(spoken).toHaveText("Page not found | MedBill Analyzer");
});

for (const width of [320, 390]) {
  test(`with text at 200% the home page's opening isn't cut off at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await page.evaluate(() => document.fonts.ready);
    // The section clips what sticks out, so measure the text itself, line by line.
    const right = await page.getByRole("region", { name: /Find the charges/ }).evaluate((section) => {
      const range = document.createRange();
      range.selectNodeContents(section);
      return Math.max(...[...range.getClientRects()].filter((r) => r.width).map((r) => r.right));
    });
    expect(right).toBeLessThanOrEqual(width);
  });
}

for (const size of [150, 200]) {
  test(`with text at ${size}% the About page's cards keep their words inside`, async ({ page }) => {
    await page.goto("/about");
    await expect(page.locator("dl > div")).toHaveCount(3);
    await page.addStyleTag({ content: `html { font-size: ${size}%; }` });
    await page.evaluate(() => document.fonts.ready);
    for (const width of [640, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const past = await page.locator("dl > div").evaluateAll((cards) =>
        cards.map((card) => {
          const range = document.createRange();
          range.selectNodeContents(card);
          const right = Math.max(...[...range.getClientRects()].map((r) => r.right));
          return right - (card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight));
        }),
      );
      expect(Math.max(...past), `at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

// The address doesn't change, so without help the link looks broken.
for (const [path, name] of [["/faq", "FAQ"], ["/", "MedBill Analyzer"], ["/analyze", "Analyze a bill"]]) {
  test(`the footer link to the current page (${path}) goes back to its top`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" }); // no smooth scroll still running at Enter
    await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.getByRole("contentinfo").getByRole("link", { name, exact: true }).focus();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await page.keyboard.press("Enter");
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page.locator("main")).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
  });
}

test("opening the footer's current page in a new tab leaves this one where it is", async ({ page }) => {
  await page.goto("/faq");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const link = page.getByRole("contentinfo").getByRole("link", { name: "FAQ" });
  await link.focus();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const [tab] = await Promise.all([page.context().waitForEvent("page"), link.click({ modifiers: ["ControlOrMeta"] })]);
  await tab.close();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect(link).toBeFocused();
});

for (const [path, name] of [["/faq", "FAQ"], ["/", "MedBill Analyzer home"], ["/analyze", "Analyze a bill"]]) {
  test(`the header link to the current page (${path}) goes back to its top, unless it opens a new tab`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.context().route("**/api/**", (route) => route.fulfill({ json: {} }));
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 200));
    const scrolled = () => page.evaluate(() => window.scrollY);
    await expect.poll(scrolled).toBe(200);
    const link = page.getByRole("banner").getByRole("link", { name, exact: true });
    const [tab] = await Promise.all([page.context().waitForEvent("page"), link.click({ modifiers: ["ControlOrMeta"] })]);
    await expect(tab).toHaveURL(new RegExp(`${path}$`));
    await tab.close();
    expect(await scrolled()).toBe(200);

    await link.click();
    await expect.poll(scrolled).toBe(0);
    await expect(page.locator("main")).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
  });
}

test("on a phone the header links to the current page go back to its top too", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  const scrolled = () => page.evaluate(() => window.scrollY);
  for (const path of ["/", "/faq", "/ with the menu open"]) {
    await page.goto(path.split(" ")[0]);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 500));
    await expect.poll(scrolled).toBe(500);
    // With the menu open, focus stays in the header all along, so the page isn't read out too.
    await page.evaluate(() => {
      window.pageFocused = false;
      document.getElementById("main").addEventListener("focus", () => (window.pageFocused = true));
    });
    const pageFocused = () => page.evaluate(() => window.pageFocused);
    if (path === "/ with the menu open") {
      await page.getByRole("button", { name: "Open menu" }).click();
      const brand = page.getByRole("link", { name: "MedBill Analyzer home" });
      await brand.click();
      await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();
      await expect(brand).toBeFocused();
      expect(await pageFocused()).toBe(false);
    } else if (path === "/") {
      await page.getByRole("link", { name: "MedBill Analyzer home" }).click();
      await expect(page.locator("main")).toBeFocused();
    } else {
      await page.getByRole("button", { name: "Open menu" }).click();
      await page.getByRole("navigation", { name: "Primary mobile" }).getByRole("link", { name: "FAQ" }).click();
      await expect(page.getByRole("button", { name: "Open menu" })).toBeFocused();
      expect(await pageFocused()).toBe(false);
    }
    await expect.poll(scrolled).toBe(0);
  }
});
