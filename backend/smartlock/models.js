/**
 * SmartLock data. Every collection is new and prefixed smartlock_; nothing
 * here touches the phone-locking collections. Users are read from the
 * existing users collection (who did what), never changed.
 */
const mongoose = require('mongoose');

const { Schema } = mongoose;
const ObjectId = Schema.Types.ObjectId;
const opts = (collection) => ({ collection, timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

const PRODUCT_TYPES = ['power_station', 'battery', 'hybrid_inverter', 'solar_home_system', 'other'];
const METHODS = ['cash', 'mtn_momo', 'telecel_cash', 'at_money', 'bank'];

const CustomerSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  phone: { type: String, required: true, trim: true, maxlength: 20 },
  alt_phone: { type: String, trim: true, default: null, maxlength: 20 },
  location: { type: String, trim: true, default: null, maxlength: 200 },
  ghana_card: { type: String, trim: true, default: null, maxlength: 20 },
  notes: { type: String, trim: true, default: null, maxlength: 1000 },
  created_by: { type: ObjectId, ref: 'User', default: null },
}, opts('smartlock_customers'));
CustomerSchema.index({ name: 1 });
CustomerSchema.index({ phone: 1 });
CustomerSchema.index({ created_by: 1 });

const DeviceSchema = new Schema({
  serial: { type: String, required: true, trim: true },
  customer_id: { type: ObjectId, ref: 'SmartlockCustomer', required: true },
  product_type: { type: String, enum: PRODUCT_TYPES, default: 'other' },
  brand: { type: String, trim: true, default: null, maxlength: 60 },
  model: { type: String, trim: true, default: null, maxlength: 60 },
  maker_serial: { type: String, trim: true, default: null, maxlength: 60 },
  // The 16-byte secret key, encrypted (see keys.js). Never sent to the
  // browser except on the provisioning screen.
  secret_key_encrypted: { type: String, required: true, select: false },
  code_counter: { type: Number, default: 0, min: 0 },
  // The office's estimate of what the device shows (codes can't be seen being entered).
  paid_until: { type: Date, default: null },
  paid_off: { type: Boolean, default: false },
  // Highest counter the customer confirmed worked (for the "unused codes" warning).
  confirmed_counter: { type: Number, default: 0 },
  install_date: { type: Date, default: null },
  installer_id: { type: ObjectId, ref: 'User', default: null },
  created_by: { type: ObjectId, ref: 'User', default: null },
}, opts('smartlock_devices'));
DeviceSchema.index({ serial: 1 }, { unique: true });
DeviceSchema.index({ customer_id: 1 });
DeviceSchema.index({ paid_until: 1 });
DeviceSchema.index({ created_by: 1 });

const PlanSchema = new Schema({
  device_id: { type: ObjectId, ref: 'SmartlockDevice', required: true },
  total_price: { type: Number, required: true, min: 0 },
  deposit: { type: Number, default: 0, min: 0 },
  installment_amount: { type: Number, required: true, min: 0.01 },
  period_days: { type: Number, required: true, min: 1, max: 365 },
  installments: { type: Number, required: true, min: 1, max: 1000 },
}, opts('smartlock_plans'));
PlanSchema.index({ device_id: 1 }, { unique: true });

const PaymentSchema = new Schema({
  device_id: { type: ObjectId, ref: 'SmartlockDevice', required: true },
  customer_id: { type: ObjectId, ref: 'SmartlockCustomer', default: null },
  amount: { type: Number, required: true, min: 0.01 },
  method: { type: String, enum: METHODS, required: true },
  reference: { type: String, trim: true, default: null, maxlength: 80 },
  paid_at: { type: Date, required: true },
  received_by: { type: ObjectId, ref: 'User', default: null },
  notes: { type: String, trim: true, default: null, maxlength: 300 },
  is_deposit: { type: Boolean, default: false },
}, opts('smartlock_payments'));
PaymentSchema.index({ device_id: 1, paid_at: -1 });
PaymentSchema.index({ paid_at: -1 });
PaymentSchema.index({ received_by: 1, paid_at: -1 });

const CodeSchema = new Schema({
  device_id: { type: ObjectId, ref: 'SmartlockDevice', required: true },
  payment_id: { type: ObjectId, ref: 'SmartlockPayment', default: null },
  counter: { type: Number, required: true, min: 1 },
  type: { type: String, enum: ['D', 'M', 'L', 'F'], required: true },
  value: { type: Number, required: true, min: 0 },
  code: { type: String, required: true, match: /^\d{9}$/ },
  reason: { type: String, trim: true, default: null, maxlength: 200 },
  // The office's paid-until estimate right after this code.
  paid_until_after: { type: Date, default: null },
  created_by: { type: ObjectId, ref: 'User', default: null },
  voided: { type: Boolean, default: false },
  void_reason: { type: String, trim: true, default: null, maxlength: 200 },
  voided_by: { type: ObjectId, ref: 'User', default: null },
  confirmed_at: { type: Date, default: null },
}, opts('smartlock_codes'));
CodeSchema.index({ device_id: 1, counter: 1 }, { unique: true });
CodeSchema.index({ created_at: -1 });

const AuditSchema = new Schema({
  user_id: { type: ObjectId, ref: 'User', default: null },
  action: { type: String, required: true },
  entity: { type: String, default: null },
  entity_id: { type: String, default: null },
  details: { type: Schema.Types.Mixed, default: {} },
  ip: { type: String, default: null },
}, { collection: 'smartlock_audit_log', timestamps: { createdAt: 'created_at', updatedAt: false } });
AuditSchema.index({ created_at: -1 });

// Existing users given SmartLock technician work (test codes, provisioning).
const MemberSchema = new Schema({
  user_id: { type: ObjectId, ref: 'User', required: true },
  technician: { type: Boolean, default: false },
  set_by: { type: ObjectId, ref: 'User', default: null },
}, opts('smartlock_members'));
MemberSchema.index({ user_id: 1 }, { unique: true });

// Counters (device serials) and applied migrations.
const MetaSchema = new Schema({
  _id: { type: String },
  seq: { type: Number, default: 0 },
  applied: { type: [String], default: [] },
}, { collection: 'smartlock_meta', versionKey: false });

const model = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);

module.exports = {
  PRODUCT_TYPES,
  METHODS,
  Customer: model('SmartlockCustomer', CustomerSchema),
  Device: model('SmartlockDevice', DeviceSchema),
  Plan: model('SmartlockPlan', PlanSchema),
  Payment: model('SmartlockPayment', PaymentSchema),
  Code: model('SmartlockCode', CodeSchema),
  Audit: model('SmartlockAudit', AuditSchema),
  Member: model('SmartlockMember', MemberSchema),
  Meta: model('SmartlockMeta', MetaSchema),
};
