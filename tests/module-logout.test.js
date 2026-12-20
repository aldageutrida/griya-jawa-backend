const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const test = require('node:test');
const { ModuleLogoutError, requestModuleLogout } = require('../services/module-logout');

async function withLogoutServer(handler, callback) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await callback(`http://127.0.0.1:${server.address().port}/logout`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test('module logout forwards only the selected module device and session', async () => {
  const previousUrl = process.env.KANG_JATI_LOGOUT_URL;
  const previousKey = process.env.KANG_JATI_LOGOUT_API_KEY;
  process.env.KANG_JATI_LOGOUT_API_KEY = 'module-logout-test-key';

  try {
    await withLogoutServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      assert.equal(req.method, 'POST');
      assert.equal(req.headers['x-api-key'], 'module-logout-test-key');
      assert.deepEqual(JSON.parse(body), {
        module_name: 'kang_jati',
        device_id: 'test-device-id',
        module_user_id: 'module-user-id',
        session_id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        status: 'logged_out',
        session_id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
      }));
    }, async (url) => {
      process.env.KANG_JATI_LOGOUT_URL = url;
      await requestModuleLogout({
        moduleName: 'kang_jati',
        deviceId: 'test-device-id',
        moduleUserId: 'module-user-id',
        sessionId: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
      });
    });
  } finally {
    if (previousUrl === undefined) delete process.env.KANG_JATI_LOGOUT_URL;
    else process.env.KANG_JATI_LOGOUT_URL = previousUrl;
    if (previousKey === undefined) delete process.env.KANG_JATI_LOGOUT_API_KEY;
    else process.env.KANG_JATI_LOGOUT_API_KEY = previousKey;
  }
});

test('module logout rejects an unconfirmed module response', async () => {
  const previousUrl = process.env.KANG_JATI_LOGOUT_URL;
  const previousKey = process.env.KANG_JATI_LOGOUT_API_KEY;
  process.env.KANG_JATI_LOGOUT_API_KEY = 'module-logout-test-key';

  try {
    await withLogoutServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, status: 'logged_out', session_id: 'different-session-id' }));
    }, async (url) => {
      process.env.KANG_JATI_LOGOUT_URL = url;
      await assert.rejects(
        requestModuleLogout({
          moduleName: 'kang_jati',
          deviceId: 'test-device-id',
          moduleUserId: 'module-user-id',
          sessionId: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
        }),
        (error) => error instanceof ModuleLogoutError && error.statusCode === 502
      );
    });
  } finally {
    if (previousUrl === undefined) delete process.env.KANG_JATI_LOGOUT_URL;
    else process.env.KANG_JATI_LOGOUT_URL = previousUrl;
    if (previousKey === undefined) delete process.env.KANG_JATI_LOGOUT_API_KEY;
    else process.env.KANG_JATI_LOGOUT_API_KEY = previousKey;
  }
});
