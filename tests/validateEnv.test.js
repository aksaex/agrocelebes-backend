const test = require('node:test');
const assert = require('node:assert/strict');
const validateEnvironment = require('../utils/validateEnv');

const originalEnvironment = {
  MONGO_URI: process.env.MONGO_URI,
  JWT_SECRET: process.env.JWT_SECRET,
  NODE_ENV: process.env.NODE_ENV,
  VERCEL: process.env.VERCEL,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME,
  CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY,
  CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET
};
const originalWarn = console.warn;

function clearEnvironment() {
  for (const key of Object.keys(originalEnvironment)) delete process.env[key];
}

function restoreEnvironment() {
  for (const [key, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  console.warn = originalWarn;
}

test('production runtime warns about missing required environment but does not throw', () => {
  clearEnvironment();
  process.env.NODE_ENV = 'production';
  const warnings = [];
  console.warn = message => warnings.push(message);

  assert.doesNotThrow(() => validateEnvironment());
  assert.ok(warnings.some(message => message.includes('MONGO_URI, JWT_SECRET')));
  assert.ok(warnings.some(message => message.includes('GEMINI_API_KEY')));
  restoreEnvironment();
});

test('Vercel runtime warns about missing required environment but does not throw', () => {
  clearEnvironment();
  process.env.VERCEL = '1';
  const warnings = [];
  console.warn = message => warnings.push(message);

  assert.doesNotThrow(() => validateEnvironment());
  assert.ok(warnings.some(message => message.includes('MONGO_URI, JWT_SECRET')));
  restoreEnvironment();
});

test('local runtime continues to reject missing required environment', () => {
  clearEnvironment();
  assert.throws(() => validateEnvironment(), /Missing required environment variables: MONGO_URI, JWT_SECRET/);
  restoreEnvironment();
});
