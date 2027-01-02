import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from './helpers/harness.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('article search, part card and crosses', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'search1@alparta-test.invalid', plan: 'pro' });
    const s = await api.get('/v1/search?q=AB-100', key);
    assert.equal(s.status, 200); assert.equal(s.body.data.results[0].brand, 'ACME'); assert.equal(s.body.data.results[0].href, '/v1/parts/ACME/AB-100');
    const part = await api.get('/v1/parts/ACME/AB-100', key);
    assert.equal(part.status, 200); assert.equal(part.body.data.name, 'Oil filter'); assert.equal(part.body.data.oe_numbers.length, 1);
    const cr = await api.get('/v1/parts/ACME/AB-100/crosses?kind=all', key);
    assert.equal(cr.status, 200); assert.equal(cr.body.data.total, 2);
  } finally { await api.close(); }
});

test('validation: short query and VIN-shaped query are rejected', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'search2@alparta-test.invalid', plan: 'pro' });
    assert.equal((await api.get('/v1/search?q=A', key)).body.error.code, 'bad_request');
    const v = await api.get('/v1/search?q=WAUZZZ8K9FA123456', key); assert.equal(v.status, 400); assert.equal(v.body.error.code, 'vin_use_vin_endpoint');
  } finally { await api.close(); }
});

test('responses never leak internal identifiers or prices', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'search3@alparta-test.invalid', plan: 'pro' });
    const part = await api.get('/v1/parts/ACME/AB-100', key);
    assert.doesNotMatch(JSON.stringify(part.body), /part_id|art_id|image|price/i);
    await sleep(50);
    assert.equal((await api.get('/v1/parts/ACME/AB-100/offers', key)).status, 501);
    assert.equal((await api.get('/v1/parts/ACME/AB-100/applicability', key)).status, 501);
  } finally { await api.close(); }
});
