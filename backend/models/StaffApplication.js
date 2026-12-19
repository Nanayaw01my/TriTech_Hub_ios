/**
 * Someone asking to join as a DSR / staff member through the public
 * dandorsolar.site/join link. Nothing is created in the system until an admin
 * approves; approval turns this into a staff account (User, role 'staff').
 *
 * The phone number and Ghana Card number are stored encrypted, like on User.
 * The password the applicant chose is kept only as a bcrypt hash.
 */
const mongoose = require('mongoose');
const { encrypt, decrypt, isEncrypted } = require('../utils/encryption');

const StaffApplicationSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 120 },
    phone: { type: String, required: true, trim: true },
    branch: { type: String, trim: true, maxlength: 60, default: null },
    ghana_card_id: { type: String, required: true, trim: true },
    // Keyed fingerprint of the card number (utils/idChecks cardHash), so a
    // second application with the same card can be spotted.
    card_hash: { type: String, default: null, index: true },
    note: { type: String, trim: true, maxlength: 500, default: '' },
    password_hash: { type: String, required: true, select: false },
    ghana_card_front: { type: String, required: true },
    ghana_card_back: { type: String, required: true },
    photo: { type: String, required: true },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
    reject_reason: { type: String, trim: true, maxlength: 300, default: '' },
    reviewed_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewed_at: { type: Date, default: null },
    user_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    ip_address: { type: String, default: null },
  },
  { timestamps: true }
);

StaffApplicationSchema.index({ email: 1, status: 1 });

StaffApplicationSchema.pre('save', function (next) {
  if (this.isModified('phone') && this.phone && !isEncrypted(this.phone)) this.phone = encrypt(this.phone);
  if (this.isModified('ghana_card_id') && this.ghana_card_id && !isEncrypted(this.ghana_card_id)) {
    this.ghana_card_id = encrypt(this.ghana_card_id);
  }
  next();
});

/** Plain copy with the phone and card number readable. */
StaffApplicationSchema.methods.toPlain = function () {
  const o = this.toObject();
  delete o.password_hash;
  if (o.phone && isEncrypted(o.phone)) o.phone = decrypt(o.phone);
  if (o.ghana_card_id && isEncrypted(o.ghana_card_id)) o.ghana_card_id = decrypt(o.ghana_card_id);
  return o;
};

module.exports = mongoose.model('StaffApplication', StaffApplicationSchema);
