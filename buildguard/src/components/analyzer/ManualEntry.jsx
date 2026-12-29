import { useId, useState } from "react";
import { Button } from "../ui.jsx";

const MAX_ROWS = 50; // the proxy and backend cap
const MAX_UNITS = 999;
const MAX_CHARGED = 10_000_000;
// Which line it is goes in front where it's shown, since removing a line renumbers the rest.
const OVER_LIMIT = `is over the limit of $${MAX_CHARGED.toLocaleString("en-US")} a line. Check the amount.`;
const blankRow = () => ({ id: crypto.randomUUID(), code: "", charged: "", units: "1" });

// "$1,450.00" and "1450" both mean 1450. Returns null when it isn't a usable amount.
// Commas only count as thousands separators: dropping them all read "12,50" as $1,250.
function parseMoney(text) {
  const cleaned = text.trim().replace(/^\$\s*/, "");
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d{1,2})?$/.test(cleaned)) return null;
  const n = Number(cleaned.replaceAll(",", ""));
  return n > 0 ? n : null;
}

// The server only takes 5 digits, so say what to do with a modifier (99213-25) or letters (J1100).
function codeError(code) {
  if (/^\d{5}$/.test(code)) return null;
  if (/^\d{5}([\s,/−\p{Pd}]+[a-z\d]{2}|[a-z]{2})+$/iu.test(code)) return `Leave off the modifier: enter just ${code.slice(0, 5)}.`;
  if (/^(?=.{0,4}\d)(?=.{0,4}[a-z])[a-z\d]{5}([\s,/−\p{Pd}]*[a-z\d]{2})*$/iu.test(code)) return "We can't check codes with letters. Leave this line out.";
  return "Enter the 5-digit code (CPT/HCPCS), e.g. 99213.";
}

function validate(row) {
  const errors = {};
  const badCode = codeError(row.code.trim());
  if (badCode) errors.code = badCode;
  const charged = parseMoney(row.charged);
  if (charged == null) errors.charged = "Enter the amount charged, e.g. 250.00.";
  else if (charged > MAX_CHARGED) errors.charged = OVER_LIMIT;
  const units = Number(row.units);
  if (!Number.isInteger(units) || units < 1 || units > MAX_UNITS) errors.units = `Units must be a whole number from 1 to ${MAX_UNITS}.`;
  return errors;
}

const itemsFrom = (rows) =>
  rows.map((r) => ({ code: r.code.trim(), charged: parseMoney(r.charged), units: Number(r.units) }));

function Input({ id, label, value, onChange, error, inputMode, className = "", placeholder }) {
  const errorId = `${id}-error`;
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-ink">{label}</label>
      <input
        id={id}
        type="text"
        inputMode={inputMode}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        autoComplete="off"
        className={`tnums w-full rounded-lg border bg-paper px-3 py-2 font-mono text-ink placeholder:text-muted focus-visible:border-brand-500 ${error ? "border-flag" : "border-line"}`}
      />
      {error && <p id={errorId} className="mt-1 text-xs font-medium text-flag">{error}</p>}
    </div>
  );
}

// Fallback for bills that won't OCR: the patient types each line's code, amount and
// units. Only these three values are sent, and the server looks the rates up itself.
// `onEdit` runs on every change with the lines as they now are, so a check of the old values, or its
// error, can be dropped.
export default function ManualEntry({ onSubmit, onEdit, submitting }) {
  const baseId = useId();
  const [rows, setRows] = useState(() => [blankRow()]);
  const [errors, setErrors] = useState({});

  function change(edit) {
    onEdit(itemsFrom(edit(rows)));
    setRows(edit);
  }

  function update(id, field, value) {
    change((rs) => rs.map((r) => (r.id === id ? { ...r, [field]: value } : r)));
    // Clear a field's error as soon as it's edited.
    setErrors((es) => (es[id]?.[field] ? { ...es, [id]: { ...es[id], [field]: undefined } } : es));
  }

  function submit(e) {
    e.preventDefault();
    if (submitting) return; // the button is only aria-disabled then, because disabling it drops its focus
    const found = {};
    for (const r of rows) {
      const rowErrors = validate(r);
      if (Object.keys(rowErrors).length) found[r.id] = rowErrors;
    }
    setErrors(found);
    const firstBad = rows.find((r) => found[r.id]);
    if (firstBad) {
      const field = ["code", "charged", "units"].find((f) => found[firstBad.id][f]);
      document.getElementById(`${baseId}-${firstBad.id}-${field}`)?.focus();
      return;
    }
    onSubmit(itemsFrom(rows));
  }

  return (
    <form onSubmit={submit} noValidate className="rounded-[var(--radius-card)] border border-line bg-paper-2 p-5">
      <p className="max-w-prose text-sm text-ink-soft">
        Copy each line from your itemized bill: the 5-digit code, the amount charged for that line, and how many units
        it covers (usually 1). We only send these numbers, and look up the CMS rates on our side.
      </p>

      <ol className="mt-4 space-y-4">
        {rows.map((r, i) => (
          <li key={r.id} className="flex flex-wrap items-start gap-3 border-b border-line pb-4 last:border-0 last:pb-0">
            <span className="sr-only">Line {i + 1}</span>
            <Input
              id={`${baseId}-${r.id}-code`}
              label={`Code${rows.length > 1 ? ` (line ${i + 1})` : ""}`}
              value={r.code}
              onChange={(v) => update(r.id, "code", v)}
              error={errors[r.id]?.code}
              inputMode="numeric"
              placeholder="e.g. 99213"
              className="w-32"
            />
            <Input
              id={`${baseId}-${r.id}-charged`}
              label="Amount charged"
              value={r.charged}
              onChange={(v) => update(r.id, "charged", v)}
              error={
                errors[r.id]?.charged === OVER_LIMIT
                  ? `${rows.length > 1 ? `Line ${i + 1}` : "This line"} ${OVER_LIMIT}`
                  : errors[r.id]?.charged
              }
              inputMode="decimal"
              placeholder="e.g. 250.00"
              className="min-w-32 flex-1"
            />
            <Input
              id={`${baseId}-${r.id}-units`}
              label="Units"
              value={r.units}
              onChange={(v) => update(r.id, "units", v)}
              error={errors[r.id]?.units}
              inputMode="numeric"
              className="w-20"
            />
            {rows.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  change((rs) => rs.filter((x) => x.id !== r.id));
                  // This button goes with its line, so focus the next line's code, or the one before it.
                  const near = rows[i + 1] ?? rows[i - 1];
                  requestAnimationFrame(() => document.getElementById(`${baseId}-${near.id}-code`)?.focus());
                }}
                className="mt-6 rounded-lg px-2 py-2 text-sm font-medium text-brand-700 hover:bg-brand-50"
                aria-label={`Remove line ${i + 1}`}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ol>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="secondary"
          disabled={rows.length >= MAX_ROWS}
          onClick={() => {
            const row = blankRow();
            change((rs) => [...rs, row]);
            // Focus the new line's code once it renders.
            requestAnimationFrame(() => document.getElementById(`${baseId}-${row.id}-code`)?.focus());
          }}
        >
          Add another line
        </Button>
        <Button type="submit" aria-disabled={submitting} aria-busy={submitting}>
          {submitting ? "Checking…" : "Check these codes"}
        </Button>
      </div>
    </form>
  );
}
