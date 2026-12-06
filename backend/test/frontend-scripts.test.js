const test = require('node:test');
const { checkFrontendScripts } = require('../scripts/checkFrontendScripts');

test('all frontend HTML inline scripts parse and have no undefined browser references', async () => {
  await checkFrontendScripts();
});
