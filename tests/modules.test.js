const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const createModulesRouter = require('../routes/modules');

test('public module listing reads only active public app modules', async () => {
  const filters = [];
  let selectedTable;
  const query = {
    select() { return this; },
    eq(column, value) {
      filters.push([column, value]);
      return this;
    },
    then(resolve) {
      return Promise.resolve({
        data: [{ id: 'module-id', title: 'Warung Jati' }],
        error: null
      }).then(resolve);
    }
  };
  const supabase = {
    from(table) {
      selectedTable = table;
      return query;
    }
  };

  const app = express();
  app.use('/api', createModulesRouter(supabase));
  const server = app.listen(0);
  await once(server, 'listening');

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/modules`);
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(selectedTable, 'app_modules');
    assert.deepEqual(filters, [['is_active', true], ['is_public', true]]);
    assert.equal(result.total_modules, 1);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});
