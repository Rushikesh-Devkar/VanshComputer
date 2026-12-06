const mongoose = require('mongoose');
const { z } = require('zod');
const Coupon = require('./coupon.model');

const couponFields = {
  code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/).transform((value) => value.toUpperCase()),
  type: z.enum(['percent', 'flat']),
  value: z.number().finite().positive(),
  minOrder: z.number().finite().nonnegative().optional(),
  maxDiscount: z.number().finite().nonnegative().nullable().optional(),
  validFrom: z.string().datetime().transform((value) => new Date(value)).optional(),
  validTo: z.string().datetime().transform((value) => new Date(value)).nullable().optional(),
  usageLimit: z.number().int().positive().nullable().optional(),
  perUserLimit: z.number().int().positive().nullable().optional(),
  active: z.boolean().optional(),
};

function validateWindow(input) {
  if (input.validFrom && input.validTo && input.validTo < input.validFrom) {
    const error = new Error('Coupon end date must be on or after its start date.');
    error.status = 400;
    throw error;
  }
  if (input.type === 'percent' && input.value > 100) {
    const error = new Error('Percentage coupon value cannot exceed 100.');
    error.status = 400;
    throw error;
  }
}

exports.list = async (req, res, next) => {
  try {
    const coupons = await Coupon.find({}).sort({ createdAt: -1 }).lean();
    res.json({ items: coupons });
  } catch (error) { next(error); }
};

exports.create = async (req, res, next) => {
  try {
    const input = z.object({
      ...couponFields,
      code: couponFields.code,
      type: couponFields.type,
      value: couponFields.value,
    }).strict().parse(req.body);
    validateWindow(input);
    const coupon = await Coupon.create(input);
    res.status(201).json(coupon);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'A coupon with this code already exists.' });
    next(error);
  }
};

exports.update = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Coupon not found.' });
    const input = z.object(couponFields).partial().strict().refine((value) => Object.keys(value).length > 0, 'At least one coupon field is required.').parse(req.body);
    const coupon = await Coupon.findById(req.params.id);
    if (!coupon) return res.status(404).json({ message: 'Coupon not found.' });
    validateWindow({
      type: input.type || coupon.type,
      value: input.value ?? coupon.value,
      validFrom: input.validFrom ?? coupon.validFrom,
      validTo: input.validTo === undefined ? coupon.validTo : input.validTo,
    });
    Object.assign(coupon, input);
    await coupon.save();
    res.json(coupon);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'A coupon with this code already exists.' });
    next(error);
  }
};
