const Customer = require('../customers/customer');
const Product = require('../inventory/product');
const Invoice = require('../invoices/invoice');
const InvoiceItem = require('../invoices/invoiceItems');
const { getDashboardSummary } = require('./dashboard.service');
const Container = require('../container/containers');
const Proforma = require('../proformas/proforma');
const Collection = require('../collections/collection');
const ReturnInvoice = require('../returns/returnInvoice');
const CashMove = require('../treasury/cashMove');

const { loadLowStock } = require('../settings/settings.service');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const r2 = (n) => Math.round((n || 0) * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const monthKey = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
const hourKey = (d) => `${dayKey(d)}T${pad(d.getUTCHours())}`;
const DAY_MS = 86400000;

// A date the page sent as yyyy-mm-dd, as midnight UTC of that day. Anything else is not a date.
function parseDay(v) {
  const s = String(v || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

// period -> { from, to, buckets[] , prevFrom } ; a custom from/to wins over the period.
function buildPeriod(period, custom) {
  const now = new Date();
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const buckets = [];
  let from;
  let to;
  let unit = 'month';

  if (custom && (custom.from || custom.to)) {
    // The page's "Custom range": both ends are calendar days, and the end day is included whole.
    if (!custom.from || !custom.to) return { error: 'A custom range needs both from and to (yyyy-mm-dd).' };
    const startDay = parseDay(custom.from);
    const endDay = parseDay(custom.to);
    if (!startDay || !endDay) return { error: 'A custom range needs from and to as yyyy-mm-dd.' };
    from = startDay;
    to = new Date(endDay.getTime() + DAY_MS - 1);
    if (to < from) return { error: 'The range ends before it starts.' };
    const days = Math.round((to.getTime() - from.getTime() + 1) / DAY_MS);
    if (days <= 31) {
      unit = 'day';
      for (let i = 0; i < days; i++) {
        const d = new Date(from.getTime() + i * DAY_MS);
        buckets.push({ key: dayKey(d), label: `${d.getUTCDate()}/${d.getUTCMonth() + 1}` });
      }
    } else {
      const last = new Date(Date.UTC(endDay.getUTCFullYear(), endDay.getUTCMonth(), 1));
      for (let d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1)); d <= last; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
        buckets.push({ key: monthKey(d), label: MONTHS[d.getUTCMonth()] });
      }
    }
    const span = to.getTime() - from.getTime() + 1;
    return { from, to, prevFrom: new Date(from.getTime() - span), unit, buckets };
  }

  if (period === 'TODAY') {
    // One day, hour by hour, so the page's Today tab still has a chart.
    unit = 'hour';
    from = todayUtc;
    to = new Date(todayUtc.getTime() + DAY_MS - 1);
    for (let h = 0; h < 24; h++) buckets.push({ key: `${dayKey(todayUtc)}T${pad(h)}`, label: `${pad(h)}:00` });
  } else if (period === '7D' || period === '1M') {
    unit = 'day';
    const n = period === '7D' ? 7 : 30;
    from = new Date(todayUtc.getTime() - (n - 1) * 86400000);
    for (let i = 0; i < n; i++) {
      const d = new Date(from.getTime() + i * 86400000);
      buckets.push({ key: dayKey(d), label: period === '7D' ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` : `${d.getUTCDate()}/${d.getUTCMonth() + 1}` });
    }
  } else if (period === 'FUTURE') {
    // The page's "Future only" tab: what is dated after today, month by month, over the next six months.
    unit = 'month';
    from = new Date(todayUtc.getTime() + DAY_MS);
    // The buckets start at the month tomorrow falls in, so nothing dated soon is left out of the chart.
    const startMonth = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
    to = new Date(Date.UTC(startMonth.getUTCFullYear(), startMonth.getUTCMonth() + 6, 0, 23, 59, 59, 999));
    for (let i = 0; i < 6; i++) {
      const d = new Date(Date.UTC(startMonth.getUTCFullYear(), startMonth.getUTCMonth() + i, 1));
      buckets.push({ key: monthKey(d), label: MONTHS[d.getUTCMonth()] });
    }
  } else {
    const n = { '3M': 3, '6M': 6, '1Y': 12 }[period];
    from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (n - 1), 1));
    for (let i = 0; i < n; i++) {
      const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1));
      buckets.push({ key: monthKey(d), label: MONTHS[d.getUTCMonth()] });
    }
  }
  to = to || new Date(todayUtc.getTime() + DAY_MS - 1);
  const span = to.getTime() - from.getTime() + 1;
  const prevFrom = new Date(from.getTime() - span);
  return { from, to, prevFrom, unit, buckets };
}

function sumInvoices(list) {
  return list.reduce((a, i) => ({ usd: a.usd + (i.totals?.usd || 0), kz: a.kz + (i.totals?.kz || 0) }), { usd: 0, kz: 0 });
}

function pctChange(cur, prev) {
  if (!prev) return cur > 0 ? 100 : 0;
  return Math.round(((cur - prev) / prev) * 1000) / 10;
}

const INV_STATUS = { PAID: 'Paid', PARTIAL: 'Partial', UNPAID: 'Unpaid' };

// GET /api/dashboard?period=TODAY|7D|1M|3M|6M|1Y|FUTURE   (default 6M), or ?from=&to= for a custom range
// FUTURE is the frame's "Future only" tab: documents dated after today, six monthly buckets from tomorrow.
async function overview(req, res, next) {
  try {
    const hasCustom = Boolean((req.query && req.query.from) || (req.query && req.query.to));
    const period = hasCustom
      ? 'CUSTOM'
      : (['TODAY', '7D', '1M', '3M', '6M', '1Y', 'FUTURE'].includes(String(req.query.period).toUpperCase())
        ? String(req.query.period).toUpperCase() : '6M');
    const built = buildPeriod(period, hasCustom ? { from: req.query.from, to: req.query.to } : null);
    if (built.error) return res.status(400).json({ success: false, message: built.error });
    const { from, to, prevFrom, unit, buckets } = built;

    const live = { status: { $ne: 'CANCELLED' } };
    const [periodInv, prevInv, pendingInv, customersActive, products, recent, containersAwaiting, proformaDrafts] = await Promise.all([
      Invoice.find({ ...live, date: { $gte: from, $lte: to } }).select('totals date').lean(),
      Invoice.find({ ...live, date: { $gte: prevFrom, $lt: from } }).select('totals').lean(),
      Invoice.find({ status: { $in: ['UNPAID', 'PARTIAL'] } }).select('remainingAmount').lean(),
      Customer.find({ isActive: { $ne: false } }).select('createdAt').lean(),
      Product.find({ isActive: { $ne: false } }).select('stock').lean(),
      Invoice.find({ status: { $ne: 'CANCELLED' } }).sort({ date: -1, createdAt: -1 }).limit(5).lean(),
      // the design's "containers awaiting receipt": on the water, at the port, or cleared but not yet received
      Container.countDocuments({ status: { $in: ['IN_TRANSIT', 'AT_PORT', 'CLEARED'] } }),
      // proformas are not approved in this system: a draft is a quote still waiting to be turned into an invoice
      Proforma.countDocuments({ status: 'DRAFT' }),
    ]);

    // stat cards
    const rev = sumInvoices(periodInv);
    const prevRev = sumInvoices(prevInv);
    const startOfMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const units = products.reduce((s, p) => s + (p.stock?.available || 0), 0);
    const LOW_STOCK = await loadLowStock();
    const lowStock = products.filter((p) => (p.stock?.available || 0) <= LOW_STOCK).length;
    const pend = pendingInv.reduce(
      (a, i) => ({ usd: a.usd + (i.remainingAmount?.usd || 0), kz: a.kz + (i.remainingAmount?.kz || 0) }),
      { usd: 0, kz: 0 }
    );

    // chart
    const map = new Map(buckets.map((b) => [b.key, { label: b.label, key: b.key, usd: 0, kz: 0 }]));
    for (const inv of periodInv) {
      const at = new Date(inv.date);
      const k = unit === 'hour' ? hourKey(at) : unit === 'day' ? dayKey(at) : monthKey(at);
      const b = map.get(k);
      if (b) { b.usd += inv.totals?.usd || 0; b.kz += inv.totals?.kz || 0; }
    }
    const chart = [...map.values()].map((b) => ({ ...b, usd: r2(b.usd), kz: r2(b.kz) }));

    // top products (by units sold in the period)
    let topProducts = [];
    const ids = (await Invoice.find({ ...live, date: { $gte: from, $lte: to } }).select('_id').lean()).map((i) => i._id);
    if (ids.length) {
      const agg = await InvoiceItem.aggregate([
        { $match: { invoiceId: { $in: ids } } },
        { $group: {
            _id: '$productId',
            name: { $first: '$nameSnapshot' },
            sku: { $first: '$skuSnapshot' },
            sold: { $sum: '$quantity' },
            revenueUsd: { $sum: { $cond: [{ $eq: ['$currency', 'USD'] }, '$lineTotal', 0] } },
            revenueKz: { $sum: { $cond: [{ $eq: ['$currency', 'Kz'] }, '$lineTotal', 0] } },
        } },
        { $sort: { sold: -1 } },
        { $limit: 5 },
      ]);
      const max = agg.length ? agg[0].sold : 0;
      topProducts = agg.map((a) => ({
        productId: String(a._id),
        name: a.name,
        sku: a.sku,
        sold: a.sold,
        revenueUsd: r2(a.revenueUsd),
        revenueKz: r2(a.revenueKz),
        pct: max ? Math.round((a.sold / max) * 100) : 0,
      }));
    }

    const recentInvoices = recent.map((i) => ({
      id: i.number,
      invoiceId: String(i._id),
      customer: i.customerNameSnapshot,
      date: i.date ? new Date(i.date).toISOString().slice(0, 10) : '',
      amountUsd: i.totals?.usd || 0,
      amountKz: i.totals?.kz || 0,
      status: INV_STATUS[i.status] || i.status,
    }));

    // The frame's Recent activity feed mixes four kinds of event; each row carries its own currency, never a sum.
    const [raInvoices, raCollections, raReturns, raTransfers] = await Promise.all([
      Invoice.find({ ...live, date: { $gte: from, $lte: to } }).sort({ date: -1 }).limit(6).lean(),
      Collection.find({ status: { $ne: 'CANCELLED' }, date: { $gte: from, $lte: to } }).sort({ date: -1 }).limit(6).lean(),
      ReturnInvoice.find({ status: { $ne: 'CANCELLED' }, date: { $gte: from, $lte: to } }).sort({ date: -1 }).limit(6).lean(),
      CashMove.find({ referenceType: 'TRANSFER', direction: 'OUT', date: { $gte: from, $lte: to } }).sort({ date: -1 }).limit(6).lean(),
    ]);
    const stamp = (d) => (d ? new Date(d).getTime() : 0);
    const recentActivity = [
      ...raInvoices.map((i) => ({
        type: 'SALES_INVOICE', reference: i.number, party: i.customerNameSnapshot || '',
        amount: { usd: r2(i.totals?.usd || 0), kz: r2(i.totals?.kz || 0) }, at: i.date,
      })),
      ...raCollections.map((c) => ({
        type: 'COLLECTION', reference: c.number, party: c.customerNameSnapshot || '',
        amount: c.cashboxCurrency === 'USD' ? { usd: r2(c.cashboxAmount || 0), kz: 0 } : { usd: 0, kz: r2(c.cashboxAmount || 0) }, at: c.date,
      })),
      ...raReturns.map((r) => ({
        type: 'RETURN', reference: r.number, party: r.customerNameSnapshot || '',
        amount: { usd: r2(r.totals?.usd || 0), kz: r2(r.totals?.kz || 0) }, at: r.date,
      })),
      ...raTransfers.map((t) => ({
        type: 'CASHBOX_TRANSFER', reference: t.referenceNumber, party: t.description || '',
        amount: t.currency === 'USD' ? { usd: r2(t.amount || 0), kz: 0 } : { usd: 0, kz: r2(t.amount || 0) }, at: t.date,
      })),
    ].sort((a, b) => stamp(b.at) - stamp(a.at)).slice(0, 6)
      .map((row) => ({ ...row, date: row.at ? new Date(row.at).toISOString().slice(0, 10) : '', at: undefined }));

    // The six cards of the dashboard frame. Every figure is per currency; the summary service already reads
    // cashboxes, customer and supplier balances, the collections of the period and the inventory valuation.
    const sum = await getDashboardSummary({ from: from.toISOString(), to: to.toISOString() });
    const cards = {
      sales: { usd: r2(sum.sales.totals.usd), kz: r2(sum.sales.totals.kz) },
      collections: { usd: r2(sum.collections.received.usd), kz: r2(sum.collections.received.kz) },
      customerBalances: { usd: r2(sum.customerReceivables.usd), kz: r2(sum.customerReceivables.kz) },
      supplierBalances: { usd: r2(sum.supplierPayables.usd), kz: r2(sum.supplierPayables.kz) },
      inventoryValueAtCost: { usd: r2(sum.inventoryValuation.available.usd), kz: r2(sum.inventoryValuation.available.kz) },
      cashboxBalances: { usd: r2(sum.cashBalances.usd), kz: r2(sum.cashBalances.kz) },
    };

    res.json({
      success: true,
      data: {
        period,
        range: { from: from.toISOString(), to: to.toISOString() },
        cards,
        recentActivity,
        stats: {
          totalRevenue: { usd: r2(rev.usd), kz: r2(rev.kz), changePct: pctChange(rev.usd, prevRev.usd) },
          activeCustomers: {
            count: customersActive.length,
            newThisMonth: customersActive.filter((c) => c.createdAt >= startOfMonth).length,
          },
          productsInStock: { units: r2(units), products: products.length, lowStock },
          pendingInvoices: { count: pendingInv.length, amountUsd: r2(pend.usd), amountKz: r2(pend.kz) },
        },
        // the "needs attention" panel of the dashboard frame, counted here so the page needs one call
        needsAttention: {
          containersAwaitingReceipt: containersAwaiting,
          itemsBelowMinimumStock: lowStock,
          proformaDraftsAwaitingConversion: proformaDrafts,
        },
        chart,
        topProducts,
        recentInvoices,
      },
    });
  } catch (e) { next(e); }
}

// GET /api/dashboard/summary?from=&to=   (the original financial summary)
async function summary(req, res, next) {
  try {
    const { from, to } = req.query;
    const data = await getDashboardSummary({ from, to });
    res.json({ success: true, data });
  } catch (e) { next(e); }
}

module.exports = { overview, summary };
