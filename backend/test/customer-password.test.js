const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../src/modules/auth/user.model');
const mailer = require('../src/utils/mailer');
const customer = require('../src/modules/auth/customer.controller');
const auth = require('../src/middleware/auth');
const customerRoutes = require('../src/modules/auth/customer.routes');
const authController = require('../src/modules/auth/auth.controller');
const { normalizeEnv } = require('../src/config/env');
const otpService = require('../src/modules/auth/otp.service');

const originalEnv = {};
for (const key of ['NODE_ENV', 'APP_BASE_URL', 'JWT_SECRET']) originalEnv[key] = process.env[key];
process.env.NODE_ENV = 'development';
process.env.APP_BASE_URL = 'https://shop.example.test/';
process.env.JWT_SECRET = 'unit-test-secret-that-is-long-enough';

const flushBackground = () => new Promise((resolve) => setTimeout(resolve, 25));
function response() {
  return {
    code: 200,
    body: null,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('Brevo API path sends the payload with a timeout and never logs secrets', async () => {
  const originalBrevoKey = process.env.BREVO_API_KEY;
  const originalMailFrom = process.env.MAIL_FROM;
  const originalWarn = console.warn;
  const originalFetch = global.fetch;
  const calls = [];
  const warnings = [];

  process.env.BREVO_API_KEY = 'test-brevo-key';
  process.env.MAIL_FROM = 'Vansh Computer <noreply@example.com>';
  console.warn = (...args) => warnings.push(args.join(' '));
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['api-key'], 'test-brevo-key');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.ok(options.signal instanceof AbortSignal);
    const body = JSON.parse(options.body);
    assert.equal(body.sender.name, 'Vansh Computer');
    assert.equal(body.sender.email, 'noreply@example.com');
    assert.deepEqual(body.to, [{ email: 'buyer@example.test' }]);
    assert.match(body.subject, /Reset your Vansh Computer password/i);
    assert.match(body.htmlContent, /Reset your password/);
    assert.match(body.textContent, /Use this link within 30 minutes/);
    return { ok: true, status: 201 };
  };

  try {
    assert.equal(mailer.isMailConfigured(), true);
    const sent = await mailer.sendMail({
      to: 'buyer@example.test',
      subject: 'Reset your Vansh Computer password',
      text: 'A password reset was requested. Use this link within 30 minutes:\n\nhttps://example.test/reset-password.html?token=secret-token\n\nIf you did not request this, ignore this email.',
      html: '<p>Use this link within 30 minutes: <a href="https://example.test/reset-password.html?token=secret-token">Reset your password</a></p>',
    });
    assert.equal(sent, true);
    assert.equal(calls.length, 1);
    assert.deepEqual(warnings, []);
  } finally {
    process.env.BREVO_API_KEY = originalBrevoKey;
    process.env.MAIL_FROM = originalMailFrom;
    console.warn = originalWarn;
    global.fetch = originalFetch;
  }
});

test('Brevo API failures log only the HTTP status and never leak secrets', async () => {
  const originalBrevoKey = process.env.BREVO_API_KEY;
  const originalMailFrom = process.env.MAIL_FROM;
  const originalWarn = console.warn;
  const originalFetch = global.fetch;
  const warnings = [];

  process.env.BREVO_API_KEY = 'test-brevo-key';
  process.env.MAIL_FROM = 'Vansh Computer <noreply@example.com>';
  console.warn = (...args) => warnings.push(args.join(' '));
  global.fetch = async () => ({ ok: false, status: 401, text: async () => 'Unauthorized' });

  try {
    const sent = await mailer.sendMail({
      to: 'buyer@example.test',
      subject: 'Reset your Vansh Computer password',
      text: 'A password reset was requested. Use this link within 30 minutes: https://example.test/reset-password.html?token=secret-token',
      html: '<p>Use this link within 30 minutes: https://example.test/reset-password.html?token=secret-token</p>',
    });
    assert.equal(sent, false);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /HTTP 401/);
    assert.doesNotMatch(warnings[0], /test-brevo-key|buyer@example.test|secret-token|noreply@example.com/);
  } finally {
    process.env.BREVO_API_KEY = originalBrevoKey;
    process.env.MAIL_FROM = originalMailFrom;
    console.warn = originalWarn;
    global.fetch = originalFetch;
  }
});

test('forgot-password persists only a hashed token and emails a base-URL link', async () => {
  const saved = [];
  const user = { email: 'buyer@example.test', name: 'Buyer <Customer>', async save() { saved.push({ ...this }); } };
  const originalFindOne = User.findOne;
  const originalRandomBytes = crypto.randomBytes;
  const originalIsConfigured = mailer.isMailConfigured;
  const originalSendMail = mailer.sendMail;
  const messages = [];
  const raw = Buffer.alloc(32, 0xab);
  User.findOne = () => ({ select: async () => user });
  crypto.randomBytes = (size) => size === 32 ? raw : originalRandomBytes(size);
  mailer.isMailConfigured = () => true;
  mailer.sendMail = async (mail) => { messages.push(mail); return true; };
  try {
    const res = response();
    await customer.forgotPassword({ body: { email: ' Buyer@Example.Test ' } }, res, (error) => { throw error; });
    assert.equal(res.code, 200);
    assert.equal(res.body.message, 'If an account exists for that email, we have sent a reset link. Check your inbox and spam folder.');
    await flushBackground();
    const rawToken = raw.toString('hex');
    assert.equal(saved.length, 1);
    assert.equal(user.resetTokenHash, crypto.createHash('sha256').update(rawToken).digest('hex'));
    assert.equal(user.resetTokenHash.includes(rawToken), false);
    assert.ok(user.resetTokenExpires > new Date());
    assert.ok(user.resetTokenExpires < new Date(Date.now() + 30 * 60 * 1000 + 1000));
    assert.equal(messages.length, 1);
    assert.match(messages[0].text, new RegExp(`https://shop\\.example\\.test/reset-password\\.html\\?token=${rawToken}`));
    assert.match(messages[0].html, /Buyer &lt;Customer&gt;/);
  } finally {
    User.findOne = originalFindOne;
    crypto.randomBytes = originalRandomBytes;
    mailer.isMailConfigured = originalIsConfigured;
    mailer.sendMail = originalSendMail;
  }
});

test('forgot-password is generic for unknown accounts and applies the per-email limit', async () => {
  const originalFindOne = User.findOne;
  let lookups = 0;
  User.findOne = () => ({ select: async () => { lookups++; return null; } });
  try {
    for (let index = 0; index < 4; index++) {
      const res = response();
      await customer.forgotPassword({ body: { email: 'missing-four@example.test' } }, res, (error) => { throw error; });
      assert.equal(res.code, 200);
      assert.equal(res.body.message, 'If an account exists for that email, we have sent a reset link. Check your inbox and spam folder.');
    }
    await flushBackground();
    assert.equal(lookups, 3);
  } finally { User.findOne = originalFindOne; }
});

test('production without SMTP does not log a reset link', async () => {
  const originalEnvValue = process.env.NODE_ENV;
  const originalFindOne = User.findOne;
  const originalIsConfigured = mailer.isMailConfigured;
  const originalWarn = mailer.warnMailNotConfigured;
  const originalInfo = console.info;
  const warnings = [];
  const infos = [];
  const user = { email: 'prod@example.test', async save() {} };
  process.env.NODE_ENV = 'production';
  User.findOne = () => ({ select: async () => user });
  mailer.isMailConfigured = () => false;
  mailer.warnMailNotConfigured = () => warnings.push('mail not configured, reset email not sent');
  console.info = (...args) => infos.push(args.join(' '));
  try {
    const res = response();
    await customer.forgotPassword({ body: { email: 'prod@example.test' } }, res, (error) => { throw error; });
    await flushBackground();
    assert.equal(res.code, 200);
    assert.deepEqual(warnings, ['mail not configured, reset email not sent']);
    assert.deepEqual(infos, []);
  } finally {
    process.env.NODE_ENV = originalEnvValue;
    User.findOne = originalFindOne;
    mailer.isMailConfigured = originalIsConfigured;
    mailer.warnMailNotConfigured = originalWarn;
    console.info = originalInfo;
  }
});

test('capitalized NODE_ENV production produces secure auth cookies', () => {
  const original = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'PRODUCTION';
    normalizeEnv();
    assert.equal(process.env.NODE_ENV, 'production');
    assert.equal(authController.cookieOptions().secure, true);
    assert.equal(customer.cookieOptions().secure, true);
  } finally {
    process.env.NODE_ENV = original;
    normalizeEnv();
  }
});

test('reset rejects weak, invalid, and expired tokens with generic errors', async () => {
  const originalFindOne = User.findOne;
  const queries = [];
  User.findOne = (query) => ({ select: async () => { queries.push(query); return null; } });
  try {
    const weak = response();
    let weakError;
    await customer.resetPassword({ body: { token: 'a'.repeat(64), password: 'short' } }, weak, (error) => { weakError = error; });
    assert.ok(weakError);
    assert.equal(weak.code, 200);
    const invalid = response();
    await customer.resetPassword({ body: { token: 'b'.repeat(64), password: 'long-password-123' } }, invalid, (error) => { throw error; });
    const expired = response();
    await customer.resetPassword({ body: { token: 'c'.repeat(64), password: 'long-password-123' } }, expired, (error) => { throw error; });
    assert.equal(invalid.code, 400);
    assert.equal(invalid.body.message, expired.body.message);
    assert.match(invalid.body.message, /invalid or expired/i);
    assert.ok(queries.every((query) => query.resetTokenExpires.$gt instanceof Date));
  } finally { User.findOne = originalFindOne; }
});

test('successful reset clears the token, hashes password, and sets passwordChangedAt', async () => {
  const raw = 'd'.repeat(64);
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  const originalFindOne = User.findOne;
  const originalIsConfigured = mailer.isMailConfigured;
  const originalSendMail = mailer.sendMail;
  const messages = [];
  const user = {
    resetTokenHash: hash,
    resetTokenExpires: new Date(Date.now() + 60000),
    passwordHash: 'old-hash',
    async save() {},
  };
  User.findOne = (query) => {
    assert.equal(query.resetTokenHash, hash);
    assert.ok(query.resetTokenExpires.$gt instanceof Date);
    return { select: async () => user.resetTokenHash === hash ? user : null };
  };
  mailer.isMailConfigured = () => true;
  mailer.sendMail = async (mail) => { messages.push(mail); return true; };
  try {
    const res = response();
    await customer.resetPassword({ body: { token: raw, password: 'new-strong-password' } }, res, (error) => { throw error; });
    await flushBackground();
    assert.equal(res.code, 200);
    assert.equal(user.resetTokenHash, undefined);
    assert.equal(user.resetTokenExpires, undefined);
    assert.ok(user.passwordChangedAt instanceof Date);
    assert.notEqual(user.passwordHash, 'old-hash');
    assert.equal(await bcrypt.compare('new-strong-password', user.passwordHash), true);
    assert.equal(messages.length, 1);
    assert.match(messages[0].subject, /password was changed/i);
    const reused = response();
    await customer.resetPassword({ body: { token: raw, password: 'another-strong-password' } }, reused, (error) => { throw error; });
    assert.equal(reused.code, 400);
  } finally {
    User.findOne = originalFindOne;
    mailer.isMailConfigured = originalIsConfigured;
    mailer.sendMail = originalSendMail;
  }
});

test('changing password rejects invalid credentials, rotates sessions, and keeps the current device signed in', async () => {
  const originalFindById = User.findById;
  const originalMailConfigured = mailer.isMailConfigured;
  const originalSendMail = mailer.sendMail;
  const user = {
    _id: 'customer-password-change',
    role: 'customer',
    active: true,
    email: 'password-change@example.test',
    passwordHash: await bcrypt.hash('current-password-123', 4),
    async save() {},
  };
  const query = {
    select: async () => user,
    then(resolve, reject) { return Promise.resolve(user).then(resolve, reject); },
  };
  User.findById = () => query;
  mailer.isMailConfigured = () => false;
  mailer.sendMail = async () => true;
  const before = Math.floor(Date.now() / 1000) - 10;
  const oldToken = jwt.sign({ sub: user._id, role: 'customer', iat: before }, process.env.JWT_SECRET);
  const createResponse = () => ({
    code: 200,
    body: null,
    cookies: {},
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
    cookie(name, value, options) { this.cookies[name] = { value, options }; return this; },
  });
  try {
    const wrongPassword = createResponse();
    await customer.changePassword({ user, body: { currentPassword: 'wrong-password', newPassword: 'new-password-123' } }, wrongPassword, (error) => { throw error; });
    assert.equal(wrongPassword.code, 400);
    assert.equal(wrongPassword.body.message, 'Current password is incorrect.');

    const unchangedPassword = createResponse();
    await customer.changePassword({ user, body: { currentPassword: 'current-password-123', newPassword: 'current-password-123' } }, unchangedPassword, (error) => { throw error; });
    assert.equal(unchangedPassword.code, 400);
    assert.match(unchangedPassword.body.message, /different from your current password/i);

    const changed = createResponse();
    await customer.changePassword({ user, body: { currentPassword: 'current-password-123', newPassword: 'new-password-123' } }, changed, (error) => { throw error; });
    assert.equal(changed.code, 200);
    assert.ok(user.passwordChangedAt instanceof Date);
    assert.equal(await bcrypt.compare('new-password-123', user.passwordHash), true);
    assert.ok(changed.cookies.ctoken);
    const freshToken = changed.cookies.ctoken.value;
    const freshPayload = jwt.verify(freshToken, process.env.JWT_SECRET);
    assert.ok(freshPayload.iat * 1000 > user.passwordChangedAt.getTime());

    let oldStatus, oldTokenAdvanced = false;
    await auth.requireAuth('customer')(
      { cookies: { ctoken: oldToken } },
      { status(code) { oldStatus = code; return this; }, json() { return this; } },
      () => { oldTokenAdvanced = true; }
    );
    assert.equal(oldStatus, 401);
    assert.equal(oldTokenAdvanced, false);

    let newTokenAdvanced = false;
    await auth.requireAuth('customer')(
      { cookies: { ctoken: freshToken } },
      { status(code) { return this; }, json() { return this; } },
      () => { newTokenAdvanced = true; }
    );
    assert.equal(newTokenAdvanced, true);
    await flushBackground();
  } finally {
    User.findById = originalFindById;
    mailer.isMailConfigured = originalMailConfigured;
    mailer.sendMail = originalSendMail;
  }
});

test('saved addresses normalize phones and enforce the five-address account limit', async () => {
  const User = require('../src/modules/auth/user.model');
  const savedUser = { addresses: [], async save() {} };
  const body = (index) => ({
    label: `Home ${index}`,
    name: 'Test Customer',
    phone: '09876543210',
    line1: `${index} Market Road`,
    line2: '',
    city: 'Pimpri',
    district: 'Pune',
    pinCode: '411018',
    isDefault: index === 1,
  });
  const response = () => ({
    code: 200,
    body: null,
    status(code) { this.code = code; return this; },
    json(value) { this.body = value; return this; },
  });

  for (let index = 1; index <= 5; index++) {
    const res = response();
    await customer.createAddress({ user: savedUser, body: body(index) }, res, (error) => { throw error; });
    assert.equal(res.code, 201);
  }
  assert.equal(savedUser.addresses.length, 5);
  assert.equal(savedUser.addresses[0].phone, '+919876543210');
  assert.equal(savedUser.addresses.filter((address) => address.isDefault).length, 1);

  const res = response();
  await customer.createAddress({ user: savedUser, body: body(6) }, res, (error) => { throw error; });
  assert.equal(res.code, 400);
  assert.equal(res.body.message, 'You can save up to 5 addresses.');
  assert.equal(savedUser.addresses.length, 5);

  await assert.rejects(
    new User({
      name: 'Test',
      email: 'addresses@example.test',
      passwordHash: 'hash',
      addresses: Array.from({ length: 6 }, (_, index) => ({
        ...body(index + 1),
        phone: '+919876543210',
      })),
    }).validate(),
    (error) => Boolean(error.errors.addresses)
  );

  const invalidPinResponse = response();
  let validationError;
  await customer.createAddress({ user: { addresses: [], async save() {} }, body: { ...body(1), pinCode: '110001' } }, invalidPinResponse, (error) => { validationError = error; });
  assert.equal(validationError.name, 'ZodError');
});

test('saved address update and delete cannot access another customer account address', async () => {
  let saves = 0;
  const user = {
    addresses: [{ _id: 'address-owned-by-user-one', label: 'Home', isDefault: true }],
    async save() { saves++; },
  };
  const body = {
    label: 'Updated',
    name: 'Test Customer',
    phone: '9876543210',
    line1: '12 Market Road',
    line2: '',
    city: 'Pimpri',
    district: 'Pune',
    pinCode: '411018',
    isDefault: true,
  };
  const response = () => ({
    code: 200,
    status(code) { this.code = code; return this; },
    json(value) { this.body = value; return this; },
  });

  const updateResponse = response();
  await customer.updateAddress({ user, params: { id: 'address-owned-by-user-two' }, body }, updateResponse, (error) => { throw error; });
  assert.equal(updateResponse.code, 404);
  const deleteResponse = response();
  await customer.deleteAddress({ user, params: { id: 'address-owned-by-user-two' } }, deleteResponse, (error) => { throw error; });
  assert.equal(deleteResponse.code, 404);
  assert.equal(user.addresses.length, 1);
  assert.equal(saves, 0);
});

test('register creates an unverified phone account and sends OTP and email verification', async () => {
  const originalCreate = User.create;
  const originalExists = User.exists;
  const originalSendOtp = otpService.sendOtp;
  const originalMailConfigured = mailer.isMailConfigured;
  const originalSendMail = mailer.sendMail;
  let created;
  const mails = [];
  User.create = async (value) => {
    created = { _id: 'registered-user', ...value, async save() {} };
    return created;
  };
  User.exists = async () => false;
  otpService.sendOtp = async (purpose, target) => {
    assert.equal(purpose, 'signup');
    assert.equal(target, '+919876543210');
    return true;
  };
  mailer.isMailConfigured = () => true;
  mailer.sendMail = async (mail) => { mails.push(mail); return true; };
  try {
    const res = {
      ...response(),
      cookie(name, value) { this.cookieValue = { name, value }; return this; },
    };
    await customer.register({ body: {
      name: 'Test User',
      email: 'new-user@example.test',
      phone: '09876543210',
      password: 'strong-password-123',
    } }, res, (error) => { throw error; });
    await flushBackground();
    assert.equal(res.code, 201);
    assert.equal(created.phone, '+919876543210');
    assert.equal(created.phoneVerifiedAt, undefined);
    assert.equal(res.body.phoneVerified, false);
    assert.equal(res.body.otpSent, true);
    assert.equal(res.cookieValue.name, 'ctoken');
    assert.equal(mails.length, 1);
    assert.match(mails[0].text, /verify-email\.html\?token=/);
    assert.ok(created.emailVerificationTokenHash);
    assert.doesNotMatch(mails[0].text, new RegExp(created.emailVerificationTokenHash));
  } finally {
    User.create = originalCreate;
    User.exists = originalExists;
    otpService.sendOtp = originalSendOtp;
    mailer.isMailConfigured = originalMailConfigured;
    mailer.sendMail = originalSendMail;
  }
});

test('phone verification marks only the authenticated account phone as verified', async () => {
  const originalVerify = otpService.verifyOtp;
  const user = { phone: '+919876543210', async save() {} };
  otpService.verifyOtp = async (purpose, target, otp) => {
    assert.equal(purpose, 'signup');
    assert.equal(target, user.phone);
    assert.equal(otp, '123456');
  };
  try {
    const res = response();
    await customer.verifyPhone({ user, body: { phone: '9876543210', otp: '123456' } }, res, (error) => { throw error; });
    assert.equal(res.body.phoneVerified, true);
    assert.ok(user.phoneVerifiedAt instanceof Date);
    const mismatch = response();
    await customer.verifyPhone({ user, body: { phone: '9876543211', otp: '123456' } }, mismatch, (error) => { throw error; });
    assert.equal(mismatch.code, 400);
  } finally { otpService.verifyOtp = originalVerify; }
});

test('password changes invalidate pre-change customer and staff sessions', async () => {
  const addressRoutes = customerRoutes.stack.filter((layer) => layer.route && layer.route.path.startsWith('/addresses'));
  assert.equal(addressRoutes.length, 4);
  assert.ok(addressRoutes.every((layer) => layer.route.stack.length === 3));
  const originalFindById = User.findById;
  const passwordChangedAt = new Date(Date.now());
  User.findById = async (id) => id === 'staff-id'
    ? { active: true, role: 'owner', passwordChangedAt }
    : { active: true, role: 'customer', passwordChangedAt };
  const oldToken = jwt.sign({ sub: 'customer-id', role: 'customer', iat: Math.floor((passwordChangedAt.getTime() - 5000) / 1000) }, process.env.JWT_SECRET);
  const staffToken = jwt.sign({ sub: 'staff-id', role: 'owner', iat: Math.floor((passwordChangedAt.getTime() - 5000) / 1000) }, process.env.JWT_SECRET);
  try {
    let customerStatus;
    await auth.requireAuth('customer')({ cookies: { ctoken: oldToken } }, { status(code) { customerStatus = code; return this; }, json() { return this; } }, () => {});
    assert.equal(customerStatus, 401);
    let staffAdvanced = false;
    await auth.requireAuth('staff')({ cookies: { token: staffToken } }, { status(code) { return this; }, json() { return this; } }, () => { staffAdvanced = true; });
    assert.equal(staffAdvanced, false);
  } finally { User.findById = originalFindById; }
});

test('staff owner guard prevents deactivating or demoting the last active owner', async () => {
  const originalFindById = User.findById;
  const originalCountDocuments = User.countDocuments;
  const owner = {
    _id: '0123456789abcdef01234567',
    role: 'owner',
    active: true,
    async save() { throw new Error('last owner must not be changed'); },
  };
  User.findById = () => ({
    select() { return this; },
    then(resolve, reject) { return Promise.resolve(owner).then(resolve, reject); },
  });
  User.countDocuments = async () => 1;
  try {
    for (const body of [{ active: false }, { role: 'manager' }]) {
      const res = response();
      await authController.updateStaff({ params: { id: owner._id }, body }, res, (error) => { throw error; });
      assert.equal(res.code, 409);
      assert.match(res.body.message, /last active owner/i);
      assert.equal(owner.role, 'owner');
      assert.equal(owner.active, true);
    }
  } finally {
    User.findById = originalFindById;
    User.countDocuments = originalCountDocuments;
  }
});

test('staff role checks and token revocation reject unauthorized or stale sessions', async () => {
  const originalFindById = User.findById;
  const currentUser = { _id: 'staff-token-user', role: 'owner', active: true, tokenVersion: 4 };
  User.findById = async () => currentUser;
  try {
    let managerAdvanced = false;
    let managerStatus;
    auth.requireRole('owner')(
      { user: { role: 'manager' } },
      { status(code) { managerStatus = code; return this; }, json() { return this; } },
      () => { managerAdvanced = true; }
    );
    assert.equal(managerStatus, 403);
    assert.equal(managerAdvanced, false);

    const staleToken = jwt.sign({ sub: currentUser._id, role: 'owner', tokenVersion: 3 }, process.env.JWT_SECRET);
    let staleStatus;
    let staleAdvanced = false;
    await auth.requireAuth('staff')(
      { cookies: { token: staleToken } },
      { status(code) { staleStatus = code; return this; }, json() { return this; } },
      () => { staleAdvanced = true; }
    );
    assert.equal(staleStatus, 401);
    assert.equal(staleAdvanced, false);

    const currentToken = jwt.sign({ sub: currentUser._id, role: 'owner', tokenVersion: 4 }, process.env.JWT_SECRET);
    let currentAdvanced = false;
    await auth.requireAuth('staff')(
      { cookies: { token: currentToken } },
      { status(code) { return this; }, json() { return this; } },
      () => { currentAdvanced = true; }
    );
    assert.equal(currentAdvanced, true);
  } finally { User.findById = originalFindById; }
});

test('staff login is limited by email and IP with a higher shared IP ceiling', () => {
  const authRoutes = require('../src/modules/auth/auth.routes');
  const loginRoute = authRoutes.stack.find((layer) => layer.route && layer.route.path === '/login').route;
  const limiters = loginRoute.stack.filter((layer) => typeof layer.handle.resetKey === 'function');
  assert.equal(limiters.length, 2);
});

test('forgot-password IP limiter returns 429 after five requests', async () => {
  const app = express();
  app.set('trust proxy', 'loopback');
  app.use(express.json());
  app.use('/api/customer', customerRoutes);
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const originalFindOne = User.findOne;
  User.findOne = () => ({ select: async () => null });
  const address = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
  try {
    const statuses = [];
    for (let index = 0; index < 6; index++) {
      const result = await fetch(`http://127.0.0.1:${server.address().port}/api/customer/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': address },
        body: JSON.stringify({ email: `rate-${address}@example.test` }),
      });
      statuses.push(result.status);
      await result.arrayBuffer();
    }
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
  } finally {
    User.findOne = originalFindOne;
    await new Promise((resolve) => server.close(resolve));
  }
});

test.after(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});
