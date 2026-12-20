/**
 * Dan & Dor Tracker API: /api/tracker/*. Off (404) unless TRACKER_ENABLED is on.
 *
 * Boards (no login, device key instead):
 *   POST /device/report                 positions + health (see service.js)
 *
 * Admin / superadmin:
 *   GET    /status                       is the module on (for the menu)
 *   GET    /trackers                     list
 *   POST   /trackers                     add one → device key + config.h (shown once)
 *   GET    /trackers/:id                 one, with its latest points
 *   PUT    /trackers/:id                 edit details / send + sample times / on-off
 *   POST   /trackers/:id/new-key         replace the device key (old one stops working)
 *   GET    /trackers/:id/points?from&to  route points (for the map in Phase 2)
 *   DELETE /trackers/:id                 { confirm: "DELETE" } removes it and its points
 */
const express = require('express');
const mongoose = require('mongoose');
const rateLimit = require('express-rate-limit');
const { authenticate } = require('../middleware/auth');
const logger = require('../utils/logger');
const { enabled } = require('./config');
const { Tracker, Point, Audit, Alert, Payment, TSettings, VEHICLE_TYPES, METHODS } = require('./models');
const S = require('./service');
const B = require('./billing');
const A = require('./alerts');

const router = express.Router();
const isId = (v) => mongoose.isValidObjectId(String(v || ''));
const ADMIN_ROLES = ['superadmin', 'admin'];

router.get('/status', authenticate, (req, res) => res.json({
  success: true, data: { enabled: enabled() && ADMIN_ROLES.includes(req.user.role) },
}));
router.use((req, res, next) => (enabled() ? next() : res.status(404).json({ success: false, message: 'Not found.' })));

// ── Customers (Tracker ID + PIN) ────────────────────────────────────────────
router.use('/owner', require('./owner'));

// ── Boards ──────────────────────────────────────────────────────────────────
// Per tracker (many boards can share one mobile-network address).
const deviceLimit = rateLimit({
  windowMs: 60 * 1000, max: 20, standardHeaders: false, legacyHeaders: false,
  keyGenerator: (req) => `trk:${String(req.get('x-tracker-id') || req.ip).slice(0, 20)}`,
  message: { ok: 0, e: 'too many reports' },
});

router.post('/device/report', deviceLimit, async (req, res) => {
  const now = Date.now();
  try {
    const id = String(req.get('x-tracker-id') || '').trim().toUpperCase();
    const key = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!/^DDT\d{1,8}$/.test(id) || !key) return res.status(401).json({ ok: 0, e: 'missing tracker id or key' });

    const t = await Tracker.findOne({ tracker_id: id }).select('+key_hash');
    if (!t) return res.status(401).json({ ok: 0, e: 'unknown tracker' });
    const refuse = async (code, reason, e) => {
      await Tracker.updateOne({ _id: t._id }, { $set: { last_refused: { at: new Date(now), reason } } }).catch(() => {});
      return res.status(code).json({ ok: 0, e });
    };
    if (!S.keyMatches(key, t.key_hash)) return refuse(401, 'Wrong device key (re-flash config.h with the current key)', 'bad key');
    if (t.status !== 'active') return refuse(403, 'Report refused: tracker is switched off', 'tracker off');

    const prev = t.last?.fix_at ? { t: t.last.fix_at, lat: t.last.lat, lng: t.last.lng } : null;
    const { points, skipped } = S.cleanPoints(req.body?.p, { now, prev });

    let saved = 0;
    if (points.length) {
      try {
        const r = await Point.insertMany(points.map((p) => ({ ...p, tracker: t._id, received_at: new Date(now) })), { ordered: false });
        saved = r.length;
      } catch (e) {
        if (e.code !== 11000 && !e.writeErrors) throw e;
        saved = e.result?.insertedCount ?? (points.length - (e.writeErrors?.length || 0));
      }
    }

    const set = { last_seen_at: new Date(now) };
    const health = S.cleanHealth(req.body || {});
    for (const [k, v] of Object.entries(health)) set[`device.${k}`] = v;
    // Alerts: power cut, Guard, safe area, overspeed, back online.
    const settings = await TSettings.get();
    const flag = req.body?.e === 'power' ? 'power' : null;
    const ev = A.evaluate(t, { points, health, flag, settings, now });
    Object.assign(set, ev.set);
    const newest = points[points.length - 1];
    if (newest && (!t.last?.fix_at || newest.t > t.last.fix_at)) {
      set.last = { fix_at: newest.t, lat: newest.lat, lng: newest.lng, speed_kmh: newest.spd, course: newest.crs, sats: newest.sat, hdop: newest.hdop };
    }
    await Tracker.updateOne({ _id: t._id }, { $set: set, $inc: { reports: 1, points_total: saved } });
    if (ev.alerts.length) {
      A.deliver(t, ev.alerts, settings, now).catch((e) => logger.error('[tracker] alerts %s: %s', t.tracker_id, e.message));
    }

    return res.json({ ok: 1, n: saved, k: skipped, se: t.send_every_s, ss: t.sample_every_s, ts: Math.floor(now / 1000) });
  } catch (e) {
    logger.error('[tracker] report: %s', e.message);
    return res.status(500).json({ ok: 0, e: 'server error' });
  }
});

// ── Admin ───────────────────────────────────────────────────────────────────
router.use(authenticate, (req, res, next) => (ADMIN_ROLES.includes(req.user?.role)
  ? next()
  : res.status(403).json({ success: false, message: 'Only an admin can manage trackers.' })));

const audit = (req, action, tracker, details = {}) => Audit.create({
  user_id: req.user._id, action, tracker: tracker || null, details, ip: req.ip,
}).catch((e) => logger.warn('[tracker] audit failed: %s', e.message));

const fail = (res, e, where) => {
  if (e instanceof S.TrackerError || e instanceof B.BillingError) return res.status(e.status).json({ success: false, message: e.message });
  if (e.name === 'ValidationError') return res.status(400).json({ success: false, message: Object.values(e.errors)[0]?.message || 'Check the details.' });
  logger.error('[tracker] %s: %s', where, e.message);
  return res.status(500).json({ success: false, message: 'Server error.' });
};

const host = () => String(require('../utils/androidAgent').config.BACKEND_URL || 'https://dandorsolar.site');

/** Editable fields from a form, checked. */
function details(body = {}) {
  const out = {};
  const str = (v, max) => String(v ?? '').trim().slice(0, max);
  if (body.label !== undefined) out.label = str(body.label, 80);
  if (body.notes !== undefined) out.notes = str(body.notes, 500);
  if (body.vehicle) {
    const v = body.vehicle;
    if (v.type !== undefined) {
      if (!VEHICLE_TYPES.includes(v.type)) throw new S.TrackerError('Pick the vehicle type.');
      out['vehicle.type'] = v.type;
    }
    if (v.plate !== undefined) out['vehicle.plate'] = str(v.plate, 20).toUpperCase();
    if (v.model !== undefined) out['vehicle.model'] = str(v.model, 60);
    if (v.color !== undefined) out['vehicle.color'] = str(v.color, 30);
  }
  if (body.owner) {
    if (body.owner.name !== undefined) out['owner.name'] = str(body.owner.name, 100);
    if (body.owner.phone !== undefined) {
      const p = str(body.owner.phone, 20);
      if (p && String(p).replace(/\D/g, '').slice(-9).length !== 9) throw new S.TrackerError('Enter a valid phone number for the owner, e.g. 0244123456.');
      out['owner.phone'] = S.lockPhone(p);
    }
  }
  if (body.send_every_s !== undefined) {
    const s = parseInt(body.send_every_s, 10);
    if (!(s >= 15 && s <= 3600)) throw new S.TrackerError('Send every: between 15 seconds and 1 hour.');
    out.send_every_s = s;
  }
  if (body.sample_every_s !== undefined) {
    const s = parseInt(body.sample_every_s, 10);
    if (!(s >= 2 && s <= 600)) throw new S.TrackerError('Take a position every: between 2 seconds and 10 minutes.');
    out.sample_every_s = s;
  }
  if (body.status !== undefined) {
    if (!['active', 'disabled'].includes(body.status)) throw new S.TrackerError('Unknown status.');
    out.status = body.status;
  }
  return out;
}

async function load(id) {
  if (!isId(id)) throw new S.TrackerError('Tracker not found.', 404);
  const t = await Tracker.findById(id);
  if (!t) throw new S.TrackerError('Tracker not found.', 404);
  return t;
}

router.get('/trackers', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 40);
    const filter = {};
    if (q) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ tracker_id: rx }, { label: rx }, { 'vehicle.plate': rx }, { 'owner.name': rx }];
    }
    const list = await Tracker.find(filter).sort({ tracker_id: 1 }).limit(500);
    const now = Date.now();
    const settings = await TSettings.get();
    const trackers = list.map((t) => ({ ...S.view(t, now), sub: B.subInfo(t, settings, now) }));
    return res.json({
      success: true,
      data: { trackers, counts: { total: trackers.length, online: trackers.filter((t) => t.online).length } },
    });
  } catch (e) { return fail(res, e, 'list'); }
});

router.post('/trackers', async (req, res) => {
  try {
    const set = details(req.body);
    const key = S.newKey();
    let t = null;
    for (let i = 0; i < 5 && !t; i += 1) {
      const trackerId = await S.nextTrackerId(Tracker);
      try {
        t = new Tracker({ tracker_id: trackerId, key_hash: S.hashKey(key), key_hint: key.slice(-4), created_by: req.user._id });
        t.set(set);
        await t.save();
      } catch (e) {
        if (e.code !== 11000) throw e;
        t = null; // someone else took that number; try the next
      }
    }
    if (!t) throw new S.TrackerError('Could not give it a Tracker ID. Try again.', 409);
    await audit(req, 'tracker_added', t._id, { tracker_id: t.tracker_id });
    // Months of tracking included with a new tracker.
    const settings = await TSettings.get();
    if (settings.free_months_new > 0) {
      const r = await B.extend(t._id, {
        months: settings.free_months_new, amount: 0, method: 'free', reference: `FREE-${t.tracker_id}-${Date.now()}`,
        planLabel: 'Included with the tracker', by: req.user._id,
      });
      t.paid_until = r.paid_until;
    }
    return res.status(201).json({
      success: true,
      message: `Tracker ${t.tracker_id} added. Copy the settings now; the key is not shown again.`,
      data: {
        tracker: S.view(t),
        device_key: key,
        config_h: S.configFile({ trackerId: t.tracker_id, key, host: host(), sendEvery: t.send_every_s, sampleEvery: t.sample_every_s }),
      },
    });
  } catch (e) { return fail(res, e, 'add'); }
});

router.get('/trackers/:id', async (req, res) => {
  try {
    const t = await load(req.params.id);
    const [points, alerts, payments, settings] = await Promise.all([
      Point.find({ tracker: t._id }).sort({ t: -1 }).limit(50).lean(),
      Alert.find({ tracker: t._id }).sort({ at: -1 }).limit(30).lean(),
      Payment.find({ tracker: t._id }).sort({ paid_at: -1 }).limit(30).populate('recorded_by', 'name').lean(),
      TSettings.get(),
    ]);
    return res.json({
      success: true,
      data: {
        tracker: { ...S.view(t), sub: B.subInfo(t, settings), has_pin: !!t.owner?.pin_set_at },
        points, alerts, payments,
        plans: (settings.plans || []).map((p, i) => ({ id: i, months: p.months, price: p.price, label: B.planLabel(p) })),
      },
    });
  } catch (e) { return fail(res, e, 'get'); }
});

router.put('/trackers/:id', async (req, res) => {
  try {
    const t = await load(req.params.id);
    const set = details(req.body);
    t.set(set);
    await t.save();
    await audit(req, 'tracker_updated', t._id, { fields: Object.keys(set) });
    return res.json({ success: true, message: 'Saved.', data: { tracker: S.view(t) } });
  } catch (e) { return fail(res, e, 'update'); }
});

router.post('/trackers/:id/new-key', async (req, res) => {
  try {
    const t = await load(req.params.id);
    const key = S.newKey();
    await Tracker.updateOne({ _id: t._id }, { $set: { key_hash: S.hashKey(key), key_hint: key.slice(-4), key_set_at: new Date() } });
    await audit(req, 'tracker_new_key', t._id, { tracker_id: t.tracker_id });
    return res.json({
      success: true,
      message: `New key made for ${t.tracker_id}. The old key stops working now: put the new config.h on the board.`,
      data: {
        device_key: key,
        config_h: S.configFile({ trackerId: t.tracker_id, key, host: host(), sendEvery: t.send_every_s, sampleEvery: t.sample_every_s }),
      },
    });
  } catch (e) { return fail(res, e, 'new-key'); }
});

router.get('/trackers/:id/points', async (req, res) => {
  try {
    const t = await load(req.params.id);
    const to = req.query.to ? new Date(req.query.to) : new Date();
    const from = req.query.from ? new Date(req.query.from) : new Date(to.getTime() - 24 * 3600 * 1000);
    if (Number.isNaN(+from) || Number.isNaN(+to) || to - from > 8 * 24 * 3600 * 1000 || to < from) {
      throw new S.TrackerError('Pick a time range of up to 8 days.');
    }
    const points = await Point.find({ tracker: t._id, t: { $gte: from, $lte: to } }).sort({ t: 1 }).limit(20000)
      .select('-_id t lat lng spd crs sat hdop').lean();
    return res.json({ success: true, data: { points, from, to } });
  } catch (e) { return fail(res, e, 'points'); }
});

router.delete('/trackers/:id', async (req, res) => {
  try {
    const t = await load(req.params.id);
    if (String(req.body?.confirm || '').trim().toUpperCase() !== 'DELETE') {
      return res.status(409).json({ success: false, needs_confirm: true, message: `Type DELETE to remove ${t.tracker_id} and all its route history.` });
    }
    const removed = (await Point.deleteMany({ tracker: t._id })).deletedCount;
    await Alert.deleteMany({ tracker: t._id });
    await Tracker.deleteOne({ _id: t._id }); // payments are kept for the money records
    await audit(req, 'tracker_deleted', null, { tracker_id: t.tracker_id, points: removed });
    return res.json({ success: true, message: `${t.tracker_id} deleted (${removed} route points removed).` });
  } catch (e) { return fail(res, e, 'delete'); }
});

// ── Map, owner PIN, alerts, Guard / safe area (admin) ───────────────────────
router.get('/map-config', (req, res) => res.json({ success: true, data: { tomtom_key: String(process.env.TOMTOM_API_KEY || '').trim() || null } }));

router.post('/trackers/:id/send-pin', async (req, res) => {
  try {
    const t = await load(req.params.id);
    const r = await require('./owner').sendPin(t);
    await audit(req, 'tracker_pin_sent', t._id, { tracker_id: t.tracker_id, sms_sent: r.sms_sent });
    return res.json({
      success: true,
      message: r.sms_sent
        ? `Login details sent to ${r.phone}. Any old PIN stops working.`
        : `A new PIN was made but the SMS to ${r.phone} did not go through. Try again.`,
      data: { sms_sent: r.sms_sent },
    });
  } catch (e) { return fail(res, e, 'send-pin'); }
});

router.put('/trackers/:id/alerts', async (req, res) => {
  try {
    const t = await load(req.params.id);
    const b = req.body || {};
    const set = {};
    for (const k of ['sms', 'power', 'offline', 'guard', 'area', 'overspeed']) if (b[k] !== undefined) set[`alerts.${k}`] = !!b[k];
    if (b.speed_limit !== undefined) {
      const v = parseInt(b.speed_limit, 10);
      if (!(v >= 20 && v <= 250)) throw new S.TrackerError('Speed limit: between 20 and 250 km/h.');
      set['alerts.speed_limit'] = v;
    }
    if (b.guard !== undefined) {
      if (b.guard && t.last?.lat == null) throw new S.TrackerError('No position yet, so Guard can\'t be set.');
      set.guard = b.guard
        ? { on: true, lat: t.last.lat, lng: t.last.lng, set_at: new Date(), tripped_at: null }
        : { ...(t.guard?.toObject ? t.guard.toObject() : t.guard || {}), on: false, tripped_at: null };
    }
    if (b.area !== undefined) {
      if (!b.area || !b.area.on) set['area.on'] = false;
      else {
        const r = parseInt(b.area.radius_m, 10);
        if (!(r >= 100 && r <= 100000)) throw new S.TrackerError('Safe area size: between 100 m and 100 km.');
        const lat = b.area.lat != null ? Number(b.area.lat) : t.last?.lat;
        const lng = b.area.lng != null ? Number(b.area.lng) : t.last?.lng;
        if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) throw new S.TrackerError('No position for the safe area yet.');
        set.area = { on: true, lat, lng, radius_m: r, outside: false };
      }
    }
    await Tracker.updateOne({ _id: t._id }, { $set: set });
    await audit(req, 'tracker_alerts_changed', t._id, { fields: Object.keys(set) });
    return res.json({ success: true, message: 'Saved.' });
  } catch (e) { return fail(res, e, 'alerts'); }
});

router.get('/alerts', async (req, res) => {
  try {
    const alerts = await Alert.find({}).sort({ at: -1 }).limit(200).populate('tracker', 'tracker_id label vehicle.plate owner.name').lean();
    return res.json({ success: true, data: { alerts } });
  } catch (e) { return fail(res, e, 'all-alerts'); }
});

// ── Subscriptions (admin) ───────────────────────────────────────────────────
router.post('/trackers/:id/payments', async (req, res) => {
  try {
    const t = await load(req.params.id);
    const b = req.body || {};
    if (!METHODS.includes(b.method) || b.method === 'paystack') throw new S.TrackerError('Pick how it was paid.');
    const months = parseInt(b.months, 10);
    if (!(months >= 1 && months <= 60)) throw new S.TrackerError('Months: 1 to 60.');
    const amount = Number(b.amount);
    if (!(amount >= 0) || (b.method !== 'free' && !(amount > 0))) throw new S.TrackerError('Enter the amount paid.');
    const r = await B.extend(t._id, {
      months, amount: b.method === 'free' ? 0 : amount, method: b.method,
      reference: `TRKC-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
      planLabel: `${months} month${months === 1 ? '' : 's'}`, note: b.note, by: req.user._id,
    });
    await audit(req, 'tracker_payment', t._id, { tracker_id: t.tracker_id, months, amount, method: b.method });
    return res.status(201).json({ success: true, message: `Recorded. Tracking active until ${new Date(r.paid_until).toISOString().slice(0, 10)}.`, data: { paid_until: r.paid_until } });
  } catch (e) { return fail(res, e, 'payment'); }
});

router.get('/settings', async (req, res) => {
  try { return res.json({ success: true, data: (await TSettings.get()).toObject() }); } catch (e) { return fail(res, e, 'settings'); }
});

router.put('/settings', async (req, res) => {
  try {
    const s = await TSettings.get();
    const b = req.body || {};
    if (Array.isArray(b.plans)) {
      const plans = b.plans.map((p) => ({ months: parseInt(p.months, 10), price: Math.round(Number(p.price) * 100) / 100, label: String(p.label || '').trim().slice(0, 40) }));
      if (!plans.length || plans.length > 6 || plans.some((p) => !(p.months >= 1 && p.months <= 60) || !(p.price >= 1))) {
        throw new S.TrackerError('Each plan needs 1-60 months and a price of at least GHS 1 (up to 6 plans).');
      }
      s.plans = plans.sort((x, y) => x.months - y.months);
    }
    const num = (k, min, max) => {
      if (b[k] === undefined) return;
      const v = Number(b[k]);
      if (!(v >= min && v <= max)) throw new S.TrackerError(`${k.replace(/_/g, ' ')}: ${min} to ${max}.`);
      s[k] = v;
    };
    num('free_months_new', 0, 24); num('grace_days', 0, 30); num('power_low_v', 3, 30); num('sms_per_day', 0, 100);
    if (b.company_copy !== undefined) s.company_copy = !!b.company_copy;
    await s.save();
    await audit(req, 'tracker_settings_changed', null, { fields: Object.keys(b) });
    return res.json({ success: true, message: 'Saved.', data: s.toObject() });
  } catch (e) { return fail(res, e, 'settings-save'); }
});

router.get('/reports', async (req, res) => {
  try {
    const now = Date.now();
    const settings = await TSettings.get();
    const trackers = await Tracker.find({}).select('tracker_id label vehicle owner paid_until status last_seen_at send_every_s').lean();
    const rows = trackers.map((t) => ({ _id: t._id, tracker_id: t.tracker_id, label: t.label, plate: t.vehicle?.plate || '', owner: t.owner?.name || '', status: t.status, online: S.isOnline(t, now), sub: B.subInfo(t, settings, now) }));
    const monthStart = (offset) => { const d = new Date(now); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1)); };
    const months = [];
    for (let i = 5; i >= 0; i -= 1) {
      const from = monthStart(-i); const to = monthStart(-i + 1);
      const agg = await Payment.aggregate([{ $match: { paid_at: { $gte: from, $lt: to }, method: { $ne: 'free' } } }, { $group: { _id: null, total: { $sum: '$amount' }, n: { $sum: 1 } } }]);
      months.push({ month: from.toISOString().slice(0, 7), total: agg[0]?.total || 0, payments: agg[0]?.n || 0 });
    }
    const recent = await Payment.find({}).sort({ paid_at: -1 }).limit(50).populate('recorded_by', 'name').lean();
    const soon = (r) => r.sub.paid_until && new Date(r.sub.paid_until).getTime() - now <= 7 * 86400000;
    return res.json({
      success: true,
      data: {
        counts: {
          trackers: rows.length,
          online: rows.filter((r) => r.online).length,
          paying: rows.filter((r) => r.sub.active).length,
          expiring_7d: rows.filter((r) => r.sub.active && soon(r)).length,
          expired: rows.filter((r) => r.sub.status === 'expired' || r.sub.status === 'none').length,
        },
        months,
        expiring: rows.filter((r) => r.sub.active && soon(r)).sort((a, b) => new Date(a.sub.paid_until) - new Date(b.sub.paid_until)),
        expired: rows.filter((r) => !r.sub.active).sort((a, b) => new Date(b.sub.paid_until || 0) - new Date(a.sub.paid_until || 0)),
        recent,
      },
    });
  } catch (e) { return fail(res, e, 'reports'); }
});

module.exports = router;
