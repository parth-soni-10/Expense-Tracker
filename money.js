/* ============================================================
   Money arithmetic - one copy of it.

   Three questions every module that touches a euro figure has to answer, and
   they must not have three answers each:

     · what does this typed text mean?  parseAmount / parseSignedAmount - every
       amount box, the setup screen and the guards ask these.
     · what is this figure at cent precision?  roundMoney - the rounding idiom
       `Math.round(n * 100) / 100`, which used to be written out in app.js,
       storage.js and the sync function alike.
     · what is the most one figure can hold?  MAX_ENTRY_AMOUNT - the ceiling
       that was written out seven times before it had a name.

   The validator (storage.js), the sync endpoint (netlify/functions/sync.mjs)
   and the screens all import THIS file, so the client and the cloud agree on a
   rounding rule by construction, and a change to one is a change to all three.
   It touches no DOM and no storage, so the Worker can load it as safely as the
   browser does.

   These are re-exported from storage.js (MAX_ENTRY_AMOUNT especially), because
   the screens already import them from there.
   ============================================================ */

/** The most one entry can hold. Exported because the screens that build an
 *  entry have to know it too: an entry above this passes every check on the
 *  form and is then DROPPED at the next load, which is the one failure a user
 *  cannot see happening. */
export const MAX_ENTRY_AMOUNT = 1_000_000;

/** A euro figure at cent precision. A sum of cent amounts is a float
 *  (0.1 + 0.2 is 0.30000000000000004), so every figure that leaves a
 *  calculation goes through here - once, and the same way everywhere.
 *  NaN in, NaN out: a caller that has to refuse a bad figure checks for
 *  that itself. */
export function roundMoney(value) {
  return Math.round(value * 100) / 100;
}

/** What a typed amount means. Reads a euro sign, a space and both grouping
 *  conventions, and refuses anything that is not digits once those are gone.
 *  Returns NaN when the text is not an amount. */
export function parseAmount(raw) {
  if (raw == null) return NaN;
  let text = String(raw).trim().replace(/[€$£\s]/g, '');
  if (!text || !/^\d[\d.,]*$/.test(text)) return NaN;
  const comma = text.lastIndexOf(','), dot = text.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    const decimalIndex = Math.max(comma, dot);
    const integer = text.slice(0, decimalIndex).replace(/[.,]/g, '');
    const decimal = text.slice(decimalIndex + 1);
    text = `${integer}.${decimal}`;
  } else if (comma >= 0) {
    const parts = text.split(',');
    // Two or more separators with three digits after each are thousands, not a
    // decimal. "1,234,567" used to be read as 1234.567 and then rounded to
    // 1234.57 - a figure a thousand times too small, saved without a word.
    // A single "1,200" keeps its old reading (1200); "12,50" is a decimal comma.
    const grouped = parts.length > 2 && parts.slice(1).every(p => p.length === 3);
    if (grouped) text = parts.join('');
    else if (parts.length === 2 && parts[1].length === 3 && parts[0].length <= 3) text = parts.join('');
    else text = `${parts.slice(0, -1).join('')}.${parts.at(-1)}`;
  } else if (text.split('.').length - 1 > 1) {
    const parts = text.split('.');
    // Same rule for "1.234.567": every three-digit group after the first is
    // grouping, while "1.20" stays the decimal it always was.
    const grouped = parts.slice(1).every(p => p.length === 3);
    text = grouped ? parts.join('') : `${parts.slice(0, -1).join('')}.${parts.at(-1)}`;
  }
  if (!/^\d+(?:\.\d+)?$/.test(text)) return NaN;
  const v = Number(text);
  return Number.isFinite(v) ? roundMoney(v) : NaN;
}

/** parseAmount, but a balance can legitimately be negative (an overdrawn
 *  account). The money editor has a direction for that and so refuses a minus;
 *  the balance editor has no direction, so the sign is part of the figure. */
export function parseSignedAmount(raw) {
  const text = String(raw == null ? '' : raw).trim();
  const negative = text.startsWith('-') || text.startsWith('\u2212');
  const value = parseAmount(negative ? text.slice(1) : text);
  return Number.isFinite(value) ? (negative ? -value : value) : NaN;
}
