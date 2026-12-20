/**
 * Dan & Dor Tracker alerts (Phase 4).
 *
 *   power_cut     the board says its vehicle power dropped (or sent "e":"power")
 *   offline       no report for TRACKER_OFFLINE_MINUTES (checked every 5 min)
 *   guard         Guard is on and the vehicle moved more than 150 m
 *   left_area     the vehicle left its safe area
 *   overspeed     faster than the owner's limit (at most once per 30 min)
 *   power_back / back_online / entered_area are logged, never texted.
 *
 * Each problem is told once (until it clears). SMS goes to the owner while
 * their subscription is active, within a daily limit per tracker; power cuts
 * and Guard alerts can also go to the company number.
 */
const logger = require('../utils/logger');
const S = require('./service');

const GUARD_METRES = 150;
const OVERSPEED_GAP_MS = 30 * 60 * 1000;
const TEXTED = { power_cut: 'power', offline: 'offline', guard: 'guard', left_area: 'area', overspeed: 'overspeed' };
const COMPANY_COPY = ['power_cut', 'guard'];

const nameOf = (t) => t.label || t.vehicle?.plate || `tracker ${t.tracker_id}`;
const hhmm = (d) => new Date(d).toISOString().slice(11, 16); // Ghana is on UTC
const km = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

/** Is the owner's subscription running (with the grace days)? */
function subActive(t, settings, now = Date.now()) {
  if (!t.paid_until) return false;
  return new Date(t.paid_until).getTime() + (settings?.grace_days ?? 3) * 86400000 >= now;
}

/**
 * What a report means. Pure (no database): returns
 *   { alerts: [{ type, message, lat, lng, sms }], set: { field: value } }
 * `set` is the alert memory to save on the tracker.
 */
function evaluate(t, { points = [], health = {}, flag = null, settings = {}, now = Date.now() }) {
  const alerts = [];
  const set = {};
  const prefs = t.alerts || {};
  const state = t.alert_state || {};
  const name = nameOf(t);
  const newest = points[points.length - 1];
  const pos = newest || (t.last?.lat != null ? { lat: t.last.lat, lng: t.last.lng } : {});
  const at = { lat: pos.lat ?? null, lng: pos.lng ?? null };

  if (state.offline_sent) {
    set['alert_state.offline_sent'] = false;
    alerts.push({ type: 'back_online', message: `${name} is reporting again.`, ...at, sms: false });
  }

  const lowV = settings.power_low_v ?? 9;
  const isLow = flag === 'power' || (health.ext_v != null && health.ext_v < lowV);
  if (isLow && !state.power_low) {
    set['alert_state.power_low'] = true;
    alerts.push({
      type: 'power_cut',
      message: `Power to the tracker on ${name} was cut at ${hhmm(now)}${health.ext_v != null ? ` (battery ${health.ext_v} V)` : ''}.`,
      ...at, sms: prefs.power !== false,
    });
  } else if (!isLow && state.power_low && health.ext_v != null && health.ext_v >= lowV + 1) {
    set['alert_state.power_low'] = false;
    alerts.push({ type: 'power_back', message: `Power to the tracker on ${name} is back (${health.ext_v} V).`, ...at, sms: false });
  }

  if (prefs.overspeed) {
    const limit = prefs.speed_limit || 80;
    const fast = points.filter((p) => p.spd != null && p.spd > limit).sort((a, b) => b.spd - a.spd)[0];
    const lastAt = state.last?.overspeed ? new Date(state.last.overspeed).getTime() : 0;
    if (fast && now - lastAt >= OVERSPEED_GAP_MS) {
      alerts.push({ type: 'overspeed', message: `${name} was going ${Math.round(fast.spd)} km/h at ${hhmm(fast.t)} (your limit is ${limit}).`, lat: fast.lat, lng: fast.lng, sms: true });
    }
  }

  const g = t.guard || {};
  if (g.on && !g.tripped_at && g.lat != null) {
    const far = points.find((p) => S.metres(g, p) > GUARD_METRES && (p.hdop == null || p.hdop < 5));
    if (far) {
      set['guard.tripped_at'] = new Date(now);
      alerts.push({
        type: 'guard',
        message: `${name} is moving! Guard is on and it is now ${km(S.metres(g, far))} from where it was parked (${hhmm(far.t)}).`,
        lat: far.lat, lng: far.lng, sms: prefs.guard !== false,
      });
    }
  }

  const a = t.area || {};
  if (a.on && a.lat != null) {
    let outside = !!a.outside;
    for (const p of points) {
      if (p.hdop != null && p.hdop >= 5) continue;
      const d = S.metres(a, p);
      if (!outside && d > a.radius_m) {
        outside = true;
        alerts.push({ type: 'left_area', message: `${name} left its safe area at ${hhmm(p.t)} (${km(d - a.radius_m)} outside).`, lat: p.lat, lng: p.lng, sms: prefs.area !== false });
      } else if (outside && d <= a.radius_m * 0.9) { // a little inside, so the edge doesn't flicker
        outside = false;
        alerts.push({ type: 'entered_area', message: `${name} is back in its safe area (${hhmm(p.t)}).`, lat: p.lat, lng: p.lng, sms: false });
      }
    }
    if (outside !== !!a.outside) set['area.outside'] = outside;
  }

  return { alerts, set };
}

/** Save the alerts, text the owner (and the company for serious ones). */
async function deliver(t, alerts, settings, now = Date.now()) {
  if (!alerts.length) return [];
  const { Tracker, Alert } = require('./models');
  const { sendSMS } = require('../utils/sms');
  const active = subActive(t, settings, now);
  const phone = S.openPhone(t.owner?.phone);
  const day = new Date(now).toISOString().slice(0, 10);
  let count = t.alert_state?.sms_day === day ? (t.alert_state?.sms_count || 0) : 0;
  const host = String(require('../utils/androidAgent').config.BACKEND_URL || 'dandorsolar.site').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const saved = [];
  const set = {};

  for (const a of alerts) {
    let smsSent = false;
    let note = '';
    if (a.sms) {
      const pref = TEXTED[a.type];
      if (t.alerts?.sms === false) note = 'SMS alerts are off';
      else if (pref && t.alerts?.[pref] === false) note = 'This alert is off';
      else if (!active) note = 'Subscription ended';
      else if (!phone) note = 'No owner phone';
      else if (count >= (settings.sms_per_day ?? 10)) note = 'Daily SMS limit reached';
      else {
        try {
          const r = await sendSMS(phone, `Dan & Dor Tracker: ${a.message} See it: ${host}/track`);
          smsSent = !!(r && r.ok);
          if (smsSent) count += 1;
          else note = 'SMS did not go through';
        } catch (e) {
          note = 'SMS did not go through';
          logger.warn('[tracker] alert SMS failed for %s: %s', t.tracker_id, e.message);
        }
      }
      set[`alert_state.last.${a.type}`] = new Date(now);
    }
    if (active && settings.company_copy !== false && COMPANY_COPY.includes(a.type)) {
      require('../utils/companyAlert')
        .sendCompanyAlert(`Tracker ${t.tracker_id}${t.owner?.name ? ` (${t.owner.name})` : ''}: ${a.message} -Dan & Dor`, { tag: 'tracker' })
        .catch((e) => logger.warn('[tracker] company alert failed: %s', e.message));
    }
    saved.push(await Alert.create({
      tracker: t._id, type: a.type, message: a.message, lat: a.lat, lng: a.lng,
      sms_sent: smsSent, sms_note: a.sms ? note : '', at: new Date(now),
    }));
  }
  set['alert_state.sms_day'] = day;
  set['alert_state.sms_count'] = count;
  await Tracker.updateOne({ _id: t._id }, { $set: set });
  return saved;
}

/** Every 5 minutes: trackers that stopped reporting (told once). */
async function checkOffline(now = Date.now()) {
  const { Tracker, TSettings } = require('./models');
  const { offlineMinutes } = require('./config');
  const settings = await TSettings.get();
  const list = await Tracker.find({
    status: 'active',
    last_seen_at: { $ne: null, $lt: new Date(now - offlineMinutes() * 60000) },
    'alert_state.offline_sent': { $ne: true },
  }).limit(500);
  let n = 0;
  for (const t of list) {
    if (S.isOnline(t, now)) continue; // a slow send interval: not late yet
    const claim = await Tracker.updateOne({ _id: t._id, 'alert_state.offline_sent': { $ne: true } }, { $set: { 'alert_state.offline_sent': true } });
    if (claim.modifiedCount !== 1) continue;
    const where = t.last?.lat != null ? ` Last position: https://maps.google.com/?q=${t.last.lat},${t.last.lng}` : '';
    await deliver(t, [{
      type: 'offline',
      message: `${nameOf(t)} stopped reporting at ${hhmm(t.last_seen_at)}.${where}`,
      lat: t.last?.lat ?? null, lng: t.last?.lng ?? null, sms: true,
    }], settings, now).catch((e) => logger.error('[tracker] offline alert %s: %s', t.tracker_id, e.message));
    n += 1;
  }
  return n;
}

module.exports = { evaluate, deliver, checkOffline, subActive, nameOf, GUARD_METRES };
