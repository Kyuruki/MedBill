import { useEffect, useMemo, useRef, useState } from "react";
import { Container, Eyebrow, Callout } from "../components/ui.jsx";
import UploadPanel from "../components/analyzer/UploadPanel.jsx";
import ResultsTable from "../components/analyzer/ResultsTable.jsx";
import LetterPanel from "../components/analyzer/LetterPanel.jsx";
import { DISCLAIMER, SAMPLE_ROWS } from "../content.js";

// Vercel rejects request bodies over 4.5 MB before our function runs, so this one is a
// plain-text platform error, not our JSON — parsing it as JSON is why oversized uploads
// used to surface as a generic "please try again".
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const TOO_LARGE_MESSAGE =
  "That file is too large to upload (the limit is 4 MB). Phone photos are often bigger than this: try screenshotting the bill, or scanning it to PDF.";
const NETWORK_MESSAGE = "We couldn't reach the server. Check your connection and try again.";
// Modal scales to zero, so the first request after a quiet spell waits for a container.
const SLOW_AFTER_MS = 8000;

const EMPTY_DETAILS = { patient_name: "", provider_name: "", account_no: "", statement_date: "" };

// The home-page demo rows as an analyze response, for "See a sample analysis".
const SAMPLE_RESULT = {
  line_items: SAMPLE_ROWS.map((r) => ({
    code: r.code,
    charged: r.billed,
    found_in_fee_schedule: true,
    rate_source: r.code === "99213" ? "physician_fee_schedule" : "clinical_lab_fee_schedule",
    medicare_rate: r.ref,
    overcharge_amount: Math.round((r.billed - r.ref) * 100) / 100,
    overcharge_multiple: Math.round((r.billed / r.ref) * 100) / 100,
  })),
};

// Errors we wrote are safe to show; anything else (a TypeError from fetch, a JSON
// SyntaxError) is browser text the user can't act on.
const userError = (message) => Object.assign(new Error(message), { forUser: true });
function errorText(err, fallback) {
  if (err?.forUser) return err.message;
  return err instanceof TypeError ? NETWORK_MESSAGE : fallback;
}

async function readError(response, fallback) {
  if (response.status === 413) return userError(TOO_LARGE_MESSAGE);
  const body = await response.json().catch(() => null);
  return userError(body?.detail || fallback);
}

export default function Analyzer() {
  const [file, setFile] = useState(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [slow, setSlow] = useState(false);
  const [analyzeError, setAnalyzeError] = useState(null);
  const [result, setResult] = useState(null);
  const [sample, setSample] = useState(false);

  const [details, setDetails] = useState(EMPTY_DETAILS);
  const [letterLoading, setLetterLoading] = useState(false);
  const [letterError, setLetterError] = useState(null);
  const [letter, setLetter] = useState(null);

  const inputRef = useRef(null);
  const resultsRef = useRef(null);

  const lineItems = useMemo(() => result?.line_items ?? [], [result]);

  const summary = useMemo(() => {
    const overcharged = lineItems.filter((li) => li.found_in_fee_schedule && li.overcharge_amount > 0);
    return {
      total: lineItems.length,
      verifiedCount: lineItems.filter((li) => li.found_in_fee_schedule).length,
      totalCharged: lineItems.reduce((s, li) => s + (li.charged || 0), 0),
      // No summed "total overcharge": nearly every US charge sits above the Medicare
      // reference rate, so summing the gap reads as money owed back when it isn't.
      // The highest multiple is the number that actually says something.
      maxMultiple: overcharged.reduce((m, li) => Math.max(m, li.overcharge_multiple || 0), 0),
      overchargedCount: overcharged.length,
    };
  }, [lineItems]);

  // On a phone the results render a full screen below the button: bring them into
  // view and put focus on their heading so keyboard/AT users land there too.
  useEffect(() => {
    if (!result || !resultsRef.current) return;
    resultsRef.current.focus({ preventScroll: true });
    resultsRef.current.scrollIntoView({ block: "start" });
  }, [result]);

  useEffect(() => {
    if (!analyzing) return;
    const t = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => {
      clearTimeout(t);
      setSlow(false);
    };
  }, [analyzing]);

  function clearResults() {
    setResult(null);
    setSample(false);
    setLetter(null);
    setLetterError(null);
  }

  function handleFile(next) {
    setAnalyzeError(next && next.size > MAX_UPLOAD_BYTES ? TOO_LARGE_MESSAGE : null);
    setFile(next);
    // Results belong to the file they came from; don't leave them under a new name.
    if (next) clearResults();
  }

  function showSample() {
    setFile(null);
    setAnalyzeError(null);
    clearResults();
    setSample(true);
    setResult(SAMPLE_RESULT);
  }

  async function handleAnalyze() {
    if (file && file.size > MAX_UPLOAD_BYTES) {
      setAnalyzeError(TOO_LARGE_MESSAGE);
      return;
    }
    if (!file) return;
    setAnalyzing(true);
    setAnalyzeError(null);
    clearResults();
    try {
      const formData = new FormData();
      formData.append("file", file);
      const response = await fetch("/api/analyze", { method: "POST", body: formData });
      if (!response.ok) throw await readError(response, "We couldn't analyze this bill. Please try again.");
      setResult(await response.json());
    } catch (err) {
      setAnalyzeError(errorText(err, "We couldn't analyze this bill. Please try again."));
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleGenerateLetter() {
    if (summary.overchargedCount === 0 || sample) return;
    setLetterLoading(true);
    setLetterError(null);
    setLetter(null);
    try {
      const response = await fetch("/api/generate-letter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          line_items: lineItems,
          ...Object.fromEntries(Object.entries(details).map(([k, v]) => [k, v.trim() || null])),
        }),
      });
      if (!response.ok) throw await readError(response, "We couldn't generate the letter. Please try again.");
      const data = await response.json();
      if (data.letter) setLetter(data.letter);
      else setLetterError(data.message || "No letter was generated.");
    } catch (err) {
      setLetterError(errorText(err, "We couldn't generate the letter. Please try again."));
    } finally {
      setLetterLoading(false);
    }
  }

  // With a letter on screen, printing the page prints just the letter.
  const hideOnPrint = letter ? "print:hidden" : "";

  let status = "";
  if (analyzing) {
    status = slow
      ? "Still working. The first analysis after a quiet spell can take up to a minute while the server starts."
      : "Analyzing your bill…";
  } else if (result && !sample) {
    status = `Analysis complete: ${summary.total} line item${summary.total === 1 ? "" : "s"}, ${summary.verifiedCount} checked against CMS rates.`;
  }

  return (
    <Container as="section" className="py-12 sm:py-16 print:py-0">
      <div className={hideOnPrint}>
        <div className="max-w-2xl">
          <Eyebrow>Analyzer</Eyebrow>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-ink sm:text-4xl">Check a medical bill</h1>
          <p className="mt-3 text-lg leading-relaxed text-ink-soft">
            Upload an itemized bill. We'll read the codes and show what each charge works out to as a multiple of the
            CMS Medicare reference rate, then draft a letter requesting a review if any sit well above it.
          </p>
        </div>

        <Callout tone="info" className="mt-6 max-w-2xl">
          {DISCLAIMER}
        </Callout>

        <div className="mt-8 max-w-2xl">
          <UploadPanel ref={inputRef} file={file} onFile={handleFile} onAnalyze={handleAnalyze} analyzing={analyzing} />

          {!analyzing && (
            <p className="mt-3 text-sm text-ink-soft">
              No bill handy?{" "}
              <button
                type="button"
                onClick={showSample}
                className="font-medium text-brand-700 underline underline-offset-2 hover:text-brand-900"
              >
                See a sample analysis
              </button>
            </p>
          )}

          {/* Live regions stay rendered (empty:mt-0, not display:none) so screen
              readers announce text inserted into them. */}
          <div aria-live="polite" className="mt-3 text-sm text-ink-soft empty:mt-0">
            {status}
          </div>
          <div aria-live="assertive" role="alert" className="mt-3 empty:mt-0">
            {analyzeError && <p className="text-sm font-medium text-flag">{analyzeError}</p>}
          </div>
        </div>
      </div>

      {result && (
        <div className="mt-12 space-y-10 print:mt-0">
          <div className={hideOnPrint}>
            <h2
              ref={resultsRef}
              tabIndex={-1}
              className="scroll-mt-24 text-2xl font-semibold tracking-tight text-ink outline-none"
            >
              {sample ? "Sample results" : "Your results"}
            </h2>
            {sample ? (
              <Callout tone="warn" className="mt-3 max-w-2xl">
                Illustrative charges, not a real bill. This is what an analysis looks like.
              </Callout>
            ) : (
              <p className="mt-2 max-w-prose text-sm text-ink-soft">
                Codes and amounts were read automatically, so check them against your bill. Medicare rates are a
                benchmark, not what you owe.
              </p>
            )}
            <div className="mt-6">
              <ResultsTable lineItems={lineItems} summary={summary} onRetry={() => inputRef.current?.click()} />
            </div>
          </div>
          {summary.total > 0 && (
            <LetterPanel
              canGenerate={summary.overchargedCount > 0}
              sample={sample}
              details={details}
              onDetail={(key, value) => setDetails((d) => ({ ...d, [key]: value }))}
              onGenerate={handleGenerateLetter}
              loading={letterLoading}
              letter={letter}
              onLetterChange={setLetter}
              error={letterError}
            />
          )}
        </div>
      )}
    </Container>
  );
}
