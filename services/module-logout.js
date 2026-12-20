const { isSupportedModule } = require('../config/module-api-keys');

class ModuleLogoutError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.name = 'ModuleLogoutError';
    this.statusCode = statusCode;
  }
}

async function requestModuleLogout({ moduleName, deviceId, moduleUserId, sessionId }, fetchImpl = fetch) {
  if (!isSupportedModule(moduleName)) {
    throw new ModuleLogoutError('Modul sesi tidak didukung.', 503);
  }
  const prefix = moduleName.toUpperCase();
  const endpoint = process.env[`${prefix}_LOGOUT_URL`];
  const apiKey = process.env[`${prefix}_LOGOUT_API_KEY`];
  if (!endpoint || !apiKey) {
    throw new ModuleLogoutError('Endpoint logout modul belum dikonfigurasi.', 503);
  }

  let url;
  try {
    url = new URL(endpoint);
  } catch (_error) {
    throw new ModuleLogoutError('Konfigurasi endpoint logout modul tidak valid.', 503);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new ModuleLogoutError('Konfigurasi endpoint logout modul tidak valid.', 503);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey
      },
      body: JSON.stringify({
        module_name: moduleName,
        device_id: deviceId,
        module_user_id: moduleUserId,
        session_id: sessionId
      }),
      redirect: 'error',
      signal: controller.signal
    });
    let result;
    try {
      result = await response.json();
    } catch (_error) {
      throw new ModuleLogoutError('Modul memberikan respons logout yang tidak valid.', 502);
    }
    if (!response.ok || result?.success !== true ||
        result?.status !== 'logged_out' || result?.session_id !== sessionId) {
      throw new ModuleLogoutError('Modul tidak mengonfirmasi logout sesi.', 502);
    }
  } catch (error) {
    if (error instanceof ModuleLogoutError) throw error;
    throw new ModuleLogoutError('Modul tidak dapat menyelesaikan logout sesi.', 502);
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { ModuleLogoutError, requestModuleLogout };
