const { isProd } = require('../config/env');

async function sendSms(phone, text) {
  const provider = String(process.env.SMS_PROVIDER || 'none').trim().toLowerCase();
  const recipient = String(phone || '').replace(/\D/g, '');
  if (!recipient) return false;

  if (provider === 'none') {
    if (!isProd()) console.info('Development SMS:', { to: recipient, message: text });
    else console.warn('SMS_PROVIDER=none; SMS not sent.');
    return !isProd();
  }

  const templateId = String(process.env.SMS_TEMPLATE_ID || process.env.MSG91_TEMPLATE_ID || '').trim();
  if (!templateId) {
    console.warn('SMS_TEMPLATE_ID is not configured.');
    return false;
  }

  try {
    if (provider === 'msg91') {
      const authKey = String(process.env.MSG91_AUTH_KEY || '').trim();
      if (!authKey) {
        console.warn('MSG91_AUTH_KEY is not configured.');
        return false;
      }
      const otp = text.match(/\b\d{6}\b/)?.[0];
      const response = await fetch('https://control.msg91.com/api/v5/flow/', {
        method: 'POST',
        headers: { authkey: authKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template_id: templateId,
          recipients: [{ mobiles: recipient, ...(otp ? { VAR1: otp } : {}) }],
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) console.warn(`MSG91 SMS failed (HTTP ${response.status}).`);
      return response.ok;
    }

    if (provider === 'fast2sms') {
      const apiKey = String(process.env.FAST2SMS_API_KEY || '').trim();
      const senderId = String(process.env.FAST2SMS_SENDER_ID || '').trim();
      if (!apiKey || !senderId) {
        console.warn('FAST2SMS_API_KEY or FAST2SMS_SENDER_ID is not configured.');
        return false;
      }
      const otp = text.match(/\b\d{6}\b/)?.[0];
      if (!otp) {
        console.warn('Fast2SMS DLT template messages require a six-digit OTP.');
        return false;
      }
      const response = await fetch('https://www.fast2sms.com/dev/bulkV2', {
        method: 'POST',
        headers: { authorization: apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          route: 'dlt',
          sender_id: senderId,
          message: templateId,
          variables_values: otp,
          numbers: recipient,
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) console.warn(`Fast2SMS delivery failed (HTTP ${response.status}).`);
      return response.ok;
    }

    console.warn(`Unsupported SMS_PROVIDER "${provider}".`);
    return false;
  } catch (_) {
    console.warn('SMS delivery failed.');
    return false;
  }
}

module.exports = { sendSms };
