const mongoose = require('mongoose');

const otpSchema = new mongoose.Schema({
  purpose: { type: String, enum: ['signup', 'password_reset', 'delivery'], required: true },
  target: { type: String, required: true },
  otpHash: { type: String, required: true, select: false },
  expiresAt: { type: Date, required: true },
  attempts: { type: Number, min: 0, max: 5, default: 0 },
  lastSentAt: { type: Date, required: true },
  sendCount: { type: Number, min: 1, default: 1 },
}, { timestamps: true, versionKey: false });

otpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
otpSchema.index({ purpose: 1, target: 1 }, { unique: true });

module.exports = mongoose.model('Otp', otpSchema);
