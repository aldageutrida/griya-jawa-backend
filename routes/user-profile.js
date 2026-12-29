const { randomUUID } = require('crypto');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const {
  requireRegisteredDevice
} = require('../services/device-auth');
const { ModuleLogoutError, requestModuleLogout } = require('../services/module-logout');
const { getActiveSessionDeviceIds } = require('../services/module-sessions');

const INTEGRATION_MODULES = new Set([
  'warung_jati',
  'kang_jati',
  'sejati',
  'aksi_jati',
  'bank_design'
]);

function moduleAuthClient(moduleName, authClients) {
  if (authClients[moduleName]) return authClients[moduleName];
  const prefix = moduleName.toUpperCase();
  const url = process.env[`${prefix}_SUPABASE_URL`] || process.env.SUPABASE_URL;
  const anonKey = process.env[`${prefix}_SUPABASE_ANON_KEY`] || process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;
  authClients[moduleName] = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false }
  });
  return authClients[moduleName];
}

function validDeviceInfo(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const allowed = {
    device_name: 120,
    platform: 40,
    os: 80,
    app_version: 40,
    browser: 80
  };
  return Object.keys(value).length <= Object.keys(allowed).length
    && Object.entries(value).every(([key, item]) =>
      Object.hasOwn(allowed, key) && typeof item === 'string' && item.length <= allowed[key]);
}

function isUuid(value) {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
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

function pagination(req) {
  const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
  return Number.isInteger(limit) && limit >= 1 && limit <= 100
    && Number.isInteger(offset) && offset >= 0
    ? { limit, offset }
    : null;
}

async function accountsById(supabase, accountIds) {
  if (!accountIds.length) return {};
  const { data, error } = await supabase
    .from('user_module_accounts_griya')
    .select('id, module_name, module_user_id, full_name, email, profile_photo_url')
    .in('id', [...new Set(accountIds)]);
  if (error) throw error;
  return Object.fromEntries((data || []).map((account) => [account.id, account]));
}

async function moduleAccountIds(supabase, moduleName, moduleUserId, deviceId) {
  const { data, error } = await supabase
    .from('user_module_accounts_griya')
    .select('id')
    .eq('module_name', moduleName)
    .eq('module_user_id', moduleUserId)
    .eq('device_id', deviceId);
  if (error) throw error;
  return (data || []).map((account) => account.id);
}

// ===== FUNGSI BANTU BARU =====
async function activeAccountsForDevice(supabase, deviceId) {
  const { data, error } = await supabase
    .from('user_login_history_griya')
    .select('account_id, account:user_module_accounts_griya!inner(id, module_name, module_user_id, full_name, email, profile_photo_url)')
    .eq('device_id', deviceId)
    .eq('status', 'active');
  if (error) throw error;
  const map = new Map();
  (data || []).forEach((row) => {
    const acc = row.account;
    if (acc && acc.id && !map.has(acc.id)) map.set(acc.id, acc);
  });
  return [...map.values()];
}

function createUserProfileRouter(supabase, authClients = {}, options = {}) {
  const router = express.Router();
  const moduleLogout = options.requestModuleLogout || requestModuleLogout;

  async function requireModuleUser(req, res, next) {
    const moduleName = req.params.moduleName;
    if (!INTEGRATION_MODULES.has(moduleName)) {
      return res.status(400).json({ success: false, message: 'Nama modul tidak valid.', data: null });
    }
    const [scheme, token, ...extra] = (req.get('authorization') || '').split(' ');
    if (scheme !== 'Bearer' || !token || extra.length > 0) {
      return res.status(401).json({ success: false, message: 'Access token modul wajib diisi.', data: null });
    }
    const client = moduleAuthClient(moduleName, authClients);
    if (!client) {
      return res.status(503).json({ success: false, message: 'Konfigurasi Supabase modul belum tersedia.', data: null });
    }
    try {
      const { data, error } = await client.auth.getUser(token);
      if (error || !data?.user?.id) {
        return res.status(401).json({ success: false, message: 'Access token modul tidak valid atau kedaluwarsa.', data: null });
      }
      req.profileModuleName = moduleName;
      req.profileModuleUser = data.user;
      return next();
    } catch (error) {
      console.error('Verifikasi token Supabase modul:', error);
      return res.status(503).json({ success: false, message: 'Verifikasi token modul gagal.', data: null });
    }
  }

  async function logoutDeviceSession(deviceId, sessionId, moduleIdentity) {
    const { data: history, error: historyError } = await supabase
      .from('user_login_history_griya')
      .select('account_id, session_id')
      .eq('device_id', deviceId)
      .eq('session_id', sessionId)
      .eq('status', 'active')
      .maybeSingle();
    if (historyError) throw historyError;
    if (!history) return null;

    const { data: account, error: accountError } = await supabase
      .from('user_module_accounts_griya')
      .select('module_name, module_user_id')
      .eq('id', history.account_id)
      .eq('device_id', deviceId)
      .maybeSingle();
    if (accountError) throw accountError;
    if (!account ||
        (moduleIdentity && (account.module_name !== moduleIdentity.moduleName ||
          account.module_user_id !== moduleIdentity.moduleUserId))) {
      return null;
    }

    await moduleLogout({
      moduleName: account.module_name,
      moduleUserId: account.module_user_id,
      deviceId,
      sessionId
    });

    const endedAt = new Date().toISOString();
    const { data, error } = await supabase
      .from('user_login_history_griya')
      .update({ status: 'logged_out', ended_at: endedAt })
      .eq('device_id', deviceId)
      .eq('account_id', history.account_id)
      .eq('session_id', sessionId)
      .eq('status', 'active')
      .select('session_id')
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      const { data: completedSession, error: completedSessionError } = await supabase
        .from('user_login_history_griya')
        .select('session_id, ended_at')
        .eq('device_id', deviceId)
        .eq('account_id', history.account_id)
        .eq('session_id', sessionId)
        .eq('status', 'logged_out')
        .maybeSingle();
      if (completedSessionError) throw completedSessionError;
      if (!completedSession) return null;
      return {
        session_id: completedSession.session_id,
        status: 'logged_out',
        ended_at: completedSession.ended_at
      };
    }
    return { session_id: data.session_id, status: 'logged_out', ended_at: endedAt };
  }

  router.get('/api/profile', (req, res, next) =>
  requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
    try {
      const [currentRes, accountsRes, sessionsRes, historyRes] = await Promise.all([
        supabase.from('user_module_accounts_griya')
          .select('*').eq('device_id', req.deviceId)
          .order('last_used_at', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('user_module_accounts_griya')
          .select('id, module_name, module_user_id, full_name, email, phone, role, profile_photo_url, account_status, last_login_at, last_used_at')
          .eq('device_id', req.deviceId)
          .order('last_used_at', { ascending: false }),
        supabase.from('user_login_history_griya')
          .select('id, account_id, session_id, login_at, ended_at, status, device_info')
          .eq('device_id', req.deviceId).eq('status', 'active')
          .order('login_at', { ascending: false }),
        supabase.from('user_login_history_griya')
          .select('id, account_id, session_id, login_at, ended_at, status, device_info')
          .eq('device_id', req.deviceId)
          .order('login_at', { ascending: false }).limit(20)
      ]);
      if (currentRes.error) throw currentRes.error;
      if (accountsRes.error) throw accountsRes.error;
      if (sessionsRes.error) throw sessionsRes.error;
      if (historyRes.error) throw historyRes.error;

      const ids = [...new Set([
        ...(accountsRes.data || []).map(a => a.id),
        ...(sessionsRes.data || []).map(s => s.account_id),
        ...(historyRes.data || []).map(h => h.account_id)
      ])];
      const map = ids.length ? await accountsById(supabase, ids) : {};

      return res.status(200).json({
        success: true,
        message: 'Profil berhasil diambil.',
        data: {
          current_account: currentRes.data || null,
          accounts: accountsRes.data || [],
          sessions: (sessionsRes.data || []).map(s => ({ ...s, account: map[s.account_id] || null })),
          login_history: (historyRes.data || []).map(h => ({ ...h, account: map[h.account_id] || null }))
        }
      });
    } catch (error) {
      console.error('Pengambilan profil:', error);
      return res.status(500).json({ success: false, message: 'Gagal mengambil profil.', data: null });
    }
  });

  router.get('/api/profile/accounts', (req, res, next) =>
    requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
      try {
        const { data, error } = await supabase
          .from('user_module_accounts_griya')
          .select('id, module_name, module_user_id, full_name, email, phone, role, profile_photo_url, account_status, last_login_at, last_used_at')
          .eq('device_id', req.deviceId)
          .order('last_used_at', { ascending: false });
        if (error) throw error;
        return res.status(200).json({
          success: true,
          message: 'Daftar akun modul berhasil diambil.',
          total: data?.length || 0,
          data: data || []
        });
      } catch (error) {
        console.error('Pengambilan akun:', error);
        return res.status(500).json({ success: false, message: 'Gagal mengambil akun modul.', data: null });
      }
    });

  router.get('/api/profile/sessions', (req, res, next) =>
    requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
      const page = pagination(req);
      if (!page) return res.status(400).json({ success: false, message: 'limit harus 1-100 dan offset harus bilangan >= 0.', data: null });
      try {
        const { data, error, count } = await supabase
          .from('user_login_history_griya')
          .select('id, account_id, session_id, login_at, ended_at, status, device_info', { count: 'exact' })
          .eq('device_id', req.deviceId)
          .eq('status', 'active')
          .order('login_at', { ascending: false })
          .range(page.offset, page.offset + page.limit - 1);
        if (error) throw error;
        const accountMap = await accountsById(supabase, (data || []).map((item) => item.account_id));
        const sessions = (data || []).map((item) => ({
          ...item,
          login_at: item.login_at,
          ended_at: item.ended_at,
          account: accountMap[item.account_id] || null
        }));
        return res.status(200).json({
          success: true,
          message: 'Daftar sesi aktif berhasil diambil.',
          total: count || 0,
          limit: page.limit,
          offset: page.offset,
          data: sessions
        });
      } catch (error) {
        console.error('Pengambilan sesi aktif:', error);
        return res.status(500).json({ success: false, message: 'Gagal mengambil sesi aktif.', data: null });
      }
    });

  router.post('/api/profile/sessions/:sessionId/logout', (req, res, next) =>
    requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
      if (!isUuid(req.params.sessionId)) {
        return res.status(400).json({ success: false, message: 'session_id harus UUID yang valid.', data: null });
      }
      try {
        const data = await logoutDeviceSession(req.deviceId, req.params.sessionId);
        if (!data) return res.status(404).json({ success: false, message: 'Sesi aktif tidak ditemukan.', data: null });
        return res.status(200).json({
          success: true,
          message: 'Sesi modul berhasil diakhiri.',
          data
        });
      } catch (error) {
        if (error instanceof ModuleLogoutError) {
          return res.status(error.statusCode).json({ success: false, message: error.message, data: null });
        }
        console.error('Logout sesi:', error);
        return res.status(500).json({ success: false, message: 'Gagal mengakhiri sesi.', data: null });
      }
    });

  router.get('/api/profile/login-history', (req, res, next) =>
    requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
      const page = pagination(req);
      if (!page) return res.status(400).json({ success: false, message: 'limit harus 1-100 dan offset harus bilangan >= 0.', data: null });
      try {
        const { data, error, count } = await supabase
          .from('user_login_history_griya')
          .select('id, account_id, session_id, login_at, ended_at, status, device_info', { count: 'exact' })
          .eq('device_id', req.deviceId)
          .order('login_at', { ascending: false })
          .range(page.offset, page.offset + page.limit - 1);
        if (error) throw error;
        const accountMap = await accountsById(supabase, (data || []).map((item) => item.account_id));
        const history = (data || []).map((item) => ({ ...item, account: accountMap[item.account_id] || null }));
        return res.status(200).json({
          success: true,
          message: 'Riwayat login berhasil diambil.',
          total: count || 0,
          limit: page.limit,
          offset: page.offset,
          data: history
        });
      } catch (error) {
        console.error('Pengambilan riwayat login:', error);
        return res.status(500).json({ success: false, message: 'Gagal mengambil riwayat login.', data: null });
      }
    });

  router.delete('/api/profile/login-history/:id', (req, res, next) =>
    requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
      if (!isUuid(req.params.id)) return res.status(400).json({ success: false, message: 'id riwayat harus UUID yang valid.', data: null });
      try {
        const { data, error } = await supabase
          .from('user_login_history_griya')
          .delete()
          .eq('device_id', req.deviceId)
          .eq('id', req.params.id)
          .neq('status', 'active')
          .select('id')
          .maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ success: false, message: 'Riwayat nonaktif tidak ditemukan; sesi aktif tidak dapat dihapus.', data: null });
        return res.status(200).json({ success: true, message: 'Riwayat login berhasil dihapus.', data: { id: data.id } });
      } catch (error) {
        console.error('Penghapusan riwayat login:', error);
        return res.status(500).json({ success: false, message: 'Gagal menghapus riwayat login.', data: null });
      }
    });

  router.delete('/api/profile/login-history', (req, res, next) =>
    requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
      try {
        const { count, error } = await supabase
          .from('user_login_history_griya')
          .delete({ count: 'exact' })
          .eq('device_id', req.deviceId)
          .neq('status', 'active');
        if (error) throw error;
        return res.status(200).json({
          success: true,
          message: 'Seluruh riwayat login perangkat berhasil dihapus.',
          deleted: count || 0,
          data: null
        });
      } catch (error) {
        console.error('Penghapusan seluruh riwayat login:', error);
        return res.status(500).json({ success: false, message: 'Gagal menghapus riwayat login.', data: null });
      }
    });

  // =====================================================
  // ENDPOINT NOTIFIKASI BERBASIS PERANGKAT (SESUAI REVISI FRONTEND)
  // =====================================================

  async function handleFcmToken(req, res) {
    const { fcm_token: fcmToken } = req.body || {};
    if (!fcmToken || typeof fcmToken !== 'string' || fcmToken.length > 4096) {
      return res.status(400).json({ success: false, message: 'fcm_token wajib diisi dan maksimal 4096 karakter.', data: null });
    }
    try {
      const accounts = await activeAccountsForDevice(supabase, req.deviceId);
      if (!accounts.length) {
        return res.status(404).json({ success: false, message: 'Tidak ada sesi modul aktif di perangkat ini.', data: null });
      }
      const now = new Date().toISOString();
      const rows = accounts.map((a) => ({
        module_name: a.module_name,
        module_user_id: a.module_user_id,
        device_id: req.deviceId,
        fcm_token: fcmToken.trim(),
        updated_at: now
      }));
      const { error } = await supabase
        .from('device_tokens')
        .upsert(rows, { onConflict: 'module_name,module_user_id,device_id,fcm_token' });
      if (error) throw error;
      return res.status(200).json({
        success: true,
        message: 'Token perangkat berhasil disimpan untuk semua sesi aktif.',
        data: { saved_for: rows.length }
      });
    } catch (error) {
      console.error('Simpan FCM token perangkat:', error);
      return res.status(500).json({ success: false, message: 'Gagal menyimpan token perangkat.', data: null });
    }
  }

  router.post('/api/device/fcm-token',
    (req, res, next) => requireRegisteredDevice(supabase, req, res, next), handleFcmToken);
  router.post('/api/notifications/device-tokens',
    (req, res, next) => requireRegisteredDevice(supabase, req, res, next), handleFcmToken);

  router.get('/api/notifications', (req, res, next) =>
    requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
    const page = pagination(req);
    if (!page) return res.status(400).json({ success: false, message: 'limit harus 1-100 dan offset harus bilangan >= 0.', data: null });
    try {
      const accounts = await activeAccountsForDevice(supabase, req.deviceId);
      if (!accounts.length) {
        return res.status(200).json({ success: true, message: 'Tidak ada notifikasi.', total: 0, data: [] });
      }
      const pairs = accounts.map((a) => `and(module_name.eq.${a.module_name},target_user_id.eq.${a.module_user_id})`).join(',');
      const { data, error, count } = await supabase
        .from('notifications')
        .select('id, target_user_id, module_name, device_id, title, body, is_read, created_at', { count: 'exact' })
        .or(pairs)
        .or(`device_id.is.null,device_id.eq.${req.deviceId}`)
        .order('created_at', { ascending: false })
        .range(page.offset, page.offset + page.limit - 1);
      if (error) throw error;
      return res.status(200).json({
        success: true,
        message: 'Notifikasi berhasil diambil.',
        total: count || 0,
        limit: page.limit,
        offset: page.offset,
        data: data || []
      });
    } catch (error) {
      console.error('Ambil notifikasi perangkat:', error);
      return res.status(500).json({ success: false, message: 'Gagal mengambil notifikasi.', data: null });
    }
  });

  router.patch('/api/notifications/read-all', (req, res, next) =>
    requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
    try {
      const accounts = await activeAccountsForDevice(supabase, req.deviceId);
      if (!accounts.length) {
        return res.status(200).json({ success: true, message: 'Tidak ada notifikasi untuk ditandai.', updated: 0, data: null });
      }
      const pairs = accounts.map((a) => `and(module_name.eq.${a.module_name},target_user_id.eq.${a.module_user_id})`).join(',');
      const { data, error, count } = await supabase
        .from('notifications')
        .update({ is_read: true }, { count: 'exact' })
        .or(pairs)
        .or(`device_id.is.null,device_id.eq.${req.deviceId}`)
        .eq('is_read', false)
        .select('id');
      if (error) throw error;
      return res.status(200).json({
        success: true,
        message: 'Seluruh notifikasi berhasil ditandai sudah dibaca.',
        updated: count ?? data?.length ?? 0,
        data: null
      });
    } catch (error) {
      console.error('Tandai semua notifikasi dibaca:', error);
      return res.status(500).json({ success: false, message: 'Gagal menandai seluruh notifikasi sudah dibaca.', data: null });
    }
  });

  router.patch('/api/notifications/:id/read', (req, res, next) =>
    requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
    if (!isUuid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'notification_id harus UUID yang valid.', data: null });
    }
    try {
      const accounts = await activeAccountsForDevice(supabase, req.deviceId);
      if (!accounts.length) {
        return res.status(404).json({ success: false, message: 'Notifikasi tidak ditemukan.', data: null });
      }
      const pairs = accounts.map((a) => `and(module_name.eq.${a.module_name},target_user_id.eq.${a.module_user_id})`).join(',');
      const { data, error } = await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('id', req.params.id)
        .or(pairs)
        .or(`device_id.is.null,device_id.eq.${req.deviceId}`)
        .select('id, is_read')
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ success: false, message: 'Notifikasi tidak ditemukan.', data: null });
      return res.status(200).json({ success: true, message: 'Notifikasi berhasil ditandai sudah dibaca.', data });
    } catch (error) {
      console.error('Tandai notifikasi dibaca:', error);
      return res.status(500).json({ success: false, message: 'Gagal menandai notifikasi sudah dibaca.', data: null });
    }
  });

  router.delete('/api/notifications/:id', (req, res, next) =>
    requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
    if (!isUuid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'notification_id harus UUID yang valid.', data: null });
    }
    try {
      const accounts = await activeAccountsForDevice(supabase, req.deviceId);
      if (!accounts.length) {
        return res.status(404).json({ success: false, message: 'Notifikasi tidak ditemukan.', data: null });
      }
      const pairs = accounts.map((a) => `and(module_name.eq.${a.module_name},target_user_id.eq.${a.module_user_id})`).join(',');
      const { data, error } = await supabase
        .from('notifications')
        .delete()
        .eq('id', req.params.id)
        .or(pairs)
        .or(`device_id.is.null,device_id.eq.${req.deviceId}`)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ success: false, message: 'Notifikasi tidak ditemukan.', data: null });
      return res.status(200).json({ success: true, message: 'Notifikasi berhasil dihapus.', data });
    } catch (error) {
      console.error('Hapus notifikasi:', error);
      return res.status(500).json({ success: false, message: 'Gagal menghapus notifikasi.', data: null });
    }
  });

  router.post('/api/profile/:moduleName/login', requireModuleUser,
    (req, res, next) => requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
      try {
        const deviceInfo = req.body?.device_info === undefined ? {} : req.body.device_info;
        if (!validDeviceInfo(deviceInfo)) {
          return res.status(400).json({ success: false, message: 'device_info tidak valid.', data: null });
        }
        const now = new Date().toISOString();
        const account = getProfile(req.profileModuleUser);
        const { data: savedAccount, error: accountError } = await supabase
          .from('user_module_accounts_griya')
          .upsert([{
            ...account,
            device_id: req.deviceId,
            module_name: req.profileModuleName,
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
            account_id: savedAccount.id,
            device_id: req.deviceId,
            session_id: sessionId,
            login_at: now,
            status: 'active',
            device_info: deviceInfo
          }]);
        if (sessionError) throw sessionError;
        return res.status(201).json({
          success: true,
          message: 'Login akun modul berhasil dicatat.',
          data: { account_id: savedAccount.id, session_id: sessionId, status: 'active', device_id: req.deviceId }
        });
      } catch (error) {
        console.error('Pencatatan login:', error);
        return res.status(500).json({ success: false, message: 'Gagal mencatat login akun modul.', data: null });
      }
    });

  router.post('/api/profile/:moduleName/activity', requireModuleUser,
    (req, res, next) => requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
      try {
        const now = new Date().toISOString();
        const { data, error } = await supabase
          .from('user_module_accounts_griya')
          .update({ last_used_at: now })
          .eq('device_id', req.deviceId)
          .eq('module_name', req.profileModuleName)
          .eq('module_user_id', req.profileModuleUser.id)
          .select('id, last_used_at')
          .maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ success: false, message: 'Akun modul belum terdaftar pada perangkat ini.', data: null });
        return res.status(200).json({ success: true, message: 'Aktivitas akun berhasil diperbarui.', data });
      } catch (error) {
        console.error('Pembaruan aktivitas akun modul:', error);
        return res.status(500).json({ success: false, message: 'Gagal memperbarui aktivitas akun.', data: null });
      }
    });

  router.post('/api/profile/:moduleName/device-token', requireModuleUser,
    (req, res, next) => requireRegisteredDevice(supabase, req, res, next),
    async (req, res) => {
    const { fcm_token: fcmToken } = req.body || {};
    if (!fcmToken || fcmToken.length > 4096) {
      return res.status(400).json({ success: false, message: 'fcm_token wajib diisi dan maksimal 4096 karakter.', data: null });
    }
    try {
      const activeDeviceIds = await getActiveSessionDeviceIds(supabase, {
        moduleName: req.profileModuleName,
        moduleUserId: req.profileModuleUser.id,
        deviceId: req.deviceId
      });
      if (!activeDeviceIds.includes(req.deviceId)) {
        return res.status(403).json({
          success: false,
          message: 'Sesi login aktif untuk akun ini tidak ditemukan di perangkat.',
          data: null
        });
      }

      const { data, error } = await supabase
        .from('device_tokens')
        .upsert([{
          module_name: req.profileModuleName,
          module_user_id: req.profileModuleUser.id,
          device_id: req.deviceId,
          fcm_token: fcmToken.trim(),
          updated_at: new Date().toISOString()
        }], { onConflict: 'module_name,module_user_id,device_id,fcm_token' })
        .select('id, module_name, module_user_id, device_id, updated_at')
        .single();
      if (error) throw error;
      return res.status(200).json({ success: true, message: 'Token perangkat berhasil disimpan.', data });
    } catch (error) {
      console.error('Pendaftaran token perangkat:', error);
      return res.status(500).json({ success: false, message: 'Gagal mendaftarkan token perangkat.', data: null });
    }
  });

  router.get('/api/profile/:moduleName/notifications', requireModuleUser, async (req, res) => {
    const page = pagination(req);
    if (!page) return res.status(400).json({ success: false, message: 'limit harus 1-100 dan offset harus bilangan >= 0.', data: null });
    try {
      const { data, error, count } = await supabase
        .from('notifications')
        .select('id, target_user_id, module_name, title, body, is_read, created_at', { count: 'exact' })
        .eq('module_name', req.profileModuleName)
        .eq('target_user_id', req.profileModuleUser.id)
        .order('created_at', { ascending: false })
        .range(page.offset, page.offset + page.limit - 1);
      if (error) throw error;
      return res.status(200).json({ success: true, message: 'Notifikasi berhasil diambil.', total: count || 0, data: data || [] });
    } catch (error) {
      console.error('Pengambilan notifikasi:', error);
      return res.status(500).json({ success: false, message: 'Gagal mengambil notifikasi.', data: null });
    }
  });

  router.patch('/api/profile/:moduleName/notifications/read-all', requireModuleUser, async (req, res) => {
    try {
      const { data, error, count } = await supabase
        .from('notifications')
        .update({ is_read: true }, { count: 'exact' })
        .eq('module_name', req.profileModuleName)
        .eq('target_user_id', req.profileModuleUser.id)
        .eq('is_read', false)
        .select('id');
      if (error) throw error;
      return res.status(200).json({
        success: true,
        message: 'Seluruh notifikasi berhasil ditandai sudah dibaca.',
        updated: count ?? data?.length ?? 0,
        data: null
      });
    } catch (error) {
      console.error('Penandaan seluruh notifikasi sudah dibaca:', error);
      return res.status(500).json({ success: false, message: 'Gagal menandai seluruh notifikasi sudah dibaca.', data: null });
    }
  });

  router.patch('/api/profile/:moduleName/notifications/:notificationId/read', requireModuleUser, async (req, res) => {
    if (!isUuid(req.params.notificationId)) {
      return res.status(400).json({ success: false, message: 'notification_id harus UUID yang valid.', data: null });
    }
    try {
      const { data, error } = await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('id', req.params.notificationId)
        .eq('module_name', req.profileModuleName)
        .eq('target_user_id', req.profileModuleUser.id)
        .select('id, is_read')
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ success: false, message: 'Notifikasi tidak ditemukan.', data: null });
      return res.status(200).json({ success: true, message: 'Notifikasi berhasil ditandai sudah dibaca.', data });
    } catch (error) {
      console.error('Penandaan notifikasi sudah dibaca:', error);
      return res.status(500).json({ success: false, message: 'Gagal menandai notifikasi sudah dibaca.', data: null });
    }
  });

  router.delete('/api/profile/:moduleName/notifications/:notificationId', requireModuleUser, async (req, res) => {
    if (!isUuid(req.params.notificationId)) {
      return res.status(400).json({ success: false, message: 'notification_id harus UUID yang valid.', data: null });
    }
    try {
      const { data, error } = await supabase
        .from('notifications')
        .delete()
        .eq('id', req.params.notificationId)
        .eq('module_name', req.profileModuleName)
        .eq('target_user_id', req.profileModuleUser.id)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ success: false, message: 'Notifikasi tidak ditemukan.', data: null });
      return res.status(200).json({ success: true, message: 'Notifikasi berhasil dihapus.', data });
    } catch (error) {
      console.error('Penghapusan notifikasi:', error);
      return res.status(500).json({ success: false, message: 'Gagal menghapus notifikasi.', data: null });
    }
  });

  router.get('/api/profile/:moduleName/accounts', requireModuleUser,
    (req, res, next) => requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
    try {
      const { data, error } = await supabase
        .from('user_module_accounts_griya')
        .select('id, module_name, module_user_id, full_name, email, phone, role, profile_photo_url, account_status, last_login_at, last_used_at')
        .eq('module_name', req.profileModuleName)
        .eq('module_user_id', req.profileModuleUser.id)
        .eq('device_id', req.deviceId)
        .order('last_used_at', { ascending: false });
      if (error) throw error;
      return res.status(200).json({ success: true, message: 'Akun modul berhasil diambil.', total: data?.length || 0, data: data || [] });
    } catch (error) {
      console.error('Pengambilan akun modul:', error);
      return res.status(500).json({ success: false, message: 'Gagal mengambil akun modul.', data: null });
    }
  });

  router.get('/api/profile/:moduleName/account', requireModuleUser, async (req, res) => {
    return res.status(200).json({
      success: true,
      message: 'Gunakan endpoint /api/profile/:moduleName/accounts untuk daftar akun.',
      data: null
    });
  });

  router.get('/api/profile/:moduleName/sessions', requireModuleUser,
    (req, res, next) => requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
    const page = pagination(req);
    if (!page) return res.status(400).json({ success: false, message: 'limit harus 1-100 dan offset harus bilangan >= 0.', data: null });
    try {
      const accountIds = await moduleAccountIds(supabase, req.profileModuleName, req.profileModuleUser.id, req.deviceId);
      if (!accountIds.length) return res.status(200).json({ success: true, message: 'Tidak ada riwayat sesi.', total: 0, data: [] });
      const { data, error, count } = await supabase
        .from('user_login_history_griya')
        .select('id, account_id, session_id, login_at, ended_at, status, device_info', { count: 'exact' })
        .in('account_id', accountIds)
        .order('login_at', { ascending: false })
        .range(page.offset, page.offset + page.limit - 1);
      if (error) throw error;
      return res.status(200).json({ success: true, message: 'Riwayat sesi berhasil diambil.', total: count || 0, data: data || [] });
    } catch (error) {
      console.error('Pengambilan riwayat sesi:', error);
      return res.status(500).json({ success: false, message: 'Gagal mengambil riwayat sesi.', data: null });
    }
  });

  router.post('/api/profile/:moduleName/logout', requireModuleUser,
    (req, res, next) => requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
    if (!isUuid(req.body?.session_id)) return res.status(400).json({ success: false, message: 'session_id harus UUID yang valid.', data: null });
    try {
      const data = await logoutDeviceSession(req.deviceId, req.body.session_id, {
        moduleName: req.profileModuleName,
        moduleUserId: req.profileModuleUser.id
      });
      if (!data) return res.status(404).json({ success: false, message: 'Sesi aktif tidak ditemukan.', data: null });
      return res.status(200).json({ success: true, message: 'Sesi modul berhasil diakhiri.', data });
    } catch (error) {
      if (error instanceof ModuleLogoutError) {
        return res.status(error.statusCode).json({ success: false, message: error.message, data: null });
      }
      console.error('Logout sesi modul:', error);
      return res.status(500).json({ success: false, message: 'Gagal mencatat logout.', data: null });
    }
  });

  router.delete('/api/profile/:moduleName/sessions/:sessionId', requireModuleUser,
    (req, res, next) => requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
    if (!isUuid(req.params.sessionId)) return res.status(400).json({ success: false, message: 'session_id harus UUID yang valid.', data: null });
    try {
      const accountIds = await moduleAccountIds(supabase, req.profileModuleName, req.profileModuleUser.id, req.deviceId);
      if (!accountIds.length) return res.status(404).json({ success: false, message: 'Riwayat sesi tidak ditemukan.', data: null });
      const { data, error } = await supabase
        .from('user_login_history_griya')
        .delete()
        .in('account_id', accountIds)
        .eq('session_id', req.params.sessionId)
        .neq('status', 'active')
        .select('session_id')
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ success: false, message: 'Riwayat nonaktif tidak ditemukan; sesi aktif tidak dapat dihapus.', data: null });
      return res.status(200).json({ success: true, message: 'Riwayat sesi dihapus.', data: { session_id: data.session_id } });
    } catch (error) {
      console.error('Penghapusan riwayat sesi:', error);
      return res.status(500).json({ success: false, message: 'Gagal menghapus riwayat sesi.', data: null });
    }
  });

  router.delete('/api/profile/:moduleName/sessions', requireModuleUser,
    (req, res, next) => requireRegisteredDevice(supabase, req, res, next), async (req, res) => {
    try {
      const accountIds = await moduleAccountIds(supabase, req.profileModuleName, req.profileModuleUser.id, req.deviceId);
      if (!accountIds.length) return res.status(200).json({ success: true, deleted: 0, data: null });
      const { count, error } = await supabase
        .from('user_login_history_griya')
        .delete({ count: 'exact' })
        .in('account_id', accountIds)
        .neq('status', 'active');
      if (error) throw error;
      return res.status(200).json({ success: true, message: 'Riwayat sesi dihapus.', deleted: count || 0, data: null });
    } catch (error) {
      console.error('Penghapusan seluruh riwayat sesi:', error);
      return res.status(500).json({ success: false, message: 'Gagal menghapus riwayat sesi.', data: null });
    }
  });

  return router;
}

module.exports = createUserProfileRouter;