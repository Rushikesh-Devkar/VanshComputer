const globals = require('globals');

const sourceRules = {
  'no-undef': 'error',
  'no-unused-vars': ['error', {
    args: 'none',
    caughtErrors: 'none',
    varsIgnorePattern: '^_',
  }],
  'no-use-before-define': ['error', { functions: false }],
};

module.exports = [
  {
    files: ['src/**/*.js', 'test/**/*.js', 'scripts/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: globals.node,
    },
    rules: sourceRules,
  },
];
