import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Container, Eyebrow, Callout } from "../components/ui.jsx";
import UploadPanel from "../components/analyzer/UploadPanel.jsx";
import ResultsTable from "../components/analyzer/ResultsTable.jsx";
import LetterPanel from "../components/analyzer/LetterPanel.jsx";
import ManualEntry from "../components/analyzer/ManualEntry.jsx";
import { DISCLAIMER, SAMPLE_ROWS } from "../content.js";
import { missingFromLetter, missingText } from "../letterCheck.js";

// Vercel rejects request bodies over 4.5 MB before our function runs, so this one is a
// plain-text platform error, not our JSON — parsing it as JSON is why oversized uploads
// used to surface as a generic "please try again".
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const TOO_LARGE_MESSAGE =
  "That file is too large to upload (the limit is 4 MB). Phone photos are often bigger than this: try screenshotting the bill, or scanning it to PDF.";
const ACCEPTED_TYPES = ["image/png", "image/jpeg", "application/pdf"];
const WRONG_TYPE_MESSAGE = "That file type isn't supported. Upload a PNG or JPEG photo, or a PDF, of your itemized bill.";
const EMPTY_MESSAGE = "That file is empty (0 bytes), so there is nothing to read. Save or download the bill again, then choose it.";
const NETWORK_MESSAGE = "We couldn't reach the server. Check your connection and try again.";
const LATE_MESSAGE = "The server didn't answer in time. Check your connection and try again.";
const UNREADABLE_MESSAGE =
  "We can't open that file any more. It may have been changed, moved or deleted since you chose it. Choose it again.";
// Modal scales to zero, so the first request after a quiet spell waits for a container.
const SLOW_AFTER_MS = 8000;
// Vercel ends every request at 120 s, so by now the connection has been lost without a word.
const GIVE_UP_AFTER_MS = 150_000;
// The end of the usual time the letter's wait message gives.
const LETTER_SLOW_AFTER_MS = 15000;
// Matches backend LETTER_MIN_MULTIPLE: the letter argues only "Above reference" and up.
const LETTER_MIN_MULTIPLE = 2;
// Matches the proxy and backend MAX_LINE_ITEMS: the most charges one letter can carry.
const LETTER_MAX_LINES = 50;

// Up to this size, even a slow line sends the file in about a minute.
const BIG_UPLOAD_BYTES = 1024 * 1024;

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

// Re-derive a line's comparison for a units count the user set. Display only: the
// letter endpoint re-verifies every line server-side from code, charged and units.
function withUnits(li, units) {
  const base = { ...li, units, units_confirmed: true };
  if (!li.found_in_fee_schedule || li.medicare_rate == null) return base;
  const reference = li.medicare_rate * units;
  return {
    ...base,
    overcharge_amount: Math.round((li.charged - reference) * 100) / 100,
    overcharge_multiple: Math.round((li.charged / reference) * 100) / 100,
  };
}

// A line where the bill seems to show a quantity the person hasn't confirmed yet. Its
// multiple is for one unit, so it stays out of the summary and the letter until then.
const unitsPending = (li) => Boolean(li.units_hint && !li.units_confirmed && li.found_in_fee_schedule);

// The lines a letter can argue, reduced to what the server needs (it looks the rates up
// itself). Past the limit it takes the highest multiples, still in bill order.
function linesForLetter(lineItems) {
  const eligible = lineItems.filter(
    (li) => li.found_in_fee_schedule && !unitsPending(li) && li.overcharge_multiple >= LETTER_MIN_MULTIPLE,
  );
  const top = new Set([...eligible].sort((a, b) => b.overcharge_multiple - a.overcharge_multiple).slice(0, LETTER_MAX_LINES));
  return {
    count: eligible.length,
    lines: eligible.filter((li) => top.has(li)).map(({ code, charged, units }) => ({ code, charged, units: units || 1 })),
  };
}

// Today where the person is, as YYYY-MM-DD. The server's clock is on UTC, already tomorrow in a US evening.
function localToday() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}

// Errors we wrote are safe to show; anything else (a TypeError from fetch, a JSON
// SyntaxError) is browser text the user can't act on.
const userError = (message) => Object.assign(new Error(message), { forUser: true });
function errorText(err, fallback) {
  if (err?.forUser) return err.message;
  return err instanceof TypeError ? NETWORK_MESSAGE : fallback;
}

// "about 18 minutes" from a Retry-After in seconds; null when there isn't one.
function waitText(retryAfter) {
  const seconds = Number(retryAfter);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds < 90) return "about a minute";
  if (seconds <= 7200) return `about ${Math.ceil(seconds / 60)} minutes`;
  return `about ${Math.ceil(seconds / 3600)} hours`;
}

// Failures the server only names, without saying what to do.
const BARE_ERROR = /^(Internal server error|Upstream error|Server temporarily unavailable|Failed to reach .* backend)\.$/;

async function readError(response, fallback) {
  if (response.status === 413) return userError(TOO_LARGE_MESSAGE);
  const body = await response.json().catch(() => null);
  const message = body?.detail && !BARE_ERROR.test(body.detail) ? body.detail : fallback;
  // A limit message should say when it lifts. Limits count per network address, so
  // other people on the same Wi-Fi share them.
  const wait = response.status === 429 ? waitText(response.headers.get("Retry-After")) : null;
  if (!wait) return userError(message);
  // The server's own "wait a moment" or "try again later" would contradict the time.
  const limit = message.replace(/ Please (wait a moment and )?try again( later)?\.$/, "");
  return userError(`${limit} You can try again in ${wait}. (Limits are per network, so others on your Wi-Fi count too.)`);
}

// Sends a request and gives back its answer. `uploadBytes` allows time for a file on a slow line (16 KB a second).
async function ask(url, options, fallback, uploadBytes = 0) {
  const controller = new AbortController();
  // A phone that was asleep runs its overdue timers on waking, maybe with the answer already in, so
  // allow a few more seconds then.
  let timer = setTimeout(() => {
    timer = setTimeout(() => controller.abort(), 5000);
  }, GIVE_UP_AFTER_MS + uploadBytes / 16);
  try {
    const response = await fetch(url, { method: "POST", ...options, signal: controller.signal });
    if (!response.ok) throw await readError(response, fallback);
    return await response.json();
  } catch (err) {
    throw controller.signal.aborted ? userError(LATE_MESSAGE) : err;
  } finally {
    clearTimeout(timer);
  }
}

// An answer cut short on its way can still arrive as a success, without its results. That says
// nothing about the bill, so it mustn't look like one with no billing lines.
async function askForResults(url, options, fallback, uploadBytes) {
  const data = await ask(url, options, fallback, uploadBytes);
  if (!Array.isArray(data?.line_items)) throw userError(fallback);
  return data;
}

// The browser won't send a file that changed after it was chosen, and says only that the request failed.
const canRead = (file) => file.slice(0, 1).arrayBuffer().then(() => true, () => false);

// Browsers hide a file's path, so this is the closest to knowing it's the same one. Saving a file
// again changes its time, so an edited bill counts as different.
const sameFile = (a, b) =>
  Boolean(a && b) && a.name === b.name && a.type === b.type && a.size === b.size && a.lastModified === b.lastModified;

// A long file name would push the message after it off a phone: keep its start and its end.
function shortName(name) {
  const chars = [...name];
  return chars.length > 40 ? `${chars.slice(0, 22).join("").trimEnd()}…${chars.slice(-15).join("").trimStart()}` : name;
}

const LINK = "font-medium text-brand-700 underline underline-offset-2 hover:text-brand-900";

// In a new tab: leaving this page would lose the results, units and letter.
const WHY_LINK = (
  <Link to="/faq" target="_blank" className={LINK}>
    why<span className="sr-only print:hidden"> (opens in a new tab)</span>
  </Link>
);

// True once `waiting` has lasted `ms`. A change from one truthy value to another starts the wait again.
function useSlow(waiting, ms) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setSlow(true), ms);
    return () => {
      clearTimeout(t);
      setSlow(false);
    };
  }, [waiting, ms]);
  return slow;
}

export default function Analyzer() {
  const [file, setFile] = useState(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState(null); // { text, failed, id }, set through showError
  const [dropError, setDropError] = useState(null); // { text, id }, kept separate so it never hides a failed request
  const [result, setResult] = useState(null);
  const [sameAgain, setSameAgain] = useState(false); // the file these results came from was chosen again
  const [lookupStopped, setLookupStopped] = useState(false); // choosing a file stopped an in-flight code check
  const [codesEdited, setCodesEdited] = useState(false); // typed codes changed since these results
  // Where the current result came from: "scan" (upload), "manual" (typed in) or "sample".
  const [source, setSource] = useState(null);
  const sample = source === "sample";
  const [manualOpen, setManualOpen] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  // Units the user set on result lines, by line index (uploads can't read quantities).
  const [unitEdits, setUnitEdits] = useState({});

  const [details, setDetails] = useState(EMPTY_DETAILS);
  const [letterLoading, setLetterLoading] = useState(false);
  const [letterError, setLetterError] = useState(null);
  const [letterNews, setLetterNews] = useState(""); // what screen readers are told of the last draft, until the next request
  const [letter, setLetter] = useState(null);
  const [letterBasis, setLetterBasis] = useState(null); // the latest draft: its text, the lines and details it came from, and which of those lines it lacks
  // Goes up whenever the results are cleared, so a late reply never shows under another file or sample.
  const resultRequest = useRef(0);
  const letterRequest = useRef(0); // goes up with each draft or new bill, so a late reply is dropped

  // The backend sleeps when idle and takes up to 2 minutes to start, so wake it while the
  // person finds their bill. Sends nothing, and a failure here doesn't matter.
  useEffect(() => {
    fetch("/api/warm", { method: "POST" }).catch(() => {});
  }, []);

  const inputRef = useRef(null);
  const analyzeRef = useRef(null);
  const retryRef = useRef(false);
  const resultsRef = useRef(null);
  const dropErrorRef = useRef(null);
  const dropErrorId = useId();

  const lineItems = useMemo(
    () => (result?.line_items ?? []).map((li, i) => (unitEdits[i] ? withUnits(li, unitEdits[i]) : li)),
    [result, unitEdits],
  );

  const summary = useMemo(() => {
    const compared = lineItems.filter((li) => li.found_in_fee_schedule && !unitsPending(li));
    const top = compared.reduce((best, li) => (!best || li.overcharge_multiple > best.overcharge_multiple ? li : best), null);
    return {
      pendingCount: lineItems.filter(unitsPending).length,
      maxCode: top?.code ?? null,
      total: lineItems.length,
      verifiedCount: lineItems.filter((li) => li.found_in_fee_schedule).length,
      totalCharged: lineItems.reduce((s, li) => s + (li.charged || 0), 0),
      // No summed "total overcharge": nearly every US charge sits above the Medicare
      // reference rate, so summing the gap reads as money owed back when it isn't.
      // The highest multiple is the number that actually says something.
      maxMultiple: top?.overcharge_multiple ?? null,
    };
  }, [lineItems]);

  const forLetter = useMemo(() => linesForLetter(lineItems), [lineItems]);
  const sentDetails = Object.fromEntries(Object.entries(details).map(([k, v]) => [k, v.trim() || null]));
  const basis = { lines: JSON.stringify(forLetter.lines), details: JSON.stringify(sentDetails) };
  let outdated = null;
  if (letterBasis && letterBasis.lines !== basis.lines) outdated = "units";
  else if (letterBasis && letterBasis.details !== basis.details) outdated = "details";
  // What the draft lacked and the letter, as edited, still does. A line whose units now take it out
  // of the letter no longer has to be there.
  const missing = missingText(
    missingFromLetter(letter ?? "", letterBasis?.missing ?? []).filter((m) =>
      forLetter.lines.some((li) => li.code === m.code && li.charged === m.charged),
    ),
  );

  // On a phone the results render a full screen below the button: bring them into
  // view and put focus on their heading so keyboard/AT users land there too. Someone typing
  // codes when a bill finishes stays where they are: the status line announces the results.
  useEffect(() => {
    if (!result || !resultsRef.current) return;
    if (!result.typed && document.activeElement?.closest("#manual-entry")) return;
    resultsRef.current.focus({ preventScroll: true });
    resultsRef.current.scrollIntoView({ block: "start" });
  }, [result]);

  const working = analyzing || lookingUp;
  // Which request it is, since one can take over from the other: each has its own wait.
  const workingOn = analyzing ? "analyze" : lookingUp && "lookup";
  const slow = useSlow(workingOn, SLOW_AFTER_MS);
  const letterSlow = useSlow(letterLoading, LETTER_SLOW_AFTER_MS);
  const statusRef = useRef(null);
  // On a phone the status sits under the button, often below the fold: bring it up.
  useEffect(() => {
    if (workingOn) statusRef.current?.scrollIntoView({ block: "nearest" });
  }, [workingOn]);

  // A refusal is often below the fold too. Nothing else changes, so show it at once, not smoothly.
  useEffect(() => {
    if (dropError) dropErrorRef.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [dropError]);

  // "Try another file" goes from the page once a file is chosen, taking focus with it. If that
  // analysis fails, put focus by the error, unless the person moved on to something else.
  useEffect(() => {
    if (analyzeError?.failed === "analyze" && document.activeElement === document.body)
      analyzeRef.current?.focus({ preventScroll: true });
  }, [analyzeError]);

  // Drops the reply being waited for, if any. Results already here stay.
  function stopWaiting() {
    resultRequest.current += 1;
    setAnalyzing(false);
    setLookingUp(false);
    setSameAgain(false);
    setLookupStopped(false);
  }

  function clearResults() {
    stopWaiting();
    setResult(null);
    setCodesEdited(false);
    setUnitEdits({});
    setSource(null);
    setLetter(null);
    setLetterBasis(null);
    setLetterError(null);
    setLetterNews("");
    setLetterLoading(false);
    letterRequest.current += 1;
    // The next bill may be someone else's: don't carry a name or account number over.
    setDetails(EMPTY_DETAILS);
  }

  // A new id each time puts the message on the page afresh, so a repeat of it is announced too.
  // `failed` is the request it came from, "analyze" or "lookup", if it came from one.
  function showError(text, failed = null) {
    setAnalyzeError((last) => ({ text, failed, id: (last?.id ?? 0) + 1 }));
  }

  function refuseFile(text) {
    // Keep a failed request's error and its earlier-results status when refusing a file.
    setAnalyzeError((last) => (last?.failed ? last : null));
    setDropError((last) => ({ text, id: (last?.id ?? 0) + 1 }));
  }

  function handleFile(next) {
    // Cancelling the picker shouldn't drop the open file or its error, except while a first scan runs.
    if (!next && (result || !analyzing)) {
      retryRef.current = false;
      if (analyzing) stopWaiting();
      return;
    }
    let problem = null;
    if (next && !ACCEPTED_TYPES.includes(next.type)) problem = WRONG_TYPE_MESSAGE;
    else if (next && next.size > MAX_UPLOAD_BYTES) problem = TOO_LARGE_MESSAGE;
    else if (next && next.size === 0) problem = EMPTY_MESSAGE;
    // A refused file is never selected and changes nothing already here, so the error names it.
    if (problem) {
      retryRef.current = false;
      refuseFile(`${shortName(next.name)}: ${problem}`);
      return false;
    }
    setAnalyzeError(null);
    setDropError(null);
    // "Try another file" means analyze it: don't make them find the button again.
    const retrying = retryRef.current;
    retryRef.current = false;
    if (retrying && next) {
      if (!sameFile(next, file)) clearResults();
      setFile(next);
      analyzeFile(next);
      return;
    }
    // The same bill again: its results, units and letter (or the reading of it) still stand.
    if (sameFile(next, file) && (analyzing || result)) {
      if (lookingUp) stopWaiting(); // back to this bill, so its results mustn't be replaced
      setSameAgain(!analyzing);
      return;
    }
    const wasLookingUp = lookingUp;
    setFile(next);
    // Results belong to the file they came from; don't leave them under a new name.
    // With no file, only stop waiting for the one being read: finished work stays.
    if (next) {
      clearResults();
      if (wasLookingUp) setLookupStopped(true);
    } else if (analyzing) stopWaiting();
  }

  function showSample() {
    setFile(null);
    setAnalyzeError(null);
    setDropError(null);
    clearResults();
    setSource("sample");
    setResult({ ...SAMPLE_RESULT }); // a new object each time, so asking again goes back to it
  }

  function handleAnalyze() {
    if (analyzing) return; // the button is only aria-disabled then, because disabling it drops its focus
    analyzeFile(file);
  }

  // Any results here came from this same file, so they're only replaced once new ones arrive:
  // a failed repeat loses nothing.
  async function analyzeFile(file) {
    if (file && !ACCEPTED_TYPES.includes(file.type)) {
      showError(WRONG_TYPE_MESSAGE);
      return;
    }
    if (file && file.size > MAX_UPLOAD_BYTES) {
      showError(TOO_LARGE_MESSAGE);
      return;
    }
    if (!file) return;
    setAnalyzeError(null);
    setDropError(null);
    stopWaiting();
    if (!working) setLetterNews(""); // already told; what comes during a request waits for its end
    setAnalyzing(true);
    const request = resultRequest.current;
    try {
      const formData = new FormData();
      formData.append("file", file);
      const data = await askForResults("/api/analyze", { body: formData }, "We couldn't analyze this bill. Please try again.", file.size);
      if (request !== resultRequest.current) return;
      clearResults();
      setResult({ ...data, id: request });
      setSource("scan");
    } catch (err) {
      const readable = !(err instanceof TypeError) || (await canRead(file));
      if (request !== resultRequest.current) return;
      showError(readable ? errorText(err, "We couldn't analyze this bill. Please try again.") : UNREADABLE_MESSAGE, "analyze");
      setAnalyzing(false);
    }
  }

  function openManual() {
    // An empty result has nothing to keep; leaving it would show under the form.
    if (result && !lineItems.length && !working) clearResults();
    // Switching to typing: drop the file that didn't work, so its controls don't linger. One not
    // analyzed yet stays chosen, and so does any file during a check, which may still fail.
    if (!lineItems.length) {
      if (!working && (result || analyzeError?.failed === "analyze")) setFile(null);
      setDropError(null);
      // The form still holds the codes that failed, so keep saying why.
      if (analyzeError?.failed !== "lookup") setAnalyzeError(null);
    }
    setManualOpen(true);
    // Wait for the form to show, then put the cursor in its first field.
    requestAnimationFrame(() => {
      const first = document.querySelector("#manual-entry input");
      first?.scrollIntoView({ block: "center" });
      first?.focus({ preventScroll: true });
    });
  }

  // The check being made, or the error from the last one, is about the values before this edit.
  function handleManualEdit(items) {
    if (lookingUp) stopWaiting();
    else setLookupStopped(false);
    if (source === "manual") setCodesEdited(JSON.stringify(items) !== result.typed); // not if changed back
    if (analyzeError?.failed === "lookup") setAnalyzeError(null);
  }

  async function handleLookup(items) {
    const typed = JSON.stringify(items);
    setAnalyzeError(null);
    setDropError(null);
    // Keep results that came from these same codes, or from the file still named above, until new
    // ones arrive. Results for other codes would look like the answer to these. A chosen file goes
    // only once this check works.
    if (source === "scan" || (result && result.typed === typed)) {
      stopWaiting();
      setCodesEdited(false);
    } else clearResults();
    if (!working) setLetterNews(""); // as in analyzeFile
    setLookingUp(true);
    const request = resultRequest.current;
    try {
      const data = await askForResults(
        "/api/lookup",
        { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ line_items: items }) },
        "We couldn't check those codes. Please try again.",
      );
      if (request !== resultRequest.current) return;
      setFile(null);
      clearResults();
      setResult({ ...data, id: request, typed });
      setSource("manual");
    } catch (err) {
      if (request !== resultRequest.current) return;
      showError(errorText(err, "We couldn't check those codes. Please try again."), "lookup");
      setLookingUp(false);
    }
  }

  function failLetter(text) {
    setLetterError(text);
    // It's told where it shows, unless the results are hidden.
    setLetterNews(resultsRef.current?.closest("[hidden]") ? `Your letter wasn't drafted. ${text}` : "");
  }

  async function handleGenerateLetter() {
    if (forLetter.count === 0 || sample) return;
    const request = ++letterRequest.current;
    setLetterLoading(true);
    setLetterError(null);
    // Any letter already on screen stays until a new one arrives, so a failed redraft loses nothing.
    try {
      const data = await ask(
        "/api/generate-letter",
        {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            line_items: forLetter.lines,
            source: source === "manual" ? "manual" : "scan",
            letter_date: localToday(),
            ...sentDetails,
          }),
        },
        "We couldn't generate the letter. Please try again.",
      );
      if (request !== letterRequest.current) return;
      if (data?.letter) {
        setLetter(data.letter);
        const lacks = missingFromLetter(data.letter, forLetter.lines);
        setLetterBasis({ ...basis, letter: data.letter, missing: lacks });
        setLetterNews(
          lacks.length
            ? `Your letter is ready. It doesn't seem to include ${missingText(lacks)}. Check it before you send it.`
            : "Your letter is ready.",
        );
      } else failLetter(data?.message || "We couldn't generate the letter. Please try again.");
    } catch (err) {
      if (request === letterRequest.current) failLetter(errorText(err, "We couldn't generate the letter. Please try again."));
    } finally {
      if (request === letterRequest.current) setLetterLoading(false);
    }
  }

  // With a letter on screen, printing the page prints just the letter.
  const hideOnPrint = letter && !working ? "print:hidden" : "";
  // With only results, it leaves out the upload controls but keeps the status and error lines.
  const hideControlsOnPrint = result && !working ? "print:[&>:not([aria-live])]:hidden" : "";

  let status = "";
  if (analyzing) {
    status = "Analyzing your bill… usually 5 to 20 seconds, longer if the server has been idle.";
    if (slow)
      status =
        file?.size > BIG_UPLOAD_BYTES
          ? "Still working. A big file can take a few minutes to upload on a slow connection, and the server can take up to 2 minutes to start if it was idle. Keep this page open."
          : "Still working. The server was idle and is starting up, which can take up to 2 minutes. Keep this page open.";
  } else if (lookingUp) {
    status = slow
      ? "Still working. The server was idle and is starting up, which can take up to 2 minutes. Keep this page open."
      : "Checking your codes…";
  } else if (summary.total > 0 && analyzeError?.failed) {
    status = `Your earlier results${file ? ` for ${shortName(file.name)}` : ""} are still below.`;
  } else if (lookupStopped && file) {
    status = `Stopped checking your codes because you chose ${shortName(file.name)}.`;
  } else if (codesEdited) {
    status = "You changed the codes, so the results below are for the codes you checked before.";
  } else if (result && !sample && summary.total === 0) {
    status = "We couldn't find any billing lines in that file.";
  } else if (result && !sample) {
    status = `Analysis complete: ${summary.total} line item${summary.total === 1 ? "" : "s"}, ${summary.verifiedCount} checked against CMS rates.`;
  }
  if (sameAgain && file) status = `${shortName(file.name)} is already open, so nothing was cleared. ${status}`;

  const letterWait = letterSlow
    ? "Still working. This can take up to 2 minutes. Keep this page open."
    : "This usually takes 5 to 15 seconds, longer if the server has been idle.";
  // For screen readers: the letter's wait and arrival. Held back while the results are hidden, since
  // new ones would replace the letter.
  let letterStatus = "";
  if (!working) letterStatus = letterLoading ? `Drafting your letter. ${letterWait}` : letterNews;

  return (
    <Container as="section" className="py-12 sm:py-16 print:py-0">
      <div className={hideOnPrint}>
        <div className="max-w-2xl">
          <Eyebrow>Analyzer</Eyebrow>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-ink sm:text-4xl">Check a medical bill</h1>
          <p className="mt-3 text-lg leading-relaxed text-ink-soft">
            Upload an itemized bill. We'll read the codes and show what each charge works out to as a multiple of the
            CMS Medicare reference rate, then draft a letter requesting a review if any are 2× or more.
          </p>
        </div>

        <Callout tone="info" className="mt-6 max-w-2xl">
          {DISCLAIMER}
        </Callout>

        <div className={`mt-8 max-w-2xl ${hideControlsOnPrint}`}>
          <UploadPanel
            ref={inputRef}
            analyzeRef={analyzeRef}
            file={file}
            errorId={dropError ? dropErrorId : undefined}
            onChoose={() => (retryRef.current = false)}
            onFile={handleFile}
            onManyFiles={() => refuseFile("Only one file can be checked at a time. Drop a single file.")}
            onAnalyze={handleAnalyze}
            analyzing={analyzing}
          />

          {/* With the codes form open these keep their space, so the field being typed in doesn't jump. */}
          {(!analyzing || manualOpen) && (
            <ul className={`mt-3 space-y-1 text-sm text-ink-soft ${analyzing ? "invisible" : ""}`}>
              <li>
                No bill handy?{" "}
                <button type="button" onClick={showSample} className={LINK}>
                  See a sample analysis
                </button>
              </li>
              <li>
                Bill won't scan?{" "}
                <button
                  type="button"
                  onClick={() => (manualOpen ? setManualOpen(false) : openManual())}
                  aria-expanded={manualOpen}
                  aria-controls="manual-entry"
                  className={LINK}
                >
                  Type the codes in yourself
                </button>
              </li>
            </ul>
          )}

          {/* Closing only hides the form, so what was typed stays with its check and results. */}
          <div id="manual-entry" hidden={!manualOpen} className="mt-4">
            <ManualEntry onSubmit={handleLookup} onEdit={handleManualEdit} submitting={lookingUp} />
          </div>

          {/* Live regions stay rendered (empty:mt-0, not display:none) so screen
              readers announce text inserted into them. */}
          <div
            ref={statusRef}
            aria-live="polite"
            className={`mt-3 text-sm break-words empty:mt-0 ${working ? "flex items-center gap-3 rounded-lg border border-brand-100 bg-brand-50 px-4 py-3 font-medium text-ink" : "text-ink-soft"}`}
          >
            {working && (
              <span aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" />
            )}
            {status}
          </div>
          <div aria-live="assertive" role="alert" className="mt-3 space-y-1 empty:mt-0">
            {analyzeError && <p key={analyzeError.id} className="text-sm font-medium break-words text-flag">{analyzeError.text}</p>}
            {/* The scroll margin is just the sticky header (4rem + border): more would move the page when
                the message is already in view. */}
            {dropError && (
              <p
                key={`drop-${dropError.id}`}
                ref={dropErrorRef}
                id={dropErrorId}
                className="scroll-mt-[calc(4rem+1px)] text-sm font-medium break-words text-flag"
              >
                {dropError.text}
              </p>
            )}
          </div>
        </div>
      </div>

      {result && (
        // Hidden while a repeat runs, since new results would replace anything changed meanwhile.
        // Still mounted, so if it fails everything comes back as it was.
        <div hidden={working} className={`mt-12 space-y-10 ${letter ? "print:mt-0" : ""}`}>
          <div className={hideOnPrint}>
            <h2
              ref={resultsRef}
              tabIndex={-1}
              className="scroll-mt-24 text-2xl font-semibold tracking-tight text-ink outline-none"
            >
              {sample ? "Sample results" : summary.total ? "Your results" : "No billing lines found"}
            </h2>
            {sample && (
              <Callout tone="warn" className="mt-3 max-w-2xl">
                Illustrative charges, not a real bill. This is what an analysis looks like.
              </Callout>
            )}
            {source === "manual" && (
              <p className="mt-2 max-w-prose text-sm text-ink-soft">
                Checked using the codes and amounts you typed in. Medicare rates are a benchmark, not what you owe. On a
                hospital bill, Medicare also pays the hospital separately, so these multiples can read high (
                {WHY_LINK}).
              </p>
            )}
            {source === "scan" && summary.total > 0 && (
              <>
                <p className="mt-2 max-w-prose text-sm text-ink-soft">
                  Codes and amounts were read automatically, so check them against your bill. Medicare rates are a
                  benchmark, not what you owe. On a hospital bill, Medicare also pays the hospital separately, so these
                  multiples can read high ({WHY_LINK}).
                </p>
                {/* An unverified line has no Units box. */}
                {summary.verifiedCount > 0 && (
                  <Callout tone="warn" title="Check the units on each line" className="mt-3 max-w-2xl">
                    We read quantities when we can spot them, and ask you to confirm. Where we can't, if your bill shows
                    more than 1 for a line (often in a Qty or Units column), set that line's Units below, or it's compared
                    with one unit's rate and looks higher than it is.
                  </Callout>
                )}
              </>
            )}
            <div className="mt-6">
              <ResultsTable
                // A new result remounts the table, so Units boxes start from the new lines.
                key={result.id ?? source}
                lineItems={lineItems}
                summary={summary}
                onRetry={() => {
                  // Opening the picker clears this (onChoose), so set it after: if this picker is
                  // cancelled, the next file chosen must wait for Analyze.
                  inputRef.current?.click();
                  retryRef.current = true;
                }}
                onManual={openManual}
                onUnits={sample ? undefined : (i, units) => setUnitEdits((u) => ({ ...u, [i]: units }))}
              />
            </div>
          </div>
          {summary.total > 0 && (
            <LetterPanel
              // New result, fresh panel: the units tick belongs to the lines it was given for.
              key={result.id ?? source}
              canGenerate={forLetter.count > 0}
              tooMany={forLetter.count > LETTER_MAX_LINES ? forLetter.count : 0}
              outdated={outdated}
              pendingUnits={summary.pendingCount}
              checkedCount={summary.verifiedCount}
              unverifiedCount={summary.total - summary.verifiedCount}
              source={source}
              sample={sample}
              details={details}
              onDetail={(key, value) => setDetails((d) => ({ ...d, [key]: value }))}
              onGenerate={handleGenerateLetter}
              loading={letterLoading}
              wait={letterWait}
              letter={letter}
              drafted={letterBasis}
              missing={missing}
              onLetterChange={setLetter}
              error={letterError}
            />
          )}
        </div>
      )}

      {/* Outside the results, which are hidden while a repeat runs: a hidden region isn't announced. */}
      <p aria-live="polite" className="sr-only print:hidden">
        {letterStatus}
      </p>
    </Container>
  );
}
