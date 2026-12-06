const mongoose = require('mongoose');

const couponSchema = new mongoose.Schema({
  code: {
    type: String,
    required: true,
    unique: true,
    uppercase: true,
    trim: true,
    minlength: 2,
    maxlength: 40,
    match: /^[A-Z0-9_-]+$/,
  },
  type: { type: String, enum: ['percent', 'flat'], required: true },
  value: { type: Number, required: true, min: 0.01 },
  minOrder: { type: Number, default: 0, min: 0 },
  maxDiscount: { type: Number, default: null, min: 0 },
  validFrom: { type: Date, required: true, default: Date.now },
  validTo: { type: Date, default: null },
  usageLimit: { type: Number, default: null, min: 1 },
  perUserLimit: { type: Number, default: null, min: 1 },
  active: { type: Boolean, default: true },
  usedCount: { type: Number, default: 0, min: 0 },
}, { timestamps: true, versionKey: false });

couponSchema.index({ active: 1, validFrom: 1, validTo: 1 });
couponSchema.path('value').validate(function validatePercent(value) {
  return this.type !== 'percent' || value <= 100;
}, 'Percentage coupon value cannot exceed 100.');

module.exports = mongoose.model('Coupon', couponSchema);
