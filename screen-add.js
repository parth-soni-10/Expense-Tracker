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
  fmt, friendlyDate, categoryLabel, toast, quickEntryLegs, cashAutoFollow,
  commitAdded, isNarrow, formView, takePendingShare,
} from './app.js';

export function screenAdd() {
  const c = $('section', { class: 'page-section add-flow', 'aria-label': 'New entry' });
  c.appendChild($('div', { class: 'page-title-row add-flow-heading' },
    $('div', null,
      $('div', { class: 'eyebrow' }, 'Quick capture'),
      $('h1', { class: 'page-title' }, 'New entry'),
      $('p', { class: 'muted page-lede' }, 'Start with the amount. The rest takes seconds.'),
    ),
  ));

  if (state.entries.length === 0) {
    c.appendChild($('div', { class: 'card', style: 'max-width:540px;margin:0 auto 20px;padding:20px 16px;text-align:center;' },
      $('div', { class: 'serif', style: 'font-size:19px;' }, 'You’re starting fresh.'),
      $('div', { class: 'muted', style: 'font-size:12px;margin-top:4px;' }, 'Every tracker begins with one entry. Add your first one below - the quick field understands plain English.'),
    ));
  }

  // A receipt is the one capture path outside quick entry: the photo is read
  // locally and every parsed figure is shown for checking before it is saved.
  c.appendChild($('div', { class: 'card', style: 'max-width:540px;margin:0 auto 20px;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;' },
    $('div', { style: 'min-width:0;' },
      $('div', { class: 'eyebrow' }, 'From a photo'),
      $('div', { class: 'muted', style: 'font-size:12px;margin-top:2px;' }, 'Read a Tesco, Lidl or Aldi receipt, including the gift-card balances.'),
    ),
    $('button', { type: 'button', class: 'btn btn-primary', style: 'font-size:12px;', onClick: () => { void openReceiptScan(); } }, iconSpan('photo', 'sm'), ' Scan receipt'),
  ));

  // Natural-language and structured voice entry. The preview is a live parse:
  // a gentle on-ramp hint when empty, the parser's guidance when it can't find
  // an amount, and the fully resolved entry the moment it can.
  const quickPreview = $('div', { class: 'muted', style: 'font-size:12px;min-height:18px;margin-bottom:10px;' });
  // Live detection chips - each part of the grammar lights up the moment the
  // parser resolves it, so the input teaches itself as you type.
  const detectRow = $('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px;' });
  const detectParts = ['Amount', 'Category', 'Account', 'Date'].map(name => {
    const el = $('span', { class: 'quick-detect-chip', 'aria-hidden': 'true', style: 'display:inline-flex;align-items:center;gap:5px;font-size:10px;letter-spacing:.06em;text-transform:uppercase;font-weight:600;padding:4px 10px;border-radius:999px;border:1px solid var(--line);color:var(--muted);transition:border-color .15s,color .15s,background .15s;' }, name);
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
      d.el.innerHTML = '';
      d.el.append(good ? iconSpan('check-circle', 'sm') : $('span', { 'aria-hidden': 'true', style: 'font-size:9px;line-height:1;' }, '·'), $('span', {}, ' ' + d.name));
    }
  };
  const renderQuickPreview = (text) => {
    const parsed = parseNaturalLanguage(text);
    if (!String(text || '').trim()) {
      quickPreview.textContent = 'Start with an amount - the preview fills in as you type.';
      quickPreview.style.color = '';
      syncDetectChips(null);
      return;
    }
    if (parsed?.error) {
      quickPreview.textContent = parsed.error;
      quickPreview.style.color = 'var(--negative)';
      syncDetectChips(null);
      return;
    }
    quickPreview.style.color = '';
    syncDetectChips(parsed);
    // A transfer never touches the budget, so the note only makes sense on a
    // spending/income entry.
    const budgetNote = parsed?.budgetExcluded && parsed.type !== 'transfer' ? ' · excluded from budget' : '';
    quickPreview.textContent = parsed
      ? (parsed.type === 'transfer'
        ? `Transfer · ${methodShort(parsed.transfer.from)} → ${methodShort(parsed.transfer.to)} · ${fmt(parsed.amount)} · ${parsed.details} · ${friendlyDate(parsed.date)}`
        : (parsed.split && parsed.split.length >= 2
          ? `${parsed.type === 'credit' ? 'Income' : 'Expense'} · ${fmt(parsed.amount)} · ${parsed.details} · ${categoryLabel(parsed.category)} · split ${parsed.split.map(s => `${fmt(s.amount)} ${methodShort(s.method)}`).join(' + ')} · ${friendlyDate(parsed.date)}${budgetNote}`
          : `${parsed.type === 'credit' ? 'Income' : 'Expense'} · ${fmt(parsed.amount)} · ${parsed.details} · ${categoryLabel(parsed.category)} · ${methodShort(parsed.method)} · ${friendlyDate(parsed.date)}${budgetNote}`))
      : '';
  };
  const quickInput = $('textarea', { id: 'f-quick', placeholder: 'Try: Spent €18.50 at Tesco from Revolut yesterday', 'aria-label': 'Natural-language entry', rows: '2', style: 'width:100%;font-size:13px;margin-bottom:8px;', onInput: (e) => renderQuickPreview(e.target.value) });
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
    toast('Shared into the quick entry  check the preview, then Add.');
  }
  const addQuick = () => {
    const parsed = parseNaturalLanguage(quickInput.value);
    if (!parsed || parsed.error) { toast(parsed?.error || 'Describe an entry first.'); quickInput.focus(); return; }
    const legs = quickEntryLegs(parsed);
    const isTransfer = parsed.type === 'transfer';
    const isSplit = legs.length > 1 && !isTransfer;
    const single = legs.length === 1 ? legs[0] : null;
    if (single?.method === 'Cash') cashAutoFollow();
    const label = isTransfer ? `${parsed.details} transfer`
      : isSplit ? `${parsed.details} split payment`
      : (single.details || 'entry');
    commitAdded(legs, label, () => {
      toast(isTransfer ? 'Gift card loaded - transfer created from your description.'
        : isSplit ? 'Split payment created from your description.'
        : 'Entry created from your description.');
      location.hash = '#dashboard';
    });
  };
  const restoreVoiceLabel = () => { voiceInputBtn.textContent = ''; voiceInputBtn.append(iconSpan('mic', 'sm'), ' Voice'); };
  const voiceInputBtn = $('button', { type: 'button', class: 'btn btn-ghost', style: 'font-size:12px;', onClick: () => {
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
  const quickCard = $('div', { class: 'card', style: `max-width:540px;margin:0 auto 20px;padding:${isNarrow() ? '18px 16px' : '22px 16px'};` },
    $('div', { class: 'eyebrow', style: 'margin-bottom:6px;' }, 'Quick entry'),
    $('div', { class: 'muted', style: 'font-size:12px;margin-bottom:10px;' }, 'Describe it naturally, check the preview, then add it.'),
    quickChips,
    quickInput,
    detectRow,
    quickPreview,
    $('div', { style: 'display:flex;justify-content:flex-end;gap:8px;' }, voiceInputBtn, $('button', { type: 'button', class: 'btn btn-primary', style: 'font-size:12px;', onClick: addQuick }, 'Add entry')),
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
    style: 'display:block;max-width:540px;width:100%;margin:0 auto 20px;font-size:12px;',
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
