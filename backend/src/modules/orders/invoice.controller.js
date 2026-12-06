const Order = require('./order.model');
const invoiceService = require('./invoice.service');

const invoiceStatuses = ['paid', 'processing', 'shipped', 'out_for_delivery', 'delivered'];

async function sendInvoice(order, res) {
  if (!order || !invoiceStatuses.includes(order.status)) {
    return res.status(409).json({ message: 'Invoices are available only for paid orders.' });
  }
  if (order.taxSnapshot?.gstCalculationEnabled !== true) {
    return res.status(404).json({ message: 'A GST invoice is not available for this order.' });
  }
  const invoicedOrder = order.invoiceNumber ? order : await invoiceService.ensureInvoiceNumber(order._id);
  if (!invoicedOrder?.invoiceNumber) {
    return res.status(409).json({ message: 'The invoice could not be assigned. Please try again.' });
  }
  const invoice = await invoiceService.renderInvoice(invoicedOrder);
  res.set('Content-Type', invoice.type)
    .set('Content-Disposition', `attachment; filename="${invoicedOrder.invoiceNumber.replace(/[^\w.-]/g, '-')}.${invoice.extension}"`)
    .send(invoice.body);
}

exports.mine = async (req, res, next) => {
  try {
    const order = await Order.findOne({
      orderNumber: String(req.params.orderNumber).trim().toUpperCase(),
      customerAccount: req.user._id,
    }).select('+taxSnapshot +invoiceNumber +invoiceDate +paidAt');
    if (!order) return res.status(404).json({ message: 'Order details could not be verified.' });
    await sendInvoice(order, res);
  } catch (error) { next(error); }
};

exports.admin = async (req, res, next) => {
  try {
    const order = await Order.findById(req.params.id).select('+taxSnapshot +invoiceNumber +invoiceDate +paidAt');
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    await sendInvoice(order, res);
  } catch (error) { next(error); }
};
