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
const { Tracker, Point, Audit, VEHICLE_TYPES } = require('./models');
const S = require('./service');

const router = express.Router();
const isId = (v) => mongoose.isValidObjectId(String(v || ''));
const ADMIN_ROLES = ['superadmin', 'admin'];

router.get('/status', authenticate, (req, res) => res.json({
  success: true, data: { enabled: enabled() && ADMIN_ROLES.includes(req.user.role) },
}));
router.use((req, res, next) => (enabled() ? next() : res.status(404).json({ success: false, message: 'Not found.' })));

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
    for (const [k, v] of Object.entries(S.cleanHealth(req.body || {}))) set[`device.${k}`] = v;
    const newest = points[points.length - 1];
    if (newest && (!t.last?.fix_at || newest.t > t.last.fix_at)) {
      set.last = { fix_at: newest.t, lat: newest.lat, lng: newest.lng, speed_kmh: newest.spd, course: newest.crs, sats: newest.sat, hdop: newest.hdop };
    }
    await Tracker.updateOne({ _id: t._id }, { $set: set, $inc: { reports: 1, points_total: saved } });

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
  if (e instanceof S.TrackerError) return res.status(e.status).json({ success: false, message: e.message });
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
    const trackers = list.map((t) => S.view(t, now));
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
    const points = await Point.find({ tracker: t._id }).sort({ t: -1 }).limit(50).lean();
    return res.json({ success: true, data: { tracker: S.view(t), points } });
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
    await Tracker.deleteOne({ _id: t._id });
    await audit(req, 'tracker_deleted', null, { tracker_id: t.tracker_id, points: removed });
    return res.json({ success: true, message: `${t.tracker_id} deleted (${removed} route points removed).` });
  } catch (e) { return fail(res, e, 'delete'); }
});

module.exports = router;
