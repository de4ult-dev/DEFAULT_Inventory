// How values are written on printed documents and sheets. Same in every language: Western digits, "1,250.00",
// ISO-style dates, the currency codes USD and Kz. Stored numbers are never changed.
const num = (n, dp = 2) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return '';
  return v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
};
const qty = (n) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return '';
  return v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 6 });
};
const date = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
// { usd, kz } -> lines. Never added together; a currency with zero is left out unless both are zero.
function moneyLines(m, { both = false } = {}) {
  const usd = Number((m && m.usd) || 0);
  const kz = Number((m && m.kz) || 0);
  const lines = [];
  if (usd || both || (!kz && !usd)) lines.push(`${num(usd)} USD`);
  if (kz || both) lines.push(`${num(kz)} Kz`);
  return lines;
}
// One amount with a known currency code ("USD" or "Kz").
const amountText = (amount, currency) => `${num(amount)} ${currency}`;

module.exports = { num, qty, date, moneyLines, amountText };
