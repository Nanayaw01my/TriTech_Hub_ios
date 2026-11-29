const mongoose = require('mongoose');

/**
 * A product sold by a DSR: paid in full, or on installments (deposit, then
 * weekly/daily payments). No phone lock. Has its own Pay link (/ps/<token>).
 */
const ProductSaleSchema = new mongoose.Schema(
  {
    sale_no: { type: String, unique: true },
    product_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    product_name: { type: String, required: true },
    qty: { type: Number, required: true, min: 1 },
    mode: { type: String, enum: ['full', 'installment'], required: true },
    total: { type: Number, required: true, min: 0 },
    customer: {
      name: { type: String, required: true, trim: true },
      phone: { type: String, required: true, trim: true },
      ghana_card: { type: String, trim: true, default: null },
      location: { type: String, trim: true, default: null },
      guarantor_name: { type: String, trim: true, default: null },
      guarantor_phone: { type: String, trim: true, default: null },
      customer_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
    },
    staff_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }, // DSR (null = office)
    branch: { type: String, default: null },
    // awaiting_payment: handed over, waiting for the (first) payment
    // paid: full price paid · active: installments running · completed: all paid
    status: { type: String, enum: ['awaiting_payment', 'paid', 'active', 'defaulted', 'completed', 'cancelled'], default: 'awaiting_payment' },
    // Installments
    deposit: { type: Number, default: 0 },
    frequency: { type: String, enum: ['weekly', 'daily', null], default: null },
    total_payments: { type: Number, default: 0 },
    installment_amount: { type: Number, default: 0 },
    schedule: [{ _id: false, due_date: Date, amount: Number, paid: { type: Boolean, default: false } }],
    payments_made: { type: Number, default: 0 },
    next_due_date: { type: Date, default: null },
    // Money
    paid_total: { type: Number, default: 0 },
    balance: { type: Number, default: 0 },
    pay_token: { type: String, default: null },
    started_at: { type: Date, default: null },
    completed_at: { type: Date, default: null },
    cancelled_reason: { type: String, default: null },
    last_reminder: { type: String, default: null }, // 'pre:<date>' | 'late:<day>'
    note: { type: String, trim: true, default: null, maxlength: 200 },
  },
  { timestamps: true }
);
ProductSaleSchema.index({ staff_id: 1, createdAt: -1 });
ProductSaleSchema.index({ status: 1, next_due_date: 1 });
ProductSaleSchema.index({ pay_token: 1 }, { sparse: true });
ProductSaleSchema.index({ 'customer.phone': 1 });

module.exports = mongoose.model('ProductSale', ProductSaleSchema);
