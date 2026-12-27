const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const createUserProfileRouter = require('../routes/user-profile');
const { hashDeviceToken } = require('../services/device-auth');
const { ModuleLogoutError } = require('../services/module-logout');

const deviceHeaders = {
  'X-Device-ID': 'test-device-id',
  'X-Device-Token': 'verified-device-token'
};

const verifiedUser = {
  id: 'auth-user-id',
  email: 'verified@example.com',
  phone: '+6200000000',
  user_metadata: { full_name: 'Verified User', avatar_url: 'https://example.com/avatar.png' },
  app_metadata: { role: 'member' }
};

function createSupabaseMock({ activeSessionDevices = ['test-device-id'] } = {}) {
  const operations = [];

  function from(table) {
    const operation = { table, filters: [] };
    operations.push(operation);
    const builder = {
      select(columns, options) {
        operation.columns = columns;
        operation.options = options;
        if (!operation.type) operation.type = 'select';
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
      delete(options) {
        operation.type = 'delete';
        operation.options = options;
        return this;
      },
      eq(column, value) {
        operation.filters.push([column, value]);
        return this;
      },
      in(column, values) {
        operation.filters.push([column, values]);
        return this;
      },
      or(filters) {
        operation.filters.push(['or', filters]);
        return this;
      },
      neq(column, value) {
        operation.filters.push([column, value, 'neq']);
        return this;
      },
      order() { return this; },
      range() { return this; },
      async single() {
        return { data: { id: 'owned-account-id' }, error: null };
      },
      async maybeSingle() {
        if (operation.table === 'devices') {
          return {
            data: {
              device_id: 'test-device-id',
              token_hash: hashDeviceToken('verified-device-token')
            },
            error: null
          };
        }
        if (operation.table === 'notifications' && ['update', 'delete'].includes(operation.type)) {
          return {
            data: { id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', is_read: true },
            error: null
          };
        }
        if (operation.table === 'user_login_history_griya' && operation.type === 'select') {
          return {
            data: {
              account_id: 'owned-account-id',
              session_id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
            },
            error: null
          };
        }
        if (operation.type === 'select') {
          return {
            data: {
              id: 'owned-account-id',
              module_name: 'kang_jati',
              module_user_id: verifiedUser.id
            },
            error: null
          };
        }
        return { data: { session_id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' }, error: null };
      },
      then(resolve, reject) {
        const data = operation.table === 'user_login_history_griya' && operation.type === 'select'
          ? [{
            session_id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
            login_at: '2026-01-02T03:04:05.000Z',
            ended_at: null,
            status: 'active',
            device_info: { platform: 'web' }
          }]
          : operation.table === 'user_module_accounts_griya' && operation.type === 'select'
            ? [{ id: 'owned-account-id', module_name: 'kang_jati', module_user_id: verifiedUser.id }]
            : operation.table === 'module_sessions' && operation.type === 'select'
              ? activeSessionDevices
                .filter((deviceId) => !operation.filters.some(([column, value]) =>
                  column === 'device_id' && value !== deviceId))
                .map((device_id) => ({ device_id }))
          : [];
        return Promise.resolve({ data, count: data.length, error: null }).then(resolve, reject);
      }
    };
    return builder;
  }

  return { client: { from }, operations };
}

async function withServer(handler, callback) {
  const app = express();
  app.use(express.json());
  app.use(createUserProfileRouter(handler.supabase, {
    kang_jati: {
      auth: {
        async getUser(token) {
          handler.tokens.push(token);
          return token === 'valid-module-token'
            ? { data: { user: verifiedUser }, error: null }
            : { data: { user: null }, error: { status: 401 } };
        }
      }
    }
  }, {
    requestModuleLogout: handler.requestModuleLogout || (async () => {})
  }));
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

test('login validates module token and creates a fresh session for its verified user', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const denied = await fetch(`${baseUrl}/api/profile/kang_jati/login`, {
      method: 'POST',
      headers: { ...deviceHeaders, Authorization: 'Bearer invalid-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ module_user_id: 'attacker-chosen-id' })
    });
    assert.equal(denied.status, 401);

    const request = () => fetch(`${baseUrl}/api/profile/kang_jati/login`, {
      method: 'POST',
      headers: { ...deviceHeaders, Authorization: 'Bearer valid-module-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        module_user_id: 'attacker-chosen-id',
        device_id: 'test-device-id',
        device_info: { platform: 'web', browser: 'test' }
      })
    });
    const first = await request();
    const second = await request();
    const firstData = await first.json();
    const secondData = await second.json();

    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.notEqual(firstData.data.session_id, secondData.data.session_id);
    const accountWrite = operations.find((operation) => operation.type === 'upsert');
    assert.equal(accountWrite.rows[0].module_user_id, verifiedUser.id);
    assert.equal(accountWrite.rows[0].email, verifiedUser.email);
    const sessionWrites = operations.filter((operation) =>
      operation.table === 'user_login_history_griya' && operation.type === 'insert'
    );
    assert.equal(sessionWrites.length, 2);
    assert.equal(sessionWrites[0].rows[0].status, 'active');
    assert.equal(sessionWrites[0].rows[0].device_id, 'test-device-id');
    assert.ok(sessionWrites[0].rows[0].account_id);
    assert.deepEqual(sessionWrites[0].rows[0].device_info, { platform: 'web', browser: 'test' });
  });
});

test('login rejects device information that could contain arbitrary secrets', async () => {
  const { client: supabase } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/login`, {
      method: 'POST',
      headers: { ...deviceHeaders, Authorization: 'Bearer valid-module-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_id: 'test-device-id',
        device_info: { access_token: 'must-not-be-saved' }
      })
    });
    assert.equal(response.status, 400);
  });
});

test('account listing is limited to the authenticated module identity', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/accounts`, {
      headers: { ...deviceHeaders, Authorization: 'Bearer valid-module-token' }
    });
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(result.total, 1);
    const accountRead = operations.find((operation) =>
      operation.table === 'user_module_accounts_griya' && operation.type === 'select'
    );
    assert.deepEqual(accountRead.filters, [
      ['module_name', 'kang_jati'],
      ['module_user_id', verifiedUser.id],
      ['device_id', 'test-device-id']
    ]);
  });
});

test('profile requests reject a missing or invalid device token', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/accounts`, {
      headers: { 'X-Device-ID': 'test-device-id', 'X-Device-Token': 'wrong-token' }
    });
    assert.equal(response.status, 401);
    assert.equal(operations.some((operation) =>
      operation.table === 'user_module_accounts_griya' && operation.type === 'select'
    ), false);
  });
});

test('device token registration derives ownership from the verified module token', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/device-token`, {
      method: 'POST',
      headers: { ...deviceHeaders, Authorization: 'Bearer valid-module-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fcm_token: 'fcm-token-value',
        module_user_id: 'attacker-chosen-id'
      })
    });

    assert.equal(response.status, 200);
    const tokenWrite = operations.find((operation) =>
      operation.table === 'device_tokens' && operation.type === 'upsert'
    );
    assert.equal(tokenWrite.rows[0].module_name, 'kang_jati');
    assert.equal(tokenWrite.rows[0].module_user_id, verifiedUser.id);
    assert.equal(tokenWrite.rows[0].device_id, 'test-device-id');
    assert.equal(tokenWrite.rows[0].fcm_token, 'fcm-token-value');
    const activeSessions = operations.find((operation) => operation.table === 'module_sessions');
    assert.deepEqual(activeSessions.filters.slice(0, 3), [
      ['module_name', 'kang_jati'],
      ['module_user_id', verifiedUser.id],
      ['status', 'active']
    ]);
    assert.match(activeSessions.filters[3][1], /expires_at\.is\.null,expires_at\.gt\./);
    assert.deepEqual(activeSessions.filters[4], ['device_id', 'test-device-id']);
  });
});

test('device token registration rejects a device without an active session', async () => {
  const { client: supabase, operations } = createSupabaseMock({ activeSessionDevices: [] });
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/device-token`, {
      method: 'POST',
      headers: { ...deviceHeaders, Authorization: 'Bearer valid-module-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fcm_token: 'fcm-token-value' })
    });

    assert.equal(response.status, 403);
    assert.equal(operations.some((operation) =>
      operation.table === 'device_tokens' && operation.type === 'upsert'
    ), false);
  });
});

test('notification history is restricted to the verified module user', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/notifications`, {
      headers: { Authorization: 'Bearer valid-module-token' }
    });
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(result.total, 0);
    const notificationRead = operations.find((operation) =>
      operation.table === 'notifications' && operation.type === 'select'
    );
    assert.deepEqual(notificationRead.filters, [
      ['module_name', 'kang_jati'],
      ['target_user_id', verifiedUser.id]
    ]);
  });
});

test('marking one notification read is scoped to the verified module user', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };
  const notificationId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/notifications/${notificationId}/read`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer valid-module-token' }
    });

    assert.equal(response.status, 200);
    const update = operations.find((operation) =>
      operation.table === 'notifications' && operation.type === 'update'
    );
    assert.deepEqual(update.values, { is_read: true });
    assert.deepEqual(update.filters, [
      ['id', notificationId],
      ['module_name', 'kang_jati'],
      ['target_user_id', verifiedUser.id]
    ]);
  });
});

test('marking all notifications read only updates unread notifications for the verified user', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/notifications/read-all`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer valid-module-token' }
    });

    assert.equal(response.status, 200);
    const update = operations.find((operation) =>
      operation.table === 'notifications' && operation.type === 'update'
    );
    assert.deepEqual(update.values, { is_read: true });
    assert.deepEqual(update.filters, [
      ['module_name', 'kang_jati'],
      ['target_user_id', verifiedUser.id],
      ['is_read', false]
    ]);
  });
});

test('notification deletion is scoped to the verified module user', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };
  const notificationId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/notifications/${notificationId}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer valid-module-token' }
    });

    assert.equal(response.status, 200);
    const deletion = operations.find((operation) =>
      operation.table === 'notifications' && operation.type === 'delete'
    );
    assert.deepEqual(deletion.filters, [
      ['id', notificationId],
      ['module_name', 'kang_jati'],
      ['target_user_id', verifiedUser.id]
    ]);
  });
});

test('session history deletion is scoped to the verified module identity and session', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/profile/kang_jati/sessions/a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11`,
      { method: 'DELETE', headers: { ...deviceHeaders, Authorization: 'Bearer valid-module-token' } }
    );
    assert.equal(response.status, 200);

    const deleteOperation = operations.find((operation) =>
      operation.table === 'user_login_history_griya' && operation.type === 'delete'
    );
    assert.deepEqual(deleteOperation.filters, [
      ['account_id', ['owned-account-id']],
      ['session_id', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'],
      ['status', 'active', 'neq']
    ]);
  });
});

test('logout updates only the matching active session for the verified module identity', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const logoutRequests = [];
  const handler = {
    supabase,
    tokens: [],
    requestModuleLogout: async (request) => logoutRequests.push(request)
  };
  const sessionId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/logout`, {
      method: 'POST',
      headers: { ...deviceHeaders, Authorization: 'Bearer valid-module-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: sessionId })
    });
    assert.equal(response.status, 200);
    assert.deepEqual(logoutRequests, [{
      moduleName: 'kang_jati',
      moduleUserId: verifiedUser.id,
      deviceId: 'test-device-id',
      sessionId
    }]);

    const updateOperation = operations.find((operation) =>
      operation.table === 'user_login_history_griya' && operation.type === 'update'
    );
    assert.equal(updateOperation.values.status, 'logged_out');
    assert.ok(updateOperation.values.ended_at);
    assert.deepEqual(updateOperation.filters, [
      ['device_id', 'test-device-id'],
      ['account_id', 'owned-account-id'],
      ['session_id', sessionId],
      ['status', 'active']
    ]);
  });
});

test('profile logout asks only the owning module to end the selected device session', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const logoutRequests = [];
  const handler = {
    supabase,
    tokens: [],
    requestModuleLogout: async (request) => logoutRequests.push(request)
  };
  const sessionId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/sessions/${sessionId}/logout`, {
      method: 'POST',
      headers: deviceHeaders
    });
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(result.data.status, 'logged_out');
    assert.deepEqual(logoutRequests, [{
      moduleName: 'kang_jati',
      moduleUserId: verifiedUser.id,
      deviceId: 'test-device-id',
      sessionId
    }]);
    const updateOperation = operations.find((operation) =>
      operation.table === 'user_login_history_griya' && operation.type === 'update'
    );
    assert.equal(updateOperation.values.status, 'logged_out');
  });
});

test('profile logout leaves the session active when the module does not confirm logout', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = {
    supabase,
    tokens: [],
    requestModuleLogout: async () => {
      throw new ModuleLogoutError('Modul tidak mengonfirmasi logout sesi.', 502);
    }
  };
  const sessionId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/sessions/${sessionId}/logout`, {
      method: 'POST',
      headers: deviceHeaders
    });
    assert.equal(response.status, 502);
    assert.equal(operations.some((operation) =>
      operation.table === 'user_login_history_griya' && operation.type === 'update'
    ), false);
  });
});

test('device history deletion leaves active session rows untouched', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/login-history`, {
      method: 'DELETE',
      headers: deviceHeaders
    });
    assert.equal(response.status, 200);
    const deletion = operations.find((operation) =>
      operation.table === 'user_login_history_griya' && operation.type === 'delete'
    );
    assert.deepEqual(deletion.filters, [
      ['device_id', 'test-device-id'],
      ['status', 'active', 'neq']
    ]);
  });
});

test('resuming a module updates the last-used account timestamp for this device', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/activity`, {
      method: 'POST',
      headers: { ...deviceHeaders, Authorization: 'Bearer valid-module-token' }
    });
    assert.equal(response.status, 200);
    const update = operations.find((operation) =>
      operation.table === 'user_module_accounts_griya' && operation.type === 'update'
    );
    assert.ok(update.values.last_used_at);
    assert.deepEqual(update.filters, [
      ['device_id', 'test-device-id'],
      ['module_name', 'kang_jati'],
      ['module_user_id', verifiedUser.id]
    ]);
  });
});

test('deleting all history is restricted to the verified module identity', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/sessions`, {
      method: 'DELETE',
      headers: { ...deviceHeaders, Authorization: 'Bearer valid-module-token' }
    });
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(result.deleted, 0);
    const deleteOperation = operations.find((operation) =>
      operation.table === 'user_login_history_griya' && operation.type === 'delete'
    );
    assert.deepEqual(deleteOperation.filters, [
      ['account_id', ['owned-account-id']],
      ['status', 'active', 'neq']
    ]);
  });
});

test('session listing returns history from user_login_history_griya for the verified identity', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/sessions`, {
      headers: { ...deviceHeaders, Authorization: 'Bearer valid-module-token' }
    });
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(result.data, [{
      session_id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      status: 'active',
      device_info: { platform: 'web' },
      login_at: '2026-01-02T03:04:05.000Z',
      ended_at: null
    }]);
    const historyRead = operations.find((operation) =>
      operation.table === 'user_login_history_griya' && operation.type === 'select'
    );
    assert.deepEqual(historyRead.filters, [
      ['account_id', ['owned-account-id']]
    ]);
  });
});
