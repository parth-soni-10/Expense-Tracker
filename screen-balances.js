/* ============================================================
   screen-balances.js - the #balances screen: the account rows,
   the gift-card rows and the paper-vouchers card.

   Split out of app.js's god screens without changing what it draws.
   It reaches back into app.js for the shell's helpers through the
   export block app.js keeps for it; `state` is a live binding.
   ============================================================ */

import {
  $, state, fmt, GIFT_CARD_IDS, visibleAccountSummary, isNarrow,
  renderAccountBalanceRows, accountProjectionText, methodIsHidden, funIncomeRow,
  methodById, computeGiftCardBalance, renderBalanceEditorRow, voucherAmount,
  openVoucherEditor,
} from './app.js';

export function screenBalances() {
  const c = $('section', { class: 'page-section', 'aria-label': 'Balances' });
  // The dashboard's low-balance alert links here as #balances?load=<card>.
  // Land that card's row straight into its load editor, then strip the param
  // so saving/cancelling (which re-render) doesn't re-open the editor.
  const loadParam = new URLSearchParams((location.hash.split('?')[1]) || '').get('load');
  const autoLoadId = GIFT_CARD_IDS.includes(loadParam) ? loadParam : null;
  if (autoLoadId) { try { history.replaceState(null, '', location.pathname + '#balances'); } catch {} }
  // Whatever the card calls itself below is computed from what is actually
  // listed, so hiding an account cannot leave its name in the header.
  const accountSummary = visibleAccountSummary();

  c.appendChild($('div', { class: 'page-title-row' },
    $('h1', { class: 'page-title' }, 'Balances'),
    $('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap;justify-content:flex-end;' },
      $('a', { href: '#history', class: 'btn btn-ghost', style: 'padding:8px 14px;font-size:12px;' }, 'Transaction history'),
    ),
  ));

  c.appendChild($('div', { class: 'card', style: `padding:${isNarrow() ? '18px 16px' : '24px 16px'};margin-bottom:24px;` },
    $('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap;margin-bottom:12px;' },
      $('div', null,
        $('div', { class: 'eyebrow' }, 'Account balances'),
        $('div', { class: 'muted', style: 'font-size:11px;margin-top:3px;' }, 'Account balances are the running total of entries dated today or earlier.'),
      ),
      accountSummary ? $('span', { class: 'muted', style: 'font-size:11px;' }, accountSummary) : null,
    ),
    $('div', { style: 'display:flex;flex-direction:column;gap:2px;' },
      // Each account's own forward projection: the schedule carries the method
      // it lands on, so every row can say where this card ends up if the next
      // 30 days of recurring income and bills all land. Ordinary spending is
      // deliberately not projected  the run-rate says that elsewhere, and a
      // forward figure that pretended the shopping stops would be worse than
      // none. No schedule on an account means no line at all.
      ...renderAccountBalanceRows({
        editable: true,
        secondaryFor: (id) => accountProjectionText(id),
        secondaryHintFor: () => 'Where this account lands in 30 days: its balance on that date - entries already recorded for a future day included - plus every recurring item scheduled on it in between, if each one lands. Ordinary spending is not projected here.',
      }),
      ...(methodIsHidden('RS') ? [] : [funIncomeRow()]),
    ),
  ));

  // A card the user hid in the menu is not listed, and when every card is
  // hidden the card goes with them: a heading over no rows is noise, and the
  // menu is the one place that can bring them back.
  const visibleGiftCards = GIFT_CARD_IDS.filter(id => !methodIsHidden(id));
  if (visibleGiftCards.length) {
    c.appendChild($('div', { class: 'card', style: `padding:${isNarrow() ? '18px 16px' : '24px 16px'};margin-bottom:24px;` },
      $('div', { class: 'eyebrow', style: 'margin-bottom:4px;' }, 'Gift card balances'),
      $('div', { class: 'muted', style: 'font-size:11px;margin-bottom:8px;' }, 'Load, spend, or set the card’s balance to what it actually holds.'),
      $('div', { style: 'display:flex;flex-direction:column;gap:2px;' },
        ...visibleGiftCards.map(id => {
          const method = methodById(id);
          const totals = computeGiftCardBalance(state.entries, id);
          return renderBalanceEditorRow(id, {
            label: method?.label?.includes(' · ') ? method.label.split(' · ')[1] : (method?.label || id),
            secondary: totals.loaded || totals.spent
              ? `recorded loads ${fmt(totals.loaded)} · spending ${fmt(totals.spent)}`
              : '',
            secondaryHint: 'Loads are what went ON the card, spending what came off it.',
            editable: true,
            startInLoad: id === autoLoadId,
          });
        }),
      ),
    ));
  }

  // Paper vouchers. The dashboard's hero carries the one-line pill (and it now
  // shows at €0.00 too); this is the fuller view  what the figure is, and what
  // it deliberately never counts towards.
  const vouchers = voucherAmount();
  c.appendChild($('div', { class: 'card', style: `padding:${isNarrow() ? '18px 16px' : '24px 16px'};margin-bottom:24px;` },
    $('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;' },
      $('div', { style: 'min-width:0;' },
        $('div', { class: 'eyebrow' }, 'Paper vouchers'),
        $('div', { class: 'muted', style: 'font-size:11px;margin-top:3px;' }, 'Tesco paper vouchers on hand. Never counted as money in any balance.'),
      ),
      $('div', { style: 'display:flex;align-items:center;gap:10px;flex-shrink:0;' },
        $('span', { class: 'display-num', style: `font-size:16px;color:${vouchers > 0 ? 'var(--accent)' : 'var(--muted)'};` }, fmt(vouchers)),
        $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px 14px;font-size:12px;', 'aria-label': 'Edit paper vouchers', onClick: () => openVoucherEditor() }, 'Edit'),
      ),
    ),
  ));

  return c;
}
