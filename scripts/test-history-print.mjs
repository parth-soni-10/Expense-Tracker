#!/usr/bin/env node
/**
 * History print guard.
 *
 * A direct browser Ctrl+P on #history never runs the screen's Print button, so
 * it never got the old body.printing-history rules. The desktop History table
 * kept its 1310px grid and the printed page clipped the Method column (816px
 * Letter page edge, document scrollWidth 1351px).
 *
 * The fix:
 *  - app.js puts the current route on body[data-route], so print CSS works for
 *    Ctrl+P and for the Print button alike.
 *  - screen-history.js adds a screen-hidden heading (History, date frame,
 *    entry count) and builds a native print-only <table> outside #app from the
 *    rows the screen table just made. Being outside #app keeps screen text,
 *    roles and tests reading History once; it is display:none on screen.
 *  - @media print for body[data-route="history"] hides the on-screen timeline,
 *    calendar, title row, summary and footer, and shows the heading and the
 *    native table. The real thead repeats on each page; tr break-inside:avoid
 *    keeps rows together; fixed layout at 100% width fits the printed page.
 *
 * Other routes' print rules are untouched; these selectors are route-scoped.
 *
 * Run: node scripts/test-history-print.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const cssRules = css.replace(/\/\*[\s\S]*?\*\//g, '');
const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const hist = readFileSync(new URL('../screen-history.js', import.meta.url), 'utf8');

let pass = 0;
const fails = [];
function ok(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  fails.push(`${name}\n      expected ${e}\n      actual   ${a}`);
}
const okTrue = (name, value) => ok(name, !!value, true);
const count = (src, re) => (src.match(re) || []).length;

// ── The route key works for a direct Ctrl+P ─────────────────────────────────
{
  okTrue('app.js stamps the current route on body[data-route]', /document\.body\.setAttribute\('data-route', route\);/.test(app));
  okTrue('app.js clears a previous History print sheet before drawing the next screen',
    /document\.getElementById\('history-print-root'\)\?\.remove\(\);/.test(app));
  okTrue('History print CSS no longer depends on the Print button class', !/body\.printing-history/.test(cssRules));
  okTrue('the Print button still exists and calls window.print()', /classList\.add\('printing-history'\)/.test(hist) && /window\.print\(\)/.test(hist));
}

// ── Print-only heading: page title, date range, entry count ─────────────────
{
  okTrue('screen-history adds a hidden print heading with History', /class: 'history-print-head'[\s\S]{0,220}'History'/.test(hist));
  okTrue('the print heading carries the date frame and visible entry count',
    /const printFrame = inRange \?/.test(hist)
    && /monthLabel\(activeMonth\)/.test(hist)
    && /history-print-meta`?[\s\S]{0,160}visible\.length/.test(hist)
    && /visible\.length === 1 \? 'entry' : 'entries'/.test(hist));
  okTrue('the print heading is aria-hidden so screen readers read History once', /'history-print-head', 'aria-hidden': 'true'/.test(hist));
  okTrue('screen rules hide both print-only pieces', /\.history-print-head,\s*\.history-print-root\s*\{\s*display:\s*none;\s*\}/.test(cssRules));
  okTrue('the print heading shows for the History route', /body\[data-route="history"\] \.history-print-head\s*\{\s*display:\s*block !important;/.test(cssRules));
}

// ── Native print table built from the screen rows, outside #app ─────────────
{
  const fnStart = hist.indexOf('function syncHistoryPrintSheet(');
  const fnEnd = fnStart < 0 ? -1 : hist.indexOf('\n}\n', fnStart);
  const fn = fnStart < 0 || fnEnd < 0 ? '' : hist.slice(fnStart, fnEnd + 2);
  okTrue('syncHistoryPrintSheet is defined in screen-history.js', fn.startsWith('function syncHistoryPrintSheet(tableWrap) {'));
  okTrue('the History screen calls it with the table it just built', /syncHistoryPrintSheet\(tableWrap\);/.test(hist));
  okTrue('the print sheet lives outside #app on document.body', /document\.body\.appendChild\(host\)/.test(fn) && /id = 'history-print-root'/.test(fn) && /host\.setAttribute\('aria-hidden', 'true'\)/.test(fn));
  okTrue('the print table is a real table with thead, tbody, tr, th and td', /createElement\('table'\)/.test(fn)
    && /createElement\('thead'\)/.test(fn) && /createElement\('tbody'\)/.test(fn)
    && /createElement\('tr'\)/.test(fn) && /createElement\('th'\)/.test(fn) && /createElement\('td'\)/.test(fn));
  okTrue('the five print columns are Date, Description, Amount, After entry, Method',
    /'Date'/.test(fn) && /'Description'/.test(fn) && /'Amount'/.test(fn) && /'After entry'/.test(fn) && /'Method'/.test(fn));
  okTrue('print rows copy date, description, category, amount, balance and methods from the screen rows',
    /\['hp-date', 'Date'\]/.test(fn) && /\['hp-desc', 'Description'\]/.test(fn) && /\['hp-amount', 'Amount'\]/.test(fn)
    && /\['hp-balance', 'After entry'\]/.test(fn) && /\['hp-method', 'Method'\]/.test(fn)
    && /\.history-date/.test(fn) && /\.history-details/.test(fn) && /\.history-category/.test(fn)
    && /\.history-amount/.test(fn) && /\.history-balance/.test(fn) && /\.history-method-wrap/.test(fn)
    && /\.split-leg/.test(fn));
  okTrue('the print sheet only builds rows when the screen table has rows', /if \(!rows\.length\) return;/.test(fn));
}

// ── Print CSS: fits the page, repeats header, keeps rows whole ───────────────
{
  const printStart = cssRules.indexOf('@media print {');
  const print = printStart >= 0 ? cssRules.slice(printStart) : '';
  okTrue('History print hides the screen timeline, calendar, title row, summary and footer',
    /body\[data-route="history"\] \.page-title-row,\s*body\[data-route="history"\] \.cal-card,\s*body\[data-route="history"\] \.history-timeline,\s*body\[data-route="history"\] \.summary-row,\s*body\[data-route="history"\] #app > footer \{\s*display:\s*none !important;\s*\}/.test(print));
  okTrue('History print drops the shell bottom padding so the sheet follows the heading',
    /body\[data-route="history"\] main\.shell \{\s*padding-bottom:\s*0 !important;\s*\}/.test(print));
  okTrue('History print shows the hidden print table root', /body\[data-route="history"\] \.history-print-root\s*\{\s*display:\s*block !important;/.test(print));
  const sheet = print.match(/body\[data-route="history"\] \.history-print-sheet \{([\s\S]*?)\n  \}/);
  okTrue('the print sheet is a 100% fixed-layout table with no min-width or max-width escape', !!sheet
    && /display:\s*table !important;/.test(sheet[1])
    && /width:\s*100% !important;/.test(sheet[1])
    && /max-width:\s*100% !important;/.test(sheet[1])
    && /min-width:\s*0 !important;/.test(sheet[1])
    && /table-layout:\s*fixed;/.test(sheet[1])
    && /border-collapse:\s*collapse;/.test(sheet[1])
    && /border:\s*1px solid #ddd;/.test(sheet[1]));
  okTrue('the real thead is a repeating table-header-group', /body\[data-route="history"\] \.history-print-sheet thead\s*\{\s*display:\s*table-header-group !important;\s*\}/.test(print));
  okTrue('the tbody is a row group', /body\[data-route="history"\] \.history-print-sheet tbody\s*\{\s*display:\s*table-row-group !important;\s*\}/.test(print));
  okTrue('print rows stay whole across pages', /body\[data-route="history"\] \.history-print-sheet tr\s*\{[^}]*break-inside:\s*avoid;[^}]*page-break-inside:\s*avoid;/.test(print));
  okTrue('print cells wrap long text instead of overflowing the column',
    /body\[data-route="history"\] \.history-print-sheet th,\s*body\[data-route="history"\] \.history-print-sheet td \{[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;[^}]*word-break:\s*break-word;/.test(print));
  const widths = [15, 33, 17, 17, 18];
  for (const [i, w] of widths.entries()) {
    const cls = ['hp-date', 'hp-desc', 'hp-amount', 'hp-balance', 'hp-method'][i];
    okTrue(`print column .${cls} takes ${w}%`, new RegExp(`body\\[data-route="history"\\] \\.history-print-sheet \\.${cls} \\{[^}]*width: ${w}%;`).test(print));
  }
  okTrue('the column widths sum to 100%', widths.reduce((a, b) => a + b, 0) === 100, true);
  okTrue('the amount and balance columns align right', /\.history-print-sheet \.hp-amount \{[^}]*text-align:\s*right;/.test(print)
    && /\.history-print-sheet \.hp-balance \{[^}]*text-align:\s*right;/.test(print));
  okTrue('the sheet keeps the light hairline look (#ddd #bbb, black text)', /\.history-print-sheet th \{[^}]*border-bottom:\s*1px solid #bbb;[^}]*color:\s*#333;/.test(print)
    && /\.history-print-sheet \.hp-category \{[^}]*color:\s*#555;/.test(print));
  okTrue('print root padding follows the shell at narrow, tablet and desktop widths',
    /@media print and \(min-width: 760px\) \{\s*body\[data-route="history"\] \.history-print-root \{ padding: 0 40px; \}/.test(cssRules)
    && /@media print and \(min-width: 1024px\) \{\s*body\[data-route="history"\] \.history-print-root \{ padding: 0 (?:32px|var\(--space-7\)); \}/.test(cssRules)
    && /@media print and \(max-width: 639px\) \{[^}]*\.history-print-root \{ padding: 0 14px; \}/.test(cssRules)
    && /@media print and \(max-width: 479px\) \{[^}]*\.history-print-root \{ padding: 0 10px; \}/.test(cssRules));
  okTrue('narrow print gets a smaller cell padding, not a horizontal cut', /@media print and \(max-width: 639px\) \{[\s\S]*?\.history-print-sheet th,\s*body\[data-route="history"\] \.history-print-sheet td \{ padding: (?:4px|var\(--space-1\)) 5px; \}/.test(cssRules));
  const allSheetRules = count(cssRules, /\.history-print-sheet/g);
  const scopedSheetRules = count(cssRules, /body\[data-route="history"\] \.history-print-sheet/g);
  okTrue('every History print table rule is scoped to body[data-route="history"]', allSheetRules > 15 && allSheetRules === scopedSheetRules, true);
  okTrue('no new PDF control was added to History', !/\bPDF\b/.test(hist) && !/downloadPdf/i.test(hist));
  okTrue('the generic print chrome rules for other routes stay in place',
    /\.app-header,\s*\.bottom-tab-bar,\s*\.dash-sidebar,\s*\.tlc,\s*\.skip-link,\s*\.toast-host,\s*#splash,\s*\.menu-backdrop,\s*\.no-print,\s*\.dash-hero-glow \{ display: none !important; \}/.test(print)
    && /\.card \{ overflow: visible !important; \}/.test(print));
}

if (fails.length) {
  console.error(`\ntest-history-print: ${fails.length} failed, ${pass} passed\n`);
  for (const f of fails) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
console.log(`test-history-print: ${pass} passed.`);
