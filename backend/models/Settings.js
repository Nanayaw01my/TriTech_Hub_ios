const mongoose = require('mongoose');

const SettingsSchema = new mongoose.Schema(
  {
    business_name: { type: String, trim: true, default: 'Dan & Dor Solar Company Limited' },
    contact_email: { type: String, trim: true, lowercase: true, default: 'support@dandorsolar.site' },
    contact_phone: { type: String, trim: true, default: '' },
    contact_address: { type: String, trim: true, default: '' },
    whatsapp_number: { type: String, trim: true, default: '' },
    lock_grace_period_hours: { type: Number, default: 48 },
    // Late fee (GHS) added for each extra day a locked/overdue payment stays
    // unpaid after the due day. 0 = no late fees.
    late_fee_per_day: { type: Number, default: 10, min: 0 },
    // SMS credit warning: text the company when Arkesel credit falls below this.
    sms_low_balance: { type: Number, default: 200, min: 0 },
    // Texts to the company when a sold/staff phone stops checking in ("has not
    // checked in for over 24h") and when it comes back ("is back online").
    // Off = paused: the phones are still watched, only the texts stop.
    silent_phone_alerts: { type: Boolean, default: false },
    // Plan terms applied to existing plans: 1 = 17 weekly / 120 daily (normal);
    // 2 = the 15/119 rule ran (now on hold); 3 = switched back to 17/120.
    plan_terms_version: { type: Number, default: 1 },
    sms_balance: {
      value: { type: Number, default: null },
      at: { type: Date, default: null },
      alerted_at: { type: Date, default: null },
    },
    installment_frequencies: { type: [String], default: ['daily', 'weekly', 'monthly'] },
    currency: { type: String, trim: true, default: 'GHS' },
    maintenance_mode: { type: Boolean, default: false },
    // Company logo uploaded in Settings (shown on login, header, etc.).
    // null = use the built-in /logo.png.
    logo_url: { type: String, default: null },
    // Names of one-off data migrations already applied (so they never re-run).
    applied_migrations: { type: [String], default: [] },
    // Reusable token embedded in the "Stock Enrollment" QR. Scanning it on any
    // factory-reset phone enrols that phone into the unassigned stock pool.
    stock_enrollment_token: { type: String, default: null },
    // Business dashboard: phones the company aims to sell each month (null = not set).
    monthly_sales_target: { type: Number, default: null, min: 0 },
    // The public "Join as a DSR" link (dandorsolar.site/join) takes applications.
    staff_applications_open: { type: Boolean, default: true },
    // Products: the most a DSR may take off a sale, as a % of the price (0 = no discounts).
    product_discount_max_pct: { type: Number, default: 10, min: 0, max: 100 },
    // Where the monthly CEO report is emailed on the 1st (null = ADMIN_EMAIL).
    ceo_report_email: { type: String, trim: true, lowercase: true, default: null },
    // Staff phones: only allowed apps work (others hidden, no new installs).
    staff_apps: {
      restrict: { type: Boolean, default: true },
      allow: {
        phone: { type: Boolean, default: true },
        messages: { type: Boolean, default: true },
        camera: { type: Boolean, default: true },
        settings: { type: Boolean, default: true },
        whatsapp: { type: Boolean, default: false },
        browser: { type: Boolean, default: false },
      },
      // Extra apps by package name (e.g. com.mtn.momo).
      extra: [{ type: String, trim: true }],
    },
    // Shop management system sync (Field Dispatch -> DSR product stock): last run.
    shop_sync: { type: mongoose.Schema.Types.Mixed, default: null },
    // Same idea for company phones used by staff ("Staff phone" QR / .bat).
    staff_enrollment_token: { type: String, default: null },
    // Factory Reset Protection: company Google accounts. After a recovery-mode
    // reset, an enrolled phone can only be set up again by signing in with one
    // of these. google_id is the account's numeric Google ID (what Android needs).
    frp_accounts: {
      type: [{
        google_id: { type: String, required: true, trim: true },
        email: { type: String, trim: true, lowercase: true, default: '' },
        added_at: { type: Date, default: Date.now },
      }],
      default: [],
    },
  },
  { timestamps: true }
);

SettingsSchema.statics.getSingleton = async function () {
  let doc = await this.findOne();
  if (!doc) doc = await this.create({});
  return doc;
};

module.exports = mongoose.model('Settings', SettingsSchema);
