const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const createUserProfileRouter = require('../routes/user-profile');

const verifiedUser = {
  id: 'auth-user-id',
  email: 'verified@example.com',
  phone: '+6200000000',
  user_metadata: { full_name: 'Verified User', avatar_url: 'https://example.com/avatar.png' },
  app_metadata: { role: 'member' }
};

function createSupabaseMock() {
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
      order() { return this; },
      range() { return this; },
      async single() {
        return { data: { id: 'owned-account-id' }, error: null };
      },
      async maybeSingle() {
        if (operation.type === 'select') {
          return { data: { id: 'owned-account-id' }, error: null };
        }
        return { data: { session_id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' }, error: null };
      },
      then(resolve, reject) {
        return Promise.resolve({ data: [], count: 0, error: null }).then(resolve, reject);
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
      headers: { Authorization: 'Bearer invalid-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ module_user_id: 'attacker-chosen-id' })
    });
    assert.equal(denied.status, 401);

    const request = () => fetch(`${baseUrl}/api/profile/kang_jati/login`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-module-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        module_user_id: 'attacker-chosen-id',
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
    const sessionWrites = operations.filter((operation) => operation.type === 'insert');
    assert.equal(sessionWrites.length, 2);
    assert.equal(sessionWrites[0].rows[0].status, 'active');
    assert.deepEqual(sessionWrites[0].rows[0].device_info, { platform: 'web', browser: 'test' });
  });
});

test('login rejects device information that could contain arbitrary secrets', async () => {
  const { client: supabase } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/login`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-module-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_info: { access_token: 'must-not-be-saved' } })
    });
    assert.equal(response.status, 400);
  });
});

test('account listing is limited to the authenticated module identity', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/accounts`, {
      headers: { Authorization: 'Bearer valid-module-token' }
    });
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(result.total, 1);
    const accountRead = operations.find((operation) =>
      operation.table === 'user_module_accounts_griya' && operation.type === 'select'
    );
    assert.deepEqual(accountRead.filters, [
      ['module_name', 'kang_jati'],
      ['module_user_id', verifiedUser.id]
    ]);
  });
});

test('device token registration derives ownership from the verified module token', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/device-token`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-module-token', 'Content-Type': 'application/json' },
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
    assert.equal(tokenWrite.rows[0].fcm_token, 'fcm-token-value');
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

test('session history deletion is scoped to the verified account and session', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/profile/kang_jati/sessions/a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11`,
      { method: 'DELETE', headers: { Authorization: 'Bearer valid-module-token' } }
    );
    assert.equal(response.status, 200);

    const deleteOperation = operations.find((operation) =>
      operation.table === 'user_login_history_griya' && operation.type === 'delete'
    );
    assert.deepEqual(deleteOperation.filters, [
      ['account_id', 'owned-account-id'],
      ['session_id', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11']
    ]);
  });
});

test('logout updates only the matching active session for the verified account', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };
  const sessionId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/logout`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-module-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: sessionId })
    });
    assert.equal(response.status, 200);

    const updateOperation = operations.find((operation) =>
      operation.table === 'user_login_history_griya' && operation.type === 'update'
    );
    assert.equal(updateOperation.values.status, 'logged_out');
    assert.ok(updateOperation.values.logout_at);
    assert.deepEqual(updateOperation.filters, [
      ['account_id', 'owned-account-id'],
      ['session_id', sessionId],
      ['status', 'active']
    ]);
  });
});

test('deleting all history is restricted to the verified account', async () => {
  const { client: supabase, operations } = createSupabaseMock();
  const handler = { supabase, tokens: [] };

  await withServer(handler, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/profile/kang_jati/sessions`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer valid-module-token' }
    });
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(result.deleted, 0);
    const deleteOperation = operations.find((operation) =>
      operation.table === 'user_login_history_griya' && operation.type === 'delete'
    );
    assert.deepEqual(deleteOperation.filters, [['account_id', 'owned-account-id']]);
  });
});
