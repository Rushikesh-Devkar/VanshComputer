const mongoose = require('mongoose');
const Order = require('./order.model');
const InvoiceCounter = require('./invoice-counter.model');

const money = (value) => Number(value || 0).toFixed(2);
const eligibleStatuses = ['paid', 'processing', 'shipped', 'out_for_delivery', 'delivered'];

function financialYear(date) {
  const indiaDate = new Date(date.getTime() + 330 * 60 * 1000);
  const year = indiaDate.getUTCFullYear();
  const start = indiaDate.getUTCMonth() >= 3 ? year : year - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}

exports.ensureInvoiceNumber = async (orderId) => {
  const session = await mongoose.startSession();
  let invoiceOrder = null;
  try {
    await session.withTransaction(async () => {
      const order = await Order.findOne({
        _id: orderId,
        status: { $in: eligibleStatuses },
        'taxSnapshot.gstCalculationEnabled': true,
      }).session(session).lean();
      if (!order) return;
      if (order.invoiceNumber) { invoiceOrder = order; return; }

      const invoiceDate = order.paidAt || new Date();
      const year = financialYear(invoiceDate);
      const counter = await InvoiceCounter.findOneAndUpdate(
        { _id: year },
        { $inc: { sequence: 1 } },
        { new: true, upsert: true, setDefaultsOnInsert: true, session }
      );
      const invoiceNumber = `VC/${year}/${String(counter.sequence).padStart(4, '0')}`;
      invoiceOrder = await Order.findOneAndUpdate(
        { _id: order._id, status: { $in: eligibleStatuses }, invoiceNumber: { $in: ['', null] } },
        { $set: { invoiceNumber, invoiceDate } },
        { new: true, session }
      ).lean();
      if (!invoiceOrder) {
        invoiceOrder = await Order.findById(order._id).session(session).lean();
      }
    });
    return invoiceOrder;
  } finally {
    await session.endSession();
  }
};

const smallNumbers = [
  'Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
];
const tensNames = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function underThousand(value) {
  const parts = [];
  if (value >= 100) {
    parts.push(`${smallNumbers[Math.floor(value / 100)]} Hundred`);
    value %= 100;
  }
  if (value >= 20) {
    parts.push(tensNames[Math.floor(value / 10)] + (value % 10 ? ` ${smallNumbers[value % 10]}` : ''));
  } else if (value > 0) {
    parts.push(smallNumbers[value]);
  }
  return parts.join(' ');
}

function amountInWords(value) {
  const paise = Math.round((Number(value) + Number.EPSILON) * 100);
  let rupees = Math.floor(paise / 100);
  const cents = paise % 100;
  if (rupees === 0) return `Rupees Zero${cents ? ` and Paise ${underThousand(cents)}` : ''} Only`;
  const parts = [];
  for (const [size, label] of [[10000000, 'Crore'], [100000, 'Lakh'], [1000, 'Thousand'], [1, '']]) {
    const count = Math.floor(rupees / size);
    if (count) parts.push(`${underThousand(count)}${label ? ` ${label}` : ''}`);
    rupees %= size;
  }
  return `Rupees ${parts.join(' ')}${cents ? ` and Paise ${underThousand(cents)}` : ''} Only`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

function invoiceHtml(order) {
  const tax = order.taxSnapshot || {};
  const itemRows = (order.items || []).map((item) => `
    <tr><td>${escapeHtml(item.name)}</td><td>${escapeHtml(item.hsnCode || '')}</td><td>${item.quantity}</td>
    <td>${money(item.lineTotal)}</td><td>${money(item.taxableValue)}</td><td>${money(item.cgst)}</td>
    <td>${money(item.sgst)}</td><td>${money(item.igst)}</td></tr>`).join('');
  const sellerAddress = escapeHtml(tax.sellerAddress || '').replace(/\n/g, '<br>');
  const buyerAddress = escapeHtml([order.address?.line1, order.address?.line2, order.address?.city, order.address?.district, order.address?.state, order.address?.pinCode].filter(Boolean).join(', '));
  return `<!doctype html><html><head><meta charset="utf-8"><title>Tax invoice ${escapeHtml(order.invoiceNumber)}</title>
    <style>body{font:14px Arial,sans-serif;color:#222;margin:32px}h1{font-size:24px}table{width:100%;border-collapse:collapse;margin:22px 0}th,td{border:1px solid #bbb;padding:7px;text-align:right}th:first-child,td:first-child{text-align:left}.seller{margin-bottom:20px}.totals{margin-left:auto;width:320px}.print{margin:12px 0}@media print{.print{display:none}body{margin:12mm}}</style></head>
    <body><button class="print" onclick="window.print()">Print / Save as PDF</button><h1>Tax Invoice</h1>
    <div class="seller"><strong>${escapeHtml(tax.sellerLegalName)}</strong><br>${sellerAddress}<br>GSTIN: ${escapeHtml(tax.sellerGstin)}<br>State: ${escapeHtml(tax.sellerState)}</div>
    <p><strong>Invoice:</strong> ${escapeHtml(order.invoiceNumber)} &nbsp; <strong>Date:</strong> ${escapeHtml(new Date(order.invoiceDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }))}<br>
    <strong>Order:</strong> ${escapeHtml(order.orderNumber)} &nbsp; <strong>Payment ID:</strong> ${escapeHtml(order.razorpayPaymentId || '')}</p>
    <p><strong>Bill to:</strong> ${escapeHtml(order.customer?.name)}<br>${buyerAddress}<br>${order.customer?.gstin ? `Buyer GSTIN: ${escapeHtml(order.customer.gstin)}` : ''}</p>
    <p><strong>Place of supply:</strong> ${escapeHtml(tax.placeOfSupplyState)}</p>
    <table><thead><tr><th>Item</th><th>HSN</th><th>Qty</th><th>Inclusive total</th><th>Taxable value</th><th>CGST</th><th>SGST</th><th>IGST</th></tr></thead><tbody>${itemRows}
    <tr><td>Shipping</td><td></td><td>1</td><td>${money(order.shippingCharge)}</td><td>${money(tax.shipping?.taxableValue)}</td><td>${money(tax.shipping?.cgst)}</td><td>${money(tax.shipping?.sgst)}</td><td>${money(tax.shipping?.igst)}</td></tr>${order.discount > 0 ? `<tr><td>Coupon discount${order.couponSnapshot?.code ? ` (${escapeHtml(order.couponSnapshot.code)})` : ''}</td><td></td><td></td><td>- ${money(order.discount)}</td><td colspan="4"></td></tr>` : ''}</tbody></table>
    <div class="totals"><p>Taxable subtotal: INR ${money(tax.taxableSubtotal)}</p>${tax.intraState
      ? `<p>CGST: INR ${money(tax.cgst)}<br>SGST: INR ${money(tax.sgst)}</p>`
      : `<p>IGST: INR ${money(tax.igst)}</p>`}<p><strong>Invoice total: INR ${money(order.total)}</strong></p></div>
    <p><strong>Amount in words:</strong> ${escapeHtml(amountInWords(order.total))}</p></body></html>`;
}

async function invoicePdf(order) {
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: 42 });
  const chunks = [];
  const finished = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const tax = order.taxSnapshot || {};
  const buyerAddress = [order.address?.line1, order.address?.line2, order.address?.city, order.address?.district, order.address?.state, order.address?.pinCode].filter(Boolean).join(', ');
  doc.fontSize(20).text('TAX INVOICE', { align: 'center' }).moveDown();
  doc.fontSize(12).text(tax.sellerLegalName || '').text(tax.sellerAddress || '').text(`GSTIN: ${tax.sellerGstin || ''}`).text(`State: ${tax.sellerState || ''}`).moveDown();
  doc.text(`Invoice: ${order.invoiceNumber}    Date: ${new Date(order.invoiceDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}`);
  doc.text(`Order: ${order.orderNumber}    Payment ID: ${order.razorpayPaymentId || ''}`).moveDown();
  doc.text(`Bill to: ${order.customer?.name || ''}`).text(buyerAddress);
  if (order.customer?.gstin) doc.text(`Buyer GSTIN: ${order.customer.gstin}`);
  doc.text(`Place of supply: ${tax.placeOfSupplyState || ''}`).moveDown();
  doc.font('Helvetica-Bold').text('Item | HSN | Qty | Inclusive | Taxable | CGST | SGST | IGST');
  doc.font('Helvetica');
  for (const item of order.items || []) {
    const line = `${item.name} | ${item.hsnCode || '-'} | ${item.quantity} | ${money(item.lineTotal)} | ${money(item.taxableValue)} | ${money(item.cgst)} | ${money(item.sgst)} | ${money(item.igst)}`;
    doc.fontSize(9).text(line, { width: 510 });
  }
  doc.moveDown().fontSize(11);
  const shipping = tax.shipping || {};
  doc.text(`Shipping | Gross ${money(order.shippingCharge)} | Taxable ${money(shipping.taxableValue)} | CGST ${money(shipping.cgst)} | SGST ${money(shipping.sgst)} | IGST ${money(shipping.igst)}`);
  if (order.discount > 0) doc.text(`Coupon discount${order.couponSnapshot?.code ? ` (${order.couponSnapshot.code})` : ''}: - INR ${money(order.discount)}`);
  doc.moveDown();
  doc.text(`Taxable subtotal: INR ${money(tax.taxableSubtotal)}`);
  if (tax.intraState) doc.text(`CGST: INR ${money(tax.cgst)}    SGST: INR ${money(tax.sgst)}`);
  else doc.text(`IGST: INR ${money(tax.igst)}`);
  doc.font('Helvetica-Bold').text(`Invoice total: INR ${money(order.total)}`);
  doc.font('Helvetica').moveDown().text(`Amount in words: ${amountInWords(order.total)}`, { width: 510 });
  doc.end();
  return finished;
}

exports.amountInWords = amountInWords;
exports.renderInvoice = async (order) => {
  try {
    return { type: 'application/pdf', extension: 'pdf', body: await invoicePdf(order) };
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' || !String(error.message).includes('pdfkit')) throw error;
    return { type: 'text/html; charset=utf-8', extension: 'html', body: invoiceHtml(order) };
  }
};
