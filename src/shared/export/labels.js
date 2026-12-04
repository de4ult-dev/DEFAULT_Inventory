// Fixed words on printed documents. Only words change with the language: numbers, dates and currency codes never do.
const L = {
  en: {
    invoice: 'Invoice', returnInvoice: 'Return', collection: 'Collection receipt', supplierPayment: 'Supplier payment',
    container: 'Container', transfer: 'Warehouse transfer', number: 'No.', date: 'Date', status: 'Status', customer: 'Customer',
    supplier: 'Supplier', warehouse: 'Warehouse', type: 'Type', dueDate: 'Due date', notes: 'Notes', item: 'Item', sku: 'SKU',
    qty: 'Qty', discount: 'Disc.', change: 'Change', unitPrice: 'Unit price', lineTotal: 'Total', total: 'Total', collected: 'Collected', open: 'Open', returned: 'Returned',
    payments: 'Payments', cashbox: 'Cashbox', amount: 'Amount', currency: 'Currency', page: 'Page', of: 'of', usd: 'USD', kz: 'Kz',
    phone: 'Phone', taxId: 'Tax ID', printedOn: 'Printed on', items: 'Items', none: '-', from: 'From', to: 'To',
    balance: 'Balance', description: 'Description', reference: 'Reference', category: 'Category', product: 'Product',
    stockReport: 'Stock per warehouse', customerStatement: 'Customer statement', supplierStatement: 'Supplier statement', cashboxReport: 'Cashbox movements',
    salesReport: 'Sales by period', expensesReport: 'Expenses by category', partyBalancesReport: 'Debts by party', inventoryValuationReport: 'Inventory at cost', customersOweUs: 'Customers owe us', weOweSuppliers: 'We owe suppliers', customers: 'Customers', suppliers: 'Suppliers', lastPayment: 'Last payment', code: 'Code', weOwe: 'We owe (+)', paidMinus: 'Paid (-)', opening: 'Opening balance', closing: 'Closing balance',
    debit: 'Debit', credit: 'Credit', direction: 'Direction', in: 'In', out: 'Out', quantity: 'Quantity', cost: 'Cost',
purchaseReturn: 'Purchase return', sourceDocument: 'Source document', auditLog: 'Audit log', party: 'Party', user: 'User',
    productList: 'Products list', barcode: 'Barcode', price: 'Price', stock: 'Stock', stockValue: 'Stock value', all: 'All', active: 'Active', inactive: 'Inactive', productCount: 'Products', lowStockOnly: 'Low stock', yes: 'Yes',
amountInWords: 'Amount in words', signature: 'Signature',
invoices: 'Invoices', reason: 'Reason', refunded: 'Refunded', credited: 'Credited to customer', rate: 'Rate (Kz per USD)', applied: 'Applied to debt', exchange: 'Product exchange', takenBack: 'Taken back from the customer', given: 'Given to the customer', difference: 'Difference', paidByCustomer: 'Paid by the customer', cashboxEffect: 'Cashbox effect', stockEffect: 'Stock effect', createdBy: 'Created by', containerNumber: 'Container no.', departure: 'Departure', arrival: 'Arrival', received: 'Received', receipts: 'Receipts', goods: 'Goods', available: 'Available', damaged: 'Damaged', backToStock: 'Back to stock', condition: 'Condition', value: 'Value',
  },
  ar: {
    invoice: 'فاتورة', returnInvoice: 'مرتجع', collection: 'إيصال تحصيل', supplierPayment: 'دفعة مورد',
    container: 'حاوية', transfer: 'تحويل مخزني', number: 'الرقم', date: 'التاريخ', status: 'الحالة', customer: 'العميل',
    supplier: 'المورد', warehouse: 'المخزن', type: 'النوع', dueDate: 'تاريخ الاستحقاق', notes: 'ملاحظات', item: 'الصنف', sku: 'الكود',
    qty: 'الكمية', discount: 'الخصم', change: 'الباقي', unitPrice: 'سعر الوحدة', lineTotal: 'الإجمالي', total: 'الإجمالي', collected: 'المحصل', open: 'المتبقي', returned: 'المرتجع',
    payments: 'المدفوعات', cashbox: 'الخزنة', amount: 'المبلغ', currency: 'العملة', page: 'صفحة', of: 'من', usd: 'USD', kz: 'Kz',
    phone: 'الهاتف', taxId: 'الرقم الضريبي', printedOn: 'تاريخ الطباعة', items: 'الأصناف', none: '-', from: 'من', to: 'إلى',
    balance: 'الرصيد', description: 'البيان', reference: 'المرجع', category: 'الفئة', product: 'المنتج',
    stockReport: 'المخزون لكل مخزن', customerStatement: 'كشف حساب عميل', supplierStatement: 'كشف حساب مورد', cashboxReport: 'حركة الخزنة',
    salesReport: 'المبيعات حسب الفترة', expensesReport: 'المصروفات حسب النوع', partyBalancesReport: 'المديونيات حسب الطرف', inventoryValuationReport: 'المخزون بسعر التكلفة', customersOweUs: 'مستحق لنا على العملاء', weOweSuppliers: 'مستحق للموردين', customers: 'العملاء', suppliers: 'الموردون', lastPayment: 'آخر دفعة', code: 'الكود', weOwe: 'مستحق علينا', paidMinus: 'مدفوع', opening: 'رصيد أول المدة', closing: 'رصيد آخر المدة',
    debit: 'مدين', credit: 'دائن', direction: 'الاتجاه', in: 'وارد', out: 'صادر', quantity: 'الكمية', cost: 'التكلفة',
    purchaseReturn: 'مرتجع مشتريات', sourceDocument: 'المستند المصدر', auditLog: 'سجل التدقيق', party: 'الطرف', user: 'المستخدم',
    productList: 'قائمة المنتجات', barcode: 'الباركود', price: 'السعر', stock: 'المخزون', stockValue: 'قيمة المخزون', all: 'الكل', active: 'مفعّل', inactive: 'موقوف', productCount: 'عدد المنتجات', lowStockOnly: 'تحت الحد', yes: 'نعم',
amountInWords: 'المبلغ كتابةً', signature: 'التوقيع',
invoices: 'الفواتير', reason: 'السبب', refunded: 'المسترد', credited: 'رصيد للعميل', rate: 'السعر (كوانزا لكل دولار)', applied: 'المطبق على الدين', exchange: 'تبديل منتج', takenBack: 'المستلم من العميل', given: 'المسلّم للعميل', difference: 'الفرق', paidByCustomer: 'دفعها العميل', cashboxEffect: 'أثر الخزنة', stockEffect: 'أثر المخزون', createdBy: 'أنشأها', containerNumber: 'رقم الحاوية', departure: 'المغادرة', arrival: 'الوصول', received: 'المستلم', receipts: 'الاستلامات', goods: 'البضاعة', available: 'المتاح', damaged: 'التالف', backToStock: 'إرجاع للمخزن', condition: 'الحالة', value: 'القيمة',
  },
};
// Status words shown on documents.
const STATUS = {
  en: { Paid: 'Paid', Unpaid: 'Unpaid', Partial: 'Partial', Cancelled: 'Cancelled', Returned: 'Returned', Posted: 'Posted', Draft: 'Draft', Pending: 'Pending', Rejected: 'Rejected', Completed: 'Completed', Arrived: 'Arrived', Cleared: 'Cleared', Processing: 'Processing', 'In Transit': 'In Transit' },
  ar: { Paid: 'مدفوعة', Unpaid: 'غير مدفوعة', Partial: 'مدفوعة جزئياً', Cancelled: 'ملغاة', Returned: 'مرتجعة', Posted: 'مرحّلة', Draft: 'مسودة', Pending: 'قيد الانتظار', Rejected: 'مرفوضة', Completed: 'مكتملة', Arrived: 'وصلت', Cleared: 'تم التخليص', Processing: 'قيد المعالجة', 'In Transit': 'في الطريق' },
};

// ?lang=ar|en wins, then Accept-Language; English when neither says Arabic.
function pickLang(req) {
  const q = String((req.query && req.query.lang) || '').toLowerCase();
  if (q === 'ar' || q === 'en') return q;
  const h = String(req.headers['accept-language'] || '').toLowerCase();
  const first = h.split(',')[0].trim();
  return first.startsWith('ar') ? 'ar' : 'en';
}
const t = (lang, key) => (L[lang] && L[lang][key]) || L.en[key] || key;
const statusWord = (lang, s) => (STATUS[lang] && STATUS[lang][s]) || s;

module.exports = { pickLang, t, statusWord };
