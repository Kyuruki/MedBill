import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ResultsTable from "../src/components/analyzer/ResultsTable.jsx";
import { codeKind } from "../src/content.js";

// The status bands are the product's whole verdict: < 2x Near, 2-5x Above, >= 5x Far
// above, and Unverified when the code is not in a CMS table (CLAUDE.md, "Framing").
const item = (code, multiple, found = true) => ({
  code,
  charged: 100,
  found_in_fee_schedule: found,
  medicare_rate: found ? 100 / multiple : null,
  overcharge_multiple: found ? multiple : null,
});

function statuses(lineItems) {
  const html = renderToStaticMarkup(
    <ResultsTable lineItems={lineItems} summary={{ totalCharged: 0, maxMultiple: 0, verifiedCount: 0, total: 0 }} />,
  );
  return [...html.matchAll(/<tr[^>]*>.*?<\/tr>/g)]
    .slice(1) // header row
    .map((row) => row[0].match(/(Far above reference|Above reference|Near reference|Unverified|Check units)/)[1]);
}

describe("ResultsTable status bands", () => {
  it.each([
    [1.0, "Near reference"],
    [1.99, "Near reference"],
    [2.0, "Above reference"],
    [4.99, "Above reference"],
    [5.0, "Far above reference"],
    [42, "Far above reference"],
  ])("%sx is %s", (multiple, label) => {
    expect(statuses([item("99213", multiple)])).toEqual([label]);
  });

  it("a code missing from both fee schedules is Unverified, never banded", () => {
    expect(statuses([item("99999", 9, false)])).toEqual(["Unverified"]);
  });

  it("an unverified row shows no rate or multiple", () => {
    const html = renderToStaticMarkup(
      <ResultsTable lineItems={[item("99999", 9, false)]} summary={{ totalCharged: 100, maxMultiple: 0, verifiedCount: 0, total: 1 }} />,
    );
    expect(html).not.toContain("×</span>");
    expect(html).toContain("0 / 1");
  });

  it("renders the empty state instead of a table when nothing was extracted", () => {
    const html = renderToStaticMarkup(<ResultsTable lineItems={[]} summary={{}} />);
    expect(html).toContain("read any lines with both a 5-digit code");
    expect(html).not.toContain("<table");
  });

  it("keeps lines in bill order, so they match the paper bill", () => {
    const rows = [item("11111", 1.2), item("99999", 9, false), item("22222", 8), item("33333", 3)];
    const html = renderToStaticMarkup(
      <ResultsTable lineItems={rows} summary={{ totalCharged: 0, maxMultiple: 0, verifiedCount: 0, total: 0 }} />,
    );
    const codes = [...html.matchAll(/<th scope="row"[^>]*>(\d{5})/g)].map((m) => m[1]);
    expect(codes).toEqual(["11111", "99999", "22222", "33333"]);
  });

  it("formats money with thousands separators", () => {
    const html = renderToStaticMarkup(
      <ResultsTable lineItems={[{ ...item("70450", 2), charged: 1450 }]} summary={{ totalCharged: 12345.6, maxMultiple: 0, verifiedCount: 1, total: 1 }} />,
    );
    expect(html).toContain("$1,450.00");
    expect(html).toContain("$12,345.60");
  });

  it("a line to be confirmed says whose figures are for 1 unit, wherever they are on the screen", () => {
    const html = renderToStaticMarkup(
      <ResultsTable lineItems={[{ ...item("85025", 11), units_hint: 3 }]} summary={{ totalCharged: 0, maxMultiple: 0, verifiedCount: 1, total: 1 }} onUnits={() => {}} />,
    );
    // Above the note on a phone, to its left in the table.
    expect(html).not.toMatch(/figures above/);
    expect(html.match(/This line&#x27;s figures are for 1 unit until you confirm\./g)).toHaveLength(2);
  });

  it("formats multiples with thousands separators, as the amounts are", () => {
    const html = renderToStaticMarkup(
      <ResultsTable lineItems={[item("70450", 12345.67)]} summary={{ totalCharged: 0, maxMultiple: 12345.67, verifiedCount: 1, total: 1 }} />,
    );
    expect(html.match(/12,345\.67×/g)).toHaveLength(3); // the summary and both layouts
    expect(html).not.toContain("12345.67");
  });

  it("Unverified is styled neutral, not with the amber 'above' colours", () => {
    const html = renderToStaticMarkup(
      <ResultsTable lineItems={[item("99999", 9, false)]} summary={{ totalCharged: 0, maxMultiple: 0, verifiedCount: 0, total: 1 }} />,
    );
    const badge = html.match(/<span class="([^"]*)"><span aria-hidden="true"[^>]*><\/span>Unverified/)[1];
    expect(badge).not.toContain("warn");
  });

  it("the empty state offers a retry only when given one", () => {
    const withRetry = renderToStaticMarkup(<ResultsTable lineItems={[]} summary={{}} onRetry={() => {}} />);
    expect(withRetry).toContain("Try another file");
    expect(renderToStaticMarkup(<ResultsTable lineItems={[]} summary={{}} />)).not.toContain("Try another file");
  });

  it("a multi-unit line shows its units and the reference for all of them", () => {
    const li = { code: "85025", charged: 90, units: 3, found_in_fee_schedule: true, medicare_rate: 7.77, overcharge_multiple: 3.86 };
    const html = renderToStaticMarkup(
      <ResultsTable lineItems={[li]} summary={{ totalCharged: 90, maxMultiple: 3.86, verifiedCount: 1, total: 1 }} />,
    );
    expect(html).toMatch(/Units<\/span><span>3<\/span>/);
    expect(html).toContain("$23.31");
    expect(html).toContain("3 × $7.77"); // how the reference was built
  });

  it("the empty state offers manual entry only when given a handler", () => {
    expect(renderToStaticMarkup(<ResultsTable lineItems={[]} summary={{}} onManual={() => {}} />)).toContain("Type the codes in instead");
    expect(renderToStaticMarkup(<ResultsTable lineItems={[]} summary={{}} />)).not.toContain("Type the codes in instead");
  });

  it("the legend only explains Check units when a line has it", () => {
    const summary = { totalCharged: 0, maxMultiple: 0, verifiedCount: 1, total: 1 };
    expect(renderToStaticMarkup(<ResultsTable lineItems={[item("99213", 3)]} summary={summary} />)).not.toContain("confirm them to see");
    expect(
      renderToStaticMarkup(<ResultsTable lineItems={[{ ...item("85025", 11), units_hint: 3 }]} summary={summary} />),
    ).toContain("confirm them to see");
  });

  it("shows the label legend with the 2x and 5x cutoffs", () => {
    const html = renderToStaticMarkup(
      <ResultsTable lineItems={[item("99213", 3)]} summary={{ totalCharged: 0, maxMultiple: 3, verifiedCount: 1, total: 1 }} />,
    );
    expect(html).toContain("What the labels mean");
    expect(html).toContain("under 2×");
    expect(html).not.toContain("2× to 5×");
    expect(html).toContain("2× to under 5×");
    expect(html).toContain("5× or more");
  });

  it("offers a Units box per line only when units can be edited", () => {
    const props = { lineItems: [item("99213", 3)], summary: { totalCharged: 0, maxMultiple: 3, verifiedCount: 1, total: 1 } };
    expect(renderToStaticMarkup(<ResultsTable {...props} onUnits={() => {}} />)).toContain('aria-label="Units for 99213"');
    expect(renderToStaticMarkup(<ResultsTable {...props} />)).not.toContain('aria-label="Units for 99213"');
  });

  it("a line with an unconfirmed quantity is 'Check units', not a verdict", () => {
    const li = { ...item("85025", 11.58), units_hint: 3 };
    const html = renderToStaticMarkup(
      <ResultsTable lineItems={[li]} summary={{ totalCharged: 0, maxMultiple: 0, verifiedCount: 1, total: 1 }} onUnits={() => {}} />,
    );
    expect(statuses([li])).toEqual(["Check units"]);
    expect(html).toContain("Use 3 units");
    expect(html).toContain("It&#x27;s 1 unit");
    // Confirmed: back to a normal band, no prompt.
    expect(statuses([{ ...li, units_confirmed: true }])).toEqual(["Far above reference"]);
  });

  it("hint buttons include the line's code in their accessible name for both unique and repeated codes", () => {
    const unique = renderToStaticMarkup(
      <ResultsTable
        lineItems={[{ ...item("85025", 11.58), units_hint: 3 }]}
        summary={{ totalCharged: 0, maxMultiple: 0, verifiedCount: 1, total: 1 }}
        onUnits={() => {}}
      />,
    );
    expect(unique.match(/aria-label="Use 3 units for 85025"/g)).toHaveLength(2);
    expect(unique.match(/aria-label="It&#x27;s 1 unit for 85025"/g)).toHaveLength(2);

    const repeated = renderToStaticMarkup(
      <ResultsTable
        lineItems={[
          { ...item("85025", 11.58), charged: 90, units_hint: 3 },
          { ...item("85025", 11.58), charged: 90, units_hint: 3 },
        ]}
        summary={{ totalCharged: 0, maxMultiple: 0, verifiedCount: 2, total: 2 }}
        onUnits={() => {}}
      />,
    );
    expect(repeated.match(/aria-label="Use 3 units for 85025 charged \$90\.00, line 1 of 2"/g)).toHaveLength(2);
    expect(repeated.match(/aria-label="It&#x27;s 1 unit for 85025 charged \$90\.00, line 2 of 2"/g)).toHaveLength(2);
  });

  it("an unverified line says it isn't checked or in the letter", () => {
    const html = renderToStaticMarkup(
      <ResultsTable lineItems={[item("99999", 9, false)]} summary={{ totalCharged: 0, maxMultiple: 0, verifiedCount: 0, total: 1 }} />,
    );
    expect(html).toContain("not checked and not in the letter");
    // Some Unverified codes are in the CMS data, with a rate we can't fairly compare.
    expect(html).not.toMatch(/not in the CMS data/i);
  });

  it("the highest multiple names its code", () => {
    const html = renderToStaticMarkup(
      <ResultsTable lineItems={[item("70450", 13.16)]} summary={{ totalCharged: 0, maxMultiple: 13.16, maxCode: "70450", verifiedCount: 1, total: 1 }} />,
    );
    expect(html).toContain("code 70450");
  });
});

describe("codeKind", () => {
  it("labels codes by range, edges included", () => {
    expect(codeKind("99213")).toBe("Office visit");
    expect(codeKind("99285")).toBe("Emergency room visit");
    expect(codeKind("80053")).toBe("Lab test");
    expect(codeKind("70450")).toBe("Imaging or radiology");
    expect(codeKind("36415")).toBe("Blood draw");
    expect(codeKind("36416")).toBe("Blood draw");
    expect(codeKind("36410")).toBe("Surgery or procedure");
    expect(codeKind("99152")).toBe("Medicine service (shots, tests, therapy)");
    expect(codeKind("10004")).toBe("Surgery or procedure");
    expect(codeKind("J1100")).toBe("Drug or injection");
  });
  it("shows the label under the code in both layouts", () => {
    const html = renderToStaticMarkup(
      <ResultsTable lineItems={[item("80053", 3)]} summary={{ totalCharged: 0, maxMultiple: 3, verifiedCount: 1, total: 1 }} />,
    );
    expect(html.match(/Lab test/g)).toHaveLength(2);
  });
  it("returns nothing it can't place", () => {
    expect(codeKind("12")).toBe("");
    expect(codeKind("Z9999")).toBe("");
    expect(codeKind("")).toBe("");
  });
});
