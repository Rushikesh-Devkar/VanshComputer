const { isMaharashtraPin } = require('../../utils/pincode');

const cache = new Map();
const CACHE_DURATION = 24 * 60 * 60 * 1000;

function rangeFallback(pin) {
  const valid = isMaharashtraPin(pin);
  return { valid, city: '', district: '', state: valid ? 'Maharashtra' : '' };
}

exports.lookup = async (req, res, next) => {
  const pin = String(req.params.pin || '').trim();
  if (!/^\d{6}$/.test(pin)) return res.status(400).json({ message: 'Enter a valid 6-digit PIN code.' });

  const cached = cache.get(pin);
  if (cached && cached.expiresAt > Date.now()) return res.json(cached.value);
  if (cached) cache.delete(pin);

  try {
    const response = await fetch(`https://api.postalpincode.in/pincode/${encodeURIComponent(pin)}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`India Post lookup returned HTTP ${response.status}.`);
    const payload = await response.json();
    const record = Array.isArray(payload) ? payload[0] : null;
    if (!record || !['Success', 'Error'].includes(record.Status)) {
      throw new Error('India Post returned an invalid PIN lookup response.');
    }

    const offices = Array.isArray(record.PostOffice) ? record.PostOffice : [];
    const office = offices[0];
    const state = office?.State || '';
    const value = {
      valid: isMaharashtraPin(pin) && state.toLowerCase() === 'maharashtra',
      city: office?.Block && office.Block !== 'NA' ? office.Block : office?.Name || '',
      district: office?.District || '',
      state,
    };
    cache.set(pin, { value, expiresAt: Date.now() + CACHE_DURATION });
    return res.json(value);
  } catch (error) {
    const fallback = rangeFallback(pin);
    console.warn('INDIA_POST_PIN_LOOKUP_FAILED', { pin, message: error.message });
    return res.json(fallback);
  }
};

exports.clearCache = () => cache.clear();
