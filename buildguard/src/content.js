// Single source of truth for site copy and structured data.
// Reused by pages, the layout (route titles), and Phase 4 JSON-LD (FAQ/steps).

import { matchRoutes } from "react-router-dom";

export const SITE = {
  name: "MedBill Analyzer",
  tagline: "A second opinion on your medical bill.",
  description:
    "Upload a medical bill and check its charges against official CMS Medicare reference rates. See how each charge compares and draft a letter requesting a review.",
  url: "https://medbill.kyuruki.cc",
};

// Contact route for privacy / consumer-health-data rights requests. Washington's
// My Health My Data Act requires a stated mechanism to exercise those rights, so
// this address has to actually receive mail.
export const CONTACT_EMAIL = "privacy@kyuruki.cc";

// The third parties that process a request, by category. MHMDA RCW 19.373.020
// requires the categories of third parties with whom data is shared to be listed,
// so this is the source of truth for that table and must stay accurate.
export const PROCESSORS = [
  {
    name: "Vercel",
    role: "Website hosting and the API layer",
    data: "Passes on your upload, any codes and amounts you type in, and your letter details, and sees your IP address. Does not store them.",
  },
  {
    name: "Modal",
    role: "Runs the analysis (OCR, code extraction and rate lookup)",
    data: "Processes the bill, or the codes and amounts you type in, in memory, plus your letter details if you ask for one. Nothing is written to disk or kept.",
  },
  {
    name: "Neon",
    role: "Database of published CMS reference rates",
    data: "Receives the billing codes to look up, without your name or amounts. Its tables hold nothing from your bill, only the rates and the rate-limit counters described above.",
  },
  {
    name: "Anthropic",
    role: "Drafts the letter, only if you ask for one",
    data: "Receives the billing codes, amounts, units and CMS rates, plus anything you type into the letter form (name, provider, account number, statement date). Never the bill image or the scanned text.",
  },
];

// Primary nav (header). Privacy lives in the footer.
export const NAV = [
  { to: "/how-it-works", label: "How it works" },
  { to: "/faq", label: "FAQ" },
  { to: "/about", label: "About" },
];

// Per-route title + meta description (used for <title>, <meta>, OG/Twitter, and the
// screen-reader route announcement). Keep titles ≤ ~60 chars, descriptions ≤ ~160.
export const PAGE_META = {
  "/": {
    title: "MedBill Analyzer: Check your medical bill against Medicare rates",
    description:
      "Upload a medical bill and check its charges against official CMS Medicare reference rates. See how each charge compares and draft a letter requesting a review. Free, anonymous, nothing stored.",
  },
  "/analyze": {
    title: "Analyze a bill | MedBill Analyzer",
    description:
      "Upload a bill to check every code against CMS Medicare reference rates, see how each charge compares, and generate a letter requesting a review. Processed in memory, never stored.",
  },
  "/how-it-works": {
    title: "How it works | MedBill Analyzer",
    description:
      "How MedBill Analyzer reads your bill: OCR extracts the codes and charges, then compares each to two official CMS fee schedules. No AI guesses at your numbers.",
  },
  "/faq": {
    title: "FAQ | MedBill Analyzer",
    description:
      "Answers about how MedBill Analyzer compares charges to CMS Medicare reference rates, what those rates mean, how your bill is handled, and whether it's affiliated with Medicare.",
  },
  "/privacy": {
    title: "Consumer Health Data Privacy Policy | MedBill Analyzer",
    description:
      "What MedBill Analyzer collects from your bill, why, who processes it, and how to exercise your rights. Bills are processed in memory and discarded; there are no accounts.",
  },
  "/about": {
    title: "About | MedBill Analyzer",
    description:
      "Why MedBill Analyzer exists: an independent, transparent tool that checks medical bills against public CMS Medicare rates so you can question charges with confidence.",
  },
};

// The router also accepts "/faq/", "/FAQ" and "/%66aq", so let it say which page an address is.
const PAGE_ROUTES = Object.keys(PAGE_META).map((path) => ({ path }));
export const pagePath = (pathname) => matchRoutes(PAGE_ROUTES, { pathname })?.[0].route.path ?? pathname;

export const pageTitle = (pathname) => PAGE_META[pagePath(pathname)]?.title ?? "Page not found | MedBill Analyzer";

// The disclaimer. Used in the footer, the tool, and Privacy.
export const DISCLAIMER =
  "MedBill Analyzer is an informational tool, not legal, medical, or financial advice. It is not affiliated with CMS, Medicare, or any insurer. Medicare reference rates are a benchmark, not a statement of what you owe. Verify against your own bill and plan before acting.";

// Illustrative statement rows: the home-page ledger figure and the analyzer's
// "Try a sample bill" both use these, so the demo and the sample always agree.
export const SAMPLE_ROWS = [
  // ref = the live CY2026 CMS rate for each code, so the sample matches a real analysis.
  { code: "99213", label: "Office visit, established patient", billed: 250.0, ref: 97.78 },
  { code: "80053", label: "Comprehensive metabolic panel", billed: 210.0, ref: 10.56 },
  { code: "36415", label: "Routine venipuncture", billed: 22.0, ref: 9.34 },
];

// How-it-works steps, in order.
export const STEPS = [
  {
    n: "01",
    title: "Upload your bill",
    body: "Add a photo or PDF of an itemized medical bill. It's read in memory and never stored.",
  },
  {
    n: "02",
    title: "We read the codes and charges",
    body: "Optical character recognition pulls out the 5-digit CPT/HCPCS codes and dollar amounts. It's plain pattern matching, with no AI guessing at your numbers.",
  },
  {
    n: "03",
    title: "We compare to CMS Medicare rates",
    body: "Each code is checked against two official CMS fee schedules: the Physician Fee Schedule and the Clinical Laboratory Fee Schedule.",
  },
  {
    n: "04",
    title: "See how each line compares",
    body: "Every line we can check shows what you were charged as a multiple of the Medicare reference rate, labelled Near (under 2×), Above (2× to under 5×) or Far above (5× or more). If any are 2× or more, you can have an AI draft a letter asking for a review, from those figures only.",
  },
];

export const FAQ = [
  {
    q: "What does MedBill Analyzer actually do?",
    a: "It reads the billing codes and charges off your bill, looks each code up in official CMS Medicare fee schedules, and shows you what each charge works out to as a multiple of that reference rate. If any are 2× or more, it can draft a letter requesting a review for you to check and send.",
  },
  {
    q: "How should I read the multiple next to each line?",
    a: "It is the amount charged divided by the CMS Medicare reference rate for that code, so 3× means three times what Medicare pays. Almost every US bill sits above Medicare: private insurers pay roughly two to two and a half times Medicare on average. So a multiple on its own is not a problem. Each line is labelled: Near reference (under 2×) is below what private insurers typically pay; Above reference (2× to under 5×) is around or above typical private prices and reasonable to ask about; Far above reference (5× or more) is an outlier worth questioning. Unverified means we don't have a Medicare rate we can fairly compare it with, so it wasn't checked. Check units means your bill may show several units on that line; confirm them to see its real comparison.",
  },
  {
    q: "Which charges go into the dispute letter?",
    a: "Only charges at 2× the CMS reference rate or more, the Above and Far above lines (the 50 highest, if there are more). The letter asks the provider to explain or adjust them; it doesn't call them wrong. If no charge reaches 2×, or you're looking at the sample, there's no letter button.",
  },
  {
    q: "What if a line covers more than one unit?",
    a: "Some lines bill several units of the same thing, for example 3 blood tests in one line (look for a Qty or Units column on your bill). On an upload, MedBill Analyzer suggests a quantity when it spots one next to the charge (\"Use 3 units\"), but it can't always, so every line we could check also has a Units box (the sample doesn't): set it to the number on your bill and that line is compared with the rate for that many units. Before drafting a letter from an upload, you confirm you've checked them. If you type codes in yourself, you enter the units there.",
  },
  {
    q: "Is the comparison fair for a hospital bill?",
    a: "Only partly, and it tends to make hospital charges look higher. For a service done in a hospital (a CT scan, say), Medicare pays the doctor from the Physician Fee Schedule and pays the hospital a separate facility payment from a schedule MedBill Analyzer doesn't check. The rate shown here is the Physician Fee Schedule's full rate for the service, so it leaves out the hospital's own payment. Treat a hospital line's multiple as an upper bound, and a reason to ask for an itemized explanation rather than a precise measure.",
  },
  {
    q: "What if it can't read my bill?",
    a: "Make sure you upload the itemized statement (one line per service, each with a 5-digit code), not the summary page. The PDF from your patient portal reads best; a photo should be flat, well lit and show the whole page. If it still can't read it, choose \"Type the codes in yourself\" and enter each line's code, amount and units.",
  },
  {
    q: "What are CMS Medicare reference rates?",
    a: "CMS (the Centers for Medicare & Medicaid Services) publishes standardized payment rates for medical procedures. They're a widely used benchmark for what a service costs. MedBill Analyzer uses the 2026 schedules; for physician services, where Medicare's rate varies by region, it uses the average across regions. They are not a cap on what a provider may bill, what you owe, or what your insurer should pay: what your plan allows is on your insurer's explanation of benefits (EOB). But a charge many times the reference rate is worth questioning.",
  },
  {
    q: "Is my bill stored anywhere?",
    a: "No. Your upload is processed in memory to read the text, then discarded. MedBill Analyzer does not save your bill image, the extracted text, or any personal or health information to disk or a database. There are no accounts.",
  },
  {
    q: "What does the label under each code mean?",
    a: "It's the general kind of service that code belongs to, such as Lab test or Imaging, based on its number range. It isn't the exact service: for that, check the description printed next to the code on your bill, or ask the provider's billing office.",
  },
  {
    q: "Why are some codes marked 'Unverified'?",
    a: "Not every code appears in the CMS fee schedules MedBill Analyzer checks (for example, some facility fees or bundled items), and for a few the only rate there covers the doctor's interpretation, not the whole service. When there's no rate it can fairly compare, MedBill Analyzer marks the code Unverified rather than guessing. It never asserts an overcharge it can't confirm.",
  },
  {
    q: "Does a high multiple mean I was defrauded?",
    a: "No. A charge above the Medicare reference rate is normal and usually entirely legitimate: private insurers pay roughly two to two and a half times Medicare on average, and facility costs and your specific plan vary on top of that. A high multiple is a prompt to ask for an itemized justification, not an accusation.",
  },
  {
    q: "Can I really dispute a bill with the letter?",
    a: "The letter is a professional, first-person request for review and itemization that you can copy, edit, and send to your provider's billing department. It's a starting point you control, not a legal filing, and not a guarantee of an adjustment.",
  },
  {
    q: "What files can I upload?",
    a: "A PNG, JPEG, or PDF up to 4 MB (PDFs up to 30 pages). Clearer scans and photos read more accurately. Phone photos are often larger than 4 MB, so you may need to reduce the size or screenshot the bill first.",
  },
  {
    q: "Is MedBill Analyzer affiliated with Medicare or my insurer?",
    a: "No. MedBill Analyzer is an independent, informational tool. It is not affiliated with, endorsed by, or connected to CMS, Medicare, or any insurance company.",
  },
];

// Broad plain-English kind of service for a billing code, by code range, in our own
// words. ponytail: ranges only; official per-code CPT descriptors are AMA-licensed.
const CODE_KINDS = [
  [99281, 99285, "Emergency room visit"],
  [99202, 99215, "Office visit"],
  [99221, 99239, "Hospital care visit"],
  [99202, 99499, "Visit or care management"],
  [100, 1999, "Anesthesia"],
  [36415, 36416, "Blood draw"],
  [10004, 69990, "Surgery or procedure"],
  [70010, 79999, "Imaging or radiology"],
  [80047, 89398, "Lab test"],
  [90281, 99199, "Medicine service (shots, tests, therapy)"],
];
const HCPCS_KINDS = { A: "Supplies or ambulance", E: "Medical equipment", J: "Drug or injection", G: "Procedure or service" };

export function codeKind(code) {
  const c = String(code || "").trim().toUpperCase();
  if (/^\d{5}$/.test(c)) {
    const n = Number(c);
    return CODE_KINDS.find(([lo, hi]) => n >= lo && n <= hi)?.[2] ?? "";
  }
  return HCPCS_KINDS[c[0]] ?? "";
}
