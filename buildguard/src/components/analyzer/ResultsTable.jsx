import { useEffect, useId, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "../ui.jsx";
import { codeKind } from "../../content.js";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (n) => USD.format(Number(n || 0));
const TIMES = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const times = (n) => `${TIMES.format(n)}×`;

const STATUS = {
  far: { label: "Far above reference", cls: "bg-flag-bg text-flag" },
  above: { label: "Above reference", cls: "bg-warn-bg text-warn" },
  near: { label: "Near reference", cls: "bg-ok-bg text-ok" },
  // Neutral, not amber: an unchecked code is missing information, not a warning sign.
  unverified: { label: "Unverified", cls: "bg-paper-2 text-ink-soft ring-1 ring-inset ring-line" },
  check: { label: "Check units", cls: "bg-warn-bg text-warn ring-1 ring-inset ring-warn/30" },
};

function Kind({ code }) {
  const kind = codeKind(code);
  return kind ? <span className="block font-sans text-xs font-normal text-muted">{kind}</span> : null;
}

function StatusBadge({ status }) {
  const { label, cls } = STATUS[status];
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 font-sans text-xs font-medium ${cls}`}>
      <span aria-hidden="true" className="mr-1.5 h-1.5 w-1.5 rounded-full bg-current" />
      {label}
    </span>
  );
}

// Commercial rates average about 2 to 2.5x Medicare and that is ordinary and lawful, so
// "above the reference rate" is not by itself a finding. The bands mark where a charge
// stops being ordinary: ~2x is the usual reasonable-charge line, 5x and up is an outlier.
function rowStatus(li) {
  if (!li.found_in_fee_schedule) return "unverified";
  // A likely quantity not yet confirmed: its one-unit multiple isn't a verdict yet.
  if (li.units_hint && !li.units_confirmed) return "check";
  const multiple = li.overcharge_multiple || 0;
  if (multiple >= 5) return "far";
  if (multiple >= 2) return "above";
  return "near";
}


// Shows the line's units; while what's typed isn't a valid count it shows that text
// with an error, and the line keeps its last valid units. Leaving the box reverts it.
function UnitsInput({ li, onUnits, onHalfTyped, label }) {
  const [draft, setDraft] = useState(null);
  // A press elsewhere leaves the box at once. Closing up the error's space before the mouse button
  // or finger lifts would move the button being pressed, and the press would be lost.
  const [pressing, setPressing] = useState(false);
  const errorId = useId();
  const hasError = draft !== null;
  useEffect(() => {
    if (!hasError && !pressing) return;
    const press = () => setPressing(true);
    const lift = () => setTimeout(() => setPressing(false)); // after the click that follows
    window.addEventListener("mousedown", press);
    window.addEventListener("mouseup", lift);
    window.addEventListener("dragend", lift);
    return () => {
      window.removeEventListener("mousedown", press);
      window.removeEventListener("mouseup", lift);
      window.removeEventListener("dragend", lift);
    };
  }, [hasError, pressing]);
  return (
    <span className="relative inline-flex flex-col items-end">
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={999}
        value={draft ?? String(li.units || 1)}
        aria-label={label}
        aria-invalid={draft !== null || undefined}
        aria-describedby={draft !== null ? errorId : undefined}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (e.target.value !== "" && Number.isInteger(n) && n >= 1 && n <= 999) {
            setDraft(null);
            onHalfTyped(false);
            onUnits(li.index, n);
          } else {
            setDraft(e.target.value);
            onHalfTyped(true);
          }
        }}
        onBlur={() => {
          setDraft(null);
          onHalfTyped(false);
        }}
        // Browsers step a focused number box on scroll, which would change the units unnoticed.
        onWheel={(e) => e.currentTarget.blur()}
        className={`tnums w-16 rounded-md border bg-paper px-2 py-1 text-right font-mono text-sm text-ink focus-visible:border-brand-500 ${draft !== null ? "border-flag print:absolute print:opacity-0" : "border-line"}`}
      />
      {/* On paper, the units the line is compared with, not what's half typed. The box is only made
          see-through there: hiding it would take its focus, and with it what's typed. */}
      {hasError && (
        <span className="hidden w-16 rounded-md border border-line bg-paper px-2 py-1 text-right font-mono text-sm text-ink print:block">
          {li.units || 1}
        </span>
      )}
      {(hasError || pressing) && (
        <span id={errorId} className={`mt-1 font-sans text-xs font-medium text-flag print:hidden ${hasError ? "" : "invisible"}`}>
          Whole number, 1 to 999
        </span>
      )}
    </span>
  );
}

// The backend spots a likely Qty right before the amount. It's only a suggestion: the
// person checks their bill and applies it with one tap.
const HINT_BUTTON = "font-medium text-brand-700 underline underline-offset-2 hover:text-brand-900";

function UnitsHint({ li, name, onUnits }) {
  if (!onUnits || !li.units_hint || li.units_confirmed || !li.found_in_fee_schedule) return null;
  const confirm = (e, units) => {
    // These buttons go once pressed. From the keyboard (no click count), move focus to the line's
    // Units box; a mouse or finger has no focus to keep, and focusing would open a phone's keypad.
    if (e.detail !== 0) return onUnits(li.index, units);
    const box = e.currentTarget.closest("li, tr").querySelector("input");
    box.focus();
    flushSync(() => onUnits(li.index, units)); // the line gets shorter, which can move the box up
    // Clear of the sticky header. A scroll margin doesn't reach out of the table's own scroll area.
    const header = document.querySelector("header").getBoundingClientRect().bottom;
    if (box.getBoundingClientRect().top < header + 8) box.scrollIntoView({ block: "center" });
  };
  // The button's own words name it, unless another line has the same code and so the same buttons.
  const label = (text) => (name === li.code ? undefined : `${text} for ${name}`);
  return (
    <div className="mt-2 rounded-md bg-warn-bg px-3 py-2 font-sans text-sm text-ink">
      <p>
        Your bill may show {li.units_hint} units on this line. This line's figures are for 1 unit until you confirm.
      </p>
      <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 print:hidden">
        <button type="button" aria-label={label(`Use ${li.units_hint} units`)} onClick={(e) => confirm(e, li.units_hint)} className={HINT_BUTTON}>
          Use {li.units_hint} units
        </button>
        <button type="button" aria-label={label("It's 1 unit")} onClick={(e) => confirm(e, 1)} className={HINT_BUTTON}>
          It's 1 unit
        </button>
      </p>
    </div>
  );
}

function UnverifiedNote({ li }) {
  if (li.found_in_fee_schedule) return null;
  return (
    <p className="mt-2 font-sans text-xs text-ink-soft">
      We don't have a Medicare rate we can fairly compare this with, so it's not checked and not in the letter. You can
      still ask the provider about it.
    </p>
  );
}

const LEGEND = [
  ["check", "your bill may show several units on this line; confirm them to see its real comparison."],
  ["near", "under 2×. Below what private insurers typically pay (about 2 to 2.5× Medicare on average)."],
  ["above", "2× to under 5×. Around or above typical private prices; reasonable to ask about."],
  ["far", "5× or more. An outlier worth questioning."],
  ["unverified", "no Medicare rate we can fairly compare it with, so not checked."],
];

function Legend({ showCheck }) {
  return (
    <details className="print:break-inside-avoid rounded-[var(--radius-card)] border border-line px-4 py-3 text-sm text-ink-soft" open>
      <summary className="cursor-pointer font-medium text-ink">What the labels mean</summary>
      <ul className="mt-3 space-y-2">
        {LEGEND.filter(([status]) => showCheck || status !== "check").map(([status, text]) => (
          <li key={status} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <StatusBadge status={status} />
            <span>{text}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

// The reference for a line is the per-unit rate times its units.
const referenceText = (li) => (li.medicare_rate != null ? money(li.medicare_rate * (li.units || 1)) : "-");
// "3 × $7.77" under the reference when it covers more than one unit.
const perUnitNote = (li) =>
  li.medicare_rate != null && li.units > 1 ? (
    <span className="block font-sans text-xs text-muted">
      {li.units} × {money(li.medicare_rate)}
    </span>
  ) : null;

const multipleText = (li) => (li.overcharge_multiple != null ? times(li.overcharge_multiple) : null);

// What to call a line where only its code would be read out. A code that's on the bill more than once
// takes its charge too, and which of them it is if that's the same as well.
function lineName(lineItems, index) {
  const { code, charged } = lineItems[index];
  const sameCode = lineItems.filter((li) => li.code === code);
  if (sameCode.length === 1) return code;
  const name = `${code} charged ${money(charged)}`;
  const alike = sameCode.filter((li) => li.charged === charged);
  return alike.length === 1 ? name : `${name}, line ${alike.indexOf(lineItems[index]) + 1} of ${alike.length}`;
}

const SETTLED_MS = 1500; // a pause this long means they've finished typing

// For screen readers: how each line whose units were changed compares now, told once they settle.
function useUnitsNews(lineItems, onUnits) {
  const [changed, setChanged] = useState([]); // the lines not told yet, with their units and confirmation before editing
  const [halfTyped, setHalfTyped] = useState(false); // a box holds something that isn't a count yet
  const [news, setNews] = useState("");
  useEffect(() => {
    if (!changed.length || halfTyped) return;
    const t = setTimeout(() => {
      const told = changed
        .filter(({ index, units, check }) => {
          const li = lineItems[index];
          return (li.units || 1) !== units || (rowStatus(li) === "check") !== check;
        })
        .map(({ index }) => {
          const li = lineItems[index];
          const units = li.units === 1 ? "1 unit" : `${li.units} units`;
          return `${lineName(lineItems, index)}, ${units}: ${multipleText(li)} the reference rate, ${STATUS[rowStatus(li)].label}.`;
        });
      if (told.length) setNews(told.join(" "));
      setChanged([]);
    }, SETTLED_MS);
    return () => clearTimeout(t);
  }, [changed, halfTyped, lineItems]);
  const change = (index, units) => {
    const li = lineItems[index];
    const before = { index, units: li.units || 1, check: rowStatus(li) === "check" };
    // Keep how each line stood before its first edit in this spell; move it to the end so the wait starts again.
    setChanged((c) => [...c.filter((entry) => entry.index !== index), c.find((entry) => entry.index === index) ?? before]);
    onUnits(index, units);
  };
  return { news, onUnits: onUnits && change, onHalfTyped: setHalfTyped };
}

function Stat({ label, value, note, tone = "ink", mark = false }) {
  const tones = { ink: "text-ink", flag: "text-flag" };
  return (
    <div className="basis-[calc(50%-1rem)]">
      <dt className="text-xs font-medium uppercase tracking-wide text-muted">{label}</dt>
      <dd className={`tnums mt-1 font-mono text-2xl font-semibold ${tones[tone]}`}>{mark ? <span className="hi-mark">{value}</span> : value}</dd>
      {note && <dd className="font-sans text-xs text-muted">{note}</dd>}
    </div>
  );
}

function EmptyState({ onRetry, onManual }) {
  return (
    <div className="rounded-[var(--radius-card)] border border-line bg-paper-2 p-6">
      <p className="max-w-prose text-sm text-ink-soft">
        We couldn't read any lines with both a 5-digit code and a dollar amount. That usually means the photo or page
        wasn't the right one, not that your bill is fine. Things that usually help:
      </p>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-ink-soft">
        <li>Upload the <strong className="font-semibold text-ink">itemized</strong> statement (one line per service with a code), not the summary page.</li>
        <li>Download the PDF from your patient portal instead of photographing paper.</li>
        <li>If you photograph it: flat, well lit, the whole page in frame, no glare.</li>
        <li>Dental bills aren't supported: their D-codes have no CMS reference rate.</li>
      </ul>
      <div className="mt-5 flex flex-wrap gap-3 print:hidden">
        {onRetry && (
          <Button type="button" variant="secondary" onClick={onRetry}>
            Try another file
          </Button>
        )}
        {onManual && (
          <Button type="button" variant="secondary" onClick={onManual}>
            Type the codes in instead
          </Button>
        )}
      </div>
    </div>
  );
}

export default function ResultsTable({ lineItems, summary, onRetry, onManual, onUnits: setUnits }) {
  const { news, onUnits, onHalfTyped } = useUnitsNews(lineItems, setUnits);
  if (!lineItems.length) return <EmptyState onRetry={onRetry} onManual={onManual} />;

  const { pendingCount } = summary;
  const leftOut = pendingCount > 0 && `not counting the ${pendingCount === 1 ? "line" : `${pendingCount} lines`} marked Check units`;
  // Bill order, so each line is easy to find on the paper bill; the summary names the top one.
  const rows = lineItems.map((li, index) => ({ li: { ...li, index }, name: lineName(lineItems, index), status: rowStatus(li) }));
  // Units only change the comparison for a checked code, so unverified lines get none.
  const unitsCell = (li, name) => {
    if (!li.found_in_fee_schedule) return <span className="text-muted">-</span>;
    if (!onUnits) return <span>{li.units || 1}</span>;
    return <UnitsInput li={li} onUnits={onUnits} onHalfTyped={onHalfTyped} label={`Units for ${name}`} />;
  };

  return (
    <div className="space-y-6">
      <p aria-live="polite" className="sr-only print:hidden">
        {news}
      </p>
      {/* Wrapping rather than fixed columns on phones, so a large amount takes the width it needs. */}
      <dl className="print:break-inside-avoid flex flex-wrap gap-x-6 gap-y-5 rounded-[var(--radius-card)] border border-line bg-paper-2 p-5 sm:grid sm:grid-cols-3">
        <Stat label="Total charged" value={money(summary.totalCharged)} />
        <Stat
          label="Highest vs. reference"
          value={summary.maxMultiple != null ? times(summary.maxMultiple) : "-"}
          note={[summary.maxCode && `code ${summary.maxCode}`, leftOut].filter(Boolean).join(", ")}
          tone={summary.maxMultiple >= 5 ? "flag" : "ink"}
          mark={summary.maxMultiple >= 2}
        />
        <Stat label="Codes we could check" value={`${summary.verifiedCount} / ${summary.total}`} />
      </dl>

      <Legend showCheck={rows.some((r) => r.status === "check")} />

      {/* Phones: one card per line, so the multiple and status are visible without
          scrolling sideways. display:none keeps only one layout in the a11y tree. */}
      <ul aria-label="Line items compared to CMS Medicare reference rates" className="space-y-3 sm:hidden">
        {rows.map(({ li, name, status }) => (
          <li
            key={li.index}
            className={`print:break-inside-avoid rounded-[var(--radius-card)] border p-4 ${status === "far" ? "border-flag/30 bg-flag-bg/40" : "border-line"}`}
          >
            <div className="flex items-center justify-between gap-3">
              <span>
                <span className="block font-mono text-base font-semibold text-ink">{li.code}</span>
                <Kind code={li.code} />
              </span>
              <StatusBadge status={status} />
            </div>
            <dl className="tnums mt-3 flex flex-wrap gap-2 font-mono text-sm *:flex-1">
              <div>
                <dt className="font-sans text-xs text-muted">Charged</dt>
                <dd className="text-ink">{money(li.charged)}</dd>
              </div>
              <div>
                <dt className="font-sans text-xs text-muted">Medicare</dt>
                <dd className="text-ink-soft">
                  {referenceText(li)}
                  {perUnitNote(li)}
                </dd>
              </div>
              <div>
                <dt className="font-sans text-xs text-muted">vs. reference</dt>
                <dd className={status === "far" ? "font-semibold text-flag" : "text-ink"}>{multipleText(li) ?? "-"}</dd>
              </div>
            </dl>
            {li.found_in_fee_schedule && (
              <div className="mt-3 flex items-center gap-2 font-sans text-xs text-muted">
                <span aria-hidden={onUnits ? "true" : undefined}>Units</span>
                {unitsCell(li, name)}
              </div>
            )}
            <UnitsHint li={li} name={name} onUnits={onUnits} />
            <UnverifiedNote li={li} />
          </li>
        ))}
      </ul>

      {/* Wider screens: the table. Scrollable as a fallback; focusable so it can be scrolled. */}
      <div
        role="region"
        aria-label="Line items compared to CMS Medicare reference rates"
        tabIndex={0}
        className="hidden overflow-x-auto rounded-[var(--radius-card)] border border-line sm:block"
      >
        <table className="w-full min-w-[40rem] border-collapse text-left print:min-w-0 print:[&_:is(th,td)]:px-2">
          <caption className="sr-only">
            Each billing code and its general kind of service, with its units, the amount charged, the CMS Medicare reference rate for those units, the
            charge as a multiple of that rate, and its status, in the order they appear on the bill.
          </caption>
          <thead>
            <tr className="border-b border-line bg-paper-2 text-xs uppercase tracking-wide text-muted">
              <th scope="col" className="px-4 py-3 font-medium">Code</th>
              <th scope="col" className="px-4 py-3 text-right font-medium">Units</th>
              <th scope="col" className="px-4 py-3 text-right font-medium">Charged</th>
              <th scope="col" className="px-4 py-3 text-right font-medium">Medicare</th>
              <th scope="col" className="px-4 py-3 text-right font-medium">vs. reference</th>
              <th scope="col" className="px-4 py-3 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="print:break-before-avoid tnums font-mono text-sm">
            {rows.map(({ li, name, status }) => (
              <tr key={li.index} className={`print:break-inside-avoid ${status === "far" ? "bg-flag-bg/40" : ""}`}>
                <th scope="row" className="border-t border-line px-4 py-3 font-semibold text-ink">
                  {li.code}
                  <Kind code={li.code} />
                </th>
                <td className="border-t border-line px-4 py-2 text-right">{unitsCell(li, name)}</td>
                <td className="border-t border-line px-4 py-3 text-right text-ink">{money(li.charged)}</td>
                <td className="border-t border-line px-4 py-3 text-right text-ink-soft">
                  {referenceText(li)}
                  {perUnitNote(li)}
                </td>
                <td className="border-t border-line px-4 py-3 text-right">
                  {multipleText(li) ? (
                    <span className={status === "far" ? "font-semibold text-flag" : "text-ink"}>{multipleText(li)}</span>
                  ) : (
                    <span className="text-muted">-</span>
                  )}
                </td>
                <td className="border-t border-line px-4 py-3">
                  <StatusBadge status={status} />
                  <UnitsHint li={li} name={name} onUnits={onUnits} />
                  <UnverifiedNote li={li} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
