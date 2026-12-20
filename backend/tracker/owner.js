/**
 * Dan & Dor Tracker — the customer's side (Phase 3): /api/tracker/owner/*
 *
 *   POST /login           { tracker_id, pin } → token (30 days)
 *   POST /forgot          { tracker_id } → new PIN by SMS to the owner's phone
 *   GET  /me              their tracker (position, status, subscription, alerts)
 *   GET  /points?date=    route for one day (YYYY-MM-DD)
 *   GET  /alerts          latest alerts
 *   PUT  /alerts          SMS alert switches + speed limit
 *   PUT  /guard           { on }  Guard at the current position
 *   PUT  /area            { on, radius_m }  safe area around the current position
 *   PUT  /pin             { current, next } change PIN
 *   POST /pay             { plan } → Paystack link
 *   GET  /pay/verify/:ref after Paystack sends them back
 *
 * The token is signed with its own secret (not usable on the staff API).
 * The map, route, alerts and Guard need an active subscription; logging in,
 * seeing the subscription and paying do not.
 */
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const logger = require('../utils/logger');
const { Tracker, Point, Alert, TSettings } = require('./models');
const S = require('./service');
const B = require('./billing');
const { GUARD_METRES } = require('./alerts');
const { historyDays } = require('./config');

const router = express.Router();
const secret = () => `${process.env.JWT_SECRET || 'dev'}:tracker-owner`;
const MAX_FAILS = 5;
const LOCK_MS = 30 * 60 * 1000;
const site = () => String(require('../utils/androidAgent').config.BACKEND_URL || 'https://dandorsolar.site').replace(/\/+$/, '');
const fail = (res, code, message, extra = {}) => res.status(code).json({ success: false, message, ...extra });
const cleanId = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const loginLimit = rateLimit({
  windowMs: 15 * 60 * 1000, max: 15, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Too many tries. Wait 15 minutes.' },
});

/** New random PIN, saved (hashed) on the tracker; returns the PIN. */
async function setNewPin(t) {
  const pin = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await Tracker.updateOne({ _id: t._id }, {
    $set: { 'owner.pin_hash': await bcrypt.hash(pin, 10), 'owner.pin_set_at': new Date(), 'owner.pin_fails': 0, 'owner.pin_locked_until': null },
    $inc: { 'owner.pin_v': 1 },
  });
  return pin;
}

/** Text the owner their Tracker ID and a new PIN. */
async function sendPin(t, { reason = 'new' } = {}) {
  const phone = S.openPhone(t.owner?.phone);
  if (!phone) throw new S.TrackerError('Add the owner\'s phone number first.');
  const pin = await setNewPin(t);
  const host = site().replace(/^https?:\/\//i, '');
  const what = t.label || t.vehicle?.plate || 'your vehicle';
  const msg = reason === 'forgot'
    ? `Dan & Dor Tracker: your new PIN is ${pin} (Tracker ID ${t.tracker_id}). Log in at ${host}/track`
    : `Dan & Dor Tracker: track ${what} at ${host}/track — Tracker ID ${t.tracker_id}, PIN ${pin}. Keep your PIN private.`;
  const r = await require('../utils/sms').sendSMS(phone, msg);
  return { sms_sent: !!(r && r.ok), phone };
}

// ── Public ──────────────────────────────────────────────────────────────────
router.post('/login', loginLimit, async (req, res) => {
  try {
    const id = cleanId(req.body?.tracker_id);
    const pin = String(req.body?.pin || '').replace(/\D/g, '');
    if (!/^DDT\d{1,8}$/.test(id) || pin.length < 4) return fail(res, 400, 'Enter your Tracker ID (e.g. DDT0001) and PIN.');
    const t = await Tracker.findOne({ tracker_id: id }).select('+owner.pin_hash');
    const wrong = 'Tracker ID or PIN is wrong.';
    if (!t || !t.owner?.pin_hash) return fail(res, 401, wrong);
    if (t.owner.pin_locked_until && new Date(t.owner.pin_locked_until) > new Date()) {
      return fail(res, 429, 'Too many wrong PINs. Try again in 30 minutes, or tap "Forgot PIN".');
    }
    if (!(await bcrypt.compare(pin, t.owner.pin_hash))) {
      const fails = (t.owner.pin_fails || 0) + 1;
      await Tracker.updateOne({ _id: t._id }, { $set: { 'owner.pin_fails': fails >= MAX_FAILS ? 0 : fails, 'owner.pin_locked_until': fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MS) : null } });
      return fail(res, 401, fails >= MAX_FAILS ? 'Too many wrong PINs. Try again in 30 minutes, or tap "Forgot PIN".' : wrong);
    }
    if (t.status !== 'active') return fail(res, 403, 'This tracker is switched off. Call Dan & Dor Solar.');
    await Tracker.updateOne({ _id: t._id }, { $set: { 'owner.pin_fails': 0 } });
    const token = jwt.sign({ trk: String(t._id), pv: t.owner.pin_v || 0 }, secret(), { expiresIn: '30d' });
    return res.json({ success: true, data: { token, tracker_id: t.tracker_id } });
  } catch (e) {
    logger.error('[tracker] owner login: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
});

router.post('/forgot', loginLimit, async (req, res) => {
  const done = () => res.json({ success: true, message: 'If that Tracker ID has an owner phone, a new PIN was sent to it by SMS.' });
  try {
    const id = cleanId(req.body?.tracker_id);
    if (!/^DDT\d{1,8}$/.test(id)) return fail(res, 400, 'Enter your Tracker ID (e.g. DDT0001).');
    const t = await Tracker.findOne({ tracker_id: id });
    if (!t || t.status !== 'active' || !t.owner?.phone) return done();
    const recent = (t.owner.pin_sms_at || []).filter((d) => Date.now() - new Date(d).getTime() < 3600000);
    if (recent.length >= 3) return fail(res, 429, 'A new PIN was sent several times in the last hour. Wait a bit, or call Dan & Dor Solar.');
    await Tracker.updateOne({ _id: t._id }, { $set: { 'owner.pin_sms_at': [...recent, new Date()] } });
    await sendPin(t, { reason: 'forgot' });
    return done();
  } catch (e) {
    logger.error('[tracker] owner forgot: %s', e.message);
    return done();
  }
});

// ── Logged in ───────────────────────────────────────────────────────────────
router.use(async (req, res, next) => {
  try {
    const token = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const p = jwt.verify(token, secret());
    const t = await Tracker.findById(p.trk);
    if (!t || (t.owner?.pin_v || 0) !== p.pv) return fail(res, 401, 'Please log in again.', { relogin: true });
    if (t.status !== 'active') return fail(res, 403, 'This tracker is switched off. Call Dan & Dor Solar.', { relogin: true });
    req.trk = t;
    req.trkSettings = await TSettings.get();
    req.sub = B.subInfo(t, req.trkSettings);
    return next();
  } catch {
    return fail(res, 401, 'Please log in again.', { relogin: true });
  }
});
const needSub = (req, res, next) => (req.sub.active ? next() : fail(res, 402, 'Your tracking subscription has ended. Renew to see your vehicle.', { expired: true }));

function ownerView(t, sub, settings) {
  const v = S.view(t);
  return {
    tracker_id: v.tracker_id, label: v.label, vehicle: v.vehicle, owner_name: v.owner?.name || '',
    online: v.online, last_seen_at: v.last_seen_at,
    last: sub.active ? v.last : null,
    battery_v: sub.active ? v.device?.ext_v ?? null : null,
    signal: sub.active ? v.device?.signal ?? null : null,
    alerts: v.alerts, guard: { on: !!v.guard?.on, lat: v.guard?.lat, lng: v.guard?.lng, set_at: v.guard?.set_at, tripped_at: v.guard?.tripped_at },
    area: v.area,
    subscription: sub,
    plans: (settings.plans || []).map((p, i) => ({ id: i, months: p.months, price: p.price, label: B.planLabel(p) })),
    history_days: historyDays(),
    guard_metres: GUARD_METRES,
  };
}

router.get('/me', (req, res) => res.json({ success: true, data: ownerView(req.trk, req.sub, req.trkSettings) }));

router.get('/map-config', (req, res) => res.json({ success: true, data: { tomtom_key: String(process.env.TOMTOM_API_KEY || '').trim() || null } }));

router.get('/points', needSub, async (req, res) => {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? req.query.date : new Date().toISOString().slice(0, 10);
  const from = new Date(`${day}T00:00:00Z`);
  const to = new Date(from.getTime() + 86400000);
  const points = await Point.find({ tracker: req.trk._id, t: { $gte: from, $lt: to } }).sort({ t: 1 }).limit(20000)
    .select('-_id t lat lng spd').lean();
  return res.json({ success: true, data: { date: day, points } });
});

router.get('/alerts', needSub, async (req, res) => {
  const alerts = await Alert.find({ tracker: req.trk._id }).sort({ at: -1 }).limit(50).select('-_id type message lat lng at sms_sent').lean();
  return res.json({ success: true, data: { alerts } });
});

router.put('/alerts', needSub, async (req, res) => {
  const b = req.body || {};
  const set = {};
  for (const k of ['sms', 'power', 'offline', 'guard', 'area', 'overspeed']) if (b[k] !== undefined) set[`alerts.${k}`] = !!b[k];
  if (b.speed_limit !== undefined) {
    const v = parseInt(b.speed_limit, 10);
    if (!(v >= 20 && v <= 250)) return fail(res, 400, 'Speed limit: between 20 and 250 km/h.');
    set['alerts.speed_limit'] = v;
  }
  await Tracker.updateOne({ _id: req.trk._id }, { $set: set });
  return res.json({ success: true, message: 'Saved.' });
});

router.put('/guard', needSub, async (req, res) => {
  const t = req.trk;
  if (req.body?.on) {
    if (t.last?.lat == null) return fail(res, 400, 'The tracker has no position yet, so Guard can\'t be set.');
    await Tracker.updateOne({ _id: t._id }, { $set: { guard: { on: true, lat: t.last.lat, lng: t.last.lng, set_at: new Date(), tripped_at: null } } });
    return res.json({ success: true, message: `Guard is on. You get an SMS if it moves more than ${GUARD_METRES} m.` });
  }
  await Tracker.updateOne({ _id: t._id }, { $set: { 'guard.on': false, 'guard.tripped_at': null } });
  return res.json({ success: true, message: 'Guard is off.' });
});

router.put('/area', needSub, async (req, res) => {
  const t = req.trk;
  if (!req.body?.on) {
    await Tracker.updateOne({ _id: t._id }, { $set: { 'area.on': false, 'area.outside': false } });
    return res.json({ success: true, message: 'Safe area is off.' });
  }
  const r = parseInt(req.body.radius_m, 10);
  if (!(r >= 100 && r <= 100000)) return fail(res, 400, 'Size: between 100 m and 100 km.');
  if (t.last?.lat == null) return fail(res, 400, 'The tracker has no position yet.');
  await Tracker.updateOne({ _id: t._id }, { $set: { area: { on: true, lat: t.last.lat, lng: t.last.lng, radius_m: r, outside: false } } });
  return res.json({ success: true, message: 'Safe area set around where the vehicle is now.' });
});

router.put('/pin', async (req, res) => {
  const cur = String(req.body?.current || '').replace(/\D/g, '');
  const next = String(req.body?.next || '').replace(/\D/g, '');
  if (!/^\d{4,8}$/.test(next)) return fail(res, 400, 'The new PIN must be 4 to 8 digits.');
  const t = await Tracker.findById(req.trk._id).select('+owner.pin_hash');
  if (!(await bcrypt.compare(cur, t.owner.pin_hash || ''))) return fail(res, 400, 'Your current PIN is wrong.');
  await Tracker.updateOne({ _id: t._id }, { $set: { 'owner.pin_hash': await bcrypt.hash(next, 10), 'owner.pin_set_at': new Date() }, $inc: { 'owner.pin_v': 1 } });
  const token = jwt.sign({ trk: String(t._id), pv: (t.owner.pin_v || 0) + 1 }, secret(), { expiresIn: '30d' });
  return res.json({ success: true, message: 'PIN changed.', data: { token } });
});

router.post('/pay', async (req, res) => {
  try {
    const plans = req.trkSettings.plans || [];
    const plan = plans[parseInt(req.body?.plan, 10)];
    if (!plan || !(plan.price >= 1)) return fail(res, 400, 'Pick a plan.');
    const r = await B.paystackStart(req.trk, plan, site());
    return res.json({ success: true, data: r });
  } catch (e) {
    if (e instanceof B.BillingError) return fail(res, e.status, e.message);
    logger.error('[tracker] owner pay: %s', e.message);
    return fail(res, 502, 'Could not open Paystack. Please try again.');
  }
});

router.get('/pay/verify/:reference', async (req, res) => {
  try {
    const ref = String(req.params.reference || '');
    if (!/^TRK-[A-F0-9]+$/.test(ref)) return fail(res, 400, 'Unknown payment.');
    const v = await require('../utils/paystack').verifyPayment(ref);
    if (!v.status || v.data?.status !== 'success') return res.json({ success: false, payment_pending: true, message: 'The payment is not complete yet. If you approved it, wait a minute and refresh.' });
    if (String(v.data.metadata?.tracker) !== String(req.trk._id)) return fail(res, 400, 'This payment is for another tracker.');
    const r = await B.applyPaystack(v.data);
    const fresh = await Tracker.findById(req.trk._id);
    return res.json({ success: r.ok, message: r.duplicate ? 'Payment received.' : r.message, data: { subscription: B.subInfo(fresh, req.trkSettings) } });
  } catch (e) {
    logger.error('[tracker] owner verify: %s', e.message);
    return fail(res, 502, 'Could not check the payment. Refresh in a minute.');
  }
});

module.exports = router;
module.exports.sendPin = sendPin;
module.exports.secret = secret;
