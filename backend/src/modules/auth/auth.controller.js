const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const mongoose = require('mongoose');
const User = require('./user.model');
const { isProd } = require('../../config/env');

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

// User na mile tab bhi same time lage (email guess rokne ke liye)
const DUMMY_HASH = bcrypt.hashSync('dummy-password', 12);

const cookieOptions = () => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: isProd(),
  maxAge: 12 * 60 * 60 * 1000, // 12 ghante
});

function staffToken(user) {
  const issuedAt = Math.max(
    Math.floor(Date.now() / 1000),
    user.passwordChangedAt ? Math.floor(user.passwordChangedAt.getTime() / 1000) + 1 : 0
  );
  return jwt.sign({
    sub: user._id,
    role: user.role,
    tokenVersion: Number(user.tokenVersion || 0),
    iat: issuedAt,
  }, process.env.JWT_SECRET, { expiresIn: '12h' });
}

function publicStaff(user) {
  return { id: user._id, name: user.name, email: user.email, role: user.role, active: user.active };
}

exports.login = async (req, res, next) => {
  try {
    const { email, password } = loginSchema.parse(req.body);
    const user = await User.findOne({ email: email.toLowerCase() }).select('+passwordHash');
    const ok = await bcrypt.compare(password, user ? user.passwordHash : DUMMY_HASH);
    if (!user || !ok || !user.active || user.role === 'customer') {
      return res.status(401).json({ message: 'Email ya password galat hai' });
    }
    const token = staffToken(user);
    res.cookie('token', token, cookieOptions());
    res.json(publicStaff(user));
  } catch (e) { next(e); }
};

exports.logout = async (req, res, next) => {
  try {
    await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
  } catch (error) {
    return next(error);
  }
  res.clearCookie('token', { httpOnly: true, sameSite: 'lax', secure: isProd() });
  res.json({ message: 'Logged out' });
};

exports.me = (req, res) => {
  const u = req.user;
  res.json({ id: u._id, name: u.name, email: u.email, role: u.role });
};

exports.listStaff = async (req, res, next) => {
  try {
    const staff = await User.find({ role: { $ne: 'customer' } })
      .select('name email role active')
      .sort({ role: 1, name: 1 })
      .lean();
    res.json({ items: staff.map(publicStaff) });
  } catch (error) { next(error); }
};

exports.createStaff = async (req, res, next) => {
  try {
    const input = z.object({
      name: z.string().trim().min(2).max(100),
      email: z.string().trim().email().max(200).transform((value) => value.toLowerCase()),
      role: z.enum(['manager', 'sales', 'inventory']),
      temporaryPassword: z.string().min(10).max(100),
    }).strict().parse(req.body);
    const user = await User.create({
      name: input.name,
      email: input.email,
      role: input.role,
      passwordHash: await bcrypt.hash(input.temporaryPassword, 12),
      passwordChangedAt: new Date(),
    });
    res.status(201).json(publicStaff(user));
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'An account with this email already exists.' });
    next(error);
  }
};

exports.updateStaff = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Staff account not found.' });
    const input = z.object({
      role: z.enum(['owner', 'manager', 'sales', 'inventory']).optional(),
      active: z.boolean().optional(),
      temporaryPassword: z.string().min(10).max(100).optional(),
      logoutEverywhere: z.boolean().optional(),
    }).strict().refine((value) => Object.keys(value).length > 0, 'At least one change is required.').parse(req.body);
    const staff = await User.findById(req.params.id).select('+passwordHash');
    if (!staff || staff.role === 'customer') return res.status(404).json({ message: 'Staff account not found.' });

    const ownerWillLoseRole = staff.active && staff.role === 'owner' && input.role && input.role !== 'owner';
    const ownerWillBeDeactivated = staff.role === 'owner' && input.active === false && staff.active;
    if ((ownerWillLoseRole || ownerWillBeDeactivated) && await User.countDocuments({ role: 'owner', active: true }) <= 1) {
      return res.status(409).json({ message: 'The last active owner cannot be deactivated or demoted.' });
    }

    if (input.role) staff.role = input.role;
    if (input.active !== undefined) staff.active = input.active;
    if (input.temporaryPassword) {
      staff.passwordHash = await bcrypt.hash(input.temporaryPassword, 12);
      staff.passwordChangedAt = new Date();
      staff.tokenVersion = Number(staff.tokenVersion || 0) + 1;
    }
    if (input.logoutEverywhere) staff.tokenVersion = Number(staff.tokenVersion || 0) + 1;
    await staff.save();
    res.json(publicStaff(staff));
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'An account with this email already exists.' });
    next(error);
  }
};

exports.changePassword = async (req, res, next) => {
  try {
    const input = z.object({
      currentPassword: z.string().min(1).max(100),
      newPassword: z.string().min(10).max(100),
    }).strict().parse(req.body);
    const user = await User.findById(req.user._id).select('+passwordHash');
    if (!user || !user.active || user.role === 'customer') return res.status(401).json({ message: 'Login required' });
    if (!await bcrypt.compare(input.currentPassword, user.passwordHash)) {
      return res.status(400).json({ message: 'Current password is incorrect.' });
    }
    if (await bcrypt.compare(input.newPassword, user.passwordHash)) {
      return res.status(400).json({ message: 'New password must be different from your current password.' });
    }
    user.passwordHash = await bcrypt.hash(input.newPassword, 12);
    user.passwordChangedAt = new Date();
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    await user.save();
    res.cookie('token', staffToken(user), cookieOptions()).json({ message: 'Password changed. Other sessions have been signed out.' });
  } catch (error) { next(error); }
};

exports.logoutEverywhere = async (req, res, next) => {
  try {
    const user = await User.findByIdAndUpdate(
      req.user._id,
      { $inc: { tokenVersion: 1 } },
      { new: true }
    );
    if (!user) return res.status(401).json({ message: 'Login required' });
    res.clearCookie('token', { httpOnly: true, sameSite: 'lax', secure: isProd() });
    res.json({ message: 'All sessions have been signed out.' });
  } catch (error) { next(error); }
};

exports.cookieOptions = cookieOptions;
