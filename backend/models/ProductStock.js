const mongoose = require('mongoose');

/** How many of a product someone holds. staff_id null = at the office. */
const ProductStockSchema = new mongoose.Schema(
  {
    product_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    staff_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    qty: { type: Number, default: 0 },
  },
  { timestamps: true }
);
ProductStockSchema.index({ product_id: 1, staff_id: 1 }, { unique: true });
ProductStockSchema.index({ staff_id: 1 });

module.exports = mongoose.model('ProductStock', ProductStockSchema);
