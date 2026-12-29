import { randomUUID } from 'node:crypto';
import { Hono } from 'jsr:@hono/hono@^4';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { requireRegisteredDevice } from './device-auth.ts';
import { ModuleLogoutError, requestModuleLogout } from './module-logout.ts';
import { getActiveSessionDeviceIds } from './module-sessions.ts';
import { INTEGRATION_MODULES } from './module-api-keys.ts';

function moduleAuthClient(moduleName: string, authClients: Record<string, any>) {
  if (authClients[moduleName]) return authClients[moduleName];
  const prefix = moduleName.toUpperCase();
  const url = Deno.env.get(`${prefix}_SUPABASE_URL`) || Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get(`${prefix}_SUPABASE_ANON_KEY`) || Deno.env.get('SUPABASE_ANON_KEY');
  if (!url || !anonKey) return null;
  authClients[moduleName] = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false }
  });
  return authClients[moduleName];
}

function validDeviceInfo(value: any): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const allowed: Record<string, number> = {
    device_name: 120, platform: 40, os: 80, app_version: 40, browser: 80
  };
  return Object.keys(value).length <= Object.keys(allowed).length
    && Object.entries(value).every(([key, item]) =>
      Object.hasOwn(allowed, key) && typeof item === 'string' && (item as string).length <= allowed[key]);
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function getProfile(user: any) {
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

function pagination(c: any) {
  const limitRaw = c.req.query('limit');
  const offsetRaw = c.req.query('offset');
  const limit = limitRaw === undefined ? 50 : Number(limitRaw);
  const offset = offsetRaw === undefined ? 0 : Number(offsetRaw);
  return Number.isInteger(limit) && limit >= 1 && limit <= 100
    && Number.isInteger(offset) && offset >= 0
    ? { limit, offset }
    : null;
}

async function accountsById(supabase: any, accountIds: string[]) {
  if (!accountIds.length) return {};
  const { data, error } = await supabase
    .from('user_module_accounts_griya')
    .select('id, module_name, module_user_id, full_name, email, profile_photo_url')
    .in('id', [...new Set(accountIds)]);
  if (error) throw error;
  return Object.fromEntries((data || []).map((account: any) => [account.id, account]));
}

async function moduleAccountIds(supabase: any, moduleName: string, moduleUserId: string, deviceId: string) {
  const { data, error } = await supabase
    .from('user_module_accounts_griya')
    .select('id')
    .eq('module_name', moduleName)
    .eq('module_user_id', moduleUserId)
    .eq('device_id', deviceId);
  if (error) throw error;
  return (data || []).map((account: any) => account.id);
}

async function activeAccountsForDevice(supabase: any, deviceId: string) {
  const { data, error } = await supabase
    .from('user_login_history_griya')
    .select('account_id, account:user_module_accounts_griya!inner(id, module_name, module_user_id, full_name, email, profile_photo_url)')
    .eq('device_id', deviceId)
    .eq('status', 'active');
  if (error) throw error;
  const map = new Map<string, any>();
  (data || []).forEach((row: any) => {
    const acc = row.account;
    if (acc && acc.id && !map.has(acc.id)) map.set(acc.id, acc);
  });
  return [...map.values()];
}

export function createUserProfileRouter(supabase: any, authClients: Record<string, any> = {}, options: any = {}) {
  const app = new Hono();
  const moduleLogout = options.requestModuleLogout || requestModuleLogout;

  // Middleware verifikasi token modul (Bearer) untuk route /profile/:moduleName/*
  async function requireModuleUser(c: any, next: any) {
    const moduleName = c.req.param('moduleName');
    if (!INTEGRATION_MODULES.has(moduleName)) {
      return c.json({ success: false, message: 'Nama modul tidak valid.', data: null }, 400);
    }
    const auth = c.req.header('authorization') || '';
    const [scheme, token, ...extra] = auth.split(' ');
    if (scheme !== 'Bearer' || !token || extra.length > 0) {
      return c.json({ success: false, message: 'Access token modul wajib diisi.', data: null }, 401);
    }
    const client = moduleAuthClient(moduleName, authClients);
    if (!client) {
      return c.json({ success: false, message: 'Konfigurasi Supabase modul belum tersedia.', data: null }, 503);
    }
    try {
      const { data, error } = await client.auth.getUser(token);
      if (error || !data?.user?.id) {
        return c.json({ success: false, message: 'Access token modul tidak valid atau kedaluwarsa.', data: null }, 401);
      }
      c.set('profileModuleName', moduleName);
      c.set('profileModuleUser', data.user);
      await next();
    } catch (error) {
      console.error('Verifikasi token Supabase modul:', error);
      return c.json({ success: false, message: 'Verifikasi token modul gagal.', data: null }, 503);
    }
  }

  async function logoutDeviceSession(deviceId: string, sessionId: string, moduleIdentity?: any) {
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

  // ============ ROUTE PROFILE ============

  app.get('/profile', requireRegisteredDevice(supabase), async (c: any) => {
    try {
      const deviceId = c.get('deviceId');
      const [currentRes, accountsRes, sessionsRes, historyRes] = await Promise.all([
        supabase.from('user_module_accounts_griya')
          .select('*').eq('device_id', deviceId)
          .order('last_used_at', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('user_module_accounts_griya')
          .select('id, module_name, module_user_id, full_name, email, phone, role, profile_photo_url, account_status, last_login_at, last_used_at')
          .eq('device_id', deviceId)
          .order('last_used_at', { ascending: false }),
        supabase.from('user_login_history_griya')
          .select('id, account_id, session_id, login_at, ended_at, status, device_info')
          .eq('device_id', deviceId).eq('status', 'active')
          .order('login_at', { ascending: false }),
        supabase.from('user_login_history_griya')
          .select('id, account_id, session_id, login_at, ended_at, status, device_info')
          .eq('device_id', deviceId)
          .order('login_at', { ascending: false }).limit(20)
      ]);
      if (currentRes.error) throw currentRes.error;
      if (accountsRes.error) throw accountsRes.error;
      if (sessionsRes.error) throw sessionsRes.error;
      if (historyRes.error) throw historyRes.error;

      const ids = [...new Set([
        ...(accountsRes.data || []).map((a: any) => a.id),
        ...(sessionsRes.data || []).map((s: any) => s.account_id),
        ...(historyRes.data || []).map((h: any) => h.account_id)
      ])];
      const map: Record<string, any> = {};
      if (ids.length) {
        const { data: accs } = await supabase
          .from('user_module_accounts_griya')
          .select('id, module_name, module_user_id, full_name, email, profile_photo_url')
          .in('id', ids);
        (accs || []).forEach((a: any) => { map[a.id] = a; });
      }

      return c.json({
        success: true,
        message: 'Profil berhasil diambil.',
        data: {
          current_account: currentRes.data || null,
          accounts: accountsRes.data || [],
          sessions: (sessionsRes.data || []).map((s: any) => ({ ...s, account: map[s.account_id] || null })),
          login_history: (historyRes.data || []).map((h: any) => ({ ...h, account: map[h.account_id] || null }))
        }
      });
    } catch (error) {
      console.error('Pengambilan profil:', error);
      return c.json({ success: false, message: 'Gagal mengambil profil.', data: null }, 500);
    }
  });

  app.get('/profile/accounts', requireRegisteredDevice(supabase), async (c: any) => {
    try {
      const deviceId = c.get('deviceId');
      const { data, error } = await supabase
        .from('user_module_accounts_griya')
        .select('id, module_name, module_user_id, full_name, email, phone, role, profile_photo_url, account_status, last_login_at, last_used_at')
        .eq('device_id', deviceId)
        .order('last_used_at', { ascending: false });
      if (error) throw error;
      return c.json({
        success: true,
        message: 'Daftar akun modul berhasil diambil.',
        total: data?.length || 0,
        data: data || []
      });
    } catch (error) {
      console.error('Pengambilan akun:', error);
      return c.json({ success: false, message: 'Gagal mengambil akun modul.', data: null }, 500);
    }
  });

  app.get('/profile/sessions', requireRegisteredDevice(supabase), async (c: any) => {
    const page = pagination(c);
    if (!page) return c.json({ success: false, message: 'limit harus 1-100 dan offset harus bilangan >= 0.', data: null }, 400);
    try {
      const deviceId = c.get('deviceId');
      const { data, error, count } = await supabase
        .from('user_login_history_griya')
        .select('id, account_id, session_id, login_at, ended_at, status, device_info', { count: 'exact' })
        .eq('device_id', deviceId)
        .eq('status', 'active')
        .order('login_at', { ascending: false })
        .range(page.offset, page.offset + page.limit - 1);
      if (error) throw error;
      const accountMap = await accountsById(supabase, (data || []).map((item: any) => item.account_id));
      const sessions = (data || []).map((item: any) => ({
        ...item,
        account: accountMap[item.account_id] || null
      }));
      return c.json({
        success: true,
        message: 'Daftar sesi aktif berhasil diambil.',
        total: count || 0,
        limit: page.limit,
        offset: page.offset,
        data: sessions
      });
    } catch (error) {
      console.error('Pengambilan sesi aktif:', error);
      return c.json({ success: false, message: 'Gagal mengambil sesi aktif.', data: null }, 500);
    }
  });

  app.post('/profile/sessions/:sessionId/logout', requireRegisteredDevice(supabase), async (c: any) => {
    const sessionId = c.req.param('sessionId');
    if (!isUuid(sessionId)) return c.json({ success: false, message: 'session_id harus UUID yang valid.', data: null }, 400);
    try {
      const deviceId = c.get('deviceId');
      const data = await logoutDeviceSession(deviceId, sessionId);
      if (!data) return c.json({ success: false, message: 'Sesi aktif tidak ditemukan.', data: null }, 404);
      return c.json({ success: true, message: 'Sesi modul berhasil diakhiri.', data });
    } catch (error) {
      if (error instanceof ModuleLogoutError) {
        return c.json({ success: false, message: error.message, data: null }, error.statusCode);
      }
      console.error('Logout sesi:', error);
      return c.json({ success: false, message: 'Gagal mengakhiri sesi.', data: null }, 500);
    }
  });

  app.get('/profile/login-history', requireRegisteredDevice(supabase), async (c: any) => {
    const page = pagination(c);
    if (!page) return c.json({ success: false, message: 'limit harus 1-100 dan offset harus bilangan >= 0.', data: null }, 400);
    try {
      const deviceId = c.get('deviceId');
      const { data, error, count } = await supabase
        .from('user_login_history_griya')
        .select('id, account_id, session_id, login_at, ended_at, status, device_info', { count: 'exact' })
        .eq('device_id', deviceId)
        .order('login_at', { ascending: false })
        .range(page.offset, page.offset + page.limit - 1);
      if (error) throw error;
      const accountMap = await accountsById(supabase, (data || []).map((item: any) => item.account_id));
      const history = (data || []).map((item: any) => ({ ...item, account: accountMap[item.account_id] || null }));
      return c.json({
        success: true,
        message: 'Riwayat login berhasil diambil.',
        total: count || 0,
        limit: page.limit,
        offset: page.offset,
        data: history
      });
    } catch (error) {
      console.error('Pengambilan riwayat login:', error);
      return c.json({ success: false, message: 'Gagal mengambil riwayat login.', data: null }, 500);
    }
  });

  app.delete('/profile/login-history/:id', requireRegisteredDevice(supabase), async (c: any) => {
    const id = c.req.param('id');
    if (!isUuid(id)) return c.json({ success: false, message: 'id riwayat harus UUID yang valid.', data: null }, 400);
    try {
      const deviceId = c.get('deviceId');
      const { data, error } = await supabase
        .from('user_login_history_griya')
        .delete()
        .eq('device_id', deviceId)
        .eq('id', id)
        .neq('status', 'active')
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) return c.json({ success: false, message: 'Riwayat nonaktif tidak ditemukan; sesi aktif tidak dapat dihapus.', data: null }, 404);
      return c.json({ success: true, message: 'Riwayat login berhasil dihapus.', data: { id: data.id } });
    } catch (error) {
      console.error('Penghapusan riwayat login:', error);
      return c.json({ success: false, message: 'Gagal menghapus riwayat login.', data: null }, 500);
    }
  });

  app.delete('/profile/login-history', requireRegisteredDevice(supabase), async (c: any) => {
    try {
      const deviceId = c.get('deviceId');
      const { count, error } = await supabase
        .from('user_login_history_griya')
        .delete({ count: 'exact' })
        .eq('device_id', deviceId)
        .neq('status', 'active');
      if (error) throw error;
      return c.json({
        success: true,
        message: 'Seluruh riwayat login perangkat berhasil dihapus.',
        deleted: count || 0,
        data: null
      });
    } catch (error) {
      console.error('Penghapusan seluruh riwayat login:', error);
      return c.json({ success: false, message: 'Gagal menghapus riwayat login.', data: null }, 500);
    }
  });

  // =====================================================
  // ENDPOINT NOTIFIKASI BERBASIS PERANGKAT (SESUAI REVISI FRONTEND)
  // =====================================================

  async function handleFcmToken(c: any) {
    const body = await c.req.json().catch(() => ({}));
    const fcmToken = body?.fcm_token;
    if (!fcmToken || typeof fcmToken !== 'string' || fcmToken.length > 4096) {
      return c.json({ success: false, message: 'fcm_token wajib diisi dan maksimal 4096 karakter.', data: null }, 400);
    }
    try {
      const deviceId = c.get('deviceId');
      const accounts = await activeAccountsForDevice(supabase, deviceId);
      if (!accounts.length) {
        return c.json({ success: false, message: 'Tidak ada sesi modul aktif di perangkat ini.', data: null }, 404);
      }
      const now = new Date().toISOString();
      const rows = accounts.map((a: any) => ({
        module_name: a.module_name,
        module_user_id: a.module_user_id,
        device_id: deviceId,
        fcm_token: fcmToken.trim(),
        updated_at: now
      }));
      const { error } = await supabase
        .from('device_tokens')
        .upsert(rows, { onConflict: 'module_name,module_user_id,device_id,fcm_token' });
      if (error) throw error;
      return c.json({
        success: true,
        message: 'Token perangkat berhasil disimpan untuk semua sesi aktif.',
        data: { saved_for: rows.length }
      });
    } catch (error) {
      console.error('Simpan FCM token perangkat:', error);
      return c.json({ success: false, message: 'Gagal menyimpan token perangkat.', data: null }, 500);
    }
  }

  app.post('/device/fcm-token', requireRegisteredDevice(supabase), handleFcmToken);
  app.post('/notifications/device-tokens', requireRegisteredDevice(supabase), handleFcmToken);

  app.get('/notifications', requireRegisteredDevice(supabase), async (c: any) => {
    const page = pagination(c);
    if (!page) return c.json({ success: false, message: 'limit harus 1-100 dan offset harus bilangan >= 0.', data: null }, 400);
    try {
      const deviceId = c.get('deviceId');
      const accounts = await activeAccountsForDevice(supabase, deviceId);
      if (!accounts.length) {
        return c.json({ success: true, message: 'Tidak ada notifikasi.', total: 0, data: [] });
      }
      const pairs = accounts.map((a: any) => `and(module_name.eq.${a.module_name},target_user_id.eq.${a.module_user_id})`).join(',');
      const { data, error, count } = await supabase
        .from('notifications')
        .select('id, target_user_id, module_name, device_id, title, body, is_read, created_at', { count: 'exact' })
        .or(pairs)
        .or(`device_id.is.null,device_id.eq.${deviceId}`)
        .order('created_at', { ascending: false })
        .range(page.offset, page.offset + page.limit - 1);
      if (error) throw error;
      return c.json({
        success: true,
        message: 'Notifikasi berhasil diambil.',
        total: count || 0,
        limit: page.limit,
        offset: page.offset,
        data: data || []
      });
    } catch (error) {
      console.error('Ambil notifikasi perangkat:', error);
      return c.json({ success: false, message: 'Gagal mengambil notifikasi.', data: null }, 500);
    }
  });

  app.patch('/notifications/read-all', requireRegisteredDevice(supabase), async (c: any) => {
    try {
      const deviceId = c.get('deviceId');
      const accounts = await activeAccountsForDevice(supabase, deviceId);
      if (!accounts.length) {
        return c.json({ success: true, message: 'Tidak ada notifikasi untuk ditandai.', updated: 0, data: null });
      }
      const pairs = accounts.map((a: any) => `and(module_name.eq.${a.module_name},target_user_id.eq.${a.module_user_id})`).join(',');
      const { data, error, count } = await supabase
        .from('notifications')
        .update({ is_read: true }, { count: 'exact' })
        .or(pairs)
        .or(`device_id.is.null,device_id.eq.${deviceId}`)
        .eq('is_read', false)
        .select('id');
      if (error) throw error;
      return c.json({
        success: true,
        message: 'Seluruh notifikasi berhasil ditandai sudah dibaca.',
        updated: count ?? data?.length ?? 0,
        data: null
      });
    } catch (error) {
      console.error('Tandai semua notifikasi dibaca:', error);
      return c.json({ success: false, message: 'Gagal menandai seluruh notifikasi sudah dibaca.', data: null }, 500);
    }
  });

  app.patch('/notifications/:id/read', requireRegisteredDevice(supabase), async (c: any) => {
    const id = c.req.param('id');
    if (!isUuid(id)) return c.json({ success: false, message: 'notification_id harus UUID yang valid.', data: null }, 400);
    try {
      const deviceId = c.get('deviceId');
      const accounts = await activeAccountsForDevice(supabase, deviceId);
      if (!accounts.length) return c.json({ success: false, message: 'Notifikasi tidak ditemukan.', data: null }, 404);
      const pairs = accounts.map((a: any) => `and(module_name.eq.${a.module_name},target_user_id.eq.${a.module_user_id})`).join(',');
      const { data, error } = await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('id', id)
        .or(pairs)
        .or(`device_id.is.null,device_id.eq.${deviceId}`)
        .select('id, is_read')
        .maybeSingle();
      if (error) throw error;
      if (!data) return c.json({ success: false, message: 'Notifikasi tidak ditemukan.', data: null }, 404);
      return c.json({ success: true, message: 'Notifikasi berhasil ditandai sudah dibaca.', data });
    } catch (error) {
      console.error('Tandai notifikasi dibaca:', error);
      return c.json({ success: false, message: 'Gagal menandai notifikasi sudah dibaca.', data: null }, 500);
    }
  });

  app.delete('/notifications/:id', requireRegisteredDevice(supabase), async (c: any) => {
    const id = c.req.param('id');
    if (!isUuid(id)) return c.json({ success: false, message: 'notification_id harus UUID yang valid.', data: null }, 400);
    try {
      const deviceId = c.get('deviceId');
      const accounts = await activeAccountsForDevice(supabase, deviceId);
      if (!accounts.length) return c.json({ success: false, message: 'Notifikasi tidak ditemukan.', data: null }, 404);
      const pairs = accounts.map((a: any) => `and(module_name.eq.${a.module_name},target_user_id.eq.${a.module_user_id})`).join(',');
      const { data, error } = await supabase
        .from('notifications')
        .delete()
        .eq('id', id)
        .or(pairs)
        .or(`device_id.is.null,device_id.eq.${deviceId}`)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) return c.json({ success: false, message: 'Notifikasi tidak ditemukan.', data: null }, 404);
      return c.json({ success: true, message: 'Notifikasi berhasil dihapus.', data });
    } catch (error) {
      console.error('Hapus notifikasi:', error);
      return c.json({ success: false, message: 'Gagal menghapus notifikasi.', data: null }, 500);
    }
  });

  // ============ ROUTE MODULE-BASED (dengan :moduleName) ============

  app.post('/profile/:moduleName/login', requireModuleUser, requireRegisteredDevice(supabase), async (c: any) => {
    try {
      const deviceId = c.get('deviceId');
      const profileModuleName = c.get('profileModuleName');
      const profileModuleUser = c.get('profileModuleUser');
      const body = await c.req.json().catch(() => ({}));
      const deviceInfo = body?.device_info === undefined ? {} : body.device_info;
      if (!validDeviceInfo(deviceInfo)) {
        return c.json({ success: false, message: 'device_info tidak valid.', data: null }, 400);
      }
      const now = new Date().toISOString();
      const account = getProfile(profileModuleUser);
      const { data: savedAccount, error: accountError } = await supabase
        .from('user_module_accounts_griya')
        .upsert([{
          ...account,
          device_id: deviceId,
          module_name: profileModuleName,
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
        data: { account_id: savedAccount.id, session_id: sessionId, status: 'active', device_id: deviceId }
      }, 201);
    } catch (error) {
      console.error('Pencatatan login:', error);
      return c.json({ success: false, message: 'Gagal mencatat login akun modul.', data: null }, 500);
    }
  });

  app.post('/profile/:moduleName/activity', requireModuleUser, requireRegisteredDevice(supabase), async (c: any) => {
    try {
      const deviceId = c.get('deviceId');
      const profileModuleName = c.get('profileModuleName');
      const profileModuleUser = c.get('profileModuleUser');
      const now = new Date().toISOString();
      const { data, error } = await supabase
        .from('user_module_accounts_griya')
        .update({ last_used_at: now })
        .eq('device_id', deviceId)
        .eq('module_name', profileModuleName)
        .eq('module_user_id', profileModuleUser.id)
        .select('id, last_used_at')
        .maybeSingle();
      if (error) throw error;
      if (!data) return c.json({ success: false, message: 'Akun modul belum terdaftar pada perangkat ini.', data: null }, 404);
      return c.json({ success: true, message: 'Aktivitas akun berhasil diperbarui.', data });
    } catch (error) {
      console.error('Pembaruan aktivitas akun modul:', error);
      return c.json({ success: false, message: 'Gagal memperbarui aktivitas akun.', data: null }, 500);
    }
  });

  app.post('/profile/:moduleName/device-token', requireModuleUser, requireRegisteredDevice(supabase), async (c: any) => {
    const body = await c.req.json().catch(() => ({}));
    const fcmToken = body?.fcm_token;
    if (!fcmToken || fcmToken.length > 4096) {
      return c.json({ success: false, message: 'fcm_token wajib diisi dan maksimal 4096 karakter.', data: null }, 400);
    }
    try {
      const deviceId = c.get('deviceId');
      const profileModuleName = c.get('profileModuleName');
      const profileModuleUser = c.get('profileModuleUser');
      const activeDeviceIds = await getActiveSessionDeviceIds(supabase, {
        moduleName: profileModuleName,
        moduleUserId: profileModuleUser.id,
        deviceId
      });
      if (!activeDeviceIds.includes(deviceId)) {
        return c.json({
          success: false,
          message: 'Sesi login aktif untuk akun ini tidak ditemukan di perangkat.',
          data: null
        }, 403);
      }
      const { data, error } = await supabase
        .from('device_tokens')
        .upsert([{
          module_name: profileModuleName,
          module_user_id: profileModuleUser.id,
          device_id: deviceId,
          fcm_token: fcmToken.trim(),
          updated_at: new Date().toISOString()
        }], { onConflict: 'module_name,module_user_id,device_id,fcm_token' })
        .select('id, module_name, module_user_id, device_id, updated_at')
        .single();
      if (error) throw error;
      return c.json({ success: true, message: 'Token perangkat berhasil disimpan.', data });
    } catch (error) {
      console.error('Pendaftaran token perangkat:', error);
      return c.json({ success: false, message: 'Gagal mendaftarkan token perangkat.', data: null }, 500);
    }
  });

  app.get('/profile/:moduleName/notifications', requireModuleUser, async (c: any) => {
    const page = pagination(c);
    if (!page) return c.json({ success: false, message: 'limit harus 1-100 dan offset harus bilangan >= 0.', data: null }, 400);
    try {
      const profileModuleName = c.get('profileModuleName');
      const profileModuleUser = c.get('profileModuleUser');
      const { data, error, count } = await supabase
        .from('notifications')
        .select('id, target_user_id, module_name, title, body, is_read, created_at', { count: 'exact' })
        .eq('module_name', profileModuleName)
        .eq('target_user_id', profileModuleUser.id)
        .order('created_at', { ascending: false })
        .range(page.offset, page.offset + page.limit - 1);
      if (error) throw error;
      return c.json({ success: true, message: 'Notifikasi berhasil diambil.', total: count || 0, data: data || [] });
    } catch (error) {
      console.error('Pengambilan notifikasi:', error);
      return c.json({ success: false, message: 'Gagal mengambil notifikasi.', data: null }, 500);
    }
  });

  app.patch('/profile/:moduleName/notifications/read-all', requireModuleUser, async (c: any) => {
    try {
      const profileModuleName = c.get('profileModuleName');
      const profileModuleUser = c.get('profileModuleUser');
      const { data, error, count } = await supabase
        .from('notifications')
        .update({ is_read: true }, { count: 'exact' })
        .eq('module_name', profileModuleName)
        .eq('target_user_id', profileModuleUser.id)
        .eq('is_read', false)
        .select('id');
      if (error) throw error;
      return c.json({
        success: true,
        message: 'Seluruh notifikasi berhasil ditandai sudah dibaca.',
        updated: count ?? data?.length ?? 0,
        data: null
      });
    } catch (error) {
      console.error('Penandaan seluruh notifikasi sudah dibaca:', error);
      return c.json({ success: false, message: 'Gagal menandai seluruh notifikasi sudah dibaca.', data: null }, 500);
    }
  });

  app.patch('/profile/:moduleName/notifications/:notificationId/read', requireModuleUser, async (c: any) => {
    const notificationId = c.req.param('notificationId');
    if (!isUuid(notificationId)) return c.json({ success: false, message: 'notification_id harus UUID yang valid.', data: null }, 400);
    try {
      const profileModuleName = c.get('profileModuleName');
      const profileModuleUser = c.get('profileModuleUser');
      const { data, error } = await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('id', notificationId)
        .eq('module_name', profileModuleName)
        .eq('target_user_id', profileModuleUser.id)
        .select('id, is_read')
        .maybeSingle();
      if (error) throw error;
      if (!data) return c.json({ success: false, message: 'Notifikasi tidak ditemukan.', data: null }, 404);
      return c.json({ success: true, message: 'Notifikasi berhasil ditandai sudah dibaca.', data });
    } catch (error) {
      console.error('Penandaan notifikasi sudah dibaca:', error);
      return c.json({ success: false, message: 'Gagal menandai notifikasi sudah dibaca.', data: null }, 500);
    }
  });

  app.delete('/profile/:moduleName/notifications/:notificationId', requireModuleUser, async (c: any) => {
    const notificationId = c.req.param('notificationId');
    if (!isUuid(notificationId)) return c.json({ success: false, message: 'notification_id harus UUID yang valid.', data: null }, 400);
    try {
      const profileModuleName = c.get('profileModuleName');
      const profileModuleUser = c.get('profileModuleUser');
      const { data, error } = await supabase
        .from('notifications')
        .delete()
        .eq('id', notificationId)
        .eq('module_name', profileModuleName)
        .eq('target_user_id', profileModuleUser.id)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) return c.json({ success: false, message: 'Notifikasi tidak ditemukan.', data: null }, 404);
      return c.json({ success: true, message: 'Notifikasi berhasil dihapus.', data });
    } catch (error) {
      console.error('Penghapusan notifikasi:', error);
      return c.json({ success: false, message: 'Gagal menghapus notifikasi.', data: null }, 500);
    }
  });

  app.get('/profile/:moduleName/accounts', requireModuleUser, requireRegisteredDevice(supabase), async (c: any) => {
    try {
      const deviceId = c.get('deviceId');
      const profileModuleName = c.get('profileModuleName');
      const profileModuleUser = c.get('profileModuleUser');
      const { data, error } = await supabase
        .from('user_module_accounts_griya')
        .select('id, module_name, module_user_id, full_name, email, phone, role, profile_photo_url, account_status, last_login_at, last_used_at')
        .eq('module_name', profileModuleName)
        .eq('module_user_id', profileModuleUser.id)
        .eq('device_id', deviceId)
        .order('last_used_at', { ascending: false });
      if (error) throw error;
      return c.json({ success: true, message: 'Akun modul berhasil diambil.', total: data?.length || 0, data: data || [] });
    } catch (error) {
      console.error('Pengambilan akun modul:', error);
      return c.json({ success: false, message: 'Gagal mengambil akun modul.', data: null }, 500);
    }
  });

  app.get('/profile/:moduleName/account', requireModuleUser, async (c: any) => {
    return c.json({
      success: true,
      message: 'Gunakan endpoint /profile/:moduleName/accounts untuk daftar akun.',
      data: null
    });
  });

  app.get('/profile/:moduleName/sessions', requireModuleUser, requireRegisteredDevice(supabase), async (c: any) => {
    const page = pagination(c);
    if (!page) return c.json({ success: false, message: 'limit harus 1-100 dan offset harus bilangan >= 0.', data: null }, 400);
    try {
      const deviceId = c.get('deviceId');
      const profileModuleName = c.get('profileModuleName');
      const profileModuleUser = c.get('profileModuleUser');
      const accountIds = await moduleAccountIds(supabase, profileModuleName, profileModuleUser.id, deviceId);
      if (!accountIds.length) return c.json({ success: true, message: 'Tidak ada riwayat sesi.', total: 0, data: [] });
      const { data, error, count } = await supabase
        .from('user_login_history_griya')
        .select('id, account_id, session_id, login_at, ended_at, status, device_info', { count: 'exact' })
        .in('account_id', accountIds)
        .order('login_at', { ascending: false })
        .range(page.offset, page.offset + page.limit - 1);
      if (error) throw error;
      return c.json({ success: true, message: 'Riwayat sesi berhasil diambil.', total: count || 0, data: data || [] });
    } catch (error) {
      console.error('Pengambilan riwayat sesi:', error);
      return c.json({ success: false, message: 'Gagal mengambil riwayat sesi.', data: null }, 500);
    }
  });

  app.post('/profile/:moduleName/logout', requireModuleUser, requireRegisteredDevice(supabase), async (c: any) => {
    const body = await c.req.json().catch(() => ({}));
    const sessionId = body?.session_id;
    if (!isUuid(sessionId)) return c.json({ success: false, message: 'session_id harus UUID yang valid.', data: null }, 400);
    try {
      const deviceId = c.get('deviceId');
      const profileModuleName = c.get('profileModuleName');
      const profileModuleUser = c.get('profileModuleUser');
      const data = await logoutDeviceSession(deviceId, sessionId, {
        moduleName: profileModuleName,
        moduleUserId: profileModuleUser.id
      });
      if (!data) return c.json({ success: false, message: 'Sesi aktif tidak ditemukan.', data: null }, 404);
      return c.json({ success: true, message: 'Sesi modul berhasil diakhiri.', data });
    } catch (error) {
      if (error instanceof ModuleLogoutError) {
        return c.json({ success: false, message: error.message, data: null }, error.statusCode);
      }
      console.error('Logout sesi modul:', error);
      return c.json({ success: false, message: 'Gagal mencatat logout.', data: null }, 500);
    }
  });

  app.delete('/profile/:moduleName/sessions/:sessionId', requireModuleUser, requireRegisteredDevice(supabase), async (c: any) => {
    const sessionId = c.req.param('sessionId');
    if (!isUuid(sessionId)) return c.json({ success: false, message: 'session_id harus UUID yang valid.', data: null }, 400);
    try {
      const deviceId = c.get('deviceId');
      const profileModuleName = c.get('profileModuleName');
      const profileModuleUser = c.get('profileModuleUser');
      const accountIds = await moduleAccountIds(supabase, profileModuleName, profileModuleUser.id, deviceId);
      if (!accountIds.length) return c.json({ success: false, message: 'Riwayat sesi tidak ditemukan.', data: null }, 404);
      const { data, error } = await supabase
        .from('user_login_history_griya')
        .delete()
        .in('account_id', accountIds)
        .eq('session_id', sessionId)
        .neq('status', 'active')
        .select('session_id')
        .maybeSingle();
      if (error) throw error;
      if (!data) return c.json({ success: false, message: 'Riwayat nonaktif tidak ditemukan; sesi aktif tidak dapat dihapus.', data: null }, 404);
      return c.json({ success: true, message: 'Riwayat sesi dihapus.', data: { session_id: data.session_id } });
    } catch (error) {
      console.error('Penghapusan riwayat sesi:', error);
      return c.json({ success: false, message: 'Gagal menghapus riwayat sesi.', data: null }, 500);
    }
  });

  app.delete('/profile/:moduleName/sessions', requireModuleUser, requireRegisteredDevice(supabase), async (c: any) => {
    try {
      const deviceId = c.get('deviceId');
      const profileModuleName = c.get('profileModuleName');
      const profileModuleUser = c.get('profileModuleUser');
      const accountIds = await moduleAccountIds(supabase, profileModuleName, profileModuleUser.id, deviceId);
      if (!accountIds.length) return c.json({ success: true, deleted: 0, data: null });
      const { count, error } = await supabase
        .from('user_login_history_griya')
        .delete({ count: 'exact' })
        .in('account_id', accountIds)
        .neq('status', 'active');
      if (error) throw error;
      return c.json({ success: true, message: 'Riwayat sesi dihapus.', deleted: count || 0, data: null });
    } catch (error) {
      console.error('Penghapusan seluruh riwayat sesi:', error);
      return c.json({ success: false, message: 'Gagal menghapus riwayat sesi.', data: null }, 500);
    }
  });

  return app;
}