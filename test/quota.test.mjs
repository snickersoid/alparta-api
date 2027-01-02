import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from './helpers/harness.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('free plan reports its limits in headers and counts units', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'quota1@alparta-test.invalid', plan: 'free' });
    const r = await api.get('/v1/search?q=AB100', key);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-ratelimit-limit'), '50');
    assert.equal(r.headers.get('x-ratelimit-remaining'), '49');
    assert.equal(r.body.meta.units, 1);
  } finally { await api.close(); }
});

test('requests over the per-second limit get 429 with Retry-After', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'quota2@alparta-test.invalid', plan: 'free' });
    assert.equal((await api.get('/v1/search?q=AB100', key)).status, 200);
    const r = await api.get('/v1/search?q=AB100', key);
    assert.equal(r.status, 429); assert.equal(r.body.error.code, 'rate_limited'); assert.equal(r.headers.get('retry-after'), '1');
    await sleep(1100);
    assert.equal((await api.get('/v1/search?q=AB100', key)).status, 200);
  } finally { await api.close(); }
});

test('exhausted quota answers 429 quota_exceeded on the free plan', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'quota3@alparta-test.invalid', plan: 'free' });
    const db = api.db(); db.prepare('update users set used=50').run(); db.close();
    const r = await api.get('/v1/search?q=AB100', key);
    assert.equal(r.status, 429); assert.equal(r.body.error.code, 'quota_exceeded');
  } finally { await api.close(); }
});

test('paid plan bills overage from the balance once the quota is used up', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'quota4@alparta-test.invalid', plan: 'start', balance_rub: 10 });
    const db = api.db(); db.prepare('update users set used=10000').run(); db.close();
    const r = await api.get('/v1/search?q=AB100', key);
    assert.equal(r.status, 200); assert.equal(r.body.meta.cost_rub, 0.25);
  } finally { await api.close(); }
});
