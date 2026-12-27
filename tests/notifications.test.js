const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const createNotificationsRouter = require('../routes/notifications');
const { hashDeviceToken } = require('../services/device-auth');

function createSupabaseMock({ activeSessionDevices = ['test-device-id'] } = {}) {
  const operations = [];

  const supabase = {
    from(table) {
      const operation = { table, filters: [] };
      operations.push(operation);
      return {
        select(columns) {
          operation.columns = columns;
          if (!operation.type) operation.type = 'select';
          return this;
        },
        eq(column, value) {
          operation.filters.push([column, value]);
          return this;
        },
        in(column, values) {
          operation.filters.push([column, values, 'in']);
          return this;
        },
        or(filters) {
          operation.filters.push(['or', filters]);
          return this;
        },
        insert(rows) {
          operation.type = 'insert';
          operation.rows = rows;
          return this;
        },
        upsert(rows, options) {
          operation.type = 'upsert';
          operation.rows = rows;
          operation.options = options;
          return this;
        },
        async single() {
          if (table === 'device_tokens') {
            return { data: { id: 'device-token-id', ...operation.rows[0] }, error: null };
          }
          return {
            data: {
              id: 'notification-id',
              ...operation.rows[0],
              is_read: false,
              created_at: '2026-12-20T00:00:00.000Z'
            },
            error: null
          };
        },
        async maybeSingle() {
          if (table === 'devices') {
            return {
              data: {
                device_id: 'test-device-id',
                token_hash: hashDeviceToken('verified-device-token')
              },
              error: null
            };
          }
          return { data: null, error: null };
        },
        then(resolve, reject) {
          const data = table === 'module_sessions'
            ? activeSessionDevices
              .filter((deviceId) => !operation.filters.some(([column, value]) =>
                column === 'device_id' && value !== deviceId))
              .map((device_id) => ({ device_id }))
            : [];
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        }
      };
    }
  };
  return { supabase, operations };
}

async function withServer(supabase, callback) {
  const app = express();
  app.use(express.json());
  app.use('/api', createNotificationsRouter(supabase));
  const server = app.listen(0);
  await once(server, 'listening');
  try {
    await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test('notification API key is scoped to the module and sender cannot impersonate another module', async () => {
  const previousKeys = process.env.MODULE_API_KEYS;
  process.env.MODULE_API_KEYS = JSON.stringify({
    kang_jati: 'kang-secret',
    sejati: 'sejati-secret'
  });
  const { supabase, operations } = createSupabaseMock();

  try {
    await withServer(supabase, async (baseUrl) => {
      const mismatched = await fetch(`${baseUrl}/api/send-notification`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': 'kang-secret' },
        body: JSON.stringify({
          module_name: 'sejati',
          target_user_id: 'user-42',
          title: 'Test',
          body: 'Message'
        })
      });
      assert.equal(mismatched.status, 401);
      assert.equal(operations.length, 0);

      const accepted = await fetch(`${baseUrl}/api/send-notification`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': 'kang-secret' },
        body: JSON.stringify({
          module_name: 'kang_jati',
          target_user_id: 'user-42',
          device_id: 'test-device-id',
          title: 'Test',
          body: 'Message'
        })
      });
      const result = await accepted.json();
      assert.equal(accepted.status, 201);
      assert.equal(result.data.module_name, 'kang_jati');

      const tokenLookup = operations.find((operation) => operation.table === 'device_tokens');
      assert.deepEqual(tokenLookup.filters, [
        ['module_user_id', 'user-42'],
        ['module_name', 'kang_jati'],
        ['device_id', ['test-device-id'], 'in']
      ]);
      const activeSessions = operations.find((operation) => operation.table === 'module_sessions');
      assert.deepEqual(activeSessions.filters.slice(0, 3), [
        ['module_name', 'kang_jati'],
        ['module_user_id', 'user-42'],
        ['status', 'active']
      ]);
      assert.match(activeSessions.filters[3][1], /expires_at\.is\.null,expires_at\.gt\./);
      const notificationWrite = operations.find((operation) => operation.table === 'notifications');
      assert.deepEqual(notificationWrite.rows[0], {
        target_user_id: 'user-42',
        module_name: 'kang_jati',
        device_id: 'test-device-id',
        title: 'Test',
        body: 'Message'
      });
    });
  } finally {
    if (previousKeys === undefined) delete process.env.MODULE_API_KEYS;
    else process.env.MODULE_API_KEYS = previousKeys;
  }
});

test('notification delivery skips devices without an active session', async () => {
  const previousKeys = process.env.MODULE_API_KEYS;
  process.env.MODULE_API_KEYS = JSON.stringify({ kang_jati: 'kang-secret' });
  const { supabase, operations } = createSupabaseMock({ activeSessionDevices: [] });

  try {
    await withServer(supabase, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/send-notification`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': 'kang-secret' },
        body: JSON.stringify({
          module_name: 'kang_jati',
          target_user_id: 'user-42',
          title: 'Test',
          body: 'Message'
        })
      });
      const result = await response.json();

      assert.equal(response.status, 201);
      assert.equal(result.fcm_tokens_found, 0);
      assert.equal(operations.some((operation) => operation.table === 'device_tokens'), false);
    });
  } finally {
    if (previousKeys === undefined) delete process.env.MODULE_API_KEYS;
    else process.env.MODULE_API_KEYS = previousKeys;
  }
});

test('trusted device-token registration requires an active session on that device', async () => {
  const previousKey = process.env.KANG_JATI_API_KEY;
  process.env.KANG_JATI_API_KEY = 'kang-secret';
  const { supabase, operations } = createSupabaseMock({ activeSessionDevices: [] });

  try {
    await withServer(supabase, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/device-tokens`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': 'kang-secret',
          'X-Device-ID': 'test-device-id',
          'X-Device-Token': 'verified-device-token'
        },
        body: JSON.stringify({ module_name: 'kang_jati', module_user_id: 'user-42', fcm_token: 'token' })
      });

      assert.equal(response.status, 403);
      assert.equal(operations.some((operation) =>
        operation.table === 'device_tokens' && operation.type === 'upsert'
      ), false);
    });
  } finally {
    if (previousKey === undefined) delete process.env.KANG_JATI_API_KEY;
    else process.env.KANG_JATI_API_KEY = previousKey;
  }
});

test('notification API rejects missing module names and unconfigured modules', async () => {
  const previousKeys = process.env.MODULE_API_KEYS;
  process.env.MODULE_API_KEYS = JSON.stringify({ kang_jati: 'kang-secret' });
  const { supabase, operations } = createSupabaseMock();

  try {
    await withServer(supabase, async (baseUrl) => {
      const missingModule = await fetch(`${baseUrl}/api/send-notification`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': 'kang-secret' },
        body: JSON.stringify({ target_user_id: 'user-42', title: 'Test', body: 'Message' })
      });
      assert.equal(missingModule.status, 400);

      const unconfiguredModule = await fetch(`${baseUrl}/api/send-notification`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': 'kang-secret' },
        body: JSON.stringify({
          module_name: 'sejati',
          target_user_id: 'user-42',
          title: 'Test',
          body: 'Message'
        })
      });
      assert.equal(unconfiguredModule.status, 503);
      assert.equal(operations.length, 0);
    });
  } finally {
    if (previousKeys === undefined) delete process.env.MODULE_API_KEYS;
    else process.env.MODULE_API_KEYS = previousKeys;
  }
});
