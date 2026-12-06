const test = require('node:test');
const assert = require('node:assert/strict');
const { errorHandler } = require('../src/middleware/error');

test('unhandled ReferenceError returns an error id and logs its message without request secrets', () => {
  const originalError = console.error;
  const logs = [];
  console.error = (...values) => logs.push(values.join(' '));
  try {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    const error = new ReferenceError('product ratingSummary is not defined');
    errorHandler(error, {
      method: 'GET',
      path: '/api/products',
      url: '/api/products?q=private-search',
      query: { token: 'query-secret' },
      headers: { authorization: 'Bearer header-secret' },
      body: { password: 'body-secret' },
    }, res, () => {});

    assert.equal(res.statusCode, 500);
    assert.equal(res.body.message, 'Something went wrong');
    assert.match(res.body.errorId, /^[a-f0-9]{8}$/);
    assert.ok(logs[0].includes(`Unhandled request error [${res.body.errorId}] GET /api/products ReferenceError: product ratingSummary is not defined`));
    assert.ok(logs.length <= 9);
    assert.ok(!logs.join('\n').includes('private-search'));
    assert.ok(!logs.join('\n').includes('query-secret'));
    assert.ok(!logs.join('\n').includes('header-secret'));
    assert.ok(!logs.join('\n').includes('body-secret'));
  } finally {
    console.error = originalError;
  }
});
