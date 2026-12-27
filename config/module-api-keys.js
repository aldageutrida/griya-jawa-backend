const crypto = require('crypto');

const INTEGRATION_MODULES = new Set([
  'warung_jati',
  'kang_jati',
  'sejati',
  'aksi_jati',
  'bank_design'
]);

function getModuleApiKey(moduleName) {
  if (!INTEGRATION_MODULES.has(moduleName)) return null;

  const namedKey = process.env[`${moduleName.toUpperCase()}_API_KEY`];
  if (namedKey) return namedKey;

  if (!process.env.MODULE_API_KEYS) return null;
  try {  
    const keys = JSON.parse(process.env.MODULE_API_KEYS);
    return typeof keys?.[moduleName] === 'string' && keys[moduleName]
      ? keys[moduleName]
      : null;
  } catch (_error) {
    return null;
  }
}

function isSupportedModule(moduleName) {
  return INTEGRATION_MODULES.has(moduleName);
}

function validModuleApiKey(provided, expected) {
  if (!provided || !expected) return false;
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  return providedBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}

module.exports = { getModuleApiKey, isSupportedModule, validModuleApiKey };
