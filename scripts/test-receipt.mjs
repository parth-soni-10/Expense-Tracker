#!/usr/bin/env node
/**
 * The receipt reader's rules, read without a browser.
 *
 * `receipt-ocr.js` is a deferred module whose top level is pure: the parser is
 * exported and the OCR/DOM code is only reached through `openReceiptScan`. That
 * split is what lets this run in Node. The sample text is deliberately close to
 * what a Tesco or Lidl till prints - including a balance block where the card
 * number sits between "GIFT CARD BALANCE" and the amount - because the parser's
 * job is to survive exactly that layout, not a tidy one.
 *
 * Run: node scripts/test-receipt.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import {
  parseReceiptText, receiptDate, receiptGiftCards, receiptLast4,
  receiptMoney, receiptTotal,
} from '../receipt-ocr.js';

let checks = 0;
const failures = [];
const check = (name, cond, detail = '') => {
  checks += 1;
  if (!cond) failures.push(`${name}${detail ? ` - ${detail}` : ''}`);
};

const tesco = `TESCO STORES
DATE 03/11/2026
MILK 1.50
BREAD 2.00
SUBTOTAL 3.50
TOTAL EUR 24.47
GIFT CARD BALANCE
CARD **** 1234
EUR 15.53`;

const lidl = `LIDL
03.11.2026
MILK 1.50
TOTAL 18.20
GIFT CARD TENDERED 10.00
GIFT CARD BALANCE 7.50
CARD NO: ****5678`;

const multi = `ALDI
DATE 03 NOV 2026
TOTAL 12.00
GIFT CARD BALANCE 5.00
CARD ****1111
GIFT CARD BALANCE 3.00
CARD ****2222`;

// ---- money is exact -------------------------------------------------------
check('a euro amount with two decimals reads', receiptMoney('€12.34') === 12.34);
check('a comma decimal reads day-first style', receiptMoney('12,34') === 12.34);
check('a grouped amount reads', receiptMoney('€1,234.56') === 1234.56);
check('a day-first thousands separator reads', receiptMoney('1.234,56') === 1234.56);
check('three decimals are refused, never rounded', receiptMoney('12.345') === null);
check('a foreign token is refused', receiptMoney('closing balance') === null);

// ---- totals ---------------------------------------------------------------
check('Tesco total beats subtotal', receiptTotal(tesco) === 24.47);
check('Lidl total is read', receiptTotal(lidl) === 18.20);
check('a gift-card balance is never the total', receiptTotal(`TOTAL 12.00\nGIFT CARD BALANCE 7.50`) === 12.00);
check('savings and VAT lines are skipped', receiptTotal(`SUBTOTAL 10.00\nTOTAL SAVINGS 2.00\nTOTAL 12.00`) === 12.00);
check('an over-precise total is not truncated', receiptTotal('TOTAL 12.345') === null);
check('a total on the next line is still read', receiptTotal('TOTAL\n€12.34') === 12.34);
check('a missing total is null', receiptTotal('MILK 1.50\nBREAD 2.00') === null);

// ---- dates ---------------------------------------------------------------
check('day-first slash date', receiptDate(tesco, '2026-11-03') === '2026-11-03');
check('day-first dotted date', receiptDate(lidl, '2026-11-03') === '2026-11-03');
check('named-month date', receiptDate(multi, '2026-11-03') === '2026-11-03');
check('ISO date', receiptDate('2026-11-03', '2026-11-03') === '2026-11-03');
check('a card expiry is not a receipt date', receiptDate('12/29', '2026-11-03') === '');
check('a future date is not used', receiptDate('03/11/2027', '2026-11-03') === '');
check('no date is empty', receiptDate('TOTAL 1.00') === '');

// ---- card numbers --------------------------------------------------------
check('masked last four', receiptLast4('CARD **** 1234') === '1234');
check('full card number takes the tail', receiptLast4('CARD 6033 1234 5678 9012') === '9012');
check('a card ending line', receiptLast4('CARD ENDING 4567') === '4567');
check('a bare four-digit amount is not a card', receiptLast4('TOTAL 12.34') === '');

// ---- gift-card balances --------------------------------------------------
const tescoParsed = parseReceiptText(tesco, { today: '2026-11-03' });
check('Tesco is named', tescoParsed.store === 'Tesco');
check('Tesco gift-card method', tescoParsed.storeMethod === 'TG');
check('Tesco balance block pairs through the card line', tescoParsed.giftCards.length === 1);
check('Tesco balance amount', tescoParsed.giftCards[0]?.balance === 15.53);
check('Tesco last four', tescoParsed.giftCards[0]?.last4 === '1234');
check('Tesco total is not the card balance', tescoParsed.total === 24.47);

const lidlParsed = parseReceiptText(lidl, { today: '2026-11-03' });
check('Lidl is named', lidlParsed.store === 'Lidl');
check('Lidl gift-card method', lidlParsed.storeMethod === 'LG');
check('Lidl balance is the remaining balance', lidlParsed.giftCards.length === 1);
check('Lidl balance amount', lidlParsed.giftCards[0]?.balance === 7.50);
check('Lidl last four from the next line', lidlParsed.giftCards[0]?.last4 === '5678');

const multiParsed = parseReceiptText(multi, { today: '2026-11-03' });
check('two balance blocks make two cards', multiParsed.giftCards.length === 2);
check('the first card keeps its own balance', multiParsed.giftCards.find(card => card.last4 === '1111')?.balance === 5);
check('the second card keeps its own balance', multiParsed.giftCards.find(card => card.last4 === '2222')?.balance === 3);

check('a tender line is not a balance', receiptGiftCards('GIFT CARD TENDERED 10.00\nCARD ****1111').length === 0);
check('a balance with no card is still reported', receiptGiftCards('GIFT CARD BALANCE 7.50').length === 1);
check('a missing card is left blank for the screen', receiptGiftCards('GIFT CARD BALANCE 7.50')[0]?.last4 === '');

// A till prints the card and its balance on one line more often than not, and
// there is no separator between them but a space. The card's digits must not
// become part of the money.
const inlineCard = receiptGiftCards('LIDL\nGIFT CARD BALANCE ****1234 12.35');
check('a masked card beside its balance is not added to it', inlineCard[0]?.balance === 12.35);
check('and the card keeps its own four digits', inlineCard[0]?.last4 === '1234');
check('a space-grouped balance still reads as one amount', receiptGiftCards('GIFT CARD BALANCE 1 234,56')[0]?.balance === 1234.56);

const unknown = parseReceiptText('LOCAL SHOP\nTOTAL 3.00', { today: '2026-11-03' });
check('an unknown shop still parses the total', unknown.total === 3);
check('an unknown shop has no gift-card method', unknown.storeMethod === '');
check('a missing total warns rather than guessing', parseReceiptText('MILK 1.50').warnings.some(w => /No total/.test(w)));
check('a missing date warns', parseReceiptText('TOTAL 1.00').warnings.some(w => /No receipt date/.test(w)));

// ---- summary -------------------------------------------------------------
const total = checks + failures.length;
if (failures.length) {
  console.error(`test-receipt: ${failures.length} FAILED, ${checks} passed\n`);
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  process.exit(1);
}
console.log(`test-receipt: OK - ${total} checks (Tesco/Lidl totals, day-first dates and per-card balance blocks).`);
