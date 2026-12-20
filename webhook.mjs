// YooKassa notification endpoint for the billing module.
// A notification is only a hint that something changed: the payload itself is never trusted.

const EVENT_RE = /^(payment|refund)\.[a-z_.]+$/;
const ID_RE = /^[\w-]{8,64}$/;

// Extract and validate the two fields we care about; returns null for malformed bodies.
export function parseNotification(body) {
  const event = String((body && body.event) || '').slice(0, 40);
  const id = String((body && body.object && body.object.id) || '').slice(0, 64);
  if (!EVENT_RE.test(event) || !ID_RE.test(id)) return null;
  return { event, id };
}

export function createWebhook(deps) {
  return async function webhook(req, res) {
    const n = parseNotification(req.body);
    if (!n) return res.status(400).json({ ok: false, error: 'bad_notification' });
    res.json({ ok: true });
  };
}
