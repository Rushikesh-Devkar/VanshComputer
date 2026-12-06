const mongoose = require('mongoose');

const savedAddressSchema = new mongoose.Schema({
  label: { type: String, required: true, trim: true, maxlength: 40 },
  name: { type: String, required: true, trim: true, maxlength: 100 },
  phone: { type: String, required: true },
  line1: { type: String, required: true, trim: true, maxlength: 160 },
  line2: { type: String, default: '', trim: true, maxlength: 160 },
  city: { type: String, required: true, trim: true, maxlength: 80 },
  district: { type: String, required: true, trim: true, maxlength: 80 },
  pinCode: { type: String, required: true },
  isDefault: { type: Boolean, default: false },
}, { timestamps: true });

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  emailVerifiedAt: { type: Date, default: null },
  emailVerificationTokenHash: { type: String, select: false },
  emailVerificationTokenExpires: { type: Date, select: false },
  phone: { type: String, unique: true, sparse: true },
  phoneVerifiedAt: { type: Date, default: null },
  passwordHash: { type: String, required: true, select: false },
  resetTokenHash: { type: String, select: false },
  resetTokenExpires: { type: Date, select: false },
  passwordChangedAt: { type: Date },
  tokenVersion: { type: Number, default: 0 },
  role: { type: String, enum: ['owner', 'manager', 'sales', 'inventory', 'customer'], default: 'sales' },
  active: { type: Boolean, default: true },
  addresses: {
    type: [savedAddressSchema],
    validate: [(addresses) => addresses.length <= 5, 'You can save up to 5 addresses.'],
    default: [],
  },
}, { timestamps: true });

module.exports = mongoose.model('User', userSchema);
