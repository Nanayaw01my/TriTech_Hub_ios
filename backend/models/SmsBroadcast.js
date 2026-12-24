/**
 * One bulk SMS sent from Admin → Bulk SMS: the message, who it went to and
 * how far the sending got. Recipients are kept so sending can continue after
 * a restart and failed numbers can be tried again.
 */
const mongoose = require('mongoose');

const RecipientSchema = new mongoose.Schema({
  p: { type: String, required: true }, // phone, 233XXXXXXXXX
  n: { type: String, default: '' }, // first name, for {name}
  r: { type: String, default: '' }, // roles: "Customer + Guarantor"
  s: { type: String, enum: ['pending', 'sent', 'failed', 'skipped'], default: 'pending' },
}, { _id: false });

const SmsBroadcastSchema = new mongoose.Schema({
  message: { type: String, required: true, maxlength: 480 },
  audience: {
    customers: { type: Boolean, default: false },
    guarantors: { type: Boolean, default: false },
    staff: { type: Boolean, default: false },
    status: { type: String, default: 'all' },
  },
  parts: { type: Number, default: 1 }, // SMS units per message
  total: { type: Number, default: 0 },
  sent: { type: Number, default: 0 },
  failed: { type: Number, default: 0 },
  status: { type: String, enum: ['sending', 'done', 'cancelled'], default: 'sending', index: true },
  recipients: { type: [RecipientSchema], default: [] },
  created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  finished_at: { type: Date, default: null },
}, { timestamps: true });

module.exports = mongoose.model('SmsBroadcast', SmsBroadcastSchema);
