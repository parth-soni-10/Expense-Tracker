/**
 * A photographed receipt, read on this device.
 *
 * The parser is pure and exported so `scripts/test-receipt.mjs` can read the
 * exact rules the browser uses: find the shop, the date, the amount actually
 * paid, and the gift-card balance lines printed at the foot of the receipt.
 * The screen is one function. Nothing here is on the boot path; `app.js` reaches
 * this module only through `import()` from the Add screen.
 *
 * The photo never leaves the device. It is drawn to a temporary canvas only to
 * shrink it for the engine, previewed through one object URL that is revoked
 * when it is replaced or the modal closes, and never written to storage or sent
 * anywhere. Tesseract is vendored under `vendor/tesseract/`; the worker is
 * loaded from its real same-origin URL so the split WASM core can resolve its
 * sibling `.wasm` file (see vendor/README.md).
 *
 * The gift-card side is deliberately a comparison, not a guess. For every
 * balance line the screen shows what the per-card ledger says on the receipt's
 * date, what it will say after this receipt's spend, and the printed balance. A
 * ticked card gets a dated correction in the same `commitAdded` batch as the
 * expense, so one undo removes both. The printed balance always wins only when
 * the person leaves the tick in place.
 */

/** The shops worth naming. The method is the gift-card brand the receipt's
 *  balance line belongs to; an unknown shop still parses, but its balance is
 *  shown for information until a known store is chosen. */
import { roundMoney } from './money.js';

const RECEIPT_STORES = [
  { label: 'Lidl', method: 'LG', re: /\bLIDL\b/i },
  { label: 'Tesco', method: 'TG', re: /\bTESCO\b/i },
  { label: 'Aldi', method: 'AG', re: /\bALDI\b/i },
  { label: 'Dunnes', method: '', re: /\bDUNNES\b/i },
  { label: 'SuperValu', method: '', re: /\bSUPER\s*VALU\b/i },
  { label: 'Centra', method: '', re: /\bCENTRA\b/i },
  { label: 'Spar', method: '', re: /\bSPAR\b/i },
];

const MONTHS = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};
const pad2 = n => String(n).padStart(2, '0');
const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

/** A real calendar day, not a rolled-over one. Day-first, like an Irish till. */
function isoDay(year, month, day) {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return '';
  if (year < 100) year += 2000;
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return '';
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return '';
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** A money token from a receipt, exact to the cent, or null. Never rounds. */
export function receiptMoney(raw) {
  let s = String(raw == null ? '' : raw).replace(/€/g, ' ').replace(/\bEUR\b/gi, ' ');
  s = s.replace(/\s/g, '');
  if (!s) return null;
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) { negative = true; s = s.slice(1, -1); }
  if (s.startsWith('-')) { negative = true; s = s.slice(1); }
  s = s.replace(/[^\d.,]/g, '');
  if (!s) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    // Irish receipts use a dot decimal. A comma followed by two digits is the
    // decimal separator a reader may see; three digits is a thousands group.
    s = (s.length - lastComma - 1) === 2 ? s.replace(',', '.') : s.replace(/,/g, '');
  }
  const parts = s.split('.');
  if (parts.length > 2) {
    const decimals = parts.pop();
    s = parts.join('') + '.' + decimals;
  }
  const n = Number(s);
  if (!Number.isFinite(n) || Math.abs(n) > 1_000_000) return null;
  if (roundMoney(n) !== n) return null;
  return negative ? -n : n;
}

/** The last money-looking value on a line. Labels such as "TOTAL" often sit
 *  before an amount, and a quantity ("3 items") must never win over €12.34. */
function lastMoney(text) {
  const source = String(text == null ? '' : text).replace(/€/g, ' ');
  // A space is a thousands separator only where it joins a 1-3 digit group to
  // exactly three digits *and* a decimal follows ("1 234,56"). Without that
  // anchor the space in "****1234 12.35" would join the card number to the
  // balance printed after it, turning €12.35 into €123,412.35.
  const grouped = source.replace(/(\d{1,3})[ \u00a0](\d{3})(?=[.,]\d{2}(?!\d))/g, '$1$2');
  const matches = [...grouped.matchAll(/-?\d[\d.,]*[.,]\d{2}(?!\d)/g)];
  for (let i = matches.length - 1; i >= 0; i--) {
    const value = receiptMoney(matches[i][0]);
    if (value != null) return value;
  }
  return null;
}

function dateFromLine(line) {
  const iso = line.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return isoDay(+iso[1], +iso[2], +iso[3]);
  // Day-first for Ireland: 03/11/2026 is 3 November. A card expiry such as
  // 12/29 produces a month of 29 and is rejected rather than shifted.
  const slash = line.match(/\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})\b/);
  if (slash) return isoDay(+slash[3], +slash[2], +slash[1]);
  const named = line.match(/\b(\d{1,2})\s+(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.?\s+(\d{2,4})\b/i);
  if (named) return isoDay(+named[3], MONTHS[named[2].toUpperCase()], +named[1]);
  const monthFirst = line.match(/\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.?\s+(\d{1,2}),?\s+(\d{2,4})\b/i);
  if (monthFirst) return isoDay(+monthFirst[3], MONTHS[monthFirst[1].toUpperCase()], +monthFirst[2]);
  return '';
}

/** The receipt date. A line labelled DATE wins, then the earliest plausible
 *  date on the page; a pair of dates is usually the receipt plus an expiry. */
export function receiptDate(text, today = todayKey()) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const found = [];
  lines.forEach((line, index) => {
    const iso = dateFromLine(line);
    if (iso && iso <= today && iso >= '2000-01-01') found.push({ iso, index, labelled: /\bDATE\b/i.test(line) });
  });
  if (!found.length) return '';
  const labelled = found.filter(item => item.labelled);
  return (labelled.length ? labelled : found)[0].iso;
}

/** The amount actually paid. Subtotal, VAT, savings, gift-card balances and
 *  change are excluded; a strong label (AMOUNT DUE / GRAND TOTAL) wins, then
 *  the last plain TOTAL on the page. A TOTAL whose amount is on the next line
 *  is still read. */
export function receiptTotal(text) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const totalLabel = /\b(?:GRAND\s*TOTAL|TOTAL\s*TO\s*PAY|AMOUNT\s*DUE|BALANCE\s*DUE|TOTAL)\b/i;
  const skip = /\b(?:SUB\s*TOTAL|TOTAL\s*(?:SAVINGS?|DISCOUNT|VAT|TAX|EX\s*VAT|NET)|GIFT\s*CARD|VOUCHER|CHANGE|CASH\s*BACK|TENDER(?:ED)?|BALANCE)\b/i;
  const found = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!totalLabel.test(line) || skip.test(line)) continue;
    let value = lastMoney(line);
    let at = index;
    if (value == null && index + 1 < lines.length) {
      value = lastMoney(lines[index + 1]);
      at = index + 1;
    }
    if (value == null || value < 0) continue;
    found.push({
      value,
      index,
      strong: /\b(?:GRAND\s*TOTAL|TOTAL\s*TO\s*PAY|AMOUNT\s*DUE|BALANCE\s*DUE)\b/i.test(line),
      at,
    });
  }
  if (!found.length) return null;
  const strong = found.filter(item => item.strong);
  const pool = strong.length ? strong : found;
  return pool[pool.length - 1].value;
}

/** Four digits from a card line, masked or full. A four-digit amount without a
 *  CARD context is not a card number. */
export function receiptLast4(line) {
  const text = String(line || '');
  const masked = text.match(/(?:\*{2,}|x{2,}|X{2,}|•{2,}|\.{2,})\s*(\d{4})\b/);
  if (masked) return masked[1];
  if (!/\b(?:CARD|GIFT\s*CARD)\b/i.test(text)) return '';
  const groups = text.match(/\d[\d\s]{4,}\d/g) || [];
  for (const group of groups) {
    const digits = group.replace(/\D/g, '');
    if (digits.length >= 8) return digits.slice(-4);
  }
  const labelled = text.match(/\b(?:CARD|NO|NUMBER|ENDING|ENDS|ID)\b[^\d]{0,12}(\d{4})\b/i);
  return labelled ? labelled[1] : '';
}

/** Gift-card balances at the foot of the receipt. A balance line may carry the
 *  card, or the card may be one or two lines above/below it; one card number on
 *  the whole receipt is used when the balance line has none. Tender/payment
 *  lines are not balances, and duplicates keep the last reading. */
export function receiptGiftCards(text) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const cards = lines.map((line, index) => ({ line, index, last4: receiptLast4(line) }))
    .filter(card => card.last4);
  const onlyCard = cards.length && [...new Set(cards.map(card => card.last4))].length === 1
    ? cards[0].last4 : '';
  const found = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const upper = line.toUpperCase();
    const cardContext = /\b(?:GIFT\s*CARD|CARD\s*(?:NO|NUMBER|ENDING|ENDS|BALANCE)|REMAINING\s*BALANCE|AVAILABLE\s*BALANCE)\b/;
    const giftContext = cardContext.test(upper)
      || lines.slice(Math.max(0, index - 2), index).some(prev => cardContext.test(prev.toUpperCase()));
    if (!giftContext || !/\b(?:BALANCE|REMAINING|AVAILABLE)\b/.test(upper)) continue;
    if (/\b(?:TENDER(?:ED)?|PAYMENT|USED|SPENT|CHANGE|REFUND|VOUCHER)\b/.test(upper)) continue;
    let balance = lastMoney(line);
    let amountLine = index;
    for (let step = 1; step <= 3 && balance == null; step += 1) {
      const next = lines[index + step];
      if (!next) break;
      // A card line in the middle of a balance block is not the amount.
      if (/\b(?:GIFT\s*CARD|CARD\s*(?:NO|NUMBER|ENDING|ENDS))\b/i.test(next) && receiptLast4(next)) continue;
      balance = lastMoney(next);
      if (balance != null) amountLine = index + step;
    }
    if (balance == null || balance < 0) continue;
    let last4 = receiptLast4(line);
    if (!last4) {
      const near = cards
        .filter(card => Math.abs(card.index - index) <= 3)
        .sort((a, b) => {
          const distance = Math.abs(a.index - index) - Math.abs(b.index - index);
          if (distance) return distance;
          // A balance block usually prints its card below the label. On a tie,
          // the card after the balance belongs to it; the one above belongs to
          // the previous block.
          return (a.index > index ? 0 : 1) - (b.index > index ? 0 : 1);
        });
      last4 = near[0]?.last4 || onlyCard || '';
    }
    found.push({ last4, balance, line: amountLine === index ? line : `${line} ${lines[amountLine]}` });
  }
  const byCard = new Map();
  const unnumbered = [];
  for (const card of found) {
    if (card.last4) byCard.set(card.last4, card);
    else unnumbered.push(card);
  }
  return [...byCard.values(), ...unnumbered];
}

/**
 * Everything the screen needs from the text. Dates are day-first, amounts are
 * exact cents, and a missing field is an absent answer rather than a guess.
 */
export function parseReceiptText(text, { today = todayKey() } = {}) {
  const raw = String(text || '');
  const store = RECEIPT_STORES.find(entry => entry.re.test(raw)) || null;
  const giftCards = receiptGiftCards(raw);
  const warnings = [];
  const total = receiptTotal(raw);
  const date = receiptDate(raw, today);
  if (total == null) warnings.push('No total was found - enter it below.');
  if (!date) warnings.push('No receipt date was found - today is used.');
  if (giftCards.some(card => !card.last4)) warnings.push('A gift-card balance was found without the card’s last 4 digits.');
  return {
    store: store?.label || '',
    storeMethod: store?.method || '',
    date,
    total,
    giftCards,
    warnings,
  };
}

/** A known shop name -> its gift-card method. Used when the store field is
 *  corrected by hand after the read. */
function storeMethodFor(name) {
  const wanted = String(name || '').trim().toLowerCase();
  return RECEIPT_STORES.find(entry => entry.label.toLowerCase() === wanted)?.method || '';
}

const isGiftMethod = id => ['TG', 'LG', 'AG'].includes(id);

/**
 * The screen: pick/take a photo, run the vendored engine on a downscaled copy,
 * then show the parsed fields and the per-card comparison. Every field is
 * editable, because OCR is a first draft. The photo preview and the OCR text
 * remain in this modal only; closing revokes the preview URL.
 */
export function openReceiptScan(ctx) {
  const {
    $, iconSpan, toast, fmt, friendlyDate, isTopModal, uid, nowIso,
    commitAdded, render, loadVendor, today, methodShort,
    methods = [], categories = [], balanceFor, setGiftCard,
  } = ctx;

  const bg = $('div', { class: 'modal-bg', onClick: (ev) => { if (ev.target === bg) close(); } });
  const modal = $('div', {
    class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Scan a receipt',
    tabindex: '-1', style: 'max-width:760px;',
  });
  bg.appendChild(modal);
  document.body.appendChild(bg);

  let runId = 0;
  let worker = null;
  let previewUrl = '';
  let form = null;

  const close = () => {
    runId += 1;
    if (worker) {
      const dying = worker;
      worker = null;
      try { void dying.terminate(); } catch { /* already gone */ }
    }
    clearPreview();
    document.removeEventListener('keydown', onEsc, true);
    bg.remove();
  };
  const onEsc = (ev) => {
    if (ev.key === 'Escape') {
      if (!isTopModal(bg)) return;
      ev.preventDefault();
      close();
    }
  };
  document.addEventListener('keydown', onEsc, true);

  const header = $('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:var(--space-3);margin-bottom:var(--space-2);' },
    $('div', null,
      $('h2', { style: 'font-family:"Space Grotesk",sans-serif;font-weight:400;font-size:var(--text-2xl);margin:0;' }, 'Scan a receipt'),
      $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:2px;' }, 'Tesco, Lidl or Aldi · the photo stays on this device'),
    ),
    $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
  );

  const preview = $('div', { style: 'display:flex;align-items:center;justify-content:center;min-height:120px;border:1px dashed var(--line);border-radius:var(--radius);overflow:hidden;background:var(--bg);' });
  const clearPreview = () => {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      previewUrl = '';
    }
    preview.replaceChildren($('div', { class: 'muted', style: 'font-size:var(--text-xs);padding:var(--space-4);text-align:center;' }, 'No photo yet.'));
  };
  clearPreview();

  const takeInput = $('input', {
    type: 'file', accept: 'image/*', capture: 'environment', style: 'display:none;',
    'aria-label': 'Take a receipt photo',
  });
  const chooseInput = $('input', {
    type: 'file', accept: 'image/*', style: 'display:none;',
    'aria-label': 'Choose a receipt photo',
  });
  const status = $('div', { class: 'muted', style: 'font-size:var(--text-xs);min-height:18px;margin-top:var(--space-2);' });
  const resultsHost = $('div', { style: 'margin-top:14px;' });
  const picker = $('div', { style: 'display:flex;gap:var(--space-2);flex-wrap:wrap;margin-top:14px;' },
    $('button', { type: 'button', class: 'btn btn-primary', style: 'font-size:var(--text-xs);', onClick: () => takeInput.click() }, iconSpan('photo', 'sm'), ' Take photo'),
    $('button', { type: 'button', class: 'btn btn-ghost', style: 'font-size:var(--text-xs);', onClick: () => chooseInput.click() }, iconSpan('download', 'sm'), ' Choose photo'),
  );

  modal.append(header,
    $('p', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.55;margin:0 0 10px;' },
      'Take a clear photo of the whole receipt. The total, date, shop and any gift-card balances are filled in below for you to check against the photo.'),
    preview, picker, status, resultsHost, takeInput, chooseInput);

  const setStatus = (text, tone = '') => {
    status.textContent = text || '';
    status.style.color = tone === 'error' ? 'var(--negative)' : '';
  };

  /** A smaller copy for the engine. The original photo is untouched; this blob
   *  exists only for the duration of the read. */
  async function prepareImage(file) {
    if (typeof createImageBitmap !== 'function') return file;
    let bitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      return file;
    }
    try {
      const max = 2200;
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#FFFFFF';
      context.fillRect(0, 0, canvas.width, canvas.height);
      try { context.filter = 'grayscale(1) contrast(1.4)'; } catch { /* older canvas */ }
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return await new Promise((resolve) => {
        canvas.toBlob(blob => resolve(blob || file), 'image/png');
      });
    } catch {
      return file;
    } finally {
      bitmap.close?.();
    }
  }

  async function ensureTesseract() {
    if (window.Tesseract) return window.Tesseract;
    await loadVendor('tesseract', { js: 'vendor/tesseract/tesseract.min.js' });
    if (!window.Tesseract) throw new Error('The OCR engine did not load.');
    return window.Tesseract;
  }

  async function readPhoto(file) {
    const myRun = ++runId;
    if (worker) {
      const old = worker;
      worker = null;
      try { void old.terminate(); } catch { /* gone */ }
    }
    setStatus('Preparing the photo…');
    resultsHost.replaceChildren();
    try {
      const image = await prepareImage(file);
      if (myRun !== runId) return;
      setStatus('Loading the reader…');
      const Tesseract = await ensureTesseract();
      if (myRun !== runId) return;
      const origin = window.location.origin;
      const nextWorker = await Tesseract.createWorker('eng', 1, {
        workerPath: `${origin}/vendor/tesseract/worker.min.js`,
        corePath: `${origin}/vendor/tesseract`,
        langPath: `${origin}/vendor/tesseract`,
        // A blob worker cannot resolve the split core's relative .wasm URL.
        workerBlobURL: false,
        logger: (m) => {
          if (myRun !== runId || !m) return;
          if (m.status === 'recognizing text' && typeof m.progress === 'number') {
            setStatus(`Reading the receipt… ${Math.round(m.progress * 100)}%`);
          } else if (m.status) {
            setStatus(`${m.status[0].toUpperCase()}${m.status.slice(1)}…`);
          }
        },
      });
      if (myRun !== runId) { try { void nextWorker.terminate(); } catch { /* gone */ } return; }
      worker = nextWorker;
      try { await worker.setParameters({ tessedit_pageseg_mode: '4' }); } catch { /* older engine */ }
      setStatus('Reading the receipt…');
      const { data } = await worker.recognize(image);
      if (myRun !== runId) return;
      const text = String(data?.text || '');
      drawResults(text, Number.isFinite(data?.confidence) ? data.confidence : null);
    } catch (err) {
      if (myRun !== runId) return;
      console.warn('Receipt photo could not be read:', err);
      drawResults('', null, 'The photo could not be read. You can still enter the figures below.');
    } finally {
      if (myRun === runId && worker) {
        const dying = worker;
        worker = null;
        try { await dying.terminate(); } catch { /* gone */ }
      }
    }
  }

  function showPreview(file) {
    clearPreview();
    previewUrl = URL.createObjectURL(file);
    preview.replaceChildren($('img', {
      src: previewUrl, alt: 'Receipt photo to check', style: 'display:block;max-width:100%;max-height:340px;object-fit:contain;',
    }));
  }

  function handleFile(input) {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (!String(file.type || '').startsWith('image/')) { toast('Choose a photo of the receipt.'); return; }
    if (file.size > 25 * 1024 * 1024) { toast('That photo is too large (over 25 MB).'); return; }
    showPreview(file);
    void readPhoto(file);
  }
  takeInput.addEventListener('change', () => handleFile(takeInput));
  chooseInput.addEventListener('change', () => handleFile(chooseInput));

  function drawResults(text, confidence, error = '') {
    const parsed = parseReceiptText(text, { today: today() });
    const methodIds = methods.map(method => method.id);
    const fallbackCard = parsed.giftCards.find(card => card.last4 && card.balance != null);
    const preferred = (fallbackCard && parsed.storeMethod && methodIds.includes(parsed.storeMethod))
      ? parsed.storeMethod
      : (methodIds.includes('AIB') ? 'AIB' : (methodIds[0] || ''));
    const defaultCategory = categories.some(category => category.id === 'gro') ? 'gro' : (categories[0]?.id || 'misc');
    form = {
      store: parsed.store,
      date: parsed.date || today(),
      total: parsed.total != null ? parsed.total.toFixed(2) : '',
      details: 'Groceries',
      method: preferred,
      category: defaultCategory,
      paidCard: '',
      cards: parsed.giftCards.map(card => ({
        last4: card.last4,
        printed: card.balance != null ? card.balance.toFixed(2) : '',
        update: !!(card.last4 && parsed.storeMethod && card.balance != null),
      })),
    };

    const field = (label, control) => $('label', { style: 'display:flex;flex-direction:column;gap:var(--space-1);min-width:0;' },
      $('span', { class: 'eyebrow', style: 'font-size:var(--text-xs);' }, label), control);
    const inputStyle = 'width:100%;font:inherit;font-size:var(--text-sm);padding:var(--space-2) 10px;border:1px solid var(--line);border-radius:var(--radius);background:transparent;color:inherit;';
    const storeInput = $('input', { type: 'text', value: form.store, placeholder: 'Lidl', 'aria-label': 'Receipt store', autocomplete: 'off', style: inputStyle });
    const dateInput = $('input', { type: 'date', value: form.date, 'aria-label': 'Receipt date', style: inputStyle });
    const totalInput = $('input', { type: 'text', inputmode: 'decimal', value: form.total, placeholder: '0.00', 'aria-label': 'Receipt total', autocomplete: 'off', style: inputStyle });
    const detailsInput = $('input', { type: 'text', value: form.details, 'aria-label': 'Receipt description', autocomplete: 'off', style: inputStyle });
    const methodSelect = $('select', { 'aria-label': 'Receipt account', style: inputStyle });
    for (const method of methods) methodSelect.append($('option', { value: method.id, selected: method.id === form.method ? 'selected' : null }, method.label));
    const categorySelect = $('select', { 'aria-label': 'Receipt category', style: inputStyle });
    for (const category of categories) categorySelect.append($('option', { value: category.id, selected: category.id === form.category ? 'selected' : null }, category.label));

    const paidWrap = $('div', { style: 'display:flex;flex-direction:column;gap:var(--space-1);' });
    const paidSelect = $('select', { 'aria-label': 'Gift card used for this receipt', style: inputStyle });

    const cardHost = $('div', { style: 'display:flex;flex-direction:column;gap:var(--space-2);' });
    const cardViews = form.cards.map((card, index) => {
      const last4Input = $('input', { type: 'text', inputmode: 'numeric', maxlength: '4', value: card.last4, placeholder: '1234', 'aria-label': `Gift card ${index + 1} last 4 digits`, style: `${inputStyle}width:90px;text-align:center;letter-spacing:.1em;` });
      const printedInput = $('input', { type: 'text', inputmode: 'decimal', value: card.printed, placeholder: '0.00', 'aria-label': `Gift card ${index + 1} printed balance`, style: `${inputStyle}width:110px;text-align:right;` });
      const updateInput = $('input', { type: 'checkbox', checked: card.update ? 'checked' : null, 'aria-label': `Update gift card ${index + 1} balance` });
      const summary = $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' });
      last4Input.addEventListener('input', () => {
        card.last4 = last4Input.value.replace(/\D/g, '').slice(0, 4);
        if (last4Input.value !== card.last4) last4Input.value = card.last4;
        refresh();
      });
      printedInput.addEventListener('input', () => { card.printed = printedInput.value; refresh(); });
      updateInput.addEventListener('change', () => { card.update = updateInput.checked; refresh(); });
      cardHost.append($('div', { style: 'border:1px solid var(--line);border-radius:var(--radius);padding:10px var(--space-3);display:flex;flex-direction:column;gap:7px;' },
        $('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;' },
          $('span', { style: 'font-size:var(--text-xs);font-weight:600;' }, `Gift card${card.last4 ? ` •${card.last4}` : ''}`),
          $('label', { style: 'display:inline-flex;align-items:center;gap:6px;font-size:var(--text-xs);color:var(--muted);' }, updateInput, 'Update to the receipt'),
        ),
        $('div', { style: 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' },
          $('label', { style: 'font-size:var(--text-xs);color:var(--muted);display:inline-flex;align-items:center;gap:5px;' }, 'Card', last4Input),
          $('label', { style: 'font-size:var(--text-xs);color:var(--muted);display:inline-flex;align-items:center;gap:5px;' }, 'Receipt balance', printedInput),
        ),
        summary,
      ));
      return { card, last4Input, printedInput, updateInput, summary };
    });

    const syncPaidCard = () => {
      const choices = cardViews
        .map(view => ({ last4: view.card.last4, method: storeMethodFor(storeInput.value) || parsed.storeMethod || '' }))
        .filter(card => card.last4 && card.method === form.method && isGiftMethod(form.method));
      if (!choices.some(card => card.last4 === form.paidCard)) form.paidCard = choices[0]?.last4 || '';
      paidSelect.replaceChildren();
      for (const card of choices) paidSelect.append($('option', { value: card.last4, selected: card.last4 === form.paidCard ? 'selected' : null }, `••${card.last4}`));
      paidWrap.style.display = choices.length ? '' : 'none';
      paidWrap.replaceChildren($('div', { style: 'display:flex;flex-direction:column;gap:var(--space-1);' },
        $('span', { class: 'eyebrow', style: 'font-size:var(--text-xs);' }, 'Card used'),
        paidSelect,
        $('span', { class: 'muted', style: 'font-size:var(--text-xs);' }, 'The expense and the balance correction stay on this card.'),
      ));
    };

    const refresh = () => {
      form.store = storeInput.value.trim();
      form.date = dateInput.value;
      form.total = totalInput.value;
      form.details = detailsInput.value;
      form.method = methodSelect.value;
      form.category = categorySelect.value;
      form.paidCard = paidSelect.value || form.paidCard;
      syncPaidCard();
      const total = receiptMoney(form.total);
      const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(form.date);
      addBtn.disabled = !(total != null && total > 0 && dateOk && form.method);
      for (const view of cardViews) {
        const method = storeMethodFor(form.store) || parsed.storeMethod || '';
        view.card.method = method;
        const printed = receiptMoney(view.card.printed);
        const last4Ok = /^\d{4}$/.test(view.card.last4);
        view.updateInput.disabled = !(isGiftMethod(method) && last4Ok && printed != null);
        if (view.updateInput.disabled) view.card.update = false;
        if (!method) {
          view.summary.textContent = 'Choose Tesco, Lidl or Aldi in the store field to compare this card.';
        } else if (!last4Ok) {
          view.summary.textContent = 'Enter the last 4 digits printed on the card.';
        } else if (printed == null) {
          view.summary.textContent = 'Enter the balance printed on the receipt.';
        } else {
          const before = Number(balanceFor(method, view.card.last4, form.date)) || 0;
          const spentHere = form.method === method && form.paidCard === view.card.last4 ? (total || 0) : 0;
          const after = roundMoney(before - spentHere);
          const correction = roundMoney(printed - after);
          view.summary.textContent = `App on ${friendlyDate(form.date)}: ${fmt(before)} · after this receipt: ${fmt(after)} · printed: ${fmt(printed)} · correction: ${fmt(correction)}`;
          view.updateInput.disabled = false;
        }
      }
      syncPaidCard();
    };

    storeInput.addEventListener('input', refresh);
    dateInput.addEventListener('change', refresh);
    totalInput.addEventListener('input', refresh);
    detailsInput.addEventListener('input', refresh);
    methodSelect.addEventListener('change', refresh);
    categorySelect.addEventListener('change', refresh);
    paidSelect.addEventListener('change', () => { form.paidCard = paidSelect.value; refresh(); });

    const addBtn = $('button', { type: 'button', class: 'btn btn-primary', onClick: add }, 'Add expense');
    const result = $('div', null,
      $('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:var(--space-2);' },
        $('div', { class: 'eyebrow' }, 'Check the figures'),
        confidence != null ? $('span', { class: 'muted', style: 'font-size:var(--text-xs);' }, `Reader confidence ${Math.round(confidence)}%`) : null,
      ),
      $('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;' },
        field('Store', storeInput),
        field('Date', dateInput),
        field('Total', totalInput),
        field('Description', detailsInput),
        field('Account', methodSelect),
        field('Category', categorySelect),
        paidWrap,
      ),
      form.cards.length ? $('div', { style: 'margin-top:var(--space-3);' },
        $('div', { class: 'eyebrow', style: 'margin-bottom:6px;' }, 'Gift card balances on this receipt'),
        cardHost,
        $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:5px;' }, 'A ticked card gets a correction dated to this receipt, in the same undo as the expense.'),
      ) : null,
      parsed.warnings.length ? $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;margin-top:var(--space-2);' }, parsed.warnings.join(' ')) : null,
      error ? $('div', { style: 'font-size:var(--text-xs);color:var(--negative);margin-top:var(--space-2);' }, error) : null,
      $('div', { style: 'display:flex;justify-content:flex-end;gap:var(--space-2);margin-top:14px;' },
        $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel'),
        addBtn,
      ),
      $('details', { style: 'margin-top:10px;' },
        $('summary', { class: 'muted', style: 'font-size:var(--text-xs);cursor:pointer;' }, 'Receipt text'),
        $('pre', { style: 'white-space:pre-wrap;font-size:var(--text-xs);line-height:1.45;max-height:180px;overflow:auto;margin:6px 0 0;color:var(--muted);' }, text || 'No text was read.'),
      ),
    );
    resultsHost.replaceChildren(result);
    refresh();
    setStatus(text ? 'Check the figures against the photo, then add the expense.' : 'Enter the figures manually, then add the expense.');
    queueMicrotask(() => storeInput.focus());

    function add() {
      const total = receiptMoney(totalInput.value);
      if (total == null || total <= 0) { toast('Enter the receipt total.'); totalInput.focus(); return; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput.value)) { toast('Choose the receipt date.'); dateInput.focus(); return; }
      if (!form.method) { toast('Choose the account that paid.'); methodSelect.focus(); return; }
      const date = dateInput.value;
      const details = detailsInput.value.trim() || 'Groceries';
      const entries = [{
        id: uid(), createdAt: nowIso(), date,
        type: 'expense', category: form.category,
        details, amount: total, method: form.method,
        ...(isGiftMethod(form.method) && form.paidCard ? { giftCard: form.paidCard } : {}),
        note: form.store ? `Scanned receipt · ${form.store}` : 'Scanned receipt',
      }];
      const updates = [];
      for (const view of cardViews) {
        if (!view.card.update) continue;
        const method = view.card.method;
        const last4 = view.card.last4;
        const printed = receiptMoney(view.card.printed);
        if (!isGiftMethod(method) || !/^\d{4}$/.test(last4) || printed == null) continue;
        const before = Number(balanceFor(method, last4, date)) || 0;
        const spentHere = form.method === method && form.paidCard === last4 ? total : 0;
        const after = roundMoney(before - spentHere);
        const correction = roundMoney(printed - after);
        if (Math.abs(correction) < 0.005) { updates.push({ method, last4 }); continue; }
        entries.push({
          id: uid(), createdAt: nowIso(), date,
          type: correction > 0 ? 'credit' : 'expense', category: 'misc',
          details: `${methodShort(method)} balance`, amount: Math.abs(correction),
          method, giftCard: last4, note: `Receipt balance · ${last4}`,
        });
        updates.push({ method, last4 });
      }
      commitAdded(entries, 'Scanned receipt', () => {
        for (const update of updates) {
          if (update.method === 'TG' || update.method === 'LG') setGiftCard(update.method, update.last4);
        }
        toast(entries.length > 1 ? 'Receipt saved with a gift-card balance correction.' : 'Receipt saved.');
        close();
        render();
      });
    }
  }
}
