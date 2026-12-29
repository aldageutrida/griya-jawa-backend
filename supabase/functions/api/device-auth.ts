import { createHash, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

export function hashDeviceToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function validDeviceId(value: unknown): value is string {
  return typeof value === 'string'
    && /^[A-Za-z0-9._:-]{8,128}$/.test(value.trim());
}

export function validDeviceToken(providedToken: unknown, tokenHash: unknown): boolean {
  if (typeof providedToken !== 'string' || typeof tokenHash !== 'string') return false;
  const providedHash = Buffer.from(hashDeviceToken(providedToken), 'hex');
  const storedHash = Buffer.from(tokenHash, 'hex');
  return providedHash.length === storedHash.length
    && timingSafeEqual(providedHash, storedHash);
}

// Middleware Hono: verifikasi perangkat, simpan deviceId ke context
export function requireRegisteredDevice(supabase: any) {
  return async (c: any, next: any) => {
    const deviceId = (c.req.header('x-device-id') || '').trim();
    const deviceToken = (c.req.header('x-device-token') || '').trim();

    if (!validDeviceId(deviceId) || !deviceToken) {
      return c.json({
        success: false,
        message: 'Perangkat belum terverifikasi.',
        data: null
      }, 401);
    }

    try {
      const { data, error } = await supabase
        .from('devices')
        .select('device_id, token_hash')
        .eq('device_id', deviceId)
        .maybeSingle();
      if (error) throw error;
      if (!data || !validDeviceToken(deviceToken, data.token_hash)) {
        return c.json({
          success: false,
          message: 'Perangkat tidak valid atau tidak terverifikasi.',
          data: null
        }, 401);
      }
      c.set('deviceId', deviceId);
      await next();
    } catch (error) {
      console.error('Verifikasi perangkat:', error);
      return c.json({
        success: false,
        message: 'Gagal memverifikasi perangkat.',
        data: null
      }, 500);
    }
  };
}

// Helper untuk endpoint module-events (bukan middleware)
export async function requireRegisteredDeviceId(supabase: any, c: any): Promise<string | null> {
  const body = await c.req.json().catch(() => ({}));
  const deviceId = typeof body?.device_id === 'string'
    ? body.device_id.trim()
    : (c.req.header('x-device-id') || '').trim();
  const deviceToken = (c.req.header('x-device-token') || '').trim();

  if (!validDeviceId(deviceId)) return null;
  if (!deviceToken) return null;

  const { data, error } = await supabase
    .from('devices')
    .select('device_id, token_hash')
    .eq('device_id', deviceId)
    .maybeSingle();
  if (error) throw error;
  if (!data || !validDeviceToken(deviceToken, data.token_hash)) return null;
  return deviceId;
}