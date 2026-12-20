/**
 * Dan & Dor Tracker data. Every collection is new and prefixed tracker_;
 * nothing here touches the phone or SmartLock collections.
 */
const mongoose = require('mongoose');
const { historyDays } = require('./config');

const { Schema } = mongoose;
const ObjectId = Schema.Types.ObjectId;
const opts = (collection) => ({ collection, timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

const VEHICLE_TYPES = ['motorbike', 'tricycle', 'car', 'bus', 'truck', 'other'];

const TrackerSchema = new Schema({
  tracker_id: { type: String, required: true, unique: true, trim: true, uppercase: true }, // DDT0001
  label: { type: String, trim: true, maxlength: 80, default: '' },
  vehicle: {
    type: { type: String, enum: VEHICLE_TYPES, default: 'motorbike' },
    plate: { type: String, trim: true, uppercase: true, maxlength: 20, default: '' },
    model: { type: String, trim: true, maxlength: 60, default: '' },
    color: { type: String, trim: true, maxlength: 30, default: '' },
  },
  // The customer who bought it (their own login comes in a later phase).
  owner: {
    name: { type: String, trim: true, maxlength: 100, default: '' },
    phone: { type: String, trim: true, maxlength: 20, default: '' },
  },
  notes: { type: String, trim: true, maxlength: 500, default: '' },
  status: { type: String, enum: ['active', 'disabled'], default: 'active' },

  // Device key: only its SHA-256 is stored; the key itself is shown once.
  key_hash: { type: String, required: true, select: false },
  key_hint: { type: String, default: '' }, // last 4 characters, to tell keys apart
  key_set_at: { type: Date, default: Date.now },

  // How the board should behave (sent back on every report).
  send_every_s: { type: Number, default: 60, min: 15, max: 3600 },
  sample_every_s: { type: Number, default: 10, min: 2, max: 600 },

  // Latest position and device health.
  last: {
    fix_at: { type: Date, default: null },
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
    speed_kmh: { type: Number, default: null },
    course: { type: Number, default: null },
    sats: { type: Number, default: null },
    hdop: { type: Number, default: null },
  },
  last_seen_at: { type: Date, default: null, index: true }, // any accepted report
  device: {
    fw: { type: String, default: '' },
    signal: { type: Number, default: null }, // SIM800L CSQ 0-31 (99 = unknown)
    module_v: { type: Number, default: null }, // SIM800L supply volts
    ext_v: { type: Number, default: null }, // vehicle battery volts (if wired)
    gps_sats: { type: Number, default: null }, // satellites in view now (even with no fix)
    uptime_s: { type: Number, default: null },
    queued: { type: Number, default: null }, // points waiting on the board
  },
  reports: { type: Number, default: 0 },
  points_total: { type: Number, default: 0 },
  // Last refused report (wrong key, disabled …) for fault-finding.
  last_refused: {
    at: { type: Date, default: null },
    reason: { type: String, default: '' },
  },
  created_by: { type: ObjectId, ref: 'User', default: null },
}, opts('tracker_devices'));

const PointSchema = new Schema({
  tracker: { type: ObjectId, ref: 'Tracker', required: true },
  t: { type: Date, required: true }, // GPS time of the fix
  lat: { type: Number, required: true },
  lng: { type: Number, required: true },
  spd: { type: Number, default: null }, // km/h
  crs: { type: Number, default: null },
  sat: { type: Number, default: null },
  hdop: { type: Number, default: null },
  received_at: { type: Date, default: Date.now },
}, { collection: 'tracker_points', versionKey: false });
PointSchema.index({ tracker: 1, t: 1 }, { unique: true });
// Old points delete themselves.
PointSchema.index({ received_at: 1 }, { expireAfterSeconds: historyDays() * 86400 });

const AuditSchema = new Schema({
  user_id: { type: ObjectId, ref: 'User', default: null },
  action: { type: String, required: true },
  tracker: { type: ObjectId, ref: 'Tracker', default: null },
  details: { type: Schema.Types.Mixed, default: {} },
  ip: { type: String, default: null },
}, opts('tracker_audit'));

const Tracker = mongoose.models.Tracker || mongoose.model('Tracker', TrackerSchema);
const Point = mongoose.models.TrackerPoint || mongoose.model('TrackerPoint', PointSchema);
const Audit = mongoose.models.TrackerAudit || mongoose.model('TrackerAudit', AuditSchema);

module.exports = { Tracker, Point, Audit, VEHICLE_TYPES };
