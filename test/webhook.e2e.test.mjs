// Replays recorded notification fixtures against a real HTTP server with a fake provider.
// Run: node --test test/webhook.e2e.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import express from 'express';
import Database from 'better-sqlite3';
import { createWebhook } from '../webhook.mjs';

const fx = n => JSON.parse(fs.readFileSync(new URL('./fixtures/yookassa/' + n, import.meta.url), 'utf8'));
const PAY_ID = '2f1a9c3e-000f-5000-8000-1b2c3d4e5f60';

async function setup() {
  const db = new Database(':memory:');
  db.exec('create table payments(id integer primary key, user_id integer, status text, amount_kop integer, paid_at integer, yk_id text)');
  db.exec('create table ledger(id integer primary key, ts integer, user_id integer, kind text, amount_kop integer, vin_credits integer, ref text unique, note text)');
  db.prepare("insert into payments(id,user_id,status,amount_kop,yk_id) values(1,1,'pending',199000,?),(2,1,'pending',50000,?)").run(PAY_ID, '2f1a9c3e-000f-5000-8000-1b2c3d4e5f61');
  const granted = [];
  const remote = {
    [PAY_ID]: { status: 'succeeded', amount: { value: '1990.00' }, metadata: { api_payment: '1' } },
    '2f1a9c3e-000f-5000-8000-1b2c3d4e5f61': { status: 'canceled', amount: { value: '500.00' }, metadata: { api_payment: '2' } },
  };
  const app = express(); app.use(express.json());
  app.post('/hook', createWebhook({
    db, now: () => 1000, ipCheck: false,
    applyPayment: row => granted.push(row.id),
    findPayment: id => db.prepare('select * from payments where yk_id=?').get(id),
    getPayment: async id => remote[id],
    getRefund: async id => ({ id, payment_id: PAY_ID }),
  }));
  const srv = http.createServer(app); await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const post = async body => { const r = await fetch('http://127.0.0.1:' + srv.address().port + '/hook', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  return { db, granted, post, close: () => srv.close() };
}

test('succeeded notification credits once, replay is a duplicate', async () => {
  const t = await setup();
  const a = await t.post(fx('payment-succeeded.json')); assert.equal(a.status, 200); assert.equal(a.body.state, 'paid');
  const b = await t.post(fx('payment-succeeded.json')); assert.equal(b.body.duplicate, true);
  assert.deepEqual(t.granted, [1]); t.close();
});

test('canceled notification closes the pending payment without granting', async () => {
  const t = await setup();
  const r = await t.post(fx('payment-canceled.json')); assert.equal(r.body.state, 'canceled');
  assert.equal(t.db.prepare('select status from payments where id=2').get().status, 'canceled');
  assert.deepEqual(t.granted, []); t.close();
});

test('refund notification marks a paid payment as refunded', async () => {
  const t = await setup();
  await t.post(fx('payment-succeeded.json'));
  const r = await t.post(fx('refund-succeeded.json')); assert.equal(r.body.status, 'refunded');
  assert.equal(t.db.prepare('select status from payments where id=1').get().status, 'refunded'); t.close();
});

test('malformed and unknown notifications are rejected or ignored', async () => {
  const t = await setup();
  assert.equal((await t.post({ event: 'x' })).status, 400);
  const u = await t.post({ event: 'payment.succeeded', object: { id: 'unknown-payment-id' } }); assert.equal(u.body.ignored, 'unknown_payment'); t.close();
});
