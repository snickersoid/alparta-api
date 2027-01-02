import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from './helpers/harness.mjs';

test('activating a paid plan raises the quota and keeps the account', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'bill1@alparta-test.invalid', plan: 'free' });
    const before = await api.get('/v1/usage', key);
    assert.equal(before.body.data.plan, 'free'); assert.equal(before.body.data.quota, 50);
    await api.admin({ email: 'bill1@alparta-test.invalid', plan: 'pro', days: 30, new_key: false });
    const after = await api.get('/v1/usage', key);
    assert.equal(after.body.data.plan, 'pro'); assert.equal(after.body.data.quota, 100000); assert.ok(after.body.data.plan_until);
  } finally { await api.close(); }
});

test('balance credits are written to the ledger and exposed in headers', async () => {
  const api = await startApi();
  try {
    const { key } = await api.admin({ email: 'bill2@alparta-test.invalid', plan: 'pro', balance_rub: 250, note: 'test credit' });
    const r = await api.get('/v1/search?q=AB100', key);
    assert.equal(r.headers.get('x-balance-rub'), '250.00');
    const db = api.db(); const row = db.prepare("select kind, amount_kop from ledger where note='test credit'").get(); db.close();
    assert.deepEqual({ ...row }, { kind: 'manual', amount_kop: 25000 });
  } finally { await api.close(); }
});

test('ledger references are unique, so a replayed credit cannot apply twice', async () => {
  const api = await startApi();
  try {
    await api.admin({ email: 'bill3@alparta-test.invalid', plan: 'free' });
    const db = api.db();
    db.prepare("insert into ledger(ts,user_id,kind,amount_kop,vin_credits,ref) values(1,1,'topup',100,0,'pay:1')").run();
    assert.throws(() => db.prepare("insert into ledger(ts,user_id,kind,amount_kop,vin_credits,ref) values(2,1,'topup',100,0,'pay:1')").run(), /UNIQUE/);
    db.close();
  } finally { await api.close(); }
});
