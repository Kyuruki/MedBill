import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FAQ, STEPS } from "../src/content.js";

// The text pages have to agree with each other and with what the results show.
const llms = readFileSync(new URL("../public/llms.txt", import.meta.url), "utf8").replace(/\s+/g, " ");
const answer = (q) => FAQ.find((item) => item.q === q).a;

describe("text pages", () => {
  it("give one figure for what private insurers pay: about 2 to 2.5× Medicare", () => {
    const texts = [...FAQ.map((item) => item.a), llms];
    for (const text of texts) expect(text).not.toMatch(/two to three/);
    expect(texts.filter((text) => /two to two and a half times/.test(text))).toHaveLength(3);
  });

  it("promise a Units box only on lines that have one", () => {
    const text = answer("What if a line covers more than one unit?");
    expect(text).not.toMatch(/every line of your results/);
    expect(text).toContain("every line we could check also has a Units box");
  });

  it("explain every label a line can have", () => {
    const text = answer("How should I read the multiple next to each line?");
    for (const label of ["Near reference", "Above reference", "Far above reference", "Unverified", "Check units"]) expect(text).toContain(label);
  });

  it("don't promise a multiple for lines that can't be checked", () => {
    expect(STEPS[3].body).not.toMatch(/^Every line shows/);
  });

  it("say that only 5-digit codes are read", () => {
    expect(STEPS[1].body).toContain("5-digit");
  });

  it("start questioning a charge at the same multiple as the results and the letter", () => {
    expect(llms).not.toMatch(/Only far outliers/);
    expect(llms).toContain("A charge at 2x or more is a reason to request an itemized justification");
  });

  it("give non-overlapping ranges for Above and Far above", () => {
    const texts = [STEPS[3].body, answer("How should I read the multiple next to each line?")];
    for (const text of texts) {
      expect(text).not.toContain("2× to 5×");
      expect(text).toContain("2× to under 5×");
      expect(text).toContain("5× or more");
    }
  });
});
