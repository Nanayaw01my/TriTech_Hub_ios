/**
 * SmartLock API: /api/smartlock/*. Off (404) unless SMARTLOCK_ENABLED is on.
 *
 * Who can do what (existing app roles, nothing new on the users collection):
 *   admin / superadmin  everything, incl. secret keys, special codes, voids, settings
 *   collector (office)  customers, devices, payments, normal codes, reports
 *   staff (DSR)         their own customers and devices, payments, normal codes
 *   + technician        (any staff/collector an admin ticks): test/lock/paid-off
 *                       codes and the provisioning screen
 */
const express = require('express');
const mongoose = require('mongoose');
const rateLimit = require('express-rate-limit');
const { authenticate } = require('../middleware/auth');
const logger = require('../utils/logger');
const User = require('../models/User');
const { enabled } = require('./config');
const keys = require('./keys');
const M = require('./models');
const S = require('./service');
const { formatCode } = require('./codes');

const router = express.Router();
const isId = (v) => mongoose.isValidObjectId(String(v || ''));
const esc = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ── Gate, login and SmartLock role ────────────────────────────────────────
router.get('/status', authenticate, (req, res) => res.json({ success: true, data: { enabled: enabled() && ['superadmin', 'admin', 'collector', 'staff'].includes(req.user.role) } }));
router.use((req, res, next) => (enabled() ? next() : res.status(404).json({ success: false, message: 'Not found.' })));
router.use(authenticate);
router.use(async (req, res, next) => {
  const role = { superadmin: 'admin', admin: 'admin', collector: 'office', staff: 'staff' }[req.user.role];
  if (!role) return res.status(403).json({ success: false, message: 'SmartLock is for company staff.' });
  let technician = role === 'admin';
  if (!technician) technician = !!(await M.Member.findOne({ user_id: req.user._id, technician: true }).lean());
  req.sl = { role, admin: role === 'admin', technician, staff: role === 'staff' };
  return next();
});
const need = (test, msg) => (req, res, next) => (test(req.sl) ? next() : res.status(403).json({ success: false, message: msg }));
const adminOnly = need((s) => s.admin, 'Only an admin can do this.');
const techOnly = need((s) => s.admin || s.technician, 'Only an admin or a SmartLock technician can do this.');
const officeUp = need((s) => !s.staff, 'Ask the office for this.');

// Code generation: 30 a minute per user.
const codeLimit = rateLimit({
  windowMs: 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `sl:${req.user?._id || req.ip}`,
  message: { success: false, message: 'Too many codes in a minute. Wait a moment.' },
});

const audit = (req, action, entity, entityId, details = {}) => M.Audit.create({
  user_id: req.user._id, action, entity, entity_id: entityId ? String(entityId) : null, details, ip: req.ip,
}).catch((e) => logger.warn('[smartlock] audit failed: %s', e.message));

const fail = (res, e, where) => {
  if (e instanceof S.SmartlockError || e instanceof keys.KeyError || e.name === 'CodeError') {
    return res.status(e.status || (e instanceof keys.KeyError ? 503 : 400)).json({ success: false, message: e.message, ...(e.needs_ack ? { needs_ack: true } : {}) });
  }
  if (e.name === 'ValidationError') return res.status(400).json({ success: false, message: Object.values(e.errors)[0]?.message || 'Check the details.' });
  logger.error('[smartlock] %s: %s', where, e.message);
  return res.status(500).json({ success: false, message: 'Server error.' });
};

// ── What this user may see (staff: only their own customers/devices) ──────
async function scope(req) {
  if (!req.sl.staff) return { customers: {}, devices: {} };
  const mine = await M.Customer.find({ created_by: req.user._id }).distinct('_id');
  return { customers: { created_by: req.user._id }, devices: { $or: [{ created_by: req.user._id }, { customer_id: { $in: mine } }] } };
}
async function loadDevice(req, id) {
  if (!isId(id)) throw new S.SmartlockError('Device not found.', 404);
  const sc = await scope(req);
  const d = await M.Device.findOne({ _id: id, ...sc.devices }).lean();
  if (!d) throw new S.SmartlockError('Device not found.', 404);
  return d;
}
async function loadCustomer(req, id) {
  if (!isId(id)) throw new S.SmartlockError('Customer not found.', 404);
  const sc = await scope(req);
  const c = await M.Customer.findOne({ _id: id, ...sc.customers }).lean();
  if (!c) throw new S.SmartlockError('Customer not found.', 404);
  return c;
}

// ── Views ─────────────────────────────────────────────────────────────────
const names = async (ids) => {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  const users = list.length ? await User.find({ _id: { $in: list } }).select('name').lean() : [];
  return new Map(users.map((u) => [String(u._id), u.name]));
};
async function sums(deviceIds) {
  const rows = await M.Payment.aggregate([{ $match: { device_id: { $in: deviceIds } } }, { $group: { _id: '$device_id', s: { $sum: '$amount' }, last: { $max: '$paid_at' } } }]);
  return new Map(rows.map((r) => [String(r._id), r]));
}
function deviceRow(d, plan, collected, customer) {
  const summary = S.planSummary(plan, collected, d);
  return {
    _id: d._id, serial: d.serial, product_type: d.product_type, brand: d.brand, model: d.model, maker_serial: d.maker_serial,
    customer: customer ? { _id: customer._id, name: customer.name, phone: customer.phone } : null,
    status: S.deviceStatus(d), paid_until: d.paid_until, paid_off: d.paid_off, code_counter: d.code_counter,
    unused_codes: S.unusedRun(d), install_date: d.install_date, plan: summary, created_at: d.created_at,
  };
}
function codeView(c, device, users, payment = null, customer = null, nextDue = null) {
  const message = S.customerMessage({ device, code: c, payment, nextDue });
  return {
    _id: c._id, counter: c.counter, type: c.type, value: c.value, code: c.code, code_display: formatCode(c.code),
    reason: c.reason, paid_until_after: c.paid_until_after, created_at: c.created_at, created_by: users?.get(String(c.created_by)) || null,
    voided: c.voided, void_reason: c.void_reason, confirmed: !!c.confirmed_at || (device.confirmed_counter || 0) >= c.counter,
    payment_id: c.payment_id, message, links: S.shareLinks(customer?.phone, message),
  };
}

// ── Me ────────────────────────────────────────────────────────────────────
router.get('/me', (req, res) => res.json({ success: true, data: { ...req.sl, keys_ready: keys.ready(), product_types: M.PRODUCT_TYPES, methods: M.METHODS } }));

// ── Dashboard ─────────────────────────────────────────────────────────────
router.get('/dashboard', async (req, res) => {
  try {
    const sc = await scope(req);
    const [customers, devices] = await Promise.all([M.Customer.countDocuments(sc.customers), M.Device.find(sc.devices).lean()]);
    const ids = devices.map((d) => d._id);
    const [plans, paid] = await Promise.all([M.Plan.find({ device_id: { $in: ids } }).lean(), sums(ids)]);
    const planOf = new Map(plans.map((p) => [String(p.device_id), p]));
    const custMap = new Map((await M.Customer.find({ _id: { $in: devices.map((d) => d.customer_id) } }).select('name phone').lean()).map((c) => [String(c._id), c]));
    const now = Date.now();
    const month0 = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const rows = devices.map((d) => deviceRow(d, planOf.get(String(d._id)), paid.get(String(d._id))?.s || 0, custMap.get(String(d.customer_id))));
    const count = (st) => rows.filter((r) => r.status === st).length;
    const money = rows.reduce((a, r) => ({ contract: a.contract + (r.plan?.total_price || 0), collected: a.collected + (r.plan?.paid || 0), outstanding: a.outstanding + (r.plan?.balance || 0) }), { contract: 0, collected: 0, outstanding: 0 });
    const monthAgg = await M.Payment.aggregate([{ $match: { paid_at: { $gte: month0 }, device_id: { $in: ids } } }, { $group: { _id: null, s: { $sum: '$amount' } } }]);
    const soon = rows.filter((r) => r.status === 'ACTIVE' && new Date(r.paid_until).getTime() - now <= 7 * S.DAY).sort((a, b) => new Date(a.paid_until) - new Date(b.paid_until));
    const expired = rows.filter((r) => r.status === 'EXPIRED').sort((a, b) => new Date(a.paid_until) - new Date(b.paid_until));
    const [recentPays, recentCodes] = await Promise.all([
      M.Payment.find({ device_id: { $in: ids } }).sort({ paid_at: -1, created_at: -1 }).limit(10).lean(),
      M.Code.find({ device_id: { $in: ids } }).sort({ created_at: -1 }).limit(10).lean(),
    ]);
    const devMap = new Map(devices.map((d) => [String(d._id), d]));
    const users = await names([...recentPays.map((p) => p.received_by), ...recentCodes.map((c) => c.created_by)]);
    return res.json({ success: true, data: {
      totals: { customers, devices: rows.length, active: count('ACTIVE'), expired: count('EXPIRED'), paid_off: count('PAID_OFF'), not_activated: count('NOT_ACTIVATED') },
      money: { contract: S.r2(money.contract), collected: S.r2(money.collected), outstanding: S.r2(money.outstanding), this_month: S.r2(monthAgg[0]?.s || 0) },
      expiring_soon: soon.slice(0, 50), expired: expired.slice(0, 50),
      recent_payments: recentPays.map((p) => ({ _id: p._id, amount: p.amount, method: p.method, paid_at: p.paid_at, device: devMap.get(String(p.device_id))?.serial, device_id: p.device_id, customer: custMap.get(String(devMap.get(String(p.device_id))?.customer_id))?.name, received_by: users.get(String(p.received_by)) || null })),
      recent_codes: recentCodes.map((c) => ({ _id: c._id, type: c.type, value: c.value, counter: c.counter, code_display: formatCode(c.code), created_at: c.created_at, voided: c.voided, device: devMap.get(String(c.device_id))?.serial, device_id: c.device_id, created_by: users.get(String(c.created_by)) || null })),
    } });
  } catch (e) { return fail(res, e, 'dashboard'); }
});

// ── Customers ─────────────────────────────────────────────────────────────
const cleanCustomer = (b) => {
  const s = (v, n) => (v === undefined ? undefined : (String(v ?? '').trim().slice(0, n) || null));
  const out = { name: s(b.name, 100), phone: s(b.phone, 20), alt_phone: s(b.alt_phone, 20), location: s(b.location, 200), ghana_card: s(b.ghana_card, 20)?.toUpperCase() ?? (b.ghana_card === undefined ? undefined : null), notes: s(b.notes, 1000) };
  Object.keys(out).forEach((k) => out[k] === undefined && delete out[k]);
  return out;
};
const checkCustomer = (c, creating) => {
  if ((creating || c.name !== undefined) && !(c.name && c.name.length >= 2)) throw new S.SmartlockError("Enter the customer's name.");
  if ((creating || c.phone !== undefined) && !S.intlPhone(c.phone)) throw new S.SmartlockError('Enter a valid phone number, e.g. 0244123456.');
  if (c.alt_phone && !S.intlPhone(c.alt_phone)) throw new S.SmartlockError('Check the alternative phone number.');
  if (c.ghana_card && !/^GHA-?\d{9}-?\d$/i.test(c.ghana_card)) throw new S.SmartlockError('Ghana Card number looks like GHA-123456789-0 (or leave it blank).');
};

router.get('/customers', async (req, res) => {
  try {
    const sc = await scope(req);
    const q = String(req.query.q || '').trim();
    let filter = { ...sc.customers };
    if (q) {
      const rx = new RegExp(esc(q), 'i');
      const bySerial = await M.Device.find({ $or: [{ serial: rx }, { maker_serial: rx }] }).distinct('customer_id');
      filter = { $and: [sc.customers, { $or: [{ name: rx }, { phone: rx }, { alt_phone: rx }, { _id: { $in: bySerial } }] }] };
    }
    const list = await M.Customer.find(filter).sort({ name: 1 }).limit(300).lean();
    const devs = await M.Device.find({ customer_id: { $in: list.map((c) => c._id) } }).select('customer_id serial paid_until paid_off code_counter').lean();
    return res.json({ success: true, data: list.map((c) => {
      const mine = devs.filter((d) => String(d.customer_id) === String(c._id));
      return { ...c, devices: mine.map((d) => ({ _id: d._id, serial: d.serial, status: S.deviceStatus(d) })) };
    }) });
  } catch (e) { return fail(res, e, 'customers'); }
});
router.post('/customers', async (req, res) => {
  try {
    const c = cleanCustomer(req.body || {});
    checkCustomer(c, true);
    const doc = await M.Customer.create({ ...c, created_by: req.user._id });
    audit(req, 'customer_created', 'customer', doc._id, { name: doc.name });
    return res.status(201).json({ success: true, message: `${doc.name} added.`, data: doc });
  } catch (e) { return fail(res, e, 'customer create'); }
});
router.get('/customers/:id', async (req, res) => {
  try {
    const c = await loadCustomer(req, req.params.id);
    const devices = await M.Device.find({ customer_id: c._id }).lean();
    const ids = devices.map((d) => d._id);
    const [plans, paid, payments, codes] = await Promise.all([
      M.Plan.find({ device_id: { $in: ids } }).lean(), sums(ids),
      M.Payment.find({ device_id: { $in: ids } }).sort({ paid_at: -1 }).limit(200).lean(),
      M.Code.find({ device_id: { $in: ids } }).sort({ created_at: -1 }).limit(200).lean(),
    ]);
    const planOf = new Map(plans.map((p) => [String(p.device_id), p]));
    const rows = devices.map((d) => deviceRow(d, planOf.get(String(d._id)), paid.get(String(d._id))?.s || 0, c));
    const users = await names([...payments.map((p) => p.received_by), ...codes.map((x) => x.created_by)]);
    const devMap = new Map(devices.map((d) => [String(d._id), d]));
    return res.json({ success: true, data: {
      customer: c, devices: rows,
      balance: S.r2(rows.reduce((a, r) => a + (r.plan?.balance || 0), 0)),
      payments: payments.map((p) => ({ ...p, device: devMap.get(String(p.device_id))?.serial, received_by_name: users.get(String(p.received_by)) || null })),
      codes: codes.map((x) => ({ ...codeView(x, devMap.get(String(x.device_id)), users, null, c), device: devMap.get(String(x.device_id))?.serial, device_id: x.device_id })),
    } });
  } catch (e) { return fail(res, e, 'customer'); }
});
router.put('/customers/:id', async (req, res) => {
  try {
    const cur = await loadCustomer(req, req.params.id);
    const c = cleanCustomer(req.body || {});
    checkCustomer(c, false);
    await M.Customer.updateOne({ _id: cur._id }, { $set: c });
    audit(req, 'customer_updated', 'customer', cur._id, { fields: Object.keys(c) });
    return res.json({ success: true, message: 'Saved.' });
  } catch (e) { return fail(res, e, 'customer update'); }
});

/**
 * DELETE /customers/:id (admin). A customer with devices is deleted only with
 * confirm: "DELETE", and takes their devices, plans, payments and codes with
 * them. A deleted device's key is gone for good: its controller can never get
 * a code again unless it is set up as a new device. Kept in the audit log.
 */
router.delete('/customers/:id', adminOnly, async (req, res) => {
  try {
    const c = await loadCustomer(req, req.params.id);
    const devices = await M.Device.find({ customer_id: c._id }).select('serial').lean();
    const ids = devices.map((d) => d._id);
    if (devices.length && String(req.body?.confirm || '').trim().toUpperCase() !== 'DELETE') {
      const [payments, codes] = await Promise.all([M.Payment.countDocuments({ device_id: { $in: ids } }), M.Code.countDocuments({ device_id: { $in: ids } })]);
      return res.status(409).json({ success: false, needs_confirm: true, message: `${c.name} has ${devices.length} device(s) (${devices.map((d) => d.serial).join(', ')}), ${payments} payment(s) and ${codes} code(s). Type DELETE to remove them all.`, data: { devices: devices.map((d) => d.serial), payments, codes } });
    }
    const counts = await S.runTx(async (session) => {
      const o = { session };
      const r = {
        codes: (await M.Code.deleteMany({ device_id: { $in: ids } }, o)).deletedCount,
        payments: (await M.Payment.deleteMany({ device_id: { $in: ids } }, o)).deletedCount,
        plans: (await M.Plan.deleteMany({ device_id: { $in: ids } }, o)).deletedCount,
        devices: (await M.Device.deleteMany({ _id: { $in: ids } }, o)).deletedCount,
      };
      await M.Customer.deleteOne({ _id: c._id }, o);
      return r;
    });
    await audit(req, 'customer_deleted', 'customer', c._id, { name: c.name, phone: c.phone, serials: devices.map((d) => d.serial), deleted: counts });
    return res.json({ success: true, message: devices.length ? `${c.name} and ${devices.length} device(s) deleted.` : `${c.name} deleted.` });
  } catch (e) { return fail(res, e, 'customer delete'); }
});

// ── Devices ───────────────────────────────────────────────────────────────
router.get('/devices', async (req, res) => {
  try {
    const sc = await scope(req);
    const q = String(req.query.q || '').trim();
    const filter = { ...sc.devices };
    const and = [filter];
    if (q) {
      const rx = new RegExp(esc(q), 'i');
      const custs = await M.Customer.find({ $or: [{ name: rx }, { phone: rx }] }).distinct('_id');
      and.push({ $or: [{ serial: rx }, { maker_serial: rx }, { model: rx }, { brand: rx }, { customer_id: { $in: custs } }] });
    }
    const devices = await M.Device.find({ $and: and }).sort({ serial: -1 }).limit(500).lean();
    const ids = devices.map((d) => d._id);
    const [plans, paid, custs] = await Promise.all([
      M.Plan.find({ device_id: { $in: ids } }).lean(), sums(ids),
      M.Customer.find({ _id: { $in: devices.map((d) => d.customer_id) } }).select('name phone').lean(),
    ]);
    const planOf = new Map(plans.map((p) => [String(p.device_id), p]));
    const custMap = new Map(custs.map((c) => [String(c._id), c]));
    let rows = devices.map((d) => deviceRow(d, planOf.get(String(d._id)), paid.get(String(d._id))?.s || 0, custMap.get(String(d.customer_id))));
    if (req.query.status) rows = rows.filter((r) => r.status === String(req.query.status).toUpperCase());
    return res.json({ success: true, data: rows });
  } catch (e) { return fail(res, e, 'devices'); }
});

router.post('/devices', codeLimit, async (req, res) => {
  try {
    const b = req.body || {};
    await loadCustomer(req, b.customer_id);
    const out = await S.registerDevice(b, req.user);
    audit(req, 'device_registered', 'device', out.device._id, { serial: out.device.serial, deposit: out.first?.payment?.amount || 0, first_code_counter: out.first?.code?.counter || null });
    let first = null;
    if (out.first) {
      const plan = await M.Plan.findOne({ device_id: out.device._id }).lean();
      const sum = S.planSummary(plan, out.first.payment.amount, out.first.device);
      first = { payment: out.first.payment, code: codeView(out.first.code, out.first.device, null, out.first.payment, out.customer, sum?.next_due) };
    }
    return res.status(201).json({ success: true, message: `${out.device.serial} registered.`, data: { device: { _id: out.device._id, serial: out.device.serial }, first } });
  } catch (e) { return fail(res, e, 'device create'); }
});

router.get('/devices/:id', async (req, res) => {
  try {
    const d = await loadDevice(req, req.params.id);
    const [plan, collected, customer, payments, codes] = await Promise.all([
      M.Plan.findOne({ device_id: d._id }).lean(), S.collectedFor(d._id), M.Customer.findById(d.customer_id).lean(),
      M.Payment.find({ device_id: d._id }).sort({ paid_at: -1, created_at: -1 }).lean(),
      M.Code.find({ device_id: d._id }).sort({ counter: -1 }).lean(),
    ]);
    const users = await names([...payments.map((p) => p.received_by), ...codes.map((c) => c.created_by), d.installer_id]);
    const row = deviceRow(d, plan, collected, customer);
    const warnings = [];
    if (row.unused_codes >= 8) warnings.push(`${row.unused_codes} codes not yet confirmed by the customer. The device accepts at most 10 ahead: confirm which codes were entered.`);
    return res.json({ success: true, data: {
      ...row, installer: users.get(String(d.installer_id)) || null, customer, plan_raw: plan, warnings,
      payments: payments.map((p) => ({ ...p, received_by_name: users.get(String(p.received_by)) || null })),
      codes: codes.map((c) => codeView(c, d, users, payments.find((p) => String(p._id) === String(c.payment_id)) || null, customer)),
      can: { special: req.sl.admin || req.sl.technician, provision: req.sl.admin || req.sl.technician, void: req.sl.admin, edit_payment: req.sl.admin },
    } });
  } catch (e) { return fail(res, e, 'device'); }
});

router.put('/devices/:id', async (req, res) => {
  try {
    const d = await loadDevice(req, req.params.id);
    const b = req.body || {};
    const set = {};
    const s = (v, n) => (String(v ?? '').trim().slice(0, n) || null);
    for (const [k, n] of [['brand', 60], ['model', 60], ['maker_serial', 60]]) if (b[k] !== undefined) set[k] = s(b[k], n);
    if (b.product_type !== undefined) { if (!M.PRODUCT_TYPES.includes(b.product_type)) throw new S.SmartlockError('Choose the product type.'); set.product_type = b.product_type; }
    if (b.install_date !== undefined) { const t = new Date(b.install_date); if (Number.isNaN(t.getTime())) throw new S.SmartlockError('Check the install date.'); set.install_date = t; }
    if (b.installer_id !== undefined) set.installer_id = isId(b.installer_id) ? b.installer_id : null;
    if (b.plan && !req.sl.staff) {
      const plan = S.checkPlan(b.plan);
      await M.Plan.updateOne({ device_id: d._id }, { $set: plan }, { upsert: true });
      audit(req, 'plan_updated', 'device', d._id, { serial: d.serial, plan });
    }
    if (Object.keys(set).length) await M.Device.updateOne({ _id: d._id }, { $set: set });
    audit(req, 'device_updated', 'device', d._id, { serial: d.serial, fields: Object.keys(set) });
    return res.json({ success: true, message: 'Saved.' });
  } catch (e) { return fail(res, e, 'device update'); }
});

// The two lines for the ESP32 firmware. Every view is audit-logged.
router.get('/devices/:id/provisioning', techOnly, async (req, res) => {
  try {
    const d = await loadDevice(req, req.params.id);
    const full = await M.Device.findById(d._id).select('+secret_key_encrypted').lean();
    const keyHex = keys.open(full.secret_key_encrypted);
    await audit(req, 'secret_key_viewed', 'device', d._id, { serial: d.serial });
    return res.json({ success: true, data: { serial: d.serial, lines: `const char* DEVICE_ID      = "${d.serial}";\nconst char* DEVICE_KEY_HEX = "${keyHex}";` } });
  } catch (e) { return fail(res, e, 'provisioning'); }
});

// ── Payments → code ───────────────────────────────────────────────────────
async function smsCode(req, code, device, customer, message) {
  const { sendSMS } = require('../utils/sms');
  const r = await sendSMS(customer.phone, message);
  const ok = !!(r && (r.ok || r.retry === false));
  audit(req, ok ? 'code_sms_sent' : 'code_sms_failed', 'code', code._id, { serial: device.serial, counter: code.counter });
  return ok;
}

router.post('/devices/:id/payments', codeLimit, async (req, res) => {
  try {
    const d = await loadDevice(req, req.params.id);
    const out = await S.recordPayment(d._id, req.body || {}, req.user);
    const [plan, collected, customer] = await Promise.all([M.Plan.findOne({ device_id: d._id }).lean(), S.collectedFor(d._id), M.Customer.findById(d.customer_id).lean()]);
    const summary = S.planSummary(plan, collected, out.device);
    const view = codeView(out.code, out.device, null, out.payment, customer, summary?.next_due);
    audit(req, 'payment_recorded', 'payment', out.payment._id, { serial: d.serial, amount: out.payment.amount, method: out.payment.method, code_counter: out.code.counter, type: out.code.type, value: out.code.value });
    let sms = null;
    if (req.body?.send_sms) sms = await smsCode(req, out.code, out.device, customer, view.message).catch(() => false);
    return res.status(201).json({ success: true, message: 'Payment recorded and code made.', data: {
      payment: out.payment, code: view, sms_sent: sms, device: { _id: d._id, serial: d.serial, paid_until: out.device.paid_until, paid_off: out.device.paid_off },
      customer: { name: customer?.name, phone: customer?.phone }, plan: summary,
    } });
  } catch (e) { return fail(res, e, 'payment'); }
});

// Lock now / paid off / test minutes.
router.post('/devices/:id/codes', codeLimit, techOnly, async (req, res) => {
  try {
    const d = await loadDevice(req, req.params.id);
    const b = req.body || {};
    const out = await S.specialCode(d._id, { type: b.type, value: b.value, reason: b.reason, ackUnused: b.ack_unused }, req.user);
    const customer = await M.Customer.findById(d.customer_id).lean();
    audit(req, 'special_code', 'code', out.code._id, { serial: d.serial, type: out.code.type, value: out.code.value, counter: out.code.counter, reason: out.code.reason });
    return res.status(201).json({ success: true, data: { code: codeView(out.code, out.device, null, null, customer), device: { _id: d._id, serial: d.serial, paid_until: out.device.paid_until, paid_off: out.device.paid_off }, customer: { name: customer?.name, phone: customer?.phone } } });
  } catch (e) { return fail(res, e, 'special code'); }
});

// Re-show (never makes a new code), confirm, void, SMS.
async function loadCode(req) {
  if (!isId(req.params.id)) throw new S.SmartlockError('Code not found.', 404);
  const c = await M.Code.findById(req.params.id).lean();
  if (!c) throw new S.SmartlockError('Code not found.', 404);
  const d = await loadDevice(req, c.device_id);
  return { c, d };
}
router.get('/codes/:id', async (req, res) => {
  try {
    const { c, d } = await loadCode(req);
    const [customer, payment] = await Promise.all([M.Customer.findById(d.customer_id).lean(), c.payment_id ? M.Payment.findById(c.payment_id).lean() : null]);
    const users = await names([c.created_by]);
    return res.json({ success: true, data: { code: codeView(c, d, users, payment, customer, c.paid_until_after), device: { _id: d._id, serial: d.serial }, customer: { name: customer?.name, phone: customer?.phone } } });
  } catch (e) { return fail(res, e, 'code'); }
});
router.post('/codes/:id/confirm', async (req, res) => {
  try {
    const { c, d } = await loadCode(req);
    await M.Code.updateOne({ _id: c._id, confirmed_at: null }, { $set: { confirmed_at: new Date() } });
    await M.Device.updateOne({ _id: d._id, confirmed_counter: { $lt: c.counter } }, { $set: { confirmed_counter: c.counter } });
    audit(req, 'code_confirmed', 'code', c._id, { serial: d.serial, counter: c.counter });
    return res.json({ success: true, message: `Code ${c.counter} marked as entered (and the ones before it).` });
  } catch (e) { return fail(res, e, 'confirm'); }
});
router.post('/codes/:id/void', adminOnly, async (req, res) => {
  try {
    const { c, d } = await loadCode(req);
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) throw new S.SmartlockError('Give a reason.');
    if (c.voided) throw new S.SmartlockError('Already voided.');
    await M.Code.updateOne({ _id: c._id }, { $set: { voided: true, void_reason: reason.slice(0, 200), voided_by: req.user._id } });
    audit(req, 'code_voided', 'code', c._id, { serial: d.serial, counter: c.counter, reason });
    return res.json({ success: true, message: 'Marked void in our records. The code still works on the device if the customer has it.' });
  } catch (e) { return fail(res, e, 'void'); }
});
router.post('/codes/:id/sms', codeLimit, async (req, res) => {
  try {
    const { c, d } = await loadCode(req);
    if (c.voided) throw new S.SmartlockError('This code is voided.');
    const [customer, payment] = await Promise.all([M.Customer.findById(d.customer_id).lean(), c.payment_id ? M.Payment.findById(c.payment_id).lean() : null]);
    const view = codeView(c, d, null, payment, customer, c.paid_until_after);
    const ok = await smsCode(req, c, d, customer, view.message);
    return ok ? res.json({ success: true, message: `SMS sent to ${customer.phone}.` }) : res.status(502).json({ success: false, message: 'The SMS could not be sent. Use WhatsApp or copy the message.' });
  } catch (e) { return fail(res, e, 'sms'); }
});

// Payment details (not the amount: the code is already made from it).
router.put('/payments/:id', adminOnly, async (req, res) => {
  try {
    if (!isId(req.params.id)) throw new S.SmartlockError('Payment not found.', 404);
    const p = await M.Payment.findById(req.params.id).lean();
    if (!p) throw new S.SmartlockError('Payment not found.', 404);
    const b = req.body || {};
    const set = {};
    if (b.method !== undefined) { if (!M.METHODS.includes(b.method)) throw new S.SmartlockError('Choose the payment method.'); set.method = b.method; }
    if (b.reference !== undefined) set.reference = String(b.reference || '').trim().slice(0, 80) || null;
    if (b.notes !== undefined) set.notes = String(b.notes || '').trim().slice(0, 300) || null;
    await M.Payment.updateOne({ _id: p._id }, { $set: set });
    audit(req, 'payment_edited', 'payment', p._id, { before: { method: p.method, reference: p.reference, notes: p.notes }, after: set });
    return res.json({ success: true, message: 'Saved.' });
  } catch (e) { return fail(res, e, 'payment edit'); }
});

// ── Reports (CSV with ?format=csv) ────────────────────────────────────────
const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // never a formula in Excel
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const sendCsv = (res, name, header, rows) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
  return res.send(`﻿${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}`);
};
const dayStart = (v) => { const d = new Date(`${String(v).slice(0, 10)}T00:00:00Z`); return Number.isNaN(d.getTime()) ? null : d; };

router.get('/reports/payments', officeUp, async (req, res) => {
  try {
    const now = new Date();
    const from = (req.query.from && dayStart(req.query.from)) || new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const to = req.query.to && dayStart(req.query.to) ? new Date(dayStart(req.query.to).getTime() + S.DAY) : new Date(now.getTime() + 60000);
    const q = { paid_at: { $gte: from, $lt: to } };
    if (isId(req.query.by)) q.received_by = req.query.by;
    if (M.METHODS.includes(req.query.method)) q.method = req.query.method;
    const pays = await M.Payment.find(q).sort({ paid_at: 1 }).lean();
    const devs = new Map((await M.Device.find({ _id: { $in: pays.map((p) => p.device_id) } }).select('serial customer_id').lean()).map((d) => [String(d._id), d]));
    const custs = new Map((await M.Customer.find({ _id: { $in: [...devs.values()].map((d) => d.customer_id) } }).select('name').lean()).map((c) => [String(c._id), c.name]));
    const users = await names(pays.map((p) => p.received_by));
    const rows = pays.map((p) => { const d = devs.get(String(p.device_id)); return { date: p.paid_at, serial: d?.serial, customer: custs.get(String(d?.customer_id)), amount: p.amount, method: p.method, reference: p.reference, by: users.get(String(p.received_by)) || '', deposit: p.is_deposit }; });
    if (req.query.format === 'csv') return sendCsv(res, 'smartlock-payments', ['Date', 'Device', 'Customer', 'Amount (GHS)', 'Method', 'Reference', 'Received by', 'Deposit'], rows.map((r) => [S.ddmmyyyy(r.date), r.serial, r.customer, r.amount.toFixed(2), r.method, r.reference, r.by, r.deposit ? 'yes' : '']));
    const group = (k) => Object.values(rows.reduce((a, r) => { const key = r[k] || '—'; a[key] = a[key] || { name: key, total: 0, count: 0 }; a[key].total = S.r2(a[key].total + r.amount); a[key].count += 1; return a; }, {}));
    return res.json({ success: true, data: { from, to, total: S.r2(rows.reduce((a, r) => a + r.amount, 0)), count: rows.length, by_staff: group('by'), by_method: group('method'), rows } });
  } catch (e) { return fail(res, e, 'report payments'); }
});

async function allRows() {
  const devices = await M.Device.find().lean();
  const ids = devices.map((d) => d._id);
  const [plans, paid, custs] = await Promise.all([M.Plan.find({ device_id: { $in: ids } }).lean(), sums(ids), M.Customer.find().select('name phone').lean()]);
  const planOf = new Map(plans.map((p) => [String(p.device_id), p]));
  const custMap = new Map(custs.map((c) => [String(c._id), c]));
  return devices.map((d) => deviceRow(d, planOf.get(String(d._id)), paid.get(String(d._id))?.s || 0, custMap.get(String(d.customer_id))));
}
router.get('/reports/outstanding', officeUp, async (req, res) => {
  try {
    const rows = (await allRows()).filter((r) => r.plan && r.plan.balance > 0).sort((a, b) => b.plan.overdue_days - a.plan.overdue_days);
    if (req.query.format === 'csv') return sendCsv(res, 'smartlock-outstanding', ['Device', 'Customer', 'Phone', 'Status', 'Total (GHS)', 'Paid (GHS)', 'Balance (GHS)', 'Paid until', 'Days overdue'], rows.map((r) => [r.serial, r.customer?.name, r.customer?.phone, r.status, r.plan.total_price, r.plan.paid, r.plan.balance, S.ddmmyyyy(r.paid_until), r.plan.overdue_days]));
    return res.json({ success: true, data: { total: S.r2(rows.reduce((a, r) => a + r.plan.balance, 0)), overdue: rows.filter((r) => r.plan.overdue_days > 0).length, rows } });
  } catch (e) { return fail(res, e, 'report outstanding'); }
});
router.get('/reports/devices', officeUp, async (req, res) => {
  try {
    const rows = await allRows();
    if (req.query.format === 'csv') return sendCsv(res, 'smartlock-devices', ['Device', 'Product type', 'Brand', 'Model', 'Maker serial', 'Customer', 'Status', 'Paid until', 'Balance (GHS)', 'Installed'], rows.map((r) => [r.serial, r.product_type, r.brand, r.model, r.maker_serial, r.customer?.name, r.status, S.ddmmyyyy(r.paid_until), r.plan?.balance ?? '', S.ddmmyyyy(r.install_date)]));
    const tally = (k) => Object.entries(rows.reduce((a, r) => { a[r[k]] = (a[r[k]] || 0) + 1; return a; }, {})).map(([name, count]) => ({ name, count }));
    return res.json({ success: true, data: { by_status: tally('status'), by_type: tally('product_type'), count: rows.length } });
  } catch (e) { return fail(res, e, 'report devices'); }
});

// ── Admin: audit log, technicians, people list ────────────────────────────
router.get('/audit', adminOnly, async (req, res) => {
  try {
    const list = await M.Audit.find().sort({ created_at: -1 }).limit(300).lean();
    const users = await names(list.map((l) => l.user_id));
    return res.json({ success: true, data: list.map((l) => ({ ...l, user: users.get(String(l.user_id)) || null })) });
  } catch (e) { return fail(res, e, 'audit'); }
});
router.get('/people', async (req, res) => {
  try {
    const people = await User.find({ role: { $in: ['superadmin', 'admin', 'collector', 'staff'] }, is_active: { $ne: false } }).select('name role staff_id').sort({ name: 1 }).lean();
    const techs = new Set((await M.Member.find({ technician: true }).lean()).map((m) => String(m.user_id)));
    return res.json({ success: true, data: people.map((p) => ({ _id: p._id, name: p.name, role: p.role, staff_id: p.staff_id || null, technician: ['superadmin', 'admin'].includes(p.role) || techs.has(String(p._id)) })) });
  } catch (e) { return fail(res, e, 'people'); }
});
router.put('/people/:id/technician', adminOnly, async (req, res) => {
  try {
    if (!isId(req.params.id)) throw new S.SmartlockError('Person not found.', 404);
    const u = await User.findById(req.params.id).select('name role').lean();
    if (!u || !['collector', 'staff'].includes(u.role)) throw new S.SmartlockError('Only collectors and staff can be made technicians (admins already are).');
    const on = !!req.body?.technician;
    await M.Member.updateOne({ user_id: u._id }, { $set: { technician: on, set_by: req.user._id } }, { upsert: true });
    audit(req, on ? 'technician_added' : 'technician_removed', 'user', u._id, { name: u.name });
    return res.json({ success: true, message: on ? `${u.name} is now a SmartLock technician.` : `${u.name} is no longer a SmartLock technician.` });
  } catch (e) { return fail(res, e, 'technician'); }
});

module.exports = router;
