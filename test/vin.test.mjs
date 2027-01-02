import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from './helpers/harness.mjs';

const VIN = 'WAUZZZ8K9FA123456';

test('VIN decoding is paid: no funds means 402', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'vin1@alparta-test.invalid', plan: 'free' });
    const r = await api.get('/v1/vin/' + VIN, key);
    assert.equal(r.status, 402); assert.equal(r.body.error.code, 'payment_required'); assert.equal(r.body.error.price_rub, 15);
  } finally { await api.close(); }
});

test('VIN credits are consumed before the balance', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'vin2@alparta-test.invalid', plan: 'free', vin_credits: 2, balance_rub: 100 });
    const r = await api.get('/v1/vin/' + VIN, key);
    assert.equal(r.status, 200); assert.equal(r.body.data.decoded.make, 'AUDI');
    assert.equal(r.headers.get('x-vin-credits'), '1'); assert.equal(r.headers.get('x-balance-rub'), '100.00');
  } finally { await api.close(); }
});

test('balance pays for VIN when no credits are left; bad VIN is rejected', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'vin3@alparta-test.invalid', plan: 'free', balance_rub: 100 });
    const r = await api.get('/v1/vin/' + VIN, key);
    assert.equal(r.status, 200); assert.equal(r.headers.get('x-request-cost-rub'), '15.00'); assert.equal(r.headers.get('x-balance-rub'), '85.00');
    await new Promise(x => setTimeout(x, 1100));
    assert.equal((await api.get('/v1/vin/NOT_A_VIN', key)).body.error.code, 'bad_vin');
  } finally { await api.close(); }
});
