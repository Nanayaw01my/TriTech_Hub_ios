const express = require('express');
const router = express.Router();
const { body, param } = require('express-validator');
const { authenticate, authorize } = require('../middleware/auth');
const {
  getDashboard,
  getCustomers,
  getCustomerDetail,
  downloadCustomerFile,
  updateCustomer,
  deleteCustomer,
  getStaff,
  addStaff,
  updateStaff,
  deleteStaff,
  getDevices,
  getDeviceSales,
  addDevice,
  updateDevice,
  deleteDevice,
  lockDevice,
  unlockDevice,
  getDeviceProvisioning,
  getDeviceLocations,
  getStockEnrollment,
  getEnrolledDevices,
  releaseCustomerDevice,
  getPendingActivations,
  approvePlan,
  updateStaffIdentity,
  assignStock,
  setStockPrice,
  reconnectDevice,
  mergeDuplicateDevices,
  getFrp,
  addFrpAccount,
  removeFrpAccount,
  getComputerEnrollScript,
  testSms,
  testCompanyAlert,
  getAdminPayLink,
  listApiKeys,
  createApiKey,
  updateApiKey,
  getUnknownPhones,
  reconnectUnknownPhone,
  getCashUp,
  receiveCash,
  getPaystackCheck,
  recordMissedPaystack,
  getBlacklist,
  blacklistCustomer,
  removeBlacklist,
  getBusinessReport,
  setDeviceCost,
  getSmsBalance,
  listNotes,
  addNote,
  updateNote,
  getFollowUps,
  getTimeline,
  voidPaymentHandler,
  refundSaleHandler,
  waiveLateFeesHandler,
  extraDaysHandler,
  recordAdminPayment,
  getAdmins,
  addAdmin,
  updateAdmin,
  getPaystackBanks,
  setStaffPayout,
  removeStaffPayout,
  returnPlan,
  unenrollDevice,
  returnDeviceToStock,
  getTransactions,
  getReports,
  getAuditLogs,
  resetCustomerPassword,
  getSettings,
  updateSettings,
  getStaffSales,
  updateStaffCommissionRate,
  getCommissions,
  payCommission,
  clearAllData,
  getNotifications,
  getOverdueAccounts,
  getRevenueForecast,
  sendCustomerReminder,
  exportTransactions,
  exportCustomers,
  lockCustomerDevice,
  unlockCustomerDevice,
  downloadBackup,
  globalSearch,
  generateReceipt,
  repossessDevice,
} = require('../controllers/adminController');

// Apply authentication and admin authorization to all routes
// Full admins can use everything below. A collector may only: see customers
// and overdue / call lists, take payments (Pay, Record payment), send
// reminders, add notes and see history.
const ID = '[0-9a-fA-F]{24}';
const COLLECTOR_ALLOWED = [
  ['GET', new RegExp('^/customers/?$')],
  ['GET', new RegExp(`^/customers/${ID}/?$`)],
  ['GET', new RegExp(`^/customers/${ID}/(notes|timeline|pay-link|receipt|statement)/?$`)],
  ['POST', new RegExp(`^/customers/${ID}/(notes|record-payment|remind)/?$`)],
  ['PATCH', new RegExp(`^/notes/${ID}/?$`)],
  ['GET', /^\/(overdue-accounts|follow-ups|search|staff)\/?$/],
];
router.use(authenticate, (req, res, next) => {
  const role = req.user?.role;
  if (role === 'admin' || role === 'superadmin') return next();
  if (role === 'collector' && COLLECTOR_ALLOWED.some(([m, re]) => m === req.method && re.test(req.path))) return next();
  return res.status(403).json({ success: false, message: 'You do not have permission to do this.' });
});

// ─── JOIN-LINK APPLICATIONS (DSR / staff) ────────────────────────────────────
{
  const sa = require('../controllers/staffApplicationController');
  router.get('/staff-applications', sa.listApplications);
  router.put('/staff-applications/settings', sa.setApplicationsOpen);
  router.post('/staff-applications/:id/approve', sa.approveApplication);
  router.post('/staff-applications/:id/reject', sa.rejectApplication);
}

router.delete('/staff/:id/biometric', require('../controllers/biometricController').adminClear);

// ─── BULK SMS (customers, guarantors, staff) ─────────────────────────────────
{
  const bs = require('../controllers/bulkSmsController');
  router.post('/bulk-sms/preview', bs.preview);
  router.post('/bulk-sms/test', bs.sendTest);
  router.post('/bulk-sms', bs.send);
  router.get('/bulk-sms', bs.list);
  router.get('/bulk-sms/:id', bs.one);
  router.post('/bulk-sms/:id/stop', bs.stop);
  router.post('/bulk-sms/:id/retry', bs.retry);
}

// ─── DASHBOARD ───────────────────────────────────────────────────────────────
router.get('/dashboard', getDashboard);
router.get('/overdue-accounts', getOverdueAccounts);

// ─── CUSTOMERS ────────────────────────────────────────────────────────────────
router.get('/customers', getCustomers);
router.get('/customers/export', exportCustomers);
router.get('/contacts/export', require('../controllers/adminController').exportContacts);
router.get('/customers/:id', getCustomerDetail);
router.put(
  '/customers/:id',
  [
    param('id').isMongoId().withMessage('Invalid customer ID.'),
  ],
  updateCustomer
);
router.delete(
  '/customers/:id',
  [param('id').isMongoId().withMessage('Invalid customer ID.')],
  deleteCustomer
);
router.post(
  '/reset-customer-password/:id',
  [
    param('id').isMongoId().withMessage('Invalid customer ID.'),
    body('new_password')
      .notEmpty()
      .withMessage('New password is required.')
      .isLength({ max: 5 })
      .withMessage('Customer password must be at most 5 characters.'),
  ],
  resetCustomerPassword
);
router.post('/customers/:id/lock', [param('id').isMongoId()], lockCustomerDevice);
router.post('/customers/:id/unlock', [param('id').isMongoId()], unlockCustomerDevice);
router.post('/customers/:id/release', [param('id').isMongoId()], releaseCustomerDevice);
router.get('/stock-enrollment', getStockEnrollment);
router.get('/stock-enrollment/computer-script', getComputerEnrollScript);
router.post('/sms/test', testSms);
router.post('/sms/test-company-alert', testCompanyAlert);
router.get('/admins', getAdmins);
router.post('/admins', addAdmin);
router.put('/admins/:id', [param('id').isMongoId()], updateAdmin);
router.get('/enrolled-devices', getEnrolledDevices);
router.get('/activations', getPendingActivations);
router.post('/plans/:id/approve', [param('id').isMongoId()], approvePlan);
router.get('/paystack/banks', getPaystackBanks);
router.put('/staff/:id/payout', [param('id').isMongoId()], setStaffPayout);
router.delete('/staff/:id/payout', [param('id').isMongoId()], removeStaffPayout);
router.post('/plans/:id/return', [param('id').isMongoId()], returnPlan);
router.post('/devices/assign', assignStock);
router.post('/devices/price', setStockPrice);
router.post('/devices/cost', setDeviceCost);
router.get('/business-report', getBusinessReport);
router.get('/business-dashboard', async (req, res) => {
  try {
    const data = await require('../utils/businessDashboard').businessDashboard({ month: req.query.month });
    return res.status(200).json({ success: true, data });
  } catch (e) {
    require('../utils/logger').error('business-dashboard error: %s', e.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
});
// CEO report: ?month=YYYY-MM or ?year=YYYY (default: last month), optional
// ?branch=Bogoso, ?format=xlsx for Excel (default PDF).
router.get('/monthly-report', async (req, res) => {
  try {
    const q = req.query || {};
    const opts = {
      month: /^\d{4}-\d{2}$/.test(String(q.month || '')) ? q.month : undefined,
      year: /^\d{4}$/.test(String(q.year || '')) ? q.year : undefined,
      branch: q.branch ? String(q.branch).slice(0, 60) : undefined,
    };
    const mr = require('../utils/monthlyReport');
    if (q.format === 'xlsx') {
      const data = await mr.monthlyReportData(opts);
      const buf = await require('../utils/reportExcel').reportWorkbook(data);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${mr.fileSlug(data)}.xlsx"`);
      return res.status(200).send(buf);
    }
    const { pdf, filename } = await mr.monthlyReport(opts);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.status(200).send(pdf);
  } catch (e) {
    require('../utils/logger').error('monthly-report error: %s', e.stack || e.message);
    return res.status(500).json({ success: false, message: 'Could not make the report.' });
  }
});
// ── Products (solar & other products sold by DSRs) ─────────────────────────
const productCtl = require('../controllers/productController');
router.get('/products', productCtl.listProducts);
router.post('/products', productCtl.createProduct);
router.put('/products/:id', productCtl.updateProduct);
router.get('/product-stock', productCtl.listStock);
router.post('/product-stock/dispatch', productCtl.dispatch);
router.post('/product-stock/return', productCtl.returnStock);
router.post('/product-stock/set', productCtl.setStockCount);
router.get('/product-sales', productCtl.listSales);
router.post('/product-sales/:id/payment', productCtl.recordPayment);
router.post('/product-sales/:id/cancel', productCtl.cancelSale);
router.get('/product-cash', productCtl.cashCollected);
router.get('/product-settings', productCtl.getProductSettings);
router.put('/product-settings', productCtl.setProductSettings);
router.get('/product-sync', async (req, res) => {
  const s = await require('../models/Settings').getSingleton();
  const { syncConfigured } = require('../utils/shopSync');
  return res.json({ success: true, data: { configured: syncConfigured(), last: s.shop_sync || null } });
});
router.post('/product-sync/run', async (req, res) => {
  try {
    const r = await require('../utils/shopSync').runShopSync({ by: req.user._id });
    return res.json({ success: true, message: r.message, data: r });
  } catch (e) {
    return res.status(e.status || 500).json({ success: false, message: e.status ? e.message : 'Sync failed.' });
  }
});

// DSR monthly statement and customer statement (PDF).
router.get('/staff/:id/statement', [param('id').isMongoId()], async (req, res) => {
  try {
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? req.query.month : undefined;
    const { pdf, filename } = await require('../utils/statements').dsrStatement(req.params.id, month);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.status(200).send(pdf);
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message });
    require('../utils/logger').error('dsr statement: %s', e.stack || e.message);
    return res.status(500).json({ success: false, message: 'Could not make the statement.' });
  }
});
router.get('/customers/:id/statement', [param('id').isMongoId()], async (req, res) => {
  try {
    const { pdf, filename } = await require('../utils/statements').customerStatement(req.params.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.status(200).send(pdf);
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message });
    require('../utils/logger').error('customer statement: %s', e.stack || e.message);
    return res.status(500).json({ success: false, message: 'Could not make the statement.' });
  }
});
router.get('/monthly-report/settings', async (req, res) => {
  const s = await require('../models/Settings').getSingleton();
  const { normalizeBranch } = require('../utils/branch');
  const raw = await require('../models/User').distinct('branch', { role: 'staff', branch: { $nin: [null, ''] } });
  const branches = [...new Set(raw.map(normalizeBranch).filter(Boolean))].sort();
  return res.status(200).json({ success: true, data: { email: s.ceo_report_email || '', default_email: process.env.ADMIN_EMAIL || '', branches } });
});
router.put('/monthly-report/settings', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ success: false, message: 'Type a valid email address.' });
    const s = await require('../models/Settings').getSingleton();
    s.ceo_report_email = email || null;
    await s.save();
    await require('../models/AuditLog').create({ user_id: req.user._id, action: 'settings_updated', details: { ceo_report_email: email || null }, ip_address: req.ip }).catch(() => {});
    return res.status(200).json({ success: true, message: email ? `The monthly report will be emailed to ${email}.` : 'Report email removed.' });
  } catch (e) {
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
});
router.post('/monthly-report/send', async (req, res) => {
  try {
    const month = /^\d{4}-\d{2}$/.test(String(req.body?.month || '')) ? req.body.month : undefined;
    const r = await require('../utils/monthlyReport').sendMonthlyReport({ month });
    return res.status(200).json({ success: true, message: r.emailed ? `Report emailed to ${r.to}, and the summary texted to the company numbers.` : 'Summary texted. The email was not sent: set a report email and check the email settings.' });
  } catch (e) {
    return res.status(500).json({ success: false, message: 'Could not send the report.' });
  }
});
router.put('/business-dashboard/target', async (req, res) => {
  try {
    const raw = req.body?.phones;
    const n = raw === null || raw === '' ? null : Math.round(Number(raw));
    if (n !== null && !(n >= 0 && n <= 100000)) return res.status(400).json({ success: false, message: 'Type a number of phones.' });
    const settings = await require('../models/Settings').getSingleton();
    settings.monthly_sales_target = n;
    await settings.save();
    await require('../models/AuditLog').create({ user_id: req.user._id, action: 'settings_updated', details: { monthly_sales_target: n }, ip_address: req.ip }).catch(() => {});
    return res.status(200).json({ success: true, message: n ? `Monthly target set to ${n} phones.` : 'Target removed.' });
  } catch (e) {
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
});
router.get('/blacklist', getBlacklist);
router.get('/cash-up', getCashUp);
router.post('/cash-up/receive', receiveCash);
router.get('/paystack-check', getPaystackCheck);
router.post('/paystack-check/record', recordMissedPaystack);
router.post('/customers/:id/blacklist', [param('id').isMongoId()], blacklistCustomer);
router.delete('/blacklist/:id', [param('id').isMongoId()], removeBlacklist);
router.post('/devices/merge-duplicates', mergeDuplicateDevices);
router.get('/frp', getFrp);
router.post('/frp', addFrpAccount);
router.delete('/frp/:googleId', removeFrpAccount);
router.post('/devices/:id/return-to-stock', [param('id').isMongoId()], returnDeviceToStock);
router.post('/devices/:id/unenroll', [param('id').isMongoId()], unenrollDevice);
router.post('/devices/:id/reconnect', [param('id').isMongoId()], reconnectDevice);
// Staff phones (company phones used by staff — not for sale).
const staffPhones = require('../controllers/staffPhonesController');
router.get('/staff-phones', staffPhones.listStaffPhones);
router.get('/staff-phones/computer-script', staffPhones.staffComputerScript);
router.get('/staff-phones/app-policy', staffPhones.getAppPolicy);
router.put('/staff-phones/app-policy', staffPhones.setAppPolicy);
router.put('/staff-phones/:id', [param('id').isMongoId()], staffPhones.updateStaffPhone);
router.get('/staff-phones/:id/apps', [param('id').isMongoId()], staffPhones.getPhoneApps);
router.put('/staff-phones/:id/apps', [param('id').isMongoId()], staffPhones.setPhoneApp);
router.post('/staff-phones/:id/wipe', [param('id').isMongoId()], staffPhones.wipeStaffPhone);
router.post('/staff-phones/:id/cancel-wipe', [param('id').isMongoId()], staffPhones.cancelWipeStaffPhone);
router.get('/unknown-phones', getUnknownPhones);
router.get('/api-keys', listApiKeys);
router.post('/api-keys', createApiKey);
router.put('/api-keys/:id', [param('id').isMongoId()], updateApiKey);
router.post('/unknown-phones/:id/reconnect', [param('id').isMongoId()], reconnectUnknownPhone);
router.post('/customers/:id/remind', [param('id').isMongoId()], sendCustomerReminder);
router.post('/customers/:id/record-payment', [param('id').isMongoId()], recordAdminPayment);
router.get('/customers/:id/pay-link', [param('id').isMongoId()], getAdminPayLink);
router.post('/payments/:id/void', [param('id').isMongoId()], voidPaymentHandler);
router.post('/customers/:id/refund-sale', [param('id').isMongoId()], refundSaleHandler);
router.get('/sms/balance', getSmsBalance);
router.get('/customers/:id/notes', [param('id').isMongoId()], listNotes);
router.post('/customers/:id/notes', [param('id').isMongoId()], addNote);
router.patch('/notes/:id', [param('id').isMongoId()], updateNote);
router.get('/follow-ups', getFollowUps);
router.get('/customers/:id/timeline', [param('id').isMongoId()], getTimeline);
router.post('/plans/:id/waive-late-fees', [param('id').isMongoId()], waiveLateFeesHandler);
router.post('/plans/:id/extra-days', [param('id').isMongoId()], extraDaysHandler);
router.post('/plans/:id/change-price', [param('id').isMongoId()], require('../controllers/adminController').changePriceHandler);
router.post('/customers/:id/change-phone', [param('id').isMongoId()], async (req, res) => {
  try {
    const { changeSalePhone } = require('../utils/changePhone');
    const out = await changeSalePhone({ customerId: req.params.id, deviceId: req.body?.device_id, user: req.user, ip: req.ip });
    return res.status(200).json({ success: true, message: out.message });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message });
    require('../utils/logger').error('change-phone error: %s', e.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
});
router.post('/customers/:id/repossess', [param('id').isMongoId().withMessage('Invalid customer ID.')], repossessDevice);

// ─── STAFF ────────────────────────────────────────────────────────────────────
router.get('/staff', getStaff);
router.post(
  '/staff',
  [
    body('name').notEmpty().trim().withMessage('Name is required.'),
    body('email').isEmail().normalizeEmail().withMessage('Valid email is required.'),
    body('password').notEmpty().isLength({ min: 6 }).withMessage('Password must be at least 6 characters.'),
    body('phone').optional().trim(),
    body('ghana_card_id').notEmpty().trim().withMessage('Ghana Card number is required.'),
  ],
  addStaff
);
router.put('/staff/:id/identity', [param('id').isMongoId()], updateStaffIdentity);
router.put(
  '/staff/:id',
  [param('id').isMongoId().withMessage('Invalid staff ID.')],
  updateStaff
);
router.delete(
  '/staff/:id',
  [param('id').isMongoId().withMessage('Invalid staff ID.')],
  deleteStaff
);
router.get('/staff-sales', getStaffSales);
router.patch(
  '/staff/:id/commission',
  [param('id').isMongoId().withMessage('Invalid staff ID.')],
  updateStaffCommissionRate
);
router.get('/commissions', getCommissions);
router.post(
  '/commissions/:staffId/pay',
  [param('staffId').isMongoId().withMessage('Invalid staff ID.')],
  payCommission
);

// ─── DEVICES ──────────────────────────────────────────────────────────────────
router.get('/devices', getDevices);
router.get('/device-sales', getDeviceSales);
router.post(
  '/devices',
  [
    body('model').notEmpty().trim().withMessage('Device model is required.'),
    body('price').isFloat({ min: 0 }).withMessage('Price must be a non-negative number.'),
    body('serial_number').optional().trim(),
    body('udid').optional().trim(),
    body('imei').optional().trim(),
  ],
  addDevice
);
router.put(
  '/devices/:id',
  [param('id').isMongoId().withMessage('Invalid device ID.')],
  updateDevice
);
router.delete(
  '/devices/:id',
  [param('id').isMongoId().withMessage('Invalid device ID.')],
  deleteDevice
);
router.post(
  '/devices/:id/lock',
  [param('id').isMongoId().withMessage('Invalid device ID.')],
  lockDevice
);
router.post(
  '/devices/:id/unlock',
  [param('id').isMongoId().withMessage('Invalid device ID.')],
  unlockDevice
);
router.get(
  '/devices/:id/provision',
  [param('id').isMongoId().withMessage('Invalid device ID.')],
  getDeviceProvisioning
);
router.get(
  '/devices/:id/locations',
  [param('id').isMongoId().withMessage('Invalid device ID.')],
  getDeviceLocations
);

// ─── TRANSACTIONS ─────────────────────────────────────────────────────────────
router.get('/transactions/export', exportTransactions);
router.get('/transactions', getTransactions);

// ─── REPORTS ──────────────────────────────────────────────────────────────────
router.get('/reports', getReports);
router.get('/revenue-forecast', getRevenueForecast);

// ─── AUDIT LOGS ───────────────────────────────────────────────────────────────
router.get('/audit-logs', getAuditLogs);

// ─── SETTINGS ─────────────────────────────────────────────────────────────────
router.get('/settings', getSettings);
router.put('/settings', updateSettings);

// ─── NOTIFICATIONS ────────────────────────────────────────────────────────────
router.get('/notifications', getNotifications);

// ─── BACKUP ───────────────────────────────────────────────────────────────────
router.get('/backup', downloadBackup);

// ─── GLOBAL SEARCH ────────────────────────────────────────────────────────────
router.get('/search', globalSearch);

// ─── PDF RECEIPT ──────────────────────────────────────────────────────────────
router.get('/customers/:id/receipt', generateReceipt);
router.get('/customers/:id/file', downloadCustomerFile);

// ─── DANGER ZONE ──────────────────────────────────────────────────────────────
router.delete('/clear-all-data', clearAllData);

module.exports = router;
