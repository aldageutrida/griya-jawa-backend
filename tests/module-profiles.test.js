const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const createModuleProfilesRouter = require('../routes/module-profiles');
const { hashDeviceToken } = require('../services/device-auth');

function createSupabaseMock({ deviceRegistrationError = null } = {}) {
  const operations = [];

  return {
    operations,
    client: {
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
          upsert(rows, options) {
            operation.type = 'upsert';
            operation.rows = rows;
            operation.options = options;
            return this;
          },
          insert(rows) {
            operation.type = 'insert';
            operation.rows = rows;
            return this;
          },
          update(values) {
            operation.type = 'update';
            operation.values = values;
            return this;
          },
          async single() {
            return { data: { id: 'griya-account-id' }, error: null };
          },
          async maybeSingle() {
            if (table === 'modules') {
              return { data: { name: 'kang_jati', is_active: true }, error: null };
            }
            if (table === 'devices') {
              return {
                data: {
                  device_id: 'test-device-id',
                  token_hash: hashDeviceToken('verified-device-token')
                },
                error: null
              };
            }
            if (table === 'user_module_accounts_griya') {
              return { data: { id: 'griya-account-id' }, error: null };
            }
            if (operation.type === 'select') {
              return { data: { id: 'griya-account-id' }, error: null };
            }
            return { data: { session_id: operation.filters.find(([key]) => key === 'session_id')?.[1] }, error: null };
          },
          then(resolve, reject) {
            const error = table === 'devices' && operation.type === 'insert'
              ? deviceRegistrationError
              : null;
            return Promise.resolve({ data: null, error }).then(resolve, reject);
          }
        };
      }
    }
  };
}

async function withServer(supabase, callback) {
  const app = express();
  app.use(express.json());
  app.use(createModuleProfilesRouter(supabase));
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

test('device registration does not replace an existing device token', async () => {
  const { client: supabase, operations } = createSupabaseMock({
    deviceRegistrationError: { code: '23505' }
  });

  await withServer(supabase, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/device/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: 'test-device-id' })
    });
    const result = await response.json();

    assert.equal(response.status, 409);
    assert.equal(result.success, false);
    assert.equal(operations[0].type, 'insert');
  });
});

test('module login writes a new Griya account session and requires the module API key', async () => {
  const previousKey = process.env.KANG_JATI_API_KEY;
  process.env.KANG_JATI_API_KEY = 'kang-jati-test-key';
  const { client: supabase, operations } = createSupabaseMock();

  try {
    await withServer(supabase, async (baseUrl) => {
      const url = `${baseUrl}/api/module-events/login`;
      const body = {
        module_name: 'kang_jati',
        device_id: 'test-device-id',
        module_user_id: 'worker-id',
        full_name: 'Worker',
        email: 'worker@example.com',
        phone: '+6200000000',
        role: 'worker',
        profile_photo_url: 'https://example.com/avatar.png',
        device_info: { platform: 'web' },
        access_token: 'must-not-be-stored',
        refresh_token: 'must-not-be-stored'
      };

      const denied = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      assert.equal(denied.status, 401);

      const accepted = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': 'kang-jati-test-key',
          'X-Device-Token': 'verified-device-token'
        },
        body: JSON.stringify(body)
      });
      const result = await accepted.json();

      assert.equal(accepted.status, 201);
      assert.equal(result.data.module_name, 'kang_jati');
      assert.ok(result.data.session_id);

      const accountWrite = operations.find((operation) =>
        operation.table === 'user_module_accounts_griya' && operation.type === 'upsert'
      );
      assert.equal(accountWrite.rows[0].module_user_id, 'worker-id');
      assert.equal(accountWrite.rows[0].phone, '+6200000000');
      assert.equal(Object.hasOwn(accountWrite.rows[0], 'access_token'), false);

      const sessionWrite = operations.find((operation) =>
        operation.table === 'user_login_history_griya' && operation.type === 'insert'
      );
      assert.equal(sessionWrite.rows[0].status, 'active');
      assert.equal(sessionWrite.rows[0].session_id, result.data.session_id);
      assert.equal(sessionWrite.rows[0].device_id, 'test-device-id');
      assert.ok(sessionWrite.rows[0].account_id);
      assert.deepEqual(sessionWrite.rows[0].device_info, { platform: 'web' });
    });
  } finally {
    if (previousKey === undefined) delete process.env.KANG_JATI_API_KEY;
    else process.env.KANG_JATI_API_KEY = previousKey;
  }
});

test('multi-device login leaves sessions on both devices active', async () => {
  const previousKey = process.env.KANG_JATI_API_KEY;
  process.env.KANG_JATI_API_KEY = 'kang-jati-test-key';
  const { client: supabase, operations } = createSupabaseMock();

  try {
    await withServer(supabase, async (baseUrl) => {
      for (const deviceId of ['test-device-id', 'another-device-id']) {
        const response = await fetch(`${baseUrl}/api/module-events/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': 'kang-jati-test-key',
            'X-Device-Token': 'verified-device-token'
          },
          body: JSON.stringify({
            module_name: 'kang_jati',
            module_user_id: 'worker-id',
            device_id: deviceId
          })
        });
        assert.equal(response.status, 201);
      }

      const accountWrites = operations.filter((operation) =>
        operation.table === 'user_module_accounts_griya' && operation.type === 'upsert'
      );
      assert.deepEqual(accountWrites.map((operation) => operation.rows[0].device_id), [
        'test-device-id',
        'another-device-id'
      ]);
      const historyWrites = operations.filter((operation) =>
        operation.table === 'user_login_history_griya' && operation.type === 'insert'
      );
      assert.equal(historyWrites.length, 2);
      assert.deepEqual(historyWrites.map((operation) => operation.rows[0].status), ['active', 'active']);
      assert.deepEqual(historyWrites.map((operation) => operation.rows[0].device_id), [
        'test-device-id',
        'another-device-id'
      ]);
      assert.equal(operations.some((operation) =>
        operation.table === 'user_login_history_griya' && operation.type === 'update'
      ), false);
    });
  } finally {
    if (previousKey === undefined) delete process.env.KANG_JATI_API_KEY;
    else process.env.KANG_JATI_API_KEY = previousKey;
  }
});

test('module logout updates only the matching active history record', async () => {
  const previousKey = process.env.KANG_JATI_API_KEY;
  process.env.KANG_JATI_API_KEY = 'kang-jati-test-key';
  const { client: supabase, operations } = createSupabaseMock();
  const sessionId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

  try {
    await withServer(supabase, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/module-events/logout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': 'kang-jati-test-key',
          'X-Device-Token': 'verified-device-token'
        },
        body: JSON.stringify({
          module_name: 'kang_jati',
          device_id: 'test-device-id',
          module_user_id: 'worker-id',
          session_id: sessionId
        })
      });

      assert.equal(response.status, 200);
      const update = operations.find((operation) =>
        operation.table === 'user_login_history_griya' && operation.type === 'update'
      );
      assert.equal(update.values.status, 'logged_out');
      assert.ok(update.values.ended_at);
      assert.deepEqual(update.filters, [
        ['account_id', 'griya-account-id'],
        ['device_id', 'test-device-id'],
        ['session_id', sessionId],
        ['status', 'active']
      ]);
    });
  } finally {
    if (previousKey === undefined) delete process.env.KANG_JATI_API_KEY;
    else process.env.KANG_JATI_API_KEY = previousKey;
  }
});

test('trusted module can mark an active session expired or revoked', async () => {
  const previousKey = process.env.KANG_JATI_API_KEY;
  process.env.KANG_JATI_API_KEY = 'kang-jati-test-key';
  const { client: supabase, operations } = createSupabaseMock();
  const sessionId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

  try {
    await withServer(supabase, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/module-events/session-status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': 'kang-jati-test-key',
          'X-Device-Token': 'verified-device-token'
        },
        body: JSON.stringify({
          module_name: 'kang_jati',
          device_id: 'test-device-id',
          module_user_id: 'worker-id',
          session_id: sessionId,
          status: 'expired'
        })
      });

      assert.equal(response.status, 200);
      const update = operations.find((operation) =>
        operation.table === 'user_login_history_griya' && operation.type === 'update'
      );
      assert.equal(update.values.status, 'expired');
      assert.ok(update.values.ended_at);
    });
  } finally {
    if (previousKey === undefined) delete process.env.KANG_JATI_API_KEY;
    else process.env.KANG_JATI_API_KEY = previousKey;
  }
});
