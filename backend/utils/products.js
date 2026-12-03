/**
 * Solar & other products: DSR stock (by quantity), selling (full price or
 * installments without a lock), payments (Paystack link, or cash/MoMo recorded
 * by an admin), SMS confirmations and reminders.
 */
const crypto = require('crypto');
const Product = require('../models/Product');
const ProductStock = require('../models/ProductStock');
const StockMove = require('../models/StockMove');
const ProductSale = require('../models/ProductSale');
const ProductPayment = require('../models/ProductPayment');
const User = require('../models/User');
const logger = require('./logger');
const { normalizeBranch } = require('./branch');

const DAY = 24 * 60 * 60 * 1000;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const money = (n) => `GHS ${r2(n).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDate = (d) => new Date(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Africa/Accra' });

class ProductError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const token = (n = 10) => Array.from(crypto.randomBytes(n), (b) => ALPHA[b % ALPHA.length]).join('');
const saleNo = () => `PS-${new Date().toISOString().slice(2, 7).replace('-', '')}-${Array.from(crypto.randomBytes(5), (b) => '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'[b % 32]).join('')}`;

// ── Stock ────────────────────────────────────────────────────────────────

/** Add stock to a DSR (dispatch). ref makes it happen once only. */
async function dispatchStock({ productId, staffId, qty, ref, source = 'admin', by = null, note = null }) {
  const q = Math.round(Number(qty));
  if (!(q > 0)) throw new ProductError('Quantity must be at least 1.');
  if (ref) {
    try {
      await StockMove.create({ product_id: productId, staff_id: staffId, qty: q, kind: 'dispatch', ref, source, by, note });
    } catch (e) {
      if (e.code === 11000) return { duplicate: true };
      throw e;
    }
  } else {
    await StockMove.create({ product_id: productId, staff_id: staffId, qty: q, kind: 'dispatch', source, by, note });
  }
  const s = await ProductStock.findOneAndUpdate({ product_id: productId, staff_id: staffId }, { $inc: { qty: q } }, { upsert: true, new: true });
  return { duplicate: false, qty: s.qty };
}

/** Take stock away from a DSR (sale / return / correction). Fails if they don't have enough. */
async function takeStock({ productId, staffId, qty, kind, by = null, note = null, saleId = null, source = 'admin' }) {
  const q = Math.round(Number(qty));
  if (!(q > 0)) throw new ProductError('Quantity must be at least 1.');
  const s = await ProductStock.findOneAndUpdate({ product_id: productId, staff_id: staffId, qty: { $gte: q } }, { $inc: { qty: -q } }, { new: true });
  if (!s) {
    const have = await ProductStock.findOne({ product_id: productId, staff_id: staffId }).select('qty').lean();
    throw new ProductError(`Not enough in stock: ${have?.qty || 0} available.`);
  }
  await StockMove.create({ product_id: productId, staff_id: staffId, qty: -q, kind, sale_id: saleId, by, note, source });
  return s.qty;
}

/** Correct a DSR's count to an exact number (stock check). */
async function setStock({ productId, staffId, qty, by, note }) {
  const target = Math.max(0, Math.round(Number(qty)));
  const cur = await ProductStock.findOne({ product_id: productId, staff_id: staffId }).lean();
  const diff = target - (cur?.qty || 0);
  if (!diff) return target;
  await ProductStock.findOneAndUpdate({ product_id: productId, staff_id: staffId }, { $set: { qty: target } }, { upsert: true });
  await StockMove.create({ product_id: productId, staff_id: staffId, qty: diff, kind: 'adjust', by, note: note || 'Stock count corrected', source: 'admin' });
  return target;
}

// ── Sales ────────────────────────────────────────────────────────────────

/** Unit price, deposit and number of payments for a mode. */
function terms(product, mode, frequency) {
  if (mode === 'full') return { unit: Number(product.price) || 0, deposit: 0, payments: 0 };
  const i = product.installment || {};
  if (!i.enabled) throw new ProductError('This product is not sold on installments.');
  const payments = frequency === 'daily' ? Number(i.daily_payments) : Number(i.weekly_payments);
  if (!(payments >= 1)) throw new ProductError(`This product has no ${frequency} plan.`);
  return { unit: Number(i.total_price) || Number(product.price) || 0, deposit: Number(i.deposit) || 0, payments };
}

/** A time from the phone: kept if within the last 14 days, else now. */
function phoneTime(v) {
  const t = Number(v) || Date.parse(v);
  if (!Number.isFinite(t)) return null;
  const now = Date.now();
  if (t > now + 5 * 60 * 1000 || t < now - 14 * DAY) return null;
  return new Date(Math.min(t, now));
}

async function createSale({ staff, productId, qty, mode, frequency, customer = {}, deposit, note, paidNow, method, discount, discountReason, clientRef, soldAt }) {
  // Sent again (weak network, or queued on the phone): the first one stands.
  const ref = clientRef && /^[A-Za-z0-9_-]{8,64}$/.test(String(clientRef)) ? String(clientRef) : null;
  if (ref) {
    const had = await ProductSale.findOne({ client_ref: ref });
    if (had) { had.$locals = { duplicate: true }; return had; }
  }
  const when = phoneTime(soldAt);
  const offline = !!(when && Date.now() - when.getTime() > 2 * 60 * 1000);
  const product = await Product.findById(productId);
  if (!product || !product.active) throw new ProductError('Product not found.', 404);
  const n = Math.round(Number(qty) || 1);
  if (!(n >= 1 && n <= 100)) throw new ProductError('Quantity must be between 1 and 100.');
  if (!['full', 'installment'].includes(mode)) throw new ProductError('Choose full payment or installments.');
  const freq = mode === 'installment' ? (frequency === 'daily' ? 'daily' : 'weekly') : null;
  const t = terms(product, mode, freq);
  if (!(t.unit > 0)) throw new ProductError('This product has no price yet. Ask the office to set it.');

  const { formatPhone } = require('./sms');
  const c = {
    name: String(customer.name || '').trim().slice(0, 80),
    phone: String(customer.phone || '').trim(),
    ghana_card: String(customer.ghana_card || '').trim().toUpperCase().slice(0, 20) || null,
    location: String(customer.location || '').trim().slice(0, 120) || null,
    guarantor_name: String(customer.guarantor_name || '').trim().slice(0, 80) || null,
    guarantor_phone: String(customer.guarantor_phone || '').trim() || null,
  };
  if (c.name.length < 3) throw new ProductError("Type the customer's full name.");
  if ((formatPhone(c.phone) || '').length !== 12) throw new ProductError("Type the customer's phone number, like 024 412 3456.");
  if (mode === 'installment') {
    if (!/^GHA-?\d{9}-?\d$/i.test(c.ghana_card || '')) throw new ProductError('Installments need the customer\'s Ghana Card number (GHA-123456789-0).');
    if (!c.guarantor_name || (formatPhone(c.guarantor_phone) || '').length !== 12) throw new ProductError('Installments need a guarantor name and phone number.');
    if (formatPhone(c.guarantor_phone) === formatPhone(c.phone)) throw new ProductError('The guarantor must be someone else (different phone number).');
  }
  const listTotal = r2(t.unit * n);
  // Discount: money off the whole sale, up to the company's limit.
  const off = discount === undefined || discount === null || discount === '' ? 0 : r2(discount);
  if (!(off >= 0)) throw new ProductError('The discount must be a number.');
  if (off > 0) {
    const Settings = require('../models/Settings');
    const pct = Number((await Settings.getSingleton()).product_discount_max_pct ?? 10);
    const max = r2((listTotal * pct) / 100);
    if (off > max + 0.009) throw new ProductError(pct > 0 ? `The most you can take off is ${money(max)} (${pct}% of ${money(listTotal)}).` : 'Discounts are switched off. Ask the office.');
  }
  const total = r2(listTotal - off);
  let dep = 0;
  if (mode === 'installment') {
    const minDep = r2(t.deposit * n);
    dep = deposit !== undefined && deposit !== null && deposit !== '' ? r2(deposit) : minDep;
    if (dep < minDep) throw new ProductError(`The deposit must be at least ${money(minDep)}.`);
    if (dep >= total) throw new ProductError('The deposit is the full price: sell it as full payment instead.');
  }

  const staffId = staff?.role === 'staff' ? staff._id : null;
  const staffUser = staffId ? await User.findById(staffId).select('branch').lean() : null;
  const sale = new ProductSale({
    sale_no: saleNo(),
    product_id: product._id,
    product_name: product.name,
    qty: n,
    mode,
    total,
    list_total: listTotal,
    discount: off,
    discount_reason: off > 0 && discountReason ? String(discountReason).trim().slice(0, 120) : null,
    sold_at: when || new Date(),
    client_ref: ref || undefined,
    offline,
    customer: c,
    staff_id: staffId,
    branch: staffId ? normalizeBranch(staffUser?.branch) || null : 'Office',
    status: 'awaiting_payment',
    deposit: dep,
    frequency: freq,
    total_payments: mode === 'installment' ? t.payments : 0,
    installment_amount: mode === 'installment' ? r2((total - dep) / t.payments) : 0,
    balance: total,
    pay_token: token(),
    note: note ? String(note).slice(0, 200) : null,
  });
  // Stock leaves the DSR when the item is handed over. A sale made offline
  // already happened: if the stock here has gone since (e.g. returned), it is
  // still saved and flagged for the office to check.
  let took = false;
  if (staffId) {
    try {
      await takeStock({ productId: product._id, staffId, qty: n, kind: 'sale', by: staffId, saleId: sale._id, source: 'dsr' });
      took = true;
    } catch (e) {
      if (!offline) throw e;
      sale.stock_short = true;
    }
  }
  try {
    await sale.save();
  } catch (e) {
    if (took) await dispatchStock({ productId: product._id, staffId, qty: n, source: 'system', note: 'Sale could not be saved: stock put back' }).catch(() => {});
    if (e.code === 11000 && ref) {
      const had = await ProductSale.findOne({ client_ref: ref });
      if (had) { had.$locals = { duplicate: true }; return had; }
    }
    throw e;
  }
  // Money the DSR collected at the sale (cash / MoMo, recorded by hand).
  const now = paidNow === undefined || paidNow === null || paidNow === '' ? 0 : r2(paidNow);
  if (now > 0) {
    const m = ['cash', 'momo'].includes(method) ? method : 'cash';
    const r = await applyPayment(sale._id, { amount: now, method: m, by: staff?._id || null, at: when, reference: ref ? `dsr-sale:${ref}` : null, note: staffId ? 'Collected by DSR at the sale' : 'Collected at the sale' });
    return r.sale;
  }
  return sale;
}

const addPeriod = (d, freq, k) => new Date(new Date(d).getTime() + k * (freq === 'daily' ? 1 : 7) * DAY);

/** What the customer should pay now. */
function amountDue(sale) {
  if (['paid', 'completed', 'cancelled'].includes(sale.status)) return 0;
  if (sale.mode === 'full') return r2(sale.balance);
  if (sale.status === 'awaiting_payment') return r2(Math.max(0, sale.deposit - sale.paid_total));
  const per = sale.installment_amount || 0;
  const horizon = Date.now() + 36 * 60 * 60 * 1000;
  const dueItems = (sale.schedule || []).filter((s) => !s.paid && new Date(s.due_date).getTime() <= horizon).length;
  const credit = Math.max(0, (sale.paid_total - sale.deposit) - (sale.payments_made || 0) * per);
  let due = (dueItems || 1) * per - credit;
  if (due <= 0) due = per;
  return r2(Math.min(sale.balance, due));
}

/** Recompute progress after money came in. */
function recompute(sale) {
  sale.paid_total = r2(sale.paid_total);
  sale.balance = r2(Math.max(0, sale.total - sale.paid_total));
  if (sale.mode === 'full') {
    if (sale.balance <= 0.009) { sale.status = 'paid'; sale.completed_at = sale.completed_at || new Date(); }
    return;
  }
  if (sale.status === 'awaiting_payment' && sale.paid_total + 0.009 >= sale.deposit) {
    sale.status = 'active';
    sale.started_at = new Date();
    sale.schedule = Array.from({ length: sale.total_payments }, (_, k) => ({ due_date: addPeriod(sale.started_at, sale.frequency, k + 1), amount: sale.installment_amount, paid: false }));
  }
  if (sale.status === 'awaiting_payment') return;
  const per = sale.installment_amount || 1;
  const made = Math.min(sale.total_payments, Math.max(0, Math.floor((sale.paid_total - sale.deposit + 0.01) / per)));
  sale.payments_made = made;
  (sale.schedule || []).forEach((s, k) => { s.paid = k < made; });
  sale.markModified('schedule');
  sale.next_due_date = sale.schedule[made]?.due_date || null;
  if (sale.balance <= 0.009) { sale.status = 'completed'; sale.completed_at = sale.completed_at || new Date(); sale.next_due_date = null; }
  else if (sale.status === 'defaulted' && sale.next_due_date && new Date(sale.next_due_date) > new Date()) sale.status = 'active';
}

/** Money received for a sale. Idempotent by reference. */
async function applyPayment(saleId, { amount, method, reference = null, by = null, note = null, sms = true, at = null }) {
  const sale = await ProductSale.findById(saleId);
  if (!sale) throw new ProductError('Sale not found.', 404);
  // Already recorded (the phone sent it again): nothing more to do.
  if (reference && await ProductPayment.exists({ reference })) return { duplicate: true, sale };
  if (['cancelled', 'paid', 'completed'].includes(sale.status)) throw new ProductError(`This sale is ${sale.status === 'cancelled' ? 'cancelled' : 'already fully paid'}.`);
  const amt = r2(amount);
  if (!(amt >= 1)) throw new ProductError('The minimum payment is GHS 1.');
  if (amt > sale.balance + 0.009) throw new ProductError(`That's more than the ${money(sale.balance)} still owed.`);
  const kind = sale.mode === 'full' ? 'full' : sale.status === 'awaiting_payment' ? 'deposit' : 'installment';
  let pay;
  try {
    pay = await ProductPayment.create({ sale_id: sale._id, amount: amt, method, kind, reference: reference || undefined, by, note, ...(at ? { at } : {}) });
  } catch (e) {
    if (e.code === 11000) return { duplicate: true, sale };
    throw e;
  }
  sale.paid_total += amt;
  recompute(sale);
  await sale.save();
  if (sms) {
    try {
      const { sendSMS } = require('./sms');
      const first = String(sale.customer.name).split(' ')[0];
      let msg = `Dan & Dor Solar: thank you ${first}, ${money(amt)} received for ${sale.product_name}.`;
      if (sale.status === 'paid' || sale.status === 'completed') msg += ' It is fully paid. Thank you!';
      else if (sale.status === 'awaiting_payment') msg += ` ${money(sale.mode === 'full' ? sale.balance : sale.deposit - sale.paid_total)} still to pay.`;
      else msg += ` Balance ${money(sale.balance)}. Next payment ${money(amountDue(sale))} on ${fmtDate(sale.next_due_date)}.`;
      await sendSMS(sale.customer.phone, msg);
    } catch (e) { logger.warn('[products] payment SMS failed: %s', e.message); }
  }
  return { duplicate: false, sale, payment: pay };
}

/** Paystack charge for a product sale (webhook / verify). */
async function applyPaystack(paystackData) {
  const m = paystackData.metadata || {};
  if (!m.sale_id) return { ok: false, message: 'No sale on this payment.' };
  try {
    const r = await applyPayment(m.sale_id, { amount: paystackData.amount / 100, method: 'paystack', reference: paystackData.reference, note: 'Paystack' });
    return { ok: true, duplicate: r.duplicate, message: r.duplicate ? 'Already recorded.' : `Recorded ${money(paystackData.amount / 100)} for sale ${r.sale.sale_no}.`, sale: r.sale };
  } catch (e) {
    logger.error('[products] Paystack apply failed (%s): %s', paystackData.reference, e.message);
    return { ok: false, message: e.message };
  }
}

/** Cancel a sale that has no payments; the item goes back to the DSR. */
async function cancelSale(saleId, { by, reason }) {
  const sale = await ProductSale.findById(saleId);
  if (!sale) throw new ProductError('Sale not found.', 404);
  if (sale.status === 'cancelled') throw new ProductError('Already cancelled.');
  if (sale.paid_total > 0) throw new ProductError('Money was already paid on this sale. Refund it first, then cancel.');
  sale.status = 'cancelled';
  sale.cancelled_reason = String(reason || '').slice(0, 200) || null;
  sale.balance = 0;
  await sale.save();
  if (sale.staff_id) await dispatchStock({ productId: sale.product_id, staffId: sale.staff_id, qty: sale.qty, source: 'system', by, note: `Sale ${sale.sale_no} cancelled` });
  return sale;
}

// ── Daily: mark late, send reminders ────────────────────────────────────

async function productReminders() {
  const { sendSMS } = require('./sms');
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const sales = await ProductSale.find({ status: { $in: ['active', 'defaulted'] }, next_due_date: { $ne: null } }).populate({ path: 'staff_id', select: 'name phone' });
  let sent = 0;
  for (const s of sales) {
    const due = new Date(s.next_due_date);
    // Paid to the DSR (cash / MoMo): tell the customer who to pay.
    const dsr = s.staff_id && s.staff_id.name ? `${String(s.staff_id.name).split(' ')[0]}${s.staff_id.phone ? ` ${s.staff_id.phone}` : ''}` : null;
    const payTo = dsr ? `Pay your agent ${dsr}.` : 'Pay at the Dan & Dor office.';
    const first = String(s.customer.name).split(' ')[0];
    let key = null; let msg = null;
    if (due < now) {
      if (s.status !== 'defaulted') s.status = 'defaulted';
      const daysLate = Math.floor((now - due) / DAY);
      if (daysLate % 3 === 0 && s.last_reminder !== `late:${today}`) {
        key = `late:${today}`;
        msg = `Dan & Dor Solar: ${first}, your payment of ${money(amountDue(s))} for ${s.product_name} is ${daysLate || 1} day(s) late. ${payTo}`;
      }
    } else if (due - now < 30 * 60 * 60 * 1000 && s.last_reminder !== `pre:${due.toISOString().slice(0, 10)}`) {
      key = `pre:${due.toISOString().slice(0, 10)}`;
      msg = `Dan & Dor Solar: ${first}, your payment of ${money(amountDue(s))} for ${s.product_name} is due ${fmtDate(due)}. ${payTo}`;
    }
    if (msg) {
      try { await sendSMS(s.customer.phone, msg); s.last_reminder = key; sent += 1; } catch (e) { logger.warn('[products] reminder failed: %s', e.message); }
    }
    if (s.isModified()) await s.save().catch(() => {});
  }
  if (sent) logger.info('[products] %d product payment reminder(s) sent.', sent);
  return sent;
}

module.exports = {
  ProductError, dispatchStock, takeStock, setStock, createSale, applyPayment, applyPaystack, cancelSale,
  amountDue, recompute, terms, productReminders, token, phoneTime,
};
