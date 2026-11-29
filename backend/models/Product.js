const mongoose = require('mongoose');

/**
 * Solar & other products DSRs sell (not phones: those use Enroll Stock).
 * Filled by the shop-system sync (Field Dispatch) or added by an admin.
 */
const ProductSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    sku: { type: String, trim: true, default: null },
    // The product's id in the shop management system (sync key).
    external_id: { type: String, trim: true, default: null },
    category: { type: String, trim: true, default: null, maxlength: 60 },
    // Price when paid in full (GHS).
    price: { type: Number, default: 0, min: 0 },
    // Installments (no lock): total price, minimum deposit, number of payments.
    installment: {
      enabled: { type: Boolean, default: false },
      total_price: { type: Number, default: null, min: 0 },
      deposit: { type: Number, default: null, min: 0 },
      weekly_payments: { type: Number, default: null, min: 1 },
      daily_payments: { type: Number, default: null, min: 1 },
    },
    cost_price: { type: Number, default: null, min: 0 },
    active: { type: Boolean, default: true },
    // Set by the shop sync; a product added by hand has null.
    synced_at: { type: Date, default: null },
  },
  { timestamps: true }
);
ProductSchema.index({ external_id: 1 }, { sparse: true });
ProductSchema.index({ sku: 1 }, { sparse: true });
ProductSchema.index({ name: 1 });

module.exports = mongoose.model('Product', ProductSchema);
