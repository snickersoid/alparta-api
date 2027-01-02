import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from './helpers/harness.mjs';

test('api key validation', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'auth1@alparta-test.invalid', plan: 'pro' });
    assert.match(key, /^ak_live_/);
    assert.equal((await api.get('/v1/search?q=AB100')).status, 401);
    assert.equal((await api.get('/v1/search?q=AB100')).body.error.code, 'key_missing');
    const bad = await api.get('/v1/search?q=AB100', 'ak_live_doesnotexist'); assert.equal(bad.status, 401); assert.equal(bad.body.error.code, 'key_invalid');
    assert.equal((await api.get('/v1/search?q=AB100', key)).status, 200);
    const viaHeader = await api.get('/v1/search?q=AB100', null, { 'x-api-key': key }); assert.equal(viaHeader.status, 200);
  } finally { await api.close(); }
});

test('revoked key and blocked account are refused', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'auth2@alparta-test.invalid', plan: 'pro' });
    const db = api.db(); db.prepare("update keys set status='revoked'").run();
    assert.equal((await api.get('/v1/usage', key)).status, 401);
    db.prepare("update keys set status='active'").run(); db.prepare('update users set blocked=1').run(); db.close();
    const r = await api.get('/v1/usage', key); assert.equal(r.status, 403); assert.equal(r.body.error.code, 'account_blocked');
  } finally { await api.close(); }
});

test('admin endpoints hide behind the token', async () => {
  const api = await startApi();
  try {
    const r = await fetch(api.base + '/admin/stats'); assert.equal(r.status, 404);
  } finally { await api.close(); }
});
