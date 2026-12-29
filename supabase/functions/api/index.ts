import { Hono } from 'jsr:@hono/hono@^4';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { createUserProfileRouter } from './user-profile.ts';
import { createModuleProfilesRouter } from './module-profiles.ts';
import { createNotificationsRouter } from './notifications.ts';
import { createModulesRouter } from './modules.ts';

const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_KEY')
  || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  || '';

// Jangan Deno.exit(1) — kembalikan 500 saat request jika env belum lengkap.
const envReady = Boolean(supabaseUrl && supabaseServiceKey);

const supabase = envReady
  ? createClient(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false }
    })
  : null;

const app = new Hono().basePath('/api');

const allowedFrontendOrigins = new Set(
  (Deno.env.get('FRONTEND_ORIGINS') || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
);

// CORS middleware Hono
app.use('*', async (c, next) => {
  const origin = c.req.header('origin');

  if (origin && allowedFrontendOrigins.size > 0 && !allowedFrontendOrigins.has(origin)) {
    return c.json({ success: false, message: 'Origin tidak diizinkan.', data: null }, 403);
  }

  if (origin) {
    c.header('Access-Control-Allow-Origin', origin);
    c.header('Vary', 'Origin');
  }

  if (c.req.method === 'OPTIONS') {
    c.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    c.header(
      'Access-Control-Allow-Headers',
      'authorization, apikey, content-type, x-client-info, x-device-id, x-device-token, x-api-key, x-module-name'
    );
    c.header('Access-Control-Max-Age', '86400');
    return c.body(null, 204);
  }

  await next();
});

// Jika env belum lengkap, semua request dapat 500 dengan pesan jelas
app.use('*', async (c, next) => {
  if (!envReady || !supabase) {
    return c.json({
      success: false,
      message: 'Konfigurasi server belum lengkap: SUPABASE_URL atau SUPABASE_SERVICE_ROLE_KEY belum diset.',
      data: null
    }, 500);
  }
  await next();
});

app.get('/health', (c) => c.json({
  success: true,
  message: 'API Edge Function aktif.',
  data: { env_ready: envReady }
}));

// Mount router Hono
app.route('/', createUserProfileRouter(supabase as any));
app.route('/', createModuleProfilesRouter(supabase as any));
app.route('/', createNotificationsRouter(supabase as any));
app.route('/', createModulesRouter(supabase as any));

app.notFound((c) => c.json({
  success: false,
  message: 'Endpoint tidak ditemukan.',
  data: null
}, 404));

app.onError((err, c) => {
  console.error('Unhandled error:', (err as any)?.stack || err);
  return c.json({
    success: false,
    message: 'Terjadi kesalahan pada server.',
    data: null
  }, 500);
});

export default { fetch: app.fetch };