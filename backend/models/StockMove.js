const mongoose = require('mongoose');

/**
 * Every change to product stock, for the record: dispatch to a DSR (from the
 * shop system or by hand), sale, return to office, correction, cancelled sale.
 * ref = the shop system's dispatch line id, so a sync never adds stock twice.
 */
const StockMoveSchema = new mongoose.Schema({
  product_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  staff_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  qty: { type: Number, required: true }, // + in, - out
  kind: { type: String, enum: ['dispatch', 'sale', 'return', 'adjust', 'cancel'], required: true },
  ref: { type: String, trim: true, default: undefined },
  source: { type: String, enum: ['shop_sync', 'shop_push', 'admin', 'dsr', 'system'], default: 'admin' },
  sale_id: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductSale', default: null },
  note: { type: String, trim: true, default: null, maxlength: 200 },
  by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  at: { type: Date, default: Date.now },
});
StockMoveSchema.index({ ref: 1 }, { unique: true, sparse: true });
StockMoveSchema.index({ staff_id: 1, at: -1 });
StockMoveSchema.index({ product_id: 1, at: -1 });

module.exports = mongoose.model('StockMove', StockMoveSchema);
