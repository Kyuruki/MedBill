import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { Container, Eyebrow, Button } from "../components/ui.jsx";
import { STEPS } from "../content.js";

// Autoplay only for people who haven't asked for less motion; everyone else gets controls.
function CheckFilm() {
  const ref = useRef(null);
  useEffect(() => {
    const v = ref.current;
    if (v && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) v.play().catch(() => {});
  }, []);
  return (
    <video
      ref={ref}
      className="aspect-video w-full rounded-[var(--radius-card)] bg-ink shadow-2xl shadow-black/40"
      poster="/renders/check-poster.webp"
      muted
      loop
      playsInline
      controls
      preload="metadata"
      aria-describedby="film-caption"
    >
      <source src="/renders/check.mp4" type="video/mp4" />
    </video>
  );
}

export default function Home() {
  return (
    <>
      {/* Hero: the thesis is the highlighter. A bill, one line marked, the app beside it. */}
      <section aria-labelledby="hero-heading" className="overflow-hidden border-b border-line bg-paper-2">
        <Container className="grid items-center gap-6 pt-14 sm:pt-20 lg:grid-cols-[1fr_1fr] lg:gap-2 lg:py-20">
          {/* wrap-anywhere: at large text sizes the headline's longest word is wider than a phone, and
              the section would cut off everything here at the right. */}
          <div className="relative z-10 wrap-anywhere">
            <Eyebrow>Itemized bill check</Eyebrow>
            <h1
              id="hero-heading"
              className="mt-5 text-[2.5rem] font-extrabold leading-[1.02] text-ink sm:text-6xl lg:text-[4.1rem]"
            >
              Find the charges that run{" "}
              <span className="hi-mark">far above Medicare.</span>
            </h1>
            <p className="mt-6 max-w-lg text-lg leading-relaxed text-ink-soft">
              Upload an itemized bill. MedBill Analyzer checks every billing code against official CMS Medicare rates and
              shows each charge as a multiple of that benchmark. Anything at 2× or more, it can turn into a letter asking
              for a review.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Button to="/analyze" size="lg">Analyze a bill</Button>
              <Button to="/how-it-works" variant="secondary" size="lg">How it works</Button>
            </div>
            {/* MHMDA (RCW 19.373.020) requires the consumer health data privacy
                policy to be prominently linked from the homepage, not only the footer. */}
            <p className="mt-7 font-mono text-xs text-muted">
              Free · no account · your bill is read in memory, then discarded
            </p>
            <p className="mt-2 text-xs text-ink-soft">
              <Link to="/privacy" className="rounded-md font-medium text-brand-700 underline underline-offset-2">
                Consumer Health Data Privacy Policy
              </Link>
            </p>
          </div>

          <div className="-mx-5 sm:mx-0 lg:-mr-40 lg:w-[122%]">
            <img
              src="/renders/desk-1600.webp"
              srcSet="/renders/desk-900.webp 900w, /renders/desk-1600.webp 1600w"
              sizes="(min-width: 1024px) 640px, 100vw"
              width="1600"
              height="1111"
              alt="A printed itemized bill with one line marked in yellow highlighter, next to a phone showing MedBill Analyzer's results: $482 charged, highest line 19.89 times the Medicare rate."
              className="h-auto w-full"
              fetchPriority="high"
            />
          </div>
        </Container>
      </section>

      {/* The film: one check, start to letter. */}
      <section aria-labelledby="film-heading" className="bg-ink text-paper">
        <Container className="py-16 sm:py-24">
          <div className="grid gap-10 lg:grid-cols-[0.8fr_1.6fr] lg:items-center">
            <div>
              <p className="font-mono text-xs font-medium uppercase tracking-[0.18em] text-brand-200">See a check</p>
              <h2 id="film-heading" className="mt-4 text-3xl font-bold leading-tight sm:text-4xl">
                From a crumpled bill to a letter in one sitting
              </h2>
              <p id="film-caption" className="mt-4 leading-relaxed text-brand-100">
                Codes are read, matched to CMS rates and lined up against what you were charged. The line that stands out
                gets marked, and you decide whether to ask about it.
              </p>
              <Button to="/analyze" size="lg" className="mt-8 bg-hi! text-ink! hover:bg-paper!">Try it on your bill</Button>
            </div>
            <CheckFilm />
          </div>
        </Container>
      </section>

      {/* Process: a real sequence, so the numbers carry meaning. */}
      <section aria-labelledby="process-heading">
        <Container className="py-16 sm:py-24">
          <Eyebrow>How it works</Eyebrow>
          <h2 id="process-heading" className="mt-3 max-w-2xl text-3xl font-bold text-ink sm:text-4xl">
            Four steps, no guesswork
          </h2>
          <ol className="mt-12 grid gap-px overflow-hidden rounded-[var(--radius-card)] border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map((step) => (
              <li key={step.n} className="bg-paper p-6">
                <span className="font-display text-4xl font-extrabold text-brand-600" aria-hidden="true">{step.n}</span>
                <h3 className="mt-5 text-base font-semibold text-ink">{step.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-ink-soft">{step.body}</p>
              </li>
            ))}
          </ol>
        </Container>
      </section>

      {/* Why the benchmark matters. */}
      <section aria-labelledby="why-heading" className="border-y border-line bg-paper-2">
        <Container className="grid gap-10 py-16 sm:py-20 lg:grid-cols-2 lg:gap-16">
          <div>
            <Eyebrow>Why Medicare rates</Eyebrow>
            <h2 id="why-heading" className="mt-3 text-3xl font-bold text-ink sm:text-4xl">
              A public benchmark for a private number
            </h2>
          </div>
          <div className="space-y-4 text-ink-soft">
            <p className="leading-relaxed">
              CMS publishes standardized rates for medical procedures. They're a widely used reference for what care
              actually costs, which makes them a fair yardstick for a charge with no context.
            </p>
            <p className="leading-relaxed">
              MedBill Analyzer only compares codes it can confirm in the CMS data, and never puts a number on a charge it
              can't verify. Most US charges sit above the benchmark, so a multiple isn't an accusation. A large one is a
              reason to ask for an itemized justification.
            </p>
            <p>
              <Button to="/faq" variant="ghost" className="-ml-2">Read the FAQ →</Button>
            </p>
          </div>
        </Container>
      </section>

      {/* Closing CTA */}
      <section aria-labelledby="cta-heading">
        <Container className="py-16 text-center sm:py-24">
          <h2 id="cta-heading" className="mx-auto max-w-2xl text-4xl font-extrabold text-ink sm:text-5xl">
            Got a bill that looks <span className="hi-mark">too high?</span>
          </h2>
          <p className="mx-auto mt-5 max-w-xl text-lg text-ink-soft">
            Check it in a few minutes. It's free, anonymous, and nothing you upload is stored.
          </p>
          <div className="mt-8">
            <Button to="/analyze" size="lg">Analyze a bill</Button>
          </div>
        </Container>
      </section>
    </>
  );
}
