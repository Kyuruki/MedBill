import { useEffect, useId, useRef, useState } from "react";
import { missingText } from "../../letterCheck.js";
import { Button, Callout } from "../ui.jsx";

const FIELDS = [
  { key: "patient_name", label: "Your name", autoComplete: "name" },
  { key: "provider_name", label: "Provider name" },
  { key: "account_no", label: "Account number", hint: "As printed on the bill" },
  { key: "statement_date", label: "Statement date", hint: "e.g. March 4, 2026" },
];

const MAX_FIELD_LENGTH = 200; // the proxy and backend cap

function Field({ label, hint, value, onChange, autoComplete = "off" }) {
  const id = useId();
  const full = value.length >= MAX_FIELD_LENGTH;
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-ink">
        {label} <span className="font-normal text-muted">(optional)</span>
      </label>
      <input
        id={id}
        type="text"
        value={value}
        placeholder={hint}
        maxLength={MAX_FIELD_LENGTH}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={full ? `${id}-full` : undefined}
        className="w-full rounded-lg border border-line bg-paper px-3 py-2.5 text-ink placeholder:text-muted focus-visible:border-brand-500"
        autoComplete={autoComplete}
      />
      {/* The browser cuts off longer text without a word. Always rendered, so it's announced. */}
      <p id={`${id}-full`} aria-live="polite" className="mt-1.5 text-xs text-ink-soft empty:mt-0">
        {full && `This box is full (${MAX_FIELD_LENGTH} characters), so check that nothing was cut off.`}
      </p>
    </div>
  );
}

const MissingNote = ({ text, className }) => (
  <span className={className}>
    It doesn't seem to include {text}. Correct it or draft it again before you send it.
  </span>
);

export default function LetterPanel({
  canGenerate,
  tooMany = 0, // how many charges qualify, when that's more than one letter can carry
  outdated = null, // what changed since the letter was drafted: "units" or "details"
  pendingUnits = 0,
  checkedCount, // how many lines have a rate to compare with
  unverifiedCount,
  source,
  sample,
  details,
  onDetail,
  onGenerate,
  loading,
  wait, // how long drafting takes, shown while loading
  letter,
  drafted, // the latest draft, a new object each time; drafted.letter is its unedited text, drafted.missing what it lacked
  missing = "", // names what the draft lacked and the letter still does
  onLetterChange,
  error,
}) {
  const letterRef = useRef(null);
  const noteRef = useRef(null); // the note about what the letter lacks, if there is one
  const draftRef = useRef(null); // whichever draft button is showing
  const errorRef = useRef(null);
  const flashTimer = useRef(null);
  const [copyMsg, setCopyMsg] = useState("");
  // Quantities can't always be read from an upload, so a scan's letter waits for this tick.
  const [unitsChecked, setUnitsChecked] = useState(false);
  const needsUnitsCheck = source === "scan" && !unitsChecked;
  const checkId = useId();

  // True while focus is where drafting left it: on the button, or nowhere (the button is
  // replaced when the first letter arrives, and Safari doesn't focus clicked buttons).
  const stillWaiting = () => [draftRef.current, document.body].includes(document.activeElement);

  // Focus the letter when one arrives (not on every keystroke while editing it), so
  // keyboard/AT users land on it, unless they moved on to something else. A note above it comes
  // to the top of the screen: on a small phone a long one would end up under the header.
  useEffect(() => {
    if (!drafted || !stillWaiting()) return;
    letterRef.current?.focus({ preventScroll: !!noteRef.current });
    noteRef.current?.scrollIntoView();
  }, [drafted]);

  // The error shows below the button, so on a phone it can land off screen. Bring it up
  // only if the button is still in view: otherwise the person has scrolled away.
  useEffect(() => {
    const button = draftRef.current?.getBoundingClientRect();
    if (error && button && button.bottom > 0 && button.top < window.innerHeight && stillWaiting())
      errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  useEffect(() => () => clearTimeout(flashTimer.current), []);

  function flash(msg) {
    clearTimeout(flashTimer.current);
    setCopyMsg(msg);
    flashTimer.current = setTimeout(() => setCopyMsg(""), 3000);
  }

  // Redrafting replaces the letter, so it asks first when the letter was edited (each
  // draft also counts toward the hourly limit).
  function draft() {
    if (loading) return; // the buttons are only aria-disabled then, because disabling one drops its focus
    if (
      letter != null &&
      letter !== drafted?.letter &&
      !window.confirm("Draft a new letter? This replaces your edited letter and uses one of your 5 drafts an hour.")
    )
      return;
    onGenerate();
  }

  function copy() {
    if (!letter) return;
    if (!navigator.clipboard?.writeText) {
      flash("Couldn't copy automatically. Select the letter and copy manually.");
      return;
    }
    navigator.clipboard.writeText(letter).then(
      () => flash("Copied to clipboard"),
      () => flash("Couldn't copy automatically. Select the letter and copy manually."),
    );
  }

  function download() {
    if (!letter) return;
    const url = URL.createObjectURL(new Blob([letter], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "dispute-letter.txt";
    a.click();
    // ponytail: deferred revoke; some browsers drop the download if revoked in the same tick.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  let intro;
  if (sample) {
    intro = (
      <p className="mt-2 max-w-prose text-sm text-ink-soft">
        This is sample data, so there's no letter to draft. Upload your own itemized bill above and, if any charges are
        2× the CMS reference rate or more, you can draft a review request here.
      </p>
    );
  } else if (pendingUnits > 0) {
    intro = (
      <p className="mt-2 max-w-prose text-sm text-ink-soft">
        First confirm the units on the {pendingUnits === 1 ? "line" : `${pendingUnits} lines`} marked Check units above
        (tap "Use … units" or "It's 1 unit"), so the letter compares {pendingUnits === 1 ? "it" : "them"} correctly.
      </p>
    );
  } else if (checkedCount === 0) {
    intro = (
      <p className="mt-2 text-sm text-ink-soft">
        We couldn't check any of these charges, so we can't tell whether any are 2× or more of the CMS reference rate,
        which is where we start drafting a letter. That isn't a verdict on the bill.
      </p>
    );
  } else if (!canGenerate) {
    intro = (
      <p className="mt-2 text-sm text-ink-soft">
        None of the charges we could check are 2× or more of the CMS reference rate, which is where we start drafting a
        letter: commercial prices commonly run around twice Medicare, so a smaller gap isn't much of an argument. That
        isn't a verdict on the bill as a whole{unverifiedCount > 0 && ": anything marked Unverified wasn't checked at all"}.
      </p>
    );
  }

  return (
    <section aria-labelledby="letter-heading" className="border-t border-line pt-8 print:border-0 print:pt-0">
      <div className="print:hidden">
        <h2 id="letter-heading" className="text-xl font-semibold tracking-tight text-ink">
          Draft a dispute letter
        </h2>

        {intro ?? (
          <>
            <p className="mt-2 max-w-prose text-sm text-ink-soft">
              Fill in what you have, or leave fields blank and the letter uses placeholders you can edit afterwards. The
              letter includes only charges at 2× the CMS reference rate or more (Above and Far above), and asks the
              provider to explain or adjust them.
            </p>
            {tooMany > 0 && (
              <p className="mt-2 max-w-prose text-sm font-medium text-ink">
                A letter covers up to 50 charges, and {tooMany} of yours qualify, so it will use the 50 with the highest
                multiples.
              </p>
            )}

            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              {FIELDS.map((f) => (
                <Field
                  key={f.key}
                  label={f.label}
                  hint={f.hint}
                  autoComplete={f.autoComplete}
                  value={details[f.key]}
                  onChange={(v) => onDetail(f.key, v)}
                />
              ))}
            </div>

            <p className="mt-4 max-w-prose text-xs text-muted">
              Drafting sends the codes, amounts, units and anything you type above to Anthropic's Claude, which writes
              the letter. Nothing is stored. You can draft up to 5 letters an hour from
              one network.
            </p>

            {source === "scan" && (
              <div className="mt-4 flex items-start gap-3 rounded-lg border border-warn/30 bg-warn-bg px-4 py-3 text-sm text-ink">
                <input
                  id={checkId}
                  type="checkbox"
                  checked={unitsChecked}
                  onChange={(e) => setUnitsChecked(e.target.checked)}
                  className="mt-0.5 h-5 w-5 shrink-0 accent-brand-600"
                />
                <label htmlFor={checkId}>
                  I checked each line's <strong className="font-semibold">Units</strong> against my bill (we can't always read
                  quantities, so a multi-unit line compared as 1 unit looks higher than it is).
                </label>
              </div>
            )}

            {letter == null && (
              <div className="mt-4">
                <Button ref={draftRef} type="button" size="lg" onClick={draft} disabled={needsUnitsCheck} aria-disabled={loading} aria-busy={loading}>
                  {loading ? "Drafting…" : "Generate dispute letter"}
                </Button>
                {loading && <p className="mt-2 text-sm text-muted">{wait}</p>}
              </div>
            )}
          </>
        )}
      </div>

      {/* Always rendered, so a letter that's already out of date when it arrives is announced as such. */}
      <div role="status" className={`print:hidden ${letter != null ? "mt-6" : ""}`}>
        {outdated && (
          <Callout tone="warn" title="This letter is out of date" className="mb-4 max-w-2xl">
            {outdated === "details"
              ? "You changed your details after it was drafted, so it may still show the earlier ones. "
              : "You changed the units after it was drafted, so its figures no longer match your results. "}
            {canGenerate
              ? "Draft it again below, or correct it yourself before sending."
              : "With those units, no charge is 2× or more any longer, so there may be nothing to send."}
          </Callout>
        )}
      </div>

      {letter != null && (
        <div>
          <p className="mb-3 text-xs text-muted print:hidden">
            You can edit the letter in the box below. Copy, download, and print use your edited version.
            {/\[[^\]]+\]/.test(letter) && " Before sending, replace anything in [square brackets] with your details."}{" "}
            Check every code and amount against your bill.
          </p>
          <div className="mb-3 flex flex-wrap items-center gap-3 print:hidden">
            {/* Wide enough for "Copied ✓", so the buttons after it stay put. */}
            <Button type="button" variant="secondary" onClick={copy} className="min-w-27">
              {copyMsg.startsWith("Copied") ? "Copied ✓" : "Copy"}
            </Button>
            <Button type="button" variant="secondary" onClick={download}>Download .txt</Button>
            <Button type="button" variant="secondary" onClick={() => window.print()}>Print</Button>
            {/* Its space is always kept, two lines of it on a phone, so the letter doesn't move. */}
            <span
              aria-live="polite"
              className={`text-sm max-sm:min-h-10 max-sm:basis-full sm:flex-1 ${copyMsg.startsWith("Copied") ? "text-ok" : "text-warn"}`}
            >
              {copyMsg}
            </span>
          </div>
          {/* Next to the letter, so it's on screen when a phone scrolls to a new one. Announced with the
              letter's arrival, so not again here. It keeps its space as things are put right, so the
              letter doesn't move while it's being corrected. */}
          {drafted?.missing.length > 0 && (
            <div ref={noteRef} className={`mb-2 max-w-2xl scroll-mt-20 print:hidden ${missing ? "" : "invisible"}`}>
              <Callout tone="warn" title="Something may be missing from this letter">
                <span className="grid *:[grid-area:1/1]">
                  <MissingNote text={missingText(drafted.missing)} className="invisible" />
                  {missing && <MissingNote text={missing} />}
                </span>
              </Callout>
            </div>
          )}
          <textarea
            ref={letterRef}
            aria-label="Generated dispute letter"
            value={letter}
            readOnly={loading} // a new draft would overwrite anything typed now
            onChange={(e) => onLetterChange(e.target.value)}
            spellCheck
            rows={18}
            className="block max-h-[70vh] min-h-[20rem] w-full resize-y rounded-[var(--radius-card)] border border-line bg-paper-2 p-6 text-[0.95rem] leading-relaxed text-ink [field-sizing:content] read-only:cursor-not-allowed read-only:text-muted focus-visible:border-brand-500 print:hidden"
          />
          {/* A textarea prints clipped to its box, so print a plain copy instead. */}
          <div className="hidden whitespace-pre-wrap text-[11pt] leading-relaxed text-black print:block">{letter}</div>

          {canGenerate && (
            <div className="mt-6 border-t border-line pt-4 print:hidden">
              <Button ref={draftRef} type="button" variant="secondary" onClick={draft} aria-disabled={loading} aria-busy={loading}>
                {loading ? "Drafting…" : "Draft again"}
              </Button>
              <p className="mt-2 text-xs text-muted">
                {loading
                  ? wait
                  : "Starts over with a new letter. Each new draft counts toward your 5 letters an hour."}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Last, so it shows by whichever button was pressed. Assertive: a letter error should interrupt. */}
      <div ref={errorRef} aria-live="assertive" role="alert" className="mt-4 scroll-mb-4 empty:mt-0 print:hidden">
        {error && <p className="text-sm font-medium text-flag">{error}</p>}
      </div>
    </section>
  );
}
