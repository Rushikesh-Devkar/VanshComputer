const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Product = require('../src/modules/products/product.model');
const ShippingSettings = require('../src/modules/orders/shipping.model');
const Order = require('../src/modules/orders/order.model');
const service = require('../src/modules/orders/order.service');
const controller = require('../src/modules/orders/order.controller');
const { errorHandler } = require('../src/middleware/error');
const WebhookEvent = require('../src/modules/orders/webhook-event.model');

const productId = new mongoose.Types.ObjectId('64b000000000000000000001');
const address = {
  line1: '12 Market Road',
  line2: '',
  city: 'Pimpri',
  district: 'Pune',
  state: 'Maharashtra',
  pinCode: '411018',
};

async function withCreateHarness(run, { gatewayConfigured = true, razorpayFails = false } = {}) {
  const savedEnv = Object.fromEntries([
    'PAYMENT_MODE', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET',
  ].map((key) => [key, process.env[key]]));
  const originals = {
    startSession: mongoose.startSession,
    findProducts: Product.find,
    updateProduct: Product.updateOne,
    findSettings: ShippingSettings.findById,
    findOrder: Order.findOne,
    createOrder: Order.create,
    findOrderAndUpdate: Order.findOneAndUpdate,
    fetch: global.fetch,
  };
  const state = {
    stock: 3,
    order: null,
    fetchCalls: 0,
    releaseCalls: 0,
  };

  if (gatewayConfigured) {
    process.env.PAYMENT_MODE = 'test';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_integration123';
    process.env.RAZORPAY_KEY_SECRET = 'integration-secret';
    process.env.RAZORPAY_WEBHOOK_SECRET = 'integration-webhook-secret';
  } else {
    process.env.PAYMENT_MODE = 'test';
    process.env.RAZORPAY_KEY_ID = '';
    process.env.RAZORPAY_KEY_SECRET = '';
    process.env.RAZORPAY_WEBHOOK_SECRET = '';
  }

  mongoose.startSession = async () => ({
    withTransaction: async (callback) => callback(),
    endSession: async () => {},
  });
  Product.find = () => ({
    select() { return this; },
    session() { return this; },
    lean: async () => [{
      _id: productId,
      name: 'Test laptop',
      slug: 'test-laptop',
      sku: 'TEST-LAPTOP',
      hsnCode: '',
      gstRate: null,
      type: 'new',
      category: 'laptop',
      section: 'laptop',
      warrantyMonths: 6,
      price: 12500,
      originalPrice: null,
      stock: state.stock,
      images: [],
    }],
  });
  Product.updateOne = async (filter, update) => {
    if (filter.status === 'active') {
      if (state.stock < 1) return { modifiedCount: 0 };
      state.stock -= 1;
      return { modifiedCount: 1 };
    }
    if (Array.isArray(update) && update[0]?.$set?.stock?.$add) {
      state.stock += update[0].$set.stock.$add[1];
      return { modifiedCount: 1 };
    }
    return { modifiedCount: 1 };
  };
  ShippingSettings.findById = () => ({
    session() { return this; },
    lean: async () => ({
      freeDeliveryEnabled: true,
      freeDeliveryMinimum: null,
      freeDeliveryEndsAt: null,
      gstCalculationEnabled: false,
    }),
  });
  Order.findOne = (filter) => ({
    select: async () => state.order && state.order.checkoutRequestId === filter.checkoutRequestId ? state.order : null,
  });
  Order.create = async ([values]) => {
    state.order = {
      ...values,
      _id: new mongoose.Types.ObjectId(),
      status: 'pending_payment',
      paymentStatus: 'created',
      currency: 'INR',
      razorpayOrderId: '',
      statusHistory: [...values.statusHistory],
      async save() {},
    };
    return [state.order];
  };
  Order.findOneAndUpdate = async (filter, update) => {
    if (!state.order || state.order._id.toString() !== filter._id.toString() || state.order.status !== filter.status) return null;
    state.releaseCalls += 1;
    Object.assign(state.order, update.$set);
    return state.order;
  };
  global.fetch = async (url, options) => {
    state.fetchCalls += 1;
    assert.equal(url, 'https://api.razorpay.com/v1/orders');
    assert.equal(options.method, 'POST');
    return razorpayFails
      ? { ok: false, async json() { return { error: { description: 'provider error' } }; } }
      : { ok: true, async json() { return { id: 'order_razorpay_test', amount: 1250000, currency: 'INR' }; } };
  };

  try {
    await run(state);
  } finally {
    mongoose.startSession = originals.startSession;
    Product.find = originals.findProducts;
    Product.updateOne = originals.updateProduct;
    ShippingSettings.findById = originals.findSettings;
    Order.findOne = originals.findOrder;
    Order.create = originals.createOrder;
    Order.findOneAndUpdate = originals.findOrderAndUpdate;
    global.fetch = originals.fetch;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function request(overrides = {}) {
  return {
    body: {
      customer: { name: 'Test Customer', phone: '9999999999', email: 'untrusted@example.com', gstin: '' },
      address,
      items: [{ productId: productId.toString(), quantity: 1 }],
      expectedTotal: 12500,
      checkoutRequestId: '123e4567-e89b-42d3-a456-426614174000',
      accessToken: 'A'.repeat(43),
      termsAccepted: true,
      policyVersion: '2026-01',
    },
    user: {
      _id: new mongoose.Types.ObjectId(),
      role: 'customer',
      name: 'Test Customer',
      email: 'customer@example.com',
      phone: '+919999999999',
      phoneVerifiedAt: new Date(),
    },
    ...overrides,
  };
}

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('create reserves inventory and returns a Razorpay order payload; retry reuses it', async () => {
  await withCreateHarness(async (state) => {
    const req = request();
    const res = response();
    await controller.create(req, res, (error) => { throw error; });
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.razorpayOrderId, 'order_razorpay_test');
    assert.equal(res.body.customer.email, 'customer@example.com');
    assert.equal(state.stock, 2);

    const retryResponse = response();
    await controller.create(req, retryResponse, (error) => { throw error; });
    assert.equal(retryResponse.statusCode, 200);
    assert.equal(retryResponse.body.razorpayOrderId, 'order_razorpay_test');
    assert.equal(state.fetchCalls, 1);
    assert.equal(state.stock, 2);
  });
});

test('create rejects an invalid account phone with 400 before reserving inventory', async () => {
  await withCreateHarness(async (state) => {
    const res = response();
    await controller.create(request({
      user: {
        role: 'customer',
        phone: '1234567890',
        phoneVerifiedAt: new Date(),
      },
    }), res, (error) => { throw error; });
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /valid Indian mobile number/i);
    assert.equal(state.stock, 3);
    assert.equal(state.fetchCalls, 0);
  });
});

test('create returns 503 without configured payment credentials and does not reserve stock', async () => {
  await withCreateHarness(async (state) => {
    const res = response();
    await controller.create(request(), res, (error) => { throw error; });
    assert.equal(res.statusCode, 503);
    assert.match(res.body.message, /payment is temporarily unavailable/i);
    assert.equal(state.stock, 3);
    assert.equal(state.fetchCalls, 0);
  }, { gatewayConfigured: false });
});

test('Razorpay failure releases the reservation and restores stock', async () => {
  await withCreateHarness(async (state) => {
    const req = request();
    const res = response();
    await controller.create(req, res, (error) => errorHandler(error, req, res, () => {}));
    assert.equal(res.statusCode, 502);
    assert.equal(state.releaseCalls, 1);
    assert.equal(state.order.status, 'payment_failed');
    assert.equal(state.stock, 3);
  }, { razorpayFails: true });
});

async function withWebhookHarness(run, initialStatus = 'pending_payment') {
  const savedSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  const original = {
    createEvent: WebhookEvent.create,
    findEvent: WebhookEvent.findById,
    updateEvent: WebhookEvent.updateOne,
    updateEventById: WebhookEvent.findOneAndUpdate,
    deleteEvent: WebhookEvent.deleteOne,
    findOrder: Order.findOne,
    findOrderById: Order.findById,
    updateOrder: Order.updateOne,
    releaseReservation: service.releaseReservation,
  };
  const events = new Map();
  const state = {
    paidUpdates: 0,
    releaseCalls: 0,
    order: {
      _id: 'webhook-order-id',
      orderNumber: 'VC20261206-12345678',
      razorpayOrderId: 'order_webhook_test',
      razorpayPaymentId: '',
      total: 12500,
      currency: 'INR',
      status: initialStatus,
      paymentStatus: initialStatus === 'pending_payment' ? 'created' : 'expired',
      reservationExpiresAt: new Date(Date.now() + 60_000),
      taxSnapshot: { gstCalculationEnabled: false },
      statusHistory: [],
    },
  };
  process.env.RAZORPAY_WEBHOOK_SECRET = 'test-webhook-signature-secret';
  WebhookEvent.create = async (value) => {
    if (events.has(value._id)) {
      const error = new Error('Duplicate webhook event');
      error.code = 11000;
      throw error;
    }
    const record = { ...value, receivedAt: new Date() };
    events.set(value._id, record);
    return record;
  };
  WebhookEvent.findById = (id) => ({ lean: async () => events.get(id) || null });
  WebhookEvent.updateOne = async (filter, update) => {
    const event = events.get(filter._id);
    if (!event || event.status !== filter.status) return { modifiedCount: 0 };
    Object.assign(event, update.$set);
    return { modifiedCount: 1 };
  };
  WebhookEvent.findOneAndUpdate = async () => null;
  WebhookEvent.deleteOne = async (filter) => ({ deletedCount: events.delete(filter._id) ? 1 : 0 });
  Order.findOne = async () => state.order;
  Order.findById = () => ({ select: async () => ({ ...state.order }) });
  Order.updateOne = async (filter, update) => {
    if (filter.status !== state.order.status) return { modifiedCount: 0 };
    if (update.$set?.status === 'paid') state.paidUpdates += 1;
    Object.assign(state.order, update.$set || {});
    if (update.$push?.statusHistory) state.order.statusHistory.push(update.$push.statusHistory);
    return { modifiedCount: 1 };
  };
  service.releaseReservation = async () => {
    state.releaseCalls += 1;
    state.order.status = 'expired';
    state.order.paymentStatus = 'expired';
    return state.order;
  };
  try {
    await run(state, events);
  } finally {
    WebhookEvent.create = original.createEvent;
    WebhookEvent.findById = original.findEvent;
    WebhookEvent.updateOne = original.updateEvent;
    WebhookEvent.findOneAndUpdate = original.updateEventById;
    WebhookEvent.deleteOne = original.deleteEvent;
    Order.findOne = original.findOrder;
    Order.findById = original.findOrderById;
    Order.updateOne = original.updateOrder;
    service.releaseReservation = original.releaseReservation;
    if (savedSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
    else process.env.RAZORPAY_WEBHOOK_SECRET = savedSecret;
  }
}

function signedWebhook(eventId, amount = 1250000) {
  const crypto = require('node:crypto');
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  const body = Buffer.from(JSON.stringify({
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: 'pay_webhook_test',
          order_id: 'order_webhook_test',
          amount,
          currency: 'INR',
          status: 'captured',
        },
      },
    },
  }));
  const signature = crypto.createHmac('sha256', secret).update(body).digest('hex');
  return {
    body,
    get(name) {
      if (name === 'x-razorpay-signature') return signature;
      if (name === 'x-razorpay-event-id') return eventId;
      return '';
    },
  };
}

test('duplicate Razorpay webhook event id is acknowledged without repeating payment transition', async () => {
  await withWebhookHarness(async (state) => {
    const first = response();
    await controller.webhook(signedWebhook('evt_capture_once'), first, (error) => { throw error; });
    const duplicate = response();
    await controller.webhook(signedWebhook('evt_capture_once'), duplicate, (error) => { throw error; });
    assert.deepEqual(first.body, { received: true });
    assert.deepEqual(duplicate.body, { received: true, duplicate: true });
    assert.equal(state.paidUpdates, 1);
    assert.equal(state.order.status, 'paid');
  });
});

test('captured webhook amount mismatch releases the reservation and does not mark paid', async () => {
  await withWebhookHarness(async (state) => {
    const res = response();
    await controller.webhook(signedWebhook('evt_bad_amount', 1), res, (error) => { throw error; });
    assert.deepEqual(res.body, { received: true });
    assert.equal(state.releaseCalls, 1);
    assert.equal(state.paidUpdates, 0);
    assert.equal(state.order.status, 'refund_pending');
  });
});

test('late captured webhook for an expired checkout is flagged for refund, not paid', async () => {
  await withWebhookHarness(async (state) => {
    const res = response();
    await controller.webhook(signedWebhook('evt_late_capture'), res, (error) => { throw error; });
    assert.deepEqual(res.body, { received: true });
    assert.equal(state.releaseCalls, 0);
    assert.equal(state.paidUpdates, 0);
    assert.equal(state.order.status, 'refund_pending');
  }, 'expired');
});
