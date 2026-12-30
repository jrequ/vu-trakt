import js from '@eslint/js';
import globals from 'globals';

const unused = { 'no-unused-vars': ['error', { ignoreRestSiblings: true }] };

export default [
  js.configs.recommended,
  {
    files: ['src/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, chrome: 'readonly' } },
    rules: unused,
  },
  { files: ['src/background.js'], languageOptions: { globals: { importScripts: 'readonly' } } },
  {
    files: ['tests/**/*.js'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node, ...globals.browser, chrome: 'readonly' } },
  },
];
