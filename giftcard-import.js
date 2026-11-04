/**
 * A Tesco gift card's own transaction export, cross-checked against the ledger.
 *
 * Tesco's gift-card export is two columns: a date and an amount. There is no
 * description and no type column, so this module reads exactly those two and
 * writes every row it adds with the standard description "Groceries" - a spend
 * on the card. The ledger already holds the Groceries spends someone recorded
 * by hand (and the loads that funded them); this module finds the missing
 * spends.
 *
 * The match is deliberately narrower than the bank importer's. Two independent
 * systems report one card movement, and the card settles a day either side of
 * the ledger's date, so a row counts as already here when the AMOUNT matches to
 * the cent AND the date is within one day. Description is not part of the key:
 * the file does not carry one, and the person will never word a purchase the
 * same way. A row that matches nothing becomes the same `TG` expense the
 * Balances Spend editor writes, so the card's balance, history and sync keep
 * one source of truth.
 *
 * Every written row carries the card's last four digits in its note. The active
 * card lives in `settings.tescoGiftCard` (validated in storage.js, merged per
 * key in sync-merge.js). When an import brings the card to €0.00 the screen
 * says so - a notification plus a prompt for the next card's digits - because
 * that is the one moment a new card actually starts.
 *
 * Parsing, matching and summarising are pure and exported; the screen is one
 * function. The module is reached only through `import()` from the Data menu,
 * which is also why there is no DOM at the top level.
 */
import { bankAmount, bankDate, parseBankCsv, suggestBankMapping } from './bank-import.js';

/** Refusals, worded for a person the way BANK_REFUSAL's are. */
export const GC_REFUSAL = {
  empty: 'That file has no rows in it.',
  'too-large': 'That file is too large to read.',
  unreadable: 'That file could not be read as a CSV.',
  'no-columns': 'No columns were found in that file.',
  'no-rows': 'That file has no rows under its header.',
  'no-date': 'Pick the column that holds the date.',
  'no-amount': 'Pick the column that holds the amount.',
  'no-last4': 'Enter the last 4 digits of the gift card first.',
};

const DAY_MS = 86400000;
const round2 = n => Math.round(n * 100) / 100;
const centsOf = n => Math.round(Number(n) * 100);
/** A day as an integer, so a ±1 window is arithmetic and not string guessing.
 *  Answers NaN for anything that is not a readable ISO day; callers drop it. */
const dayOf = (iso) => {
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(t) ? Math.floor(t / DAY_MS) : NaN;
};

/**
 * The export, read by the bank file reader this app already trusts for quoted
 * fields, Excel serials and day-first dates. Kept as its own name because the
 * rest of the module and its test speak in gift cards, not statements, and a
 * future portal quirk belongs behind this line rather than in the screen.
 */
export function parseGiftCardCsv(text) {
  return parseBankCsv(text);
}

/**
 * The mapper's first guess: the date and the amount, and nothing else. A
 * gift-card export has one amount column rather than a debit/credit pair, so
 * when the bank guess only found the pair the debit side is the spend column
 * this file calls "amount". Any extra description or type column is ignored -
 * the written description is always "Groceries".
 */
export function suggestGiftCardMapping(columns, rows) {
  const base = suggestBankMapping(columns, rows);
  return {
    date: base.date,
    amount: base.amount >= 0 ? base.amount : base.debit,
  };
}

/**
 * The mapping made real: one entry per row that has a date, a non-zero amount
 * exact to 2dp, and no matching spend already in the ledger.
 *
 * Every row is a spend. The file has no direction column, so the amount is read
 * unsigned; a `TG` credit (a load) is never a match, because a same-amount load
 * must not hide a spend. `existing` expenses are consumed as a multiset (one
 * ledger row can absorb only one file row), so two identical coffees on one day
 * still both land when the ledger holds neither - and only the missing one
 * lands when the ledger already holds one.
 *
 * The description is the standard `Groceries`, and the category is `gro` -
 * never `GC`: `balanceDelta` treats an entry in the GC category on a gift-card
 * method as a LOAD, so a spend labelled as a gift card would move the balance
 * the wrong way. `decorate` is handed in because ids and createdAt are
 * app.js's business.
 */
export function buildGiftCardEntries({ rows, mapping, existing = [], last4 = '', decorate = e => e }) {
  const stats = { kept: 0, duplicates: 0, noDate: 0, badAmount: 0, empty: 0 };
  if (!mapping || mapping.date < 0 || mapping.amount < 0) return { entries: [], ...stats };

  const pool = [];
  for (const e of Array.isArray(existing) ? existing : []) {
    if (!e || e.method !== 'TG' || !e.date || e.type !== 'expense') continue;
    const day = dayOf(e.date);
    const cents = centsOf(e.amount);
    if (!Number.isFinite(day) || !Number.isFinite(cents)) continue;
    pool.push({ cents, day });
  }
  const alreadyHere = (cents, day) => {
    const at = pool.findIndex(h => h.cents === cents && Math.abs(h.day - day) <= 1);
    if (at < 0) return false;
    pool.splice(at, 1);
    return true;
  };

  const entries = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const cells = Array.isArray(row) ? row : [];
    const date = bankDate(cells[mapping.date]);
    if (!date) { stats.noDate += 1; continue; }
    const value = bankAmount(cells[mapping.amount]);
    if (value == null || value === 0) { stats.empty += 1; continue; }
    if (round2(value) !== value) { stats.badAmount += 1; continue; } // never round imported money
    const amount = Math.round(Math.abs(value) * 100) / 100;
    if (alreadyHere(centsOf(amount), dayOf(date))) { stats.duplicates += 1; continue; }
    entries.push(decorate({
      date,
      type: 'expense',
      category: 'gro',
      details: 'Groceries',
      amount,
      method: 'TG',
      ...(last4 ? { giftCard: last4 } : {}),
      note: last4 ? `Tesco gift card •${last4}` : 'Imported from a Tesco gift card export',
    }));
    stats.kept += 1;
  }
  entries.sort((a, b) => a.date.localeCompare(b.date));
  return { entries, ...stats };
}

/** "3 rows skipped - 2 already in your ledger, 1 with no readable date."
 *  Returns '' when nothing was skipped, so the preview stays clean. */
export function giftCardImportSummary(result) {
  const skip = result.noDate + result.badAmount + result.empty + result.duplicates;
  if (!skip) return '';
  const parts = [];
  if (result.duplicates) parts.push(`${result.duplicates} already in your ledger`);
  if (result.noDate) parts.push(`${result.noDate} with no readable date`);
  if (result.badAmount) parts.push(`${result.badAmount} with an amount that is not exact money`);
  if (result.empty) parts.push(`${result.empty} with no amount`);
  return `${skip} row${skip === 1 ? '' : 's'} skipped - ${parts.join(', ')}.`;
}

/**
 * The screen: pick the file, check the columns, see what will be written, add
 * it. The file picker lives inside the modal (a page can neither see nor
 * dismiss the OS dialog), and the card's last four digits sit above the file
 * because every written row is stamped with them.
 */
export function openGiftCardImport(ctx) {
  const {
    $, iconSpan, toast, fmt, friendlyDate, swalConfirm, isTopModal, uid, nowIso,
    commitAdded, render, card, saveCard, balance, existingEntries,
  } = ctx;

  const bg = $('div', { class: 'modal-bg', onClick: (ev) => { if (ev.target === bg) close(); } });
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Import Tesco gift card', tabindex: '-1', style: 'max-width:560px;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);

  const close = () => { document.removeEventListener('keydown', onEsc, true); input.remove(); bg.remove(); };
  const onEsc = (ev) => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onEsc, true);

  let parsed = null;      // { columns, rows }
  let mapping = null;     // { date, description, amount, kind }
  let fileName = '';
  let previewEl;

  const input = $('input', { type: 'file', accept: '.csv,text/csv,text/plain', class: 'restore-file bank-import-file', 'aria-label': 'Choose a Tesco gift card CSV', style: 'display:none;' });
  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    input.value = '';                    // the same file twice must fire again
    if (file) void loadFile(file);
  });
  document.body.appendChild(input);

  const cardInput = $('input', {
    type: 'text', inputmode: 'numeric', maxlength: '4', autocomplete: 'off', placeholder: '1234',
    value: String(card()?.last4 || ''), 'aria-label': 'Gift card last 4 digits',
    style: 'width:86px;padding:7px 9px;border:1px solid var(--line);border-radius:var(--radius);background:transparent;color:inherit;font-family:inherit;font-size:14px;letter-spacing:.12em;text-align:center;',
  });
  // Only digits can be a card's tail; the stored value is validated again on
  // the way into the document (normalizeGiftCard), so this is courtesy.
  cardInput.addEventListener('input', () => {
    const digits = cardInput.value.replace(/\D/g, '').slice(0, 4);
    if (cardInput.value !== digits) cardInput.value = digits;
    drawPreview();
  });

  const body = $('div');
  // Native replaceChildren turns a null child into the text "null", and every
  // optional line on this screen is a conditional slot - so the slots are
  // dropped here rather than drawn as the word.
  const put = (el, ...nodes) => el.replaceChildren(...nodes.filter(Boolean));
  modal.append(
    $('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;' },
      $('div', null,
        $('h2', { style: 'font-family:"Space Grotesk",sans-serif;font-weight:400;font-size:26px;margin:0;' }, 'Tesco gift card'),
        $('div', { class: 'muted', style: 'font-size:11px;' }, 'Matched by amount and date (±1 day). Nothing is written until you say so.'),
      ),
      $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
    ),
    $('div', { style: 'display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:10px 12px;border:1px solid var(--line);border-radius:var(--radius);margin-top:10px;' },
      $('div', { style: 'min-width:0;' },
        $('div', { class: 'eyebrow' }, 'Card last 4 digits'),
        $('div', { class: 'muted', style: 'font-size:11px;margin-top:2px;' }, 'Stamped on every row this import writes.'),
      ),
      cardInput,
    ),
    body,
  );

  const balanceNow = (last4 = cardInput.value.trim()) => {
    const n = Number(balance(last4));
    return Number.isFinite(n) ? n : 0;
  };
  const cardOk = () => /^\d{4}$/.test(cardInput.value.trim());

  async function loadFile(file) {
    if (file.size > 32 * 1024 * 1024) { toast(GC_REFUSAL['too-large']); return; }
    let text;
    try {
      text = await file.text();
    } catch {
      toast(GC_REFUSAL.unreadable);
      return;
    }
    const verdict = parseGiftCardCsv(text);
    if (!verdict.ok) { toast(GC_REFUSAL[verdict.reason] || GC_REFUSAL.unreadable); return; }
    parsed = verdict;
    fileName = file.name || 'that file';
    mapping = suggestGiftCardMapping(parsed.columns, parsed.rows);
    drawMapping();
  }

  const select = (label, value, onPick, noneLabel) => {
    const sel = $('select', { 'aria-label': label, style: 'font-size:12px;padding:6px 8px;border:1px solid var(--line);border-radius:var(--radius);background:transparent;color:inherit;font-family:inherit;max-width:190px;' });
    sel.append($('option', { value: '-1' }, noneLabel));
    parsed.columns.forEach((name, i) => sel.append($('option', { value: String(i) }, name)));
    sel.value = String(value);
    sel.addEventListener('change', () => { onPick(Number(sel.value)); drawPreview(); });
    return $('div', null,
      $('label', { class: 'eyebrow', style: 'display:block;margin-bottom:4px;' }, label),
      sel,
    );
  };

  const build = () => {
    if (!mapping || mapping.date < 0 || mapping.amount < 0) return null;
    return buildGiftCardEntries({
      rows: parsed.rows,
      mapping,
      last4: cardInput.value.trim(),
      existing: existingEntries ? existingEntries() : [],
      decorate: e => ({ ...e, id: uid(), createdAt: nowIso() }),
    });
  };

  function drawPreview() {
    if (!previewEl || !previewEl.isConnected) return;
    const result = build();
    if (!result) {
      put(previewEl, $('div', { class: 'muted', style: 'font-size:12px;margin-top:12px;' },
        GC_REFUSAL[mapping && mapping.date < 0 ? 'no-date' : 'no-amount']));
      return;
    }
    const summary = giftCardImportSummary(result);
    const ready = result.entries.length;
    const okCard = cardOk();
    put(previewEl, 
      $('div', { style: 'font-size:13px;margin-top:14px;font-weight:600;' },
        ready ? `${ready} transaction${ready === 1 ? '' : 's'} ready` : 'Nothing to import yet'),
      summary ? $('div', { class: 'muted', style: 'font-size:12px;margin-top:3px;' }, summary) : null,
      !okCard ? $('div', { class: 'muted', style: 'font-size:12px;margin-top:3px;' }, GC_REFUSAL['no-last4']) : null,
      ready ? $('div', { style: 'margin-top:8px;display:flex;flex-direction:column;gap:4px;' },
        ...result.entries.slice(0, 5).map(e => $('div', { style: 'display:flex;justify-content:space-between;gap:10px;font-size:12px;padding:5px 0;border-bottom:1px solid var(--line);' },
          $('span', { style: 'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' },
            `${friendlyDate(e.date)} · ${e.details}`),
          $('span', { class: 'tnum', style: `flex-shrink:0;color:${e.type === 'credit' ? 'var(--positive)' : 'var(--negative)'};` },
            `${e.type === 'credit' ? '+' : '-'}${fmt(e.amount)}`),
        )),
      ) : null,
      $('div', { style: 'display:flex;gap:8px;justify-content:flex-end;margin-top:16px;flex-wrap:wrap;' },
        $('button', { type: 'button', class: 'btn btn-ghost', onClick: () => { parsed = null; mapping = null; drawPick(); } }, 'Choose another file'),
        $('button', {
          type: 'button', class: 'btn btn-primary',
          style: ready && okCard ? '' : 'opacity:.5;pointer-events:none;',
          onClick: () => void confirmImport(result),
        }, ready ? `Add ${ready}` : 'Add'),
      ),
    );
  }

  async function confirmImport(result) {
    const last4 = cardInput.value.trim();
    if (!/^\d{4}$/.test(last4)) { toast(GC_REFUSAL['no-last4']); cardInput.focus(); return; }
    const saved = String(card()?.last4 || '');
    const still = balanceNow(saved);
    if (saved && saved !== last4 && Math.abs(still) >= 0.005) {
      const useNew = await swalConfirm({
        title: 'Use a new gift card?',
        text: `•••• ${saved} still holds ${fmt(still)}. Rows imported now are recorded against •••• ${last4}; the old balance stays where it is.`,
        confirmButtonText: 'Use the new card',
      });
      if (!useNew) return;
    }
    const n = result.entries.length;
    const ok = await swalConfirm({
      title: 'Import these transactions?',
      text: `Add ${n} Groceries spend${n === 1 ? '' : 's'} to Tesco gift card •••• ${last4}? Rows already in your ledger (same amount, within a day) are skipped, and the whole import is one undo.`,
      confirmButtonText: 'Import',
    });
    if (!ok) return;
    saveCard(last4);
    close();
    commitAdded(result.entries, `Imported ${n} gift card spend${n === 1 ? '' : 's'}`, () => {
      ctx.onImported?.({ last4, entries: result.entries });
      toast(`Imported ${n} gift card spend${n === 1 ? '' : 's'}.`);
      render();
      // The moment the card is empty is the only moment a new card starts.
      if (Math.abs(balanceNow(last4)) < 0.005) {
        toast(`Tesco gift card •••• ${last4} is at ${fmt(0)}. Do you have a new one?`);
        openNewGiftCardPrompt(ctx, last4);
      }
    });
  }

  function drawMapping() {
    put(body,
      $('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-top:12px;' },
        select('Date column', mapping.date, v => { mapping.date = v; }, '- choose -'),
        select('Amount column', mapping.amount, v => { mapping.amount = v; }, '- choose -'),
      ),
      $('div', { class: 'muted', style: 'font-size:11px;margin-top:6px;' },
        'Only these two columns are read. Every new row is recorded as a Groceries spend on the card.'),
      previewEl = $('div'),
    );
    drawPreview();
  }

  function drawPick() {
    const saved = String(card()?.last4 || '');
    const empty = Math.abs(balanceNow(saved)) < 0.005;
    put(body,
      $('p', { class: 'muted', style: 'font-size:13px;line-height:1.6;margin:12px 0 16px;' },
        'Export the transactions from your Tesco gift card (two columns: a date and an amount), then choose the CSV here. A row is skipped when a spend with the same amount already sits in your ledger within a day of its date; everything else is added as a Groceries spend.'),
      $('button', { type: 'button', class: 'btn btn-primary', onClick: () => input.click() }, iconSpan('download', 'md'), ' Choose CSV file'),
      saved ? $('div', { class: 'muted', style: 'font-size:12px;margin-top:14px;' },
        `Active card •••• ${saved} · balance ${fmt(balanceNow(saved))}.`) : null,
      empty && saved ? $('div', { style: 'margin-top:16px;padding:12px;border:1px solid var(--line);border-radius:var(--radius);' },
        $('div', { style: 'font-size:13px;font-weight:600;' }, `•••• ${saved} is at ${fmt(0)}.`),
        $('div', { class: 'muted', style: 'font-size:12px;margin-top:3px;' }, 'If you have a new card, set it up now and every new transaction maps to it.'),
        $('button', { type: 'button', class: 'btn btn-ghost', style: 'margin-top:8px;', onClick: () => openNewGiftCardPrompt(ctx, saved) }, 'Enter a new card'),
      ) : null,
      parsed ? $('div', { class: 'muted', style: 'font-size:11px;margin-top:14px;' }, fileName) : null,
    );
  }

  drawPick();
}

/**
 * The "this card is empty - do you have a new one?" prompt.
 *
 * Its own modal because it is reached from two places: the import that just
 * brought the card to zero, and the importer's own empty-card callout. Saving
 * moves the active card; unlabelled old rows are stamped with the outgoing
 * digits, so its balance stays put, and no amount changes. The new card starts
 * at zero and future imports map to it.
 */
export function openNewGiftCardPrompt(ctx, empty4) {
  const { $, toast, fmt, isTopModal, saveCard, render } = ctx;
  const bg = $('div', { class: 'modal-bg', onClick: (ev) => { if (ev.target === bg) close(); } });
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'New Tesco gift card', tabindex: '-1', style: 'max-width:420px;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);

  const close = () => { document.removeEventListener('keydown', onEsc, true); bg.remove(); };
  const onEsc = (ev) => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onEsc, true);

  const input = $('input', {
    type: 'text', inputmode: 'numeric', maxlength: '4', autocomplete: 'off', placeholder: '1234',
    'aria-label': 'New gift card last 4 digits',
    style: 'width:110px;padding:9px 10px;border:1px solid var(--accent);border-radius:var(--radius);background:transparent;color:inherit;font-family:inherit;font-size:18px;letter-spacing:.16em;text-align:center;',
  });

  const save = () => {
    const digits = input.value.replace(/\D/g, '');
    if (!/^\d{4}$/.test(digits)) { toast('Enter the last 4 digits of the new card.'); input.focus(); return; }
    saveCard(digits);
    close();
    toast(`Tesco gift card •••• ${digits} is now the active card.`);
    render();
  };
  input.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); save(); } });

  modal.append(
    $('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;' },
      $('h2', { style: 'font-family:"Space Grotesk",sans-serif;font-weight:400;font-size:24px;margin:0;' }, 'New Tesco gift card'),
      $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
    ),
    $('p', { class: 'muted', style: 'font-size:13px;line-height:1.6;margin:0 0 12px;' },
      `•••• ${empty4} is at ${fmt(0)}. If you have a new card, enter its last 4 digits - imports from now on will map to it.`),
    $('div', { style: 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, input, $('span', { class: 'muted', style: 'font-size:11px;' }, 'the four digits on the card')),
    $('div', { style: 'display:flex;gap:8px;justify-content:flex-end;margin-top:18px;' },
      $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Not yet'),
      $('button', { type: 'button', class: 'btn btn-primary', onClick: save }, 'Save card'),
    ),
  );
  queueMicrotask(() => input.focus());
}
