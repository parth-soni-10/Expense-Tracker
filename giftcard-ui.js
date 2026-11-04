/* Gift-card history and reminder UI.
 *
 * This module is loaded through import() only when one of those modals opens.
 * Keeping it out of app.js means the boot path does not parse card settings,
 * check history, reminder forms or their copy. The app passes the live state
 * and helpers in `ctx` for each open, so a reset or a sync cannot leave this
 * module holding a stale document. */

export function openGiftCardHistoryModal(ctx, methodId, last4 = null) {
  const {
    $, state, render, toast, fmt, friendlyDate, methodShort, isNarrow, isTopModal,
    computeGiftCardCardBalance, computeGiftCardBalance, balanceDelta, giftCardOf,
    isBalanceCorrectionEntry, giftCardMetaFor, setGiftCardMeta, giftCardCheckLog,
    giftCardCheckLine, giftCardRunway, giftCardExpiryLabel, recordGiftCardCheck,
    parseSignedAmount, isValidCheckpointDate, MAX_ENTRY_AMOUNT, GIFT_CARD_ALERT_DEFAULT,
    entryCapText, archiveGiftCard, restoreGiftCard,
  } = ctx;
  const cardName = last4 === null ? methodShort(methodId)
    : last4 ? `${methodShort(methodId)} •${last4}` : `${methodShort(methodId)} gift card`;
  const totals = last4 === null
    ? computeGiftCardBalance(state.entries, methodId)
    : computeGiftCardCardBalance(state.entries, methodId, last4);
  const isNarrowView = isNarrow();

  const cardEntries = state.entries
    .filter(entry => entry.method === methodId && entry.type !== 'note'
      && (last4 === null || giftCardOf(entry) === last4))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : 1));

  const timeline = [];
  let running = 0;
  for (const entry of cardEntries) {
    const isLoad = entry.type === 'credit' || entry.category === 'GC';
    running += balanceDelta(entry, methodId);
    timeline.push({
      kind: 'entry',
      date: entry.date,
      id: entry.id,
      details: entry.details || '',
      isLoad,
      amount: isLoad ? entry.amount : -entry.amount,
      entryAmount: entry.amount,
      runningBalance: running,
    });
  }

  const bg = $('div', { class: 'modal-bg', onClick: event => { if (event.target === bg) close(); } });
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': `${cardName} history`, tabindex: '-1', style: `max-width:${isNarrowView ? '100%' : '540px'};max-height:85vh;overflow-y:auto;` });
  const close = () => { document.removeEventListener('keydown', onKey, true); bg.remove(); };
  const onKey = event => { if (event.key === 'Escape') { if (!isTopModal(bg)) return; event.preventDefault(); close(); } };
  document.addEventListener('keydown', onKey, true);
  bg.appendChild(modal);
  document.body.appendChild(bg);

  modal.appendChild($('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;' },
    $('h2', { style: 'font-family:"Space Grotesk",sans-serif;font-weight:400;font-size:24px;' }, `${cardName}`),
    $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
  ));

  const summaryGrid = $('div', { style: 'display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;padding:16px;background:var(--card);border-radius:var(--radius);margin-bottom:20px;' });
  const summaryStat = (label, value, color) => $('div', { style: 'text-align:center;' },
    $('div', { class: 'eyebrow' }, label),
    $('div', { class: 'display-num', style: `font-size:16px;margin-top:4px;color:${color || 'inherit'};` }, value),
  );
  summaryGrid.append(
    summaryStat('Balance', fmt(totals.balance), totals.balance >= 0 ? 'var(--positive)' : 'var(--negative)'),
    summaryStat('Loaded', fmt(totals.loaded), 'var(--positive)'),
    summaryStat('Spent', fmt(totals.spent), 'var(--negative)'),
  );
  modal.appendChild(summaryGrid);

  if (last4) {
    const meta = giftCardMetaFor(methodId, last4);
    const thresholdInput = $('input', {
      type: 'text', inputmode: 'decimal', autocomplete: 'off', value: String(meta.threshold.toFixed(2)),
      'aria-label': `${cardName} low balance alert`,
      style: 'width:110px;padding:7px 9px;border:1px solid var(--line);border-radius:var(--radius);background:transparent;color:inherit;font-family:inherit;font-size:13px;text-align:right;',
    });
    const expiryInput = $('input', {
      type: 'date', value: meta.expiresOn || '', 'aria-label': `${cardName} expiry date`,
      style: 'padding:6px 8px;border:1px solid var(--line);border-radius:var(--radius);background:transparent;color:inherit;font-family:inherit;font-size:12px;',
    });
    const saveDetails = () => {
      const raw = String(thresholdInput.value).trim();
      const threshold = raw === '' ? GIFT_CARD_ALERT_DEFAULT : parseSignedAmount(raw);
      if (!Number.isFinite(threshold) || threshold < 0 || threshold > MAX_ENTRY_AMOUNT) {
        toast(`Enter an alert threshold between 0 and ${entryCapText()}.`);
        thresholdInput.focus();
        return;
      }
      if (expiryInput.value && !isValidCheckpointDate(expiryInput.value)) {
        toast('Choose a real expiry date.');
        expiryInput.focus();
        return;
      }
      setGiftCardMeta(methodId, last4, { threshold, expiresOn: expiryInput.value || '' });
      close();
      toast('Card details saved.');
      render();
    };
    const markChecked = () => {
      recordGiftCardCheck(methodId, last4, 'manual');
      close();
      toast('Card check recorded.');
      render();
      openGiftCardHistoryModal(ctx, methodId, last4);
    };
    const archiveButton = meta.archivedAt
      ? $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px 12px;font-size:11px;', onClick: () => {
        close();
        restoreGiftCard(methodId, last4);
      } }, 'Restore card')
      : $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px 12px;font-size:11px;', onClick: async () => {
        if (!(await archiveGiftCard(methodId, last4))) return;
        close();
        toast(`${cardName} archived.`);
        render();
      } }, 'Archive card');
    const statusParts = [
      giftCardCheckLine(methodId, last4),
      giftCardRunway(methodId, last4),
      meta.expiresOn ? giftCardExpiryLabel(meta.expiresOn) : '',
    ].filter(Boolean);
    modal.appendChild($('div', { style: 'padding:14px 16px;border:1px solid var(--line);border-radius:var(--radius);margin-bottom:20px;' },
      $('div', { class: 'eyebrow', style: 'margin-bottom:10px;' }, 'Card details'),
      $('div', { style: 'display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap;' },
        $('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:10px;color:var(--muted);' }, 'Alert below', thresholdInput),
        $('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:10px;color:var(--muted);' }, 'Expires', expiryInput),
        $('button', { type: 'button', class: 'btn btn-primary', style: 'padding:6px 12px;font-size:11px;', onClick: saveDetails }, 'Save details'),
        meta.archivedAt ? null : $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px 12px;font-size:11px;', onClick: markChecked }, 'Mark checked'),
        archiveButton,
      ),
      $('div', { class: 'muted', style: 'font-size:11px;line-height:1.5;margin-top:9px;' }, statusParts.join(' · ')),
    ));

    const checks = giftCardCheckLog(methodId, last4).slice(-6).reverse();
    const history = $('div', { style: 'padding:14px 16px;border:1px solid var(--line);border-radius:var(--radius);margin-bottom:20px;' },
      $('div', { class: 'eyebrow', style: 'margin-bottom:8px;' }, 'Check history'),
    );
    if (!checks.length) {
      history.appendChild($('p', { class: 'muted', style: 'font-size:12px;margin:0;' }, 'No checks recorded yet.'));
    } else {
      const rows = $('div', { style: 'display:flex;flex-direction:column;gap:1px;' });
      for (const check of checks) {
        rows.appendChild($('div', { style: 'display:flex;justify-content:space-between;gap:10px;padding:7px 0;border-bottom:1px solid var(--line);font-size:12px;' },
          $('span', null, friendlyDate(check.date)),
          $('span', { class: 'muted' }, check.source === 'manual' ? 'Manual check' : 'CSV import'),
        ));
      }
      history.appendChild(rows);
      if (giftCardCheckLog(methodId, last4).length > checks.length) {
        history.appendChild($('div', { class: 'muted', style: 'font-size:10px;margin-top:8px;' }, `Showing the latest ${checks.length} of ${giftCardCheckLog(methodId, last4).length} checks.`));
      }
    }
    modal.appendChild(history);
  }

  modal.appendChild($('div', { class: 'eyebrow', style: 'margin-bottom:12px;' }, 'Transaction history'));

  if (timeline.length === 0) {
    modal.appendChild($('p', { class: 'muted', style: 'font-size:13px;text-align:center;padding:24px;' }, 'No transactions yet.'));
    queueMicrotask(() => modal.focus());
    return;
  }

  const list = $('div', { style: 'display:flex;flex-direction:column;gap:1px;' });
  const sortedTimeline = [...timeline].reverse();
  for (const item of sortedTimeline) {
    const sign = item.isLoad ? '+' : '−';
    const color = item.isLoad ? 'var(--positive)' : 'var(--negative)';
    list.appendChild($('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line);font-size:13px;' },
      $('div', { style: 'display:flex;align-items:center;gap:10px;min-width:0;flex:1;' },
        $('span', { style: 'font-size:11px;color:var(--muted);white-space:nowrap;' }, friendlyDate(item.date)),
        $('div', { style: 'min-width:0;' },
          $('div', { style: 'font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, item.details || '-'),
          $('div', { class: 'display-num', style: `font-size:11px;color:${color};` }, `${sign}${fmt(item.entryAmount)}`),
        ),
      ),
      $('div', { class: 'display-num', style: `font-size:12px;text-align:right;color:${item.runningBalance >= 0 ? 'inherit' : 'var(--negative)'};` }, fmt(item.runningBalance)),
    ));
  }
  modal.appendChild(list);
  queueMicrotask(() => modal.focus());
}

export function openReminderManager(ctx) {
  const {
    $, state, persist, render, toast, isTopModal, uid, nowIso,
    reminderEntries, reminderCadenceLabel, reminderActionLabel, reminderScheduleLine,
  } = ctx;
  const bg = $('div', { class: 'modal-bg', onClick: event => { if (event.target === bg) close(); } });
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Reminders', tabindex: '-1', style: 'max-width:560px;max-height:85vh;overflow-y:auto;' });
  const close = () => { document.removeEventListener('keydown', onKey, true); bg.remove(); };
  const onKey = event => { if (event.key === 'Escape') { if (!isTopModal(bg)) return; event.preventDefault(); close(); } };
  document.addEventListener('keydown', onKey, true);
  bg.appendChild(modal);
  document.body.appendChild(bg);
  let editing = null;

  const saveReminder = (id, fields) => {
    state.settings.reminders = { ...(state.settings.reminders || {}), [id]: fields };
    persist();
    render();
  };

  function listView() {
    const rows = reminderEntries();
    const list = $('div', { style: 'display:flex;flex-direction:column;gap:8px;' });
    if (!rows.length) list.append($('p', { class: 'muted', style: 'font-size:13px;line-height:1.6;margin:0;' }, 'No reminders yet. Add one for the weekly or monthly checks you keep forgetting.'));
    for (const reminder of rows) {
      const { id, ...fields } = reminder;
      const toggle = $('input', { type: 'checkbox', checked: reminder.enabled ? 'checked' : null, 'aria-label': `Enable ${reminder.label}`, style: 'width:16px;height:16px;accent-color:var(--accent);flex-shrink:0;' });
      toggle.addEventListener('change', () => { saveReminder(id, { ...fields, enabled: toggle.checked }); draw(); });
      const meta = `${reminderCadenceLabel(reminder)} · ${reminderActionLabel(reminder.action)}`;
      const schedule = reminderScheduleLine(reminder);
      list.append($('div', { style: 'display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--line);border-radius:var(--radius);flex-wrap:wrap;' },
        $('label', { style: 'display:flex;align-items:center;gap:7px;font-size:11px;color:var(--muted);' }, toggle, 'On'),
        $('div', { style: 'flex:1;min-width:150px;' },
          $('div', { style: 'font-size:13px;font-weight:600;' }, reminder.label),
          $('div', { class: 'muted', style: 'font-size:11px;margin-top:2px;' }, meta),
          $('div', { class: 'muted', style: 'font-size:10px;margin-top:2px;' }, schedule),
          id === 'tesco-gc-csv' ? $('div', { class: 'muted', style: 'font-size:10px;margin-top:2px;' }, 'Only appears while an unarchived Tesco gift card is in use.') : null,
        ),
        $('button', { type: 'button', class: 'btn-link', style: 'font-size:11px;', 'aria-label': `Edit ${reminder.label}`, onClick: () => { editing = id; draw(); } }, 'Edit'),
        $('button', { type: 'button', class: 'btn-link', style: 'font-size:11px;color:var(--negative);', 'aria-label': `Delete ${reminder.label}`, onClick: () => {
          saveReminder(id, { ...fields, deletedAt: nowIso() });
          editing = null;
          draw();
          toast('Reminder deleted.', () => {
            const current = state.settings.reminders?.[id];
            if (!current || !current.deletedAt) return;
            saveReminder(id, { ...current, deletedAt: '' });
            editing = null;
            draw();
          }, 'Undo');
        } }, 'Delete'),
      ));
    }
    return $('div', null,
      list,
      $('div', { style: 'display:flex;justify-content:flex-end;margin-top:14px;' },
        $('button', { type: 'button', class: 'btn btn-primary', onClick: () => { editing = 'new'; draw(); } }, 'Add reminder'),
      ),
    );
  }

  function formView() {
    const existing = editing === 'new' ? null : state.settings.reminders?.[editing];
    const seed = existing || { label: 'Weekly check', cadence: 'weekly', weekday: 1, dayOfMonth: 1, action: 'none', enabled: true };
    const inputStyle = 'padding:8px 10px;border:1px solid var(--line);border-radius:var(--radius);background:transparent;color:inherit;font-family:inherit;font-size:13px;';
    const labelInput = $('input', { type: 'text', maxlength: '80', value: seed.label, 'aria-label': 'Reminder name', style: inputStyle });
    const pick = (options, value, label) => {
      const select = $('select', { 'aria-label': label, style: `${inputStyle}min-width:150px;` });
      for (const [optionValue, text] of options) select.append($('option', { value: String(optionValue) }, text));
      select.value = String(value);
      return select;
    };
    const cadence = pick([['weekly', 'Every week'], ['monthly', 'Every month']], seed.cadence, 'Reminder cadence');
    const weekday = pick([1, 2, 3, 4, 5, 6, 0].map(day => [day, ctx.REMINDER_WEEKDAYS[day]]), seed.weekday, 'Reminder weekday');
    const day = pick(Array.from({ length: 31 }, (_, index) => [index + 1, `${index + 1}${ctx.ordinal(index + 1)}`]), seed.dayOfMonth, 'Reminder day of month');
    const action = pick([
      ['tesco-csv', 'Tesco gift card CSV'],
      ['backup', 'Backup export'],
      ['bank-import', 'Bank statement import'],
      ['tesco-pay', 'Tesco pay'],
      ['none', 'Just a note'],
    ], seed.action, 'Reminder action');
    const weekdayWrap = $('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:10px;color:var(--muted);' }, 'Day', weekday);
    const dayWrap = $('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:10px;color:var(--muted);' }, 'Day of month', day);
    const syncCadence = () => { weekdayWrap.style.display = cadence.value === 'weekly' ? 'flex' : 'none'; dayWrap.style.display = cadence.value === 'monthly' ? 'flex' : 'none'; };
    cadence.addEventListener('change', syncCadence);
    syncCadence();
    const enabled = $('input', { type: 'checkbox', checked: seed.enabled !== false ? 'checked' : null, 'aria-label': 'Enable reminder', style: 'width:16px;height:16px;accent-color:var(--accent);' });
    const save = () => {
      const label = labelInput.value.trim();
      if (!label) { toast('Give the reminder a name.'); labelInput.focus(); return; }
      const id = existing ? editing : `reminder-${uid()}`;
      saveReminder(id, {
        label: label.slice(0, 80), cadence: cadence.value,
        weekday: Number(weekday.value), dayOfMonth: Number(day.value), action: action.value,
        enabled: enabled.checked, deletedAt: '',
      });
      editing = null;
      draw();
      toast(existing ? 'Reminder updated.' : 'Reminder added.');
    };
    return $('div', null,
      $('p', { class: 'muted', style: 'font-size:12px;line-height:1.6;margin:0 0 14px;' }, 'A reminder appears on the dashboard on its scheduled day and stays until you complete it. A Tesco CSV import or a manual check clears that card’s check for the week.'),
      $('div', { style: 'display:flex;flex-direction:column;gap:12px;' },
        $('label', { style: 'display:flex;flex-direction:column;gap:5px;font-size:10px;color:var(--muted);' }, 'Name', labelInput),
        $('div', { style: 'display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;' },
          $('label', { style: 'display:flex;flex-direction:column;gap:5px;font-size:10px;color:var(--muted);' }, 'Cadence', cadence),
          weekdayWrap, dayWrap,
          $('label', { style: 'display:flex;flex-direction:column;gap:5px;font-size:10px;color:var(--muted);' }, 'Action', action),
        ),
        $('label', { style: 'display:flex;align-items:center;gap:8px;font-size:12px;' }, enabled, 'Show this reminder on the dashboard'),
      ),
      $('div', { style: 'display:flex;gap:8px;justify-content:flex-end;margin-top:18px;' },
        $('button', { type: 'button', class: 'btn btn-ghost', onClick: () => { editing = null; draw(); } }, 'Cancel'),
        $('button', { type: 'button', class: 'btn btn-primary', onClick: save }, existing ? 'Save reminder' : 'Add reminder'),
      ),
    );
  }

  function draw() {
    const head = $('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px;' },
      $('h2', { style: 'font-family:"Space Grotesk",sans-serif;font-weight:400;font-size:24px;margin:0;' }, editing ? 'Reminder' : 'Reminders'),
      $('button', { type: 'button', class: 'btn-link', onClick: editing ? () => { editing = null; draw(); } : close, 'aria-label': editing ? 'Back to reminders' : 'Close' }, editing ? 'Back' : 'Close'),
    );
    modal.replaceChildren(head, ...(editing ? [formView()] : [
      $('p', { class: 'muted', style: 'font-size:12px;line-height:1.6;margin:0 0 14px;' }, 'Weekly and monthly checks for the things that need doing even when the app is quiet.'),
      listView(),
    ]));
    queueMicrotask(() => {
      if (!modal.isConnected) return;
      const focus = modal.querySelector('input, select');
      (focus || modal.querySelector('button'))?.focus();
    });
  }
  draw();
}
