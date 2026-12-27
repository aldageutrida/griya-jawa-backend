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

export async function requireRegisteredDevice(supabase: any, req: any, res: any, next: any) {
  const deviceId = typeof req.get('x-device-id') === 'string'
    ? req.get('x-device-id').trim()
    : '';
  const deviceToken = typeof req.get('x-device-token') === 'string'
    ? req.get('x-device-token').trim()
    : '';

  if (!validDeviceId(deviceId) || !deviceToken) {
    return res.status(401).json({
      success: false,
      message: 'Perangkat belum terverifikasi.',
      data: null
    });
  }

  try {
    const { data, error } = await supabase
      .from('devices')
      .select('device_id, token_hash')
      .eq('device_id', deviceId)
      .maybeSingle();
    if (error) throw error;
    if (!data || !validDeviceToken(deviceToken, data.token_hash)) {
      return res.status(401).json({
        success: false,
        message: 'Perangkat tidak valid atau tidak terverifikasi.',
        data: null
      });
    }
    req.deviceId = deviceId;
    return next();
  } catch (error) {
    console.error('Verifikasi perangkat:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal memverifikasi perangkat.',
      data: null
    });
  }
}

export async function requireRegisteredDeviceId(supabase: any, req: any, res: any): Promise<string | null> {
  const deviceId = typeof req.body?.device_id === 'string'
    ? req.body.device_id.trim()
    : typeof req.get('x-device-id') === 'string'
      ? req.get('x-device-id').trim()
      : '';
  const deviceToken = typeof req.get('x-device-token') === 'string'
    ? req.get('x-device-token').trim()
    : '';
  if (!validDeviceId(deviceId)) {
    res.status(400).json({
      success: false,
      message: 'device_id tidak valid.',
      data: null
    });
    return null;
  }
  if (!deviceToken) {
    res.status(401).json({
      success: false,
      message: 'Token perangkat wajib diisi.',
      data: null
    });
    return null;
  }

  const { data, error } = await supabase
    .from('devices')
    .select('device_id, token_hash')
    .eq('device_id', deviceId)
    .maybeSingle();
  if (error) throw error;
  if (!data || !validDeviceToken(deviceToken, data.token_hash)) {
    res.status(401).json({
      success: false,
      message: 'Perangkat tidak valid atau tidak terverifikasi.',
      data: null
    });
    return null;
  }
  return deviceId;
}