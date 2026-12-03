/**
 * Products: admin (catalog, DSR stock, sales, cash payments, sync),
 * DSR (my stock, sell, my sales) and the public product Pay page.
 */
const mongoose = require('mongoose');
const Product = require('../models/Product');
const ProductStock = require('../models/ProductStock');
const ProductSale = require('../models/ProductSale');
const ProductPayment = require('../models/ProductPayment');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const logger = require('../utils/logger');
const P = require('../utils/products');

const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || ''));
const base = () => String(process.env.PUBLIC_BACKEND_URL || process.env.FRONTEND_URL || 'https://dandorsolar.site').replace(/\/+$/, '');
const payUrl = (sale) => `${base()}/ps/${sale.pay_token}`;
const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
const fail = (res, e, what) => {
  if (e.status) return res.status(e.status).json({ success: false, message: e.message });
  logger.error('[products] %s: %s', what, e.stack || e.message);
  return res.status(500).json({ success: false, message: 'Server error.' });
};
const audit = (req, details) => AuditLog.create({ user_id: req.user?._id, action: 'device_updated', ip_address: req.ip, details: { area: 'products', ...details } }).catch(() => {});

function productBody(b, p = {}) {
  const out = {};
  if (b.name !== undefined) out.name = String(b.name).trim().slice(0, 120);
  if (b.sku !== undefined) out.sku = String(b.sku || '').trim() || null;
  if (b.category !== undefined) out.category = String(b.category || '').trim().slice(0, 60) || null;
  if (b.price !== undefined) out.price = Math.max(0, Number(b.price) || 0);
  if (b.cost_price !== undefined) out.cost_price = num(b.cost_price);
  if (b.active !== undefined) out.active = !!b.active;
  if (b.installment !== undefined) {
    const i = b.installment || {};
    out.installment = {
      enabled: !!i.enabled,
      total_price: num(i.total_price),
      deposit: num(i.deposit),
      weekly_payments: num(i.weekly_payments),
      daily_payments: num(i.daily_payments),
    };
    if (out.installment.enabled && !(out.installment.total_price > 0)) throw new P.ProductError('Set the installment total price.');
    if (out.installment.enabled && !(out.installment.weekly_payments >= 1 || out.installment.daily_payments >= 1)) throw new P.ProductError('Set the number of weekly or daily payments.');
  }
  if (out.name !== undefined && out.name.length < 2 && !p.name) throw new P.ProductError('Type the product name.');
  return out;
}

const saleView = (s) => ({
  _id: s._id, sale_no: s.sale_no, product_name: s.product_name, qty: s.qty, mode: s.mode, total: s.total,
  customer: s.customer, staff: s.staff_id && s.staff_id.name ? { _id: s.staff_id._id, name: s.staff_id.name, staff_id: s.staff_id.staff_id } : null,
  branch: s.branch, status: s.status, deposit: s.deposit, frequency: s.frequency, total_payments: s.total_payments,
  installment_amount: s.installment_amount, payments_made: s.payments_made, next_due_date: s.next_due_date,
  paid_total: s.paid_total, balance: s.balance, amount_due: P.amountDue(s), pay_url: payUrl(s), createdAt: s.createdAt,
  list_total: s.list_total ?? s.total, discount: s.discount || 0, discount_reason: s.discount_reason || null,
  sold_at: s.sold_at || s.createdAt, offline: !!s.offline, stock_short: !!s.stock_short, client_ref: s.client_ref || null,
});

// ── Admin ────────────────────────────────────────────────────────────────
const listProducts = async (req, res) => {
  try {
    const [products, stock, sold] = await Promise.all([
      Product.find().sort({ active: -1, name: 1 }).lean(),
      ProductStock.aggregate([{ $group: { _id: '$product_id', qty: { $sum: '$qty' } } }]),
      ProductSale.aggregate([{ $match: { status: { $ne: 'cancelled' } } }, { $group: { _id: '$product_id', qty: { $sum: '$qty' } } }]),
    ]);
    const st = new Map(stock.map((x) => [String(x._id), x.qty]));
    const so = new Map(sold.map((x) => [String(x._id), x.qty]));
    return res.json({ success: true, data: products.map((p) => ({ ...p, with_dsrs: st.get(String(p._id)) || 0, sold: so.get(String(p._id)) || 0 })) });
  } catch (e) { return fail(res, e, 'listProducts'); }
};
const createProduct = async (req, res) => {
  try {
    const b = productBody(req.body || {});
    if (!b.name || b.name.length < 2) throw new P.ProductError('Type the product name.');
    const p = await Product.create(b);
    audit(req, { event: 'product_added', product: p.name });
    return res.status(201).json({ success: true, message: `${p.name} added.`, data: p });
  } catch (e) { return fail(res, e, 'createProduct'); }
};
const updateProduct = async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ success: false, message: 'Not found.' });
    const p = await Product.findById(req.params.id);
    if (!p) return res.status(404).json({ success: false, message: 'Not found.' });
    Object.assign(p, productBody(req.body || {}, p));
    await p.save();
    audit(req, { event: 'product_updated', product: p.name });
    return res.json({ success: true, message: 'Saved.', data: p });
  } catch (e) { return fail(res, e, 'updateProduct'); }
};

/** Who holds what. */
const listStock = async (req, res) => {
  try {
    const rows = await ProductStock.find({ qty: { $ne: 0 } }).populate({ path: 'product_id', select: 'name price' })
      .populate({ path: 'staff_id', select: 'name staff_id branch' }).lean();
    const by = new Map();
    for (const r of rows) {
      if (!r.product_id) continue;
      const k = r.staff_id ? String(r.staff_id._id) : 'office';
      if (!by.has(k)) by.set(k, { staff: r.staff_id ? { _id: r.staff_id._id, name: r.staff_id.name, staff_id: r.staff_id.staff_id, branch: r.staff_id.branch } : null, items: [], value: 0 });
      const g = by.get(k);
      g.items.push({ product_id: r.product_id._id, name: r.product_id.name, qty: r.qty });
      g.value += (r.product_id.price || 0) * r.qty;
    }
    return res.json({ success: true, data: [...by.values()].sort((a, b) => (a.staff?.name || '').localeCompare(b.staff?.name || '')) });
  } catch (e) { return fail(res, e, 'listStock'); }
};
const stockAction = (kind) => async (req, res) => {
  try {
    const { product_id, staff_id, qty, note } = req.body || {};
    if (!isId(product_id) || !isId(staff_id)) throw new P.ProductError('Choose the product and the DSR.');
    const staff = await User.findOne({ _id: staff_id, role: 'staff' }).select('name').lean();
    if (!staff) throw new P.ProductError('DSR not found.');
    let left;
    if (kind === 'dispatch') left = (await P.dispatchStock({ productId: product_id, staffId: staff_id, qty, by: req.user._id, note, source: 'admin' })).qty;
    else if (kind === 'return') left = await P.takeStock({ productId: product_id, staffId: staff_id, qty, kind: 'return', by: req.user._id, note: note || 'Returned to office' });
    else left = await P.setStock({ productId: product_id, staffId: staff_id, qty, by: req.user._id, note });
    audit(req, { event: `stock_${kind}`, product_id, staff: staff.name, qty });
    return res.json({ success: true, message: `${staff.name} now has ${left}.`, data: { qty: left } });
  } catch (e) { return fail(res, e, `stock ${kind}`); }
};

const listSales = async (req, res) => {
  try {
    const q = {};
    if (req.query.status === 'owing') q.status = { $in: ['awaiting_payment', 'active', 'defaulted'] };
    else if (req.query.status) q.status = String(req.query.status);
    if (isId(req.query.staff_id)) q.staff_id = req.query.staff_id;
    if (req.query.q) {
      const re = new RegExp(String(req.query.q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      q.$or = [{ 'customer.name': re }, { 'customer.phone': re }, { sale_no: re }, { product_name: re }];
    }
    const sales = await ProductSale.find(q).sort({ createdAt: -1 }).limit(300).populate({ path: 'staff_id', select: 'name staff_id' });
    return res.json({ success: true, data: sales.map(saleView) });
  } catch (e) { return fail(res, e, 'listSales'); }
};
const recordPayment = async (req, res) => {
  try {
    if (!isId(req.params.id)) throw new P.ProductError('Sale not found.', 404);
    const method = ['cash', 'momo', 'bank'].includes(req.body?.method) ? req.body.method : null;
    if (!method) throw new P.ProductError('Choose cash, MoMo or bank.');
    const r = await P.applyPayment(req.params.id, { amount: req.body?.amount, method, by: req.user._id, note: req.body?.note ? String(req.body.note).slice(0, 200) : `Recorded by ${req.user.name || 'admin'}` });
    audit(req, { event: 'product_payment', sale_id: req.params.id, amount: Number(req.body?.amount), method });
    return res.json({ success: true, message: `Payment recorded. Balance ${r.sale.balance.toLocaleString()}.`, data: saleView(r.sale) });
  } catch (e) { return fail(res, e, 'recordPayment'); }
};
const cancelSaleHandler = async (req, res) => {
  try {
    if (!isId(req.params.id)) throw new P.ProductError('Sale not found.', 404);
    const s = await P.cancelSale(req.params.id, { by: req.user._id, reason: req.body?.reason });
    audit(req, { event: 'product_sale_cancelled', sale_no: s.sale_no, reason: req.body?.reason });
    return res.json({ success: true, message: 'Sale cancelled. The item is back with the DSR.' });
  } catch (e) { return fail(res, e, 'cancelSale'); }
};

// ── DSR ──────────────────────────────────────────────────────────────────
const myStock = async (req, res) => {
  try {
    const rows = await ProductStock.find({ staff_id: req.user._id, qty: { $gt: 0 } }).populate({ path: 'product_id' }).lean();
    const Settings = require('../models/Settings');
    const pct = Number((await Settings.getSingleton()).product_discount_max_pct ?? 10);
    return res.json({ success: true, discount_max_pct: pct, data: rows.filter((r) => r.product_id && r.product_id.active).map((r) => ({
      product_id: r.product_id._id, name: r.product_id.name, category: r.product_id.category, qty: r.qty,
      price: r.product_id.price, installment: r.product_id.installment?.enabled ? r.product_id.installment : null,
    })).sort((a, b) => a.name.localeCompare(b.name)) });
  } catch (e) { return fail(res, e, 'myStock'); }
};
const sell = async (req, res) => {
  try {
    const b = req.body || {};
    const sale = await P.createSale({ staff: req.user, productId: b.product_id, qty: b.qty, mode: b.mode, frequency: b.frequency, customer: b.customer, deposit: b.deposit, note: b.note, paidNow: b.paid_now, method: b.method,
      discount: b.discount, discountReason: b.discount_reason, clientRef: b.client_ref, soldAt: b.sold_at });
    if (sale.$locals?.duplicate) return res.status(200).json({ success: true, duplicate: true, message: `Sale ${sale.sale_no} was already saved.`, data: saleView(sale) });
    audit(req, { event: 'product_sold', sale_no: sale.sale_no, product: sale.product_name, qty: sale.qty, mode: sale.mode, total: sale.total,
      ...(sale.discount ? { discount: sale.discount, list_total: sale.list_total } : {}), ...(sale.offline ? { offline: true, sold_at: sale.sold_at } : {}), ...(sale.stock_short ? { stock_short: true } : {}) });
    return res.status(201).json({ success: true, message: `Sale ${sale.sale_no} saved.`, data: saleView(sale) });
  } catch (e) { return fail(res, e, 'sell'); }
};
/** DSR records money a customer paid them (cash / MoMo) for one of their sales. */
const myRecordPayment = async (req, res) => {
  try {
    if (!isId(req.params.id)) throw new P.ProductError('Sale not found.', 404);
    const sale = await ProductSale.findOne({ _id: req.params.id, staff_id: req.user._id }).select('_id').lean();
    if (!sale) throw new P.ProductError('Sale not found.', 404);
    const method = ['cash', 'momo'].includes(req.body?.method) ? req.body.method : 'cash';
    const ref = /^[A-Za-z0-9_-]{8,64}$/.test(String(req.body?.client_ref || '')) ? `dsr-pay:${req.body.client_ref}` : null;
    const r = await P.applyPayment(req.params.id, { amount: req.body?.amount, method, by: req.user._id, note: 'Collected by DSR', reference: ref, at: P.phoneTime(req.body?.paid_at) });
    audit(req, { event: 'product_payment_by_dsr', sale_id: req.params.id, amount: Number(req.body?.amount), method });
    return res.json({ success: true, message: r.duplicate ? 'Already recorded.' : 'Payment recorded. The customer gets an SMS receipt.', data: saleView(r.sale) });
  } catch (e) { return fail(res, e, 'myRecordPayment'); }
};

/** Money recorded for product sales, per person who recorded it (DSR cash to hand in). */
const cashCollected = async (req, res) => {
  try {
    const now = new Date();
    const from = req.query.from ? new Date(`${String(req.query.from).slice(0, 10)}T00:00:00Z`) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const to = req.query.to ? new Date(new Date(`${String(req.query.to).slice(0, 10)}T00:00:00Z`).getTime() + 86400000) : new Date(now.getTime() + 60000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new P.ProductError('Dates like 2026-11-01.');
    const rows = await ProductPayment.aggregate([
      { $match: { at: { $gte: from, $lt: to }, voided: { $ne: true } } },
      { $group: { _id: { by: '$by', method: '$method' }, amount: { $sum: '$amount' }, n: { $sum: 1 } } },
    ]);
    const users = await User.find({ _id: { $in: [...new Set(rows.map((r) => String(r._id.by)).filter((x) => x !== 'null'))] } }).select('name role staff_id').lean();
    const name = new Map(users.map((u) => [String(u._id), u]));
    const by = new Map();
    for (const r of rows) {
      const k = String(r._id.by);
      const u = name.get(k);
      if (!by.has(k)) by.set(k, { name: u ? u.name : 'Unknown', role: u?.role || null, staff_id: u?.staff_id || null, cash: 0, momo: 0, other: 0, total: 0, payments: 0 });
      const g = by.get(k);
      const m = r._id.method === 'cash' ? 'cash' : r._id.method === 'momo' ? 'momo' : 'other';
      g[m] += r.amount; g.total += r.amount; g.payments += r.n;
    }
    return res.json({ success: true, data: { from, to, people: [...by.values()].sort((a, b) => b.total - a.total) } });
  } catch (e) { return fail(res, e, 'cashCollected'); }
};

const mySales = async (req, res) => {
  try {
    const sales = await ProductSale.find({ staff_id: req.user._id }).sort({ createdAt: -1 }).limit(200);
    return res.json({ success: true, data: sales.map(saleView) });
  } catch (e) { return fail(res, e, 'mySales'); }
};

// ── Public Pay page /ps/:token ───────────────────────────────────────────
const byToken = async (t) => (/^[A-Za-z0-9]{6,20}$/.test(String(t || '')) ? ProductSale.findOne({ pay_token: t }) : null);
const payInfo = async (req, res) => {
  try {
    const s = await byToken(req.params.token);
    if (!s) return res.status(404).json({ success: false, message: 'This payment link is not valid.' });
    return res.json({ success: true, data: {
      first_name: String(s.customer.name).split(' ')[0], product: s.product_name, qty: s.qty, mode: s.mode, status: s.status,
      payable: ['awaiting_payment', 'active', 'defaulted'].includes(s.status) && s.balance > 0,
      amount_due: P.amountDue(s), balance: s.balance, total: s.total, paid_total: s.paid_total,
      deposit_due: s.mode === 'installment' && s.status === 'awaiting_payment', next_due_date: s.next_due_date,
      overdue: s.status === 'defaulted', frequency: s.frequency,
    } });
  } catch (e) { return fail(res, e, 'payInfo'); }
};
const payInit = async (req, res) => {
  try {
    const s = await byToken(req.params.token);
    if (!s) return res.status(404).json({ success: false, message: 'This payment link is not valid.' });
    if (!['awaiting_payment', 'active', 'defaulted'].includes(s.status) || !(s.balance > 0)) return res.status(400).json({ success: false, message: 'There is nothing to pay.' });
    const requested = Number(req.body?.amount);
    const amount = Number.isFinite(requested) && requested > 0 ? Math.round(requested * 100) / 100 : P.amountDue(s);
    if (amount < 1) return res.status(400).json({ success: false, message: 'The minimum payment is GHS 1.' });
    if (amount > s.balance + 0.009) return res.status(400).json({ success: false, message: `That's more than the GHS ${s.balance.toLocaleString()} still owed.` });
    const { initializePayment } = require('../utils/paystack');
    const reference = `DDS-${P.token(14).toUpperCase()}`;
    const digits = String(s.customer.phone).replace(/\D/g, '').slice(-9);
    const ps = await initializePayment({
      email: `ps${digits}@customer.dandorsolar.site`,
      amount, reference,
      callback_url: `${base()}/ps/${s.pay_token}?reference=${reference}`,
      metadata: { type: 'product_sale', sale_id: String(s._id), sale_no: s.sale_no, customer_name: s.customer.name },
    });
    if (!ps.status) return res.status(502).json({ success: false, message: 'Could not open Paystack. Please try again.' });
    return res.json({ success: true, data: { authorization_url: ps.data.authorization_url, reference, amount } });
  } catch (e) { return fail(res, e, 'payInit'); }
};
const payVerify = async (req, res) => {
  try {
    const s = await byToken(req.params.token);
    if (!s) return res.status(404).json({ success: false, message: 'This payment link is not valid.' });
    const ref = String(req.params.reference || '');
    if (!/^DDS-[A-Za-z0-9]+$/.test(ref)) return res.status(400).json({ success: false, message: 'Unknown payment.' });
    const { verifyPayment } = require('../utils/paystack');
    const v = await verifyPayment(ref);
    if (!v.status || v.data?.status !== 'success') return res.status(200).json({ success: false, payment_pending: true, message: 'The payment is not complete yet. If you approved it, wait a minute and refresh.' });
    if (String(v.data.metadata?.sale_id) !== String(s._id)) return res.status(400).json({ success: false, message: 'This payment is for another sale.' });
    const r = await P.applyPaystack(v.data);
    const fresh = await ProductSale.findById(s._id);
    return res.json({ success: r.ok, message: r.message, data: { amount: v.data.amount / 100, status: fresh.status, balance: fresh.balance, next_due_date: fresh.next_due_date } });
  } catch (e) { return fail(res, e, 'payVerify'); }
};

/** GET / PUT /api/admin/product-settings: the most a DSR may take off a sale (%). */
const getProductSettings = async (req, res) => {
  const Settings = require('../models/Settings');
  const s = await Settings.getSingleton();
  return res.json({ success: true, data: { discount_max_pct: Number(s.product_discount_max_pct ?? 10) } });
};
const setProductSettings = async (req, res) => {
  try {
    const Settings = require('../models/Settings');
    const pct = Number(req.body?.discount_max_pct);
    if (!(pct >= 0 && pct <= 50)) throw new P.ProductError('Choose 0 to 50%.');
    const s = await Settings.getSingleton();
    const before = s.product_discount_max_pct;
    s.product_discount_max_pct = Math.round(pct * 10) / 10;
    await s.save();
    audit(req, { event: 'product_discount_limit', from: before, to: s.product_discount_max_pct });
    return res.json({ success: true, message: s.product_discount_max_pct > 0 ? `DSRs can now give up to ${s.product_discount_max_pct}% off.` : 'Discounts switched off.' });
  } catch (e) { return fail(res, e, 'setProductSettings'); }
};

module.exports = {
  getProductSettings, setProductSettings,
  listProducts, createProduct, updateProduct, listStock,
  dispatch: stockAction('dispatch'), returnStock: stockAction('return'), setStockCount: stockAction('set'),
  listSales, recordPayment, cancelSale: cancelSaleHandler,
  myStock, sell, mySales, myRecordPayment, cashCollected, payInfo, payInit, payVerify, saleView,
};
