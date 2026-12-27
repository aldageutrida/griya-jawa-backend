import express from 'express';
import { createClient } from '@supabase/supabase-js';
import { createUserProfileRouter } from './user-profile.ts';
import { createModuleProfilesRouter } from './module-profiles.ts';
import { createNotificationsRouter } from './notifications.ts';
import { createModulesRouter } from './modules.ts';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_KEY')
  || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

if (!supabaseUrl || !supabaseServiceKey) {
  console.error('FATAL: SUPABASE_URL atau service-role key belum diset di environment.');
  Deno.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseServiceKey, {
  auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false }
});

const app = express();
const allowedFrontendOrigins = new Set(
  (Deno.env.get('FRONTEND_ORIGINS') || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
);

app.use((req: any, res: any, next: any) => {
  const origin = req.get('origin');
  if (origin && !allowedFrontendOrigins.has(origin)) {
    if (req.method === 'OPTIONS') return res.sendStatus(403);
    return res.status(403).json({ success: false, message: 'Origin tidak diizinkan.', data: null });
  }

  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'authorization, apikey, content-type, x-client-info, x-device-id, x-device-token'
    );
    res.setHeader('Access-Control-Max-Age', '86400');
    return res.sendStatus(204);
  }

  return next();
});

// Jangan pasang express.json global; pasang per-route saja agar /health tidak terpengaruh
app.get('/health', (_req: any, res: any) => {
  res.status(200).json({ success: true, message: 'API Edge Function aktif.' });
});

const jsonParser = express.json({ limit: '1mb' });
app.use((req: any, res: any, next: any) => {
  const ct = req.headers['content-type'] || '';
  if (ct.includes('application/json')) return jsonParser(req, res, next);
  return next();
});

app.use(createUserProfileRouter(supabase));
app.use(createModuleProfilesRouter(supabase));
app.use(createNotificationsRouter(supabase));
app.use(createModulesRouter(supabase));

app.use((_req: any, res: any) => {
  res.status(404).json({ success: false, message: 'Endpoint tidak ditemukan.', data: null });
});

app.use((err: any, _req: any, res: any, _next: any) => {
  console.error('Unhandled error:', err?.stack || err);
  res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.', data: null });
});

Deno.serve({ port: 8000 }, app);