# Examples

All examples use the public REST API (`https://api.alparta.com/v1`). Get a free key at https://app.alparta.com/cabinet and export it:

```
export ALPARTA_API_KEY=ak_live_XXXX
```

| Example | What it shows |
|---|---|
| [python-notebook](python-notebook/alparta_quickstart.ipynb) | search a part, list crosses, decode a VIN, build a small pandas table |
| [telegram-parts-bot](telegram-parts-bot/) | a Telegram bot that answers a part number with analogs (about 100 lines, only `httpx`) |
| [woocommerce-analogs](woocommerce-analogs/) | a WooCommerce plugin that shows analogs on the product page by SKU, with caching |

Part-to-vehicle fitment (`/v1/parts/{brand}/{number}/applicability`, `/v1/vehicles/{id}/parts`) is available in the API and is not used in these examples.
