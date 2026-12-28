import { useId, useState } from "react";
import { Button } from "../ui.jsx";

const ACCEPT = "image/png,image/jpeg,application/pdf,.png,.jpg,.jpeg,.pdf";

// Accessible upload: a real <input type="file"> with a <label> dropzone. Keyboard
// and screen-reader users operate the input directly; pointer users can also drag.
// `ref` (a plain prop in React 19) reaches the input, so "Try another file" can reopen the picker.
// `onChoose` runs whenever the picker opens or a file is dropped, before any `onFile`.
// `onFile` returns false for a file it refuses, so the input doesn't go on saying it's chosen.
// `errorId` is the message about a refused file, if there is one.
export default function UploadPanel({ ref, analyzeRef, file, errorId, onChoose, onFile, onManyFiles, onAnalyze, analyzing }) {
  const inputId = useId();
  const hintId = useId();
  const [dragging, setDragging] = useState(false);

  function handleDrop(e) {
    e.preventDefault();
    setDragging(false);
    const files = e.dataTransfer.files;
    if (!files?.length) return;
    onChoose();
    if (files.length > 1) {
      onManyFiles?.();
      return;
    }
    onFile(files[0]);
  }

  return (
    <div>
      {/* Input first so Tailwind `peer-*` on the label can reflect its focus state. */}
      <input
        ref={ref}
        id={inputId}
        type="file"
        accept={ACCEPT}
        aria-describedby={errorId ? `${hintId} ${errorId}` : hintId}
        className="sr-only"
        onClick={(e) => {
          // The browser reports no change if the input already holds the file picked, even after
          // the page has moved on to something else. Emptying it doesn't touch the selected file.
          e.target.value = "";
          onChoose();
        }}
        onChange={(e) => {
          if (onFile(e.target.files?.[0] ?? null) === false) e.target.value = "";
        }}
      />

      <label
        htmlFor={inputId}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={[
          "flex cursor-pointer flex-col items-center justify-center rounded-[var(--radius-card)] border-2 border-dashed px-6 py-10 text-center transition-[color,background-color,border-color]",
          dragging ? "border-brand-500 bg-brand-50" : "border-line bg-paper-2 hover:border-brand-200",
        ].join(" ")}
      >
        <svg viewBox="0 0 24 24" className="mb-3 h-9 w-9 text-brand-600" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d="M12 15V4m0 0L8 8m4-4 4 4" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="text-base font-semibold text-ink">
          {file ? (
            "Choose a different file"
          ) : (
            // One label for every device: phones offer the camera in the file picker, and
            // detecting touch screens proved unreliable.
            "Choose a file or take a photo of your bill (or drag it here)"
          )}
        </span>
        <span id={hintId} className="mt-1 text-sm text-muted">
          PNG, JPEG, or PDF · up to 4 MB · PDFs up to 30 pages
        </span>
      </label>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button ref={analyzeRef} type="button" size="lg" onClick={onAnalyze} disabled={!file} aria-disabled={analyzing} aria-busy={analyzing}>
          {analyzing ? "Analyzing…" : "Analyze bill"}
        </Button>
        {file && (
          <p className="min-w-0 text-sm break-words text-ink-soft">
            <span className="text-muted">Selected:</span>{" "}
            <span className="font-medium text-ink">{file.name}</span>
          </p>
        )}
      </div>
    </div>
  );
}
