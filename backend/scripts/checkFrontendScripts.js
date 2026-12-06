const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { ESLint } = require('eslint');
const globals = require('globals');

const frontendDirectory = path.resolve(__dirname, '..', '..', 'frontend');
const applicationGlobals = [
  'BUSINESS', 'STORE', 'COURIER_OPTIONS', 'ORDER_STATUS_LABELS', 'orderStatusLabel',
  'api', 'h', 'img', 'rupee', 'listOf', 'productCard', 'renderChrome',
  'logout', 'getCart', 'updateCartCount', 'addToCart', 'removeFromCart',
  'setCart', 'formatMoney', 'formatDate', 'Razorpay',
];

async function checkFrontendScripts() {
  const eslint = new ESLint({
    cwd: frontendDirectory,
    overrideConfigFile: true,
    overrideConfig: [{
      languageOptions: {
        ecmaVersion: 'latest',
        sourceType: 'script',
        globals: {
          ...globals.browser,
          ...Object.fromEntries(applicationGlobals.map((name) => [name, 'readonly'])),
        },
      },
      rules: { 'no-undef': 'error' },
    }],
  });
  const failures = [];
  const pages = fs.readdirSync(frontendDirectory)
    .filter((name) => name.toLowerCase().endsWith('.html'))
    .sort();

  for (const page of pages) {
    const html = fs.readFileSync(path.join(frontendDirectory, page), 'utf8');
    const scriptPattern = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
    let match;
    let scriptNumber = 0;
    while ((match = scriptPattern.exec(html))) {
      const [, attributes, source] = match;
      if (/\bsrc\s*=/.test(attributes)) continue;
      const type = attributes.match(/\btype\s*=\s*["']([^"']+)["']/i)?.[1];
      if (type && !/^(?:text|application)\/(?:javascript|ecmascript)$/i.test(type) && type.toLowerCase() !== 'module') continue;
      if (!source.trim()) continue;

      scriptNumber++;
      const filePath = `${page}.inline-${scriptNumber}.js`;
      try {
        new vm.Script(source, { filename: filePath });
      } catch (error) {
        failures.push(`${page} inline script ${scriptNumber}: syntax error: ${error.message}`);
        continue;
      }

      const [result] = await eslint.lintText(source, { filePath });
      for (const message of result.messages) {
        failures.push(`${page} inline script ${scriptNumber}:${message.line}:${message.column} ${message.message} (${message.ruleId})`);
      }
    }
  }

  if (failures.length) {
    throw new Error(`Frontend inline script checks failed:\n${failures.join('\n')}`);
  }
  return pages.length;
}

if (require.main === module) {
  checkFrontendScripts()
    .then((count) => console.log(`Frontend inline scripts passed syntax and no-undef checks (${count} HTML files).`))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}

module.exports = { checkFrontendScripts };
