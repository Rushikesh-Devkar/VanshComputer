const { ZodError } = require('zod');
const crypto = require('crypto');

const redactLogValue = (value) => String(value || '')
  .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]')
  .replace(/\b((?:access|refresh|id)?[_-]?(?:token|secret|password|api[_-]?key|authorization|cookie))\b(\s*[:=]\s*|\s+)[^\s,;]+/gi, '$1$2[REDACTED]')
  .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_TOKEN]')
  .replace(/([?&])[^\s"'<>]+/g, '$1[REDACTED_QUERY]');

const logStack = (error) => {
  if (!error || typeof error.stack !== 'string') return;
  for (const line of error.stack.split(/\r?\n/).slice(0, 8)) {
    console.error(redactLogValue(line));
  }
};

exports.logProcessError = (context, error) => {
  const errorId = crypto.randomBytes(4).toString('hex');
  const name = redactLogValue(error && error.name || 'Error');
  const message = redactLogValue(error && error.message || String(error || 'Unknown error'));
  console.error(`${context} [${errorId}] ${name}: ${message}`);
  logStack(error);
};

exports.notFound = (req, res) => res.status(404).json({ message: 'Route not found' });

exports.errorHandler = (err, req, res, next) => {
  if (err.http_code === 401) {
    return res.status(503).json({ message: 'Cloudinary credentials were rejected. Update the current account credentials and restart the backend.' });
  }
  if (err.status && err.status >= 400 && err.status < 600) {
    return res.status(err.status).json({ message: err.message || 'Request failed' });
  }
  if (err instanceof ZodError) {
    return res.status(400).json({
      message: 'Validation failed',
      errors: err.issues.map(i => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  if (err.code === 11000) {
    return res.status(409).json({ message: 'A record with that value already exists.' });
  }
  if (err.name === 'MulterError') {
    return res.status(400).json({
      message: err.code === 'LIMIT_FILE_SIZE' ? (err.field === 'video' ? 'Video must be 100 MB or smaller' : 'Photo 5 MB se badi hai') : 'Upload error: ' + err.message,
    });
  }
  if (err.message === 'INVALID_TYPE') {
    return res.status(400).json({ message: 'Sirf JPG, PNG ya WebP photos allowed hain' });
  }
  if (err.message === 'INVALID_VIDEO_TYPE') {
    return res.status(400).json({ message: 'Sirf MP4 video allowed hai' });
  }
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ message: 'Video must be 100 MB or smaller' });
  }
  if (err.name === 'CastError') {
    return res.status(400).json({ message: 'Invalid id' });
  }
  const errorId = crypto.randomBytes(4).toString('hex');
  const method = redactLogValue(req.method || 'UNKNOWN');
  const path = redactLogValue(String(req.path || req.url || '').split('?')[0]);
  const name = redactLogValue(err && err.name || 'Error');
  const message = redactLogValue(err && err.message || 'Unknown error');
  console.error(`Unhandled request error [${errorId}] ${method} ${path} ${name}: ${message}`);
  logStack(err);
  res.status(500).json({ message: 'Something went wrong', errorId });
};
