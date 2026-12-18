<p align="center"><img src="docs/assets/logo.png" width="96" alt="ALPARTA"></p>

# alparta-api

[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)
[![OpenAPI](https://img.shields.io/badge/OpenAPI-3.1-6ba539)](https://api.alparta.com/openapi.json)
[![MCP](https://img.shields.io/badge/MCP-server-19a7ff)](https://github.com/snickersoid/alparta-mcp)
[![Node](https://img.shields.io/badge/node-%E2%89%A518-339933)](package.json)
[![Free tier](https://img.shields.io/badge/free%20tier-50%20req%2Fday-brightgreen)](https://alparta.com/api)

REST API of [ALPARTA](https://alparta.com) for auto-parts data: part search, OEM and aftermarket cross-references, part-to-vehicle fitment, brands, makes and models, VIN decoding. API keys, plans and metering, a self-service cabinet and payments are included. Source of all data: ALPARTA.

![ALPARTA demo](docs/assets/demo.gif)

## Quickstart (one minute)

1. Get a free key (50 requests a day): https://app.alparta.com/cabinet
2. Call the API:

```bash
export API_KEY=ak_live_XXXX
curl -H "Authorization: Bearer $API_KEY" "https://api.alparta.com/v1/search?q=0986452044"
curl -H "Authorization: Bearer $API_KEY" "https://api.alparta.com/v1/parts/BOSCH/0986452044/crosses?kind=all&limit=10"
# which vehicles the part fits (ALPARTA fitment database, with confidence 0..1)
curl -H "Authorization: Bearer $API_KEY" "https://api.alparta.com/v1/parts/BOSCH/0986452044/applicability?limit=3"
# find a vehicle, then list parts that fit it
curl -H "Authorization: Bearer $API_KEY" "https://api.alparta.com/v1/vehicles/search?make=toyota&model=corolla&year=2005&limit=3"
curl -H "Authorization: Bearer $API_KEY" "https://api.alparta.com/v1/vehicles/313638/parts?limit=5&lang=en"
```

```python
import httpx
r = httpx.get("https://api.alparta.com/v1/search", params={"q": "0986452044"},
              headers={"Authorization": "Bearer ak_live_XXXX"})
print(r.json()["data"]["results"][0])
```

Using an AI agent? Use the [ALPARTA MCP server](https://github.com/snickersoid/alparta-mcp) with the same key.
Fitment: `/v1/parts/{brand}/{number}/applicability`, `/v1/vehicles/search`, `/v1/vehicles/{id}`, `/v1/vehicles/{id}/parts` (ALPARTA vehicle ids, confidence score, no raw source data).

## Links

[alparta.com](https://alparta.com) | [API docs](https://api.alparta.com/docs) | [OpenAPI](https://api.alparta.com/openapi.json) | [MCP server](https://github.com/snickersoid/alparta-mcp) | [Examples](examples/)

## Examples

[Python notebook](examples/python-notebook/alparta_quickstart.ipynb), [Telegram parts bot](examples/telegram-parts-bot/), [WooCommerce analogs plugin](examples/woocommerce-analogs/).

- Stack: Node.js (ES modules), Express 5, SQLite (better-sqlite3), PostgreSQL (read-only, `pg`), nodemailer, maxmind (GeoIP)
- API reference: [CONTRACT.md](CONTRACT.md); plans and limits: [tariffs.yaml](tariffs.yaml)
- Live service: https://api.alparta.com/v1 , docs and keys: https://app.alparta.com/cabinet

## Run

```
npm install
cp .env.example .env   # fill in
node server.mjs
npm test               # smoke test against a running instance
```

The server expects a private ALPARTA catalog service and read-only PostgreSQL pools (see `.env.example`); the data itself is not part of this repository. For country detection by IP put your own `dbip-country-lite.mmdb` into `geo/`.

## License

Apache License 2.0 - see [LICENSE](LICENSE).
