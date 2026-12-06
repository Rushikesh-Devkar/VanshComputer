const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const Product = require('../src/modules/products/product.model');
const Review = require('../src/modules/reviews/review.model');
const User = require('../src/modules/auth/user.model');
const controller = require('../src/modules/products/product.controller');
const { optionalAuth } = require('../src/middleware/auth');

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

function findQuery(items) {
  return {
    sortValue: null,
    skipValue: null,
    limitValue: null,
    sort(value) { this.sortValue = value; return this; },
    skip(value) { this.skipValue = value; return this; },
    limit(value) { this.limitValue = value; return this; },
    then(resolve, reject) { return Promise.resolve(items).then(resolve, reject); },
  };
}

test('public product listing always filters to active and returns the requested page', async () => {
  const originalFind = Product.find;
  const originalCountDocuments = Product.countDocuments;
  const originalAggregate = Review.aggregate;
  const query = findQuery([{ _id: 'product-id', name: 'Visible product' }]);
  let filterSeen;
  Product.find = (filter) => { filterSeen = filter; return query; };
  Product.countDocuments = async () => 51;
  Review.aggregate = async () => [{ _id: 'product-id', average: 4.26, count: 4 }];
  try {
    const res = response();
    await controller.list({
      query: { status: 'archived', page: '2', limit: '24', sort: 'priceAsc' },
    }, res, (error) => { throw error; });
    assert.equal(filterSeen.status, 'active');
    assert.deepEqual(query.sortValue, { price: 1 });
    assert.equal(query.skipValue, 24);
    assert.equal(query.limitValue, 24);
    assert.deepEqual(res.body, {
      items: [{ _id: 'product-id', name: 'Visible product', ratingSummary: { average: 4.3, count: 4 } }], total: 51, page: 2, pages: 3,
    });
  } finally {
    Product.find = originalFind;
    Product.countDocuments = originalCountDocuments;
    Review.aggregate = originalAggregate;
  }
});

test('staff product listing can filter sold products and clamps page size to 60', async () => {
  const originalFind = Product.find;
  const originalCountDocuments = Product.countDocuments;
  const originalAggregate = Review.aggregate;
  const query = findQuery([]);
  let filterSeen;
  Product.find = (filter) => { filterSeen = filter; return query; };
  Product.countDocuments = async () => 121;
  Review.aggregate = async () => [];
  try {
    const res = response();
    await controller.list({
      user: { role: 'inventory' },
      query: { status: 'sold', page: '3', limit: '1000' },
    }, res, (error) => { throw error; });
    assert.equal(filterSeen.status, 'sold');
    assert.equal(query.skipValue, 120);
    assert.equal(query.limitValue, 60);
    assert.equal(res.body.page, 3);
    assert.equal(res.body.pages, 3);
  } finally {
    Product.find = originalFind;
    Product.countDocuments = originalCountDocuments;
    Review.aggregate = originalAggregate;
  }
});

test('optional product auth only grants staff listing privileges for a valid staff token', async () => {
  const originalSecret = process.env.JWT_SECRET;
  const originalFindById = User.findById;
  process.env.JWT_SECRET = 'test-product-auth-secret';
  User.findById = async () => ({
    active: true,
    role: 'manager',
    tokenVersion: 0,
  });
  const next = () => undefined;
  try {
    const req = {
      cookies: {
        token: jwt.sign({ sub: 'staff-id', tokenVersion: 0 }, process.env.JWT_SECRET),
      },
    };
    await optionalAuth(req, {}, next);
    assert.equal(req.user.role, 'manager');

    const invalidReq = { cookies: { token: 'not-a-token' } };
    await optionalAuth(invalidReq, {}, next);
    assert.equal(invalidReq.user, undefined);
  } finally {
    User.findById = originalFindById;
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  }
});

test('public requests cannot retrieve archived products, but staff can', async () => {
  const originalFindOne = Product.findOne;
  const originalFindById = Product.findById;
  const originalAggregate = Review.aggregate;
  Product.findOne = async () => ({ status: 'archived', slug: 'archived-product' });
  Product.findById = async () => null;
  Review.aggregate = async () => [];
  try {
    const publicResponse = response();
    await controller.getOne({ params: { slug: 'archived-product' } }, publicResponse, (error) => { throw error; });
    assert.equal(publicResponse.statusCode, 404);
    assert.equal(publicResponse.body.message, 'Product not found');

    const staffResponse = response();
    await controller.getOne({
      params: { slug: 'archived-product' },
      user: { role: 'owner' },
    }, staffResponse, (error) => { throw error; });
    assert.equal(staffResponse.statusCode, 200);
    assert.equal(staffResponse.body.status, 'archived');
  } finally {
    Product.findOne = originalFindOne;
    Product.findById = originalFindById;
    Review.aggregate = originalAggregate;
  }
});
