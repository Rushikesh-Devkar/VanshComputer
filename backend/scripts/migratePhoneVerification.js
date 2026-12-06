require('dotenv').config();
const mongoose = require('mongoose');
const User = require('../src/modules/auth/user.model');

async function run() {
  const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanshcomputer?replicaSet=rs0';
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  const result = await User.updateMany(
    { role: 'customer', phoneVerifiedAt: { $exists: false } },
    { $set: { phoneVerifiedAt: null, emailVerifiedAt: null } }
  );
  console.log(`Marked ${result.modifiedCount} existing customer account(s) for verification at next login.`);
}

run()
  .catch((error) => {
    console.error('Phone verification migration failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
