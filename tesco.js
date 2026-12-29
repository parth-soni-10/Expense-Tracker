/* ============================================================
   tesco.js - Tesco Pay: the shift records, the workbook import,
   quick entry and the #tesco screen.

   Recreates the Tesco Pay.xlsx model:
     * Shifts - date + start + end in, everything else derived:
       paid hours (graduated break deduction), Sunday = special
       rate (×1.5), Sunday→Saturday pay week, pay lands +11 days
       (the sheet's `L = Week Start Date + 11`, i.e. a Thursday).
     * Tax sim (the spreadsheet's "Potential Tax" LET formula):
       PAYE (20% to €846.15/wk, 40% above, −€76.93 credit),
       USC (0.5/2/3/8% bands), PRSI (4.35%; EXEMPT at €352/wk or less,
       with the €12 credit tapering away by €424),
       pension/Future Fund 1.5% of gross.
     * Payslips - the "Total tax paid" table: PAYE / USC / PRSI /
       Future Fund per pay week, negatives = Revenue refunds,
       per-component lifetime totals.

   A roster arrives by Quick entry, the shift form or the workbook
   import; there is no photo path here, and the app's only one is the
   deferred receipt reader (scripts/check-receipt-photo.mjs). The word-list parser that read a
   photographed grid was deleted with the reader it served: it had no
   caller left, and its rules are recorded in docs/PROGRESS.md batch 34.
   ============================================================ */

import { uid, downloadText, TESCO_MAX_SHIFTS, TESCO_MAX_PAYSLIPS } from './storage.js';
// One CSV field rule for the whole app: this file writes the workbook out and
// reads it back, and storage.js writes the entries export with the same rule -
// so it lives in csv.js rather than in two places free to disagree. The
// apostrophe guard in it is what stops a note being read as a formula.
import { csvCell, csvUnquote, csvDocument, csvRows, csvDate } from './csv.js';
import { shakeError } from './motion.js';

// ---------- the pay engine lives in tesco-pay.js ----------
// Rates, paid hours, the Sunday premium, the tax simulation and the week/month
// roll-ups are one module, and the app shell imports IT rather than this file -
// which is what lets #tesco (this file: the workbook importer, quick entry and
// the screen) be fetched on first visit instead of on
// boot.
import {
  TESCO_RATE_DEFAULTS, PAY_LAG_DAYS, tescoRatesFor, basePayOn, isPayLocked, PAY_LOCK_DAYS,
  r2, pad2, isoLocal, todayIso, isoPlusDays as isoAddDays, parseHM, fmtHM, isoToUtcMidnight, dateOk, MAX_SHIFT_HOURS,
  isOvernight, statedHours, statedRate, shiftPay, simulateTax,
  weekStartOf, payDateOf, weekNumberOf, payslipWeekNumberOf,
  nextWeekStart, buildPayWeeks, weekBankWrite, monthSummary, lifetimeTotals, payslipTotal,
  weekVsEstimate, rawHours, repeatDates, repeatShifts,
  HOLIDAY_ACCRUAL_PCT, HOLIDAY_DEFAULT, holidayBalance, holidayIncome,
} from './tesco-pay.js';


// ---------- CSV: the workbook's own table, round-trippable ----------
// Column for column the reference document's Data sheet (B..Q): one row per
// shift, newest first, and each week's figures on that week's first row - the
// Sunday row in the sheet, because the sheet's weeks run Sun → Sat.
// 'Rate' is this app's own column, not one of the reference sheet's: the
// reference sheet's Total is a stated pay, while a row with an hourly rate
// override has to carry that RATE or an export/import round trip would turn
// hours × rate into a stated pay and lose the rate. It is last so the sheet's
// own columns B..Q keep their order, and it is written only for a row that has
// a rate - an older file with no Rate column still imports exactly as it did,
// stated pay included.
const TESCO_CSV_HEADER = Object.freeze([
  'Date', 'Effective Date', 'Week', 'Day', 'Start Time', 'End Time', 'Hours',
  'Normal or Special', 'Total', 'Received?', 'Gross Income', 'Potential Tax',
  'Pension', 'Calculated Income', 'Final Bank Pay', 'Description', 'Rate',
  // This app's own column too: a manager shift carries its manager flag so an
  // export/import round trip keeps the manager pay on the row.
  'Manager',
]);
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// The sheet keeps its actual tax figures in a second table (the Summary's
// "Total tax paid" block), so the file carries one too: the shift table above,
// the tax table below it.
// These are the sheet's own columns for that table - the pay week's number and
// the row's total included, so every cell of the sheet's table is in the file.
// Final Bank Pay is this app's own extra column: a payslip can be the only
// record of a week (no shift row), and its typed net is money that must survive
// a round trip. The importer already reads the column by name, so files that
// keep it on the shift row instead still import exactly as before.
const TESCO_CSV_PAYSLIP_HEADER = Object.freeze(['Week Start Date', 'Pay Date', 'Week', 'PAYE', 'USC', 'PRSI', 'Future Fund', 'Total', 'Final Bank Pay']);

// csvCell()/csvUnquote()/csvDocument() - the field rule and the document
// assembler - live in csv.js, shared with storage.js's entries export.
//
// Two decimals, so Excel reads the column as numbers rather than text.
function csvNum(v) { return v == null || v === '' ? '' : r2(v).toFixed(2); }

export function tescoCsv(shifts, payslips, rates, weekNos) {
  const weeks = new Map(buildPayWeeks(shifts, payslips, rates).map(w => [w.weekStart, w]));
  // Which shift row carries a week's figures: the week's first row by date, so
  // the Sunday when one was worked and a plain week still exports its totals
  // instead of dropping them.
  // The row itself, not its date: two shifts can share one date, and comparing
  // dates wrote the week's figures on BOTH rows, so a spreadsheet summing those
  // columns counted the week twice.
  const carrier = new Map();
  for (const s of shifts) {
    const ws = weekStartOf(s.date);
    if (!carrier.has(ws) || s.date < carrier.get(ws).date) carrier.set(ws, s);
  }
  const rows = [TESCO_CSV_HEADER];
  for (const s of shifts.slice().sort((a, b) => b.date.localeCompare(a.date) || String(b.start).localeCompare(String(a.start)))) {
    const p = shiftPay(s, rates);
    // A manager row's own Total cell is its base pay: the Manager column beside
    // it carries the flag, and the importer adds manager pay per hour back on
    // top of that base. Writing the gross here would add manager pay twice on
    // a round trip. The week's Gross Income column still includes manager pay.
    const basePay = s.manager ? shiftPay({ ...s, manager: false }, rates) : p;
    const ws = weekStartOf(s.date);
    const w = weeks.get(ws);
    const row = [
      // The pay week's own number, from its start - the whole Sun → Sat block
      // shares one, the way the sheet's Week column groups a week.
      s.date, s.date, weekNumberOf(ws, weekNos), DAY_NAMES[isoToUtcMidnight(s.date).getUTCDay()],
      s.start, s.end, csvNum(p ? p.hours : ''), p && p.special ? 'Special' : 'Normal',
      csvNum(basePay ? basePay.gross : ''),
      // The app's record that the pay landed is the week's payslip.
      w && w.payslip ? 'Yes' : '',
    ];
    if (w && carrier.get(ws) === s) {
      const sim = simulateTax(w.gross, rates);
      row.push(csvNum(w.gross), csvNum(sim.tax), csvNum(sim.pension), csvNum(sim.net),
        // The sheet's Final Bank Pay is typed from a bank statement, so only a
        // figure that was actually recorded is written. Exporting a derived
        // gross − tax there would come back on the next import looking like a
        // figure the bank confirmed.
        w.bankPaid != null ? csvNum(w.bankPaid) : '');
    } else {
      row.push('', '', '', '', '');
    }
    row.push(s.note || '');
    // Only a row that carries a rate writes one: a stated pay is already the
    // Total above, and writing a derived rate beside it would be a second
    // answer to a question the row did not ask.
    const ownRate = statedRate(s.rate);
    row.push(ownRate == null ? '' : csvNum(ownRate));
    row.push(s.manager ? 'Yes' : '');
    rows.push(row);
  }
  const slips = (payslips || []).slice().sort((a, b) => weekStartOf(a.weekStart).localeCompare(weekStartOf(b.weekStart)));
  if (slips.length) {
    rows.push([], TESCO_CSV_PAYSLIP_HEADER);
    for (const p of slips) {
      // The date the sheet typed for this row, not the snapped Sunday: a second
      // pay run inside the same Sun → Sat week keeps its own date, the way the
      // sheet's tax table holds two rows for it. The engine still groups (and
      // derives the pay date) by the week's Sunday.
      const ws = weekStartOf(p.weekStart);
      const rowWeek = p.weekNo != null ? p.weekNo : weekNumberOf(ws, weekNos);
      rows.push([p.weekStart, payDateOf(ws), rowWeek, csvNum(p.paye), csvNum(p.usc), csvNum(p.prsi), csvNum(p.futureFund), csvNum(payslipTotal(p)), csvNum(p.bankPay)]);
    }
  }
  return csvDocument(rows);
}

// The row splitter and the date reader live in csv.js - the read side of the
// one field rule, shared with storage.js's entries import. Times still arrive
// as HH:MM(:SS) or as the bare day fraction Excel stores.
/** A numeric cell, or null when it holds no number at all (0 stays 0). */
function csvNumber(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (s === '') return null;
  // A sheet's cell can carry grouping and a decimal comma (1.234,56), an
  // English comma grouping (1,234.56) or a bare decimal comma (12,50). Reading
  // them by stripping every non-digit turned 1.234,56 into 1.23456 - a stated
  // pay a thousand times too small, rounded to cents without a warning.
  if (lastSeparator(s) >= 0) {
    const comma = s.lastIndexOf(','), dot = s.lastIndexOf('.');
    if (comma >= 0 && dot >= 0) {
      s = comma > dot ? s.replace(/\./g, '').replace(/,/g, '.') : s.replace(/,/g, '');
    } else if (comma >= 0) {
      const parts = s.split(',');
      s = parts.length > 1 && parts.slice(1).every(p => p.length === 3) ? parts.join('') : s.replace(',', '.');
    }
  }
  s = s.replace(/[^\d.-]/g, '');
  if (s === '' || !Number.isFinite(Number(s))) return null;
  return Number(s);
}
/** Index of the last digit-adjacent separator, or -1. Used only to decide
 *  whether the locale rules in csvNumber have anything to do. */
function lastSeparator(s) { return Math.max(s.lastIndexOf(','), s.lastIndexOf('.')); }

function csvTime(raw) {
  const s = String(raw == null ? '' : raw).trim();
  const m = /^(\d{1,2}):(\d{2})/.exec(s);
  if (m) return (+m[1] > 23 || +m[2] > 59) ? null : fmtHM(+m[1] * 60 + +m[2]);
  if (/^0?\.\d+$/.test(s)) {
    const mins = Math.round(Number(s) * 1440);
    return mins < 1440 ? fmtHM(mins) : null;
  }
  return null;
}

// Reads back anything this engine exports plus a plain Excel "Save as CSV" of
// the sheet. Columns are matched by header name, so reordering, extra columns
// and the sheet's empty leading column all work. Hours, gross, tax and pension
// are derived from the times and the rate card, never trusted from the file -
// but Final Bank Pay is: the sheet types it off a bank statement, and holiday
// pay, a refund or a correction are all reasons it disagrees with gross − tax,
// so it is carried through rather than recomputed away.
export function parseTescoCsv(text) {
  const rows = csvRows(String(text || ''));
  const norm = r => r.map(h => String(h).trim().toLowerCase());
  // Each table's header is found by name rather than assumed to be a given line,
  // so a title row, a blank line or the sheet's own empty column A changes
  // nothing - and the shift table may sit above a tax table.
  const findHead = want => rows.findIndex(r => { const h = norm(r); return want.every(n => h.includes(n)); });
  const at = (head, ...names) => names.reduce((hit, n) => (hit >= 0 ? hit : head.indexOf(n)), -1);

  const shiftHead = findHead(['date', 'start time', 'end time']);
  const slipHead = findHead(['week start date', 'paye']);
  if (shiftHead < 0 && slipHead < 0)
    return { shifts: [], payslips: [], weekNos: {}, skipped: 0, error: 'That file needs Date, Start Time and End Time columns.' };

  const shifts = [];
  const weekNos = {};
  // A week's net from the shift table's Final Bank Pay column, by week start.
  const weekBank = new Map();
  let skipped = 0;
  if (shiftHead >= 0) {
    const head = norm(rows[shiftHead]);
    const iDate = at(head, 'date', 'effective date'), iStart = at(head, 'start time'), iEnd = at(head, 'end time');
    const iSpecial = at(head, 'normal or special', 'type'), iNote = at(head, 'description', 'note');
    // The row's own hours and pay, kept on the row (see shiftPay): the sheet's
    // older rows were worked at rates that have since changed, and two rows book
    // a full week off with hours and no clock times.
    const iHours = at(head, 'hours');
    const iTotal = at(head, 'total');
    // The sheet's Final Bank Pay, read here and put on the week's payslip below
    // - the sheet keeps a week's net on that week's own shift row, and the tax
    // table has no column for it.
    const iBank = at(head, 'final bank pay', 'net paid');
    // The app's own hourly rate, from an export (see TESCO_CSV_HEADER). A file
    // without the column reads no rate, so its stated Total still decides the
    // pay, cent for cent - which is what keeps old exports importable.
    const iRate = at(head, 'rate', 'hourly rate');
    const iManager = at(head, 'manager', 'manager pay');
    // The file's own week number, so a sheet's hand-typed count comes across
    // with the shifts instead of being replaced by the ISO number.
    const iWeekNo = at(head, 'week');
    // Stop at the tax table so its rows are never read as shifts.
    const end = slipHead > shiftHead ? slipHead : rows.length;
    for (const r of rows.slice(shiftHead + 1, end)) {
      const date = csvDate(r[iDate]), start = csvTime(r[iStart]), end = csvTime(r[iEnd]);
      const stated = iHours < 0 ? null : csvNumber(r[iHours]);
      const paid = iTotal < 0 ? null : csvNumber(r[iTotal]);
      const banked = iBank < 0 ? null : csvNumber(r[iBank]);
      const ownRate = iRate < 0 ? null : statedRate(csvNumber(r[iRate]));
      if (!date || !dateOk(date)) { skipped++; continue; }
      // No times at all is only unusable when the row states no hours either -
      // a "full week off" row has no times but does have its hours, and dropping
      // it silently lost the row and the week's bank pay with it.
      if ((start == null || end == null) && stated == null) { skipped++; continue; }
      shifts.push({
        date, start, end,
        ...(stated == null ? {} : { hours: stated }),
        ...(paid == null ? {} : { gross: paid }),
        ...(ownRate == null ? {} : { rate: ownRate }),
        // The row's own net, which the week's figure is read off below. Kept on
        // the row as well: the sheet types it there, and a week whose figures sit
        // on a row with no payslip of its own would otherwise lose the figure.
        ...(banked == null ? {} : { bankPay: banked }),
        // "Special" and the sheet's "BH" for a bank holiday both mean the
        // premium rate; anything else (blank included) is a normal shift.
        special: /^(s|bh)/i.test(String(r[iSpecial] == null ? '' : r[iSpecial]).trim()),
        // The app's own manager flag from an export; a file without the column
        // reads no manager pay, so old exports import unchanged.
        ...(iManager >= 0 && /^(y|yes|true|1|mg|manager)$/i.test(String(r[iManager] == null ? '' : r[iManager]).trim()) ? { manager: true } : {}),
        note: iNote < 0 ? '' : csvUnquote(String(r[iNote] == null ? '' : r[iNote]).trim()).slice(0, 120),
      });
      const no = iWeekNo < 0 ? 0 : Math.trunc(Number(String(r[iWeekNo] == null ? '' : r[iWeekNo]).trim()));
      if (Number.isFinite(no) && no >= 1 && no <= 53) weekNos[weekStartOf(date)] = no;
      if (banked != null) weekBank.set(weekStartOf(date), banked);
    }
  }

  const payslips = [];
  if (slipHead >= 0) {
    const head = norm(rows[slipHead]);
    const iWeek = at(head, 'week start date', 'week start', 'date');
    const iPaye = at(head, 'paye'), iUsc = at(head, 'usc'), iPrsi = at(head, 'prsi'), iFund = at(head, 'future fund');
    const iBank = at(head, 'final bank pay', 'net paid');
    // The sheet's own Week count, kept per row. Deriving it from the date put a
    // different number on a couple of rows than the sheet shows, which is
    // exactly the kind of missing value this file is checked for.
    const iWeekNo = at(head, 'week');
    // One payslip per row, not per week: the sheet's tax table holds two rows
    // when a week had two pay runs (a correction, say), and folding them into
    // one lost a row from the file's own round trip. The engine still adds
    // them up for a week's total (buildPayWeeks).
    const seen = new Set();
    for (const r of rows.slice(slipHead + 1)) {
      const ws = csvDate(r[iWeek]);
      if (!ws || !dateOk(ws)) { skipped++; continue; }
      const cell = i => { const n = i < 0 ? null : csvNumber(r[i]); return n == null ? 0 : n; };
      // The row's own date, not the week's Sunday: the sheet's tax table holds
      // two rows for one week when it had two pay runs (a correction, say), and
      // snapping both to the Sunday merged them, losing a row's figures.
      // buildPayWeeks snaps it for grouping, so the week still adds up.
      const draft = { weekStart: ws, paye: cell(iPaye), usc: cell(iUsc), prsi: cell(iPrsi), futureFund: cell(iFund) };
      if (iWeekNo >= 0) {
        const no = csvNumber(r[iWeekNo]);
        if (no != null && no >= 1 && no <= 53) draft.weekNo = no;
      }
      // The net that reached the bank. A blank cell stays "not known" so the
      // week keeps falling back to gross − tax.
      if (iBank >= 0) {
        // The same locale rule as every other cell: 400,00 is €400.00. Stripping
        // the comma read it as €40000 - a net a hundred times too large.
        const n = csvNumber(r[iBank]);
        if (n != null) draft.bankPay = n;
      }
      // Re-importing the same file must not double a run, so an identical row
      // is skipped rather than appended.
      const key = JSON.stringify(draft);
      if (seen.has(key)) continue;
      seen.add(key);
      payslips.push(draft);
    }
    // A week's net lands on one of its payslips - the week's figure is the
    // week's, and buildPayWeeks adds a week's payslips up, so carrying it once
    // keeps that total right. A run that recorded its own net keeps its own.
    const carried = new Set();
    for (const p of payslips) {
      const ws = weekStartOf(p.weekStart);
      if (p.bankPay != null || carried.has(ws) || !weekBank.has(ws)) continue;
      p.bankPay = weekBank.get(ws);
      carried.add(ws);
    }
  }
  return { shifts, payslips, weekNos, skipped, error: null };
}

// ---------- import: a workbook (.xlsx), read as the sheet's own two tables ----------
// The reference document is a workbook, and until now the only way in was to save a
// CSV out of Excel if you prefer, and hand that over. SheetJS reads
// the file itself - and this is the whole of the new importer: the two sheets' cells
// are written back out as the very CSV text `parseTescoCsv` already reads, so every
// rule about headers, aliases, dates, times, hours and round-trips stays in one
// place, pinned by one harness, instead of a second importer free to disagree with
// the first.
//
// Dates are read as the SERIAL NUMBERS Excel stores, not as Date objects: `csvDate`
// does Excel's 1899-12-30 arithmetic in UTC (TZ-free), while SheetJS's date objects
// are built in local time and land on the day before in a negative-offset zone. A
// time cell needs no handling either - it is a fraction of a day, which `csvTime`
// already reads.
/** One sheet's rows - arrays of cells, as SheetJS hands them over - as CSV text. */
function sheetRowsToCsv(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return list.map(row => {
    const cells = Array.isArray(row) ? row : [row];
    return cells.map(cell => csvCell(cell instanceof Date ? cell.toISOString().slice(0, 10) : cell)).join(',');
  }).join('\n');
}
/** Does this sheet hold the shift table? Judged by the same three header names the
 *  shift parser looks for, so the sheet this picks is the sheet that will be read. */
function sheetHasShiftHeader(rows) {
  return (Array.isArray(rows) ? rows : []).slice(0, 10).some(row => {
    const h = (Array.isArray(row) ? row : []).map(c => String(c == null ? '' : c).trim().toLowerCase());
    return h.includes('date') && h.includes('start time') && h.includes('end time');
  });
}
/**
 * A workbook's sheets as one CSV document: the shift table first, then whatever else
 * the file holds (the tax table), a blank line between them.
 *
 * The order is the point. `parseTescoCsv` reads each table by finding its header, and
 * it stops the shift table at the tax table's header - so a workbook that keeps the
 * tax table above the shifts (any order Excel was happy to save) would hide every
 * shift behind it. Putting the shift sheet first is done here rather than by asking
 * the user to reorder their sheets.
 */
function workbookToCsv(sheets) {
  const list = (Array.isArray(sheets) ? sheets : [])
    .filter(s => s && Array.isArray(s.rows) && s.rows.length);
  if (!list.length) return '';
  const shiftSheet = list.find(s => sheetHasShiftHeader(s.rows));
  const ordered = shiftSheet ? [shiftSheet, ...list.filter(s => s !== shiftSheet)] : list;
  return ordered.map(s => sheetRowsToCsv(s.rows)).join('\n\n');
}

// ---------- import: what a parsed row becomes once it is stored ----------
// Shared by the CSV import and the tab's own add path, so the two can never
// drift and the rules are testable. Both keep a row's own hours and pay (see
// shiftPay), and neither drops a row that has no clock times - the sheet books
// a week off that way, and dropping it also lost the week's bank pay.
export function storedShift(s, id, at, rates) {
  if (!dateOk(s.date)) return null;
  const start = parseHM(s.start), end = parseHM(s.end);
  const hours = statedHours(s.hours);
  if ((start == null || end == null) && hours == null) return null;
  // A row with clock times is one shift, so more than a day's hours is a bad
  // row - refused here rather than stored and paid as 30 hours.
  if (start != null && end != null && hours != null && hours > MAX_SHIFT_HOURS) return null;
  const money = v => (v == null || !Number.isFinite(Number(v)) ? null : r2(v));
  const gross = money(s.gross), bankPay = money(s.bankPay), rate = statedRate(s.rate);
  // Stamp the base pay in force on the shift's date when the row is saved. The
  // row then keeps that rate whatever later edits the rate list gets - even
  // before the two-week lock (see tesco-pay.js basePayOn / lockDueShifts).
  const stampedRate = rates ? basePayOn(s.date, rates) : 0;
  return {
    id, date: s.date,
    start: start == null ? '' : fmtHM(start),
    end: end == null ? '' : fmtHM(end),
    ...(hours == null ? {} : { hours }),
    ...(gross == null ? {} : { gross }),
    ...(rate == null ? {} : { rate }),
    ...(bankPay == null ? {} : { bankPay }),
    ...(rates && stampedRate > 0 ? { baseRate: r2(stampedRate) } : {}),
    note: String(s.note || '').slice(0, 120),
    special: !!s.special,
    ...(s.manager ? { manager: true } : {}),
    createdAt: at,
  };
}

// ---------- the Week off card's row ----------
/**
 * A booked week off: what the card asks for - any date in the week, and the hours
 * of pay - turned into the row that gets stored.
 *
 * The row is dated on the week's own Sunday rather than on the day that was
 * picked. A pay week runs Sunday → Saturday (WEEK_START_DOW), so the Sunday is the
 * date that says which week this is, and the week card reads a row's date back as
 * its weekday: "Sun 27 Sep · week off 7h". The shape is the sheet's own week-off
 * rows and what the quick entry writes for `week off 7h` - hours, no clock times,
 * the same note - so a week off added here exports, imports and merges exactly
 * like one that arrived in a file.
 *
 * Hours are `statedHours`' bounds (up to 168) with zero excluded: a week off worth
 * nothing is a mistyped week off. Returns `{ ok: true, shift }` or
 * `{ ok: false, field, error }`, the shape applyShiftEdit answers in, so the card
 * can name the field it is complaining about and the harness can pin every rule
 * without a DOM.
 */
function weekOffShift(date, hours) {
  const raw = String(date == null ? '' : date).trim();
  if (!dateOk(raw)) return { ok: false, field: 'date', error: 'Pick a date in the week you were off.' };
  const n = statedHours(String(hours == null ? '' : hours).trim());
  if (n == null || !(n > 0)) {
    return { ok: false, field: 'hours', error: 'Hours of pay should be more than 0 and up to 168.' };
  }
  return { ok: true, shift: { date: weekStartOf(raw), start: '', end: '', hours: n, note: 'week off', special: false } };
}

// ---------- weekly repeat rules ----------
// One rule, checked the same way applyShiftEdit checks a row. Returns
// `{ ok: true, rule }` or `{ ok: false, field, error }`. Pure so the harness can
// pin every rule without a DOM. Days are 0=Sun..6=Sat (weekStartOf's order).
export function applyRepeatRule(fields, at = new Date().toISOString()) {
  const f = fields && typeof fields === 'object' ? fields : {};
  const weekdays = [...new Set((Array.isArray(f.weekdays) ? f.weekdays : []).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort((a, b) => a - b);
  if (!weekdays.length) return { ok: false, field: 'weekdays', error: 'Pick at least one weekday.' };
  const start = parseHM(f.start), end = parseHM(f.end);
  if (start == null) return { ok: false, field: 'start', error: 'Start time should read like 08:00.' };
  if (end == null) return { ok: false, field: 'end', error: 'End time should read like 16:00.' };
  const from = String(f.from ?? '').trim(), until = String(f.until ?? '').trim();
  if (!dateOk(from)) return { ok: false, field: 'from', error: 'Pick a start date.' };
  if (!dateOk(until)) return { ok: false, field: 'until', error: 'Pick an end date.' };
  if (until < from) return { ok: false, field: 'until', error: 'The end date must be on or after the start date.' };
  const span = Math.round((isoToUtcMidnight(until) - isoToUtcMidnight(from)) / 86400000);
  if (span > 366) return { ok: false, field: 'until', error: 'Keep the repeat to a year or less.' };
  const rule = {
    id: typeof f.id === 'string' && f.id ? f.id : `rr_${uid()}`,
    weekdays,
    start: fmtHM(start), end: fmtHM(end),
    note: String(f.note ?? '').slice(0, 120).trim(),
    manager: !!f.manager,
    from, until, createdAt: at,
  };
  if (!repeatDates(rule).length) return { ok: false, field: 'weekdays', error: 'No matching weekday in that date range.' };
  return { ok: true, rule };
}

// ---------- editing: what a hand edit may change on a stored shift ----------
// One shift's fields, validated by the same rules `storedShift` applies to a
// row arriving from a file - the two must agree, or a hand edit could write a
// row the importer would have refused. Returns `{ ok: true, shift }` or
// `{ ok: false, field, error }`, so the edit sheet can point at the field that
// is wrong and the harness can pin every rule without a DOM.
//
// `others` holds the rest of the tab's shifts as `date|start|end` keys, the same
// key `freshShifts` dedupes on: editing a row onto another row's day and times
// is refused for the same reason an import of it would be.
//
// The row keeps its id and createdAt. Sync unions shifts by id, so minting a new
// id here would resurrect the old row from the other device on the next merge.
export function applyShiftEdit(shift, fields, others = [], rates = null) {
  const base = shift && typeof shift === 'object' ? shift : {};
  const f = fields && typeof fields === 'object' ? fields : {};
  const pick = key => (key in f ? f[key] : base[key]);

  const date = String(pick('date') ?? '').trim();
  if (!dateOk(date)) return { ok: false, field: 'date', error: 'Enter the date as YYYY-MM-DD.' };

  const rawStart = String(pick('start') ?? '').trim();
  const rawEnd = String(pick('end') ?? '').trim();
  const start = rawStart ? parseHM(rawStart) : null;
  const end = rawEnd ? parseHM(rawEnd) : null;
  if (rawStart && start == null) return { ok: false, field: 'start', error: 'Start time should read like 08:00.' };
  if (rawEnd && end == null) return { ok: false, field: 'end', error: 'End time should read like 16:00.' };

  // Blank means "not stated", which is a real state: a booked week off has
  // hours and no clock times, and an imported row's hours are its own.
  const rawHours = pick('hours');
  const blankHours = rawHours === '' || rawHours == null;
  const hours = blankHours ? null : statedHours(rawHours);
  if (!blankHours && hours == null) return { ok: false, field: 'hours', error: 'Hours should be a number between 0 and 168.' };

  const hasTimes = start != null && end != null;
  if (!hasTimes && hours == null) {
    return { ok: false, field: start == null ? 'start' : 'end', error: 'Add both clock times, or state the hours for a week off.' };
  }
  // 08:00 → 08:00 is a 24-hour shift; more than that cannot be one shift. A
  // week off has no clock times and keeps its own bound (up to 168).
  if (hasTimes && hours != null && hours > MAX_SHIFT_HOURS) {
    return { ok: false, field: 'hours', error: `A shift with clock times cannot be longer than ${MAX_SHIFT_HOURS} hours.` };
  }

  // The sheet's own pay wins over hours × rate (see shiftPay), which is how its
  // older rates survive an import. This field asks for an hourly RATE instead -
  // pay is hours × rate - and a typed rate replaces a stated pay outright.
  //
  // A row saved with the old PAY override, and every imported row whose Total
  // column is a stated pay, carries `gross`. That figure is kept exactly as it
  // is: gross ÷ hours does not always round back to the same gross (€100.00 over
  // 7.5 h is €13.33/h, which pays €99.98), and a cent of drift on a shift that
  // has already been paid is a wrong number rather than rounding. So a field the
  // caller does not mention is UNTOUCHED and keeps the stored pay, while a field
  // that arrives blank was cleared by the user and takes the old pay with it.
  const rawRate = pick('rate');
  const blankRate = rawRate === '' || rawRate == null;
  const rate = blankRate ? null : statedRate(rawRate);
  if (!blankRate && rate == null) {
    return { ok: false, field: 'rate', error: 'Rate override should be an hourly rate in euros, €0 or more, or blank to use the normal rate.' };
  }

  const next = {
    ...base,
    // The sync merge ranks a row by this stamp. Without it an edited shift tied
    // with the older copy on another device, which could then win the merge and
    // push the edit away - a paid figure reverting to a stale one.
    updatedAt: new Date().toISOString(),
    date,
    start: start == null ? '' : fmtHM(start),
    end: end == null ? '' : fmtHM(end),
    note: String(pick('note') ?? '').slice(0, 120).trim(),
    special: !!pick('special'),
  };
  // Manager pay is a per-shift flag: present only when ticked, so an untouched
  // row keeps whatever it had and a cleared box removes the key.
  if (pick('manager')) next.manager = true; else delete next.manager;
  // Blanking a field has to remove the key, not just omit it from the spread:
  // an inherited `hours` would keep out-ranking the clock times in shiftPay.
  if (hours == null) delete next.hours; else next.hours = hours;
  // A rate replaces a stated pay outright; a cleared rate takes the old pay with
  // it, so the row falls back to the card rate. An untouched field is the only
  // case that keeps a legacy pay total.
  if (rate == null) {
    delete next.rate;
    if ('rate' in f) delete next.gross;
  } else {
    next.rate = rate;
    delete next.gross;
  }
  // The stamped base pay follows a date change: a shift moved to another day
  // takes the rate in force on that day when the caller handed the rates in.
  if (date !== base.date) {
    const moved = rates ? basePayOn(date, rates) : 0;
    if (moved > 0) next.baseRate = r2(moved);
    else delete next.baseRate;
  }
  // A frozen shift keeps its pay snapshot through base-pay and rule changes.
  // An explicit edit to one of the fields that sets its pay IS the user
  // changing the shift, so the snapshot is re-taken from the row's own stamped
  // rate - never from a later rate-list change.
  if (base.lockedGross != null && Number.isFinite(Number(base.lockedGross))) {
    const payKeys = ['date', 'start', 'end', 'hours', 'special', 'manager', 'rate', 'gross'];
    const changed = payKeys.some(k => JSON.stringify(next[k]) !== JSON.stringify(base[k]));
    if (changed) {
      const temp = { ...next };
      delete temp.lockedGross;
      const pay = shiftPay(temp, rates || {});
      if (pay) {
        next.lockedGross = r2(pay.gross);
        if (!next.lockedAt) next.lockedAt = base.lockedAt;
      }
    }
  }

  const key = `${next.date}|${next.start}|${next.end}`;
  if (others.includes(key)) return { ok: false, field: 'date', error: 'Another shift on that day already covers the same times.' };
  return { ok: true, shift: next };
}

// ---------- correcting a frozen shift's pay on purpose ----------
// A locked shift (past the two-week cutoff) is safe from base-pay and rule
// changes, but the user can still fix one. This is the Edit pay action's pure
// half: change the shift's hourly RATE or its total AMOUNT, with an optional
// note, and write the result as the shift's own pay snapshot. The settings
// rate list is never touched, so the base-pay history stays intact. The caller
// confirms old -> new and commits it as one undoable step.
export function applyShiftPayEdit(shift, fields, rates) {
  const base = shift && typeof shift === 'object' ? shift : {};
  const f = fields && typeof fields === 'object' ? fields : {};
  const pay = shiftPay(base, rates || {});
  if (!pay || !(pay.hours > 0)) return { ok: false, field: 'amount', error: 'This shift has no paid hours to price.' };
  const oldGross = r2(pay.gross);
  const rawRate = f.rate == null ? '' : String(f.rate).trim();
  const rawAmount = f.amount == null ? '' : String(f.amount).trim();
  let newGross;
  if (rawRate !== '') {
    const rate = statedRate(rawRate);
    if (rate == null) return { ok: false, field: 'rate', error: 'Enter an hourly rate of €0 or more.' };
    const temp = { ...base, rate, lockedGross: undefined };
    delete temp.gross;
    const repriced = shiftPay(temp, rates || {});
    if (!repriced) return { ok: false, field: 'rate', error: 'That rate could not be priced.' };
    newGross = r2(repriced.gross);
  } else {
    if (rawAmount === '') return { ok: false, field: 'amount', error: 'Enter the new pay amount.' };
    const amount = Number(rawAmount);
    if (!Number.isFinite(amount) || amount < 0 || amount > 100000) {
      return { ok: false, field: 'amount', error: 'Enter a pay amount of €0 or more.' };
    }
    newGross = r2(amount);
  }
  const next = { ...base, lockedGross: newGross, updatedAt: new Date().toISOString() };
  if ('note' in f) {
    const note = String(f.note == null ? '' : f.note).trim().slice(0, 120);
    if (note) next.payNote = note; else delete next.payNote;
  }
  // Make sure the row carries a stamped base rate; the settings list is never
  // changed by a correction.
  if (statedRate(base.baseRate) == null) {
    const stamped = basePayOn(base.date, rates || {});
    if (stamped > 0) next.baseRate = r2(stamped);
  }
  return { ok: true, shift: next, oldGross, newGross };
}

// The row's own date and week number, not the snapped Sunday: the sheet's tax
// table holds two rows for a week that had two pay runs, and keying by the week
// merged them. buildPayWeeks snaps the date for grouping, so the week still adds
// up - while the export writes back the date the sheet actually holds.
function storedPayslip(p, id, at) {
  const no = Math.trunc(Number(p.weekNo));
  const bank = p.bankPay == null || !Number.isFinite(Number(p.bankPay)) ? null : r2(p.bankPay);
  return {
    id, weekStart: p.weekStart,
    paye: +p.paye || 0, usc: +p.usc || 0, prsi: +p.prsi || 0, futureFund: +p.futureFund || 0,
    ...(no >= 1 && no <= 53 ? { weekNo: no } : {}),
    ...(bank == null ? {} : { bankPay: bank }),
    createdAt: at,
  };
}

/** A payslip row's identity for import dedupe. The week's date alone is not the
 *  row: a Sun→Sat week can hold two pay runs (a correction, a second line), and
 *  keying by the date silently dropped the second one and its tax. The figures
 *  make the row, so re-importing the same file still adds nothing. */
export function payslipKey(p) {
  return [p.weekStart, p.weekNo == null ? '' : p.weekNo, p.paye, p.usc, p.prsi, p.futureFund, p.bankPay == null ? '' : p.bankPay].join('|');
}

/** Payslips a batch would add, keyed by payslipKey. Module scope so the rule is
 *  testable without the screen: `seen` is the caller's set, so one set spans a
 *  whole import. */
export function freshSlips(list, seen, at = new Date().toISOString()) {
  const out = [];
  for (const p of list) {
    const draft = storedPayslip(p, uid(), at);
    if (!draft || !dateOk(draft.weekStart)) continue;
    const key = payslipKey(draft);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(draft);
  }
  return out;
}

// ---------- quick entry: a shift typed as a sentence ----------
// The Tesco tab's quick entry: one shift per line, written the way the shift is
// remembered rather than the way a form wants it - "mon 8-4 stock take",
// "yesterday 12:30-20:15", "fri 20:00-01:00", "week off 7h". Pure text → rows,
// so the harness can pin the grammar the way it pins the spreadsheet's
// arithmetic, and the card can show exactly what it is about to add.
//
// Two decisions carry the grammar, and both are about not guessing:
//
//   1. A full date is taken out of the line first, then the time range. "13-09"
//      is indistinguishable from a shift running 13:00 → 09:00, so a dashed
//      date must carry its year ("13-09-2026") and a partial date is written
//      with slashes or dots ("13/09"). Paying a day at the wrong time is worse
//      than asking for a clearer line, so an unclear one is asked about.
//   2. A range with no am/pm is read as a 12-hour clock when that lands the end
//      after the start ("8-4" is 08:00 → 16:00) and as an overnight shift when
//      it cannot ("20-1" is 20:00 → 01:00). One unambiguous half of the day
//      ("8am-4", "4-9pm") teaches the other half which half it means.
const WEEKDAY_INDEX = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const MONTH_INDEX = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// One end of a time range: 8, 08:30, 8.30, 0800, 1630, noon, midnight, 4pm.
// Longest numeric form first: '1630' must read as 16:30 rather than as the hour
// 16 followed by a stray '30' left behind in the note.
const TIME_ATOM = "(\\d{3,4}|\\d{1,2}(?:[:.]\\d{2})?|noon|midday|midnight)\\s*(a\\.?m\\.?|p\\.?m\\.?)?";
const TIME_RANGE_RE = new RegExp(`${TIME_ATOM}\\s*(?:-|–|-|to|until|till)\\s*${TIME_ATOM}`, 'gi');
const HOURS_RE = /\b(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:h|hr|hrs|hours)\b/i;
// A row's own hourly rate: "sun 7h @14.50", "mon 8-4 @ 13". The @ is the one
// sign no other part of the grammar uses, so a rate can never be mistaken for
// hours or a time - and a line with an @ and no number is asked about rather
// than stored with the typo left in the note.
const RATE_RE = /(?:^|\s)@\s*(\d{1,6}(?:[.,]\d{1,2})?)/;
const SPECIAL_RE = /\b(special|bh|bank\s*holiday|double\s*time|time\s*and\s*a\s*half)\b/i;
// Manager marker: "MG" or "manager" anywhere in the line marks that shift as a
// manager shift. It is lifted out of the note, so it never reads as a note word.
const MANAGER_RE = /\b(mg|manager)\b/i;
const WEEKDAY_RE = /\b(last|next)?\s*(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues|tue|weds|wed|thurs|thur|thu|fri|sat)\b/i;
const NAMED_DAY_RE = /\b(today|tonight|yesterday|yday)\b/i;
const SPELLED_DAY_FIRST = /\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\b/i;
const SPELLED_MONTH_FIRST = /\b([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?\b/i;
const SHORT_DATE_RE = /\b(\d{1,2})[/.]\s?(\d{1,2})\b/;

function isoFromParts(year, month, day) {
  if (!(year >= 2000 && year <= 2100) || !(month >= 1 && month <= 12) || !(day >= 1 && day <= 31)) return null;
  const iso = `${year}-${pad2(month)}-${pad2(day)}`;
  return dateOk(iso) ? iso : null;
}

// Day-first is the sheet's own order, so it is the default; a part over 12 can
// only be the day, which settles the other way round without being asked.
function dayMonth(first, second) {
  return first > 12 || second > 12 ? { day: Math.max(first, second), month: Math.min(first, second) }
    : { day: first, month: second };
}

/** A date that names its own year, so nothing about it can be read as a time
 *  range: the ISO form, and any three-part form whose last part is four digits.
 *  Taken out of the line before the range is looked for. */
function readDatedYear(text, today) {
  const iso = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (iso) return { matched: iso[0], iso: isoFromParts(+iso[1], +iso[2], +iso[3]), token: iso[0] };
  const full = /(\d{1,2})[./-](\d{1,2})[./-](\d{4})/.exec(text);
  if (full) {
    const { day, month } = dayMonth(+full[1], +full[2]);
    return { matched: full[0], iso: isoFromParts(+full[3], month, day), token: full[0] };
  }
  return null;
}

/** The date a line names, with the text that named it (so it can be taken out
 *  of the line) and the token to report when something date-shaped is not a
 *  date. Called once the time range has been lifted out, which is what makes a
 *  dashed partial date ("13-09") safe to read here. */
function readShiftDate(text, today) {
  const year = /\b(20\d{2})\b/.exec(text);
  const dated = readDatedYear(text, today);
  if (dated) return dated;
  const dashed = /(\d{1,2})[.-](\d{1,2})[.-](\d{2,4})/.exec(text);
  if (dashed) {
    const { day, month } = dayMonth(+dashed[1], +dashed[2]);
    const yy = +dashed[3];
    return { matched: dashed[0], iso: isoFromParts(yy < 100 ? 2000 + yy : yy, month, day), token: dashed[0] };
  }

  // If a short or spelled date parses to a day more than a week in the past,
  // the user almost certainly meant next year (e.g. "01/01" typed in December).
  const todayDate = isoToUtcMidnight(today);
  const adjustYear = (y, month, day) => {
    const candidate = new Date(Date.UTC(y, month - 1, day));
    const diffDays = Math.floor((todayDate - candidate) / 86400000);
    if (diffDays > 7) return y + 1; // more than a week ago → next year
    return y;
  };

  const slash = SHORT_DATE_RE.exec(text);
  if (slash) {
    const { day, month } = dayMonth(+slash[1], +slash[2]);
    const baseYear = year ? +year[1] : todayDate.getUTCFullYear();
    const y = adjustYear(baseYear, month, day);
    return { matched: slash[0], iso: isoFromParts(y, month, day), token: slash[0] };
  }
  const named = NAMED_DAY_RE.exec(text);
  if (named) {
    const word = named[1].toLowerCase();
    return { matched: named[0], iso: isoAddDays(today, word === 'yesterday' || word === 'yday' ? -1 : 0) };
  }
  for (const [pattern, monthAt] of [[SPELLED_DAY_FIRST, 2], [SPELLED_MONTH_FIRST, 1]]) {
    const m = pattern.exec(text);
    if (!m) continue;
    const month = MONTH_INDEX[m[monthAt].slice(0, 3).toLowerCase()];
    if (!month) continue;
    const day = +(monthAt === 2 ? m[1] : m[2]);
    const baseYear = year ? +year[1] : todayDate.getUTCFullYear();
    const y = adjustYear(baseYear, month, day);
    return { matched: m[0], iso: isoFromParts(y, month, day), token: m[0] };
  }
  const weekday = WEEKDAY_RE.exec(text);
  if (weekday) {
    const target = WEEKDAY_INDEX[weekday[2].slice(0, 3).toLowerCase()];
    const from = todayDate.getUTCDay();
    const relative = (weekday[1] || '').toLowerCase();
    // A weekday on its own is the one just gone (or today); "last" skips today,
    // "next" reaches forwards.
    if (relative === 'next') return { matched: weekday[0], iso: isoAddDays(today, ((target - from + 7) % 7) || 7) };
    let back = (from - target + 7) % 7;
    if (relative === 'last' && back === 0) back = 7;
    return { matched: weekday[0], iso: isoAddDays(today, -back) };
  }
  return null;
}

/** Minutes past midnight for one end of a range, or null when it is not a time. */
function clockMinutes(token, meridiem) {
  if (!token) return null;
  const word = token.toLowerCase();
  if (word === 'noon' || word === 'midday') return 12 * 60;
  if (word === 'midnight') return 0;
  let hour, minute = 0;
  if (/^\d{3,4}$/.test(token)) { hour = +token.slice(0, -2); minute = +token.slice(-2); }
  else {
    const m = /^(\d{1,2})(?:[:.](\d{2}))?$/.exec(token);
    if (!m) return null;
    hour = +m[1];
    minute = m[2] ? +m[2] : 0;
  }
  if (minute > 59 || hour > 23) return null;
  const half = (meridiem || '').replace(/\./g, '').toLowerCase();
  if (half === 'pm' && hour < 12) hour += 12;
  if (half === 'am' && hour === 12) hour = 0;
  return hour * 60 + minute;
}

/** A whole range in minutes past midnight, reading it the way it was written. */
function shiftRange(a, am, b, bm) {
  let start = clockMinutes(a, am);
  let end = clockMinutes(b, bm);
  if (start == null || end == null) return null;
  const otherHalf = half => (half === 'pm' ? 'am' : 'pm');
  const halfOf = raw => (raw || '').replace(/\./g, '').toLowerCase();
  if (am && !bm) {
    // The end follows the start's half of the day when that reads forwards, and
    // the other half when it does not ("8am-4" is a morning start, an afternoon
    // end). Both halves stated are taken as written: "8pm-4am" is overnight.
    const same = clockMinutes(b, halfOf(am));
    const other = clockMinutes(b, otherHalf(halfOf(am)));
    if (same != null && same > start) end = same;
    else if (other != null && other > start) end = other;
  } else if (bm && !am) {
    const same = clockMinutes(a, halfOf(bm));
    const other = clockMinutes(a, otherHalf(halfOf(bm)));
    if (same != null && same < end) start = same;
    else if (other != null && other < end) start = other;
  } else if (!am && !bm) {
    // No half of the day stated anywhere: "8-4" can only be a daytime shift,
    // while "20-1" can only be the overnight one it looks like.
    const hour = /^(\d{1,2})/.exec(b);
    if (end <= start && start <= 12 * 60 && hour && +hour[1] <= 12) end += 12 * 60;
  }
  return { start, end };
}

/**
 * Read one shift per line. Returns the rows that are ready to store and, for
 * every line that is not, why - a bad line never costs the good ones beside it.
 */
export function parseShiftText(text, today) {
  const day = dateOk(today) ? today : todayIso();
  const shifts = [];
  const problems = [];
  String(text || '').split(/\r?\n|;/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const fail = error => problems.push({ line: index + 1, text: line, error });
    let rest = ` ${line} `;
    const take = matched => { rest = rest.replace(matched, ' '); };

    // A date that carries its year first, so the range scan below cannot read
    // part of it as a shift ("8.30-16.30" is a range; a date is not).
    let date = readDatedYear(rest, day);
    if (date) {
      if (!date.iso) { fail(`"${date.token}" is not a date`); return; }
      take(date.matched);
    }

    // The rate is lifted out before the date shapes are read, because "@14.50"
    // is otherwise a perfectly good day-first date (14/50) and the line would
    // be refused as "14.50 is not a date" rather than priced. An @ that is not
    // followed by a number is left in the note: "mon 8-4 @tesco" is a shift
    // with a note, not a mistyped rate.
    const rateText = RATE_RE.exec(rest);
    let rate = null;
    if (rateText) {
      rate = statedRate(rateText[1].replace(',', '.'));
      if (rate == null) { fail(`"${rateText[0].trim()}" is not an hourly rate`); return; }
      take(rateText[0]);
    }

    // Every range-looking token, so two of them ("13-09 8-4") are reported
    // rather than one silently winning.
    const ranges = [...rest.matchAll(TIME_RANGE_RE)];
    if (ranges.length > 1) {
      fail('two sets of times on one line - write one shift per line (a dashed date needs its year: 13/09)');
      return;
    }
    let start = null, end = null;
    if (ranges.length === 1) {
      const [whole, a, am, b, bm] = ranges[0];
      const pair = shiftRange(a, am, b, bm);
      if (!pair) { fail(`"${whole.trim()}" is not a pair of times`); return; }
      ({ start, end } = pair);
      take(whole);
    }

    // The rest of the date shapes - now that no time range is left to confuse
    // them, a partial dashed date is readable here too.
    if (!date) {
      date = readShiftDate(rest, day);
      if (date) {
        if (date.token && !date.iso) { fail(`"${date.token}" is not a date`); return; }
        take(date.matched);
      }
    }

    const hoursText = HOURS_RE.exec(rest);
    let hours = null;
    if (hoursText) {
      hours = r2(parseFloat(hoursText[1].replace(',', '.')));
      if (!(hours > 0) || hours > 24) { fail(`"${hoursText[0]}" is not a number of hours`); return; }
      take(hoursText[0]);
    }
    if (start == null && hours == null) {
      fail("no times - try 'mon 8-4', or state the hours for a week off ('mon 7h')");
      return;
    }
    if (start != null && hours != null) {
      fail('both times and hours - keep one of them');
      return;
    }

    const specialMatch = SPECIAL_RE.exec(rest);
    if (specialMatch) take(specialMatch[0]);
    const managerMatch = MANAGER_RE.exec(rest);
    if (managerMatch) take(managerMatch[0]);
    const note = rest.replace(/[\s,;·|]+/g, ' ').replace(/^[\s–:-]+|[\s–:-]+$/g, '').slice(0, 120);
    shifts.push({
      date: date ? date.iso : day,
      start: start == null ? '' : fmtHM(start),
      end: end == null ? '' : fmtHM(end),
      ...(hours == null ? {} : { hours }),
      ...(rate == null ? {} : { rate }),
      special: !!specialMatch,
      ...(managerMatch ? { manager: true } : {}),
      note,
    });
  });
  return { shifts, problems };
}

/**
 * One line of quick entry's preview: what the row will be, in the units the
 * week card will show it in. `pay` is shiftPay's answer for `shift` (or null),
 * `money` the app's currency formatter. Module scope and string-only so the
 * harness can pin it - the card used to branch on whether the shift priced at
 * all, which sent a stated-hours row (a booked week off) down the clock-times
 * branch and printed an empty range: "Thu 24 Sep · – +1 · 7h".
 */
function shiftPreviewLine(shift, pay, money) {
  const bits = [`${weekdayShort(shift.date)} ${prettyDate(shift.date)}`];
  if (shift.start && shift.end) {
    const over = isOvernight(parseHM(shift.start), parseHM(shift.end)) ? ' +1' : '';
    bits.push(`${shift.start}–${shift.end}${over}`);
    if (pay) bits.push(`${pay.hours}h`);
  } else {
    bits.push(`${pay ? pay.hours : shift.hours}h stated, no clock times`);
  }
  if (pay) bits.push(`${pay.special ? 'special' : 'normal'} ${money(pay.rate)}/h, ${money(pay.gross)}`);
  if (shift.manager) bits.push(pay && pay.manager ? `manager +${money(pay.managerPay)}/h` : 'manager');
  // The note is part of the row that gets written, so it belongs in the
  // preview - otherwise the only unverified part of the row is the one the
  // user typed in their own words.
  if (shift.note) bits.push(shift.note);
  return bits.join(', ');
}


// Open/closed state of the "Pay rules & tax rates" panel. Module scope, not
// screen scope: render() re-invokes screenTesco(), so a local would reset and
// the panel would snap shut on the debounced repaint after every edit - and
// because an input inside a closed <details> can't take focus, that silently
// dropped the caret too.
let ratesPanelOpen = false;
// Which lists are unfolded. Same reason again: render() re-invokes screenTesco(),
// so a flag declared in there would reset the instant it was toggled - the
// "show all" button would repaint straight back to the collapsed state.
let showAllWeeks = false;
let showAllSlips = false;

// ================= foldable cards =================
// The Tesco tab is several cards in one scroll, and the ones a user is not
// working in - the manual form, the week-off card, the tax table, the
// importer - were all paying for that scroll every visit. Each becomes a
// disclosure whose title is its own control: no chevron-only affordance, no
// nested interactive elements, and the choice is remembered between visits.
//
// The reading and writing of that choice are HANDED IN: this module keeps its
// hands off browser storage entirely (a photo must never be near a persistence
// path, and scripts/check-receipt-photo.mjs pins that this file writes none),
// so app.js owns the little key and this file only says what it wants kept.

/** Fold a card behind its own title. Everything after `.tesco-card-title` moves
 *  into a body the button controls; the card's own layout is untouched, so a
 *  folded card is just its heading. When the title sits in a header row with an
 *  action beside it (the payslip card's Add button), everything after the ROW is
 *  folded instead - reparenting the title's siblings would hide the action and
 *  leave the content it belongs to outside the disclosure. Returns the card for
 *  chaining. */
function foldCard(card, id, defaultOpen = false, foldGet = null, foldSet = null) {
  const title = card.querySelector('.tesco-card-title');
  if (!title) return card;
  const titleRow = title.parentElement;
  const headerRow = titleRow && titleRow !== card && titleRow.parentElement === card ? titleRow : null;
  const body = document.createElement('div');
  body.className = 'tesco-card-body';
  body.id = `tesco-fold-${id}`;
  let node = (headerRow || title).nextSibling;
  while (node) {
    const next = node.nextSibling;
    body.appendChild(node);          // reparent, never re-render: the card's
    node = next;                     // handlers and inputs survive the move
  }
  card.appendChild(body);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tesco-fold-btn';
  btn.setAttribute('aria-controls', body.id);
  while (title.firstChild) btn.appendChild(title.firstChild);
  title.appendChild(btn);
  let open = defaultOpen;
  try { if (typeof foldGet === 'function') open = !!foldGet(id, defaultOpen); } catch { open = defaultOpen; }
  const paint = () => {
    body.style.display = open ? '' : 'none';
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  btn.addEventListener('click', () => {
    open = !open;
    try { if (typeof foldSet === 'function') foldSet(id, open); } catch { /* storage unavailable */ }
    paint();
  });
  paint();
  return card;
}

export function screenTesco(ctx) {
  const { $, iconSpan, toast, persist, render, trackAction, swalConfirm, fmt, stackModal, isTopModal, loadVendor } = ctx;
  const state = () => ctx.getState();
  // Fold state lives in app.js's storage (see foldCard above).
  const fold = (card, id, open = false) => foldCard(card, id, open, ctx.foldGet, ctx.foldSet);
  const t = state().tesco || { shifts: [], payslips: [] };
  const rates = tescoRatesFor(state().settings);
  const now = new Date();
  // Debounced repaint for the payslip fields, at screen scope because the row
  // builder is a sibling of the card builder, not a child. A keystroke updates
  // its own row instantly (refreshTotal) and everything derived from the figures
  // follows on a short timer - repainting per character would rebuild the tab
  // under the caret.
  //
  // The card itself is only rebuilt once the caret has LEFT it. Focus survives a
  // repaint (app.js restores it by aria-label, which is why those labels carry
  // the payslip id) but the caret does not: a number input has no selection API -
  // selectionStart is null on type=number - so the replacement field comes back
  // with its value selected and the next digit overwrites the figure just typed.
  // While a field in the card holds the caret, then, the timer refreshes only the
  // text around it (refreshDerived), and the full render follows as soon as the
  // caret moves on.
  let payslipRenderTimer = null;
  let payslipPaintPending = false;

  // Text-only refreshers for the displays derived from the payslip figures - the
  // week cards, the tax footer, the month stats. Each writes into nodes holding
  // no inputs, so refreshing can never disturb the field being typed into.
  const derivedRefreshers = [];
  function refreshDerived() {
    for (const refresh of derivedRefreshers) {
      try { refresh(); } catch { /* cosmetic only - never break a keystroke for it */ }
    }
  }
  function payslipFieldFocused() {
    const active = document.activeElement;
    return !!(active && active.closest && active.closest('.tesco-payslips-card'));
  }
  function schedulePayslipRender() {
    payslipPaintPending = true;
    clearTimeout(payslipRenderTimer);
    payslipRenderTimer = setTimeout(repaintAfterPayslipEdit, 450);
  }
  function repaintAfterPayslipEdit() {
    payslipRenderTimer = null;
    if (!payslipPaintPending) return;
    if (payslipFieldFocused()) {
      refreshDerived();
      // Keep watching: the figures stay live while the caret is in the card, and
      // the first tick after it leaves does the full repaint.
      payslipRenderTimer = setTimeout(repaintAfterPayslipEdit, 450);
      return;
    }
    payslipPaintPending = false;
    // A payslip figure typed into the card is a recording too, and it has no
    // commit behind it (these fields settle on a timer so a caret survives - see
    // the note above), so the ledger follows here instead, as its own action and
    // only when the figure actually moved. Nothing at all happens while the week
    // holds no recorded pay: the week card's estimate is not money the ledger may
    // write down (tescoPayLedgerWrites sees no entry for it in receivedByPayDate).
    const ledger = ctx.recordTescoPayToLedger ? ctx.recordTescoPayToLedger() : null;
    if (ledger) trackAction(ledger.undo, 'Tesco pay to Balances');
    persist();
    render();
    if (ledger) toast(ledger.note, ledger.undo, 'Undo');
  }
  function shifts() { return t.shifts || []; }
  function payslips() { return t.payslips || []; }
  // Read live, not from the captured `t`: a week number typed on one card must
  // show on every other card of that week without a stale copy winning.
  function weekNos() { return ctx.getState().settings.tescoWeekNos || {}; }

  const screen = $('section', { class: 'page-section tesco-section', 'aria-label': 'Tesco Pay' });
  screen.appendChild($('div', { class: 'page-title-row' }, $('h1', { class: 'page-title' }, 'Tesco Pay')));

  // ----- header stats (with month navigator KPI) -----
  // Built as live nodes and re-filled by paintStats(): a payslip figure typed
  // further down moves the selected month's received total.
  const statHours = $('div', { class: 'tesco-stat-value' });
  const statAnticipated = $('div', { class: 'tesco-stat-value' });
  const statReceived = $('div', { class: 'tesco-stat-value tesco-stat-kpi' });
  const lifetimeLine = $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:10px;' });

  // Month navigator state - defaults to current month
  let selectedMonth = { year: now.getFullYear(), monthIdx: now.getMonth() };
  const monthLabelEl = $('span', { class: 'tesco-month-label', style: 'font-weight:600;font-size:var(--text-sm);' });
  const navLeft = $('button', { type: 'button', class: 'btn btn-ghost tesco-month-nav', 'aria-label': 'Previous month', style: 'padding:2px var(--space-2);font-size:var(--text-md);', onClick: () => changeMonth(-1) }, '←');
  const navRight = $('button', { type: 'button', class: 'btn btn-ghost tesco-month-nav', 'aria-label': 'Next month', style: 'padding:2px var(--space-2);font-size:var(--text-md);', onClick: () => changeMonth(1) }, '→');
  // Mode indicator (Current/History) - updated by paintStats
  const statsModeEl = $('span', { class: 'muted', style: 'font-size:var(--text-xs);' });

  function monthKeyStr(y, m) { return `${y}-${String(m + 1).padStart(2, '0')}`; }
  function monthLabelStr(y, m) { return new Date(Date.UTC(y, m, 1)).toLocaleString('en-IE', { month: 'long', year: 'numeric', timeZone: 'UTC' }); }

  function changeMonth(delta) {
    const d = new Date(Date.UTC(selectedMonth.year, selectedMonth.monthIdx + delta, 1));
    selectedMonth = { year: d.getUTCFullYear(), monthIdx: d.getUTCMonth() };
    paintStats();
    // Also refresh the week cards if they show month-specific data
    if (typeof refreshWeekCards === 'function') refreshWeekCards();
  }

  function paintStats() {
    const today = isoLocal(now);
    const month = monthSummary(shifts(), payslips(), rates, selectedMonth.year, selectedMonth.monthIdx, today);
    const life = lifetimeTotals(shifts(), payslips(), rates, today);
    statHours.textContent = `${month.hours}h`;
    statAnticipated.textContent = fmt(month.anticipated);
    statReceived.textContent = fmt(month.received);
    monthLabelEl.textContent = monthLabelStr(selectedMonth.year, selectedMonth.monthIdx);
    // Disable next button if we're at current month or future
    const currentKey = monthKeyStr(now.getFullYear(), now.getMonth());
    const selectedKey = monthKeyStr(selectedMonth.year, selectedMonth.monthIdx);
    navRight.disabled = selectedKey >= currentKey;
    navLeft.disabled = false; // can always go back
    statsModeEl.textContent = selectedKey >= currentKey ? 'Current' : 'History';
    lifetimeLine.textContent = `Lifetime: ${life.hours}h, ${fmt(life.anticipated)} anticipated, ${fmt(life.received)} received`;
  }
  paintStats();
  derivedRefreshers.push(paintStats);

  const statsCard = $('div', { class: 'card tesco-stats' },
    $('div', { class: 'tesco-stats-header', style: 'display:flex;align-items:center;justify-content:space-between;margin-bottom:var(--space-2);' },
      $('div', { style: 'display:flex;align-items:center;gap:var(--space-3);' },
        navLeft,
        monthLabelEl,
        navRight,
      ),
      statsModeEl,
    ),
    $('div', { class: 'tesco-stats-grid' },
      statCell('Hours', statHours),
      statCell('Anticipated (est. net)', statAnticipated),
      statCell('Received', statReceived),
    ),
    lifetimeLine,
  );
  screen.appendChild(statsCard);
  function statCell(label, value) {
    return $('div', { class: 'tesco-stat' },
      $('div', { style: 'font-size:var(--text-xs);color:var(--muted);text-transform:none;letter-spacing:0;' }, label),
      value,
    );
  }

  // ----- holiday hours -----
  // 8% of each pay week's hours, posted on the Thursday that week is paid. All
  // of the arithmetic is holidayBalance's (tesco-pay.js, harness-pinned); this
  // card is the reading of it plus the one figure only the user knows - the
  // balance Tesco showed them, on a day they read it. The week already inside
  // that figure is never counted again, which is why a balance set on a Thursday
  // starts accruing from the NEXT one.
  screen.appendChild(buildHolidayCard());

  function buildHolidayCard() {
    const holiday = () => ({ ...HOLIDAY_DEFAULT, ...(ctx.getState().settings.tescoHoliday || {}) });
    // Two decimals, because a holiday balance is read against a payslip - "2.4h"
    // leaves the reader to decide whether that is 2.40 or 2.04.
    const hoursText = (v) => `${r2(Number(v) || 0).toFixed(2)}h`;
    const valueEl = $('div', { class: 'display-num countup', 'data-countup-key': 'tesco-holiday-hours', style: 'font-size:var(--text-2xl);line-height:1.1;margin-top:2px;' });
    const incomeValueEl = $('div', { class: 'display-num countup', 'data-countup-key': 'tesco-holiday-income', style: 'font-size:var(--text-2xl);line-height:1.1;margin-top:2px;' });
    const incomeNoteEl = $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;margin-top:var(--space-1);' });
    const incomeBtn = $('button', {
      type: 'button', class: 'btn-link', style: 'font-size:var(--text-xs);margin-top:var(--space-1);padding:0;',
      onClick: () => { if (typeof ctx.openSettings === 'function') ctx.openSettings(); },
    }, 'Set base pay');
    const sumEl = $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;margin-top:var(--space-1);' });
    const takenEl = $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' });
    const nextEl = $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;margin-top:6px;' });

    // The working, line by line - the opening figure, each Thursday's credit,
    // each week off and the typed figure, with the balance after each. Every
    // row comes from holidayBalance's own `ledger`: this card formats, it never
    // adds. A long history is folded away, and the fold is remembered per device
    // like the rest of this screen's folds (chrome, not document state).
    const ledgerBody = $('div', { id: 'tesco-holiday-ledger', class: 'tesco-ledger-body' });
    let ledgerOpen = null;
    try { if (typeof ctx.foldGet === 'function') ledgerOpen = ctx.foldGet('holiday-ledger', null); } catch { ledgerOpen = null; }
    const setLedgerOpen = (open, remember = true) => {
      ledgerOpen = open;
      ledgerBody.style.display = open ? '' : 'none';
      ledgerToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      const n = ledgerBody.querySelectorAll('.tesco-ledger-row').length;
      ledgerToggle.textContent = open
        ? 'Hide the holiday ledger'
        : `Show the holiday ledger (${n} movement${n === 1 ? '' : 's'})`;
      if (remember) {
        try { if (typeof ctx.foldSet === 'function') ctx.foldSet('holiday-ledger', open); } catch { /* storage unavailable */ }
      }
    };
    const ledgerToggle = $('button', {
      type: 'button', class: 'btn-link tesco-ledger-toggle',
      'aria-controls': ledgerBody.id, 'aria-expanded': 'true',
      onClick: () => setLedgerOpen(!ledgerOpen),
    }, 'Show the holiday ledger');
    // A typed taken figure has no day of its own: it is one adjustment, not a
    // movement on a date, so its row says so rather than borrowing today's. A
    // row from another year keeps the compact day and month (the column is 62px
    // on a 320px phone) and puts the year under it, where it cannot widen the
    // row past the card.
    const ledgerDate = (row) => {
      if (row.kind === 'typed') return ['Typed'];
      const date = `${weekdayShort(row.date)} ${prettyDate(row.date)}`;
      return row.date.slice(0, 4) === isoLocal(now).slice(0, 4)
        ? [date]
        : [date, $('span', { class: 'tesco-ledger-year' }, row.date.slice(0, 4))];
    };
    /* Every row carries its own pencil. The opening figure and the typed taken
       figure are scalars; a credit and a week off are derived, so editing one
       writes a per-row correction (settings.tescoHoliday.rowHours) instead of
       touching the shift that produced it. The label marks the row as edited so
       the arithmetic above it cannot be mistaken for the original 8% credit. */
    const ledgerRow = (row) => {
      const edited = row.edited ? ', edited' : '';
      const what = row.kind === 'opening' ? 'Opening balance, as Tesco showed it'
        : row.kind === 'credit' ? `${HOLIDAY_ACCRUAL_PCT}% of ${hoursText(row.workedHours)}, week of ${prettyDate(row.weekStart)}${edited}`
          : row.kind === 'weekOff' ? `Week off${edited}`
            : 'Taken, typed in';
      const delta = `${row.hours < 0 ? '\u2212' : '+'}${hoursText(Math.abs(row.hours))}`;
      return $('li', { class: `tesco-ledger-row is-${row.kind}` },
        $('span', { class: 'tesco-ledger-date' }, ...ledgerDate(row)),
        $('span', { class: 'tesco-ledger-what' }, what),
        $('span', { class: 'tesco-ledger-figure' },
          // The opening row IS the balance it opens with: printing it twice (as
          // a movement and as the running total) would read as two figures.
          row.kind === 'opening' ? null : $('span', { class: 'tesco-ledger-delta' }, delta),
          $('span', { class: 'tesco-ledger-balance' }, $('span', { class: 'sr-only' }, 'Balance '), hoursText(row.balance)),
        ),
        $('button', {
          type: 'button', class: 'icon-btn tesco-ledger-edit', title: 'Edit holiday hours',
          'aria-label': `Edit holiday hours: ${row.kind === 'opening' ? 'opening balance'
            : row.kind === 'credit' ? `credit for the week of ${prettyDate(row.weekStart)}`
              : row.kind === 'weekOff' ? `week off ${prettyDate(row.date)}`
                : 'typed taken'}`,
          onClick: () => openHoursEditor(row),
        }, iconSpan('pencil', 'sm')),
      );
    };
    function paintLedger(b) {
      ledgerBody.replaceChildren();
      const rows = b.configured ? b.ledger : [];
      if (!rows.length) {
        ledgerToggle.style.display = 'none';
        ledgerBody.style.display = 'none';
        return;
      }
      ledgerToggle.style.display = '';
      const list = $('ol', { class: 'tesco-ledger', 'aria-label': 'Holiday balance, movement by movement' },
        ...rows.map(ledgerRow),
      );
      ledgerBody.append(
        $('p', { class: 'muted tesco-ledger-caption' }, 'Oldest first. The last balance is the figure above.'),
        list);
      // Short histories are worth showing unasked; a year of Thursdays is not.
      if (ledgerOpen === null) setLedgerOpen(rows.length <= 8, false);
      else setLedgerOpen(ledgerOpen, false);
    }

    function paintHoliday() {
      const b = holidayBalance(shifts(), holiday(), rates, isoLocal(now));
      valueEl.textContent = b.configured ? hoursText(b.outstanding) : '-';
      // A negative is real - holiday taken ahead of what has been earned - and
      // it is the one state worth colouring, so it cannot be read as a typo.
      valueEl.style.color = b.configured && b.outstanding < 0 ? 'var(--negative)' : '';
      paintLedger(b);
      // Income KPI beside the hours: holiday hours x the user's own base pay,
      // with the currency from settings. No base pay means a prompt, never a
      // guessed number.
      const settings = ctx.getState().settings || {};
      const cur = typeof settings.currency === 'string' && settings.currency.trim() ? settings.currency.trim() : '€';
      // The base pay in force on the latest shift date that earned this holiday
      // (today when no shift is on file) - the one helper, never a scalar copy
      // of the setting.
      const shiftDates = shifts().map(s => s.date).filter(dateOk);
      const incomeDate = shiftDates.length ? shiftDates.reduce((a, b) => (b > a ? b : a)) : isoLocal(now);
      const pay = basePayOn(incomeDate, settings);
      if (!b.configured) {
        incomeValueEl.textContent = '-';
        incomeValueEl.style.color = '';
        incomeNoteEl.textContent = 'Set your holiday hours first.';
        incomeBtn.style.display = 'none';
      } else if (!pay) {
        incomeValueEl.textContent = 'Not set';
        incomeValueEl.style.color = '';
        incomeNoteEl.textContent = 'Set your base pay in Settings to see holiday income.';
        incomeBtn.style.display = '';
      } else {
        const income = holidayIncome(b.outstanding, pay);
        incomeValueEl.textContent = income == null ? '-' : `${income < 0 ? '\u2212' : ''}${cur}${Math.abs(income).toFixed(2)}`;
        incomeValueEl.style.color = b.outstanding < 0 ? 'var(--negative)' : '';
        incomeNoteEl.textContent = `${hoursText(b.outstanding)} \u00d7 ${cur}${pay.toFixed(2)}/hour`;
        incomeBtn.style.display = 'none';
      }
      if (!b.configured) {
        sumEl.textContent = `Set the hours Tesco shows today. From there this card adds ${HOLIDAY_ACCRUAL_PCT}% of each week's worked hours on the Thursday that week is paid, and takes off the holiday you use.`;
        takenEl.textContent = '';
        nextEl.textContent = '';
        return;
      }
      sumEl.textContent = `${hoursText(b.anchorHours)} on ${prettyDateLong(b.anchorDate)} + ${hoursText(b.accrued)} accrued − ${hoursText(b.taken)} taken`;
      takenEl.textContent = `Taken: ${hoursText(b.takenAutomatic)} from weeks off, ${hoursText(b.manualTaken)} typed below`;
      nextEl.textContent = !b.next ? ''
        : b.next.hours > 0
          ? `Next: ${HOLIDAY_ACCRUAL_PCT}% of ${b.next.hours}h for the week of ${prettyDate(b.next.weekStart)} - +${hoursText(b.next.credit)} on ${prettyDateLong(b.next.payDate)}`
          : `Next posting is ${prettyDateLong(b.next.payDate)} - no hours on file for the week of ${prettyDate(b.next.weekStart)} yet.`;
    }
    paintHoliday();
    derivedRefreshers.push(paintHoliday);

    // Committed as it is typed, never only when the field is left. The card IS
    // the reading of the balance, so a field showing 35.10 beside a card reading
    // 0.00h is the card contradicting the user - and that is exactly what a
    // `change`-only commit produced: the value was in the input, the figure above
    // it still said 0.00h, and nothing moved until the caret left the field.
    //
    // What is NOT done per keystroke is re-rendering the screen. The card repaints
    // itself from the value just written (no input is rebuilt, so the caret and
    // the "35.10" the user typed both stay), the rest of the screen has nothing
    // to recompute, and the write to storage is debounced - a four-digit figure
    // lands on disk as one document, not four.
    let persistTimer = 0;
    const stopPersistTimer = () => { if (persistTimer) { clearTimeout(persistTimer); persistTimer = 0; } };
    const put = (patch) => {
      ctx.getState().settings.tescoHoliday = { ...holiday(), ...patch };
      paintHoliday();
    };
    const writeLive = (patch) => {
      put(patch);
      stopPersistTimer();
      persistTimer = setTimeout(() => { persistTimer = 0; persist(); }, 300);
    };
    // Leaving the field commits the same figure again, this time to storage in the
    // same task: a balance typed and then abandoned must survive a reload.
    const write = (patch) => { stopPersistTimer(); put(patch); persist(); };

    // What a pencil opens: the hours behind one ledger row. The opening figure
    // and the typed taken figure are the card's own scalar settings. A credit
    // or a week off is derived from shifts, so a correction is stored against
    // that row's own key and leaves the shift's clock times alone.
    function openHoursEditor(row) {
      const current = holiday();
      const target = row.kind === 'opening'
        ? { key: 'anchorHours', label: 'Hours Tesco showed', note: prettyDateLong(row.date), value: current.anchorHours }
        : row.kind === 'typed'
          // `manualTaken` is holidayBalance's answer, not a key on the settings
          // object - reading it off `current` gave undefined, so this editor
          // opened blank and Save refused the figure the row already held.
          ? { key: 'taken', label: 'Hours taken (typed)', note: 'One adjustment, with no day of its own.', value: Math.abs(row.hours) }
          : row.kind === 'credit'
            ? { key: row.key, label: 'Hours credited', note: `${HOLIDAY_ACCRUAL_PCT}% of ${hoursText(row.workedHours)} for the week of ${prettyDate(row.weekStart)}`, value: row.hours, rowHours: true }
            : { key: row.key, label: 'Hours off', note: prettyDateLong(row.date), value: Math.abs(row.hours), rowHours: true };
      const targets = [target];

      const bg = $('div', { class: 'modal-bg', onClick: ev => { if (ev.target === bg) close(); } });
      const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Edit holiday hours', tabindex: '-1', style: 'max-width:440px;' });
      const title = row.kind === 'opening' ? 'Opening balance'
        : row.kind === 'typed' ? 'Taken, typed in'
          : row.kind === 'credit' ? 'Holiday credit'
            : 'Week off';
      const fields = targets.map(target => {
        const input = $('input', {
          type: 'number', min: '0', max: '168', step: 'any', inputmode: 'decimal',
          class: 'tesco-in', value: target.value == null ? '' : String(target.value),
          'aria-label': `Holiday hours: ${target.label}`,
        });
        return { ...target, input };
      });
      const errorEl = $('div', { style: 'font-size:var(--text-xs);line-height:1.5;min-height:17px;margin-top:var(--space-2);color:var(--negative);' });
      const close = () => { document.removeEventListener('keydown', onKey, true); bg.remove(); };
      const onKey = ev => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };

      const save = () => {
        errorEl.textContent = '';
        const scalars = {};
        for (const f of fields) {
          const raw = String(f.input.value).trim();
          const n = raw === '' ? null : r2(Number(raw));
          if (n == null) {
            errorEl.textContent = 'Enter the hours.';
            shakeError(errorEl);
            f.input.focus();
            return;
          }
          if (!(n >= 0 && n <= 168)) {
            errorEl.textContent = 'Hours should be a number between 0 and 168.';
            shakeError(errorEl);
            f.input.focus();
            return;
          }
          scalars[f.key] = n;
        }
        if (target.rowHours) {
          write({ rowHours: { ...(holiday().rowHours || {}), [target.key]: scalars[target.key] } });
        } else {
          write(scalars);
        }
        close();
      };

      const field = (f) => $('label', { class: 'tesco-edit-field' },
        $('span', null, f.label),
        f.note ? $('span', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.4;' }, f.note) : null,
        f.input,
      );
      for (const f of fields) f.input.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); save(); } });

      modal.append(
        $('div', { style: 'display:flex;justify-content:space-between;align-items:center;' },
          $('h2', { class: 'serif', style: 'font-size:var(--text-2xl);font-weight:400;margin:0;' }, title),
          $('button', { type: 'button', class: 'btn-link', onClick: close }, 'Close')),
        $('p', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' },
          'This changes the holiday figure only; no shift or clock time is touched.'),
        $('div', { class: 'tesco-edit-sheet' }, ...fields.map(field)),
        errorEl,
        $('div', { class: 'tesco-edit-actions' },
          $('span', { style: 'margin-left:auto;display:flex;gap:var(--space-2);' },
            $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel'),
            $('button', { type: 'button', class: 'btn btn-primary', onClick: save }, 'Save'))),
      );
      document.addEventListener('keydown', onKey, true);
      bg.appendChild(modal);
      stackModal(bg);
      fields[0].input.focus();
    }
    // Enter commits, exactly as it does in the week card's bank cell: the change
    // event fires when the field is left, and a figure typed and followed by
    // Enter would otherwise keep the caret - and the pending write - where it is.
    const commitOnEnter = e => { if (e.key === 'Enter') e.target.blur(); };
    // A number input reports "" for text it cannot read yet ("35."), so an
    // unreadable intermediate changes nothing and the card keeps the last real
    // figure; an empty field is still 0 once the user leaves it.
    const typedHours = (el, commit) => {
      const raw = String(el.value).trim();
      if (raw === '') return commit ? 0 : null;
      const n = Number(raw);
      // The same ceiling the document keeps (normalizeTescoHoliday): a figure the
      // validator would zero is refused here, rather than shown and then lost.
      return Number.isFinite(n) && n >= 0 && n <= 1000 ? r2(n) : null;
    };
    const openIn = $('input', {
      type: 'number', min: '0', max: '1000', step: '0.01', inputmode: 'decimal',
      // Blank, not 0: an empty field says "not set yet" where a 0 would claim a
      // balance of nothing.
      value: holiday().anchorHours || '', placeholder: '35.10',
      // Named for whose figure it is. The number above this card is the app's
      // outstanding balance; this one is Tesco's, on a day - which is why it is
      // an opening figure and not a second reading of the same thing.
      'aria-label': 'Holiday balance from Tesco', class: 'tesco-in', style: 'width:100%;',
      onKeydown: commitOnEnter,
      // The first balance typed is dated today, because that is what it is: what
      // Tesco shows now. The date field beside it is how an older figure - one
      // read off a payslip - is given the day it was true.
      onInput: e => {
        const n = typedHours(e.target, false);
        if (n !== null) writeLive({ anchorHours: n, anchorDate: holiday().anchorDate || isoLocal(now) });
      },
      onChange: e => {
        const n = typedHours(e.target, true);
        if (n !== null) write({ anchorHours: n, anchorDate: holiday().anchorDate || isoLocal(now) });
      },
    });
    const dateIn = $('input', {
      type: 'date', value: holiday().anchorDate, 'aria-label': 'Holiday balance date', class: 'tesco-in', style: 'width:100%;',
      onChange: e => { if (dateOk(e.target.value)) write({ anchorDate: e.target.value }); },
    });
    const takenIn = $('input', {
      type: 'number', min: '0', max: '1000', step: '0.01', inputmode: 'decimal',
      value: holiday().taken || '', placeholder: '0',
      'aria-label': 'Holiday hours taken', class: 'tesco-in', style: 'width:100%;',
      onKeydown: commitOnEnter,
      onInput: e => {
        const n = typedHours(e.target, false);
        if (n !== null) writeLive({ taken: n });
      },
      onChange: e => {
        const n = typedHours(e.target, true);
        if (n !== null) write({ taken: n });
      },
    });
    const field = (label, input) => $('label', { style: 'display:flex;flex-direction:column;gap:var(--space-1);font-size:var(--text-xs);color:var(--muted);flex:1 1 120px;min-width:0;' },
      $('span', null, label), input);

    const kpiRow = $('div', { class: 'tesco-holiday-kpis' },
      $('div', { class: 'tesco-kpi' },
        $('div', { style: 'font-size:var(--text-xs);color:var(--muted);text-transform:none;letter-spacing:0;' }, 'Holiday hours'),
        valueEl,
      ),
      $('div', { class: 'tesco-kpi' },
        $('div', { style: 'font-size:var(--text-xs);color:var(--muted);text-transform:none;letter-spacing:0;' }, 'Income'),
        incomeValueEl,
        incomeNoteEl,
        incomeBtn,
      ),
    );

    return $('div', { class: 'card' },
      $('div', { class: 'tesco-card-title' }, 'Holiday hours'),
      kpiRow,
      sumEl,
      takenEl,
      nextEl,
      $('div', { class: 'tesco-form-row', style: 'margin-top:var(--space-3);' },
        field('Hours Tesco shows', openIn),
        field('As of', dateIn),
        field('Taken (typed)', takenIn),
      ),
      $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;margin-top:2px;' },
        `A week off written on this tab comes off automatically on the day it starts. Type anything else Tesco has recorded as taken - the two are added together.`),
      $('div', { class: 'tesco-ledger-wrap' }, ledgerToggle, ledgerBody),
    );
  }

  // The roster scanner card used to sit between the quick field and the pay
  // weeks; it went with the photo reader (`97fb40f`). Nothing here reaches a
  // camera, and scripts/check-receipt-photo.mjs keeps it that way.

  // ----- add shift -----
  screen.appendChild(fold(buildAddCard(), 'add-shift'));
  // ----- week off -----
  screen.appendChild(fold(buildWeekOffCard(), 'week-off'));
  // The Add tab's quick field, in shift clothes: describe it, watch the preview
  // resolve, then add it. Same grammar-shaped chips and example chips, because
  // the two fields teach the same habit - say it, check it, save it.
  screen.appendChild(fold(buildQuickCard(), 'quick-entry', true));
  // ----- repeat weekly -----
  screen.appendChild(fold(buildRepeatCard(), 'repeat-weekly', true));
  // ----- pay weeks -----
  // Stays open: it is the screen's answer - the week you were paid for - and
  // the shift rows it holds are the only way to edit one from here.
  screen.appendChild(fold(buildWeeksCard(), 'pay-weeks', true));
  // ----- payslips -----
  screen.appendChild(fold(buildPayslipsCard(), 'payslips'));
  // ----- rates -----
  screen.appendChild(buildRatesCard());
  // ----- import / export -----
  screen.appendChild(fold(buildDataCard(), 'import-export'));
  // ----- start over -----
  const clearCard = buildClearCard();
  if (clearCard) screen.appendChild(clearCard);

  // ================= add shift =================
  function buildAddCard() {
    const draft = { date: todayIso(), start: '07:00', end: '15:00', note: '', manager: !!ctx.getState().settings.managerPayDefault };
    const dateIn = $('input', { type: 'date', value: draft.date, 'aria-label': 'Shift date', class: 'tesco-in', onInput: e => { draft.date = e.target.value; } });
    const startIn = $('input', { type: 'time', value: draft.start, 'aria-label': 'Start time', class: 'tesco-in', onInput: e => { draft.start = e.target.value; } });
    const endIn = $('input', { type: 'time', value: draft.end, 'aria-label': 'End time', class: 'tesco-in', onInput: e => { draft.end = e.target.value; } });
    const noteIn = $('input', { type: 'text', placeholder: 'Note (optional)', 'aria-label': 'Shift note', class: 'tesco-in tesco-in-grow', maxLength: 120, onInput: e => { draft.note = e.target.value; } });
    // Optional hourly rate override for this shift: it replaces the base rate,
    // and manager pay is still added on top of it.
    const rateIn = $('input', { type: 'number', min: '0', step: '0.01', placeholder: 'Rate override €/h', 'aria-label': 'Shift rate override', class: 'tesco-in', onInput: e => { refreshPreview(); } });
    const managerIn = $('input', { type: 'checkbox', checked: draft.manager, 'aria-label': 'Manager pay', onChange: e => { draft.manager = e.target.checked; refreshPreview(); } });
    const managerLabel = $('label', { style: 'display:flex;align-items:center;gap:var(--space-2);font-size:var(--text-xs);color:var(--muted);cursor:pointer;flex:1 1 auto;' },
      managerIn, $('span', null, 'Manager pay'));
    const preview = $('div', { class: 'muted', style: 'font-size:var(--text-xs);min-height:16px;' });
    const typedRate = () => {
      const raw = rateIn.value.trim();
      if (raw === '') return { ok: true, rate: null };
      const rate = statedRate(raw);
      return rate == null ? { ok: false, rate: null } : { ok: true, rate };
    };
    const refreshPreview = () => {
      preview.textContent = '';
      if (!draft.date || !dateOk(draft.date)) { preview.textContent = 'Pick a date.'; return; }
      const typed = typedRate();
      if (!typed.ok) { preview.textContent = 'Rate override should be an hourly rate in euros, €0 or more.'; return; }
      const row = { ...draft, special: false, manager: draft.manager, ...(typed.rate == null ? {} : { rate: typed.rate }) };
      const p = shiftPay(row, rates);
      if (!p) { preview.textContent = 'Check the times.'; return; }
      const mgr = p.manager ? `, includes manager +${fmt(p.managerPay)}/h`
        : (draft.manager && !(Number(rates.managerPay) > 0) ? ' (set manager pay in Settings)' : '');
      const rateNote = typed.rate == null ? '' : ` (rate override ${fmt(typed.rate)}/h)`;
      preview.textContent = `Paid ${p.hours}h, ${p.special ? 'special' : 'normal'} ${fmt(p.rate)}/h${rateNote}, ${fmt(p.gross)}${mgr}`;
    };
    [dateIn, startIn, endIn].forEach(i => i.addEventListener('input', refreshPreview));
    refreshPreview();

    const addBtn = $('button', { type: 'button', class: 'btn btn-primary', onClick: () => {
      if (!dateOk(draft.date)) { toast('Pick a valid date.'); return; }
      if (parseHM(draft.start) == null || parseHM(draft.end) == null) { toast('Check the times.'); return; }
      const typed = typedRate();
      if (!typed.ok) { toast('Rate override should be an hourly rate in euros, €0 or more.'); rateIn.focus(); return; }
      addShifts([{ date: draft.date, start: draft.start, end: draft.end, note: draft.note.trim(), manager: draft.manager, ...(typed.rate == null ? {} : { rate: typed.rate }) }]);
      draft.note = ''; noteIn.value = ''; rateIn.value = '';
    } }, 'Add shift');

    return $('div', { class: 'card' },
      $('div', { class: 'tesco-card-title' }, 'Add shift'),
      $('div', { class: 'tesco-form-row' }, dateIn, startIn, endIn),
      $('div', { class: 'tesco-form-row' }, rateIn, noteIn),
      $('div', { class: 'tesco-form-row' }, managerLabel, addBtn),
      preview,
    );
  }

  // ================= week off =================
  // A booked week off has no clock times: it is a row that states the hours it
  // pays and nothing else - the sheet's own shape, and what the quick entry
  // already writes for "week off 7h". This card is the one place that asks for
  // it outright: which week, and how many hours of pay.
  //
  // The row is weekOffShift's answer (module scope, harness-pinned), dated on the
  // week's Sunday so the week card reads it back as the week it belongs to -
  // "Sun 27 Sep · week off 7h" - and pays it at the card rate (see shiftPay: a
  // row with hours and no times is a booked absence, not a Sunday worked). The
  // preview is shiftPreviewLine over shiftPay, the same two functions the quick
  // card previews with and the week row renders with, so what this card promises
  // and what the week card pays are one piece of arithmetic rather than two that
  // happen to agree today.
  function buildWeekOffCard() {
    const draft = { date: todayIso(), hours: '7' };
    const dateIn = $('input', { type: 'date', value: draft.date, 'aria-label': 'Week off date', class: 'tesco-in', onInput: e => { draft.date = e.target.value; refreshPreview(); } });
    // The bounds are statedHours', with 0 left out: a week off worth nothing is a
    // mistyped week off. `step: any` so the browser never red-outlines an hours
    // figure (7.3) that this app's own rule accepts - the two would disagree, and
    // the app's rule is the one that writes the row.
    const hoursIn = $('input', { type: 'number', min: '0', max: '168', step: 'any', value: draft.hours, 'aria-label': 'Week off hours', class: 'tesco-in', onInput: e => { draft.hours = e.target.value; refreshPreview(); } });
    const preview = $('div', { class: 'muted', style: 'font-size:var(--text-xs);min-height:16px;' });
    // Rates are read live off the tab's own settings: a preview that captured
    // them would keep quoting the card rate from before an edit.
    function refreshPreview() {
      const result = weekOffShift(draft.date, draft.hours);
      if (!result.ok) { preview.textContent = result.error; return; }
      const ratesNow = tescoRatesFor(ctx.getState().settings);
      preview.textContent = shiftPreviewLine(result.shift, shiftPay({ ...result.shift, baseRate: basePayOn(result.shift.date, ratesNow) }, ratesNow), fmt);
    }
    refreshPreview();

    const addBtn = $('button', { type: 'button', class: 'btn btn-primary', onClick: () => {
      const result = weekOffShift(draft.date, draft.hours);
      if (!result.ok) { toast(result.error); return; }
      // Committing re-renders the tab, so the card comes back with its defaults
      // (this week, 7h) - the fields themselves need no resetting here.
      addShifts([result.shift], 'week off');
    } }, 'Add week off');

    return $('div', { class: 'card' },
      $('div', { class: 'tesco-card-title' }, 'Week off'),
      $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-bottom:10px;' }, 'The whole week off: pick any day of that week and the hours it pays - no clock times needed.'),
      $('div', { class: 'tesco-form-row' }, dateIn, hoursIn, addBtn),
      preview,
    );
  }

  // ================= quick entry =================
  // The parser is parseShiftText (module scope, harness-pinned); this card only
  // shows what it understood before anything is written. That preview matters
  // more here than on the Add tab: a mis-read time is a mis-paid week, and the
  // row it writes is worth real money.
  function buildQuickCard() {
    const preview = $('div', { class: 'muted', style: 'font-size:var(--text-xs);min-height:18px;margin-bottom:10px;' });
    const detectRow = $('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 var(--space-3);' });
    const detectParts = ['Date', 'Start', 'End', 'Rate', 'Special', 'Manager'].map(name => {
      const el = $('span', { class: 'quick-detect-chip', 'aria-hidden': 'true' }, name);
      detectRow.append(el);
      return { name, el };
    });
    // Each part of the grammar lights the moment a line resolves it, so the
    // field teaches itself instead of needing the hint read twice. "Any line"
    // rather than the first: a batch that is half clock times and half a
    // booked week off should not look like it failed to read the times.
    const syncDetectChips = (parsed) => {
      const shifts = (parsed && parsed.shifts) || [];
      const on = {
        Date: shifts.length > 0,
        Start: shifts.some(s => !!s.start),
        End: shifts.some(s => !!s.end),
        Rate: shifts.some(s => s.rate != null),
        Special: shifts.some(s => !!s.special),
        Manager: shifts.some(s => !!s.manager),
      };
      for (const part of detectParts) {
        part.el.classList.toggle('quick-detect-chip-on', !!on[part.name]);
        part.el.replaceChildren(on[part.name] ? iconSpan('check-circle', 'sm') : document.createTextNode(''),
          $('span', {}, ' ' + part.name));
      }
    };

    // "Manager pay on by default" marks every new typed shift (a shift with
    // clock times, not a booked week off) without any extra typing in the line.
    const applyDefaultManager = list => list.map(s => ((s.manager || (!!ctx.getState().settings.managerPayDefault && s.start && s.end)) ? { ...s, manager: true } : s));
    const line = (text, bad) => $('div', { style: bad ? 'color:var(--negative);' : '' }, text);
    const renderPreview = (text) => {
      if (!String(text || '').trim()) {
        preview.replaceChildren('');
        syncDetectChips(null);
        return;
      }
      const parsed = parseShiftText(text, todayIso());
      parsed.shifts = applyDefaultManager(parsed.shifts);
      syncDetectChips(parsed);
      const lines = [];
      for (const problem of parsed.problems) lines.push(line(`Line ${problem.line}: ${problem.error}`, true));
      // Priced with the live rate card, so the preview argues with the week
      // card rather than with a second copy of the arithmetic.
      for (const s of parsed.shifts) lines.push(line(shiftPreviewLine(s, shiftPay(s, rates), fmt)));
      preview.replaceChildren(...lines);
    };

    const input = $('textarea', {
      placeholder: 'Try: mon 8-4 stock take', 'aria-label': 'Quick shift entry', rows: '2',
      class: 'tesco-in', style: 'width:100%;font-size:var(--text-sm);margin-bottom:var(--space-2);',
      onInput: e => renderPreview(e.target.value),
    });
    const examples = [
      { label: 'mon 8-4', hint: 'the Monday just gone' },
      { label: 'yesterday 12:30-20:15', hint: 'an afternoon shift' },
      { label: 'sat 9-5 stock take', hint: 'with a note' },
      { label: 'sun 10-4', hint: 'Sunday rates are worked out for you' },
      { label: 'fri 20:00-01:00', hint: 'an overnight shift' },
      { label: 'week off 7h', hint: 'a booked week off, no clock times' },
      { label: 'sun 7h @14.50', hint: 'your own hourly rate' },
      { label: '13/09 9-5 special', hint: 'a bank holiday abroad or a Sunday you worked' },
      { label: 'sat 9-5 MG', hint: 'manager pay on that shift' },
    ];
    const chips = $('div', { class: 'tesco-quick-chips' },
      ...examples.map(ex => $('button', { type: 'button', class: 'quick-chip', 'aria-label': `Example: ${ex.label} (${ex.hint})`, onClick: () => {
        input.value = ex.label;
        renderPreview(ex.label);
        input.focus();
      } }, ex.label)),
    );
    renderPreview('');

    return $('div', { class: 'card' },
      $('div', { class: 'tesco-card-title' }, 'Quick entry'),
      chips,
      input,
      detectRow,
      preview,
      $('div', { style: 'display:flex;justify-content:flex-end;gap:var(--space-2);margin-top:10px;' },
        $('button', { type: 'button', class: 'btn btn-primary', style: 'font-size:var(--text-xs);', onClick: () => {
          const parsed = parseShiftText(input.value, todayIso());
          if (parsed.problems.length) { toast('Check the lines marked above, then try again.'); return; }
          if (!parsed.shifts.length) { toast('Describe a shift first - try “mon 8-4”.'); input.focus(); return; }
          if (addShifts(applyDefaultManager(parsed.shifts), 'shift')) { input.value = ''; renderPreview(''); }
          input.focus();
        } }, 'Add shifts'),
      ),
    );
  }

  // ================= repeat weekly =================
  // A plain weekly repeat: pick weekdays and times, save the rule, and every
  // matching day from the start date to the end date is written as a real
  // shift into Pay weeks. Stopping a rule removes it and its shifts from today
  // onwards; shifts already worked (before today) stay.
  function buildRepeatCard() {
    const today = todayIso();
    const draft = {
      weekdays: new Set(), start: '08:00', end: '16:00', note: '',
      manager: !!ctx.getState().settings.managerPayDefault,
      from: today, until: isoAddDays(today, 84),
    };
    const dayButtons = REPEAT_DAYS.map((label, day) => {
      const btn = $('button', { type: 'button', class: 'quick-chip', 'aria-pressed': 'false', 'aria-label': `Repeat weekday ${label}`, onClick: () => {
        if (draft.weekdays.has(day)) draft.weekdays.delete(day); else draft.weekdays.add(day);
        paint();
      } }, label);
      btn.dataset.day = String(day);
      return btn;
    });
    const fromIn = $('input', { type: 'date', value: draft.from, 'aria-label': 'Repeat from date', class: 'tesco-in', onInput: e => { draft.from = e.target.value; paint(); } });
    const untilIn = $('input', { type: 'date', value: draft.until, 'aria-label': 'Repeat until date', class: 'tesco-in', onInput: e => { draft.until = e.target.value; paint(); } });
    const startIn = $('input', { type: 'time', value: draft.start, 'aria-label': 'Repeat start time', class: 'tesco-in', onInput: e => { draft.start = e.target.value; paint(); } });
    const endIn = $('input', { type: 'time', value: draft.end, 'aria-label': 'Repeat end time', class: 'tesco-in', onInput: e => { draft.end = e.target.value; paint(); } });
    const noteIn = $('input', { type: 'text', placeholder: 'Note (optional)', 'aria-label': 'Repeat note', class: 'tesco-in tesco-in-grow', maxLength: 120, onInput: e => { draft.note = e.target.value; } });
    const managerIn = $('input', { type: 'checkbox', checked: draft.manager, 'aria-label': 'Repeat manager pay', onChange: e => { draft.manager = e.target.checked; paint(); } });
    const managerLabel = $('label', { style: 'display:flex;align-items:center;gap:var(--space-2);font-size:var(--text-xs);color:var(--muted);cursor:pointer;flex:1 1 auto;' },
      managerIn, $('span', null, 'Manager pay'));
    const preview = $('div', { class: 'muted', style: 'font-size:var(--text-xs);min-height:16px;margin-bottom:var(--space-1);' });
    function paint() {
      for (const btn of dayButtons) {
        const on = draft.weekdays.has(Number(btn.dataset.day));
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.classList.toggle('quick-chip-on', on);
      }
      if (!dateOk(draft.from) || !dateOk(draft.until)) { preview.textContent = 'Pick a start and an end date.'; return; }
      if (draft.until < draft.from) { preview.textContent = 'The end date must be on or after the start date.'; return; }
      if (!draft.weekdays.size) { preview.textContent = 'Pick at least one weekday.'; return; }
      const dates = repeatDates({ weekdays: [...draft.weekdays], from: draft.from, until: draft.until });
      if (!dates.length) { preview.textContent = 'No matching weekday in that date range.'; return; }
      preview.textContent = `${dates.length} shift${dates.length === 1 ? '' : 's'}: ${prettyDate(dates[0])} to ${prettyDate(dates[dates.length - 1])}${draft.manager ? ', manager pay' : ''}`;
    }
    paint();

    const saveBtn = $('button', { type: 'button', class: 'btn btn-primary', onClick: () => {
      const at = new Date().toISOString();
      const result = applyRepeatRule({
        id: `rr_${uid()}`, weekdays: [...draft.weekdays], start: draft.start, end: draft.end,
        from: draft.from, until: draft.until, note: draft.note, manager: draft.manager,
      }, at);
      if (!result.ok) { preview.textContent = result.error; toast(result.error); return; }
      const before = snapshot();
      const seen = new Set(before.shifts.map(s => `${s.date}|${s.start}|${s.end}`));
      const ids = new Set(before.shifts.map(s => s.id));
      const fresh = [];
      for (const g of repeatShifts(result.rule, at)) {
        const key = `${g.date}|${g.start}|${g.end}`;
        if (seen.has(key) || ids.has(g.id)) continue;
        const row = storedShift(g, g.id, at, rates);
        if (!row) continue;
        seen.add(key); ids.add(g.id); fresh.push(row);
      }
      if (!fresh.length) { toast('Nothing new to add - those shifts already exist.'); return; }
      if (before.shifts.length + fresh.length > TESCO_MAX_SHIFTS) {
        toast(`That repeat adds ${fresh.length} shift${fresh.length === 1 ? '' : 's'}, and Tesco Pay keeps at most ${TESCO_MAX_SHIFTS}. Nothing was added - shorten the repeat or delete some weeks first.`);
        return;
      }
      commitTesco(before, { ...before, shifts: [...before.shifts, ...fresh], repeats: [...before.repeats, result.rule] },
        'Add repeat', `Added ${fresh.length} repeat shift${fresh.length === 1 ? '' : 's'}.`);
    } }, 'Save repeat');

    const saved = repeats();
    const rulesEl = $('div', { style: 'margin-top:var(--space-3);display:flex;flex-direction:column;gap:var(--space-2);' });
    if (!saved.length) rulesEl.appendChild($('div', { class: 'muted', style: 'font-size:var(--text-xs);' }, 'No repeats saved yet.'));
    for (const r of saved) {
      const desc = repeatDescription(r);
      rulesEl.appendChild($('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:var(--space-2);flex-wrap:wrap;' },
        $('span', { style: 'font-size:var(--text-xs);line-height:1.5;' }, desc),
        $('button', { type: 'button', class: 'btn btn-ghost', style: 'font-size:var(--text-xs);', 'aria-label': `Stop repeat ${desc}`, onClick: () => stopRepeat(r.id) }, 'Stop repeat')));
    }

    return $('div', { class: 'card' },
      $('div', { class: 'tesco-card-title' }, 'Repeat weekly'),
      $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-bottom:10px;' }, 'Pick the weekdays and times. Every matching day between the dates is added as a real shift in Pay weeks.'),
      $('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:var(--space-2);' }, ...dayButtons),
      $('div', { class: 'tesco-form-row' }, fromIn, untilIn, startIn, endIn),
      $('div', { class: 'tesco-form-row' }, noteIn, managerLabel, saveBtn),
      preview,
      rulesEl,
    );
  }

  // Stop a repeat: drop the rule and its generated shifts from today onwards.
  // Shifts dated before today are real worked days and stay.
  function stopRepeat(id) {
    const before = snapshot();
    if (!before.repeats.some(r => r.id === id)) return;
    const prefix = `repeat:${id}:`;
    const today = todayIso();
    const kept = before.shifts.filter(s => !(s.id.startsWith(prefix) && s.date >= today));
    commitTesco(before, { ...before, shifts: kept, repeats: before.repeats.filter(r => r.id !== id) },
      'Stop repeat', 'Repeat stopped.');
  }

  // Normalise a batch and drop anything already stored or repeated inside it -
  // an imported file that lists a day twice must not pay it twice. The caller
  // owns the key set, so one set can span a whole import.
  function freshShifts(list, seen) {
    const out = [];
    const at = new Date().toISOString();
    for (const s of list) {
      const draft = storedShift(s, uid(), at, rates);
      if (!draft) continue;
      const key = `${draft.date}|${draft.start}|${draft.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(draft);
    }
    return out;
  }
  // Everything a Tesco action can touch, so `before` is a clean undo snapshot
  // and `next` is the state to write - one step per action, however much it did.
  function repeats() { return Array.isArray(ctx.getState().settings.tescoRepeats) ? ctx.getState().settings.tescoRepeats : []; }
  function snapshot() {
    return { shifts: [...shifts()], payslips: [...payslips()], weekNos: { ...weekNos() }, repeats: [...repeats()] };
  }
  function commitTesco(before, next, label, message) {
    const table = ctx.getState().tesco;
    table.shifts = [...next.shifts].sort((a, b) => a.date.localeCompare(b.date));
    table.payslips = [...next.payslips].sort((a, b) => a.weekStart.localeCompare(b.weekStart));
    ctx.getState().settings.tescoWeekNos = { ...next.weekNos };
    ctx.getState().settings.tescoRepeats = [...(next.repeats || [])];
    // The ledger's half of the recording, in the SAME undo step and read from the
    // tables just written: a week Tesco Pay has recorded pay for gets (or
    // follows) its Balances line here, so recording the pay IS the line landing
    // and one Undo takes both back. null when the recording told the ledger
    // nothing it did not already know - which is every shift-only commit, since a
    // shift is not money until a payslip or a bank figure says what it paid.
    const ledger = ctx.recordTescoPayToLedger ? ctx.recordTescoPayToLedger() : null;
    const undo = () => {
      const cur = ctx.getState();
      cur.tesco.shifts = before.shifts;
      cur.tesco.payslips = before.payslips;
      cur.settings.tescoWeekNos = { ...before.weekNos };
      cur.settings.tescoRepeats = [...(before.repeats || [])];
      if (ledger) ledger.undo();
      persist(); render();
    };
    trackAction(undo, label);
    persist(); render();
    toast(ledger ? `${message} ${ledger.note}` : message, undo, 'Undo');
  }

  function addShifts(list, label = 'shift') {
    const before = snapshot();
    const fresh = freshShifts(list, new Set(before.shifts.map(s => `${s.date}|${s.start}|${s.end}`)));
    if (!fresh.length) { toast('Nothing new to add - those shifts already exist.'); return false; }
    // Refuse at the door, not in the validator: a row over the cap would be
    // dropped on the next load, which is a row lost with no message.
    if (before.shifts.length + fresh.length > TESCO_MAX_SHIFTS) {
      toast(`Tesco Pay keeps at most ${TESCO_MAX_SHIFTS} shifts. Nothing was added - delete some weeks first.`);
      return false;
    }
    commitTesco(before, { ...before, shifts: [...before.shifts, ...fresh] },
      `Add ${fresh.length} ${label}${fresh.length > 1 ? 's' : ''}`,
      `Added ${fresh.length} shift${fresh.length > 1 ? 's' : ''}.`);
    return true;
  }

  // The week's final bank pay, typed by hand on the week's carrier row. The rule
  // is weekBankWrite's (module scope, harness-pinned): the figure is the week's,
  // so it is written to the row it was typed on and to the week's own payslip,
  // and cleared from every other record of that week. One commit, one undo step.
  //
  // Nothing here runs per keystroke - the cell commits on change - so a full
  // render after it is safe. A value that changed nothing (clicking in and back
  // out) is not an edit and is not toasted: the arrays come back with the very
  // same records, which is what the identity check below asks.
  function writeWeekBank(carrierId, raw) {
    const before = snapshot();
    const next = weekBankWrite(before.shifts, before.payslips, carrierId, raw);
    const changed = next.shifts.some((s, i) => s !== before.shifts[i])
      || next.payslips.some((p, i) => p !== before.payslips[i]);
    if (!changed) return false;
    const blank = raw == null || String(raw).trim() === '';
    commitTesco(before, { ...before, shifts: next.shifts, payslips: next.payslips },
      'Record bank pay', blank ? 'Final bank pay cleared.' : 'Final bank pay saved.');
    return true;
  }

  // A whole file at once: shifts, the tax table beside them, and the week
  // numbers the file carries.
  function importTesco(list, slips, numbers) {
    const before = snapshot();
    const fresh = freshShifts(list, new Set(before.shifts.map(s => `${s.date}|${s.start}|${s.end}`)));
    const freshTax = freshSlips(slips, new Set(before.payslips.map(payslipKey)));
    // The tab has a ceiling. Refuse the whole file when it would cross one,
    // rather than write rows the next load would silently drop.
    if (before.shifts.length + fresh.length > TESCO_MAX_SHIFTS) {
      toast(`That file adds ${fresh.length} shift${fresh.length === 1 ? '' : 's'}, and Tesco Pay keeps at most ${TESCO_MAX_SHIFTS}. Nothing was imported - delete some weeks first.`);
      return;
    }
    if (before.payslips.length + freshTax.length > TESCO_MAX_PAYSLIPS) {
      toast(`That file adds ${freshTax.length} payslip week${freshTax.length === 1 ? '' : 's'}, and Tesco Pay keeps at most ${TESCO_MAX_PAYSLIPS}. Nothing was imported - delete some weeks first.`);
      return;
    }
    // The file's week numbers fill in only what is not already known, so a week
    // you numbered by hand is never overwritten by an older file.
    const weekNosNext = { ...before.weekNos };
    for (const [week, no] of Object.entries(numbers || {})) {
      const n = Math.trunc(Number(no));
      if (week in weekNosNext) continue;
      if (Number.isFinite(n) && n >= 1 && n <= 53) weekNosNext[week] = n;
    }
    const numbersAdded = Object.keys(weekNosNext).length > Object.keys(before.weekNos).length;
    if (!fresh.length && !freshTax.length && !numbersAdded) { toast('Nothing new - that file is already in.'); return; }
    const parts = [];
    if (fresh.length) parts.push(`${fresh.length} shift${fresh.length > 1 ? 's' : ''}`);
    if (freshTax.length) parts.push(`${freshTax.length} payslip week${freshTax.length > 1 ? 's' : ''}`);
    commitTesco(before,
      { ...before, shifts: [...before.shifts, ...fresh], payslips: [...before.payslips, ...freshTax], weekNos: weekNosNext },
      `Import ${parts.join(' and ')}`, `Imported ${parts.join(' and ')}.`);
  }

  // Every week the tab holds, gone at once. Both id tables are tombstoned for the
  // same reason a single delete is (see below): sync unions by id, so a wipe with
  // no tombstones comes straight back from the other device's copy on the next
  // merge. One snapshot, one undo, so the whole thing is reversible for as long
  // as the app holds undo steps.
  function clearAllTesco() {
    const before = snapshot();
    const shiftIds = before.shifts.map(s => s.id);
    const slipIds = before.payslips.map(p => p.id);
    const restore = () => {
      const cur = ctx.getState();
      cur.tesco.shifts = before.shifts;
      cur.tesco.payslips = before.payslips;
      cur.settings.tescoWeekNos = { ...before.weekNos };
      cur.settings.tescoRepeats = [...(before.repeats || [])];
      shiftIds.forEach(id => tombstone('deletedShiftIds', id, false));
      slipIds.forEach(id => tombstone('deletedPayslipIds', id, false));
      persist(); render();
    };
    ctx.getState().tesco.shifts = [];
    ctx.getState().tesco.payslips = [];
    ctx.getState().settings.tescoWeekNos = {};
    ctx.getState().settings.tescoRepeats = [];
    shiftIds.forEach(id => tombstone('deletedShiftIds', id, true));
    slipIds.forEach(id => tombstone('deletedPayslipIds', id, true));
    trackAction(restore, 'Delete all Tesco Pay weeks');
    persist(); render();
    toast(`Deleted ${count(before.shifts.length, 'shift')} and ${count(before.payslips.length, 'payslip week')}.`, restore, 'Undo');
  }

  // Plural helper for the counts the card and the toast both state.
  function count(n, noun) { return `${n} ${noun}${n === 1 ? '' : 's'}`; }

  // A deleted row must stay tombstoned until every device has merged. Sync
  // unions shifts/payslips by id and drops only ids it finds in these lists,
  // so a delete with no tombstone comes straight back from the other device's
  // older copy on the next merge.
  function tombstone(field, id, dead) {
    const table = ctx.getState().tesco || (ctx.getState().tesco = {});
    const set = new Set(Array.isArray(table[field]) ? table[field] : []);
    if (dead) set.add(id); else set.delete(id);
    table[field] = [...set];
  }

  function deleteShift(id) {
    const before = [...shifts()];
    const restore = () => {
      ctx.getState().tesco.shifts = before;
      tombstone('deletedShiftIds', id, false);
      persist(); render();
    };
    ctx.getState().tesco.shifts = before.filter(s => s.id !== id);
    tombstone('deletedShiftIds', id, true);
    trackAction(restore, 'Delete shift');
    persist(); render();
    toast('Shift deleted.', restore, 'Undo');
  }

  // A hand edit is an ordinary Tesco commit: one snapshot, one undo step, and
  // the same sort-on-write the import path uses, so changing a date re-slots the
  // row into the week it now belongs to. The validation lives in applyShiftEdit
  // (module scope, harness-testable) rather than here; this only knows how to
  // put the result back into the tab. Returns the applied edit's own result, so
  // the sheet can show the error beside the field that caused it.
  function updateShift(id, fields) {
    const before = snapshot();
    const target = before.shifts.find(s => s.id === id);
    if (!target) return { ok: false, field: null, error: 'That shift is no longer in the tab.' };
    const others = before.shifts.filter(s => s.id !== id).map(s => `${s.date}|${s.start}|${s.end}`);
    const result = applyShiftEdit(target, fields, others, rates);
    if (!result.ok) return result;
    commitTesco(before,
      { ...before, shifts: before.shifts.map(s => (s.id === id ? result.shift : s)) },
      'Edit shift', 'Shift updated.');
    return result;
  }

  // Correcting a frozen shift's pay on purpose: one snapshot, one undo step,
  // the settings rate list untouched. The rules are applyShiftPayEdit's.
  function updateShiftPay(id, fields) {
    const before = snapshot();
    const target = before.shifts.find(s => s.id === id);
    if (!target) return { ok: false, field: null, error: 'That shift is no longer in the tab.' };
    const result = applyShiftPayEdit(target, fields, rates);
    if (!result.ok) return result;
    commitTesco(before,
      { ...before, shifts: before.shifts.map(s => (s.id === id ? result.shift : s)) },
      'Edit shift pay', 'Shift pay updated.');
    return result;
  }

  // A week card's row is a summary - day, times, hours, pay - so editing one
  // happens in a sheet rather than inline: five fields inside a 12px row would
  // be unreadable on a phone, and every commit rebuilds the week card, which no
  // field holding a caret survives (see the payslip notes above). The sheet
  // validates through applyShiftEdit and previews the row with
  // shiftPreviewLine - the same pair the quick entry uses - so what Save writes
  // is on screen before it is written, and the rules are the importer's own.
  function openShiftEditor(id) {
    const target = shifts().find(s => s.id === id);
    if (!target) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Past the two-week cutoff the row's pay is frozen. The ordinary fields
    // stay editable, and correcting the pay itself is the small Edit pay action
    // below (rate or amount, optional note, one confirmation, undo).
    const locked = isPayLocked(target, todayIso()) || (target.lockedGross != null && Number.isFinite(Number(target.lockedGross)));
    const lockedPay = shiftPay(target, rates);
    const lockedGross = lockedPay ? lockedPay.gross : 0;
    const bg = $('div', { class: 'modal-bg', onClick: ev => { if (ev.target === bg) close(); } });
    const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Edit shift', tabindex: '-1', style: 'max-width:460px;' });

    const field = (label, input, cls = '') => $('label', { class: `tesco-edit-field${cls ? ' ' + cls : ''}` }, $('span', null, label), input);
    // Labelled "Edit shift …", not "Shift …": the Add shift card on the screen
    // behind this sheet already owns those names, and two controls sharing an
    // accessible name in one document is ambiguous to a screen reader - as well
    // as to app.js's restoreFocusedField, which looks a field up by aria-label.
    const inCls = 'tesco-in';
    const dateIn = $('input', { type: 'date', class: inCls, value: target.date, 'aria-label': 'Edit shift date' });
    const startIn = $('input', { type: 'time', class: inCls, value: target.start || '', 'aria-label': 'Edit shift start' });
    const endIn = $('input', { type: 'time', class: inCls, value: target.end || '', 'aria-label': 'Edit shift end' });
    const hoursIn = $('input', { type: 'number', class: inCls, min: '0', max: '168', step: '0.25', value: target.hours == null ? '' : target.hours, placeholder: 'from times', 'aria-label': 'Edit shift hours' });
    // This field asks for an hourly RATE, while an imported row (and a row saved
    // with the old pay override) states a total. An existing total is offered as
    // the rate it works out to, and saving without touching the field leaves that
    // total exactly as it was (see applyShiftEdit) - €100.00 over 7.5 h is
    // €13.33/h, which would pay €99.98 if it were written back as a rate.
    const basePay = shiftPay(target, rates);
    const legacyRate = target.gross == null || !basePay || !(basePay.hours > 0) ? null : basePay.rate;
    const startRate = target.rate != null ? r2(Number(target.rate)) : legacyRate;
    const initialRate = startRate == null ? '' : String(startRate);
    const rateIn = $('input', { type: 'number', class: inCls, min: '0', step: '0.01', value: initialRate, placeholder: 'hourly rate', 'aria-label': 'Edit shift rate override' });
    const noteIn = $('input', { type: 'text', class: inCls, maxLength: 120, value: target.note || '', placeholder: 'e.g. stock take', 'aria-label': 'Edit shift note' });
    const specialIn = $('input', { type: 'checkbox', checked: !!target.special, 'aria-label': 'Edit shift special' });
    const managerIn = $('input', { type: 'checkbox', checked: !!target.manager, 'aria-label': 'Edit shift manager pay' });
    const errorEl = $('div', { style: 'font-size:var(--text-xs);line-height:1.5;min-height:17px;margin-top:10px;color:var(--negative);' });
    const previewEl = $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;margin-top:2px;' });
    const saveBtn = $('button', { type: 'button', class: 'btn btn-primary' }, 'Save');

    const inputs = { date: dateIn, start: startIn, end: endIn, hours: hoursIn, rate: rateIn };
    // Only a field the user actually changed is sent. An untouched rate leaves a
    // legacy pay total (or the row's stored rate) alone, and an untouched HOURS
    // field must not keep the old stated hours when the times beside it moved -
    // that made the preview and the saved pay disagree.
    const initialHours = target.hours == null ? '' : String(target.hours);
    const read = () => {
      const rate = rateIn.value.trim();
      return {
        date: dateIn.value, start: startIn.value, end: endIn.value,
        ...(hoursIn.value === initialHours ? {} : { hours: hoursIn.value }),
        note: noteIn.value, special: specialIn.checked, manager: managerIn.checked,
        ...(rate === initialRate ? {} : { rate }),
      };
    };

    // The sheet holds no rendered app state - only its own text nodes - so
    // re-validating on every keystroke cannot disturb a caret or a repaint.
    const check = () => {
      const others = shifts().filter(s => s.id !== id).map(s => `${s.date}|${s.start}|${s.end}`);
      const res = applyShiftEdit(target, read(), others, rates);
      for (const [name, input] of Object.entries(inputs)) input.classList.toggle('tesco-edit-bad', !res.ok && res.field === name);
      errorEl.textContent = res.ok ? '' : res.error;
      previewEl.textContent = res.ok
        ? `Saves as ${shiftPreviewLine(res.shift, shiftPay(res.shift, rates), fmt)}`
        : '';
      return res;
    };
    for (const input of [dateIn, startIn, endIn, hoursIn, rateIn, noteIn]) input.addEventListener('input', check);
    specialIn.addEventListener('change', check);
    managerIn.addEventListener('change', check);

    // Save re-checks rather than trusting the last keystroke, and says so out
    // loud when it refuses: the message sits beside its field, which on a phone
    // can be scrolled past, so it is toasted and focused too.
    saveBtn.addEventListener('click', () => {
      const res = check();
      if (!res.ok) {
        shakeError(errorEl);
        toast(res.error);
        const bad = inputs[res.field];
        if (bad) bad.focus();
        return;
      }
      const applied = updateShift(id, read());
      if (!applied.ok) toast(applied.error);
      close();
    });
    // ----- Edit pay: only offered on a frozen shift -----
    // A locked shift stays safe from base-pay changes, but the user can still
    // fix one. Change its rate or its amount, with an optional note; one
    // confirmation shows old -> new; the settings rate list is never touched;
    // and updateShiftPay commits it with Undo like every other Tesco edit.
    const payAmountIn = $('input', {
      type: 'text', inputmode: 'decimal', class: inCls, value: r2(lockedGross).toFixed(2),
      'aria-label': 'Edit shift pay amount', placeholder: 'pay amount',
    });
    const payRateIn = $('input', {
      type: 'text', inputmode: 'decimal', class: inCls, value: '',
      'aria-label': 'Edit shift pay rate', placeholder: 'rate €/h (optional)',
    });
    const payNoteIn = $('input', {
      type: 'text', class: inCls, maxLength: 120, value: target.payNote || '',
      'aria-label': 'Edit shift pay note', placeholder: 'Note (optional)',
    });
    const payErrorEl = $('div', { style: 'font-size:var(--text-xs);line-height:1.5;min-height:17px;color:var(--negative);' });
    const payPreviewEl = $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' });
    const paySaveBtn = $('button', { type: 'button', class: 'btn btn-primary' }, 'Change pay');
    const payFields = () => ({ rate: payRateIn.value.trim(), amount: payRateIn.value.trim() ? '' : payAmountIn.value, note: payNoteIn.value });
    const payCheck = () => {
      const res = applyShiftPayEdit(target, payFields(), rates);
      payErrorEl.textContent = res.ok ? '' : res.error;
      payPreviewEl.textContent = res.ok
        ? `Pay: ${fmt(res.oldGross)} → ${fmt(res.newGross)}. Base pay history stays unchanged.`
        : '';
      return res;
    };
    let payArmed = false;
    let payArmedKey = '';
    const payKey = () => JSON.stringify(payFields());
    const unarmPay = () => { payArmed = false; paySaveBtn.textContent = 'Change pay'; };
    for (const input of [payAmountIn, payRateIn, payNoteIn]) {
      input.addEventListener('input', () => {
        // Moving the figure after arming asks for a fresh confirmation of the
        // amount the user will actually save.
        if (payArmed && payKey() !== payArmedKey) unarmPay();
        payCheck();
      });
    }
    paySaveBtn.addEventListener('click', () => {
      const res = payCheck();
      if (!res.ok) { shakeError(payErrorEl); toast(res.error); return; }
      if (!payArmed || payKey() !== payArmedKey) {
        payArmed = true;
        payArmedKey = payKey();
        paySaveBtn.textContent = `Confirm ${fmt(res.oldGross)} → ${fmt(res.newGross)}`;
        return;
      }
      const applied = updateShiftPay(id, payFields());
      if (!applied.ok) { toast(applied.error); return; }
      close();
    });
    const payEditor = $('div', { style: 'margin-top:var(--space-2);', hidden: true },
      $('div', { class: 'tesco-edit-row' }, field('New pay amount €', payAmountIn), field('Or new rate €/h', payRateIn)),
      field('Note for this correction (optional)', payNoteIn),
      payPreviewEl,
      payErrorEl,
      $('div', { style: 'display:flex;justify-content:flex-end;margin-top:6px;' }, paySaveBtn),
    );
    const editPayBtn = $('button', { type: 'button', class: 'btn-link', style: 'font-size:var(--text-xs);margin-top:var(--space-1);padding:0;',
      'aria-controls': 'tesco-edit-pay', onClick: () => { payEditor.hidden = !payEditor.hidden; if (!payEditor.hidden) { payCheck(); payAmountIn.focus(); } } }, 'Edit pay');
    const lockedPayPanel = $('div', {
      style: 'margin-top:var(--space-3);padding:10px var(--space-3);border:1px solid var(--line);border-radius:var(--radius-lg);',
      'data-locked-pay': 'true',
    },
      $('div', { style: 'font-size:var(--text-xs);line-height:1.5;color:var(--muted);' },
        `Pay is locked at ${fmt(lockedGross)} because the shift is older than two weeks. Editing base pay or the rates will not change it.`),
      editPayBtn,
      $('div', { id: 'tesco-edit-pay' }, payEditor),
    );
    payCheck();

    // Delete is confirmed inside this sheet: a second modal over the first
    // would nest two dialogs for one action.
    const deleteBtn = $('button', { type: 'button', class: 'btn btn-danger' }, 'Delete');
    let deleteArmed = false;
    deleteBtn.addEventListener('click', () => {
      if (!deleteArmed) {
        deleteArmed = true;
        deleteBtn.textContent = 'Confirm delete';
        return;
      }
      deleteShift(id);
      close();
    });

    modal.append(
      $('div', { style: 'display:flex;justify-content:space-between;align-items:center;' },
        $('h2', { class: 'serif', style: 'font-size:var(--text-2xl);font-weight:400;' }, 'Edit shift'),
        $('button', { type: 'button', class: 'btn-link', onClick: () => close() }, 'Close')),
      $('p', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' },
        'Leave the times blank for a week off. A rate override pays hours × rate.'),
      // A row per pair, the date and the note across the full width: a date
      // control clips its own text below about 145px, which three fields across
      // cannot give it - while each half of a pair is exactly what its control
      // needs (see the sheet's CSS).
      $('div', { class: 'tesco-edit-sheet' },
        field('Date', dateIn, 'tesco-edit-field-wide'),
        $('div', { class: 'tesco-edit-row' }, field('Start', startIn), field('End', endIn)),
        $('div', { class: 'tesco-edit-row' }, field('Hours', hoursIn), locked ? null : field('Rate override €/h', rateIn)),
        field('Note', noteIn, 'tesco-edit-field-wide')),
      $('label', { style: 'display:flex;align-items:center;gap:var(--space-2);margin-top:var(--space-3);cursor:pointer;' },
        specialIn,
        $('span', { class: 'muted', style: 'font-size:var(--text-xs);' }, 'Special rate ×1.5 - a Sunday is paid special whether or not this is ticked.')),
      $('label', { style: 'display:flex;align-items:center;gap:var(--space-2);margin-top:var(--space-2);cursor:pointer;' },
        managerIn,
        $('span', { class: 'muted', style: 'font-size:var(--text-xs);' }, 'Manager pay - adds manager pay per hour on top of the shift rate (set it in Settings).')),
      locked ? lockedPayPanel : null,
      errorEl,
      previewEl,
      $('div', { class: 'tesco-edit-actions' },
        deleteBtn,
        $('span', { style: 'margin-left:auto;display:flex;gap:var(--space-2);' },
          $('button', { type: 'button', class: 'btn btn-ghost', onClick: () => close() }, 'Cancel'),
          saveBtn)),
    );

    const close = () => {
      document.removeEventListener('keydown', onKey, true);
      bg.remove();
      const focusTarget = (opener && opener.isConnected) ? opener
        : (document.querySelector('.tesco-edit') || document.querySelector('.tesco-shiftrow') || document.querySelector('.menu-trigger'));
      if (focusTarget) focusTarget.focus({ preventScroll: true });
    };
    const onKey = ev => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
    document.addEventListener('keydown', onKey, true);
    bg.appendChild(modal);
    stackModal(bg);
    check();
    modal.focus({ preventScroll: true });
  }


  // ================= pay weeks =================
  function buildWeeksCard() {
    const weeks = buildPayWeeks(shifts(), payslips(), rates);
    const card = $('div', { class: 'card' });
    card.appendChild($('div', { class: 'tesco-card-title' }, 'Pay weeks'));
    if (!weeks.length) {
      card.appendChild($('div', { class: 'muted', style: 'font-size:var(--text-sm);' }, 'No shifts yet - add one above, or describe one in Quick entry.'));
      return card;
    }
    const shown = showAllWeeks ? weeks : weeks.slice(0, 8);
    for (const w of shown) card.appendChild(weekBlock(w));
    if (weeks.length > 8) {
      card.appendChild($('button', { type: 'button', class: 'btn btn-ghost', style: 'margin-top:10px;', onClick: () => { showAllWeeks = !showAllWeeks; render(); } },
        showAllWeeks ? 'Show fewer' : `Show all ${weeks.length} weeks`));
    }
    return card;
  }

  function weekBlock(w) {
    const sim = w.gross > 0 ? simulateTax(w.gross, rates) : null;
    const box = $('div', { class: 'tesco-week' });
    // The week number is the sheet's own column, so it is editable: the sheet
    // counts 1..52/53 from where its pay year starts and restarts at 1, which
    // no calendar rule here can predict. A typed number is stored per week and
    // carries forward one per week.
    const weekNo = $('input', {
      type: 'number', min: '1', max: '53', value: weekNumberOf(w.weekStart, weekNos()),
      'aria-label': `Week number ${w.weekStart}`, class: 'tesco-weekno',
      onChange: e => {
        const no = Math.trunc(Number(e.target.value));
        const map = { ...(ctx.getState().settings.tescoWeekNos || {}) };
        if (Number.isFinite(no) && no >= 1 && no <= 53) map[w.weekStart] = no;
        else delete map[w.weekStart];
        ctx.getState().settings.tescoWeekNos = map;
        persist(); render();
      },
      // No onInput here on purpose. Blurring on the first keystroke committed the
      // field, and the render that followed handed the replacement number input
      // back with its value selected - so the second digit of a two-digit week
      // number overwrote the first. Committing on change (Enter, or leaving the
      // field) is what actually lets a number be typed.
    });
    // The week's final bank pay belongs to the week, not to any one shift. Keep
    // its one input in the header above the shift list; weekBankWrite still uses
    // the first row as the storage carrier so the CSV and workbook keep their
    // existing shape, but no shift row presents the figure as its own.
    const bankCarrier = w.shifts[0] || null;
    const bankIn = bankCarrier ? $('input', {
      type: 'number', step: '0.01', inputmode: 'decimal',
      class: 'tesco-in tesco-week-bank-in', placeholder: '-',
      value: w.bankPaid == null ? '' : w.bankPaid,
      'aria-label': `Final bank pay ${prettyDateLong(payDateOf(w.weekStart))}`,
      title: 'Final bank pay - what actually reached the bank. Leave it blank if you have not been paid yet.',
      // Commit on change (Enter, or leaving the field): render() rebuilds the
      // whole screen and a rebuilt number field cannot preserve the caret.
      onChange: e => writeWeekBank(bankCarrier.id, e.target.value),
      onKeydown: e => { if (e.key === 'Enter') e.target.blur(); },
    }) : null;
    const head = $('div', { class: 'tesco-week-head' },
      $('div', {},
        $('div', { style: 'font-weight:600;font-size:var(--text-sm);' }, `Week of ${prettyDate(w.weekStart)}`),
        $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:2px;display:flex;align-items:center;gap:var(--space-1);' },
          // Same words and the same full date as the payslips card below, so one
          // figure isn't called "Payslip 24 Sep" here and "Pay date" there. The
          // week number input is appended as a node, not interpolated (which
          // printed "[object HTMLInputElement]" instead of the field).
          $('span', null, `Pay date ${prettyDateLong(payDateOf(w.weekStart))}, week `), weekNo),
      ),
      $('div', { style: 'text-align:right;' },
        $('div', { class: 'tesco-week-gross' }, w.gross > 0 ? fmt(w.gross) : '-'),
        $('div', { class: 'muted', style: 'font-size:var(--text-xs);' }, w.rawHours && w.rawHours !== w.hours ? `${w.hours}h (${w.rawHours}h worked)` : `${w.hours}h`),
        bankIn ? $('label', { class: 'tesco-week-bank' },
          $('span', { class: 'tesco-week-bank-label' }, 'Bank'),
          bankIn,
        ) : null,
      ),
    );
    box.appendChild(head);

    if (w.shifts.length) {
      const list = $('div', { class: 'tesco-shiftlist' });
      for (const s of w.shifts) list.appendChild(shiftRow(s));
      box.appendChild(list);
    }
    if (sim) {
      box.appendChild($('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:var(--space-2);' },
        `Est. PAYE ${fmt(sim.paye)}, USC ${fmt(sim.usc)}, PRSI ${fmt(sim.prsi)}, pension ${fmt(sim.pension)}. Net ${fmt(sim.net)}`));
    }
    // Shown whenever the week recorded anything - its payslips' tax, a net typed
    // in its header, or both. A net typed without a payslip used to be invisible
    // here even though receivedTotal counted it, so the month's Received said
    // more than the week did.
    const figures = actualFigures(w);
    if (figures.length) {
      const actualEl = $('div', { class: 'tesco-actual' }, ...figures);
      box.appendChild(actualEl);
      // A payslip figure typed below moves this week's line, so it is re-filled
      // in place rather than by rebuilding the screen: replaceChildren() leaves
      // the field being typed into - and its caret - untouched.
      derivedRefreshers.push(() => {
        const fresh = buildPayWeeks(shifts(), payslips(), rates).find(x => x.weekStart === w.weekStart);
        const figures = fresh ? actualFigures(fresh) : [];
        actualEl.style.display = figures.length ? '' : 'none';
        actualEl.replaceChildren(...figures);
      });
    }
    return box;
  }

  // The week's recorded figures: the tax + Future Fund its payslips withheld, the
  // net that reached the bank, and how far the recorded money sits from the
  // estimate above it. weekVsEstimate owns that comparison - including WHICH of the
  // estimate's figures it is against (the net for a bank figure, the withholding
  // for a payslip-only week) - so the chip and the harness cannot disagree about
  // what "vs est" means, and the chip names the base it used.
  // Named, not just totalled: "Payslip total €72.11" beside "Received €478.42" left
  // the reader to guess what the first figure was - and a week whose payslips were
  // all removed in the meantime returns no figures at all, so the line hides.
  function actualFigures(w) {
    const actual = w.payslips.length ? w.paid : null;
    // A week's net is a week's figure whether a payslip or the week header states
    // it, so it is shown either way - and its own line, since a week with a net
    // but no payslip has no tax withheld to report.
    const received = w.bankPaid;
    if (actual == null && received == null) return [];
    const vs = weekVsEstimate(w, rates);
    return [
      actual == null ? null : $('span', { style: 'font-weight:600;font-size:var(--text-xs);' }, `Tax + pension paid ${fmt(actual)}`),
      received == null ? null : $('span', { class: 'tesco-derived' }, `Received ${fmt(received)}`),
      vs == null ? null
        : $('span', { class: `tesco-chip ${Math.abs(vs.delta) < 1 ? 'tesco-chip-good' : 'tesco-chip-warn'}` },
            `${vs.delta >= 0 ? '+' : '−'}${fmt(Math.abs(vs.delta)).slice(1)} vs est ${vs.against}`),
    ];
  }

  function shiftRow(s) {
    const p = shiftPay(s, rates);
    // A booked week off has hours and no clock times; show that rather than a
    // mangled "–" range.
    const times = s.start && s.end
      ? `${s.start}–${s.end}${isOvernight(parseHM(s.start), parseHM(s.end)) ? '+1' : ''}`
      : 'week off';

    const row = $('div', {
      class: 'tesco-shiftrow', role: 'button', tabindex: '0',
      'aria-label': `Open shift ${prettyDate(s.date)} ${times}${s.manager ? ', manager pay' : ''}`,
      onClick: (ev) => { if (ev.target.closest('button, a, input, select, label')) return; openShiftEditor(s.id); },
      onKeydown: (ev) => {
        if (ev.target !== ev.currentTarget) return;
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openShiftEditor(s.id); }
      },
    },
      $('span', { class: 'tesco-shift-day' }, weekdayShort(s.date)),
      $('span', { class: 'tesco-shift-time' }, times),
      // Badge the *computed* rate type: a Sunday shift is special even when the
      // stored flag was never set by hand.
      p && p.special ? $('span', { class: 'tesco-chip' }, 'special') : null,
      s.manager ? $('span', { class: 'tesco-chip' }, 'manager') : null,
      isPayLocked(s, todayIso()) ? $('span', { class: 'tesco-chip', title: `Locked: pay is frozen ${PAY_LOCK_DAYS} days after the shift` }, 'locked') : null,
      $('span', { class: 'muted', style: 'font-size:var(--text-xs);' }, `${p ? p.hours : '?'}h`),
      // The row's tail: the shift's gross and its two buttons, as ONE group.
      // The group wraps whole to its own line when the row runs out of room,
      // which keeps the buttons on screen at a phone width.
      $('span', { class: 'tesco-shift-tail' },
        $('span', { class: 'tesco-shift-amt' }, p ? fmt(p.gross) : '-'),
        $('span', { class: 'tesco-shift-actions' },
          $('button', { type: 'button', class: 'icon-btn tesco-edit', title: 'Edit shift', 'aria-label': `Edit shift ${prettyDate(s.date)} ${times}`, onClick: () => openShiftEditor(s.id) }, iconSpan('pencil', 'md')),
          // Addressed like the pencil beside it: a `aria-label` is how a control is
          // found (restoreFocusedField, the harness probes), so one screen must
          // never carry two of the same - every row's delete was "Delete shift".
          $('button', { type: 'button', class: 'icon-btn tesco-del', title: 'Delete shift', 'aria-label': `Delete shift ${prettyDate(s.date)} ${times}`, onClick: async () => {
            if (await swalConfirm({ title: 'Delete shift?', text: `${prettyDate(s.date)} ${times}`, danger: true, confirmButtonText: 'Delete' })) deleteShift(s.id);
          } }, '×')),
      ),
    );
    return row;
  }

  // ================= payslips (the "Total tax paid" table) =================
  function buildPayslipsCard() {
    // The class marks the card whose fields must not be rebuilt while one of them
    // holds the caret (see payslipFieldFocused).
    const card = $('div', { class: 'card tesco-payslips-card' });
    const list = $('div', {});
    const slips = [...payslips()].sort((a, b) => b.weekStart.localeCompare(a.weekStart));
    if (!slips.length) list.appendChild($('div', { class: 'muted', style: 'font-size:var(--text-sm);' }, 'Enter the tax figures from each payslip. Refunds go in as negatives.'));
    // A year of payslips is a lot of number inputs, so the list folds like the
    // weeks card does.
    for (const p of (showAllSlips ? slips : slips.slice(0, 6))) list.appendChild(payslipRow(p));
    if (slips.length > 6) list.appendChild($('button', { type: 'button', class: 'btn btn-ghost', style: 'margin-top:10px;', onClick: () => { showAllSlips = !showAllSlips; render(); } },
      showAllSlips ? 'Show fewer' : `Show all ${slips.length} payslips`));

    // Add a week in the header - the first thing you reach for when the table
    // is empty or starting a new payslip. Adding opens the fold, so the new row
    // is visible even when the table was collapsed.
    const addBtn = $('button', { type: 'button', class: 'btn btn-ghost', onClick: () => {
      try { ctx.foldSet?.('payslips', true); } catch { /* storage unavailable */ }
      const ws = slips.length ? nextWeekStart(slips[0].weekStart) : weekStartOf(todayIso());
      addPayslip({ id: uid(), weekStart: ws, paye: 0, usc: 0, prsi: 0, futureFund: 0, createdAt: new Date().toISOString() });
    } }, '+ Add payslip week');

    // Header row: the card title beside the add-payslip button.
    card.appendChild($('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:var(--space-2);' },
      $('div', { class: 'tesco-card-title' }, 'Payslips'),
      addBtn,
    ));
    card.appendChild(list);

    // Per-component totals - the spreadsheet's SUBTOTAL footer. Re-filled in
    // place while a figure above is being typed, so the totals keep up without
    // the card being rebuilt under the caret (see derivedRefreshers).
    const compPaye = $('span'), compUsc = $('span'), compPrsi = $('span'), compFf = $('span');
    const compSum = $('span', { class: 'tesco-totals-sum' });
    function paintTotals() {
      const comp = { paye: 0, usc: 0, prsi: 0, futureFund: 0 };
      const slips = payslips();
      for (const p of slips) for (const k of Object.keys(comp)) comp[k] += (+p[k] || 0);
      // A figure the validator could not read is null in the document (see
      // tescoMoney in storage.js). A total over one has no honest number to
      // print, so it says what happened rather than showing a zero.
      const unread = (k) => slips.some(p => p[k] === null);
      compPaye.textContent = unread('paye') ? 'PAYE could not be read' : `PAYE ${fmt(comp.paye)}`;
      compUsc.textContent = unread('usc') ? 'USC could not be read' : `USC ${fmt(comp.usc)}`;
      compPrsi.textContent = unread('prsi') ? 'PRSI could not be read' : `PRSI ${fmt(comp.prsi)}`;
      compFf.textContent = unread('futureFund') ? 'Pension could not be read' : `Pension ${fmt(comp.futureFund)}`;
      compSum.textContent = Object.keys(comp).some(unread)
        ? 'could not be read'
        : fmt(r2(comp.paye + comp.usc + comp.prsi + comp.futureFund));
    }
    paintTotals();
    derivedRefreshers.push(paintTotals);
    card.appendChild($('div', { class: 'tesco-totals' },
      $('span', null, 'Total tax and pension paid'),
      compPaye, compUsc, compPrsi, compFf, compSum,
    ));
    return card;
  }

  function payslipRow(p) {
    // A pay figure the document could not read is null (see tescoMoney in
    // storage.js): the row says so beside the field and in its tax total
    // instead of printing €0.00 for a figure nobody could read.
    const missingTax = (slip) => ['paye', 'usc', 'prsi', 'futureFund'].some(k => slip?.[k] === null);
    const total = $('span', { class: 'tesco-payslip-total' }, missingTax(p) ? 'could not be read' : fmt(payslipTotal(p)));
    const ws = weekStartOf(p.weekStart);
    // A display, like the week card's figure is editable: typing a week's number
    // once numbers every week around it, so this row follows the week card
    // rather than competing with it for the same stored value.
    const weekNo = payslipWeekNumberOf(p, weekNos());
    // aria-labels carry the payslip id: the app restores focus across renders
    // by label, so two rows sharing "Payslip paye" would send the caret to the
    // wrong row after the debounced repaint below.
    // `optional` is for the net that reached the bank: clearing it means "not
    // known", not €0, or a blank field would zero that week's received figure.
    const numIn = (key, optional) => $('input', {
      type: 'number', step: '0.01', value: p[key] ?? '',
      'aria-label': `Payslip ${key} ${p.id}`, class: 'tesco-in tesco-in-num',
      onInput: e => {
        const v = parseFloat(e.target.value);
        updatePayslip(p.id, { [key]: Number.isFinite(v) ? v : (optional ? undefined : 0) });
        refreshTotal();            // instant feedback on this row
        schedulePayslipRender();   // then the week card, footer and month stats follow
      },
    });
    const refreshTotal = () => {
      const fresh = payslips().find(x => x.id === p.id);
      if (fresh) total.textContent = missingTax(fresh) ? 'could not be read' : fmt(payslipTotal(fresh));
    };
    const unreadHint = (key) => p[key] === null
      ? $('span', { class: 'tesco-derived' }, 'could not be read')
      : null;
    return $('div', { class: 'tesco-payslip' },
      // Which week this payslip covers, at a glance: the date it is keyed by and
      // its week number - the number the sheet's tax table prints, and the one
      // the week card above shows for the same week.
      $('div', { class: 'tesco-payslip-head' },
        $('input', { type: 'date', value: p.weekStart, 'aria-label': `Week start ${p.id}`, class: 'tesco-in tesco-in-date', onInput: e => { if (dateOk(e.target.value)) { updatePayslip(p.id, { weekStart: e.target.value }); schedulePayslipRender(); } } }),
        weekNo == null ? null : $('span', {
          class: 'tesco-chip tesco-payslip-wk',
          title: 'Week number - edit it on the week card above',
        }, `Wk ${weekNo}`),
      ),
      $('div', { class: 'tesco-payslip-grid' },
        numField('PAYE', numIn('paye'), unreadHint('paye')), numField('USC', numIn('usc'), unreadHint('usc')), numField('PRSI', numIn('prsi'), unreadHint('prsi')), numField('Pension', numIn('futureFund'), unreadHint('futureFund')),
        // The net that landed in the bank, when the payslip states it. Optional
        // on purpose: a blank falls back to gross − tax.
        numField('Bank', numIn('bankPay', true), unreadHint('bankPay')),
      ),
      $('div', { class: 'tesco-payslip-foot' },
        // Week start + 11 days is the sheet's own pay-date formula, and the
        // weekday is the point of it: the money lands on the Thursday. Named and
        // dated in full for that reason - a bare "24 Sep" left it unclear which
        // year the row belonged to and which day to look for it on a statement.
        $('span', { class: 'muted', style: 'font-size:var(--text-xs);' }, `Pay date ${prettyDateLong(payDateOf(ws))}`),
        // Labelled, because a bare number after four input fields was the thing
        // that read as ambiguous: this is what the week's payslip withheld.
        $('span', { class: 'tesco-payslip-tax' },
          $('span', { class: 'muted', style: 'font-size:var(--text-xs);' }, 'Tax + pension paid'),
          total,
        ),
        $('button', { type: 'button', class: 'icon-btn tesco-del', title: 'Delete payslip', 'aria-label': `Delete payslip week of ${prettyDate(p.weekStart)}`, onClick: async () => {
          if (await swalConfirm({ title: 'Delete payslip?', text: `Week of ${prettyDate(p.weekStart)}`, danger: true, confirmButtonText: 'Delete' })) deletePayslip(p.id);
        } }, '×'),
      ),
    );
  }
  // The optional hint rides on the LABEL line, not under the input. A trailing
  // line only one field has made that cell taller than its neighbour, so the
  // grid's rows stopped being evenly spaced (a hole under the field beside it).
  // On the label line every cell is the same height and the hint still sits
  // beside the number it derives from.
  function numField(label, input, hint) {
    return $('label', { class: 'tesco-numfield' },
      $('span', { class: 'tesco-numfield-label' }, $('span', null, label), hint || null),
      input,
    );
  }

  function addPayslip(p) {
    const before = [...payslips()];
    ctx.getState().tesco.payslips = [...before, p].sort((a, b) => a.weekStart.localeCompare(b.weekStart));
    trackAction(() => { ctx.getState().tesco.payslips = before; persist(); render(); }, 'Add payslip');
    persist(); render();
    toast('Payslip week added.', () => { ctx.getState().tesco.payslips = before; persist(); render(); }, 'Undo');
  }
  function updatePayslip(id, patch) {
    ctx.getState().tesco.payslips = payslips().map(p => p.id === id ? { ...p, ...patch } : p);
    persist();
  }
  function deletePayslip(id) {
    const before = [...payslips()];
    const restore = () => {
      ctx.getState().tesco.payslips = before;
      tombstone('deletedPayslipIds', id, false);
      persist(); render();
    };
    ctx.getState().tesco.payslips = before.filter(p => p.id !== id);
    tombstone('deletedPayslipIds', id, true);
    trackAction(restore, 'Delete payslip');
    persist(); render();
    toast('Payslip deleted.', restore, 'Undo');
  }

  // ================= rates =================
  function buildRatesCard() {
    const details = $('details', { class: 'tesco-rates', onToggle: e => { ratesPanelOpen = e.target.open; } }, $('summary', null, 'Pay rules & tax rates'));
    details.open = ratesPanelOpen;
    const grid = $('div', { class: 'tesco-rates-grid' });
    let timer = null;
    // Sunday is normal × multiplier, so show the figure it works out to on the
    // factor's own label line: editing either field moves it, which is the
    // point of storing a multiple rather than its own rate.
    const activeNormal = basePayOn(todayIso(), ctx.getState().settings);
    const sundayRate = $('span', { class: 'tesco-derived' });
    const refreshSundayRate = () => {
      sundayRate.textContent = `= ${fmt(r2(activeNormal * rates.specialMultiplier))}/h`;
    };
    refreshSundayRate();
    const field = (label, key, step, hint) => {
      const input = $('input', {
        type: 'number', step: step || '0.01', value: rates[key], 'aria-label': label, class: 'tesco-in tesco-in-num',
        onInput: e => {
          const v = parseFloat(e.target.value);
          if (!Number.isFinite(v) || v < 0) return;
          rates[key] = v;
          refreshSundayRate();
          clearTimeout(timer);
          timer = setTimeout(() => {
            // Manager pay is a setting of its own (settings.managerPayPerHour),
            // not part of the editable rate card, so it is left out here.
            const { managerPay: _managerPay, ...cardRates } = rates;
            ctx.getState().settings.tescoRates = { ...cardRates };
            persist(); render();
          }, 500);
        },
      });
      return numField(label, input, hint);
    };
    // Normal €/h is read-only here: base pay is one dated list, edited in
    // Settings, and every calculation reads the rate in force via basePayOn().
    grid.appendChild($('div', { class: 'tesco-numfield' },
      $('span', { class: 'tesco-numfield-label' }, 'Normal €/h'),
      $('span', { class: 'tesco-derived' }, `${fmt(activeNormal)}/h · set in Settings`)));
    grid.appendChild(field('Sunday ×', 'specialMultiplier', undefined, sundayRate));
    grid.appendChild(field('Pension %', 'pensionPct'));
    grid.appendChild(field('PAYE credit €', 'payeCredit'));
    grid.appendChild(field('PAYE cutoff €', 'payeCutoff'));
    grid.appendChild(field('PRSI %', 'prsiRate'));
    details.appendChild($('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:var(--space-2);' },
      `Pay week runs Sunday → Saturday; the payslip lands ${PAY_LAG_DAYS} days after the week starts (Thursday). USC bands are statutory and fixed; PRSI is exempt at €352 a week or less and its €12 credit tapers away by €424. The default rate above is 4.2% (before 1 October 2026); for weeks from 1 October 2026, change PRSI % to 4.35.`));
    details.appendChild(grid);
    return details;
  }

  // ================= import / export =================
  // The workbook's own table out, and the same table back in. A shift row keeps
  // the hours and pay it was paid for (see shiftPay) - the sheet's older rows
  // were worked at rates that have since changed - while the week's own totals
  // stay derived from the rows, so they cannot disagree with the shifts above
  // them.
  function buildDataCard() {
    // The workbook path: SheetJS reads the .xlsx and hands its sheets back as the CSV
    // text everything below already knows (workbookToCsv), so the import rules live
    // in one place. Fetched on the first workbook chosen - never at boot, and never
    // for a CSV, which must not wait on 245 KB it will not use.
    async function workbookText(file) {
      await loadVendor('xlsx', { js: 'vendor/xlsx.mini.min.js' });
      if (typeof XLSX === 'undefined') throw new Error('xlsx unavailable');
      const book = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const sheets = (book.SheetNames || []).map(name => ({
        name,
        rows: XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: true, defval: '', blankrows: true }),
      }));
      return workbookToCsv(sheets);
    }
    // No FileReader: file.text() is the whole read, and the input is cleared the
    // moment it hands over - nothing keeps a reference to the file. The legacy .xls
    // binary is not offered: the vendored SheetJS build reads .xlsx/.xlsm only, and
    // offering an extension the reader cannot open is worse than not offering it.
    const fileIn = $('input', { type: 'file', accept: '.csv,text/csv,.xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'aria-label': 'Import a Tesco Pay file', style: 'display:none' });
    fileIn.addEventListener('change', async () => {
      const file = fileIn.files && fileIn.files[0];
      fileIn.value = '';
      if (!file) return;
      const workbook = /\.(xlsx|xlsm)$/i.test(file.name);
      let text;
      try {
        text = workbook ? await workbookText(file) : await file.text();
      } catch (err) {
        toast(workbook ? 'That workbook could not be read - save it as CSV and import that.' : 'That file could not be read.');
        return;
      }
      const parsed = parseTescoCsv(text);
      if (parsed.error) { toast(parsed.error); return; }
      if (!parsed.shifts.length && !parsed.payslips.length) { toast('No shifts or tax figures found in that file.'); return; }
      const counts = [];
      if (parsed.shifts.length) counts.push(`${parsed.shifts.length} shift${parsed.shifts.length > 1 ? 's' : ''}`);
      if (parsed.payslips.length) counts.push(`${parsed.payslips.length} payslip week${parsed.payslips.length > 1 ? 's' : ''}`);
      const ok = await swalConfirm({
        title: workbook ? 'Import from workbook?' : 'Import from CSV?',
        text: `${counts.join(' and ')} read from “${file.name}”`
          + (parsed.skipped ? `, ${parsed.skipped} row${parsed.skipped > 1 ? 's' : ''} skipped` : '')
          + '. Each row brings its own hours and pay, the special flag and your notes; a week\u2019s totals and tax estimate are worked out from the rows.',
        confirmButtonText: 'Import',
      });
      if (ok) importTesco(parsed.shifts, parsed.payslips, parsed.weekNos);
    });
    const exportBtn = $('button', { type: 'button', class: 'btn btn-ghost', onClick: () => {
      if (!shifts().length) { toast('No shifts to export yet.'); return; }
      downloadText(`tesco-pay-${todayIso()}.csv`, tescoCsv(shifts(), payslips(), rates, weekNos()), 'text/csv');
      toast(`Exported ${shifts().length} shift${shifts().length > 1 ? 's' : ''} - the workbook's columns.`);
    } }, 'Export CSV');
    const importBtn = $('button', { type: 'button', class: 'btn btn-ghost', onClick: () => fileIn.click() }, 'Import');
    return $('div', { class: 'card' },
      $('div', { class: 'tesco-card-title' }, 'Import / export'),
      $('div', { class: 'tesco-form-row' }, exportBtn, importBtn, fileIn),
      $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:var(--space-2);' },
        'CSV or the workbook itself (.xlsx), in the sheet’s own columns: one row per shift, newest first, each week’s figures on its first row. A workbook’s sheets are read as they are - the tax table may sit above or below the shifts.'),
    );
  }

  // ================= start over =================
  function buildClearCard() {
    const nShifts = shifts().length, nSlips = payslips().length;
    // Nothing stored yet means nothing to clear: no card, no destructive button.
    if (!nShifts && !nSlips) return null;
    const button = $('button', {
      type: 'button', class: 'btn btn-danger',
      onClick: async () => {
        const ok = await swalConfirm({
          title: 'Delete all Tesco Pay weeks?',
          text: `${count(nShifts, 'shift')} and ${count(nSlips, 'payslip week')} are removed, with the week numbers and saved repeats that go with them. Your pay rules and rates stay. You can undo it straight after.`,
          danger: true, confirmButtonText: 'Delete everything',
        });
        if (ok) clearAllTesco();
      },
    }, 'Delete all weeks');
    return $('div', { class: 'card' },
      $('div', { class: 'tesco-card-title' }, 'Delete all weeks'),
      $('div', { class: 'tesco-form-row' }, button),
      $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:var(--space-2);' },
        `${count(nShifts, 'shift')} and ${count(nSlips, 'payslip week')} are stored, on this device and every device it syncs with.`),
    );
  }

  return screen;
}

const REPEAT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// One saved repeat in words: "Mon, Wed, Fri 08:00–16:00, 25 Dec to 19 Mar, manager pay".
function repeatDescription(r) {
  const days = (Array.isArray(r.weekdays) ? r.weekdays : []).map(d => REPEAT_DAYS[d]).filter(Boolean).join(', ');
  return `${days} ${r.start}–${r.end}, ${prettyDate(r.from)} to ${prettyDate(r.until)}${r.manager ? ', manager pay' : ''}${r.note ? `, ${r.note}` : ''}`;
}

function weekdayShort(dateStr) {
  return REPEAT_DAYS[isoToUtcMidnight(dateStr).getUTCDay()];
}
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function prettyDate(iso) {
  if (!iso || !dateOk(iso)) return '-';
  const d = isoToUtcMidnight(iso);
  return `${d.getUTCDate()} ${MONTH_SHORT[d.getUTCMonth()]}`;
}
// The same date with its weekday and year. Used for a payslip's pay date, where
// both carry meaning: the formula lands the money on a Thursday, and a roster
// spans a year boundary - so "Thu 24 Sep 2026" is matchable against a bank
// statement where "24 Sep" is not.
function prettyDateLong(iso) {
  if (!iso || !dateOk(iso)) return '-';
  const d = isoToUtcMidnight(iso);
  return `${weekdayShort(iso)} ${d.getUTCDate()} ${MONTH_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}