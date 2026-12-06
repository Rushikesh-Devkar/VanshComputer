const MAHARASHTRA_PIN_RANGE = Object.freeze({ min: 400001, max: 445402 });

exports.MAHARASHTRA_PIN_RANGE = MAHARASHTRA_PIN_RANGE;
exports.isMaharashtraPin = (pin) => {
  const value = String(pin || '').trim();
  if (!/^\d{6}$/.test(value)) return false;
  const number = Number(value);
  return number >= MAHARASHTRA_PIN_RANGE.min && number <= MAHARASHTRA_PIN_RANGE.max;
};
