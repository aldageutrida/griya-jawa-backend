const { randomUUID } = require('crypto');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');

const INTEGRATION_MODULES = new Set([
  'warung_jati',
  'kang_jati',
  'sejati',
  'aksi_jati',
  'bank_design'
]);

const ACCOUNT_FIELDS = [
  'id',
  'module_name',
  'module_user_id',
  'full_name',
  'email',
  'phone',
  'role',
  'profile_photo_url',
  'account_status',
  'last_login_at',
  'created_at',
  'updated_at'
].join(', ');

function moduleAuthClient(moduleName, authClients) {
  if (authClients[moduleName]) return authClients[moduleName];

  const prefix = moduleName.toUpperCase();
  const url = process.env[`${prefix}_SUPABASE_URL`] || process.env.SUPABASE_URL;
  const anonKey = process.env[`${prefix}_SUPABASE_ANON_KEY`] || process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;

  authClients[moduleName] = createClient(url, anonKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false
    }
  });
  return authClients[moduleName];
}

function validDeviceInfo(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const allowedFields = new Map([
    ['device_name', 120],
    ['platform', 40],
    ['os', 80],
    ['app_version', 40],
    ['browser', 80]
  ]);
  const fields = Object.keys(value);
  return fields.length <= allowedFields.size && fields.every((field) =>
    allowedFields.has(field) &&
    typeof value[field] === 'string' &&
    value[field].length <= allowedFields.get(field)
  );
}

function isUuid(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function getProfile(user) {
  const metadata = user.user_metadata || {};
  const appMetadata = user.app_metadata || {};
  const bannedUntil = user.banned_until ? new Date(user.banned_until).getTime() : 0;
  return {
    module_user_id: user.id,
    full_name: typeof metadata.full_name === 'string'
      ? metadata.full_name.slice(0, 120)
      : typeof metadata.name === 'string' ? metadata.name.slice(0, 120) : null,
    email: typeof user.email === 'string' ? user.email.slice(0, 254).toLowerCase() : null,
    phone: typeof user.phone === 'string' ? user.phone.slice(0, 40) : null,
    role: typeof appMetadata.role === 'string' ? appMetadata.role.slice(0, 80) : null,
    profile_photo_url: typeof metadata.avatar_url === 'string'
      ? metadata.avatar_url.slice(0, 2048)
      : typeof metadata.picture === 'string' ? metadata.picture.slice(0, 2048) : null,
    account_status: bannedUntil > Date.now() ? 'banned' : 'active'
  };
}

function createUserProfileRouter(supabase, authClients = {}) {
  const router = express.Router();

  async function requireModuleUser(req, res, next) {
    const moduleName = req.params.moduleName;
    if (!INTEGRATION_MODULES.has(moduleName)) {
      return res.status(400).json({ success: false, message: 'Nama modul tidak valid.' });
    }

    const [scheme, token, ...extra] = (req.get('authorization') || '').split(' ');
    if (scheme !== 'Bearer' || !token || extra.length > 0) {
      return res.status(401).json({ success: false, message: 'Access token modul wajib diisi.' });
    }

    const client = moduleAuthClient(moduleName, authClients);
    if (!client) {
      return res.status(503).json({ success: false, message: 'Konfigurasi Supabase modul belum tersedia.' });
    }

    try {
      const { data, error } = await client.auth.getUser(token);
      if (error || !data?.user?.id) {
        if (error && error.status !== 401 && error.status !== 403) {
          console.error('Verifikasi token Supabase modul:', error);
          return res.status(503).json({ success: false, message: 'Verifikasi token modul gagal.' });
        }
        return res.status(401).json({ success: false, message: 'Access token modul tidak valid atau kedaluwarsa.' });
      }

      req.profileModuleName = moduleName;
      req.profileModuleUser = data.user;
      return next();
    } catch (error) {
      console.error('Verifikasi token Supabase modul:', error);
      return res.status(503).json({ success: false, message: 'Verifikasi token modul gagal.' });
    }
  }

  async function getOwnedAccount(req) {
    return supabase
      .from('user_module_accounts_griya')
      .select('id')
      .eq('module_name', req.profileModuleName)
      .eq('module_user_id', req.profileModuleUser.id)
      .maybeSingle();
  }

  router.post('/api/profile/:moduleName/device-token', requireModuleUser, async (req, res) => {
    const { fcm_token: fcmToken } = req.body || {};
    if (typeof fcmToken !== 'string' || !fcmToken.trim() || fcmToken.length > 4096) {
      return res.status(400).json({ success: false, message: 'fcm_token wajib diisi dan maksimal 4096 karakter.' });
    }

    try {
      const { data, error } = await supabase
        .from('device_tokens')
        .upsert([{
          module_name: req.profileModuleName,
          module_user_id: req.profileModuleUser.id,
          fcm_token: fcmToken.trim(),
          updated_at: new Date().toISOString()
        }], { onConflict: 'module_name,module_user_id,fcm_token' })
        .select('id, module_name, module_user_id, updated_at')
        .single();
      if (error) throw error;
      return res.status(200).json({ success: true, data });
    } catch (error) {
      console.error('Pendaftaran token perangkat:', error);
      return res.status(500).json({ success: false, message: 'Gagal mendaftarkan token perangkat.' });
    }
  });

  router.get('/api/profile/:moduleName/notifications', requireModuleUser, async (req, res) => {
    const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
    const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
      return res.status(400).json({ success: false, message: 'limit harus 1-100 dan offset harus bilangan >= 0.' });
    }

    try {
      const { data, error, count } = await supabase
        .from('notifications')
        .select('id, target_user_id, module_name, title, body, is_read, created_at', { count: 'exact' })
        .eq('module_name', req.profileModuleName)
        .eq('target_user_id', req.profileModuleUser.id)
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);
      if (error) throw error;
      return res.status(200).json({ success: true, total: count || 0, data: data || [] });
    } catch (error) {
      console.error('Pengambilan notifikasi akun modul:', error);
      return res.status(500).json({ success: false, message: 'Gagal mengambil notifikasi.' });
    }
  });

  router.post('/api/profile/:moduleName/login', requireModuleUser, async (req, res) => {
    try {
      const deviceInfo = req.body?.device_info === undefined ? {} : req.body.device_info;
      if (!validDeviceInfo(deviceInfo)) {
        return res.status(400).json({
          success: false,
          message: 'device_info hanya boleh berisi device_name, platform, os, app_version, dan browser berupa teks.'
        });
      }

      const now = new Date().toISOString();
      const account = getProfile(req.profileModuleUser);
      const { data: savedAccount, error: accountError } = await supabase
        .from('user_module_accounts_griya')
        .upsert([{
          ...account,
          module_name: req.profileModuleName,
          last_login_at: now,
          updated_at: now
        }], { onConflict: 'module_name,module_user_id' })
        .select('id')
        .single();
      if (accountError) throw accountError;

      const sessionId = randomUUID();
      const { error: sessionError } = await supabase
        .from('user_login_history_griya')
        .insert([{
          account_id: savedAccount.id,
          session_id: sessionId,
          login_at: now,
          status: 'active',
          device_info: deviceInfo
        }]);
      if (sessionError) throw sessionError;

      return res.status(201).json({
        success: true,
        message: 'Login akun modul berhasil dicatat.',
        data: { account_id: savedAccount.id, session_id: sessionId, status: 'active' }
      });
    } catch (error) {
      console.error('Pencatatan login akun modul:', error);
      return res.status(500).json({ success: false, message: 'Gagal mencatat login akun modul.' });
    }
  });

  async function getAccounts(req, res) {
    try {
      const { data, error } = await supabase
        .from('user_module_accounts_griya')
        .select(ACCOUNT_FIELDS)
        .eq('module_name', req.profileModuleName)
        .eq('module_user_id', req.profileModuleUser.id)
        .maybeSingle();
      if (error) throw error;
      return res.status(200).json({
        success: true,
        total: data ? 1 : 0,
        data: data ? [data] : []
      });
    } catch (error) {
      console.error('Pengambilan akun modul:', error);
      return res.status(500).json({ success: false, message: 'Gagal mengambil akun modul.' });
    }
  }

  router.get('/api/profile/:moduleName/accounts', requireModuleUser, getAccounts);
  router.get('/api/profile/:moduleName/account', requireModuleUser, getAccounts);

  router.get('/api/profile/:moduleName/sessions', requireModuleUser, async (req, res) => {
    const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
    const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
      return res.status(400).json({ success: false, message: 'limit harus 1-100 dan offset harus bilangan >= 0.' });
    }

    try {
      const { data: account, error: accountError } = await getOwnedAccount(req);
      if (accountError) throw accountError;
      if (!account) return res.status(200).json({ success: true, total: 0, data: [] });

      const { data, error, count } = await supabase
        .from('user_login_history_griya')
        .select('session_id, login_at, logout_at, status, device_info', { count: 'exact' })
        .eq('account_id', account.id)
        .order('login_at', { ascending: false })
        .range(offset, offset + limit - 1);
      if (error) throw error;
      return res.status(200).json({ success: true, total: count || 0, data: data || [] });
    } catch (error) {
      console.error('Pengambilan riwayat sesi modul:', error);
      return res.status(500).json({ success: false, message: 'Gagal mengambil riwayat sesi.' });
    }
  });

  router.post('/api/profile/:moduleName/logout', requireModuleUser, async (req, res) => {
    const { session_id: sessionId } = req.body || {};
    if (!isUuid(sessionId)) {
      return res.status(400).json({ success: false, message: 'session_id harus UUID yang valid.' });
    }

    try {
      const { data: account, error: accountError } = await getOwnedAccount(req);
      if (accountError) throw accountError;
      if (!account) return res.status(404).json({ success: false, message: 'Sesi tidak ditemukan.' });

      const { data, error } = await supabase
        .from('user_login_history_griya')
        .update({ status: 'logged_out', logout_at: new Date().toISOString() })
        .eq('account_id', account.id)
        .eq('session_id', sessionId)
        .eq('status', 'active')
        .select('session_id')
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ success: false, message: 'Sesi aktif tidak ditemukan.' });
      return res.status(200).json({ success: true, message: 'Logout berhasil dicatat.' });
    } catch (error) {
      console.error('Pencatatan logout akun modul:', error);
      return res.status(500).json({ success: false, message: 'Gagal mencatat logout.' });
    }
  });

  router.delete('/api/profile/:moduleName/sessions/:sessionId', requireModuleUser, async (req, res) => {
    if (!isUuid(req.params.sessionId)) {
      return res.status(400).json({ success: false, message: 'session_id harus UUID yang valid.' });
    }
    try {
      const { data: account, error: accountError } = await getOwnedAccount(req);
      if (accountError) throw accountError;
      if (!account) return res.status(404).json({ success: false, message: 'Riwayat sesi tidak ditemukan.' });

      const { data, error } = await supabase
        .from('user_login_history_griya')
        .delete()
        .eq('account_id', account.id)
        .eq('session_id', req.params.sessionId)
        .select('session_id')
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ success: false, message: 'Riwayat sesi tidak ditemukan.' });
      return res.status(200).json({ success: true, message: 'Riwayat sesi dihapus.' });
    } catch (error) {
      console.error('Penghapusan riwayat sesi modul:', error);
      return res.status(500).json({ success: false, message: 'Gagal menghapus riwayat sesi.' });
    }
  });

  router.delete('/api/profile/:moduleName/sessions', requireModuleUser, async (req, res) => {
    try {
      const { data: account, error: accountError } = await getOwnedAccount(req);
      if (accountError) throw accountError;
      if (!account) return res.status(200).json({ success: true, deleted: 0 });

      const { count, error } = await supabase
        .from('user_login_history_griya')
        .delete({ count: 'exact' })
        .eq('account_id', account.id);
      if (error) throw error;
      return res.status(200).json({ success: true, deleted: count || 0 });
    } catch (error) {
      console.error('Penghapusan seluruh riwayat sesi modul:', error);
      return res.status(500).json({ success: false, message: 'Gagal menghapus riwayat sesi.' });
    }
  });

  return router;
}

module.exports = createUserProfileRouter;
