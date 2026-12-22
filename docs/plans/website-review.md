# Website review, 2026-12-22

GPT-6.3 Astra reviewed the site at commit `000561b`, and Claude checked each finding against the code and the running site. These are the nine that held up, most important first. See the update below for what has been fixed since.

**How it was checked:** the production build ran locally at 390×844 and 1440×900 with made-up bills. `/api` was mocked, because it only runs on Vercel. Backend and proxy claims were checked by running the real functions with a stubbed database and a stand-in for the Tesseract program.

**Update, same day:** finding 1 is fixed and live. Findings 2 to 9 are fixed in code on `fix/review-findings`. Fixing them turned up two more: a slow letter could land under the next bill, and a letter covering many charges was cut off partway. Both are fixed there too. The line numbers below are from before the fixes.

**Not checked:** the live site, real bill reading, real letters, real response times, and whether the rates in the database are right.

## 1. Bills are written to disk, though the site says they never are

**Fixed and live.** Tesseract now gets the image and returns the text through pipes.

- **Page:** Privacy. The same promise is in the FAQ, and the "read in memory" wording is on Home, How it works, About and Analyze.
- **What's wrong:** Privacy says the bill and everything from it "are never written to disk". `pytesseract` 0.3.13, the version we pin, saves each image to a temporary file for Tesseract, reads the text back from another, then deletes both. This affects photos and every page of a PDF.
- **Why it matters:** people decide whether to upload health data based on this promise, and this page is also the legal privacy policy. The files are short-lived and nothing is kept, so "not stored" is fair, but "never written to disk" is false.
- **Suggested fix:** send the image to Tesseract through stdin and read the text from stdout, with a test that no file is created. This needs a backend deploy. Until then, correct the wording.
- **Where:** `backend.py:244`, `backend.py:288`, `Privacy.jsx:78`, `content.js:27` (the Modal entry) and the "Is my bill stored anywhere?" answer. `SECURITY.md` and `README.md` repeat it.
- **Checked by:** running the real `ocr_image_bytes` and `ocr_pdf_bytes`. A `tess_…_input.PNG` file existed during each read and was gone afterwards.

## 2. Changing the units leaves the old letter ready to send

- **Page:** Analyze, both sizes.
- **What's wrong:** draft a letter, then change a line's units. The results update, but the letter doesn't, and nothing says so. With 70450 set to 14 units, its line changed to 0.97× and Near reference while the letter still argued 13.61×. Copy, Download and Print all stayed on.
- **Why it matters:** someone who spots a units mistake late can send their provider figures the site itself now shows are wrong.
- **Suggested fix:** when units change after drafting, show a warning by the letter: "You changed the units, so this letter's figures are out of date. Draft again or correct them." Keep the person's edits.
- **Where:** `Analyzer.jsx:410` (units change), `LetterPanel.jsx:199` (letter).
- **Checked by:** reproducing it at both sizes.

## 3. The page says to wait 2 minutes, but the request is cut off sooner

- **Page:** Analyze, uploads and typed-in codes.
- **What's wrong:** after 8 seconds it says the server is starting up, "which can take up to 2 minutes. Keep this page open." The proxy gives up after 55 seconds for uploads and 28 for typed-in codes. The upload error then says "Try a smaller or clearer file", which is the wrong advice if the server was just starting.
- **Why it matters:** the first visitor after a quiet spell may wait, fail, and blame their bill. An earlier test recorded a first upload taking 92 seconds.
- **Suggested fix:** raise the proxy limits and `maxDuration` together to cover a cold start, and have the timeout message mention start-up and suggest trying again. The reviewer suggested softer wording only, which would be honest but would still leave those uploads failing.
- **Where:** `Analyzer.jsx:287` and `:291`, `api/analyze.js:80` and `:86`, `api/lookup.js:32`, `vercel.json`.
- **Checked by:** seeing the message in the browser and reading the limits in the code. A real cold start was not timed.

## 4. Typing `12,50` is read as $1,250

- **Page:** Analyze, "Type the codes in yourself", both sizes.
- **What's wrong:** every comma is removed before the amount is checked. For 99213, `12,50` became $1,250.00 and 12.78×, marked Far above. `1,2,3` became $123.
- **Why it matters:** one slip, or a decimal comma, makes an ordinary charge look like an outlier and offers a letter about it. The results do show the misread amount, so a careful person could catch it.
- **Suggested fix:** accept commas only as thousands separators (`1,250` or `1,250.00`) and otherwise show the existing "Enter the amount charged, e.g. 250.00." error.
- **Where:** `ManualEntry.jsx:10-15`.
- **Checked by:** reproducing it at both sizes. `1,250.00` still works.

## 5. A bill with more than 50 lines can't get a letter

- **Page:** Analyze, both sizes.
- **What's wrong:** reading a bill has no line limit, but the letter request sends every line and the proxy refuses more than 50. The person sees "Request must include between 1 and 50 line items." The attempt also uses one of their 5 letters an hour, because the limit is counted first.
- **Why it matters:** long hospital bills are where a letter is most useful, and the person can't fix this or tell what it means.
- **Suggested fix:** send only the lines the letter can use (checked, and 2× or more). If more than 50 remain, say so before they press the button.
- **Where:** `Analyzer.jsx:265`, `lib/proxy.js:61-72`, `api/generate-letter.js:19` and `:26`, `backend.py` `extract_line_items`.
- **Checked by:** the real extractor returned 51 lines from a 51-line text, the real proxy function refused 51, and the page sent all 51 when only one qualified.

## 6. The letter form keeps the last bill's details

- **Page:** Analyze, both sizes.
- **What's wrong:** fill in the letter form, then analyze a different bill. The name, provider, account number and statement date are still there.
- **Why it matters:** someone checking bills for two relatives could put the wrong person's name or account number in a letter, and send it to Anthropic. The fields are visible first, so this is a trap rather than a hidden leak.
- **Suggested fix:** clear the four fields when a new bill's results arrive. Keep them when redrafting for the same bill.
- **Where:** `Analyzer.jsx:98`, and `clearResults` at `Analyzer.jsx:152`, which clears everything else.
- **Checked by:** reproducing it at both sizes.

## 7. The privacy policy leaves out typed-in codes

- **Page:** Privacy, both sizes.
- **What's wrong:** it says everything collected comes from "the file you choose to upload, plus anything you type into the letter form". Codes, amounts and units typed in by hand are also sent to our server, with no file and no letter.
- **Why it matters:** the page itself says billing codes can show what procedures someone had. A person who types codes in to avoid uploading isn't told what happens to them, and the policy is meant to list every source.
- **Suggested fix:** add typed-in codes, amounts and units to "What we collect" and to the Vercel and Modal entries, then update the "Last updated" date.
- **Where:** `Privacy.jsx:42` and `:54`, `content.js:22` and `:27`, `Analyzer.jsx` `handleLookup`.
- **Checked by:** comparing the page with the code that sends the request.

## 8. "Not in the CMS data" isn't always the reason for Unverified

- **Page:** Analyze results and FAQ, both sizes.
- **What's wrong:** the note says "Not in the CMS data, so not checked". Some codes are in the data, but only with a rate for the doctor's interpretation, so we rightly don't compare them. They get the same note.
- **Why it matters:** it's a small untruth on a site that sells accuracy, and it could make someone think their provider used a code that doesn't exist. Few codes are affected: the loader's notes count 117 interpretation-only codes, and some of those use a lab rate instead.
- **Suggested fix:** "We don't have a Medicare rate we can fairly compare this with, so it isn't checked or in the letter." Use the same reason in the label list and the FAQ.
- **Where:** `ResultsTable.jsx:108` and `:118`, `content.js:131` and `:163`, `backend.py:390-413`.
- **Checked by:** running the real lookup on a placeholder interpretation-only row, which came back as not found.

## 9. "Highest vs. reference" is blank when every charge is below Medicare

- **Page:** Analyze results, both sizes.
- **What's wrong:** 99213 at $50 shows "-" in the summary, while the line below shows 0.51×.
- **Why it matters:** good news looks like missing information. It's minor and probably rare.
- **Suggested fix:** take the highest multiple from all checked lines whose units are settled, not only those above Medicare.
- **Where:** `Analyzer.jsx:113-125`.
- **Checked by:** reproducing it at both sizes.
