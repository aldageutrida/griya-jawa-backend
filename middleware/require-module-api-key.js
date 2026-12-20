const {
  getModuleApiKey,
  isSupportedModule,
  validModuleApiKey
} = require('../config/module-api-keys');

function requireModuleApiKey(req, res, next) {
  const moduleName = req.body?.module_name || req.query?.module_name;
  const providedKey = req.get('x-api-key');

  if (typeof moduleName !== 'string' || !moduleName.trim()) {
    return res.status(400).json({ error: 'module_name wajib diisi.' });
  }

  const normalizedModuleName = moduleName.trim();
  if (!isSupportedModule(normalizedModuleName)) {
    return res.status(400).json({ error: 'Nama modul tidak valid.' });
  }
  const expectedKey = getModuleApiKey(normalizedModuleName);
  if (!expectedKey) {
    return res.status(503).json({ error: 'API key untuk modul belum dikonfigurasi.' });
  }

  if (!validModuleApiKey(providedKey, expectedKey)) {
    return res.status(401).json({ error: 'API key tidak valid.' });
  }

  req.integrationModuleName = normalizedModuleName;
  return next();
}

module.exports = requireModuleApiKey;
