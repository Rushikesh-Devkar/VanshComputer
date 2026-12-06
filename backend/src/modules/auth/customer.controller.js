const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const User = require('./user.model');
const crypto = require('crypto');
const mailer = require('../../utils/mailer');
const { escapeHtml } = require('../../utils/ownerAlerts');
const { isProd } = require('../../config/env');
const { addressSchema } = require('../orders/schemas');
const { normalizeIndianPhone } = require('../../utils/phone');
const otpService = require('./otp.service');
const DUMMY_HASH = bcrypt.hashSync('dummy-password', 12);
const emailResetAttempts = new Map();
const RESET_RESPONSE = 'If an account exists for that email, we have sent a reset link. Check your inbox and spam folder.';

const credentials = z.object({
  email: z.string().trim().email().max(200).transform((value) => value.toLowerCase()),
  password: z.string().min(10).max(100),
}).strict();
const loginCredentials = credentials.extend({ password: z.string().min(1).max(100) });
const emailInput = z.object({ email: z.string().trim().email().max(200).transform((value) => value.toLowerCase()) }).strict();
const newPasswordInput = z.string().min(10).max(100);
const cookieOptions = () => ({ httpOnly: true, sameSite: 'lax', secure: isProd(), maxAge: 12 * 60 * 60 * 1000 });
const customerToken = (user) => {
  const issuedAt = Math.max(
    Math.floor(Date.now() / 1000),
    user.passwordChangedAt ? Math.floor(user.passwordChangedAt.getTime() / 1000) + 1 : 0
  );
  return jwt.sign({ sub: user._id, role: user.role, tokenVersion: Number(user.tokenVersion || 0), iat: issuedAt }, process.env.JWT_SECRET, { expiresIn: '12h' });
};
const publicAccount = (user) => ({
  id: user._id,
  name: user.name,
  email: user.email,
  emailVerified: Boolean(user.emailVerifiedAt),
  phone: user.phone || '',
  phoneVerified: Boolean(user.phoneVerifiedAt),
});

async function sendEmailVerification(user) {
  const rawToken = crypto.randomBytes(32).toString('hex');
  user.emailVerificationTokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  user.emailVerificationTokenExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await user.save();

  const baseUrl = String(process.env.APP_BASE_URL || 'http://localhost:4000').trim().replace(/\/+$/, '');
  const link = `${baseUrl}/verify-email.html?token=${rawToken}`;
  if (!mailer.isMailConfigured()) {
    if (isProd()) mailer.warnMailNotConfigured();
    else console.info('Development-only email verification link:', link);
    return false;
  }
  const safeName = escapeHtml(user.name || '');
  const safeLink = escapeHtml(link);
  const sent = await mailer.sendMail({
    to: user.email,
    subject: 'Verify your Vansh Computer email',
    text: `Verify your email address within 24 hours:\n\n${link}`,
    html: `<p>Hello${safeName ? ` ${safeName}` : ''},</p><p><a href="${safeLink}">Verify your email address</a></p><p>This link expires in 24 hours.</p>`,
  });
  if (!sent) console.warn('Email verification message was not sent.');
  return sent;
}

function normalizeOtpPhone(value) {
  const phone = normalizeIndianPhone(value);
  if (!phone) {
    const error = new Error('Enter a valid Indian mobile number.');
    error.status = 400;
    throw error;
  }
  return phone;
}

exports.register = async (req, res, next) => {
  try {
    const input = credentials.extend({
      name: z.string().trim().min(2).max(100),
      phone: z.string().trim().min(8).max(24),
    }).parse(req.body);
    if (await User.exists({ email: input.email })) return res.status(409).json({ message: 'An account with this email already exists. Sign in instead.' });
    const phone = normalizeOtpPhone(input.phone);
    const user = await User.create({ name: input.name, email: input.email, phone, passwordHash: await bcrypt.hash(input.password, 12), role: 'customer' });
    const token = customerToken(user);
    const otpSent = await otpService.sendOtp('signup', phone);
    await sendEmailVerification(user);
    res.cookie('ctoken', token, cookieOptions()).status(201).json({ ...publicAccount(user), otpSent, verificationRequired: true });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'An account with this email already exists. Sign in instead.' });
    next(error);
  }
};

exports.login = async (req, res, next) => {
  try {
    const input = loginCredentials.parse(req.body);
    const user = await User.findOne({ email: input.email, role: 'customer' }).select('+passwordHash');
    const ok = await bcrypt.compare(input.password, user ? user.passwordHash : DUMMY_HASH);
    if (!user || !ok || !user.active) return res.status(401).json({ message: 'Email or password is incorrect.' });
    const token = customerToken(user);
    let otpSent = false;
    if (!user.phoneVerifiedAt && user.phone) {
      try { otpSent = await otpService.sendOtp('signup', user.phone); }
      catch (error) {
        if (error.status !== 429) throw error;
      }
    }
    res.cookie('ctoken', token, cookieOptions()).json({ ...publicAccount(user), otpSent, verificationRequired: !user.phoneVerifiedAt });
  } catch (error) { next(error); }
};

exports.logout = (req, res) => { res.clearCookie('ctoken', { httpOnly: true, sameSite: 'lax', secure: isProd() }); res.json({ message: 'Logged out' }); };
exports.sendPhoneOtp = async (req, res, next) => {
  try {
    const input = z.object({ phone: z.string().trim().min(8).max(24).optional() }).strict().parse(req.body);
    const user = req.user;
    if (user.phoneVerifiedAt) return res.status(409).json({ message: 'This phone number is already verified.' });
    const phone = input.phone ? normalizeOtpPhone(input.phone) : normalizeOtpPhone(user.phone);
    if (user.phone && phone !== user.phone && user.phoneVerifiedAt) {
      return res.status(400).json({ message: 'A verified phone number cannot be changed here.' });
    }
    user.phone = phone;
    await user.save();
    const sent = await otpService.sendOtp('signup', phone);
    res.json({ sent, message: sent ? 'Verification code sent.' : 'SMS could not be sent. Please try again later.' });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'That phone number is already linked to another account.' });
    next(error);
  }
};

exports.verifyPhone = async (req, res, next) => {
  try {
    const input = z.object({ phone: z.string().trim().min(8).max(24), otp: z.string().regex(/^\d{6}$/) }).strict().parse(req.body);
    const phone = normalizeOtpPhone(input.phone);
    const user = req.user;
    if (!user.phone || user.phone !== phone) return res.status(400).json({ message: 'This code does not match your account phone number.' });
    await otpService.verifyOtp('signup', phone, input.otp);
    user.phoneVerifiedAt = new Date();
    await user.save();
    res.json({ ...publicAccount(user), message: 'Phone number verified.' });
  } catch (error) { next(error); }
};

exports.sendEmailVerification = async (req, res, next) => {
  try {
    if (req.user.emailVerifiedAt) return res.json({ message: 'Email address is already verified.' });
    const sent = await sendEmailVerification(req.user);
    res.json({ sent, message: sent ? 'Verification email sent.' : 'Email could not be sent. Please try again later.' });
  } catch (error) { next(error); }
};

exports.verifyEmail = async (req, res, next) => {
  try {
    const { token } = z.object({ token: z.string().min(32).max(200) }).strict().parse(req.body);
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const user = await User.findOne({
      emailVerificationTokenHash: hash,
      emailVerificationTokenExpires: { $gt: new Date() },
    }).select('+emailVerificationTokenHash +emailVerificationTokenExpires');
    if (!user) return res.status(400).json({ message: 'This verification link is invalid or expired.' });
    user.emailVerifiedAt = new Date();
    user.emailVerificationTokenHash = undefined;
    user.emailVerificationTokenExpires = undefined;
    await user.save();
    res.json({ message: 'Email address verified.' });
  } catch (error) { next(error); }
};
exports.changePassword = async (req, res, next) => {
  try {
    const input = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(10).max(100) }).strict().parse(req.body);
    const user = await User.findById(req.user._id).select('+passwordHash');
    if (!user) return res.status(401).json({ message: 'Login required' });
    if (!await bcrypt.compare(input.currentPassword, user.passwordHash)) return res.status(400).json({ message: 'Current password is incorrect.' });
    if (await bcrypt.compare(input.newPassword, user.passwordHash)) return res.status(400).json({ message: 'Choose a new password different from your current password.' });
    user.passwordHash = await bcrypt.hash(input.newPassword, 12);
    user.passwordChangedAt = new Date();
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    await user.save();
    const token = customerToken(user);
    res.cookie('ctoken', token, cookieOptions()).json({ message: 'Password updated.' });
    setImmediate(() => sendPasswordChangedEmail(user).catch(() => console.warn('Password confirmation email failed.')));
  } catch (error) { next(error); }
};
exports.forgotPassword = async (req, res, next) => {
  try {
    const input = z.union([
      emailInput,
      z.object({ phone: z.string().trim().min(8).max(24) }).strict(),
    ]).parse(req.body);
    if ('phone' in input) {
      const phone = normalizeOtpPhone(input.phone);
      const user = await User.findOne({ phone, role: 'customer' });
      if (user) {
        try { await otpService.sendOtp('password_reset', phone); }
        catch (error) {
          if (error.status !== 429) console.warn('Phone password reset code could not be sent.');
        }
      }
      return res.json({ message: RESET_RESPONSE });
    }
    const { email } = input;
    const now = Date.now();
    for (const [key, entry] of emailResetAttempts) if (entry.expiresAt <= now) emailResetAttempts.delete(key);
    const attempt = emailResetAttempts.get(email);
    if (attempt && attempt.count >= 3 && attempt.expiresAt > now) return res.json({ message: RESET_RESPONSE });
    if (emailResetAttempts.size > 10000) emailResetAttempts.clear();
    emailResetAttempts.set(email, attempt && attempt.expiresAt > now
      ? { count: attempt.count + 1, expiresAt: attempt.expiresAt }
      : { count: 1, expiresAt: now + 60 * 60 * 1000 });
    res.json({ message: RESET_RESPONSE });
    setImmediate(() => processForgotPassword(email));
  } catch (error) { next(error); }
};

async function processForgotPassword(email) {
  try {
    const user = await User.findOne({ email, role: 'customer' }).select('+resetTokenHash +resetTokenExpires');
    if (!user) return;
    const token = crypto.randomBytes(32).toString('hex');
    user.resetTokenHash = crypto.createHash('sha256').update(token).digest('hex');
    user.resetTokenExpires = new Date(Date.now() + 30 * 60 * 1000);
    await user.save();
    const baseUrl = String(process.env.APP_BASE_URL || 'http://localhost:4000').trim().replace(/\/+$/, '');
    const link = `${baseUrl}/reset-password.html?token=${token}`;
    if (mailer.isMailConfigured()) {
      const safeName = escapeHtml(user.name || '');
      const safeLink = escapeHtml(link);
      const sent = await mailer.sendMail({
        to: user.email,
        subject: 'Reset your Vansh Computer password',
        text: `A password reset was requested for your Vansh Computer account. Use this link within 30 minutes:\n\n${link}\n\nIf you did not request this, ignore this email.`,
        html: `<p>A password reset was requested for your Vansh Computer account${safeName ? `, ${safeName}` : ''}.</p><p><a href="${safeLink}">Reset your password</a></p><p>This link is valid for 30 minutes.</p><p>If you did not request this, ignore this email.</p>`,
      });
      if (!sent) console.warn('Password reset email was not sent.');
    } else if (isProd()) {
      mailer.warnMailNotConfigured();
    } else {
      console.info('Development-only password reset link:', link);
    }
  } catch (_) {
    console.warn('Password reset processing failed.');
  }
}

async function sendPasswordChangedEmail(user) {
  if (!mailer.isMailConfigured()) {
    if (isProd()) mailer.warnMailNotConfigured();
    return;
  }
  await mailer.sendMail({
    to: user.email,
    subject: 'Your Vansh Computer password was changed',
    text: 'The password for your Vansh Computer account was changed. If you did not make this change, contact Vansh Computer support.',
    html: '<p>The password for your Vansh Computer account was changed.</p><p>If you did not make this change, contact Vansh Computer support.</p>',
  });
}
exports.resetPassword = async (req, res, next) => {
  try {
    const input = z.object({ token: z.string().min(32).max(200), password: newPasswordInput }).strict().parse(req.body);
    const hash = crypto.createHash('sha256').update(input.token).digest('hex');
    const user = await User.findOne({ role: 'customer', resetTokenHash: hash, resetTokenExpires: { $gt: new Date() } }).select('+resetTokenHash +resetTokenExpires +passwordHash');
    if (!user) return res.status(400).json({ message: 'This reset link is invalid or expired. Request a new one and try again.' });
    user.passwordHash = await bcrypt.hash(input.password, 12);
    user.passwordChangedAt = new Date();
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    user.resetTokenHash = undefined;
    user.resetTokenExpires = undefined;
    await user.save();
    res.json({ message: 'Password reset. You can sign in now.' });
    setImmediate(() => sendPasswordChangedEmail(user).catch(() => console.warn('Password confirmation email failed.')));
  } catch (error) { next(error); }
};

exports.resetPasswordByPhone = async (req, res, next) => {
  try {
    const input = z.object({
      phone: z.string().trim().min(8).max(24),
      otp: z.string().regex(/^\d{6}$/),
      password: newPasswordInput,
    }).strict().parse(req.body);
    const phone = normalizeOtpPhone(input.phone);
    await otpService.verifyOtp('password_reset', phone, input.otp);
    const user = await User.findOne({ phone, role: 'customer' }).select('+passwordHash');
    if (!user) return res.status(400).json({ message: 'This code is invalid or expired. Request a new code.' });
    if (await bcrypt.compare(input.password, user.passwordHash)) {
      return res.status(400).json({ message: 'Choose a password different from your current password.' });
    }
    user.passwordHash = await bcrypt.hash(input.password, 12);
    user.passwordChangedAt = new Date();
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    user.resetTokenHash = undefined;
    user.resetTokenExpires = undefined;
    await user.save();
    res.json({ message: 'Password reset. You can sign in now.' });
    setImmediate(() => sendPasswordChangedEmail(user).catch(() => console.warn('Password confirmation email failed.')));
  } catch (error) { next(error); }
};

exports.me = (req, res) => res.json(publicAccount(req.user));

exports.cookieOptions = cookieOptions;

exports.update = async (req, res, next) => {
  try {
    const { name } = z.object({ name: z.string().trim().min(2).max(100) }).strict().parse(req.body);
    req.user.name = name;
    await req.user.save();
    res.json(publicAccount(req.user));
  } catch (error) { next(error); }
};

const savedAddressInput = z.object({
  label: z.string().trim().min(1).max(40),
  name: z.string().trim().min(2).max(100),
  phone: z.string().trim().min(8).max(24),
  line1: z.string(),
  line2: z.string().optional().default(''),
  city: z.string(),
  district: z.string(),
  pinCode: z.string(),
  isDefault: z.boolean().optional().default(false),
}).strict();

function parseSavedAddress(body) {
  const input = savedAddressInput.parse(body);
  const phone = normalizeIndianPhone(input.phone);
  if (!phone) {
    const error = new Error('Enter a valid Indian mobile number.');
    error.status = 400;
    throw error;
  }
  const address = addressSchema.parse({
    line1: input.line1,
    line2: input.line2,
    city: input.city,
    district: input.district,
    state: 'Maharashtra',
    pinCode: input.pinCode,
  });
  return { ...input, ...address, phone };
}

function findSavedAddress(user, id) {
  return user.addresses?.find((entry) => String(entry._id || entry.id) === String(id));
}

function makeDefault(user, address) {
  for (const entry of user.addresses) {
    entry.isDefault = entry === address || String(entry._id || entry.id) === String(address._id || address.id);
  }
  address.isDefault = true;
}

exports.listAddresses = (req, res) => {
  res.json({ items: (req.user.addresses || []).map((address) => address.toObject ? address.toObject() : address) });
};

exports.createAddress = async (req, res, next) => {
  try {
    const input = parseSavedAddress(req.body);
    req.user.addresses ||= [];
    if (req.user.addresses.length >= 5) {
      return res.status(400).json({ message: 'You can save up to 5 addresses.' });
    }
    const address = { ...input };
    req.user.addresses.push(address);
    const created = req.user.addresses[req.user.addresses.length - 1];
    if (input.isDefault || req.user.addresses.length === 1) makeDefault(req.user, created);
    await req.user.save();
    res.status(201).json({ item: created.toObject ? created.toObject() : created });
  } catch (error) { next(error); }
};

exports.updateAddress = async (req, res, next) => {
  try {
    const input = parseSavedAddress(req.body);
    const address = findSavedAddress(req.user, req.params.id);
    if (!address) return res.status(404).json({ message: 'Address not found.' });
    Object.assign(address, input);
    if (input.isDefault) makeDefault(req.user, address);
    await req.user.save();
    res.json({ item: address.toObject ? address.toObject() : address });
  } catch (error) { next(error); }
};

exports.deleteAddress = async (req, res, next) => {
  try {
    const address = findSavedAddress(req.user, req.params.id);
    if (!address) return res.status(404).json({ message: 'Address not found.' });
    const wasDefault = address.isDefault;
    req.user.addresses.pull ? req.user.addresses.pull(address._id) : req.user.addresses.splice(req.user.addresses.indexOf(address), 1);
    if (wasDefault && req.user.addresses.length) makeDefault(req.user, req.user.addresses[0]);
    await req.user.save();
    res.json({ message: 'Address deleted.' });
  } catch (error) { next(error); }
};
