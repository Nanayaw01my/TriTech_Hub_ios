/**
 * Admin → Bulk SMS (admins and superadmins; collectors are blocked in routes/admin.js).
 *
 *   POST /api/admin/bulk-sms/preview      who + message → counts, SMS units, credit
 *   POST /api/admin/bulk-sms/test         send the message to the admin's own phone
 *   POST /api/admin/bulk-sms              send it ({ confirm: "SEND" })
 *   GET  /api/admin/bulk-sms              past bulk SMS with progress
 *   GET  /api/admin/bulk-sms/:id          one, with the numbers that failed
 *   POST /api/admin/bulk-sms/:id/stop     stop sending
 *   POST /api/admin/bulk-sms/:id/retry    try the failed numbers again
 */
const mongoose = require('mongoose');
const SmsBroadcast = require('../models/SmsBroadcast');
const AuditLog = require('../models/AuditLog');
const B = require('../utils/bulkSms');
const logger = require('../utils/logger');

const fail = (res, code, message, extra = {}) => res.status(code).json({ success: false, message, ...extra });

function readForm(body = {}) {
  const opts = {
    customers: !!body.customers,
    guarantors: !!body.guarantors,
    staff: !!body.staff,
    status: Object.prototype.hasOwnProperty.call(B.STATUS_GROUPS, body.status) ? body.status : 'all',
  };
  const message = String(body.message || '').replace(/\r\n/g, '\n').trim();
  return { opts, message };
}

async function credit() {
  try {
    const v = await require('../utils/sms').getArkeselBalance();
    return v === null || v === undefined ? null : Math.floor(v);
  } catch { return null; }
}

const mask = (p) => `0${p.slice(3, 5)}•••${p.slice(-4)}`;

const preview = async (req, res) => {
  try {
    const { opts, message } = readForm(req.body);
    if (!opts.customers && !opts.guarantors && !opts.staff) return fail(res, 400, 'Pick who gets it: customers, guarantors or staff.');
    const list = await B.loadAudience(opts);
    const count = (role) => list.filter((r) => r.r.includes(role)).length;
    const len = B.smsParts(message ? B.longestText(message, list) : '');
    const balance = await credit();
    return res.json({
      success: true,
      data: {
        total: list.length,
        counts: { customers: count('Customer'), guarantors: count('Guarantor'), staff: count('Staff') },
        parts: len.parts, unicode: len.unicode, length: len.length,
        credits_needed: list.length * len.parts,
        balance,
        example: message ? B.render(message, list[0] || { n: 'Ama' }) : '',
        sample: list.slice(0, 15).map((r) => ({ name: r.n, phone: mask(r.p), roles: r.r })),
      },
    });
  } catch (e) {
    logger.error('[bulk-sms] preview: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

const sendTest = async (req, res) => {
  try {
    const { message } = readForm(req.body);
    if (!message) return fail(res, 400, 'Type the message first.');
    if (message.length > B.MAX_LENGTH) return fail(res, 400, `The message is too long (most ${B.MAX_LENGTH} characters).`);
    const User = require('../models/User');
    const me = await User.findById(req.user._id).select('name phone');
    if (!me?.phone) return fail(res, 400, 'Your account has no phone number, so the test can\'t be sent. Add one in your profile.');
    const r = await require('../utils/sms').sendSMS(me.phone, B.render(message, { n: B.firstName(me.name) }));
    return r && r.ok
      ? res.json({ success: true, message: `Test sent to your phone (${me.phone}).` })
      : fail(res, 502, 'The test SMS did not go through. Check the SMS credit and try again.');
  } catch (e) {
    logger.error('[bulk-sms] test: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

const send = async (req, res) => {
  try {
    const { opts, message } = readForm(req.body);
    if (String(req.body?.confirm || '').trim().toUpperCase() !== 'SEND') return fail(res, 400, 'Type SEND to confirm.');
    if (!opts.customers && !opts.guarantors && !opts.staff) return fail(res, 400, 'Pick who gets it.');
    if (message.length < 5) return fail(res, 400, 'Type the message.');
    if (message.length > B.MAX_LENGTH) return fail(res, 400, `The message is too long (most ${B.MAX_LENGTH} characters).`);
    if (await SmsBroadcast.exists({ status: 'sending' })) return fail(res, 409, 'Another bulk SMS is still sending. Wait for it to finish, or stop it first.');

    const list = await B.loadAudience(opts);
    if (!list.length) return fail(res, 400, 'Nobody matches. Nothing was sent.');
    const parts = B.smsParts(B.longestText(message, list)).parts;
    const b = await SmsBroadcast.create({
      message, audience: opts, parts, total: list.length,
      recipients: list.map((r) => ({ p: r.p, n: r.n, r: r.r })), created_by: req.user._id,
    });
    await AuditLog.create({
      user_id: req.user._id, action: 'bulk_sms_sent', ip_address: req.ip,
      details: { broadcast_id: String(b._id), total: list.length, parts, audience: opts, message: message.slice(0, 200) },
    }).catch(() => {});
    setImmediate(() => B.run(b._id));
    const mins = Math.max(1, Math.round((list.length * (Number(process.env.BULK_SMS_GAP_MS || 300) + 400)) / 60000));
    return res.status(201).json({
      success: true,
      message: `Sending to ${list.length.toLocaleString()} people. It takes about ${mins} minute${mins === 1 ? '' : 's'}; you can leave this page.`,
      data: { id: b._id },
    });
  } catch (e) {
    logger.error('[bulk-sms] send: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

const list = async (req, res) => {
  try {
    const items = await SmsBroadcast.find({}).sort({ createdAt: -1 }).limit(30)
      .select('-recipients').populate('created_by', 'name').lean();
    return res.json({ success: true, data: { broadcasts: items } });
  } catch (e) {
    logger.error('[bulk-sms] list: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

const one = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, 'Not found.');
  try {
    const b = await SmsBroadcast.findById(req.params.id).populate('created_by', 'name').lean();
    if (!b) return fail(res, 404, 'Not found.');
    const failed = b.recipients.filter((r) => r.s === 'failed').map((r) => ({ name: r.n, phone: `0${r.p.slice(3)}`, roles: r.r }));
    delete b.recipients;
    return res.json({ success: true, data: { broadcast: b, failed } });
  } catch (e) {
    logger.error('[bulk-sms] one: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

const stop = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, 'Not found.');
  const r = await SmsBroadcast.updateOne({ _id: req.params.id, status: 'sending' }, { $set: { status: 'cancelled', finished_at: new Date() } });
  if (!r.modifiedCount) return fail(res, 409, 'It is not sending any more.');
  return res.json({ success: true, message: 'Stopped. Texts already sent can\'t be taken back.' });
};

const retry = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, 'Not found.');
  try {
    if (await SmsBroadcast.exists({ status: 'sending', _id: { $ne: req.params.id } })) return fail(res, 409, 'Another bulk SMS is still sending.');
    const b = await SmsBroadcast.findById(req.params.id);
    if (!b) return fail(res, 404, 'Not found.');
    if (b.status === 'sending') return fail(res, 409, 'It is still sending.');
    let n = 0;
    b.recipients.forEach((r) => { if (r.s === 'failed') { r.s = 'pending'; n += 1; } });
    if (!n) return fail(res, 400, 'No failed numbers to try again.');
    b.failed = 0;
    b.status = 'sending';
    b.finished_at = null;
    await b.save();
    setImmediate(() => B.run(b._id));
    return res.json({ success: true, message: `Trying ${n} number${n === 1 ? '' : 's'} again.` });
  } catch (e) {
    logger.error('[bulk-sms] retry: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

module.exports = { preview, sendTest, send, list, one, stop, retry };
