import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth } from '../src/auth.js';
import { jsonResponse } from './helpers.js';

const creds = { shop: 'a.myshopify.com', clientId: 'cid-123456', clientSecret: 'super-secret-value' };

test('auth: sends a client credentials form POST to the shop', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return jsonResponse({ access_token: 'tok-1', scope: 'read_products', expires_in: 86399 });
  };
  const auth = createAuth({ ...creds, fetchImpl });
  assert.equal(await auth.getToken(), 'tok-1');
  assert.equal(seen.url, 'https://a.myshopify.com/admin/oauth/access_token');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers['Content-Type'], 'application/x-www-form-urlencoded');
  const form = new URLSearchParams(seen.init.body);
  assert.equal(form.get('grant_type'), 'client_credentials');
  assert.equal(form.get('client_id'), 'cid-123456');
  assert.equal(form.get('client_secret'), 'super-secret-value');
});

test('auth: keeps the token in memory and reuses it until it expires', async () => {
  let calls = 0;
  let clock = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse({ access_token: `tok-${calls}`, scope: '', expires_in: 3600 });
  };
  const auth = createAuth({ ...creds, fetchImpl, now: () => clock });
  assert.equal(await auth.getToken(), 'tok-1');
  assert.equal(await auth.getToken(), 'tok-1');
  assert.equal(calls, 1);
  clock = 3600 * 1000; // past expiry
  assert.equal(await auth.getToken(), 'tok-2');
  auth.invalidate();
  assert.equal(await auth.getToken(), 'tok-3');
});

test('auth: errors never contain the client secret', async () => {
  const fetchImpl = async () => jsonResponse({ error: 'invalid_client', error_description: 'bad secret super-secret-value' }, 401);
  const auth = createAuth({ ...creds, fetchImpl });
  await assert.rejects(auth.getToken(), (e) => {
    assert.match(e.message, /HTTP 401/);
    assert.ok(!e.message.includes('super-secret-value'));
    return true;
  });
  const netFail = async () => {
    throw new Error('connect failed for super-secret-value');
  };
  await assert.rejects(createAuth({ ...creds, fetchImpl: netFail }).getToken(), (e) => !e.message.includes('super-secret-value'));
});

test('auth: rejects an answer with no access_token', async () => {
  const auth = createAuth({ ...creds, fetchImpl: async () => jsonResponse({ scope: 'x' }) });
  await assert.rejects(auth.getToken(), /no access_token/);
});

test('auth: the source never writes tokens to disk or prints them', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.join(here, '..', 'src', 'auth.js'), 'utf8');
  assert.ok(!/writeFile|appendFile|createWriteStream|console\./.test(src));
});
