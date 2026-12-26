# Payment notifications (YooKassa webhook)

`POST /v1/webhooks/yookassa` receives provider notifications and finalizes payments quickly instead of waiting for the poller.

## Setup

1. In the YooKassa shop settings, add the notification URL `https://<api-host>/v1/webhooks/yookassa` for the events `payment.succeeded`, `payment.canceled` and `refund.succeeded`.
2. If one shop serves several products, point the shop URL at one service and forward the events that belong to the API (payment metadata `product=alparta-api`) to the loopback address of this service; a direct loopback request without `X-Real-IP` is trusted as internal.
3. Optional environment variables: `YK_IP_CHECK=0` disables the source network check (local testing only), `YK_POLL_MS` changes the fallback polling interval (default 20000).

## Security model

- The source address must belong to the networks published by YooKassa.
- The body is never trusted: only the event name and object id are read; the payment is fetched again and its metadata id and amount must match our own record.

## Retries and idempotency

- Any non-2xx answer makes the provider retry; failures are therefore not recorded as processed.
- Processed `event:id` pairs are stored in `processed_events`, a repeated delivery answers `{"ok":true,"duplicate":true}`.
- Crediting is additionally guarded by a unique ledger reference, so double delivery can never credit twice.
- The poller stays enabled as a fallback for lost notifications.

## Refunds

`refund.succeeded` marks the payment as `refunded` and writes a ledger note. Balances are not reversed automatically; an operator reviews the note.

## Tests

`node --test test/webhook.test.mjs test/webhook.e2e.test.mjs`
