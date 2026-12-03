/**
 * SmartLock business rules: devices, plans, payments and unlock codes.
 *
 * Codes are made only here, on the server. A device's counter is raised with
 * one atomic database update (the MongoDB equivalent of SELECT ... FOR
 * UPDATE), inside a transaction with the payment, so two staff can never get
 * the same counter and a payment never exists without its code (or the
 * other way round). The unique (device, counter) index is a second guard.
 */
const mongoose = require('mongoose');
const M = require('./models');
const keys = require('./keys');
const { makeCode, formatCode } = require('./codes');

const DAY = 24 * 60 * 60 * 1000;
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

class SmartlockError extends Error {
  constructor(message, status = 400, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}

// ── Formatting (Ghana: GHS, DD/MM/YYYY, Africa/Accra = UTC all year) ─────
const ghs = (n) => `GHS ${r2(n).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ddmmyyyy = (d) => {
  if (!d) return '';
  const x = new Date(d);
  return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')}/${x.getUTCFullYear()}`;
};
/** 0244123456 / +233 24 412 3456 -> 233244123456 (or null). */
function intlPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length === 10 && d.startsWith('0')) return `233${d.slice(1)}`;
  if (d.length === 12 && d.startsWith('233')) return d;
  if (d.length === 9) return `233${d}`;
  return null;
}

// ── Transactions ──────────────────────────────────────────────────────────
/** Run fn(session) in a transaction (falls back to no transaction on a single test server). */
async function runTx(fn) {
  // Not connected (tests): no transaction to open; the database calls fail on their own otherwise.
  if (mongoose.connection.readyState !== 1) return fn(null);
  let session = null;
  try { session = await mongoose.startSession(); } catch { return fn(null); }
  try {
    let out;
    await session.withTransaction(async () => { out = await fn(session); });
    return out;
  } catch (e) {
    if (/Transaction numbers are only allowed|replica set member or mongos|does not support transactions/i.test(e.message || '')) return fn(null);
    throw e;
  } finally {
    await session.endSession().catch(() => {});
  }
}

// ── Status and money ──────────────────────────────────────────────────────
/** ACTIVE / EXPIRED / PAID_OFF / NOT_ACTIVATED, from the office's estimate. */
function deviceStatus(d, now = Date.now()) {
  if (d.paid_off) return 'PAID_OFF';
  if (!d.code_counter || !d.paid_until) return 'NOT_ACTIVATED';
  return new Date(d.paid_until).getTime() > now ? 'ACTIVE' : 'EXPIRED';
}

/** What is paid, owed and next for a device's plan. */
function planSummary(plan, collected, device, now = Date.now()) {
  if (!plan) return null;
  const paid = r2(collected);
  const balance = r2(Math.max(0, plan.total_price - paid));
  const until = device?.paid_until ? new Date(device.paid_until) : null;
  return {
    total_price: plan.total_price, deposit: plan.deposit, installment_amount: plan.installment_amount,
    period_days: plan.period_days, installments: plan.installments,
    paid, balance,
    installments_left: balance > 0 ? Math.ceil(balance / plan.installment_amount - 1e-9) : 0,
    next_due: device?.paid_off || balance <= 0 ? null : until,
    overdue_days: !device?.paid_off && until && until.getTime() < now ? Math.floor((now - until.getTime()) / DAY) : 0,
  };
}

/** Days a payment buys: floor(amount / installment x period), 1 to 365. */
function suggestDays(amount, plan) {
  if (!plan || !(plan.installment_amount > 0)) return 1;
  const days = Math.floor((Number(amount) / plan.installment_amount) * plan.period_days + 1e-9);
  return Math.min(365, Math.max(1, days));
}

async function collectedFor(deviceId, session = null) {
  const rows = await M.Payment.aggregate([{ $match: { device_id: new mongoose.Types.ObjectId(String(deviceId)) } }, { $group: { _id: null, s: { $sum: '$amount' } } }]).session(session);
  return r2(rows[0]?.s || 0);
}

/** Codes issued since the last one the customer confirmed (the device takes 10 ahead at most). */
const unusedRun = (d) => Math.max(0, (d.code_counter || 0) - (d.confirmed_counter || 0));

// ── Serials ───────────────────────────────────────────────────────────────
async function nextSerial() {
  const m = await M.Meta.findOneAndUpdate({ _id: 'device_serial' }, { $inc: { seq: 1 } }, { new: true, upsert: true });
  return `DD-${String(m.seq).padStart(4, '0')}`;
}

// ── Codes ─────────────────────────────────────────────────────────────────
/**
 * Issue the next code for a device. Must be called inside runTx (session may
 * be null only on a single test server).
 */
async function issueCode(session, { deviceId, type, value, userId = null, paymentId = null, reason = null, ackUnused = false }) {
  const before = await M.Device.findById(deviceId).session(session).lean();
  if (!before) throw new SmartlockError('Device not found.', 404);
  if (before.paid_off && (type === 'D' || type === 'M')) throw new SmartlockError('This device is already paid off: it stays unlocked, no more codes are needed.');
  if (unusedRun(before) >= 10 && !ackUnused) {
    throw new SmartlockError(`${before.serial} already has ${unusedRun(before)} codes the customer has not confirmed. The device only accepts codes up to 10 ahead, so a new one may be rejected. Confirm which codes were entered first, or tick "I understand" to issue anyway.`, 409, { needs_ack: true });
  }
  // The atomic step: one counter per code, never shared.
  const dev = await M.Device.findOneAndUpdate({ _id: deviceId }, { $inc: { code_counter: 1 } }, { new: true, session }).select('+secret_key_encrypted');
  const counter = dev.code_counter;
  const code = makeCode({ deviceId: dev.serial, keyHex: keys.open(dev.secret_key_encrypted), counter, type, value });

  const now = new Date();
  const base = Math.max(now.getTime(), dev.paid_until ? new Date(dev.paid_until).getTime() : 0);
  const set = {};
  if (type === 'D') set.paid_until = new Date(base + value * DAY);
  if (type === 'M') set.paid_until = new Date(base + value * 60 * 1000);
  if (type === 'L') { set.paid_until = now; set.paid_off = false; }
  if (type === 'F') set.paid_off = true;
  await M.Device.updateOne({ _id: dev._id }, { $set: set }, { session });

  const [doc] = await M.Code.create([{
    device_id: dev._id, payment_id: paymentId, counter, type, value, code,
    reason: reason ? String(reason).slice(0, 200) : null,
    paid_until_after: type === 'F' ? null : (set.paid_until || dev.paid_until || null),
    created_by: userId,
  }], { session });
  return { code: doc, device: { ...dev.toObject(), ...set, secret_key_encrypted: undefined } };
}

// ── Messages for the customer ─────────────────────────────────────────────
function customerMessage({ device, code, payment = null, nextDue = null }) {
  const c = formatCode(code.code);
  const head = payment ? `Dan & Dor Solar: Payment of ${ghs(payment.amount)} received for ${device.serial}.` : `Dan & Dor Solar: ${device.serial}.`;
  if (code.type === 'F') return `${head} Your PAID OFF code is ${c}. Enter it on your SmartLock keypad and press #. Your system is now fully paid. Thank you.`;
  if (code.type === 'L') return `Dan & Dor Solar: code for ${device.serial}: ${c}. Enter it on your SmartLock keypad and press #.`;
  return `${head} Your unlock code is ${c}. Enter it on your SmartLock keypad and press #.${nextDue ? ` Next payment due ${ddmmyyyy(nextDue)}.` : ''} Thank you.`;
}

function shareLinks(phone, message) {
  const p = intlPhone(phone);
  return {
    whatsapp: p ? `https://wa.me/${p}?text=${encodeURIComponent(message)}` : null,
    sms: p ? `sms:+${p}?body=${encodeURIComponent(message)}` : null,
  };
}

// ── Devices ───────────────────────────────────────────────────────────────
function checkPlan(p) {
  const total = r2(p.total_price);
  const deposit = r2(p.deposit || 0);
  const inst = r2(p.installment_amount);
  const period = Math.round(Number(p.period_days));
  const count = Math.round(Number(p.installments));
  if (!(total > 0)) throw new SmartlockError('Enter the total price (GHS).');
  if (!(deposit >= 0) || deposit > total) throw new SmartlockError('The deposit must be between 0 and the total price.');
  if (!(inst > 0)) throw new SmartlockError('Enter the installment amount (GHS).');
  if (!(period >= 1 && period <= 365)) throw new SmartlockError('The period must be 1 to 365 days.');
  if (!(count >= 1 && count <= 1000)) throw new SmartlockError('Enter the number of installments.');
  return { total_price: total, deposit, installment_amount: inst, period_days: period, installments: count };
}

const str = (v, max) => { const s = String(v ?? '').trim().slice(0, max); return s || null; };

async function registerDevice(input, user) {
  if (!keys.ready()) throw new SmartlockError('SmartLock is not set up: SMARTLOCK_MASTER_KEY is missing on the server.', 503);
  const customer = await M.Customer.findById(input.customer_id).lean();
  if (!customer) throw new SmartlockError('Choose the customer.');
  const type = M.PRODUCT_TYPES.includes(input.product_type) ? input.product_type : 'other';
  const plan = checkPlan(input.plan || {});
  const depositDays = plan.deposit > 0 ? Math.round(Number(input.deposit_days) || suggestDays(plan.deposit, plan)) : 0;
  if (plan.deposit > 0 && !(depositDays >= 1 && depositDays <= 365)) throw new SmartlockError('Days for the deposit must be 1 to 365.');
  const method = M.METHODS.includes(input.deposit_method) ? input.deposit_method : 'cash';
  const installDate = input.install_date ? new Date(input.install_date) : new Date();
  if (Number.isNaN(installDate.getTime())) throw new SmartlockError('Check the install date.');
  const serial = await nextSerial();
  const sealed = keys.seal(keys.newKeyHex());

  return runTx(async (session) => {
    const [device] = await M.Device.create([{
      serial, customer_id: customer._id, product_type: type,
      brand: str(input.brand, 60), model: str(input.model, 60), maker_serial: str(input.maker_serial, 60),
      secret_key_encrypted: sealed, install_date: installDate,
      installer_id: mongoose.isValidObjectId(input.installer_id) ? input.installer_id : null,
      created_by: user._id,
    }], { session });
    await M.Plan.create([{ device_id: device._id, ...plan }], { session });
    let first = null;
    if (plan.deposit > 0) {
      const [payment] = await M.Payment.create([{
        device_id: device._id, customer_id: customer._id, amount: plan.deposit, method,
        reference: str(input.deposit_reference, 80), paid_at: installDate, received_by: user._id, is_deposit: true, notes: 'Deposit at installation',
      }], { session });
      const out = await issueCode(session, { deviceId: device._id, type: plan.deposit >= plan.total_price ? 'F' : 'D', value: plan.deposit >= plan.total_price ? 0 : depositDays, userId: user._id, paymentId: payment._id });
      first = { payment: payment.toObject(), code: out.code.toObject(), device: out.device };
    }
    return { device: device.toObject(), first, customer };
  });
}

// ── Payments ──────────────────────────────────────────────────────────────
async function recordPayment(deviceId, input, user) {
  const amount = r2(input.amount);
  if (!(amount > 0) || amount > 1000000) throw new SmartlockError('Enter the amount paid (GHS).');
  if (!M.METHODS.includes(input.method)) throw new SmartlockError('Choose how they paid.');
  const paidAt = input.paid_at ? new Date(input.paid_at) : new Date();
  if (Number.isNaN(paidAt.getTime()) || paidAt.getTime() > Date.now() + 5 * 60 * 1000) throw new SmartlockError('Check the payment date.');
  const device = await M.Device.findById(deviceId).lean();
  if (!device) throw new SmartlockError('Device not found.', 404);
  const plan = await M.Plan.findOne({ device_id: device._id }).lean();
  const paidOff = !!input.paid_off;
  const days = paidOff ? 0 : Math.round(Number(input.days ?? suggestDays(amount, plan)));
  if (!paidOff && !(days >= 1 && days <= 365)) throw new SmartlockError('Days to add must be 1 to 365.');
  if (paidOff) {
    const before = await collectedFor(device._id);
    if (plan && before + amount < plan.total_price - 0.009) throw new SmartlockError(`A PAID OFF code is only for the last payment: ${ghs(plan.total_price - before)} is still owed before this one.`);
  }
  const out = await runTx(async (session) => {
    const [payment] = await M.Payment.create([{
      device_id: device._id, customer_id: device.customer_id, amount, method: input.method,
      reference: str(input.reference, 80), paid_at: paidAt, received_by: user._id, notes: str(input.notes, 300),
    }], { session });
    const r = await issueCode(session, { deviceId: device._id, type: paidOff ? 'F' : 'D', value: paidOff ? 0 : days, userId: user._id, paymentId: payment._id, ackUnused: !!input.ack_unused });
    return { payment: payment.toObject(), code: r.code.toObject(), device: r.device };
  });
  return out;
}

/** Lock now (L), paid off (F) or test minutes (M), with a reason. */
async function specialCode(deviceId, { type, value, reason, ackUnused }, user) {
  if (!['L', 'F', 'M'].includes(type)) throw new SmartlockError('Choose Lock now, Paid off or Test.');
  if (!reason || String(reason).trim().length < 3) throw new SmartlockError('Give a reason.');
  const v = type === 'M' ? Math.round(Number(value)) : 0;
  if (type === 'M' && !(v >= 1 && v <= 60)) throw new SmartlockError('Test codes add 1 to 60 minutes.');
  return runTx((session) => issueCode(session, { deviceId, type, value: v, userId: user._id, reason: String(reason).trim(), ackUnused: !!ackUnused }));
}

module.exports = {
  SmartlockError, runTx, issueCode, registerDevice, recordPayment, specialCode,
  deviceStatus, planSummary, suggestDays, collectedFor, unusedRun, nextSerial, checkPlan,
  customerMessage, shareLinks, intlPhone, ghs, ddmmyyyy, r2, DAY,
};
