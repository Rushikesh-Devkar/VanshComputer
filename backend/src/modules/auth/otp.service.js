const crypto = require('crypto');
const Otp = require('./otp.model');
const sms = require('../../utils/sms');

const OTP_LIFETIME_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const SEND_WINDOW_MS = 10 * 60 * 1000;
const MAX_SENDS_PER_WINDOW = 5;

function hashOtp(purpose, target, otp) {
  return crypto.createHash('sha256')
    .update(`${purpose}:${target}:${otp}:${process.env.JWT_SECRET || ''}`)
    .digest('hex');
}

function serviceError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

exports.sendOtp = async (purpose, target) => {
  const now = new Date();
  let record = await Otp.findOne({ purpose, target });
  if (record && now.getTime() - new Date(record.lastSentAt).getTime() < RESEND_COOLDOWN_MS) {
    throw serviceError(429, 'Please wait before requesting another code.');
  }
  const sendCount = record && now.getTime() - new Date(record.lastSentAt).getTime() < SEND_WINDOW_MS
    ? Number(record.sendCount || 1) + 1
    : 1;
  if (sendCount > MAX_SENDS_PER_WINDOW) {
    throw serviceError(429, 'Too many codes requested. Try again in 10 minutes.');
  }

  const otp = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const data = {
    otpHash: hashOtp(purpose, target, otp),
    expiresAt: new Date(now.getTime() + OTP_LIFETIME_MS),
    attempts: 0,
    lastSentAt: now,
    sendCount,
  };
  if (record) {
    Object.assign(record, data);
    await record.save();
  } else {
    record = await Otp.create({ purpose, target, ...data });
  }

  const delivered = await sms.sendSms(target, `Your Vansh Computer verification code is ${otp}. It expires in 10 minutes.`);
  if (!delivered) {
    await Otp.deleteOne({ _id: record._id });
    return false;
  }
  return true;
};

exports.verifyOtp = async (purpose, target, suppliedOtp) => {
  const record = await Otp.findOne({ purpose, target }).select('+otpHash');
  if (!record || record.expiresAt <= new Date()) {
    throw serviceError(400, 'This code is invalid or expired. Request a new code.');
  }
  if (record.attempts >= 5) {
    throw serviceError(429, 'Too many incorrect codes. Request a new code.');
  }

  record.attempts += 1;
  await record.save();
  const expected = Buffer.from(record.otpHash, 'hex');
  const actual = Buffer.from(hashOtp(purpose, target, String(suppliedOtp)), 'hex');
  const valid = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  if (!valid) {
    if (record.attempts >= 5) throw serviceError(429, 'Too many incorrect codes. Request a new code.');
    throw serviceError(400, 'The code is incorrect.');
  }
  await Otp.deleteOne({ _id: record._id });
  return true;
};

exports.constants = { OTP_LIFETIME_MS, RESEND_COOLDOWN_MS, SEND_WINDOW_MS, MAX_SENDS_PER_WINDOW };
