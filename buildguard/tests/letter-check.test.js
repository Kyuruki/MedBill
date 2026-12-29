import { describe, expect, it } from "vitest";
import { missingFromLetter, missingText } from "../src/letterCheck.js";

const line = (code, charged, units = 1) => ({ code, charged, units });
const missing = (letter, ...lines) => missingText(missingFromLetter(letter, lines));

describe("the finished letter against the lines that were sent", () => {
  it("says nothing when every code and amount is there", () => {
    const letter =
      "- CPT 99213: billed $1,250.00, Medicare reference rate $91.00, 13.74x.\n- CPT/HCPCS 85025: billed $90.50 for 3 units.";
    expect(missing(letter, line("99213", 1250), line("85025", 90.5, 3))).toBe("");
  });

  it.each([
    [1250, "$1,250.00"], [1250, "$1250.00"], [1250, "$1,250"], [1250, "$1250"], [1250, "$ 1,250.00"],
    [1250, "USD 1,250.00"], [1250, "1,250 dollars"], [1250, "($1,250)"], [1250, "$1,250."], [1250, "$1,250, which"],
    [1250.5, "$1,250.50"], [1250.5, "$1250.5"], [36.07, "$36.07"], [10_000_000, "$10,000,000"], [30, "$30.00"], [30, "$30 within 30 days"],
    [1250, "$1,250.00 - day surgery -"], [1250, "$1,250.00 day surgery"], [30, "$30 day clinic fee"], [30, "30.00 days after"],
    [1250, "USD 1,250 calendar day rate"], [1250, "........1,250.00"], [1250, "$1,250/day"],
  ])("%s may be written %s", (charged, written) => {
    expect(missing(`Code 99213 was billed at ${written} on my bill`, line("99213", charged))).toBe("");
    expect(missing(`Code 99213: ${written}`, line("99213", charged))).toBe("");
  });

  it.each([
    [1250, "$1,520.00"], [1250, "$1,250.75"], [1250, "$11,250.00"], [1250, "$1,250,000"], [1250, "$12500"], [1250, "$125.00"],
    [250, "$1,250.00"], [250, "$250.10"], [1250.5, "$1,250.00"], [1250.5, "$1,250.55"], [50, "$36.50"],
    [30, "a reply within 30 days"], [30, "a reply within thirty (30) days"], [30, "the 30-day limit"],
    [50, "$.50"], [50, "(.50)"], [50, "50% above"],
  ])("%s isn't in %s", (charged, written) => {
    expect(missing(`Code 99213: ${written}.`, line("99213", charged))).toMatch(/^\$[\d,]+\.\d\d for code 99213$/);
  });

  it.each(["CPT 99213:", "99213-25", "(99213)", "CPT99213", "70450,99213", "99213."])("finds the code in %s", (written) => {
    expect(missing(`${written} $250.00`, line("99213", 250))).toBe("");
  });

  it.each(["992130", "199213", "$99213", "99,213"])("doesn't take %s for the code", (written) => {
    expect(missing(`${written} $250.00`, line("99213", 250))).toBe("code 99213");
  });

  it("names a left-out charge by its code and amount, once each, and shortens a long list", () => {
    expect(missing("Dear Billing Office,", line("99213", 1250))).toBe("code 99213 ($1,250.00)");
    expect(missing("99213 $1", line("99213", 1250), line("70450", 36.5), line("70450", 36.5))).toBe(
      "$1,250.00 for code 99213 and code 70450 ($36.50)",
    );
    const many = Array.from({ length: 50 }, (_, i) => line(String(70001 + i), 5000 + i));
    expect(missing("", ...many)).toBe(
      "code 70001 ($5,000.00), code 70002 ($5,001.00), code 70003 ($5,002.00), code 70004 ($5,003.00), code 70005 ($5,004.00) and 45 more",
    );
  });

  it("the same code billed twice needs both amounts, but not the code twice", () => {
    const lines = [line("99213", 250), line("99213", 300)];
    expect(missing("99213 was billed at $250.00 and again at $300.00", ...lines)).toBe("");
    expect(missing("99213 was billed at $250.00", ...lines)).toBe("$300.00 for code 99213");
  });

  it("checking an edited letter only looks for what the draft lacked", () => {
    const draft = missingFromLetter("99213 $1,250.00, 70450", [line("99213", 1250), line("70450", 1450)]);
    expect(missingText(draft)).toBe("$1,450.00 for code 70450");
    expect(missingFromLetter("I took it all out.", draft)).toEqual([]); // that charge was the person's to remove
    expect(missingText(missingFromLetter("70450 $1,540", draft))).toBe("$1,450.00 for code 70450");
    const noCode = missingFromLetter("I was billed $1,250.00.", [line("99213", 1250)]);
    expect(missingText(noCode)).toBe("code 99213");
    expect(missingFromLetter("I took it all out.", noCode)).toEqual([]);
    const leftOut = missingFromLetter("99213 $1,250.00", [line("99213", 1250), line("70450", 1450)]);
    expect(missingText(missingFromLetter("99213 $1,250", leftOut))).toBe("code 70450 ($1,450.00)");
    expect(missingFromLetter("Now it says 1450.", draft)).toEqual([]);
  });
});
