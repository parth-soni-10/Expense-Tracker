/* One case-insensitive month lookup for the bank, Tesco and receipt readers. */
const MONTHS = Object.freeze({
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
});
export function monthIndex(name) {
  return MONTHS[String(name || '').slice(0, 3).toLowerCase()];
}
