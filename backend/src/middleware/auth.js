const jwt = require('jsonwebtoken');
const User = require('../modules/auth/user.model');

exports.optionalAuth = async (req, res, next) => {
  const token = req.cookies && req.cookies.token;
  if (!token) return next();
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch (_) {
    return next();
  }
  try {
    const user = await User.findById(payload.sub);
    if (
      user && user.active && ['owner', 'manager', 'inventory'].includes(user.role)
      && Number(payload.tokenVersion || 0) === Number(user.tokenVersion || 0)
      && !(user.passwordChangedAt && payload.iat * 1000 < user.passwordChangedAt.getTime())
    ) req.user = user;
    next();
  } catch (error) { next(error); }
};

exports.optionalCustomerAuth = async (req, res, next) => {
  const token = req.cookies && req.cookies.ctoken;
  if (!token) return next();
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch (_) {
    return next();
  }
  try {
    const user = await User.findById(payload.sub);
    if (
      user && user.active && user.role === 'customer'
      && Number(payload.tokenVersion || 0) === Number(user.tokenVersion || 0)
      && !(user.passwordChangedAt && payload.iat * 1000 < user.passwordChangedAt.getTime())
    ) req.user = user;
    next();
  } catch (error) { next(error); }
};

const authenticate = (kind = 'staff') => async (req, res, next) => {
  try {
    const token = req.cookies && req.cookies[kind === 'customer' ? 'ctoken' : 'token'];
    if (!token) return res.status(401).json({ message: 'Login required' });
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(payload.sub);
    if (!user || !user.active) return res.status(401).json({ message: 'Login required' });
    if (Number(payload.tokenVersion || 0) !== Number(user.tokenVersion || 0)) {
      return res.status(401).json({ message: 'Session revoked. Please sign in again.' });
    }
    if (user.passwordChangedAt && payload.iat * 1000 < user.passwordChangedAt.getTime()) {
      return res.status(401).json({ message: 'Password changed. Please sign in again.' });
    }
    req.user = user;
    next();
  } catch (e) {
    return res.status(401).json({ message: 'Session expired, dobara login karo' });
  }
};

// Existing staff routes use this directly; customer routes pass requireAuth('customer').
exports.requireAuth = (kind = 'staff', res, next) => {
  if (typeof kind !== 'string') return authenticate('staff')(kind, res, next);
  return authenticate(kind);
};

// Role ki permission backend mein check hoti hai, sirf button chhupana kaafi nahi
exports.requireRole = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res.status(403).json({ message: 'Aapko is kaam ki permission nahi hai' });
  }
  next();
};
