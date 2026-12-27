export class ModuleLogoutError extends Error {
  statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'ModuleLogoutError';
    this.statusCode = statusCode;
  }
}

export async function requestModuleLogout(
  { moduleName, deviceId, moduleUserId, sessionId }: {
    moduleName: string; deviceId: string; moduleUserId: string; sessionId: string;
  },
  fetchImpl: typeof fetch = fetch
) {
  const prefix = moduleName.toUpperCase();
  const endpoint = Deno.env.get(`${prefix}_LOGOUT_URL`);
  const apiKey = Deno.env.get(`${prefix}_LOGOUT_API_KEY`);
  if (!endpoint || !apiKey) {
    throw new ModuleLogoutError('Endpoint logout modul belum dikonfigurasi.', 503);
  }

  let url: URL;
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
      body: JSON.stringify({ device_id: deviceId, module_user_id: moduleUserId, session_id: sessionId }),
      signal: controller.signal
    });
    let result: any;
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