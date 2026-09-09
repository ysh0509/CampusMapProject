import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const readServer = () => readFile('server/local-validation-server.mjs', 'utf8');

test('local detail API allowlists all 23 domain tables', async () => {
  const source = await readServer();
  const catalogBody = source.match(/const tableCatalog = \[([\s\S]*?)\n\];/)?.[1] ?? '';
  const entries = [...catalogBody.matchAll(/name: '([^']+)'/g)].map((match) => match[1]);
  assert.equal(entries.length, 23);
  assert.equal(new Set(entries).size, 23);
  assert.match(source, /tableCatalogByName\.get\(tableName\)/);
  assert.match(source, /Unknown or restricted table/);
});

test('sensitive detail fields and nested secret keys are masked', async () => {
  const source = await readServer();
  for (const field of ['auth_user_id', 'login_id', 'object_key', 'input_payload', 'before_state']) {
    assert.match(source, new RegExp(`'${field}'`));
  }
  assert.match(source, /api\.\?key\|access\.\?token/);
  assert.match(source, /\[보호된 값\]/);
  assert.match(source, /\[보호된 필드\]/);
});

test('table explorer does not expose a write endpoint', async () => {
  const source = await readServer();
  assert.doesNotMatch(source, /request\.method === '(POST|PUT|PATCH|DELETE)' && pathname\.startsWith\('\/api\/local\/tables/);
});
