const mongoose = require('mongoose');

const orderItemSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  slug: { type: String, required: true },
  name: { type: String, required: true },
  sku: { type: String, required: true },
  hsnCode: { type: String, default: '' },
  type: { type: String, enum: ['new', 'refurbished'], required: true },
  warrantyMonths: { type: Number, default: 0 },
  quantity: { type: Number, required: true, min: 1 },
  unitPrice: { type: Number, required: true, min: 0 },
  originalPrice: { type: Number, min: 1, default: null },
  lineTotal: { type: Number, required: true, min: 0 },
  discountAmount: { type: Number, default: 0, min: 0 },
  gstRate: { type: Number, min: 0, max: 100, default: null },
  taxableValue: { type: Number, min: 0, default: null },
  taxAmount: { type: Number, min: 0, default: null },
  cgst: { type: Number, min: 0, default: null },
  sgst: { type: Number, min: 0, default: null },
  igst: { type: Number, min: 0, default: null },
  imageUrl: { type: String, default: '' },
}, { _id: false });

const addressSchema = new mongoose.Schema({
  line1: { type: String, required: true },
  line2: { type: String, default: '' },
  city: { type: String, required: true },
  district: { type: String, required: true },
  state: { type: String, required: true, default: 'Maharashtra' },
  pinCode: { type: String, required: true },
}, { _id: false });

const auditSchema = new mongoose.Schema({
  action: { type: String, required: true },
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  detail: { type: String, default: '' },
  at: { type: Date, default: Date.now },
}, { _id: false });

const orderSchema = new mongoose.Schema({
  orderNumber: { type: String, required: true, unique: true, index: true },
  checkoutRequestId: { type: String, unique: true, sparse: true, select: false },
  customer: {
    name: { type: String, required: true },
    phone: { type: String, required: true, index: true },
    email: { type: String, default: '' },
    gstin: { type: String, default: '' },
    whatsappOptIn: { type: Boolean, default: false },
  },
  customerAccount: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  address: { type: addressSchema, required: true },
  items: { type: [orderItemSchema], required: true },
  subtotal: { type: Number, required: true, min: 0 },
  discount: { type: Number, required: true, default: 0, min: 0 },
  couponSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
  shippingCharge: { type: Number, required: true, min: 0 },
  shippingRuleSnapshot: { type: mongoose.Schema.Types.Mixed, default: {} },
  total: { type: Number, required: true, min: 0 },
  currency: { type: String, default: 'INR' },
  taxStatus: { type: String, enum: ['not_configured', 'configured', 'not_applicable'], default: 'not_configured' },
  taxSnapshot: { type: mongoose.Schema.Types.Mixed, default: {} },
  invoiceNumber: { type: String, default: '', index: true },
  invoiceDate: { type: Date, default: null },
  paidAt: { type: Date, default: null },
  termsAccepted: { type: Boolean, required: true, default: false },
  termsAcceptedAt: { type: Date, default: null },
  policyVersion: { type: String, default: '' },
  status: { type: String, enum: ['pending_payment', 'paid', 'processing', 'shipped', 'out_for_delivery', 'delivered', 'payment_failed', 'cancelled', 'expired', 'refund_pending', 'refund_review', 'refunded', 'partially_refunded', 'refund_failed'], default: 'pending_payment', index: true },
  paymentStatus: { type: String, enum: ['created', 'authorized', 'captured', 'failed', 'expired', 'refund_pending', 'refund_review', 'refunded', 'partially_refunded', 'refund_failed'], default: 'created', index: true },
  paymentProvider: { type: String, default: 'razorpay' },
  razorpayOrderId: { type: String, sparse: true, unique: true },
  accessTokenHash: { type: String, select: false },
  razorpayPaymentId: { type: String, default: '' },
  razorpayRefundId: { type: String, default: '' },
  refundRequestedAt: { type: Date, default: null },
  refundAmount: { type: Number, default: null, min: 0 },
  refundExpectedAmount: { type: Number, default: null, min: 0 },
  stockRestored: { type: Boolean, default: false, index: true },
  deliveredAt: { type: Date, default: null, index: true },
  reservationExpiresAt: { type: Date, required: true, index: true },
  courierName: { type: String, default: '' },
  trackingNumber: { type: String, default: '' },
  trackingUrl: { type: String, default: '', maxlength: 300 },
  deliveryOtpHash: { type: String, default: '', select: false },
  deliveryOtpEncrypted: { type: String, default: '', select: false },
  deliveryOtpExpiresAt: { type: Date, default: null },
  deliveryOtpAttempts: { type: Number, default: 0, min: 0, max: 5 },
  deliveryOtpVerifiedAt: { type: Date, default: null },
  statusHistory: { type: [auditSchema], default: [] },
}, { timestamps: true, versionKey: false });

orderSchema.index({ 'customer.name': 1 });
orderSchema.index({ 'customer.email': 1 });
orderSchema.index({ razorpayPaymentId: 1 });
orderSchema.index({ trackingNumber: 1 });
orderSchema.index({ status: 1, createdAt: -1 });
orderSchema.index({ customerAccount: 1, 'couponSnapshot.couponId': 1, status: 1 });

module.exports = mongoose.model('Order', orderSchema);
