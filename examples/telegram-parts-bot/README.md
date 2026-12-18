# Telegram parts bot

Send a part number to the bot and get the part name plus a list of cross-references.

```
pip install httpx
export TELEGRAM_TOKEN=123:abc ALPARTA_API_KEY=ak_live_XXXX
python bot.py
```

Each message costs 2 quota units (one search and one crosses call). The Free plan (50 requests a day) is enough for a demo.
