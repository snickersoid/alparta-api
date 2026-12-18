# alparta-api

Paid REST API of [ALPARTA](https://alparta.ru) for auto-parts data: part search, cross references / OE numbers, brands, makes and models, VIN decoding. API keys, plans and metering, a self-service cabinet and card payments (YooKassa) are included.

- Stack: Node.js (ES modules), Express 5, SQLite (better-sqlite3), PostgreSQL (read-only, `pg`), nodemailer, maxmind (GeoIP)
- API reference: [CONTRACT.md](CONTRACT.md); plans and limits: [tariffs.yaml](tariffs.yaml)
- Live service: https://api.alparta.ru/v1 , docs and keys: https://alparta.ru/api/

## Run

```
npm install
cp .env.example .env   # fill in
node server.mjs
npm test               # smoke test against a running instance
```

The server expects a private ALPARTA catalog service and read-only PostgreSQL pools (see `.env.example`); the data itself is not part of this repository. For country detection by IP put your own `dbip-country-lite.mmdb` into `geo/`.

## License

All rights reserved, see [LICENSE](LICENSE).
