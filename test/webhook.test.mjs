// Unit tests for the YooKassa webhook module. Run: node --test test/webhook.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { parseNotification, ipAllowed, matchesRecord, ensureSchema, wasProcessed, markProcessed, settlePayment } from '../webhook.mjs';

function makeDb() {
  const db = new Database(':memory:');
  db.exec('create table payments(id integer primary key, user_id integer, status text, amount_kop integer, paid_at integer, yk_id text)');
  db.exec('create table ledger(id integer primary key, ts integer, user_id integer, kind text, amount_kop integer, vin_credits integer, ref text unique, note text)');
  ensureSchema(db);
  return db;
}

test('parseNotification accepts payment and refund events only', () => {
  assert.deepEqual(parseNotification({ event: 'payment.succeeded', object: { id: '2f1a9c3e-000f-5000-8000-1b2c3d4e5f60' } }), { event: 'payment.succeeded', id: '2f1a9c3e-000f-5000-8000-1b2c3d4e5f60' });
  assert.equal(parseNotification({ event: 'deal.closed', object: { id: '2f1a9c3e-000f' } }), null);
  assert.equal(parseNotification({ event: 'payment.succeeded', object: { id: 'x' } }), null);
  assert.equal(parseNotification(null), null);
});

test('ipAllowed matches documented networks only', () => {
  assert.equal(ipAllowed('185.71.76.10'), true);
  assert.equal(ipAllowed('::ffff:77.75.156.11'), true);
  assert.equal(ipAllowed('2a02:5180:0:1::1'), true);
  assert.equal(ipAllowed('8.8.8.8'), false);
  assert.equal(ipAllowed(''), false);
});

test('matchesRecord checks metadata id and amount', () => {
  const row = { id: 7, amount_kop: 199000 };
  assert.equal(matchesRecord(row, { metadata: { api_payment: '7' }, amount: { value: '1990.00' } }), true);
  assert.equal(matchesRecord(row, { metadata: { api_payment: '8' }, amount: { value: '1990.00' } }), false);
  assert.equal(matchesRecord(row, { metadata: { api_payment: '7' }, amount: { value: '1.00' } }), false);
});

test('processed events are remembered (idempotency)', () => {
  const db = makeDb(); const n = { event: 'payment.succeeded', id: 'abc-12345678' };
  assert.equal(wasProcessed(db, n), false);
  markProcessed(db, n, 'succeeded', 1); markProcessed(db, n, 'succeeded', 2);
  assert.equal(wasProcessed(db, n), true);
  assert.equal(db.prepare('select count(*) c from processed_events').get().c, 1);
});

test('settlePayment maps remote status to local state and grants once', () => {
  const db = makeDb(); db.prepare("insert into payments(id,user_id,status,amount_kop) values(1,1,'pending',100),(2,1,'pending',100)").run();
  let granted = 0; const apply = () => { granted++; };
  const row = id => db.prepare('select * from payments where id=?').get(id);
  assert.equal(settlePayment(db, row(1), { status: 'succeeded' }, apply, 5), 'paid');
  assert.equal(settlePayment(db, row(1), { status: 'succeeded' }, apply, 6), 'paid');
  assert.equal(granted, 1);
  assert.equal(settlePayment(db, row(2), { status: 'canceled' }, apply, 5), 'canceled');
  assert.equal(settlePayment(db, row(2), { status: 'succeeded' }, apply, 5), 'canceled');
  assert.equal(granted, 1);
});
