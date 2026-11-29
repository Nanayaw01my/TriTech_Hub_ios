const mongoose = require('mongoose');

/** Money received for a product sale. */
const ProductPaymentSchema = new mongoose.Schema({
  sale_id: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductSale', required: true },
  amount: { type: Number, required: true, min: 0.01 },
  method: { type: String, enum: ['paystack', 'cash', 'momo', 'bank'], required: true },
  kind: { type: String, enum: ['full', 'deposit', 'installment'], required: true },
  reference: { type: String, trim: true, default: undefined }, // Paystack reference (unique)
  by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  note: { type: String, trim: true, default: null, maxlength: 200 },
  voided: { type: Boolean, default: false },
  void_reason: { type: String, default: null },
  at: { type: Date, default: Date.now },
});
ProductPaymentSchema.index({ reference: 1 }, { unique: true, sparse: true });
ProductPaymentSchema.index({ sale_id: 1, at: 1 });
ProductPaymentSchema.index({ at: -1 });

module.exports = mongoose.model('ProductPayment', ProductPaymentSchema);
