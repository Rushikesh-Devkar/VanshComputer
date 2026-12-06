const crypto = require('crypto');
const mongoose = require('mongoose');
const Product = require('../products/product.model');
const Order = require('./order.model');
const Coupon = require('./coupon.model');
const ShippingSettings = require('./shipping.model');
const { isMaharashtraPin } = require('../../utils/pincode');

const SHIPPING_RATES = Object.freeze({ laptop: 550, setup: 850, accessories: 150 });
const shippingClass = (product) => product.section === 'accessories' || product.category === 'accessory' || product.category === 'printer' || product.category === 'monitor' || product.category === 'tablet'
  ? 'accessories'
  : product.category === 'desktop' ? 'setup' : 'laptop';

const currentShipping = async (session) => {
  let query = ShippingSettings.findById('maharashtra');
  if (session) query = query.session(session);
  return (await query.lean()) || { freeDeliveryEnabled: true, freeDeliveryMinimum: null, freeDeliveryEndsAt: null };
};

exports.priceQuote = async (items, address, session, couponCode = '', userId = null) => {
  if (address.state.toLowerCase() !== 'maharashtra') {
    const error = new Error('Delivery is available only within Maharashtra.'); error.status = 400; throw error;
  }
  if (address.pinCode != null && !isMaharashtraPin(address.pinCode)) {
    const error = new Error('Delivery is available only to Maharashtra PIN codes.'); error.status = 400; throw error;
  }
  const ids = items.map((item) => item.productId);
  let query = Product.find({ _id: { $in: ids }, status: 'active' }).select('name slug sku hsnCode gstRate type category section warrantyMonths price originalPrice stock images');
  if (session) query = query.session(session);
  const products = await query.lean();
  if (products.length !== items.length) {
    const error = new Error('One or more products are unavailable.'); error.status = 409; throw error;
  }
  const byId = new Map(products.map((product) => [String(product._id), product]));
  const lines = items.map(({ productId, quantity }) => {
    const product = byId.get(String(productId));
    if (!product || product.stock < quantity || (product.type === 'refurbished' && quantity !== 1)) {
      const error = new Error(`Unavailable quantity for ${product ? product.name : 'product'}.`); error.status = 409; throw error;
    }
    const shippingCategory = shippingClass(product);
    const shippingRate = SHIPPING_RATES[shippingCategory];
    return {
      product: product._id, slug: product.slug, name: product.name, sku: product.sku, hsnCode: product.hsnCode || '',
      type: product.type, category: product.category, section: product.section, warrantyMonths: product.warrantyMonths || 0, quantity,
      unitPrice: product.price, originalPrice: product.originalPrice || null, lineTotal: product.price * quantity,
      shippingCategory, shippingRate, shippingTotal: shippingRate * quantity,
      availableStock: product.stock,
      gstRate: product.gstRate ?? null,
      imageUrl: product.images && product.images[0] ? product.images[0].url : '',
    };
  });
  const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
  const settings = await currentShipping(session);
    // Offer ON ho to minimum aur end date optional hain: dono khali ho to sabhi orders free
  const offerActive = settings.freeDeliveryEnabled === true && (!settings.freeDeliveryEndsAt || new Date(settings.freeDeliveryEndsAt) >= new Date());
  const qualifiesFree = offerActive && (settings.freeDeliveryMinimum == null || subtotal >= settings.freeDeliveryMinimum);
  const calculatedShipping = lines.reduce((sum, line) => sum + line.shippingTotal, 0);
  const shippingCharge = qualifiesFree ? 0 : calculatedShipping;
  const shippingBreakdown = Object.entries(SHIPPING_RATES).map(([category, rate]) => ({
    category, rate, quantity: lines.filter((line) => line.shippingCategory === category).reduce((sum, line) => sum + line.quantity, 0),
  })).filter((line) => line.quantity > 0);
  let discount = 0;
  let couponSnapshot = null;
  const normalizedCouponCode = String(couponCode || '').trim().toUpperCase();
  if (normalizedCouponCode) {
    if (!userId) {
      const error = new Error('Sign in to your account before applying a coupon.');
      error.status = 401;
      throw error;
    }
    let couponQuery = Coupon.findOne({ code: normalizedCouponCode });
    if (session) couponQuery = couponQuery.session(session);
    const coupon = await couponQuery.lean();
    const now = new Date();
    if (!coupon || !coupon.active || coupon.validFrom > now || (coupon.validTo && coupon.validTo < now)) {
      const error = new Error('This coupon is invalid, inactive, or expired.');
      error.status = 400;
      throw error;
    }
    if (subtotal < Number(coupon.minOrder || 0)) {
      const error = new Error(`This coupon requires an order subtotal of at least ${Number(coupon.minOrder).toLocaleString('en-IN')}.`);
      error.status = 400;
      throw error;
    }
    if (coupon.usageLimit != null && coupon.usedCount >= coupon.usageLimit) {
      const error = new Error('This coupon has reached its usage limit.');
      error.status = 409;
      throw error;
    }
    if (coupon.perUserLimit != null) {
      let usageQuery = Order.countDocuments({
        customerAccount: userId,
        'couponSnapshot.couponId': coupon._id,
        status: { $nin: ['expired', 'cancelled', 'payment_failed'] },
      });
      if (session) usageQuery = usageQuery.session(session);
      if (await usageQuery >= coupon.perUserLimit) {
        const error = new Error('You have reached the usage limit for this coupon.');
        error.status = 409;
        throw error;
      }
    }
    discount = coupon.type === 'percent'
      ? subtotal * Number(coupon.value) / 100
      : Number(coupon.value);
    if (coupon.maxDiscount != null) discount = Math.min(discount, coupon.maxDiscount);
    discount = Math.round(Math.min(subtotal, Math.max(0, discount)) * 100) / 100;
    couponSnapshot = {
      couponId: coupon._id,
      code: coupon.code,
      type: coupon.type,
      value: coupon.value,
      discount,
    };
  }
  const discountShares = lines.map((line) => Math.round((discount * line.lineTotal / Math.max(subtotal, 1)) * 100) / 100);
  if (discountShares.length) {
    discountShares[discountShares.length - 1] = Math.round((discount - discountShares.slice(0, -1).reduce((sum, value) => sum + value, 0)) * 100) / 100;
  }
  lines.forEach((line, index) => { line.discountAmount = discountShares[index] || 0; });
  const gstEnabled = settings.gstCalculationEnabled === true;
  let taxSnapshot = {
    status: 'not_configured',
    gstCalculationEnabled: false,
    sellerGstin: settings.gstin || '',
    defaultGstRate: settings.gstRate ?? null,
    placeOfSupplyState: settings.placeOfSupplyState || address.state,
  };
  let taxSummary = null;
  if (gstEnabled) {
    if (!settings.sellerLegalName || !settings.sellerAddress || !settings.gstin || settings.gstRate == null) {
      const error = new Error('GST invoice settings are incomplete. Contact the store before placing this order.');
      error.status = 503;
      throw error;
    }
    const sellerState = settings.sellerState || 'Maharashtra';
    const placeOfSupplyState = settings.placeOfSupplyState || address.state;
    const intraState = sellerState.trim().toLowerCase() === placeOfSupplyState.trim().toLowerCase();
    const splitTax = (grossAmount, rate) => {
      const taxableValue = Math.round((grossAmount / (1 + rate / 100) + Number.EPSILON) * 100) / 100;
      const taxAmount = Math.round((grossAmount - taxableValue + Number.EPSILON) * 100) / 100;
      const cgst = intraState ? Math.round((taxAmount / 2 + Number.EPSILON) * 100) / 100 : 0;
      const sgst = intraState ? Math.round((taxAmount - cgst + Number.EPSILON) * 100) / 100 : 0;
      const igst = intraState ? 0 : taxAmount;
      return { taxableValue, taxAmount, cgst, sgst, igst };
    };
    for (const line of lines) {
      const rate = line.gstRate == null ? settings.gstRate : line.gstRate;
      Object.assign(line, { gstRate: rate }, splitTax(line.lineTotal - line.discountAmount, rate));
    }
    const shippingGstRate = settings.shippingGstRate == null ? settings.gstRate : settings.shippingGstRate;
    const shippingTax = splitTax(shippingCharge, shippingGstRate);
    const taxableSubtotal = Math.round((lines.reduce((sum, line) => sum + line.taxableValue, 0) + shippingTax.taxableValue) * 100) / 100;
    const cgst = Math.round((lines.reduce((sum, line) => sum + line.cgst, 0) + shippingTax.cgst) * 100) / 100;
    const sgst = Math.round((lines.reduce((sum, line) => sum + line.sgst, 0) + shippingTax.sgst) * 100) / 100;
    const igst = Math.round((lines.reduce((sum, line) => sum + line.igst, 0) + shippingTax.igst) * 100) / 100;
    taxSnapshot = {
      status: 'configured',
      gstCalculationEnabled: true,
      sellerLegalName: settings.sellerLegalName,
      sellerGstin: settings.gstin,
      sellerAddress: settings.sellerAddress,
      sellerState,
      placeOfSupplyState,
      defaultGstRate: settings.gstRate,
      shippingGstRate,
      shipping: { grossAmount: shippingCharge, ...shippingTax },
      taxableSubtotal,
      cgst,
      sgst,
      igst,
      totalTax: Math.round((cgst + sgst + igst) * 100) / 100,
      intraState,
      items: lines.map(({ product, name, hsnCode, lineTotal, discountAmount, gstRate, taxableValue, taxAmount, cgst: itemCgst, sgst: itemSgst, igst: itemIgst }) =>
        ({ product: String(product), name, hsnCode, grossAmount: lineTotal - discountAmount, discountAmount, gstRate, taxableValue, taxAmount, cgst: itemCgst, sgst: itemSgst, igst: itemIgst })),
    };
    taxSummary = { taxableSubtotal, cgst, sgst, igst, totalTax: taxSnapshot.totalTax };
  }
  return {
    items: lines, subtotal, discount, couponSnapshot, shippingCharge, shippingBreakdown,
    total: Math.max(0, Math.round((subtotal - discount + shippingCharge) * 100) / 100),
    taxSnapshot,
    taxSummary,
    shippingRuleSnapshot: {
      region: 'Maharashtra', calculatedCharge: calculatedShipping, shippingBreakdown, freeDeliveryEnabled: settings.freeDeliveryEnabled,
      freeDeliveryMinimum: settings.freeDeliveryMinimum, freeDeliveryEndsAt: settings.freeDeliveryEndsAt,
      freeDeliveryApplied: qualifiesFree,
    },
  };
};

exports.newOrderNumber = () => `VC${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

exports.reserveAndCreate = async ({ customer, customerAccountId, address, items, expectedTotal, couponCode, reservationMinutes, accessTokenHash, checkoutRequestId, termsAccepted, policyVersion }) => {
  const session = await mongoose.startSession();
  let order;
  const orderNumber = exports.newOrderNumber();
  try {
    await session.withTransaction(async () => {
      const quote = await exports.priceQuote(items, address, session, couponCode, customerAccountId);
      if (Number.isFinite(expectedTotal) && Math.round(quote.total * 100) !== Math.round(expectedTotal * 100)) {
        const error = new Error('The cart total changed. Review the updated price and delivery charge before paying.'); error.status = 409; throw error;
      }
      if (quote.couponSnapshot) {
        const coupon = await Coupon.findOne({ _id: quote.couponSnapshot.couponId }).session(session).lean();
        const now = new Date();
        const filter = {
          _id: quote.couponSnapshot.couponId,
          active: true,
          validFrom: { $lte: now },
          $or: [{ validTo: null }, { validTo: { $gte: now } }],
          ...(coupon?.usageLimit != null ? { usedCount: { $lt: coupon.usageLimit } } : {}),
        };
        const claimed = await Coupon.updateOne(filter, { $inc: { usedCount: 1 } }, { session });
        if (claimed.modifiedCount !== 1) {
          const error = new Error('This coupon is no longer available. Remove it or choose another coupon.');
          error.status = 409;
          throw error;
        }
      }
      for (const item of quote.items) {
        const reserved = await Product.updateOne(
          { _id: item.product, status: 'active', stock: { $gte: item.quantity }, ...(item.type === 'refurbished' ? { stock: 1 } : {}) },
          [
            { $set: { stock: { $subtract: [{ $ifNull: ['$stock', 0] }, item.quantity] } } },
            { $set: { status: { $cond: [{ $lte: ['$stock', 0] }, 'sold', 'active'] } } },
          ],
          { session }
        );
        if (reserved.modifiedCount !== 1) {
          const error = new Error(`Product stock changed for ${item.name}. Refresh your cart and try again.`); error.status = 409; throw error;
        }
      }
      const expiresAt = new Date(Date.now() + reservationMinutes * 60 * 1000);
      [order] = await Order.create([{
        orderNumber, checkoutRequestId, customer, customerAccount: customerAccountId, address, items: quote.items, subtotal: quote.subtotal,
        discount: quote.discount, couponSnapshot: quote.couponSnapshot, shippingCharge: quote.shippingCharge, taxStatus: quote.taxSnapshot.status,
        shippingRuleSnapshot: quote.shippingRuleSnapshot, total: quote.total,
        termsAccepted, termsAcceptedAt: termsAccepted ? new Date() : null, policyVersion,
        accessTokenHash,
        taxSnapshot: { ...quote.taxSnapshot, buyerGstin: customer.gstin || '' },
        reservationExpiresAt: expiresAt,
        statusHistory: [{ action: 'order_created', detail: 'Inventory reserved for payment.' }],
      }], { session });
      order = { order, quote };
    });
    return order;
  } finally { await session.endSession(); }
};

exports.releaseReservation = async (orderId, status = 'expired') => {
  const session = await mongoose.startSession();
  let order = null;
  try {
    await session.withTransaction(async () => {
      order = await Order.findOneAndUpdate(
        { _id: orderId, status: 'pending_payment' },
        { $set: { status, paymentStatus: status === 'expired' ? 'expired' : 'failed' }, $push: { statusHistory: { action: status, detail: 'Reserved stock released.', at: new Date() } } },
        { new: true, session }
      );
      if (!order) return;
      if (order.couponSnapshot?.couponId) {
        const released = await Coupon.updateOne(
          { _id: order.couponSnapshot.couponId, usedCount: { $gt: 0 } },
          { $inc: { usedCount: -1 } },
          { session }
        );
        if (released.modifiedCount !== 1) {
          throw new Error(`Could not release coupon usage for order ${order.orderNumber || order._id}.`);
        }
      }
      for (const item of order.items) await Product.updateOne(
        { _id: item.product },
        [
          { $set: { stock: { $add: [{ $ifNull: ['$stock', 0] }, item.quantity] } } },
          { $set: { status: { $cond: [{ $eq: ['$status', 'archived'] }, 'archived', { $cond: [{ $gt: ['$stock', 0] }, 'active', 'sold'] }] } } },
        ],
        { session }
      );
    });
    return order;
  } finally { await session.endSession(); }
};

exports.restockOrder = async (orderId, session = null) => {
  const restock = async (activeSession) => {
    const order = await Order.findOneAndUpdate(
      { _id: orderId, stockRestored: false },
      { $set: { stockRestored: true } },
      { new: true, session: activeSession }
    );
    if (!order) return { restored: false, order: null };

    for (const item of (order.items || [])) {
      if (!item.product || !item.quantity) continue;
      const restored = await Product.updateOne(
        { _id: item.product },
        [
          { $set: { stock: { $add: [{ $ifNull: ['$stock', 0] }, item.quantity] } } },
          { $set: { status: { $cond: [{ $eq: ['$status', 'archived'] }, 'archived', { $cond: [{ $gt: ['$stock', 0] }, 'active', 'sold'] }] } } },
        ],
        { session: activeSession }
      );
      if (restored.modifiedCount !== 1) {
        throw new Error(`Could not restore stock for order ${order.orderNumber || order._id}.`);
      }
    }
    return { restored: true, order };
  };

  if (session) return restock(session);

  const ownSession = await mongoose.startSession();
  try {
    let result;
    await ownSession.withTransaction(async () => {
      result = await restock(ownSession);
    });
    return result;
  } finally {
    await ownSession.endSession();
  }
};

exports.expireReservations = async () => {
  const due = await Order.find({ status: 'pending_payment', reservationExpiresAt: { $lte: new Date() } }).select('_id').limit(100).lean();
  for (const entry of due) {
    try { await exports.releaseReservation(entry._id, 'expired'); }
    catch (_) { console.error('Order reservation expiry failed.'); }
  }
};
