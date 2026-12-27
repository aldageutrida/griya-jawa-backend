
import express from 'npm:express@4';
import type { Request, Response, NextFunction } from 'npm:express@4';

import {
  isSupportedModule,
  getModuleApiKey,
  validModuleApiKey
} from './module-api-keys.ts';

import {
  validDeviceId
} from './device-auth.ts';

import {
  getActiveSessionDeviceIds
} from './module-sessions.ts';

import {
  getFirebaseMessaging
} from './firebase-messaging.ts';

type ModuleRequest = Request & {
  integrationModuleName?: string;
};

function requireModuleApiKey(
  req: ModuleRequest,
  res: Response,
  next: NextFunction
) {
  const moduleName = req.get('x-module-name')?.trim();
  const apiKey = req.get('x-api-key')?.trim();

  if (!moduleName || !isSupportedModule(moduleName)) {
    return res.status(400).json({
      success: false,
      message: 'Nama modul tidak valid.',
      data: null
    });
  }

  const expectedApiKey = getModuleApiKey(moduleName);

  if (
    !apiKey ||
    !expectedApiKey ||
    !validModuleApiKey(apiKey, expectedApiKey)
  ) {
    return res.status(401).json({
      success: false,
      message: 'API Key tidak valid.',
      data: null
    });
  }

  req.integrationModuleName = moduleName;

  return next();
}

export function createNotificationsRouter(supabase: any) {
  const router = express.Router();

  // POST /send-notification
  // Mengirim notifikasi dari backend modul ke pengguna.
  router.post(
    '/send-notification',
    requireModuleApiKey,
    async (req: ModuleRequest, res: Response) => {
      let savedNotificationId: string | undefined;

      try {
        const {
          target_user_id,
          device_id: deviceId,
          title,
          body
        } = req.body || {};

        // Validasi data permintaan
        if (
          typeof target_user_id !== 'string' ||
          !target_user_id.trim() ||
          typeof title !== 'string' ||
          !title.trim() ||
          typeof body !== 'string' ||
          !body.trim()
        ) {
          return res.status(400).json({
            success: false,
            message: 'target_user_id, title, dan body wajib diisi.',
            data: null
          });
        }

        // Validasi device_id jika dikirim
        if (
          deviceId !== undefined &&
          (
            typeof deviceId !== 'string' ||
            !validDeviceId(deviceId)
          )
        ) {
          return res.status(400).json({
            success: false,
            message: 'device_id tidak valid.',
            data: null
          });
        }

        const moduleName = req.integrationModuleName!;
        const targetUserId = target_user_id.trim();
        const selectedDeviceId =
          typeof deviceId === 'string'
            ? deviceId.trim()
            : undefined;

        // Mencari perangkat yang memiliki sesi aktif
        const activeDeviceIds = await getActiveSessionDeviceIds(
          supabase,
          {
            moduleName,
            moduleUserId: targetUserId,
            deviceId: selectedDeviceId
          }
        );

        let tokens: Array<{ fcm_token: string }> = [];

        // Mengambil token FCM hanya dari perangkat dengan sesi aktif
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

        // Menyimpan notifikasi ke database
        const { data: notification, error: notificationError } =
          await supabase
            .from('notifications')
            .insert([{
              target_user_id: targetUserId,
              module_name: moduleName,
              device_id: selectedDeviceId ?? null,
              title: title.trim(),
              body: body.trim()
            }])
            .select(
              'id, target_user_id, module_name, title, body, is_read, created_at'
            )
            .single();

        if (notificationError) throw notificationError;

        savedNotificationId = notification.id;

        const pushResult = {
          sent: 0,
          failed: 0
        };

        // Mengirim push notification melalui Firebase
        if (tokens.length > 0) {
          const messaging = getFirebaseMessaging();

          for (let i = 0; i < tokens.length; i += 500) {
            const batchTokens = tokens
              .slice(i, i + 500)
              .map((token) => token.fcm_token);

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

        return res.status(201).json({
          success: true,
          message: 'Notifikasi berhasil disimpan.',
          data: notification,
          fcm_tokens_found: tokens.length,
          push: pushResult
        });

      } catch (error) {
        console.error('Gagal mengirim notifikasi:', error);

        return res.status(savedNotificationId ? 502 : 500).json({
          success: false,
          message: savedNotificationId
            ? 'Notifikasi tersimpan, tetapi push gagal dikirim.'
            : 'Gagal mengirim notifikasi.',
          notification_id: savedNotificationId ?? null,
          notification_saved: Boolean(savedNotificationId)
        });
      }
    }
  );

  return router;
}
