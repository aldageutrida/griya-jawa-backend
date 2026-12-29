import { Hono } from 'jsr:@hono/hono@^4';
import {
  isSupportedModule,
  getModuleApiKey,
  validModuleApiKey
} from './module-api-keys.ts';
import { validDeviceId } from './device-auth.ts';
import { getActiveSessionDeviceIds } from './module-sessions.ts';
import { getFirebaseMessaging } from './firebase-messaging.ts';

function requireModuleApiKey() {
  return async (c: any, next: any) => {
    const moduleName = (c.req.header('x-module-name') || '').trim();
    const apiKey = (c.req.header('x-api-key') || '').trim();

    if (!moduleName || !isSupportedModule(moduleName)) {
      return c.json({ success: false, message: 'Nama modul tidak valid.', data: null }, 400);
    }

    const expectedApiKey = getModuleApiKey(moduleName);
    if (!apiKey || !expectedApiKey || !validModuleApiKey(apiKey, expectedApiKey)) {
      return c.json({ success: false, message: 'API Key tidak valid.', data: null }, 401);
    }

    c.set('integrationModuleName', moduleName);
    await next();
  };
}

export function createNotificationsRouter(supabase: any) {
  const app = new Hono();

  app.post('/send-notification', requireModuleApiKey(), async (c: any) => {
    let savedNotificationId: string | undefined;

    try {
      const body = await c.req.json().catch(() => ({}));
      const {
        target_user_id,
        device_id: deviceId,
        title,
        body: messageBody
      } = body || {};

      if (
        typeof target_user_id !== 'string' || !target_user_id.trim() ||
        typeof title !== 'string' || !title.trim() ||
        typeof messageBody !== 'string' || !messageBody.trim()
      ) {
        return c.json({
          success: false,
          message: 'target_user_id, title, dan body wajib diisi.',
          data: null
        }, 400);
      }

      if (deviceId !== undefined && (typeof deviceId !== 'string' || !validDeviceId(deviceId))) {
        return c.json({ success: false, message: 'device_id tidak valid.', data: null }, 400);
      }

      const moduleName = c.get('integrationModuleName') as string;
      const targetUserId = target_user_id.trim();
      const selectedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : undefined;

      const activeDeviceIds = await getActiveSessionDeviceIds(supabase, {
        moduleName,
        moduleUserId: targetUserId,
        deviceId: selectedDeviceId
      });

      let tokens: Array<{ fcm_token: string }> = [];
      if (activeDeviceIds.length > 0) {
        const { data, error } = await supabase
          .from('device_tokens')
          .select('fcm_token')
          .eq('module_name', moduleName)
          .eq('module_user_id', targetUserId)
          .in('device_id', activeDeviceIds);

        if (error) throw error;
        tokens = data ?? [];
      }

      const { data: notification, error: notificationError } = await supabase
        .from('notifications')
        .insert([{
          target_user_id: targetUserId,
          module_name: moduleName,
          device_id: selectedDeviceId ?? null,
          title: title.trim(),
          body: messageBody.trim()
        }])
        .select('id, target_user_id, module_name, title, body, is_read, created_at')
        .single();

      if (notificationError) throw notificationError;
      savedNotificationId = notification.id;

      const pushResult = { sent: 0, failed: 0 };

      if (tokens.length > 0) {
        const messaging = getFirebaseMessaging();

        for (let i = 0; i < tokens.length; i += 500) {
          const batchTokens = tokens.slice(i, i + 500).map((token) => token.fcm_token);

          const result = await messaging.sendEachForMulticast({
            tokens: batchTokens,
            notification: {
              title: notification.title,
              body: notification.body
            },
            data: {
              notification_id: String(notification.id),
              module_name: notification.module_name
            }
          });

          pushResult.sent += result.successCount;
          pushResult.failed += result.failureCount;
        }
      }

      return c.json({
        success: true,
        message: 'Notifikasi berhasil disimpan.',
        data: notification,
        fcm_tokens_found: tokens.length,
        push: pushResult
      }, 201);

    } catch (error) {
      console.error('Gagal mengirim notifikasi:', error);
      return c.json({
        success: false,
        message: savedNotificationId
          ? 'Notifikasi tersimpan, tetapi push gagal dikirim.'
          : 'Gagal mengirim notifikasi.',
        notification_id: savedNotificationId ?? null,
        notification_saved: Boolean(savedNotificationId)
      }, savedNotificationId ? 502 : 500);
    }
  });

  return app;
}