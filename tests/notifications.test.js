const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const createNotificationsRouter = require('../routes/notifications');

function createSupabaseMock() {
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
        insert(rows) {
          operation.type = 'insert';
          operation.rows = rows;
          return this;
        },
        async single() {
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
        then(resolve, reject) {
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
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
        ['device_id', 'test-device-id']
      ]);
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
