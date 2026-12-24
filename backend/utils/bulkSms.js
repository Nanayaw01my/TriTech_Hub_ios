/**
 * Bulk SMS (Admin → Bulk SMS): text customers, guarantors and staff at once.
 *
 * - One SMS per phone number: someone who is a customer and a guarantor, or
 *   bought twice, gets the message once.
 * - {name} in the message becomes each person's first name.
 * - Sending runs in the background, one text at a time, and picks up again
 *   after a restart. It can be stopped, and failed numbers tried again.
 */
const logger = require('./logger');
const { formatPhone } = require('./sms');

const MAX_LENGTH = 480;
const GAP_MS = Number(process.env.BULK_SMS_GAP_MS || 300); // pause between texts
const running = new Set();

// Plan / sale statuses for the "who" filter.
const STATUS_GROUPS = {
  all: null,
  paying: ['active', 'defaulted', 'awaiting_payment'],
  overdue: ['defaulted'],
  completed: ['completed', 'paid'],
};

// ── SMS length ──────────────────────────────────────────────────────────────
// Plain text: 160 characters in one SMS (153 each when longer). Emoji and
// some special characters switch the whole SMS to 70 (67 each when longer).
const GSM = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = '^{}\\[~]|€';
function smsParts(text) {
  const s = String(text || '');
  const chars = [...s];
  const plain = chars.every((c) => GSM.includes(c) || GSM_EXT.includes(c));
  if (plain) {
    const len = chars.reduce((n, c) => n + (GSM_EXT.includes(c) ? 2 : 1), 0);
    return { unicode: false, length: len, parts: len <= 160 ? 1 : Math.ceil(len / 153) };
  }
  const len = chars.length;
  return { unicode: true, length: len, parts: len <= 70 ? 1 : Math.ceil(len / 67) };
}

const firstName = (n) => {
  const w = String(n || '').trim().split(/\s+/)[0] || '';
  return w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : '';
};

/** The message for one person ({name} → first name, or "Customer" if unknown). */
function render(message, r) {
  return String(message).replace(/\{\s*name\s*\}/gi, r.n || 'Customer').trim();
}

/** Longest version of the message (for counting SMS units). */
function longestText(message, recipients) {
  const longest = recipients.reduce((m, r) => (r.n.length > m.length ? r.n : m), 'Customer');
  return render(message, { n: longest });
}

/**
 * Who gets it. `data` = { customers, plans, productSales, staff } from the
 * database; returns [{ p, n, r }] with one entry per phone number.
 */
function buildRecipients(data, { customers = false, guarantors = false, staff = false, status = 'all' } = {}) {
  const { buildContacts } = require('./contactsExport');
  const statuses = STATUS_GROUPS[status] || null;
  const who = customers && guarantors ? 'all' : customers ? 'customers' : guarantors ? 'guarantors' : null;
  const byPhone = new Map();

  if (who) {
    for (const c of buildContacts(data, who)) {
      const links = statuses ? c.links.filter((l) => statuses.includes(l.status)) : c.links;
      if (!links.length) continue;
      const roles = [...new Set(links.map((l) => l.role))];
      byPhone.set(c.phone, { p: c.phone, n: firstName(c.name), r: roles.join(' + ') });
    }
  }
  if (staff) {
    for (const u of data.staff || []) {
      const p = formatPhone(u.phone);
      if (!p || !/^233\d{9}$/.test(p)) continue;
      const cur = byPhone.get(p);
      if (cur) { if (!cur.r.includes('Staff')) cur.r += ' + Staff'; continue; }
      byPhone.set(p, { p, n: firstName(u.name), r: 'Staff' });
    }
  }
  return [...byPhone.values()];
}

/** Read everyone who could get the message from the database. */
async function loadAudience(opts) {
  const Customer = require('../models/Customer');
  const InstallmentPlan = require('../models/InstallmentPlan');
  const ProductSale = require('../models/ProductSale');
  const User = require('../models/User');
  const needPeople = opts.customers || opts.guarantors;
  const [customers, plans, productSales, staff] = await Promise.all([
    needPeople ? Customer.find({ deleted_at: null }).select('full_name phone guarantor').lean() : [],
    needPeople ? InstallmentPlan.find({}).select('customer_id status createdAt').lean() : [],
    needPeople ? ProductSale.find({ status: { $ne: 'cancelled' } }).select('sale_no customer product_name status').lean() : [],
    opts.staff ? User.find({ role: 'staff', is_active: { $ne: false } }).select('name phone').lean() : [],
  ]);
  return buildRecipients({ customers, plans, productSales, staff }, opts);
}

/** Send the pending texts of a broadcast (background; safe to call twice). */
async function run(id) {
  const key = String(id);
  if (running.has(key)) return;
  running.add(key);
  const SmsBroadcast = require('../models/SmsBroadcast');
  const { sendSMS } = require('./sms');
  try {
    const b = await SmsBroadcast.findById(id);
    if (!b || b.status !== 'sending') return;
    for (let i = 0; i < b.recipients.length; i += 1) {
      const r = b.recipients[i];
      if (r.s !== 'pending') continue;
      if (i % 20 === 0) { // stopped by the admin?
        const fresh = await SmsBroadcast.findById(id).select('status').lean();
        if (!fresh || fresh.status !== 'sending') return;
      }
      let ok = false;
      try {
        const res = await sendSMS(r.p, render(b.message, r));
        ok = !!(res && res.ok);
      } catch (e) {
        logger.warn('[bulk-sms] %s: %s', r.p, e.message);
      }
      await SmsBroadcast.updateOne({ _id: id }, { $set: { [`recipients.${i}.s`]: ok ? 'sent' : 'failed' }, $inc: ok ? { sent: 1 } : { failed: 1 } });
      if (GAP_MS > 0) await new Promise((res) => setTimeout(res, GAP_MS));
    }
    await SmsBroadcast.updateOne({ _id: id, status: 'sending' }, { $set: { status: 'done', finished_at: new Date() } });
    const done = await SmsBroadcast.findById(id).select('sent failed total').lean();
    logger.info('[bulk-sms] %s finished: %d sent, %d failed of %d.', key, done?.sent, done?.failed, done?.total);
  } catch (e) {
    logger.error('[bulk-sms] %s stopped: %s', key, e.message);
  } finally {
    running.delete(key);
  }
}

/** Start-up: carry on with any bulk SMS that was still sending. */
async function resumeAll() {
  const SmsBroadcast = require('../models/SmsBroadcast');
  const list = await SmsBroadcast.find({ status: 'sending' }).select('_id').lean();
  for (const b of list) run(b._id);
  if (list.length) logger.info('[bulk-sms] continuing %d bulk SMS after restart.', list.length);
}

module.exports = { MAX_LENGTH, STATUS_GROUPS, smsParts, firstName, render, longestText, buildRecipients, loadAudience, run, resumeAll, _running: running };
