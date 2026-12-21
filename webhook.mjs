// YooKassa notification endpoint for the billing module.
// A notification is only a hint that something changed: the payload itself is never trusted.

const EVENT_RE = /^(payment|refund)\.[a-z_.]+$/;
const ID_RE = /^[\w-]{8,64}$/;

// Source networks documented by YooKassa for incoming notifications.
const NETS = ['185.71.76.0/27', '185.71.77.0/27', '77.75.153.0/25', '77.75.156.11/32', '77.75.156.35/32', '77.75.154.128/25'];
const V6_PREFIX = /^2a02:5180:/i;

const v4 = ip => {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  return m ? (((+m[1] << 24) >>> 0) + (+m[2] << 16) + (+m[3] << 8) + +m[4]) >>> 0 : null;
};

export function ipAllowed(ip) {
  ip = String(ip || '').trim().replace(/^::ffff:/, '');
  if (V6_PREFIX.test(ip)) return true;
  const n = v4(ip);
  if (n == null) return false;
  return NETS.some(cidr => {
    const [base, bits] = cidr.split('/');
    const mask = Number(bits) === 0 ? 0 : (0xffffffff << (32 - Number(bits))) >>> 0;
    return ((n & mask) >>> 0) === ((v4(base) & mask) >>> 0);
  });
}

// Requests coming through the reverse proxy always carry X-Real-IP. A direct loopback
// connection without that header is an internal forwarder and is trusted.
export function sourceIp(req) {
  return String(req.headers['x-real-ip'] || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}
export function isInternal(req) {
  return /^(127\.0\.0\.1|::1)$/.test(String(req.socket.remoteAddress || '').replace(/^::ffff:/, '')) && !req.headers['x-real-ip'];
}

// Extract and validate the two fields we care about; returns null for malformed bodies.
export function parseNotification(body) {
  const event = String((body && body.event) || '').slice(0, 40);
  const id = String((body && body.object && body.object.id) || '').slice(0, 64);
  if (!EVENT_RE.test(event) || !ID_RE.test(id)) return null;
  return { event, id };
}

// Compare the remote payment with our own record; any mismatch means the notification is not ours.
export function matchesRecord(row, remote) {
  if (!row || !remote) return false;
  const meta = remote.metadata || {};
  if (String(meta.api_payment || '') !== String(row.id)) return false;
  const kop = Math.round(Number(remote.amount && remote.amount.value) * 100);
  return kop === row.amount_kop;
}

// Processed notifications are remembered so that provider retries are harmless.
export function ensureSchema(db) {
  db.exec('create table if not exists processed_events(key text primary key, event text, object_id text, status text, ts integer)');
}
export const eventKey = n => n.event + ':' + n.id;
export function wasProcessed(db, n) {
  return !!db.prepare('select 1 from processed_events where key=?').get(eventKey(n));
}
export function markProcessed(db, n, status, ts) {
  db.prepare('insert or ignore into processed_events(key,event,object_id,status,ts) values(?,?,?,?,?)').run(eventKey(n), n.event, n.id, status || null, ts);
}

// Move a pending payment to its final state and grant what was bought (once).
export function settlePayment(db, row, remote, applyPayment, ts) {
  if (remote.status === 'succeeded' && row.status === 'pending') {
    const r = db.prepare("update payments set status='paid',paid_at=? where id=? and status='pending'").run(ts, row.id);
    if (r.changes) applyPayment(row);
    return 'paid';
  }
  if (remote.status === 'canceled' && row.status === 'pending') {
    db.prepare("update payments set status='canceled' where id=? and status='pending'").run(row.id);
    return 'canceled';
  }
  return row.status;
}

// A refund is recorded for the operator; credited balance is not reversed automatically.
export function recordRefund(db, row, refund, ts) {
  db.prepare("update payments set status='refunded' where id=? and status='paid'").run(row.id);
  db.prepare('insert or ignore into ledger(ts,user_id,kind,amount_kop,vin_credits,ref,note) values(?,?,?,?,?,?,?)')
    .run(ts, row.user_id, 'refund_note', 0, 0, 'refund:' + refund.id, 'Refund recorded for payment ' + row.id + ', manual review required');
}

export function createWebhook(deps) {
  const ipCheck = deps.ipCheck !== false;
  if (deps.db) ensureSchema(deps.db);
  const now = deps.now || Date.now;
  return async function webhook(req, res) {
    if (ipCheck && !isInternal(req) && !ipAllowed(sourceIp(req))) return res.status(403).json({ ok: false, error: 'forbidden_source' });
    const n = parseNotification(req.body);
    if (!n) return res.status(400).json({ ok: false, error: 'bad_notification' });
    try {
      if (deps.db && wasProcessed(deps.db, n)) return res.json({ ok: true, duplicate: true });
      if (n.event.startsWith('payment.')) {
        const row = deps.findPayment(n.id);
        if (!row) return res.json({ ok: true, ignored: 'unknown_payment' });
        // Never credit from the notification body: ask YooKassa for the real status.
        const remote = await deps.getPayment(n.id);
        if (!matchesRecord(row, remote)) return res.status(409).json({ ok: false, error: 'record_mismatch' });
        const state = deps.db && deps.applyPayment ? settlePayment(deps.db, row, remote, deps.applyPayment, now()) : row.status;
        if (deps.db) markProcessed(deps.db, n, remote.status, now());
        return res.json({ ok: true, status: remote.status, state });
      }
      if (n.event === 'refund.succeeded') {
        const refund = await deps.getRefund(n.id);
        const row = refund && deps.findPayment(refund.payment_id);
        if (!row) return res.json({ ok: true, ignored: 'unknown_payment' });
        if (deps.db) { recordRefund(deps.db, row, refund, now()); markProcessed(deps.db, n, 'succeeded', now()); }
        return res.json({ ok: true, status: 'refunded' });
      }
      res.json({ ok: true, ignored: 'unhandled_event' });
    } catch (e) {
      deps.log && deps.log('webhook', n.event, n.id, e.message);
      res.status(500).json({ ok: false });
    }
  };
}
