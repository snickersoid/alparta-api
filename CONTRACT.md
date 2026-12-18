# ALPARTA Data API: contract v1

Public REST API for auto-parts data: part number search, cross-references and OE numbers, brands, vehicle makes and models, VIN decoding.

## Basics

- REST + JSON: `https://api.alparta.ru/v1`. OpenAPI 3.1: `/openapi.json`. Documentation: `/docs`. Cabinet (keys, billing): `/cabinet`.
- Authentication: `Authorization: Bearer $API_KEY` (the `X-API-Key` header is also accepted). One key works for both REST and the MCP server; the quota is shared per account.
- Success: `{"ok":true,"data":{...},"meta":{"source":"ALPARTA","units":1,"cost_rub":0,"ms":40}}`.
  Error: `{"ok":false,"error":{"code","message",...}}`.
- Response headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Plan`, `X-RateLimit-Rps`, `Retry-After` (on 429), `X-Balance-Rub`, `X-VIN-Credits`, `X-Request-Cost-Rub` (VIN).
- Status codes: 400 bad request, 401 missing/invalid key, 402 insufficient funds for a VIN request, 403 forbidden, 404 not found, 429 rate limit or quota exceeded, 501 endpoint disabled, 502 upstream unavailable.
- The data source is always reported as "ALPARTA". Responses contain no internal identifiers, photos/PDFs, supplier prices or personal data.

## Endpoints (GET)

| Path | Quota units | Notes |
|---|---|---|
| `/v1/search?q=&brand=&limit=` | 1 | search by part number |
| `/v1/parts/{brand}/{number}` | 1 | part card: name, category, OE numbers, counters |
| `/v1/parts/{brand}/{number}/crosses?kind=oe/iam/all` | 1 | cross-references and OE numbers |
| `/v1/parts/{brand}/{number}/applicability` | 1 | currently disabled (501) |
| `/v1/parts/{brand}/{number}/offers` | 3 | currently disabled (501) |
| `/v1/brands?q=&limit=&offset=` | 1 | brands and families |
| `/v1/vehicles?type=PC/CV/MC/ENG/AXLE` | 1 | vehicle makes |
| `/v1/vehicles/{make}/models` | 1 | models (names and years) |
| `/v1/catalogs` | 1 | data coverage by brand and market |
| `/v1/vin/{vin}` | outside quota | PAID: VIN credit (pack) or balance; price depends on the plan |
| `/v1/usage` | 0 | remaining quota, balance, last 30 days |
| `/v1/tariffs` | 0 | public plan grid, no key required |

## Plans and metering

Prices and limits live in `tariffs.yaml` (the single source of truth). Free plans are counted per UTC day, paid plans per 30-day period from the payment date. Over the quota, paid plans are charged from the balance at the overage price, otherwise the API answers 429. VIN requests consume VIN credits first, then the balance, otherwise 402.
Every request is metered in the `usage` table (key, endpoint, time, status, units, cost, latency); money movements are stored in `ledger`.

## Cabinet (`/v1/account`, cookie `aps` or `Authorization: Session <token>`)

- `POST /auth/request {email}`: sends a login code by e-mail (10 minutes, 5 attempts, 4 codes per hour).
- `POST /auth/verify {email,code,country?}`: creates a session; on first registration returns `first_key` once.
- `GET /me`, `POST /keys`, `DELETE /keys/{id}`, `POST /pay {kind: plan|vin_pack|topup,...}`, `GET /pay/{id}`, `GET /geo`.
- Payments are processed by YooKassa (RUB). Crediting is idempotent (`ledger.ref = pay:<id>`).

## Administration

Admin routes (`/admin/issue`, `/admin/reload`, `/admin/stats`) are bound to localhost, require the `x-admin-token` header (`ADMIN_TOKEN`) and must not be exposed by the reverse proxy.

## Backend load

Data is served through an internal catalog service (responses cached for 10-60 minutes) and two read-only PostgreSQL pools (`default_transaction_read_only=on`, `statement_timeout` 5 s, max 3 connections). Reference lists (brands, catalogs) are cached for an hour. The gateway writes only to its own SQLite file (`data/api.db`: cabinet, keys, metering).

## MCP

The MCP server (`alparta-mcp`, https://mcp.alparta.ru/mcp, Streamable HTTP, same Bearer key and quota) calls this REST API with the header `X-Alparta-Client: mcp`. MCP access requires a plan with `mcp: true` in `tariffs.yaml`; otherwise the API answers 403 `mcp_requires_pro`. One tool call equals one quota unit; VIN stays outside the quota.
Tools: `search_parts`, `get_part`, `get_crosses`, `list_brands`, `list_vehicles`, `list_models`, `get_catalogs`, `decode_vin` (paid), `get_usage`.
