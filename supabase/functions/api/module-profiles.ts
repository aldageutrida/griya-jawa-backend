import express from 'express';
import { randomUUID } from 'node:crypto';
import {
  getModuleApiKey,
  isSupportedModule,
  validModuleApiKey
} from './module-api-keys.ts';
import {
  hashDeviceToken,
  validDeviceId,
  requireRegisteredDeviceId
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
  const router = express.Router();

  router.post('/device/register', async (req: any, res: any) => {
    const deviceId = typeof req.body?.device_id === 'string' ? req.body.device_id.trim() : '';
    if (!validDeviceId(deviceId)) {
      return res.status(400).json({
        success: false,
        message: 'device_id tidak valid.',
        data: null
      });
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
        return res.status(409).json({
          success: false,
          message: 'Perangkat sudah terdaftar.',
          data: null
        });
      }
      if (error) throw error;
      return res.status(201).json({
        success: true,
        message: 'Perangkat berhasil didaftarkan.',
        data: { device_id: deviceId, device_token: deviceToken }
      });
    } catch (error) {
      console.error('Registrasi perangkat:', error);
      return res.status(500).json({
        success: false,
        message: 'Gagal mendaftarkan perangkat.',
        data: null
      });
    }
  });

  function requireModuleEventKey(req: any, res: any, next: any) {
    const moduleName = req.body?.module_name;
    if (!isSupportedModule(moduleName)) {
      return res.status(400).json({ success: false, message: 'Nama modul tidak valid.' });
    }

    const expectedKey = getModuleApiKey(moduleName);
    if (!expectedKey) {
      return res.status(503).json({ success: false, message: 'Kunci API modul belum dikonfigurasi.' });
    }
    if (!validModuleApiKey(req.get('x-api-key'), expectedKey)) {
      return res.status(401).json({ success: false, message: 'API key modul tidak valid.' });
    }
    req.integrationModuleName = moduleName;
    return next();
  }

  async function getActiveModule(req: any) {
    return supabase
      .from('modules')
      .select('name, is_active')
      .eq('name', req.integrationModuleName)
      .maybeSingle();
  }

  router.post('/module-events/login', requireModuleEventKey, async (req: any, res: any) => {
    try {
      const {
        module_user_id: moduleUserId,
        full_name: fullName,
        email,
        phone,
        role,
        profile_photo_url: profilePhotoUrl,
        account_status: accountStatus,
        device_info: deviceInfo = {}
      } = req.body || {};
      const deviceId = await requireRegisteredDeviceId(supabase, req, res);
      if (!deviceId) return;
      if (!safeString(moduleUserId, 100)) {
        return res.status(400).json({ success: false, message: 'module_user_id wajib diisi.' });
      }
      const profileError = validateProfileFields(req.body || {});
      if (profileError) return res.status(400).json({ success: false, message: profileError });
      if (!validDeviceInfo(deviceInfo)) {
        return res.status(400).json({ success: false, message: 'device_info tidak valid.' });
      }

      const { data: module, error: moduleError } = await getActiveModule(req);
      if (moduleError) throw moduleError;
      if (!module?.is_active) {
        return res.status(404).json({ success: false, message: 'Modul tidak aktif.' });
      }

      const now = new Date().toISOString();
      const { data: account, error: accountError } = await supabase
        .from('user_module_accounts_griya')
        .upsert([{
          module_name: req.integrationModuleName,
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

      return res.status(201).json({
        success: true,
        message: 'Login akun modul berhasil dicatat.',
        data: {
          account_id: account.id,
          session_id: sessionId,
          module_name: req.integrationModuleName,
          module_user_id: moduleUserId.trim(),
          device_id: deviceId,
          status: 'active'
        }
      });
    } catch (error) {
      console.error('Pencatatan login akun modul:', error);
      return res.status(500).json({ success: false, message: 'Gagal mencatat login akun modul.' });
    }
  });

  router.post('/module-events/profile', requireModuleEventKey, async (req: any, res: any) => {
    try {
      const { module_user_id: moduleUserId } = req.body || {};
      const deviceId = await requireRegisteredDeviceId(supabase, req, res);
      if (!deviceId) return;
      if (!safeString(moduleUserId, 100)) {
        return res.status(400).json({ success: false, message: 'module_user_id wajib diisi.' });
      }
      const profileError = validateProfileFields(req.body || {});
      if (profileError) return res.status(400).json({ success: false, message: profileError });

      const changes: Record<string, any> = { updated_at: new Date().toISOString() };
      for (const field of Object.keys(PROFILE_FIELDS)) {
        if (req.body[field] !== undefined) {
          const value = req.body[field];
          changes[field] = typeof value === 'string' ? value.trim() || null : null;
        }
      }
      if (changes.email) changes.email = changes.email.toLowerCase();

      const { data, error } = await supabase
        .from('user_module_accounts_griya')
        .update(changes)
        .eq('device_id', deviceId)
        .eq('module_name', req.integrationModuleName)
        .eq('module_user_id', moduleUserId.trim())
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ success: false, message: 'Akun modul belum terdaftar.' });

      return res.status(200).json({ success: true, message: 'Profil akun modul berhasil diperbarui.' });
    } catch (error) {
      console.error('Pembaruan profil akun modul:', error);
      return res.status(500).json({ success: false, message: 'Gagal memperbarui profil akun modul.' });
    }
  });

  async function updateSessionStatus(req: any, res: any, status: string) {
    const { module_user_id: moduleUserId, session_id: sessionId } = req.body || {};
    if (!safeString(moduleUserId, 100) || !isUuid(sessionId)) {
      return res.status(400).json({
        success: false,
        message: 'module_user_id dan session_id wajib diisi.'
      });
    }

    try {
      const deviceId = await requireRegisteredDeviceId(supabase, req, res);
      if (!deviceId) return;
      const { data: account, error: accountError } = await supabase
        .from('user_module_accounts_griya')
        .select('id')
        .eq('device_id', deviceId)
        .eq('module_name', req.integrationModuleName)
        .eq('module_user_id', moduleUserId.trim())
        .maybeSingle();
      if (accountError) throw accountError;
      if (!account) return res.status(404).json({ success: false, message: 'Akun modul belum terdaftar.' });

      const values: Record<string, any> = { status };
      if (status !== 'active') {
        values.ended_at = new Date().toISOString();
      }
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
      if (!data) return res.status(404).json({ success: false, message: 'Sesi aktif tidak ditemukan.' });
return res.status(200).json({
  success: true,
  message: 'Status sesi berhasil diperbarui.',
  status,
  session_id: data.session_id
});
    } catch (error) {
      console.error('Pembaruan status sesi akun modul:', error);
      return res.status(500).json({ success: false, message: 'Gagal memperbarui status sesi.' });
    }
  }

  router.post('/module-events/logout', requireModuleEventKey, (req: any, res: any) =>
    updateSessionStatus(req, res, 'logged_out'));

  router.post('/module-events/session-status', requireModuleEventKey, (req: any, res: any) => {
    const { status } = req.body || {};
    if (status !== 'expired' && status !== 'revoked') {
      return res.status(400).json({ success: false, message: 'Status hanya boleh expired atau revoked.' });
    }
    return updateSessionStatus(req, res, status);
  });

  return router;
}