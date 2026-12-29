// The letter is written by a language model, so it can leave a charge out or change an amount. This
// compares its text with the lines that were sent. Only what must be there is checked: each line's
// code and charged amount. A wrong warning is worse than none, so any usual way of writing them counts.

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const MAX_NAMED = 5;

// No lookbehind: a browser without it would fail to load the page. 5 digits after a $ are an amount.
const hasCode = (letter, code) => new RegExp(`(?:^|[^\\d$])${code}(?!\\d)`).test(letter);

// $1,250.00 may be written with or without the $, the comma, or cents that are 0, but isn't part of
// $11,250.00 or $1,250.75. Every letter asks for a reply within 30 days, which isn't $30, and 50% isn't $50.
function hasAmount(letter, charged) {
  const [whole, cents] = charged.toFixed(2).split(".");
  const dollars = whole.replace(/\B(?=(\d{3})+$)/g, ",?");
  const decimals = cents.endsWith("0") ? `\\.${cents[0]}0?` : `\\.${cents}`;
  const end = "(?![.,]?\\d|%)";
  const start = "(?:^|[^\\d.,]|\\.\\.)"; // two dots are a leader line
  const written = [`(?:\\$|USD)\\s*${dollars}${decimals}${end}`, `${start}${dollars}${decimals}${end}`];
  if (cents === "00")
    written.push(
      `(?:\\$|USD)\\s*${dollars}${end}`,
      `${start}${dollars}${end}(?!\\)?[\\s-]?(?:calendar |business )?days?\\b)`,
    );
  return new RegExp(written.join("|"), "i").test(letter);
}

// The sent lines that aren't all in the letter, each marked with what isn't. Given an earlier answer
// instead, it looks only for what was missing then, so taking something out by hand is never questioned.
// That goes for a whole charge too: once its code or amount that was there is gone, the other isn't needed.
export function missingFromLetter(letter, lines) {
  return lines
    .filter(
      (li) =>
        (li.noCode !== false || hasCode(letter, li.code)) && (li.noAmount !== false || hasAmount(letter, li.charged)),
    )
    .map((li) => ({
      ...li,
      noCode: li.noCode !== false && !hasCode(letter, li.code),
      noAmount: li.noAmount !== false && !hasAmount(letter, li.charged),
    }))
    .filter((li) => li.noCode || li.noAmount);
}

// "$1,250.00 for code 99213 and code 70450 ($36.50)"; empty when nothing is missing.
export function missingText(missing) {
  const names = [
    ...new Set(
      missing.map(({ code, charged, noCode, noAmount }) => {
        if (!noCode) return `${USD.format(charged)} for code ${code}`;
        return noAmount ? `code ${code} (${USD.format(charged)})` : `code ${code}`;
      }),
    ),
  ];
  const named = names.length > MAX_NAMED ? [...names.slice(0, MAX_NAMED), `${names.length - MAX_NAMED} more`] : names;
  return named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}` : (named[0] ?? "");
}
