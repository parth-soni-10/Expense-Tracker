/* Shared inline style strings for repeated layout fragments.
 * The strings are byte-identical to the literals they replace, so the rendered
 * style attributes and geometry stay the same. */
export const CARD_PADDING = 'padding:clamp(var(--space-5), 3vw, 28px) clamp(18px, 3vw, var(--space-6));';
export const ROW_10 = 'display:flex;align-items:center;gap:10px;';
export const ROW_10_GROW = 'display:flex;align-items:center;gap:10px;min-width:0;flex:1;';
export const ROW_10_FIXED = 'display:flex;align-items:center;gap:10px;flex-shrink:0;';
export const COL_10 = 'display:flex;flex-direction:column;gap:10px;';
export const COL_10_MB = 'display:flex;flex-direction:column;gap:10px;margin-bottom:var(--space-3);';
export const ROW_10_BETWEEN = 'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;font-size:var(--text-sm);';
export const WRAP_2 = 'display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;';
export const WRAP_ROW_BALANCE = 'display:flex;align-items:center;justify-content:space-between;gap:6px var(--space-3);flex-wrap:wrap;min-width:0;';
export const WRAP_CONTROLS_BALANCE = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;min-width:0;';
export const WRAP_END = 'display:flex;gap:var(--space-2);justify-content:flex-end;margin-top:var(--space-4);flex-wrap:wrap;';
export const WRAP_END_TIGHT = 'gap:var(--space-2);flex-wrap:wrap;justify-content:flex-end;';
export const WRAP_FILTER_ROW = 'display:flex;flex-wrap:wrap;gap:var(--space-2);padding:0;margin-bottom:14px;';
export function alertCardStyle(narrow, tone, borderPct = 35) {
  return `padding:${narrow ? '14px 16px' : '16px'};margin-bottom:var(--space-6);display:flex;align-items:center;gap:var(--space-3);flex-wrap:wrap;border:1px solid color-mix(in srgb, var(--${tone}) ${borderPct}%, transparent);background:color-mix(in srgb, var(--${tone}) 8%, transparent);`;
}
