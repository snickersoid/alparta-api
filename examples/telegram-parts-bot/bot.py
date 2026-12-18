"""Telegram bot: send a part number, get brand/name and cross-references (analogs).

Run:  pip install httpx
      export TELEGRAM_TOKEN=...   ALPARTA_API_KEY=ak_live_...
      python bot.py
Uses long polling, no webhook or framework needed.
"""
import os
import time

import httpx

TG = f"https://api.telegram.org/bot{os.environ['TELEGRAM_TOKEN']}"
API = "https://api.alparta.com/v1"
HEADERS = {"Authorization": f"Bearer {os.environ['ALPARTA_API_KEY']}"}


def api(path: str, **params):
    r = httpx.get(f"{API}{path}", params=params, headers=HEADERS, timeout=20)
    body = r.json()
    if not body.get("ok"):
        raise RuntimeError(body.get("error", {}).get("message", f"HTTP {r.status_code}"))
    return body["data"]


def answer(query: str) -> str:
    found = api("/search", q=query, limit=5)
    results = found.get("results", [])
    if not results:
        return "Nothing found. Send an article number, for example 0986452044."
    top = results[0]
    lines = [f"{top['brand']} {top['number']}: {top.get('name') or 'part'}"]
    crosses = api(top["href"].removeprefix("/v1") + "/crosses", kind="all", limit=10)  # href is already URL-encoded
    items = crosses.get("crosses", [])
    if items:
        lines.append(f"Analogs ({crosses.get('total', len(items))} total, first {len(items)}):")
        lines += [f"- {c['brand']} {c['number']}" for c in items]
    return "\n".join(lines)


def main():
    offset = 0
    while True:
        updates = httpx.get(f"{TG}/getUpdates", params={"offset": offset, "timeout": 30}, timeout=40).json()
        for u in updates.get("result", []):
            offset = u["update_id"] + 1
            msg = u.get("message") or {}
            text = (msg.get("text") or "").strip()
            if not text:
                continue
            try:
                reply = "Send me a part number." if text.startswith("/start") else answer(text)
            except Exception as e:  # keep the bot alive on API errors
                reply = f"Error: {e}"
            httpx.post(f"{TG}/sendMessage", json={"chat_id": msg["chat"]["id"], "text": reply})
        time.sleep(0.2)


if __name__ == "__main__":
    main()
