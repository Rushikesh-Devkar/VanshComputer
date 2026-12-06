const test = require('node:test');
const assert = require('node:assert/strict');
const Review = require('../src/modules/reviews/review.model');
const Product = require('../src/modules/products/product.model');
const Order = require('../src/modules/orders/order.model');
const controller = require('../src/modules/reviews/review.controller');
const routes = require('../src/modules/reviews/review.routes');

const productId = '507f1f77bcf86cd799439011';
const customerId = '507f191e810c19729de860ea';

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

function stub(target, name, replacement, cleanups) {
  const original = target[name];
  target[name] = replacement;
  cleanups.push(() => { target[name] = original; });
}

test('review submission requires delivered purchase and uses the signed-in account name', async () => {
  const cleanups = [];
  let purchaseQuery;
  let created;
  stub(Product, 'findOne', () => ({ select: async () => ({ _id: productId }) }), cleanups);
  stub(Order, 'exists', async (query) => { purchaseQuery = query; return { _id: 'order-id' }; }, cleanups);
  stub(Review, 'findOne', async () => null, cleanups);
  stub(Review, 'create', async (values) => { created = values; return { _id: 'review-id', verifiedPurchase: values.verifiedPurchase }; }, cleanups);
  try {
    const res = response();
    await controller.submit({
      user: { _id: customerId, name: 'Account Name' },
      body: { productId, customerName: 'Untrusted Name', rating: '5', text: 'Great product' },
      files: [],
    }, res, (error) => { throw error; });
    assert.deepEqual(purchaseQuery, {
      customerAccount: customerId,
      status: 'delivered',
      'items.product': productId,
    });
    assert.equal(created.customerAccount, customerId);
    assert.equal(created.customerName, 'Account Name');
    assert.equal(created.verifiedPurchase, true);
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.verifiedPurchase, true);
  } finally { cleanups.reverse().forEach((cleanup) => cleanup()); }
});

test('review submission rejects a customer without a delivered order by default', async () => {
  const cleanups = [];
  let createCalled = false;
  stub(Product, 'findOne', () => ({ select: async () => ({ _id: productId }) }), cleanups);
  stub(Order, 'exists', async () => null, cleanups);
  stub(Review, 'findOne', async () => null, cleanups);
  stub(Review, 'create', async () => { createCalled = true; }, cleanups);
  try {
    const res = response();
    await controller.submit({
      user: { _id: customerId, name: 'Account Name' },
      body: { productId, rating: 5, text: 'Nice' },
      files: [],
    }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 403);
    assert.equal(createCalled, false);
  } finally { cleanups.reverse().forEach((cleanup) => cleanup()); }
});

test('customer can edit their own review and edits return to moderation', async () => {
  const cleanups = [];
  let updateQuery;
  let updateValues;
  const ownedReview = { _id: 'review-id', product: productId, customerAccount: customerId, images: [] };
  stub(Product, 'findOne', () => ({ select: async () => ({ _id: productId }) }), cleanups);
  stub(Order, 'exists', async () => ({ _id: 'order-id' }), cleanups);
  stub(Review, 'findOne', async (query) => query._id ? ownedReview : null, cleanups);
  stub(Review, 'findOneAndUpdate', async (query, update) => {
    updateQuery = query;
    updateValues = update.$set;
    return { _id: 'review-id', verifiedPurchase: true };
  }, cleanups);
  try {
    const res = response();
    await controller.updateMine({
      params: { id: '507f1f77bcf86cd799439012' },
      user: { _id: customerId, name: 'Account Name' },
      body: { productId, rating: '4', text: 'Updated review' },
      files: [],
    }, res, (error) => { throw error; });
    assert.deepEqual(updateQuery, { _id: 'review-id', customerAccount: customerId });
    assert.equal(updateValues.status, 'pending');
    assert.equal(updateValues.rating, 4);
    assert.equal(updateValues.customerName, 'Account Name');
    assert.equal(res.statusCode, 200);
  } finally { cleanups.reverse().forEach((cleanup) => cleanup()); }
});

test('submitting again updates the existing account/product review rather than creating a duplicate', async () => {
  const cleanups = [];
  let updateQuery;
  let createCalled = false;
  stub(Product, 'findOne', () => ({ select: async () => ({ _id: productId }) }), cleanups);
  stub(Order, 'exists', async () => ({ _id: 'order-id' }), cleanups);
  stub(Review, 'findOne', async () => ({ _id: 'existing-review', product: productId, images: [] }), cleanups);
  stub(Review, 'create', async () => { createCalled = true; }, cleanups);
  stub(Review, 'findOneAndUpdate', async (query) => {
    updateQuery = query;
    return { _id: 'existing-review', verifiedPurchase: true };
  }, cleanups);
  try {
    const res = response();
    await controller.submit({
      user: { _id: customerId, name: 'Account Name' },
      body: { productId, rating: '4', text: 'Updated through submit' },
      files: [],
    }, res, (error) => { throw error; });
    assert.deepEqual(updateQuery, { _id: 'existing-review', customerAccount: customerId });
    assert.equal(createCalled, false);
    assert.equal(res.statusCode, 200);
  } finally { cleanups.reverse().forEach((cleanup) => cleanup()); }
});

test('customer cannot edit another account review', async () => {
  const cleanups = [];
  let updateCalled = false;
  stub(Product, 'findOne', () => ({ select: async () => ({ _id: productId }) }), cleanups);
  stub(Order, 'exists', async () => ({ _id: 'order-id' }), cleanups);
  stub(Review, 'findOne', async () => null, cleanups);
  stub(Review, 'findOneAndUpdate', async () => { updateCalled = true; }, cleanups);
  try {
    const res = response();
    await controller.updateMine({
      params: { id: '507f1f77bcf86cd799439012' },
      user: { _id: customerId, name: 'Account Name' },
      body: { productId, rating: 4, text: 'No' },
      files: [],
    }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 404);
    assert.equal(updateCalled, false);
  } finally { cleanups.reverse().forEach((cleanup) => cleanup()); }
});

test('review list endpoint requires customer authentication', async () => {
  const postRoute = routes.stack.find((layer) => layer.route && layer.route.path === '/' && layer.route.methods.post);
  const middleware = postRoute.route.stack.map((layer) => layer.handle);
  const authHandler = middleware[1];
  assert.ok(authHandler);
  const res = response();
  await authHandler({ cookies: {} }, res, () => assert.fail('Unauthenticated request must not continue'));
  assert.equal(res.statusCode, 401);
  const roleGuard = middleware[2];
  const roleResponse = response();
  roleGuard({ user: { role: 'sales' } }, roleResponse, () => assert.fail('Non-customer staff must not continue'));
  assert.equal(roleResponse.statusCode, 403);
});

test('review schema enforces one review per account/product, while preserving legacy anonymous reviews', () => {
  const uniqueIndex = Review.schema.indexes().find(([keys, options]) => (
    keys.customerAccount === 1 && keys.product === 1 && options.unique
  ));
  assert.ok(uniqueIndex);
  assert.equal(uniqueIndex[1].partialFilterExpression.customerAccount.$type, 'objectId');
});

test('public review list only returns approved reviews with purchase badge data', async () => {
  const cleanups = [];
  let querySeen;
  const expected = [{ rating: 5, verifiedPurchase: true }];
  stub(Review, 'find', (query) => {
    querySeen = query;
    return {
      sort() { return this; },
      limit() { return this; },
      populate() { return Promise.resolve(expected); },
    };
  }, cleanups);
  try {
    const res = response();
    await controller.listPublic({ query: { product: productId } }, res, (error) => { throw error; });
    assert.equal(querySeen.status, 'approved');
    assert.deepEqual(res.body, expected);
  } finally { cleanups.reverse().forEach((cleanup) => cleanup()); }
});
