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
  // The customer who bought it. They log in at /track with Tracker ID + PIN.
  owner: {
    name: { type: String, trim: true, maxlength: 100, default: '' },
    phone: { type: String, trim: true, maxlength: 20, default: '' }, // encrypted
    pin_hash: { type: String, default: null, select: false },
    pin_v: { type: Number, default: 0 }, // bumps on every new PIN: older logins stop working
    pin_set_at: { type: Date, default: null },
    pin_fails: { type: Number, default: 0 },
    pin_locked_until: { type: Date, default: null },
    pin_sms_at: { type: [Date], default: [] }, // "forgot PIN" texts (rate limit)
  },

  // Subscription: the customer can see the tracker while paid_until (+ grace) is ahead.
  paid_until: { type: Date, default: null, index: true },
  reminders: { type: Schema.Types.Mixed, default: {} }, // which expiry reminders were sent

  // Alerts the owner gets by SMS.
  alerts: {
    sms: { type: Boolean, default: true },
    power: { type: Boolean, default: true },
    offline: { type: Boolean, default: true },
    guard: { type: Boolean, default: true },
    area: { type: Boolean, default: true },
    overspeed: { type: Boolean, default: false },
    speed_limit: { type: Number, default: 80, min: 20, max: 250 },
  },
  // Guard: "my bike is parked; tell me if it moves".
  guard: {
    on: { type: Boolean, default: false },
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
    set_at: { type: Date, default: null },
    tripped_at: { type: Date, default: null },
  },
  // Safe area: tell me when it leaves this circle.
  area: {
    on: { type: Boolean, default: false },
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
    radius_m: { type: Number, default: 1000, min: 100, max: 100000 },
    outside: { type: Boolean, default: false },
  },
  // Alert memory (so each problem is told once, not on every report).
  alert_state: {
    power_low: { type: Boolean, default: false },
    offline_sent: { type: Boolean, default: false },
    last: { type: Schema.Types.Mixed, default: {} }, // { type: Date } last SMS per alert type
    sms_day: { type: String, default: '' },
    sms_count: { type: Number, default: 0 },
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

const ALERT_TYPES = ['power_cut', 'power_back', 'offline', 'back_online', 'guard', 'left_area', 'entered_area', 'overspeed'];
const AlertSchema = new Schema({
  tracker: { type: ObjectId, ref: 'Tracker', required: true, index: true },
  type: { type: String, enum: ALERT_TYPES, required: true },
  message: { type: String, required: true },
  lat: { type: Number, default: null },
  lng: { type: Number, default: null },
  sms_sent: { type: Boolean, default: false },
  sms_note: { type: String, default: '' }, // why no SMS (off, no phone, daily limit…)
  at: { type: Date, default: Date.now, index: true },
}, { collection: 'tracker_alerts', versionKey: false });
AlertSchema.index({ at: 1 }, { expireAfterSeconds: 365 * 86400 });

const METHODS = ['paystack', 'cash', 'mtn_momo', 'telecel_cash', 'at_money', 'bank', 'free'];
const PaymentSchema = new Schema({
  tracker: { type: ObjectId, ref: 'Tracker', required: true, index: true },
  tracker_id: { type: String, required: true },
  reference: { type: String, required: true, unique: true },
  amount: { type: Number, required: true, min: 0 },
  months: { type: Number, required: true, min: 0, max: 60 },
  method: { type: String, enum: METHODS, required: true },
  plan_label: { type: String, default: '' },
  paid_until_before: { type: Date, default: null },
  paid_until_after: { type: Date, default: null },
  note: { type: String, default: '', maxlength: 200 },
  recorded_by: { type: ObjectId, ref: 'User', default: null },
  paid_at: { type: Date, default: Date.now, index: true },
}, { collection: 'tracker_payments', versionKey: false });

// One settings document for the module.
const SettingsSchema = new Schema({
  _id: { type: String, default: 'tracker' },
  plans: {
    type: [{
      months: { type: Number, required: true, min: 1, max: 60 },
      price: { type: Number, required: true, min: 0 },
      label: { type: String, default: '' },
    }],
    default: [{ months: 1, price: 30, label: '1 month' }, { months: 3, price: 80, label: '3 months' }, { months: 12, price: 300, label: '1 year' }],
  },
  free_months_new: { type: Number, default: 1, min: 0, max: 24 }, // included with a new tracker
  grace_days: { type: Number, default: 3, min: 0, max: 30 },
  power_low_v: { type: Number, default: 9, min: 3, max: 30 },
  sms_per_day: { type: Number, default: 10, min: 0, max: 100 }, // per tracker
  company_copy: { type: Boolean, default: true }, // power cut and guard alerts also to the company number
}, { collection: 'tracker_settings', versionKey: false, _id: false });
SettingsSchema.statics.get = async function get() {
  return (await this.findById('tracker')) || this.create({ _id: 'tracker' });
};

const Tracker = mongoose.models.Tracker || mongoose.model('Tracker', TrackerSchema);
const Point = mongoose.models.TrackerPoint || mongoose.model('TrackerPoint', PointSchema);
const Audit = mongoose.models.TrackerAudit || mongoose.model('TrackerAudit', AuditSchema);
const Alert = mongoose.models.TrackerAlert || mongoose.model('TrackerAlert', AlertSchema);
const Payment = mongoose.models.TrackerPayment || mongoose.model('TrackerPayment', PaymentSchema);
const TSettings = mongoose.models.TrackerSettings || mongoose.model('TrackerSettings', SettingsSchema);

module.exports = { Tracker, Point, Audit, Alert, Payment, TSettings, VEHICLE_TYPES, ALERT_TYPES, METHODS };
