const express = require('express');
const requireModuleApiKey = require('../middleware/require-module-api-key');
const getFirebaseMessaging = require('../services/firebase-messaging');
const { validDeviceId, requireRegisteredDevice } = require('../services/device-auth');
const { getActiveSessionDeviceIds } = require('../services/module-sessions');

function createNotificationsRouter(supabase) {
  const router = express.Router();

  router.post('/send-notification', requireModuleApiKey, async (req, res) => {
    let savedNotificationId;

    try {
      const { target_user_id, device_id: deviceId, title, body } = req.body || {};
      if (
        typeof target_user_id !== 'string' ||
        !target_user_id.trim() ||
        typeof title !== 'string' ||
        !title.trim() ||
        typeof body !== 'string' ||
        !body.trim()
      ) {
        return res.status(400).json({
          error: 'target_user_id, module_name, title, dan body wajib diisi!'
        });
      }
      if (deviceId !== undefined && (typeof deviceId !== 'string' || !validDeviceId(deviceId))) {
        return res.status(400).json({ error: 'device_id tidak valid.' });
      }

      const activeDeviceIds = await getActiveSessionDeviceIds(supabase, {
        moduleName: req.integrationModuleName,
        moduleUserId: target_user_id.trim(),
        deviceId: typeof deviceId === 'string' ? deviceId.trim() : undefined
      });
      let tokens = [];
      if (activeDeviceIds.length > 0) {
        const { data, error } = await supabase
          .from('device_tokens')
          .select('fcm_token')
          .eq('module_user_id', target_user_id.trim())
          .eq('module_name', req.integrationModuleName)
          .in('device_id', activeDeviceIds);
        if (error) throw error;
        tokens = data || [];
      }

      const messaging = tokens.length > 0 ? getFirebaseMessaging() : null;
      const { data: notification, error: notificationError } = await supabase
        .from('notifications')
        .insert([{
          target_user_id: target_user_id.trim(),
          module_name: req.integrationModuleName,
          device_id: typeof deviceId === 'string' ? deviceId.trim() : null,
          title: title.trim(),
          body: body.trim()
        }])
        .select('id, target_user_id, module_name, title, body, is_read, created_at')
        .single();
      if (notificationError) throw notificationError;
      savedNotificationId = notification.id;

      const pushResult = { sent: 0, failed: 0 };
      if (tokens.length > 0) {
        for (let i = 0; i < tokens.length; i += 500) {
          const result = await messaging.sendEachForMulticast({
            tokens: tokens.slice(i, i + 500).map((token) => token.fcm_token),
            notification: {
              title: notification.title,
              body: notification.body
            },
            data: {
              notification_id: notification.id,
              module_name: notification.module_name
            }
          });
          pushResult.sent += result.successCount;
          pushResult.failed += result.failureCount;
        }
      }

      return res.status(201).json({
        message: 'Notifikasi berhasil disimpan.',
        data: notification,
        fcm_tokens_found: tokens.length,
        push: pushResult
      });
    } catch (error) {
      console.error(error);
      return res.status(savedNotificationId ? 502 : 500).json({
        error: savedNotificationId
          ? 'Notifikasi tersimpan, tetapi push gagal dikirim.'
          : 'Gagal mengirim notifikasi.',
        notification_id: savedNotificationId || undefined,
        notification_saved: Boolean(savedNotificationId)
      });
    }
  });

  router.post('/device-tokens', requireModuleApiKey,
    (req, res, next) => requireRegisteredDevice(supabase, req, res, next),
    async (req, res) => {
    const { module_user_id, fcm_token } = req.body || {};
    if (
      typeof module_user_id !== 'string' ||
      !module_user_id.trim() ||
      typeof fcm_token !== 'string' ||
      !fcm_token.trim()
    ) {
      return res.status(400).json({
        error: 'module_name, module_user_id, dan fcm_token wajib diisi!'
      });
    }

    try {
      const activeDeviceIds = await getActiveSessionDeviceIds(supabase, {
        moduleName: req.integrationModuleName,
        moduleUserId: module_user_id.trim(),
        deviceId: req.deviceId
      });
      if (!activeDeviceIds.includes(req.deviceId)) {
        return res.status(403).json({
          error: 'Sesi login aktif untuk akun ini tidak ditemukan di perangkat.'
        });
      }

      const { data, error } = await supabase
        .from('device_tokens')
        .upsert([{
          module_name: req.integrationModuleName,
          module_user_id: module_user_id.trim(),
          device_id: req.deviceId,
          fcm_token: fcm_token.trim(),
          updated_at: new Date().toISOString()
        }], { onConflict: 'module_name,module_user_id,device_id,fcm_token' })
        .select('id, module_name, module_user_id, device_id, updated_at')
        .single();
      if (error) throw error;

      return res.status(200).json({
        message: 'Token perangkat berhasil disimpan.',
        data
      });
    } catch (error) {
      console.error('Error menyimpan token perangkat:', error);
      return res.status(500).json({ error: 'Gagal menyimpan token perangkat.' });
    }
  });

  router.get('/notifications', requireModuleApiKey, async (req, res) => {
    try {
      const { target_user_id } = req.query;
      if (typeof target_user_id !== 'string' || !target_user_id.trim()) {
        return res.status(400).json({
          error: 'Parameter module_name dan target_user_id wajib diisi!'
        });
      }

      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('module_name', req.integrationModuleName)
        .eq('target_user_id', target_user_id.trim())
        .order('created_at', { ascending: false });
      if (error) throw error;

      return res.status(200).json({
        message: 'Berhasil mengambil notifikasi.',
        total: data.length,
        data
      });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Gagal mengambil notifikasi.' });
    }
  });

  return router;
}

module.exports = createNotificationsRouter;
