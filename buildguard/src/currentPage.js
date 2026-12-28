// Choosing the page you're already on doesn't change the route, so App won't go to the
// top of the page and focus it. The header and footer links do that with these.

// Modified clicks open a new tab or window and leave this page alone.
export const staysHere = (e, to, pathname) => to === pathname && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);

export function goToTop({ focusMain = true } = {}) {
  if (focusMain) document.getElementById("main")?.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: "instant" });
}
