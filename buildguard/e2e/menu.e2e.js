import { expect, test } from "@playwright/test";

const LINKS = ["How it works", "FAQ", "About", "Privacy", "Analyze a bill"];

// 320x256 is a 1280x1024 window at 400% zoom (WCAG 1.4.10); 568x320 is a small phone on its side.
const SHORT_SCREENS = [
  { width: 320, height: 256 },
  { width: 568, height: 320 },
];

const menu = (page) => page.getByRole("navigation", { name: "Primary mobile" });

// No test here needs the API. Answer it locally so that nothing can reach a real one.
test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
});

async function openMenu(page, path, viewport = { width: 390, height: 844 }) {
  await page.setViewportSize(viewport);
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Open menu" }).focus();
  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeVisible();
}

// The focused link and the whole of its focus ring have to sit inside the scrolling menu, which clips them.
async function expectFocusRingInMenu(page, name) {
  const link = menu(page).getByRole("link", { name });
  await expect(link).toBeFocused();
  await expect(link).toBeInViewport({ ratio: 1 });
  const { ringWidth, above, below } = await link.evaluate(async (el) => {
    // Let the scroll that focus triggers land before measuring.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(el);
    const reach = parseFloat(outlineWidth) + parseFloat(outlineOffset);
    const box = el.getBoundingClientRect();
    const nav = el.closest("nav");
    const top = nav.getBoundingClientRect().top + nav.clientTop;
    return {
      ringWidth: outlineStyle === "none" ? 0 : parseFloat(outlineWidth),
      above: box.top - reach - top,
      below: top + nav.clientHeight - (box.bottom + reach),
    };
  });
  expect(ringWidth, `${name} shows a focus ring`).toBeGreaterThan(0);
  expect(above, `room above the focus ring on ${name}`).toBeGreaterThanOrEqual(0);
  expect(below, `room below the focus ring on ${name}`).toBeGreaterThanOrEqual(0);
}

for (const viewport of SHORT_SCREENS) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`at ${size} the open menu fits the screen and scrolls to its last link`, async ({ page }) => {
    await openMenu(page, "/", viewport);
    const box = await menu(page).boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 1000);
    await expect(menu(page).getByRole("link", { name: LINKS.at(-1) })).toBeInViewport({ ratio: 1 });
    await page.mouse.wheel(0, 1000);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test(`at ${size} tabbing through the menu both ways keeps every link and its focus ring in view`, async ({ page }) => {
    await openMenu(page, "/", viewport);
    for (const name of LINKS) {
      await page.keyboard.press("Tab");
      await expectFocusRingInMenu(page, name);
    }
    for (const name of LINKS.slice(0, -1).reverse()) {
      await page.keyboard.press("Shift+Tab");
      await expectFocusRingInMenu(page, name);
    }
  });
}

test("Escape closes the menu and returns focus to its button", async ({ page }) => {
  await openMenu(page, "/");
  await page.keyboard.press("Tab");
  await expect(menu(page).getByRole("link", { name: LINKS[0] })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
  await expect(page.getByRole("button", { name: "Open menu" })).toBeFocused();
});

for (const [path, name] of [["/faq", "FAQ"], ["/privacy", "Privacy"], ["/analyze", "Analyze a bill"]]) {
  test(`choosing the current page (${path}) closes the menu and returns focus to its button`, async ({ page }) => {
    await openMenu(page, path);
    await menu(page).getByRole("link", { name }).click();
    await expect(menu(page)).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByRole("button", { name: "Open menu" })).toBeFocused();
  });
}

test("choosing the brand link on the home page closes the menu and keeps focus on it", async ({ page }) => {
  await openMenu(page, "/");
  const brand = page.getByRole("link", { name: "MedBill Analyzer home" });
  await brand.focus();
  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeHidden();
  await expect(page).toHaveURL(/\/$/);
  await expect(brand).toBeFocused();
});

// These open the link in a new tab or window, so the page left behind shouldn't change.
for (const modifier of ["ControlOrMeta", "Shift"]) {
  for (const [path, name] of [["/faq", "FAQ"], ["/analyze", "Analyze a bill"], ["/", "MedBill Analyzer home"]]) {
    test(`${modifier}-clicking the current page's "${name}" link leaves the menu open`, async ({ page, context }) => {
      await context.route("**/api/**", (route) => route.fulfill({ json: {} }));
      await openMenu(page, path);
      const opened = context.waitForEvent("page");
      await page.getByRole("banner").getByRole("link", { name }).click({ modifiers: [modifier] });
      await opened;
      await expect(menu(page)).toBeVisible();
      await expect(page.getByRole("button", { name: "Close menu" })).not.toBeFocused();
    });
  }
}

test("choosing another page closes the menu and moves focus to its content", async ({ page }) => {
  await openMenu(page, "/");
  await menu(page).getByRole("link", { name: "FAQ" }).click();
  await expect(page).toHaveURL(/\/faq$/);
  await expect(menu(page)).toBeHidden();
  await expect(page.locator("main")).toBeFocused();
});

// Focus must not land on page content that the open menu covers (WCAG 2.2 SC 2.4.11).
for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`at ${size} tabbing past the menu's last link closes it and shows where focus went`, async ({ page }) => {
    await openMenu(page, "/", viewport);
    for (let i = 0; i < LINKS.length; i++) await page.keyboard.press("Tab");
    await expect(menu(page).getByRole("link", { name: LINKS.at(-1) })).toBeFocused();
    await page.keyboard.press("Tab");
    const first = page.locator("main").getByRole("link").first();
    await expect(first).toBeFocused();
    await expect(menu(page)).toBeHidden();
    // Measure once the smooth scroll has stopped.
    await first.evaluate(async () => {
      for (let still = 0, last = window.scrollY; still < 30; last = window.scrollY) {
        await new Promise((r) => requestAnimationFrame(r));
        still = window.scrollY === last ? still + 1 : 0;
      }
    });
    const header = await page.getByRole("banner").boundingBox();
    expect((await first.boundingBox()).y).toBeGreaterThanOrEqual(header.y + header.height);
    await expect(first).toBeInViewport({ ratio: 1 });
  });
}

test("Shift+Tab from the menu reaches its button and the brand link with the menu still open", async ({ page }) => {
  await openMenu(page, "/faq");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Close menu" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("link", { name: "MedBill Analyzer home" })).toBeFocused();
  await expect(menu(page)).toBeVisible();
});

// Closing on a press would move the page under the pointer, and the click would miss.
test("with the menu open, clicking a link on the page still follows it", async ({ page }) => {
  await openMenu(page, "/");
  await page.keyboard.press("Tab");
  const link = page.locator("main").getByRole("link", { name: "How it works" }).first();
  const box = await link.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(link).toBeFocused();
  await expect(menu(page)).toBeVisible();
  await page.mouse.up();
  await expect(page).toHaveURL(/\/how-it-works$/);
  await expect(menu(page)).toBeHidden();
});

test("turning the phone to a width without the menu closes it and keeps focus in the header", async ({ page }) => {
  await openMenu(page, "/faq");
  await page.keyboard.press("Tab");
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByRole("link", { name: "MedBill Analyzer home" })).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();
  await expect(menu(page)).toBeHidden();
});

test("turning the phone to a width that still has the menu leaves it open", async ({ page }) => {
  await openMenu(page, "/faq", { width: 320, height: 568 });
  await page.keyboard.press("Tab");
  await page.setViewportSize({ width: 568, height: 320 });
  await expect(menu(page).getByRole("link", { name: LINKS[0] })).toBeFocused();
  await expect(page.getByRole("button", { name: "Close menu" })).toBeVisible();
});

for (const [how, open] of [["Enter", (b) => b.press("Enter")], ["a click", (b) => b.click()]]) {
  test(`turning the phone straight after opening the menu with ${how} keeps focus in the header`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/faq");
    await open(page.getByRole("button", { name: "Open menu" }));
    await expect(menu(page)).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.getByRole("link", { name: "MedBill Analyzer home" })).toBeFocused();
  });
}

// A screen reader moves focus without sending Tab.
test("focus moved into the page without Tab closes the menu", async ({ page }) => {
  await openMenu(page, "/faq");
  const question = page.locator("main summary").first();
  await question.focus();
  await expect(question).toBeFocused();
  await expect(menu(page)).toBeHidden();
});

test("the footer link to the current page closes the open menu", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/faq");
  const link = page.getByRole("contentinfo").getByRole("link", { name: "FAQ" });
  await link.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(menu(page)).toBeVisible();
  await link.click();
  await expect(page.locator("main")).toBeFocused();
  await expect(menu(page)).toBeHidden();
});
