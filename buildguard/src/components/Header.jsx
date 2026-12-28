import { useEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { NAV } from "../content.js";
import { goToTop, staysHere } from "../currentPage.js";
import { Button, Container } from "./ui.jsx";
import BrandMark from "./BrandMark.jsx";

function navLinkClass({ isActive }) {
  return [
    "rounded-md px-1 py-1 text-sm font-medium transition-colors",
    isActive ? "text-brand-700" : "text-ink-soft hover:text-ink",
  ].join(" ");
}

export default function Header() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const headerRef = useRef(null);
  const brandRef = useRef(null);
  const toggleRef = useRef(null);
  const menuRef = useRef(null);

  // Close the mobile menu whenever the route changes (covers link clicks AND
  // browser back/forward) using the recommended "adjust state during render"
  // pattern, no effect needed.
  const [prevPath, setPrevPath] = useState(location.pathname);
  if (location.pathname !== prevPath) {
    setPrevPath(location.pathname);
    setOpen(false);
  }

  // With the menu open this also closes it, and focus stays in the header. Closing hides the
  // menu's own links, so those hand focus to the button; the brand link keeps it.
  const topIfCurrent = (e, to) => {
    if (!staysHere(e, to, location.pathname)) return;
    goToTop({ focusMain: !open });
    if (!open) return;
    setOpen(false);
    (menuRef.current?.contains(e.currentTarget) ? toggleRef : brandRef).current?.focus();
  };

  // Close on Escape while the menu is open. Hiding a focused link would drop
  // keyboard focus, so hand it back to the button first.
  // Also close when focus moves from the header to the page, which the menu covers: on
  // focusout, so the menu is gone before the browser scrolls to what gets focus, and on
  // focusin for when nothing had focus. Not in the middle of a press: closing would move
  // the page before the click lands.
  // And close when the window gets too wide for the menu, so it can't reappear later.
  useEffect(() => {
    if (!open) return;
    let pressing = false;
    const onKey = (e) => {
      pressing = false;
      if (e.key !== "Escape") return;
      if (menuRef.current?.contains(document.activeElement)) toggleRef.current?.focus();
      setOpen(false);
    };
    const onPress = () => {
      pressing = true;
    };
    const onClick = () => {
      pressing = false;
    };
    const onFocusMove = (e) => {
      const to = e.type === "focusin" ? e.target : e.relatedTarget;
      if (!pressing && to && !headerRef.current?.contains(to)) setOpen(false);
    };
    const onResize = () => {
      if (toggleRef.current?.offsetParent) return; // the menu button is still displayed
      // The browser may already have dropped focus from the hidden link to the body.
      const focused = document.activeElement;
      if (focused === document.body || headerRef.current?.contains(focused)) brandRef.current?.focus();
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPress);
    window.addEventListener("click", onClick, true); // before the click's own handlers move focus
    window.addEventListener("focusout", onFocusMove);
    window.addEventListener("focusin", onFocusMove);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPress);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("focusout", onFocusMove);
      window.removeEventListener("focusin", onFocusMove);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  return (
    <header ref={headerRef} className="print:hidden sticky top-0 z-40 border-b border-line bg-paper/90 backdrop-blur">
      <Container className="flex h-16 items-center justify-between gap-4">
        <Link ref={brandRef} to="/" onClick={(e) => topIfCurrent(e, "/")} className="flex items-center gap-2 rounded-md text-ink" aria-label="MedBill Analyzer home">
          <BrandMark className="h-7 w-7 text-brand-600" />
          <span className="font-display text-lg font-extrabold tracking-tight">MedBill Analyzer</span>
        </Link>

        <nav aria-label="Primary" className="hidden items-center gap-7 md:flex">
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} onClick={(e) => topIfCurrent(e, item.to)} className={navLinkClass}>
              {item.label}
            </NavLink>
          ))}
          <Button to="/analyze" size="md" onClick={(e) => topIfCurrent(e, "/analyze")}>Analyze a bill</Button>
        </nav>

        <button
          ref={toggleRef}
          type="button"
          className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-line text-ink md:hidden"
          aria-expanded={open}
          aria-controls="mobile-nav"
          onClick={() => setOpen((v) => !v)}
        >
          <span className="sr-only">{open ? "Close menu" : "Open menu"}</span>
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            {open ? <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" /> : <path d="M4 7h16M4 12h16M4 17h16" strokeLinecap="round" />}
          </svg>
        </button>
      </Container>

      {/* The header is sticky, so page scrolling can't reveal links below a short screen:
          the menu scrolls itself. 4rem is the bar above, 1px the header's border. */}
      <nav
        ref={menuRef}
        id="mobile-nav"
        aria-label="Primary mobile"
        hidden={!open}
        className="max-h-[calc(100dvh-4rem-1px)] scroll-py-3 overflow-y-auto overscroll-contain border-t border-line bg-paper md:hidden"
      >
        <Container className="flex flex-col gap-1 py-3">
          {[...NAV, { to: "/privacy", label: "Privacy" }].map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={(e) => topIfCurrent(e, item.to)}
              className={({ isActive }) =>
                `rounded-md px-3 py-2.5 text-base font-medium ${isActive ? "bg-brand-50 text-brand-700" : "text-ink hover:bg-paper-2"}`
              }
            >
              {item.label}
            </NavLink>
          ))}
          <Button to="/analyze" size="lg" className="mt-2" onClick={(e) => topIfCurrent(e, "/analyze")}>Analyze a bill</Button>
        </Container>
      </nav>
    </header>
  );
}
