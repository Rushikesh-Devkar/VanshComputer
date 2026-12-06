const { z } = require('zod');
const { isMaharashtraPin } = require('../../utils/pincode');

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid product id');
exports.itemsSchema = z.array(z.object({ productId: objectId, quantity: z.number().int().min(1).max(10) }).strict()).min(1).max(20)
  .refine((items) => new Set(items.map((item) => item.productId)).size === items.length, 'Each product may appear only once');
exports.addressSchema = z.object({
  line1: z.string().trim().min(5).max(160),
  line2: z.string().trim().max(160).optional().default(''),
  city: z.string().trim().min(2).max(80),
  district: z.string().trim().min(2).max(80),
  state: z.string().trim().refine((value) => value.toLowerCase() === 'maharashtra', 'Delivery is available only within Maharashtra').transform(() => 'Maharashtra'),
  pinCode: z.string().trim().refine(isMaharashtraPin, 'Delivery is available only to Maharashtra PIN codes'),
}).strict();
exports.quoteAddressSchema = z.object({
  state: z.string().trim().refine((value) => value.toLowerCase() === 'maharashtra', 'Delivery is available only within Maharashtra'),
  pinCode: z.string().trim().optional().refine((value) => value == null || isMaharashtraPin(value), 'Delivery is available only to Maharashtra PIN codes'),
}).strict();
exports.customerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  phone: z.string().min(8).max(24).optional().default(''),
  email: z.string().max(200).optional().default(''),
  gstin: z.string().trim().max(20).optional().default(''),
  whatsappOptIn: z.boolean().optional().default(false),
}).strict();
exports.policyConsentSchema = z.object({
  termsAccepted: z.literal(true),
  policyVersion: z.string().trim().min(1).max(20),
}).strict();
exports.shippingSettingsSchema = z.object({
  maharashtraCharge: z.number().int().min(0).nullable().optional().default(null),
  freeDeliveryEnabled: z.boolean(),
  freeDeliveryMinimum: z.number().int().min(0).nullable(),
  freeDeliveryEndsAt: z.union([z.string().datetime().transform((value) => new Date(value)), z.null()]),
  returnPolicyText: z.string().trim().max(2000),
  returnAddress: z.string().trim().max(2000).optional().default(''),
  returnShippingDeduction: z.number().min(0).optional().default(0),
  gstin: z.string().trim().max(20).optional().default(''),
  sellerLegalName: z.string().trim().max(200).optional().default(''),
  sellerAddress: z.string().trim().max(1000).optional().default(''),
  sellerState: z.string().trim().min(1).max(80).optional().default('Maharashtra'),
  placeOfSupplyState: z.string().trim().min(1).max(80).optional().default('Maharashtra'),
  gstRate: z.number().min(0).max(100).nullable().optional().default(null),
  shippingGstRate: z.number().min(0).max(100).nullable().optional().default(null),
  returnsEnabled: z.boolean().default(false),
  returnWindowDays: z.number().int().min(0).max(90).nullable(),
  eligibleReasons: z.array(z.enum(['not_as_described', 'defective_or_not_working', 'damaged_in_transit', 'wrong_item'])).length(4),
  returnShippingMode: z.enum(['customer_ships', 'deduct_from_refund']),
  returnShippingCharge: z.number().min(0).nullable(),
  refundOriginalDelivery: z.boolean(),
  refundProcessingDays: z.number().int().min(0).max(90).nullable(),
  gstCalculationEnabled: z.boolean().optional().default(false),
}).strict().superRefine((settings, context) => {
  if (!settings.gstCalculationEnabled) return;
  for (const [field, value] of [
    ['sellerLegalName', settings.sellerLegalName],
    ['sellerAddress', settings.sellerAddress],
    ['gstin', settings.gstin],
  ]) {
    if (!value) context.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: 'Required when GST invoices are enabled.' });
  }
  if (settings.gstRate == null) context.addIssue({ code: z.ZodIssueCode.custom, path: ['gstRate'], message: 'A default GST rate is required when GST invoices are enabled.' });
});
exports.trackingSchema = z.object({
  orderNumber: z.string().trim().regex(/^VC\d{8}-[A-F\d]{8}$/i).optional(),
}).strict();
