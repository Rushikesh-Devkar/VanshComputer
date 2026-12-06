const test = require('node:test');
const assert = require('node:assert/strict');
const Otp = require('../src/modules/auth/otp.model');
const otpService = require('../src/modules/auth/otp.service');
const sms = require('../src/utils/sms');

function installOtpMemory() {
  const original = {
    findOne: Otp.findOne,
    create: Otp.create,
    deleteOne: Otp.deleteOne,
  };
  let record = null;
  Otp.findOne = (filter) => {
    const result = record && record.purpose === filter.purpose && record.target === filter.target ? record : null;
    const query = {
      select() { return query; },
      then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
    };
    return query;
  };
  Otp.create = async (value) => {
    record = { ...value, _id: 'otp-test-id', async save() {} };
    return record;
  };
  Otp.deleteOne = async ({ _id }) => {
    if (record && record._id === _id) record = null;
    return { deletedCount: 1 };
  };
  return {
    get record() { return record; },
    set record(value) { record = value; },
    restore() {
      Otp.findOne = original.findOne;
      Otp.create = original.create;
      Otp.deleteOne = original.deleteOne;
    },
  };
}

test('OTP send stores only a hash and correct code verifies successfully', async () => {
  const memory = installOtpMemory();
  const originalSendSms = sms.sendSms;
  const sent = [];
  sms.sendSms = async (phone, message) => { sent.push({ phone, message }); return true; };
  try {
    assert.equal(await otpService.sendOtp('signup', '+919876543210'), true);
    const code = sent[0].message.match(/\b\d{6}\b/)[0];
    assert.equal(sent[0].phone, '+919876543210');
    assert.notEqual(memory.record.otpHash, code);
    assert.equal(memory.record.attempts, 0);
    assert.ok(memory.record.expiresAt > new Date());
    await assert.rejects(otpService.verifyOtp('signup', '+919876543210', '111111'), { status: 400 });
    assert.equal(memory.record.attempts, 1);
    assert.equal(await otpService.verifyOtp('signup', '+919876543210', code), true);
    assert.equal(memory.record, null);
  } finally {
    sms.sendSms = originalSendSms;
    memory.restore();
  }
});

test('OTP expiry, five-attempt lockout, and 60-second resend cooldown are enforced', async () => {
  const memory = installOtpMemory();
  const originalSendSms = sms.sendSms;
  const sent = [];
  sms.sendSms = async (_phone, message) => { sent.push(message); return true; };
  try {
    await otpService.sendOtp('signup', '+919876543210');
    await assert.rejects(otpService.sendOtp('signup', '+919876543210'), { status: 429 });
    assert.equal(sent.length, 1);

    memory.record.expiresAt = new Date(Date.now() - 1);
    await assert.rejects(otpService.verifyOtp('signup', '+919876543210', '123456'), { status: 400 });
    memory.record.expiresAt = new Date(Date.now() + 600000);
    for (let attempt = 0; attempt < 4; attempt++) {
      await assert.rejects(otpService.verifyOtp('signup', '+919876543210', '111111'), { status: 400 });
    }
    await assert.rejects(otpService.verifyOtp('signup', '+919876543210', '111111'), { status: 429 });
    await assert.rejects(otpService.verifyOtp('signup', '+919876543210', '123456'), { status: 429 });
  } finally {
    sms.sendSms = originalSendSms;
    memory.restore();
  }
});

test('SMS providers use the DLT template and never log production OTPs', async () => {
  const saved = {
    nodeEnv: process.env.NODE_ENV,
    provider: process.env.SMS_PROVIDER,
    template: process.env.SMS_TEMPLATE_ID,
    authKey: process.env.MSG91_AUTH_KEY,
  };
  const originalFetch = global.fetch;
  const originalInfo = console.info;
  const originalWarn = console.warn;
  const calls = [];
  const logs = [];
  process.env.NODE_ENV = 'production';
  process.env.SMS_PROVIDER = 'msg91';
  process.env.SMS_TEMPLATE_ID = 'dlt-template-123';
  process.env.MSG91_AUTH_KEY = 'test-key';
  console.info = (...args) => logs.push(args.join(' '));
  console.warn = (...args) => logs.push(args.join(' '));
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200 };
  };
  try {
    assert.equal(await sms.sendSms('+919876543210', 'Your Vansh Computer verification code is 123456.'), true);
    assert.equal(calls[0].url, 'https://control.msg91.com/api/v5/flow/');
    const payload = JSON.parse(calls[0].options.body);
    assert.equal(payload.template_id, 'dlt-template-123');
    assert.equal(payload.recipients[0].VAR1, '123456');
    assert.equal(logs.join(' '), '');
  } finally {
    global.fetch = originalFetch;
    console.info = originalInfo;
    console.warn = originalWarn;
    for (const [key, value] of Object.entries({
      NODE_ENV: saved.nodeEnv,
      SMS_PROVIDER: saved.provider,
      SMS_TEMPLATE_ID: saved.template,
      MSG91_AUTH_KEY: saved.authKey,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
