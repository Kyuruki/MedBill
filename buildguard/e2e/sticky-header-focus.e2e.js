import { expect, test } from "@playwright/test";

// The header is sticky, so a focused control has to scroll in clear of it (WCAG 2.2
// SC 2.4.11, Focus Not Obscured). Tabbing backwards exposes this, because controls
// enter from the top of the screen. Which ones get hidden depends on the window
// height, so each page is walked at a size where that happened.
test.use({ contextOptions: { reducedMotion: "reduce" } });

for (const [path, width, height] of [
  ["/faq", 390, 844],
  ["/faq", 1280, 720],
  ["/", 390, 667],
  ["/", 1280, 900],
  ["/how-it-works", 390, 667],
  ["/about", 390, 667],
  ["/privacy", 1280, 900],
  ["/not-a-page", 390, 720],
]) {
  test(`tabbing back up ${path} at ${width}x${height} keeps focus clear of the header`, async ({ page }) => {
    await page.route("**/api/**", (route) => route.abort());
    await page.setViewportSize({ width, height });
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.getByRole("contentinfo").getByRole("link").last().focus();

    const total = await page.locator("main").locator("a, button, summary, video").count();
    const reached = new Set();
    const covered = new Set();
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Shift+Tab");
      const stop = await page.evaluate(async () => {
        // Let the scroll that focus triggers land before measuring.
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const el = document.activeElement;
        if (!el.closest("main, footer")) return null;
        const { outlineWidth, outlineOffset } = getComputedStyle(el);
        const ringTop = el.getBoundingClientRect().top - parseFloat(outlineWidth) - parseFloat(outlineOffset);
        return {
          name: el.innerText?.trim() || el.tagName,
          index: [...document.querySelectorAll("main :is(a, button, summary, video)")].indexOf(el),
          covered: ringTop < document.querySelector("header").getBoundingClientRect().bottom,
        };
      });
      if (!stop) break;
      if (stop.index >= 0) reached.add(stop.index);
      if (stop.covered) covered.add(stop.name);
    }

    expect([...covered]).toEqual([]);
    // Guard against passing because the walk stopped early.
    expect(total).toBeGreaterThan(0);
    expect(reached.size).toBe(total);
  });
}
