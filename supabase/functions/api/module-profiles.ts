import { Hono } from 'jsr:@hono/hono@^4';
import { randomUUID } from 'node:crypto';
import {
  getModuleApiKey,
  isSupportedModule,
  validModuleApiKey
} from './module-api-keys.ts';
import {
  hashDeviceToken,
  validDeviceId
} from './device-auth.ts';

const PROFILE_FIELDS: Record<string, number> = {
  full_name: 120,
  email: 254,
  phone: 40,
  role: 80,
  profile_photo_url: 2048,
  account_status: 50
};
const DEVICE_INFO_FIELDS: Record<string, number> = {
  device_name: 120,
  platform: 40,
  os: 80,
  app_version: 40,
  browser: 80
};

function safeString(value: unknown, maxLength: number): boolean {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maxLength;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function validateProfileFields(body: any): string | null {
  for (const [field, maxLength] of Object.entries(PROFILE_FIELDS)) {
    const value = body[field];
    if (value !== undefined && value !== null && (typeof value !== 'string' || value.length > maxLength)) {
      return `Field ${field} tidak valid.`;
    }
  }
  return null;
}

function validDeviceInfo(value: any): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const fields = Object.keys(value);
  return fields.length <= Object.keys(DEVICE_INFO_FIELDS).length && fields.every((field) =>
    Object.hasOwn(DEVICE_INFO_FIELDS, field) &&
    typeof value[field] === 'string' &&
    value[field].length <= DEVICE_INFO_FIELDS[field]
  );
}

export function createModuleProfilesRouter(supabase: any) {
  const app = new Hono();

  app.post('/device/register', async (c: any) => {
    const body = await c.req.json().catch(() => ({}));
    const deviceId = typeof body?.device_id === 'string' ? body.device_id.trim() : '';
    if (!validDeviceId(deviceId)) {
      return c.json({ success: false, message: 'device_id tidak valid.', data: null }, 400);
    }

    const deviceToken = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
    try {
      const { error } = await supabase
        .from('devices')
        .insert([{
          device_id: deviceId,
          token_hash: hashDeviceToken(deviceToken)
        }]);

      if (error?.code === '23505') {
        return c.json({ success: false, message: 'Perangkat sudah terdaftar.', data: null }, 409);
      }
      if (error) throw error;

      return c.json({
        success: true,
        message: 'Perangkat berhasil didaftarkan.',
        data: { device_id: deviceId, device_token: deviceToken }
      }, 201);
    } catch (error) {
      console.error('Registrasi perangkat:', error);
      return c.json({ success: false, message: 'Gagal mendaftarkan perangkat.', data: null }, 500);
    }
  });

  function requireModuleEventKey() {
    return async (c: any, next: any) => {
      const body = await c.req.json().catch(() => ({}));
      const moduleName = body?.module_name;
      if (!isSupportedModule(moduleName)) {
        return c.json({ success: false, message: 'Nama modul tidak valid.' }, 400);
      }

      const expectedKey = getModuleApiKey(moduleName);
      if (!expectedKey) {
        return c.json({ success: false, message: 'Kunci API modul belum dikonfigurasi.' }, 503);
      }
      if (!validModuleApiKey(c.req.header('x-api-key'), expectedKey)) {
        return c.json({ success: false, message: 'API key modul tidak valid.' }, 401);
      }

      c.set('integrationModuleName', moduleName);
      c.set('body', body);
      await next();
    };
  }

  async function getActiveModule(moduleName: string) {
    return supabase
      .from('modules')
      .select('name, is_active')
      .eq('name', moduleName)
      .maybeSingle();
  }

  // Helper: validasi perangkat dari body/header
  async function resolveDeviceId(c: any, body: any): Promise<{ ok: boolean; deviceId?: string; response?: Response }> {
    const deviceId = typeof body?.device_id === 'string'
      ? body.device_id.trim()
      : (c.req.header('x-device-id') || '').trim();
    const deviceToken = (c.req.header('x-device-token') || '').trim();

    if (!validDeviceId(deviceId)) {
      return { ok: false, response: c.json({ success: false, message: 'device_id tidak valid.', data: null }, 400) };
    }
    if (!deviceToken) {
      return { ok: false, response: c.json({ success: false, message: 'Token perangkat wajib diisi.', data: null }, 401) };
    }

    const { data, error } = await supabase
      .from('devices')
      .select('device_id, token_hash')
      .eq('device_id', deviceId)
      .maybeSingle();
    if (error) throw error;

    // validDeviceToken diimpor dari device-auth
    const { validDeviceToken } = await import('./device-auth.ts');
    if (!data || !validDeviceToken(deviceToken, data.token_hash)) {
      return { ok: false, response: c.json({ success: false, message: 'Perangkat tidak valid atau tidak terverifikasi.', data: null }, 401) };
    }

    return { ok: true, deviceId };
  }

  app.post('/module-events/login', requireModuleEventKey(), async (c: any) => {
    try {
      const body = c.get('body');
      const moduleName = c.get('integrationModuleName') as string;
      const {
        module_user_id: moduleUserId,
        full_name: fullName,
        email,
        phone,
        role,
        profile_photo_url: profilePhotoUrl,
        account_status: accountStatus,
        device_info: deviceInfo = {}
      } = body || {};

      const deviceResult = await resolveDeviceId(c, body);
      if (!deviceResult.ok) return deviceResult.response;
      const deviceId = deviceResult.deviceId!;

      if (!safeString(moduleUserId, 100)) {
        return c.json({ success: false, message: 'module_user_id wajib diisi.' }, 400);
      }
      const profileError = validateProfileFields(body || {});
      if (profileError) return c.json({ success: false, message: profileError }, 400);
      if (!validDeviceInfo(deviceInfo)) {
        return c.json({ success: false, message: 'device_info tidak valid.' }, 400);
      }

      const { data: module, error: moduleError } = await getActiveModule(moduleName);
      if (moduleError) throw moduleError;
      if (!module?.is_active) {
        return c.json({ success: false, message: 'Modul tidak aktif.' }, 404);
      }

      const now = new Date().toISOString();
      const { data: account, error: accountError } = await supabase
        .from('user_module_accounts_griya')
        .upsert([{
          module_name: moduleName,
          module_user_id: moduleUserId.trim(),
          device_id: deviceId,
          full_name: typeof fullName === 'string' ? fullName.trim() || null : null,
          email: typeof email === 'string' ? email.trim().toLowerCase() || null : null,
          phone: typeof phone === 'string' ? phone.trim() || null : null,
          role: typeof role === 'string' ? role.trim() || null : null,
          profile_photo_url: typeof profilePhotoUrl === 'string' ? profilePhotoUrl.trim() || null : null,
          account_status: typeof accountStatus === 'string' ? accountStatus.trim() || 'active' : 'active',
          last_login_at: now,
          last_used_at: now,
          updated_at: now
        }], { onConflict: 'device_id,module_name,module_user_id' })
        .select('id')
        .single();
      if (accountError) throw accountError;

      const sessionId = randomUUID();
      const { error: sessionError } = await supabase
        .from('user_login_history_griya')
        .insert([{
          account_id: account.id,
          device_id: deviceId,
          session_id: sessionId,
          login_at: now,
          status: 'active',
          device_info: deviceInfo
        }]);
      if (sessionError) throw sessionError;

      return c.json({
        success: true,
        message: 'Login akun modul berhasil dicatat.',
        data: {
          account_id: account.id,
          session_id: sessionId,
          module_name: moduleName,
          module_user_id: moduleUserId.trim(),
          device_id: deviceId,
          status: 'active'
        }
      }, 201);
    } catch (error) {
      console.error('Pencatatan login akun modul:', error);
      return c.json({ success: false, message: 'Gagal mencatat login akun modul.' }, 500);
    }
  });

  app.post('/module-events/profile', requireModuleEventKey(), async (c: any) => {
    try {
      const body = c.get('body');
      const moduleName = c.get('integrationModuleName') as string;
      const moduleUserId = body?.module_user_id;

      const deviceResult = await resolveDeviceId(c, body);
      if (!deviceResult.ok) return deviceResult.response;
      const deviceId = deviceResult.deviceId!;

      if (!safeString(moduleUserId, 100)) {
        return c.json({ success: false, message: 'module_user_id wajib diisi.' }, 400);
      }
      const profileError = validateProfileFields(body || {});
      if (profileError) return c.json({ success: false, message: profileError }, 400);

      const changes: Record<string, any> = { updated_at: new Date().toISOString() };
      for (const field of Object.keys(PROFILE_FIELDS)) {
        if (body[field] !== undefined) {
          const value = body[field];
          changes[field] = typeof value === 'string' ? value.trim() || null : null;
        }
      }
      if (changes.email) changes.email = changes.email.toLowerCase();

      const { data, error } = await supabase
        .from('user_module_accounts_griya')
        .update(changes)
        .eq('device_id', deviceId)
        .eq('module_name', moduleName)
        .eq('module_user_id', moduleUserId.trim())
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) return c.json({ success: false, message: 'Akun modul belum terdaftar.' }, 404);

      return c.json({ success: true, message: 'Profil akun modul berhasil diperbarui.' });
    } catch (error) {
      console.error('Pembaruan profil akun modul:', error);
      return c.json({ success: false, message: 'Gagal memperbarui profil akun modul.' }, 500);
    }
  });

  async function updateSessionStatus(c: any, body: any, status: string) {
    const moduleName = c.get('integrationModuleName') as string;
    const { module_user_id: moduleUserId, session_id: sessionId } = body || {};

    if (!safeString(moduleUserId, 100) || !isUuid(sessionId)) {
      return c.json({ success: false, message: 'module_user_id dan session_id wajib diisi.' }, 400);
    }

    try {
      const deviceResult = await resolveDeviceId(c, body);
      if (!deviceResult.ok) return deviceResult.response;
      const deviceId = deviceResult.deviceId!;

      const { data: account, error: accountError } = await supabase
        .from('user_module_accounts_griya')
        .select('id')
        .eq('device_id', deviceId)
        .eq('module_name', moduleName)
        .eq('module_user_id', moduleUserId.trim())
        .maybeSingle();
      if (accountError) throw accountError;
      if (!account) return c.json({ success: false, message: 'Akun modul belum terdaftar.' }, 404);

      const values: Record<string, any> = { status };
      if (status !== 'active') values.ended_at = new Date().toISOString();

      const { data, error } = await supabase
        .from('user_login_history_griya')
        .update(values)
        .eq('account_id', account.id)
        .eq('device_id', deviceId)
        .eq('session_id', sessionId)
        .eq('status', 'active')
        .select('session_id')
        .maybeSingle();
      if (error) throw error;
      if (!data) return c.json({ success: false, message: 'Sesi aktif tidak ditemukan.' }, 404);

      return c.json({
        success: true,
        message: 'Status sesi berhasil diperbarui.',
        status,
        session_id: data.session_id
      });
    } catch (error) {
      console.error('Pembaruan status sesi akun modul:', error);
      return c.json({ success: false, message: 'Gagal memperbarui status sesi.' }, 500);
    }
  }

  app.post('/module-events/logout', requireModuleEventKey(), async (c: any) => {
    const body = c.get('body');
    return updateSessionStatus(c, body, 'logged_out');
  });

  app.post('/module-events/session-status', requireModuleEventKey(), async (c: any) => {
    const body = c.get('body');
    const { status } = body || {};
    if (status !== 'expired' && status !== 'revoked') {
      return c.json({ success: false, message: 'Status hanya boleh expired atau revoked.' }, 400);
    }
    return updateSessionStatus(c, body, status);
  });

  return app;
}