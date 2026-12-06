const mongoose = require('mongoose');
const cloudinary = require('../../config/cloudinary');
const Product = require('../products/product.model');
const Order = require('../orders/order.model');
const Review = require('./review.model');

const REVIEWS_REQUIRE_PURCHASE = process.env.REVIEWS_REQUIRE_PURCHASE !== 'false';
exports.REVIEWS_REQUIRE_PURCHASE = REVIEWS_REQUIRE_PURCHASE;

const validImage = (buf) => buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
  || buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  || buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP';
const uploadBuffer = (buffer) => new Promise((resolve, reject) => {
  cloudinary.assertConfigured();
  const stream = cloudinary.uploader.upload_stream({ folder: 'vansh-computer/reviews', resource_type: 'image', allowed_formats: ['jpg', 'png', 'webp'], transformation: [{ width: 1400, height: 1400, crop: 'limit' }] }, (err, result) => err ? reject(err) : resolve(result));
  stream.end(buffer);
});

exports.listPublic = async (req, res, next) => {
  try {
    const query = { status: 'approved' };
    if (req.query.product) {
      if (!mongoose.isValidObjectId(req.query.product)) return res.status(400).json({ message: 'Invalid product id' });
      query.product = req.query.product;
    }
    const limit = Math.min(Math.max(Number(req.query.limit) || 12, 1), 30);
    const reviews = await Review.find(query).sort({ createdAt: -1 }).limit(limit)
      .populate('product', 'name slug');
    res.json(reviews);
  } catch (error) { next(error); }
};

exports.mine = async (req, res, next) => {
  try {
    const productId = String(req.query.product || '');
    if (!mongoose.isValidObjectId(productId)) return res.status(400).json({ message: 'Invalid product id' });
    const review = await Review.findOne({ product: productId, customerAccount: req.user._id });
    res.json({ review: review || null });
  } catch (error) { next(error); }
};

async function saveCustomerReview(req, res, next, editById = false) {
  const uploaded = [];
  let replacedImageIds = [];
  try {
    const { productId, rating, text } = req.body;
    if (!mongoose.isValidObjectId(productId)) return res.status(400).json({ message: 'Product is required' });
    if (!Number.isInteger(Number(rating)) || Number(rating) < 1 || Number(rating) > 5) return res.status(400).json({ message: 'Choose a rating from 1 to 5 stars' });
    if (typeof text !== 'string' || !text.trim() || text.trim().length > 1200) return res.status(400).json({ message: 'Write a review (up to 1,200 characters)' });
    const product = await Product.findOne({ _id: productId, status: { $ne: 'archived' } }).select('_id');
    if (!product) return res.status(404).json({ message: 'Product not found' });
    const purchase = await Order.exists({
      customerAccount: req.user._id,
      status: 'delivered',
      'items.product': product._id,
    });
    if (REVIEWS_REQUIRE_PURCHASE && !purchase) {
      return res.status(403).json({ message: 'Only customers with a delivered order for this product can review it.' });
    }

    let existing;
    if (editById) {
      if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid review id' });
      existing = await Review.findOne({ _id: req.params.id, customerAccount: req.user._id });
      if (!existing) return res.status(404).json({ message: 'Review not found' });
      if (String(existing.product) !== String(product._id)) return res.status(400).json({ message: 'Review product cannot be changed' });
    } else {
      existing = await Review.findOne({ product: product._id, customerAccount: req.user._id });
    }

    const files = req.files || [];
    if (files.some((file) => !validImage(file.buffer))) return res.status(400).json({ message: 'Upload valid JPG, PNG or WebP images' });
    const images = files.length ? [] : (existing ? existing.images : []);
    for (const file of files) {
      const image = await uploadBuffer(file.buffer);
      uploaded.push(image);
      images.push({ url: image.secure_url, publicId: image.public_id });
    }
    if (files.length && existing) replacedImageIds = existing.images.map((image) => image.publicId).filter(Boolean);

    const values = {
      product: product._id,
      customerAccount: req.user._id,
      customerName: String(req.user.name || '').trim().slice(0, 80) || 'Customer',
      verifiedPurchase: !!purchase,
      rating: Number(rating),
      text: text.trim(),
      images,
      ...(existing ? { status: 'pending' } : {}),
    };
    let review;
    if (existing) {
      review = await Review.findOneAndUpdate(
        { _id: existing._id, customerAccount: req.user._id },
        { $set: values },
        { new: true, runValidators: true }
      );
    } else {
      try {
        review = await Review.create(values);
      } catch (error) {
        if (error.code !== 11000) throw error;
        review = await Review.findOneAndUpdate(
          { product: product._id, customerAccount: req.user._id },
          { $set: { ...values, status: 'pending' } },
          { new: true, runValidators: true }
        );
        if (!review) throw error;
      }
    }
    if (!review) {
      await Promise.allSettled(uploaded.map((image) => cloudinary.uploader.destroy(image.public_id)));
      return res.status(404).json({ message: 'Review not found' });
    }
    await Promise.allSettled(replacedImageIds.map((publicId) => cloudinary.uploader.destroy(publicId)));
    res.status(existing ? 200 : 201).json({
      message: existing ? 'Your review was updated and will be checked again before appearing.' : 'Thanks! Your review will appear after it has been approved.',
      reviewId: review._id,
      verifiedPurchase: review.verifiedPurchase,
    });
  } catch (error) {
    await Promise.allSettled(uploaded.map((image) => cloudinary.uploader.destroy(image.public_id)));
    return next(error);
  }
}

exports.submit = (req, res, next) => saveCustomerReview(req, res, next);
exports.updateMine = (req, res, next) => saveCustomerReview(req, res, next, true);

exports.listAdmin = async (req, res, next) => {
  try { res.json(await Review.find().sort({ createdAt: -1 }).limit(200).populate('product', 'name slug')); }
  catch (error) { next(error); }
};

exports.setStatus = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid review id' });
    if (!['pending', 'approved', 'rejected'].includes(req.body.status)) return res.status(400).json({ message: 'Invalid review status' });
    const review = await Review.findByIdAndUpdate(req.params.id, { status: req.body.status }, { new: true }).populate('product', 'name slug');
    if (!review) return res.status(404).json({ message: 'Review not found' });
    res.json(review);
  } catch (error) { next(error); }
};

exports.remove = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid review id' });
    const review = await Review.findByIdAndDelete(req.params.id);
    if (!review) return res.status(404).json({ message: 'Review not found' });
    await Promise.allSettled(review.images.map((image) => image.publicId && cloudinary.uploader.destroy(image.publicId)));
    res.json({ message: 'Review deleted' });
  } catch (error) { next(error); }
};
