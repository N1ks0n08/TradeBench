import asyncio
import json
import logging
import os
from urllib.parse import urlparse
import websockets
import redis

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")

_redis_url = os.getenv("REDIS_URL", "redis://localhost:6379")
_parsed    = urlparse(_redis_url)
r = redis.Redis(host=_parsed.hostname, port=_parsed.port or 6379, decode_responses=True)

# --- ENGINE 1: PARALLEL BOOK TICKER PIPELINE ---
async def track_book_ticker():
    # Direct endpoint skips the subscription payload wrapping completely
    url = "wss://stream.binance.us:9443/ws/btcusdt@bookTicker"
    logging.info("Starting isolated BookTicker stream pipeline...")
    
    while True:
        try:
            async with websockets.connect(url) as ws:
                logging.info("BookTicker Pipe Connected.")
                while True:
                    raw_data = await ws.recv()
                    data = json.loads(raw_data)
                    
                    bid = data.get("b")
                    ask = data.get("a")
                    
                    if bid and ask:
                        r.hset("ticker:btcusdt", mapping={
                            "bid": bid,
                            "ask": ask
                        })
                    await asyncio.sleep(0.001)
        except Exception as e:
            logging.error(f"BookTicker connection error: {e}. Reconnecting...")
            await asyncio.sleep(3)

# --- ENGINE 2: PARALLEL RAW TRADE AGGREGATOR PIPELINE ---
async def track_raw_trades():
    # Direct endpoint for flat trade execution payloads
    url = "wss://stream.binance.us:9443/ws/btcusdt@trade"
    logging.info("Starting isolated Raw Trade stream pipeline...")
    
    while True:
        try:
            async with websockets.connect(url) as ws:
                logging.info("Raw Trade Pipe Connected.")
                while True:
                    raw_data = await ws.recv()
                    data = json.loads(raw_data)
                    
                    if data.get("e") == "trade":
                        price = data.get("p")
                        trade_time = data.get("T")
                        if price and trade_time:
                            r.hset("ticker:btcusdt:trade", mapping={
                                "price":      price,
                                "trade_time": str(trade_time),
                                "qty":        data.get("q", "0"),       # ← add this
                                "event_time": str(data.get("E", trade_time))  # ← and this
                            })
                    await asyncio.sleep(0.001)
        except Exception as e:
            logging.error(f"Trade stream connection error: {e}. Reconnecting...")
            await asyncio.sleep(3)

# --- ENGINE 3: PARALLEL PARTIAL DEPTH PIPELINE ---
async def track_depth():
    url = "wss://stream.binance.us:9443/ws/btcusdt@depth10@100ms"
    logging.info("Starting isolated Depth stream pipeline...")
    
    while True:
        try:
            async with websockets.connect(url) as ws:
                logging.info("Depth Pipe Connected.")
                while True:
                    raw_data = await ws.recv()
                    data = json.loads(raw_data)
                    
                    bids = data.get("bids", [])
                    asks = data.get("asks", [])
                    
                    if bids or asks:
                        r.set("depth:btcusdt", json.dumps({
                            "bids": bids,
                            "asks": asks
                        }))
                    await asyncio.sleep(0.001)
        except Exception as e:
            logging.error(f"Depth stream connection error: {e}. Reconnecting...")
            await asyncio.sleep(3)

# --- RUN BOTH ENGINES CONCURRENTLY ---
async def main():
    await asyncio.gather(
        track_book_ticker(),
        track_raw_trades(),
        track_depth()
    )

if __name__ == "__main__":
    asyncio.run(main())