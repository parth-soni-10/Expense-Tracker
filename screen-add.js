/* ============================================================
   screen-add.js - the #add screen: quick capture, the live
   natural-language preview, voice input and the folded structured
   form.

   Split out of app.js's god screens without changing what it draws.
   It reaches back into app.js for the shell's helpers through the
   export block app.js keeps for it; `state` is a live binding.
   ============================================================ */

import {
  $, state, openReceiptScan, iconSpan, parseNaturalLanguage, methodShort,
  fmt, friendlyDate, categoryLabel, toast, quickEntryLegs, magicEntryPreview, cashAutoFollow,
  commitAdded, isNarrow, formView, takePendingShare,
} from './app.js';

export function screenAdd() {
  const c = $('section', { class: 'page-section add-flow', 'aria-label': 'New entry' });
  c.appendChild($('div', { class: 'page-title-row add-flow-heading' },
    $('div', null,
      $('h1', { class: 'page-title' }, 'New entry'),
    ),
  ));

  // A receipt is the one capture path outside quick entry: the photo is read
  // locally and every parsed figure is shown for checking before it is saved.
  c.appendChild($('div', { class: 'card', style: 'max-width:540px;margin:0 auto var(--space-6);display:flex;align-items:center;justify-content:space-between;gap:var(--space-4);flex-wrap:wrap;' },
    $('div', { style: 'min-width:0;' },
      $('div', { class: 'card-title' }, 'From a photo'),
      $('div', { class: 'muted card-sub' }, 'Read a Tesco, Lidl or Aldi receipt.'),
    ),
    $('button', { type: 'button', class: 'btn btn-ghost', onClick: () => { void openReceiptScan(); } }, iconSpan('photo', 'sm'), 'Scan receipt'),
  ));

  // Natural-language and structured voice entry. The preview is a live parse:
  // a gentle on-ramp hint when empty, the parser's guidance when it can't find
  // an amount, and the fully resolved entry the moment it can.
  const quickPreview = $('div', { class: 'muted', role: 'status', 'aria-live': 'polite', style: 'font-size:var(--text-xs);min-height:18px;margin-bottom:10px;' });
  let addQuickButton = null;
  const setAddQuickButton = (preview, hasText) => {
    if (!addQuickButton) return;
    if (!hasText) { addQuickButton.disabled = true; addQuickButton.textContent = 'Add entry'; return; }
    if (!preview || preview.good.length === 0) {
      const failed = preview?.failed?.length || 0;
      addQuickButton.disabled = true;
      addQuickButton.textContent = failed === 1 ? 'Fix line first' : `Fix ${failed} lines first`;
      return;
    }
    addQuickButton.disabled = false;
    addQuickButton.textContent = preview.good.length > 1 ? `Add ${preview.good.length} entries` : 'Add entry';
  };
  // Live detection chips - each part of the grammar lights up the moment the
  // parser resolves it, so the input teaches itself as you type.
  const detectRow = $('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;margin:0 0 var(--space-2);' });
  const detectParts = ['Amount', 'Category', 'Account', 'Date'].map(name => {
    const el = $('span', { class: 'quick-detect-chip', 'aria-hidden': 'true', style: 'display:inline-flex;align-items:center;gap:5px;font-size:var(--text-xs);letter-spacing:0;text-transform:none;font-weight:600;padding:var(--space-1) 10px;border-radius:var(--radius-pill);border:1px solid var(--line);color:var(--muted);transition:border-color .15s,color .15s,background .15s;' }, name);
    detectRow.append(el);
    return { name, el };
  });
  const syncDetectChips = (parsed) => {
    const ok = {
      Amount: !!(parsed && Number.isFinite(parsed.amount) && parsed.amount > 0),
      Category: !!(parsed && parsed.category),
      Account: !!(parsed && parsed.method),
      Date: !!(parsed && parsed.date),
    };
    for (const d of detectParts) {
      const good = ok[d.name];
      d.el.style.color = good ? 'var(--accent)' : 'var(--muted)';
      d.el.style.borderColor = good ? 'var(--accent)' : 'var(--line)';
      d.el.style.background = good ? 'var(--accent-soft)' : 'transparent';
      d.el.replaceChildren(...(good ? [iconSpan('check-circle', 'sm')] : []), $('span', {}, d.name));
    }
  };
  const renderQuickPreview = (text) => {
    const preview = magicEntryPreview(text);
    const hasText = String(text || '').trim().length > 0;
    quickPreview.replaceChildren();
    quickPreview.style.color = '';
    if (!hasText) {
      quickPreview.textContent = 'Start with an amount - put each entry on its own line.';
      syncDetectChips(null);
      setAddQuickButton(null, false);
      return;
    }
    const single = preview.lines.length === 1 ? preview.rows[0] : null;
    if (single) {
      if (!single.ok) {
        quickPreview.textContent = single.error;
        quickPreview.style.color = 'var(--negative)';
        syncDetectChips(null);
        setAddQuickButton(preview, true);
        return;
      }
      const parsed = single.parsed;
      syncDetectChips(parsed);
      // A transfer never touches the budget, so the note only makes sense on a
      // spending/income entry.
      const budgetNote = parsed.budgetExcluded && parsed.type !== 'transfer' ? ', excluded from budget' : '';
      quickPreview.textContent = parsed.type === 'transfer'
        ? `Transfer, ${methodShort(parsed.transfer.from)} to ${methodShort(parsed.transfer.to)}, ${fmt(parsed.amount)}, ${parsed.details}, ${friendlyDate(parsed.date)}`
        : (parsed.split && parsed.split.length >= 2
          ? `${parsed.type === 'credit' ? 'Income' : 'Expense'}, ${fmt(parsed.amount)}, ${parsed.details}, ${categoryLabel(parsed.category)}, split ${parsed.split.map(s => `${fmt(s.amount)} ${methodShort(s.method)}`).join(' + ')}, ${friendlyDate(parsed.date)}${budgetNote}`
          : `${parsed.type === 'credit' ? 'Income' : 'Expense'}, ${fmt(parsed.amount)}, ${parsed.details}, ${categoryLabel(parsed.category)}, ${methodShort(parsed.method)}, ${friendlyDate(parsed.date)}${budgetNote}`);
      setAddQuickButton(preview, true);
      return;
    }
    syncDetectChips(preview.ok ? { amount: preview.total, category: true, method: true, date: true } : null);
    const summary = $('div', { class: 'magic-preview-summary' },
      $('span', null, preview.failed.length
        ? `${preview.good.length} of ${preview.lines.length} lines ready`
        : `${preview.good.length} entries`),
      $('span', { class: 'magic-preview-total' }, `Total ${fmt(preview.total)}`),
    );
    const rows = $('ul', { class: 'magic-preview-lines' },
      ...preview.rows.map(row => row.ok
        ? $('li', { class: 'magic-preview-line' },
            $('span', { class: 'magic-preview-line-no' }, `Line ${row.lineNo}`),
            $('span', { class: 'magic-preview-line-amount' }, fmt(row.amount)),
            $('span', { class: 'magic-preview-line-desc' }, row.description || 'Entry'),
            $('span', { class: 'magic-preview-line-cat' }, categoryLabel(row.category)))
        : $('li', { class: 'magic-preview-line is-bad' },
            $('span', { class: 'magic-preview-line-no' }, `Line ${row.lineNo}`),
            $('span', { class: 'magic-preview-line-desc' }, row.text),
            $('span', { class: 'magic-preview-line-error' }, row.error))),
    );
    quickPreview.append(summary, rows);
    setAddQuickButton(preview, true);
  };
  const quickInput = $('textarea', { id: 'f-quick', placeholder: 'Try: 5 coffee on line one, 12 lunch on line two', 'aria-label': 'Natural-language entry', rows: '3', style: 'width:100%;font-size:var(--text-sm);margin-bottom:var(--space-2);', onInput: (e) => renderQuickPreview(e.target.value) });
  const quickExamples = [
    { label: 'coffee 3.50 cash', hint: 'paid in cash' },
    { label: 'groceries 24: 10 cash, 14 revolut', hint: 'split payment' },
    { label: 'tesco shop 6: 2 aldi, 4 revolut', hint: 'split across a gift card and an account' },
    { label: 'tesco load 20 from revolut', hint: 'top up a gift card' },
    { label: 'rent 850 from AIB', hint: 'a bill from an account' },
    { label: 'car repair 240 exclude', hint: 'leave it out of the budget' },
    { label: 'transfer 50 AIB Revolut', hint: 'move money between accounts' },
  ];

  const quickChips = $('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;' },
    ...quickExamples.map(ex => $('button', { type: 'button', class: 'quick-chip', 'aria-label': `Example: ${ex.label} (${ex.hint})`, onClick: () => {
      quickInput.value = ex.label;
      renderQuickPreview(quickInput.value);
      quickInput.focus();
    } }, ex.label)),
  );
  // A line shared into the app (share_target) lands here, once: the screen may
  // not have existed when it arrived (the app can be locked at that point), and
  // the pending line is cleared as it is consumed so no re-render can prefill it
  // twice. Nothing is stored  the preview names what the line will become and
  // the user still presses Add.
  const shared = takePendingShare();
  if (shared) {
    quickInput.value = shared;
    renderQuickPreview(shared);
    queueMicrotask(() => { if (quickInput.isConnected) quickInput.focus(); });
    toast('Shared into the quick entry - check the preview, then Add.');
  }
  const addQuick = () => {
    const preview = magicEntryPreview(quickInput.value);
    if (!preview.lines.length) { toast('Describe an entry first.'); quickInput.focus(); return; }
    if (preview.good.length === 0) {
      const bad = preview.failed[0];
      toast(`Line ${bad.lineNo}: ${bad.error} Fix it before adding.`);
      quickInput.focus();
      return;
    }
    const skipped = preview.failed.length
      ? ` Skipped line${preview.failed.length === 1 ? '' : 's'} ${preview.failed.map(f => f.lineNo).join(', ')}.`
      : '';
    if (preview.good.length === 1) {
      const parsed = preview.good[0].parsed;
      const legs = quickEntryLegs(parsed);
      const isTransfer = parsed.type === 'transfer';
      const isSplit = legs.length > 1 && !isTransfer;
      const single = legs.length === 1 ? legs[0] : null;
      if (single?.method === 'Cash') cashAutoFollow();
      const label = isTransfer ? `${parsed.details} transfer`
        : isSplit ? `${parsed.details} split payment`
        : (single.details || 'entry');
      commitAdded(legs, label, () => {
        toast((isTransfer ? 'Gift card loaded - transfer created from your description.'
          : isSplit ? 'Split payment created from your description.'
          : 'Entry created from your description.') + skipped);
        location.hash = '#dashboard';
      });
      return;
    }
    const legs = preview.good.flatMap(line => quickEntryLegs(line.parsed));
    if (legs.some(leg => leg.method === 'Cash')) cashAutoFollow();
    commitAdded(legs, `${preview.good.length} entries`, () => {
      toast(`${preview.good.length} entries added from your description.${skipped}`);
      location.hash = '#dashboard';
    });
  };
  const restoreVoiceLabel = () => { voiceInputBtn.textContent = ''; voiceInputBtn.append(iconSpan('mic', 'sm'), ' Voice'); };
  const voiceInputBtn = $('button', { type: 'button', class: 'btn btn-ghost', style: 'font-size:var(--text-xs);', onClick: () => {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) { toast('Voice input is not supported in this browser.'); return; }
    const recognition = new Recognition();
    recognition.lang = 'en-IE'; recognition.interimResults = false; recognition.maxAlternatives = 1;
    voiceInputBtn.textContent = 'Listening…'; voiceInputBtn.disabled = true;
    recognition.onresult = ev => { quickInput.value = ev.results[0][0].transcript; quickInput.dispatchEvent(new Event('input')); };
    recognition.onerror = () => toast('Could not hear that. Try again.');
    recognition.onend = () => { restoreVoiceLabel(); voiceInputBtn.disabled = false; };
    recognition.start();
  } }, iconSpan('mic', 'sm'), ' Voice');
  addQuickButton = $('button', { type: 'button', class: 'btn btn-primary magic-add-btn', disabled: true, onClick: addQuick }, 'Add entry');
  renderQuickPreview(quickInput.value);
  const quickCard = $('div', { class: 'card', style: 'max-width:540px;margin:0 auto var(--space-6);' },
    $('div', { class: 'card-title', style: 'margin-bottom:var(--space-4);' }, 'Quick entry'),
    quickChips,
    quickInput,
    detectRow,
    quickPreview,
    $('div', { style: 'display:flex;justify-content:flex-end;gap:var(--space-2);' }, voiceInputBtn, addQuickButton),
  );
  // The screen the route focuses while the structured form is folded away.
  quickCard.dataset.routeInitialFocus = 'true';
  quickCard.dataset.firstFocus = 'f-quick';
  c.appendChild(quickCard);

  const form = formView({
    onSubmit: (entryOrEntries) => {
      const entries = Array.isArray(entryOrEntries) ? entryOrEntries : [entryOrEntries];
      const label = entries.length > 1 ? `${entries.length} entries` : (entries[0].details || 'entry');
      commitAdded(entries, label, () => {
        toast(entries.length > 1 ? `Saved ${entries.length} entries.` : 'Saved.');
        location.hash = '#dashboard';
      });
    },
  });
  // Two full forms stacked made #add read as two screens. Quick entry is the
  // surface; the structured form is the same component, one tap down, folded
  // out of the tab order and out of the audit until it is asked for. Nothing
  // is discarded on the way - the fold only hides it.
  const structured = $('div', { id: 'add-structured', style: 'display:none;' }, form);
  const moreBtn = $('button', {
    type: 'button', class: 'btn btn-ghost',
    style: 'display:flex;max-width:540px;width:100%;margin:0 auto var(--space-6);justify-content:center;',
    'aria-expanded': 'false', 'aria-controls': 'add-structured',
    onClick: () => {
      const open = structured.style.display !== 'none';
      structured.style.display = open ? 'none' : '';
      moreBtn.setAttribute('aria-expanded', open ? 'false' : 'true');
      moreBtn.textContent = open ? 'More options' : 'Fewer options';
      if (!open) {
        const first = form.querySelector(`#${form.dataset.firstFocus || 'f-amount'}`);
        if (first) first.focus({ preventScroll: true });
      }
    },
  }, 'More options');
  c.appendChild(moreBtn);
  c.appendChild(structured);
  return c;
}
