// One line of a product exchange, as the exchange screen shows it: a product, a quantity, a stock bucket,
// the unit price the line is valued at, and the line total.
// An exchange made before lines existed carries a single outgoing and incoming side; linesOf() reads it as a
// one-line exchange, so old documents keep printing exactly as they did.
const { toDecimal, mulMoney } = require('../../shared/utils/money');

// The price a line is valued at when the user does not type one: the product's cash price.
const priceOf = (product) => {
  const p = (product && product.prices) || {};
  const v = Number(p.cash);
  return Number.isFinite(v) && v >= 0 ? v : 0;
};

function buildLine(product, { quantity, stockBucket = 'AVAILABLE', unitPrice = null } = {}) {
  const q = toDecimal(quantity).toDecimalPlaces(6).toNumber();
  const cost = toDecimal((product && product.cost) || 0).toDecimalPlaces(4).toNumber();
  const price = unitPrice === null || unitPrice === undefined || unitPrice === ''
    ? priceOf(product)
    : toDecimal(unitPrice).toDecimalPlaces(4).toNumber();
  return {
    productId: product._id,
    skuSnapshot: product.sku,
    nameSnapshot: product.name,
    stockBucket,
    quantity: q,
    unitCost: cost,
    unitPrice: price,
    currency: product.currency,
    totalValue: mulMoney(q, price, 2),
  };
}

// Given lines are what we hand to the customer; taken lines are what the customer hands back.
function linesOf(doc) {
  const given = doc && doc.outgoingLines && doc.outgoingLines.length
    ? doc.outgoingLines
    : doc && doc.outgoing ? [doc.outgoing] : [];
  const taken = doc && doc.incomingLines && doc.incomingLines.length
    ? doc.incomingLines
    : doc && doc.incoming ? [doc.incoming] : [];
  return { given, taken };
}

// Per-currency total of one side. USD and Kz are summed apart, never added together or converted.
function totalsOf(lines) {
  const t = { usd: 0, kz: 0 };
  for (const l of lines || []) {
    const key = String(l.currency).toUpperCase() === 'USD' ? 'usd' : 'kz';
    t[key] += Number(l.totalValue) || 0;
  }
  return { usd: Math.round(t.usd * 100) / 100, kz: Math.round(t.kz * 100) / 100 };
}

module.exports = { buildLine, linesOf, totalsOf, priceOf };
