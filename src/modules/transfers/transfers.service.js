const WorkerTransfer = require('./workerTransfer');
const Customer = require('../customers/customer');
const Product = require('../inventory/product');
const Invoice = require('../invoices/invoice');
const InvoiceItem = require('../invoices/invoiceItems');
const { createInvoice } = require('../invoices/invoice.service');
const { receiveStock } = require('../inventory/inventory.service');
const { runInTransaction } = require('../../shared/utils/transaction');
const { subMoney, toDecimal } = require('../../shared/utils/money');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { logAudit } = require('../../shared/services/audit.service');

function httpError(code, message) {
  const e = new Error(message);
  e.statusCode = code;
  return e;
}

// Create as PENDING: no stock, no invoice.
async function createTransfer({ customerId, productId, quantity, unitPrice = null, notes = '', date = new Date(), performedBy = null }) {
  if (!customerId) throw httpError(400, 'customerId is required.');
  if (!productId) throw httpError(400, 'productId is required.');
  if (toDecimal(quantity).lte(0)) throw httpError(400, 'quantity must be greater than zero.');

  return runInTransaction(async (session) => {
    const customer = await Customer.findById(customerId).session(session);
    if (!customer) throw httpError(404, 'Customer not found.');
    if (!customer.isActive) throw httpError(400, `Customer "${customer.name}" is inactive.`);
    const product = await Product.findById(productId).session(session);
    if (!product) throw httpError(404, 'Product not found.');

    const number = await getNextSequence('WORKER_TRANSFER', 'TRF', session);
    const [doc] = await WorkerTransfer.create([{
      number,
      status: 'PENDING',
      customerId: customer._id,
      customerNameSnapshot: customer.name,
      productId: product._id,
      skuSnapshot: product.sku,
      nameSnapshot: product.name,
      quantity: toDecimal(quantity).toDecimalPlaces(6).toNumber(),
      unitPrice: unitPrice === null || unitPrice === undefined || unitPrice === '' ? null : Number(unitPrice),
      date,
      notes,
      createdBy: performedBy,
    }], { session });

    await logAudit({
      entityType: 'WorkerTransfer', entityId: doc._id, entityNumber: doc.number,
      action: 'CREATE', reason: notes || `Pending transfer ${doc.number}`,
      before: null, after: { number: doc.number, status: 'PENDING', customer: customer.name },
      performedBy, timestamp: date,
    }, session);
    return { transfer: doc };
  });
}

// PENDING -> COMPLETED: creates a CREDIT invoice for the customer (deducts main warehouse stock,
// adds the amount to the customer's balance, checks the credit limit).
async function completeTransfer({ transferId, performedBy = null, userRole = null, permissions = [], date = new Date() }) {
  // claim it so two clicks cannot create two invoices
  const claimed = await WorkerTransfer.findOneAndUpdate(
    { _id: transferId, status: 'PENDING', completing: { $ne: true } },
    { $set: { completing: true } },
    { new: true }
  );
  if (!claimed) {
    const cur = await WorkerTransfer.findById(transferId).lean();
    if (!cur) throw httpError(404, 'Transfer not found.');
    throw httpError(400, `Only PENDING transfers can be completed (current: ${cur.status}).`);
  }

  try {
    const canCustomPrice = ['SUPER_ADMIN', 'MANAGER'].includes(userRole);
    const item = { productId: claimed.productId, quantity: claimed.quantity };
    if (claimed.unitPrice !== null && claimed.unitPrice !== undefined) item.unitPrice = claimed.unitPrice;

    const { invoice } = await createInvoice({
      customerId: claimed.customerId,
      type: 'CREDIT',
      items: [item],
      payments: [],
      notes: `Transfer ${claimed.number}`,
      performedBy,
      date,
      allowCustomPrice: canCustomPrice,
      permissions,
      userRole,
    });

    const done = await WorkerTransfer.findByIdAndUpdate(
      claimed._id,
      { $set: { status: 'COMPLETED', completing: false, completedAt: date, invoiceId: invoice._id, invoiceNumber: invoice.number } },
      { new: true }
    );
    await logAudit({
      entityType: 'WorkerTransfer', entityId: done._id, entityNumber: done.number,
      action: 'POST', reason: `Completed transfer ${done.number} with invoice ${invoice.number}`,
      before: { status: 'PENDING' }, after: { status: 'COMPLETED', invoiceNumber: invoice.number },
      performedBy, timestamp: date,
    });
    return { transfer: done, invoice };
  } catch (err) {
    await WorkerTransfer.updateOne({ _id: claimed._id }, { $set: { completing: false } });
    throw err;
  }
}

// CANCEL. PENDING: just cancelled. COMPLETED: invoice cancelled, stock returned to main warehouse,
// customer balance reduced. Blocked if the invoice already has payments.
async function cancelTransfer({ transferId, reason = '', performedBy = null, date = new Date() }) {
  return runInTransaction(async (session) => {
    const t = await WorkerTransfer.findById(transferId).session(session);
    if (!t) throw httpError(404, 'Transfer not found.');
    if (t.status === 'CANCELLED') throw httpError(400, `Transfer ${t.number} is already cancelled.`);

    const before = { status: t.status };
    const note = reason || `Cancelled transfer ${t.number}`;

    if (t.status === 'COMPLETED') {
      const inv = await Invoice.findById(t.invoiceId).session(session);
      if (!inv) throw httpError(404, 'Linked invoice not found.');
      if (inv.status === 'CANCELLED') throw httpError(400, `Invoice ${inv.number} is already cancelled.`);
      const paid = toDecimal(inv.paidAmount?.usd || 0).plus(inv.paidAmount?.kz || 0);
      if (inv.status !== 'UNPAID' || paid.gt(0)) {
        throw httpError(400, `Invoice ${inv.number} already has payments (${inv.status}). Cancel is only allowed while it is unpaid; use a return invoice instead.`);
      }

      const items = await InvoiceItem.find({ invoiceId: inv._id }).session(session);
      for (const it of items) {
        await receiveStock({
          productId: it.productId,
          quantity: it.quantity,
          unitCost: it.unitCostSnapshot || 0,
          currency: it.currency,
          stockBucket: 'AVAILABLE',
          referenceType: 'ADJUSTMENT',
          referenceNumber: inv.number,
          reason: `${note} (invoice ${inv.number} cancelled)`,
          performedBy,
          date,
        }, session);
      }

      const cust = await Customer.findById(inv.customerId).session(session);
      if (cust) {
        cust.balances.usd = subMoney(cust.balances.usd, inv.totals.usd, 2);
        cust.balances.kz = subMoney(cust.balances.kz, inv.totals.kz, 2);
        await cust.save({ session });
      }

      inv.status = 'CANCELLED';
      inv.cancelReason = note;
      inv.cancelledAt = date;
      inv.remainingAmount = { usd: 0, kz: 0 };
      await inv.save({ session });

      await logAudit({
        entityType: 'Invoice', entityId: inv._id, entityNumber: inv.number,
        action: 'CANCEL', reason: note,
        before: { status: 'UNPAID' }, after: { status: 'CANCELLED' },
        performedBy, timestamp: date,
      }, session);
    }

    t.status = 'CANCELLED';
    t.cancelledAt = date;
    t.cancelReason = reason;
    await t.save({ session });

    await logAudit({
      entityType: 'WorkerTransfer', entityId: t._id, entityNumber: t.number,
      action: 'CANCEL', reason: note,
      before, after: { status: 'CANCELLED' },
      performedBy, timestamp: date,
    }, session);
    return { transfer: t };
  });
}

module.exports = { createTransfer, completeTransfer, cancelTransfer };
