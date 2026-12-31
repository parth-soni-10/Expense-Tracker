#!/usr/bin/env node
/**
 * Pins the dashboard week card's "vs est" chip.
 *
 * The colour follows the sign of the gap: actual above the estimate is good
 * (green), actual below it is warn (red), and a gap under €1 either way is
 * neutral. The chip text keeps the sign too, so colour is not the only signal.
 * The render path in tesco.js and these tests both use vsEstimateChip() from
 * tesco-pay.js, so the rule cannot drift back to the old "under €1 is good,
 * everything else is warn" mapping.
 *
 * Run from the repository root:
 *
 *   node --test tests/vs-est-chip.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { vsEstimateChip } from '../tesco-pay.js';

const here = new URL('../', import.meta.url);

test('a positive gap shows the good chip and keeps the plus sign', () => {
  const chip = vsEstimateChip(2.4);
  assert.equal(chip.tone, 'good');
  assert.equal(chip.className, 'tesco-chip tesco-chip-good');
  assert.equal(chip.amount, '+€2.40');
});

test('a negative gap shows the warn chip and keeps the minus sign', () => {
  const chip = vsEstimateChip(-1.1);
  assert.equal(chip.tone, 'warn');
  assert.equal(chip.className, 'tesco-chip tesco-chip-warn');
  assert.equal(chip.amount, '−€1.10');
});

test('zero and gaps under €1 show the neutral chip, with the sign kept', () => {
  const zero = vsEstimateChip(0);
  assert.equal(zero.tone, 'neutral');
  assert.equal(zero.className, 'tesco-chip tesco-chip-neutral');
  assert.equal(zero.amount, '+€0.00');

  const smallUp = vsEstimateChip(0.99);
  assert.equal(smallUp.tone, 'neutral');
  assert.equal(smallUp.amount, '+€0.99');

  const smallDown = vsEstimateChip(-0.81);
  assert.equal(smallDown.tone, 'neutral');
  assert.equal(smallDown.amount, '−€0.81');
});

test('a gap of exactly €1 is already good or warn, not neutral', () => {
  assert.equal(vsEstimateChip(1).tone, 'good');
  assert.equal(vsEstimateChip(1).className, 'tesco-chip tesco-chip-good');
  assert.equal(vsEstimateChip(-1).tone, 'warn');
  assert.equal(vsEstimateChip(-1).className, 'tesco-chip tesco-chip-warn');
});

test('the render path uses the shared rule and the neutral style exists', () => {
  const tesco = readFileSync(new URL('tesco.js', here), 'utf8');
  assert.match(tesco, /vsEstimateChip\(vs\.delta\)/);
  assert.doesNotMatch(tesco, /Math\.abs\(vs\.delta\)\s*<\s*1/);
  assert.match(tesco, /class: chip\.className[\s\S]*?chip\.amount/);

  const css = readFileSync(new URL('styles.css', here), 'utf8');
  assert.match(css, /\.tesco-chip-good\s*\{[^}]*var\(--accent\)/);
  assert.match(css, /\.tesco-chip-warn\s*\{[^}]*var\(--negative\)/);
  assert.match(css, /\.tesco-chip-neutral\s*\{[^}]*var\(--line\)[^}]*var\(--muted\)/);
});
