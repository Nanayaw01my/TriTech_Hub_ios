/**
 * Dan & Dor Tracker: device keys, reading a board's report, saving points.
 *
 * A board reports with
 *   POST /api/tracker/device/report
 *   X-Tracker-Id: DDT0001
 *   Authorization: Bearer <device key>
 *   { "v":"1.0", "q":18, "b":4.02, "x":12.6, "s":9, "u":3600, "n":0,
 *     "p":[[t, lat, lng, speed_kmh, course, sats, hdop], …] }
 * t is the GPS time in Unix seconds (UTC). Short names keep SIM data small.
 * The answer tells the board how often to sample and send:
 *   { "ok":1, "n":<points saved>, "se":60, "ss":10, "ts":<server time> }
 */
const crypto = require('crypto');
const { encrypt, decrypt, isEncrypted } = require('../utils/encryption');
const { offlineMinutes } = require('./config');

const MAX_POINTS = 300; // per report
const MAX_PAST_MS = 14 * 24 * 3600 * 1000; // board can hold points this long
const MAX_FUTURE_MS = 5 * 60 * 1000;

class TrackerError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ── Keys ────────────────────────────────────────────────────────────────────
const newKey = () => `ddt_${crypto.randomBytes(24).toString('base64url')}`;
const hashKey = (k) => crypto.createHash('sha256').update(String(k || '')).digest('hex');
function keyMatches(key, hash) {
  if (!key || !hash) return false;
  const a = Buffer.from(hashKey(key), 'hex');
  const b = Buffer.from(String(hash), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ── Owner phone (stored encrypted, like customer phones) ────────────────────
const lockPhone = (p) => (p && !isEncrypted(p) ? encrypt(p) : p || '');
const openPhone = (p) => (p && isEncrypted(p) ? decrypt(p) : p || '');

// ── Geometry ────────────────────────────────────────────────────────────────
function metres(a, b) {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const n = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const round = (v, d) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);

/**
 * Check and tidy the points in a report.
 * Returns { points: [{t, lat, lng, spd, crs, sat, hdop}], skipped }.
 * Bad positions (0,0 / out of range / odd times) are skipped; repeated
 * times are dropped; a point within 5 m and 60 s of the one before it adds
 * nothing to the route and is dropped too.
 */
function cleanPoints(raw, { now = Date.now(), prev = null } = {}) {
  const list = Array.isArray(raw) ? raw.slice(0, MAX_POINTS) : [];
  let skipped = Array.isArray(raw) ? Math.max(0, raw.length - MAX_POINTS) : 0;
  const ok = [];
  for (const r of list) {
    if (!Array.isArray(r)) { skipped += 1; continue; }
    const [t, lat, lng, spd, crs, sat, hdop] = r.map(n);
    const ms = t !== null ? t * 1000 : NaN;
    const valid = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
      && !(Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001)
      && Number.isFinite(ms) && ms > now - MAX_PAST_MS && ms < now + MAX_FUTURE_MS;
    if (!valid) { skipped += 1; continue; }
    ok.push({
      t: new Date(Math.round(ms)),
      lat: round(lat, 6),
      lng: round(lng, 6),
      spd: spd !== null && spd >= 0 && spd < 400 ? round(spd, 1) : null,
      crs: crs !== null && crs >= 0 && crs <= 360 ? Math.round(crs) : null,
      sat: sat !== null && sat >= 0 && sat < 100 ? Math.round(sat) : null,
      hdop: hdop !== null && hdop >= 0 && hdop < 100 ? round(hdop, 1) : null,
    });
  }
  ok.sort((a, b) => a.t - b.t);
  const out = [];
  let last = prev && prev.lat !== null && prev.lng !== null && prev.t ? prev : null;
  for (const p of ok) {
    if (out.length && +out[out.length - 1].t === +p.t) { skipped += 1; continue; }
    if (last && +p.t <= +last.t) { skipped += 1; continue; } // already have it
    if (last && metres(last, p) < 5 && +p.t - +last.t < 60000) { skipped += 1; continue; }
    out.push(p);
    last = p;
  }
  return { points: out, skipped };
}

/** Device health numbers from a report (only the ones sent). */
function cleanHealth(body = {}) {
  const h = {};
  if (typeof body.v === 'string') h.fw = body.v.slice(0, 20);
  const q = n(body.q); if (q !== null && q >= 0 && q <= 99) h.signal = Math.round(q);
  let b = n(body.b); if (b !== null) { if (b > 100) b /= 1000; if (b >= 0 && b < 10) h.module_v = round(b, 2); }
  const x = n(body.x); if (x !== null && x >= 0 && x < 100) h.ext_v = round(x, 2);
  const s = n(body.s); if (s !== null && s >= 0 && s < 100) h.gps_sats = Math.round(s);
  const u = n(body.u); if (u !== null && u >= 0) h.uptime_s = Math.round(u);
  const q2 = n(body.n); if (q2 !== null && q2 >= 0) h.queued = Math.round(q2);
  return h;
}

/** Is it reporting? Offline after the set minutes, or 3 missed sends if longer. */
function isOnline(t, now = Date.now()) {
  if (!t?.last_seen_at) return false;
  const limit = Math.max(offlineMinutes() * 60, (t.send_every_s || 60) * 3) * 1000;
  return now - new Date(t.last_seen_at).getTime() <= limit;
}

/** What the admin pages show for a tracker. */
function view(t, now = Date.now()) {
  const o = typeof t.toObject === 'function' ? t.toObject() : { ...t };
  delete o.key_hash;
  o.owner = { ...(o.owner || {}), phone: openPhone(o.owner?.phone) };
  o.online = isOnline(o, now);
  return o;
}

/** Next free Tracker ID: DDT0001, DDT0002 … */
async function nextTrackerId(Tracker) {
  const last = await Tracker.find({ tracker_id: /^DDT\d+$/ }).select('tracker_id').lean();
  const max = last.reduce((m, x) => Math.max(m, parseInt(x.tracker_id.slice(3), 10) || 0), 0);
  return `DDT${String(max + 1).padStart(4, '0')}`;
}

/** The settings file the board's code needs (shown when a key is made). */
function configFile({ trackerId, key, host, sendEvery = 60, sampleEvery = 10 }) {
  const h = String(host || 'dandorsolar.site').replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  return [
    '// Dan & Dor Tracker settings. Save as config.h next to dandor-tracker.ino.',
    '// Keep this file private: anyone with the key can send positions as this tracker.',
    `#define TRACKER_ID   "${trackerId}"`,
    `#define DEVICE_KEY   "${key}"`,
    `#define SERVER_HOST  "${h}"`,
    '#define SERVER_PORT  443',
    '',
    '// Mobile data settings for the SIM card. MTN Ghana: "internet".',
    '// Telecel: "browse". AT: "internet". Ask your network if data does not connect.',
    '#define APN          "internet"',
    '#define APN_USER     ""',
    '#define APN_PASS     ""',
    '',
    '// Starting values; the server can change them later.',
    `#define SEND_EVERY_S    ${sendEvery}`,
    `#define SAMPLE_EVERY_S  ${sampleEvery}`,
    '',
  ].join('\n');
}

module.exports = {
  TrackerError, newKey, hashKey, keyMatches, lockPhone, openPhone, metres,
  cleanPoints, cleanHealth, isOnline, view, nextTrackerId, configFile, MAX_POINTS,
};
