// Harness self-check: the server starts, answers /health and publishes the plan grid.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from './helpers/harness.mjs';

test('server starts with a temporary database', async () => {
  const api = await startApi();
  try {
    const h = await api.get('/health'); assert.equal(h.status, 200); assert.equal(h.body.ok, true);
    const t = await api.get('/v1/tariffs'); assert.equal(t.status, 200);
    assert.ok(t.body.data.plans.some(p => p.id === 'free'));
  } finally { await api.close(); }
});
