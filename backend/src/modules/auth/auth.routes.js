const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = require('express-rate-limit');
const { requireAuth, requireRole } = require('../../middleware/auth');
const c = require('./auth.controller');

const loginEmailIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}:${String(req.body && req.body.email || '').trim().toLowerCase()}`,
  message: { message: 'Bahut zyada login attempts, 15 minute baad try karo' },
});
const loginIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { message: 'Bahut zyada login attempts, 15 minute baad try karo' },
});

router.post('/login', loginIpLimiter, loginEmailIpLimiter, c.login);
router.post('/logout', requireAuth('staff'), c.logout);
router.get('/me', requireAuth('staff'), c.me);
router.get('/staff', requireAuth('staff'), requireRole('owner'), c.listStaff);
router.post('/staff', requireAuth('staff'), requireRole('owner'), c.createStaff);
router.patch('/staff/:id', requireAuth('staff'), requireRole('owner'), c.updateStaff);
router.post('/change-password', rateLimit({ windowMs: 15 * 60 * 1000, limit: 5 }), requireAuth('staff'), requireRole('owner', 'manager', 'sales', 'inventory'), c.changePassword);
router.post('/logout-everywhere', requireAuth('staff'), requireRole('owner', 'manager', 'sales', 'inventory'), c.logoutEverywhere);

module.exports = router;
