import { timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

export const INTEGRATION_MODULES = new Set([
  'warung_jati',
  'kang_jati',
  'sejati',
  'aksi_jati',
  'bank_design'
]);

export function getModuleApiKey(moduleName: string): string | null {
  if (!INTEGRATION_MODULES.has(moduleName)) return null;

  const namedKey = Deno.env.get(`${moduleName.toUpperCase()}_API_KEY`);
  if (namedKey) return namedKey;

  const raw = Deno.env.get('MODULE_API_KEYS');
  if (!raw) return null;
  try {
    const keys = JSON.parse(raw);
    return typeof keys?.[moduleName] === 'string' && keys[moduleName]
      ? keys[moduleName]
      : null;
  } catch (_error) {
    return null;
  }
}

export function isSupportedModule(moduleName: unknown): boolean {
  return typeof moduleName === 'string' && INTEGRATION_MODULES.has(moduleName);
}

export function validModuleApiKey(provided: unknown, expected: unknown): boolean {
  if (
    typeof provided !== 'string' ||
    typeof expected !== 'string' ||
    provided.length === 0 ||
    expected.length === 0 ||
    provided.trim() !== provided ||
    expected.trim() !== expected
  ) {
    return false;
  }

  const providedBuffer = Buffer.from(provided, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');

  return (
    providedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(providedBuffer, expectedBuffer)
  );
}