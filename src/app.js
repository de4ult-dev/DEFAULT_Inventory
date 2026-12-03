const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');


// 1. استورد ملف راوتات الـ auth (عدّل المسار حسب مكان الملف عندك، مثلاً ./routes/auth.routes)
const authRoutes = require('./modules/auth/auth.routes');
const chatRoutes = require('./modules/chat/chat.routes');
const customersRoutes = require('./modules/customers/customers.routes');
const productsRoutes = require('./modules/products/products.routes');
const suppliersRoutes = require('./modules/suppliers/suppliers.routes');
const containersRoutes = require('./modules/containers/containers.routes');
const exchangesRoutes = require('./modules/exchanges/exchanges.routes');
const transfersRoutes = require('./modules/transfers/transfers.routes');
const dashboardRoutes = require('./modules/dashboards/dashboard.routes');
const invoicesRoutes = require('./modules/invoices/invoices.routes');
const returnsRoutes = require('./modules/returns/returns.routes');
const proformasRoutes = require('./modules/proformas/proformas.routes');
const cashboxesRoutes = require('./modules/treasury/cashboxes.routes');
const collectionsRoutes = require('./modules/collections/collections.routes');
const expensesRoutes = require('./modules/expenses/expenses.routes');
const reportsRoutes = require('./modules/reports/reports.routes');
const settingsRoutes = require('./modules/settings/settings.routes');
const supplierPaymentsRoutes = require('./modules/supplier-payments/supplierPayments.routes');
const usersRoutes = require('./modules/users/users.routes');
const purchasesRoutes = require('./modules/purchasing/purchases.routes');
const auditRoutes = require('./modules/audit/audit.routes');
const whatsappRoutes = require('./modules/whatsapp/whatsapp.routes');
const openingBalancesRoutes = require('./modules/opening-balances/openingBalances.routes');
const stockOpeningsRoutes = require('./modules/stock-openings/stockOpenings.routes');
const notificationsRoutes = require('./modules/notifications/notifications.routes');
const sharesRoutes = require('./modules/shares/shares.routes');
const purchaseReturnsRoutes = require('./modules/purchase-returns/purchaseReturns.routes');
const warehousesRoutes = require('./modules/warehouses/warehouses.routes');
const warehouseTransfersRoutes = require('./modules/warehouses/warehouseTransfers.routes');

const { corsOptions } = require('./shared/config/cors');
const { buildLimiters } = require('./shared/middlewares/rateLimit');

const app = express();
const limiters = buildLimiters();

// Behind a proxy or load balancer set TRUST_PROXY (e.g. 1) so rate limits see the real client IP.
if (process.env.TRUST_PROXY) {
  const t = process.env.TRUST_PROXY;
  app.set('trust proxy', /^\d+$/.test(t) ? Number(t) : t === 'true' ? true : t);
}

app.use(require('./shared/utils/errorCodes').errorCodeMiddleware);
app.use(helmet());
app.use(cors(corsOptions()));
app.use(express.json({ limit: '10mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: true }));

if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('dev'));
}

app.get('/health', (req, res) => {
  res.status(200).json({ success: true, message: 'DEFAULT API is running' });
});

// 2. ركّب الراوت على /api/auth قبل الـ 404 handler
app.use('/api', (req, res, next) => (req.path.startsWith('/whatsapp') ? next() : limiters.api(req, res, next)));
app.use('/api/auth/login', limiters.login);
app.use('/api/auth/signup', limiters.signup);
app.use('/api/auth/forgot-password', limiters.passwordReset);
app.use('/api/auth/reset-password', limiters.passwordReset);
app.use('/api/auth', authRoutes);

app.use('/api/chat', chatRoutes);
app.use('/api/customers', customersRoutes);
app.use('/api/products', productsRoutes);
app.use('/api/suppliers', suppliersRoutes);
app.use('/api/containers', containersRoutes);
app.use('/api/exchanges', exchangesRoutes);
app.use('/api/transfers', transfersRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/invoices', invoicesRoutes);
app.use('/api/returns', returnsRoutes);
app.use('/api/proformas', proformasRoutes);
app.use('/api/cashboxes', cashboxesRoutes);
app.use('/api/collections', collectionsRoutes);
app.use('/api/expenses', expensesRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/supplier-payments', supplierPaymentsRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/purchases', purchasesRoutes);
app.use('/api/audit-logs', auditRoutes);
app.use('/api/opening-balances', openingBalancesRoutes);
app.use('/api/stock-openings', stockOpeningsRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/shares', sharesRoutes);
app.use('/api/purchase-returns', purchaseReturnsRoutes);
app.use('/api/warehouses', warehousesRoutes);
app.use('/api/warehouse-transfers', warehouseTransfersRoutes);
app.use('/api/whatsapp', whatsappRoutes);

app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Route not found' });
});

app.use((err, req, res, next) => {
  const statusCode = err.statusCode || 500;
  res.status(statusCode).json({
    success: false,
    message: err.message || 'Internal server error',
  });
});

module.exports = app;