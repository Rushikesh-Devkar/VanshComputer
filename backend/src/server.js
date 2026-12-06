const app = require('./app');
const { isProd, validateProductionEnvironment } = require('./config/env');
const connectDB = require('./config/db');
const { expireReservations } = require('./modules/orders/order.service');
const mailer = require('./utils/mailer');
const { logProcessError } = require('./middleware/error');

const PORT = process.env.PORT || 4000;

process.on('unhandledRejection', (reason) => {
  logProcessError('Unhandled promise rejection', reason);
});
process.on('uncaughtException', (error) => {
  logProcessError('Uncaught exception', error);
  process.exit(1);
});

const startupErrors = validateProductionEnvironment();
if (startupErrors.length) {
  console.error('Production configuration error:');
  for (const error of startupErrors) console.error(`- ${error}`);
  process.exit(1);
}


if (isProd() && !mailer.isMailConfigured()) {
  mailer.warnMailNotConfigured();
}

connectDB()
  .then(() => {
    expireReservations().catch(() => console.error('Initial order expiry check failed.'));
    const expiryTimer = setInterval(() => expireReservations().catch(() => console.error('Order expiry check failed.')), 30 * 1000);
    expiryTimer.unref();
    app.listen(PORT, () => {
    console.log('');
    console.log('  Vansh Computer chalu hai!');
    console.log(`  Website:  http://localhost:${PORT}`);
    console.log(`  API:      http://localhost:${PORT}/api/products`);
    console.log(`  Health:   http://localhost:${PORT}/health`);
    console.log('');
    });
  })
  .catch(() => { console.error('DB connection failed. Check the local database configuration.'); process.exit(1); });
