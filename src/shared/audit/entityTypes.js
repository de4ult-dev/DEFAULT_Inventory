// What each audit entity type is called, in English and in Arabic. Shared so the audit page, the
// Arabic reason text written with each entry and the print all read the same names.
const TYPES = {
    Invoice: { en: 'Sales invoice', ar: 'فاتورة بيع' },
    ReturnInvoice: { en: 'Return', ar: 'مرتجع' },
    Collection: { en: 'Collection', ar: 'تحصيل' },
    Expense: { en: 'Expense', ar: 'مصروف' },
    ExpenseCategory: { en: 'Expense category', ar: 'فئة مصروف' },
    PurchaseOrder: { en: 'Purchase', ar: 'مشتريات' },
    PurchaseReturn: { en: 'Purchase return', ar: 'مرتجع مشتريات' },
    SupplierPayment: { en: 'Supplier payment', ar: 'دفعة مورد' },
    Supplier: { en: 'Supplier', ar: 'مورد' },
    SupplierReplacement: { en: 'Supplier replacement', ar: 'استبدال من مورد' },
    Customer: { en: 'Customer', ar: 'عميل' },
    Product: { en: 'Product', ar: 'منتج' },
    ProductExchange: { en: 'Product exchange', ar: 'تبادل منتجات' },
    StockMove: { en: 'Stock movement', ar: 'حركة مخزون' },
    StockOpening: { en: 'Opening stock', ar: 'مخزون افتتاحي' },
    Warehouse: { en: 'Warehouse', ar: 'مخزن' },
    WarehouseTransfer: { en: 'Warehouse transfer', ar: 'تحويل مخزني' },
    WorkerTransfer: { en: 'Worker transfer', ar: 'تحويل عهدة' },
    Cashbox: { en: 'Cashbox', ar: 'خزنة' },
    CashMove: { en: 'Cashbox movement', ar: 'حركة خزنة' },
    CashboxTransfer: { en: 'Cashbox transfer', ar: 'تحويل بين الخزائن' },
    OpeningBalance: { en: 'Opening balance', ar: 'رصيد افتتاحي' },
    Proforma: { en: 'Proforma', ar: 'عرض سعر' },
    ShareLink: { en: 'Share link', ar: 'رابط مشاركة' },
    Settings: { en: 'Settings', ar: 'الإعدادات' },
    User: { en: 'User', ar: 'مستخدم' },
    AiCall: { en: 'AI call', ar: 'سؤال للذكاء الاصطناعي' },
};

module.exports = { TYPES };
