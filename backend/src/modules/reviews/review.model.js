const mongoose = require('mongoose');

const reviewSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
  customerAccount: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  customerName: { type: String, required: true, trim: true, maxlength: 80 },
  verifiedPurchase: { type: Boolean, default: false },
  rating: { type: Number, required: true, min: 1, max: 5 },
  text: { type: String, required: true, trim: true, maxlength: 1200 },
  images: [{ url: { type: String, required: true }, publicId: String }],
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
}, { timestamps: true, versionKey: false });

reviewSchema.index(
  { customerAccount: 1, product: 1 },
  { unique: true, partialFilterExpression: { customerAccount: { $type: 'objectId' } } }
);
reviewSchema.index({ status: 1, product: 1, createdAt: -1 });

module.exports = mongoose.model('Review', reviewSchema);
