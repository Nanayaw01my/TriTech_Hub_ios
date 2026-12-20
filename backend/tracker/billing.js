/**
 * Dan & Dor Tracker subscriptions (Phase 5).
 *
 * A tracker's owner can see it while paid_until (+ grace days) is ahead.
 * Paid by Paystack from the /track page (references TRK-…, metadata type
 * "tracker_subscription", recorded by the webhook or the return page), or
 * recorded by an admin (cash / MoMo / bank). Each payment adds whole months
 * from paid_until (or from today if it had already ended).
 */
const crypto = require('crypto');
const logger = require('../utils/logger');

class BillingError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function addMonths(date, n) {
  const d = new Date(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/** Where a tracker's subscription stands. */
function subInfo(t, settings, now = Date.now()) {
  const grace = settings?.grace_days ?? 3;
  if (!t.paid_until) return { status: 'none', paid_until: null, active: false, days_left: null, grace_days: grace };
  const end = new Date(t.paid_until).getTime();
  const daysLeft = Math.ceil((end - now) / 86400000);
  if (end >= now) return { status: 'active', paid_until: t.paid_until, active: true, days_left: daysLeft, grace_days: grace };
  if (end + grace * 86400000 >= now) return { status: 'grace', paid_until: t.paid_until, active: true, days_left: daysLeft, grace_days: grace };
  return { status: 'expired', paid_until: t.paid_until, active: false, days_left: daysLeft, grace_days: grace };
}

const planLabel = (p) => p.label || (p.months === 12 ? '1 year' : `${p.months} month${p.months === 1 ? '' : 's'}`);

/**
 * Record a payment and push paid_until forward. Idempotent on `reference`:
 * a reference already recorded returns { duplicate: true }.
 */
async function extend(trackerDocId, { months, amount, method, reference, planLabel: label = '', note = '', by = null, paidAt = new Date() }) {
  const { Tracker, Payment } = require('./models');
  const m = Math.round(Number(months));
  if (!(m >= 0 && m <= 60)) throw new BillingError('Months must be between 0 and 60.');
  const t = await Tracker.findById(trackerDocId);
  if (!t) throw new BillingError('Tracker not found.', 404);

  let payment;
  try {
    payment = await Payment.create({
      tracker: t._id, tracker_id: t.tracker_id, reference, amount: Math.round(Number(amount) * 100) / 100 || 0,
      months: m, method, plan_label: label, note: String(note || '').slice(0, 200), recorded_by: by, paid_at: paidAt,
    });
  } catch (e) {
    if (e.code === 11000) return { duplicate: true, tracker: t };
    throw e;
  }

  // Push the date forward, safely even if two payments land together.
  for (let i = 0; i < 5; i += 1) {
    const fresh = i === 0 ? t : await Tracker.findById(t._id);
    const before = fresh.paid_until || null;
    const from = before && new Date(before) > new Date() ? new Date(before) : new Date();
    const after = m > 0 ? addMonths(from, m) : before;
    const r = await Tracker.updateOne({ _id: t._id, paid_until: before }, { $set: { paid_until: after, reminders: {} } });
    if (r.modifiedCount === 1 || m === 0) {
      await Payment.updateOne({ _id: payment._id }, { $set: { paid_until_before: before, paid_until_after: after } });
      return { duplicate: false, payment, paid_until: after, tracker: fresh };
    }
  }
  throw new BillingError('Could not update the subscription. Try again.', 409);
}

/** Start a Paystack payment for a plan; returns { authorization_url, reference }. */
async function paystackStart(t, plan, siteBase) {
  const { initializePayment } = require('../utils/paystack');
  const reference = `TRK-${crypto.randomBytes(9).toString('hex').toUpperCase()}`;
  const ps = await initializePayment({
    email: `${t.tracker_id.toLowerCase()}@tracker.dandorsolar.site`,
    amount: plan.price,
    reference,
    callback_url: `${siteBase}/track?reference=${reference}`,
    metadata: {
      type: 'tracker_subscription', tracker: String(t._id), tracker_id: t.tracker_id,
      months: plan.months, price: plan.price, plan_label: planLabel(plan),
    },
  });
  if (!ps?.status) throw new BillingError('Could not open Paystack. Please try again.', 502);
  return { authorization_url: ps.data.authorization_url, reference };
}

/** A successful Paystack charge (webhook or return page). */
async function applyPaystack(data) {
  const m = data.metadata || {};
  if (m.type !== 'tracker_subscription' || !m.tracker) return { ok: false, message: 'Not a tracker payment.' };
  const paid = Number(data.amount) / 100;
  const price = Number(m.price);
  const full = Number.isFinite(price) && paid + 0.009 >= price;
  try {
    const r = await extend(m.tracker, {
      months: full ? Number(m.months) : 0,
      amount: paid, method: 'paystack', reference: data.reference, planLabel: m.plan_label || '',
      note: full ? 'Paystack' : `Paid GHS ${paid} but the plan costs GHS ${price}: no months added. Check it.`,
      paidAt: data.paid_at ? new Date(data.paid_at) : new Date(),
    });
    if (r.duplicate) return { ok: true, duplicate: true, message: 'Already recorded.' };
    return {
      ok: full,
      message: full
        ? `${m.tracker_id}: ${m.plan_label || `${m.months} month(s)`} paid. Active until ${new Date(r.paid_until).toISOString().slice(0, 10)}.`
        : `${m.tracker_id}: payment of GHS ${paid} recorded but less than the plan price; no months added.`,
      paid_until: r.paid_until,
    };
  } catch (e) {
    logger.error('[tracker] Paystack apply %s: %s', data.reference, e.message);
    return { ok: false, message: e.message };
  }
}

/** Daily: remind owners 3 days before, and on the day, their subscription ends. */
async function sendReminders(now = Date.now()) {
  const { Tracker } = require('./models');
  const { sendSMS } = require('../utils/sms');
  const { openPhone } = require('./service');
  const host = String(require('../utils/androidAgent').config.BACKEND_URL || 'dandorsolar.site').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const list = await Tracker.find({
    status: 'active',
    paid_until: { $gte: new Date(now - 86400000), $lte: new Date(now + 3.5 * 86400000) },
  });
  let sent = 0;
  for (const t of list) {
    const phone = openPhone(t.owner?.phone);
    if (!phone) continue;
    const days = Math.ceil((new Date(t.paid_until).getTime() - now) / 86400000);
    const key = days >= 2 ? 'd3' : 'd0';
    if (t.reminders?.[key]) continue;
    const date = new Date(t.paid_until).toISOString().slice(0, 10);
    const name = t.label || t.vehicle?.plate || t.tracker_id;
    const msg = key === 'd3'
      ? `Dan & Dor Tracker: tracking for ${name} ends on ${date}. Renew at ${host}/track (Tracker ID ${t.tracker_id}) to keep seeing it and getting alerts.`
      : `Dan & Dor Tracker: tracking for ${name} ends today. Renew now at ${host}/track (Tracker ID ${t.tracker_id}).`;
    try {
      const r = await sendSMS(phone, msg);
      if (r && r.ok) {
        sent += 1;
        await Tracker.updateOne({ _id: t._id }, { $set: { [`reminders.${key}`]: new Date(now) } });
      }
    } catch (e) {
      logger.warn('[tracker] reminder %s failed: %s', t.tracker_id, e.message);
    }
  }
  return sent;
}

module.exports = { BillingError, addMonths, subInfo, planLabel, extend, paystackStart, applyPaystack, sendReminders };
