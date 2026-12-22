from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
import asyncio
import redis
from redis import asyncio as aioredis  # Native async client wrapper for Python 3.12+
import httpx
import time
import os
import json  # Added for OUCH payload stringification

app = FastAPI(title="TradeBench API")

# Expanded origins to maintain clean CORS handshakes across dev domains
origins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "localhost:5173",
    "127.0.0.1:5173"
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── Sync Redis client (Binance polling pipelines) ─────────────────────────────
try:
    r = redis.Redis(host='cache', port=6379, decode_responses=True)
    r.ping()
except redis.exceptions.ConnectionError:
    r = redis.Redis(host='localhost', port=6379, decode_responses=True)

# ── Async Redis URL (NikDAQ pub/sub pipelines) ────────────────────────────────
REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379")


@app.get("/")
def read_root():
    return {"status": "TradeBench Backend Online"}


# ─────────────────────────────────────────────────────────────────────────────
# BINANCE PIPELINES
# ─────────────────────────────────────────────────────────────────────────────

# --- HISTORICAL BOOTSTRAP ENDPOINT ---
@app.get("/api/history/btcusdt")
async def get_historical_klines():
    """
    Fetches the last 100 historical 1-minute candlestick bars (klines)
    directly from Binance.US REST API to bootstrap the frontend chart timeline.
    """
    url = "https://api.binance.us/api/v3/klines"
    params = {
        "symbol": "BTCUSDT",
        "interval": "1m",
        "limit": 100
    }

    try:
        async with httpx.AsyncClient() as client:
            response = await client.get(url, params=params)
            if response.status_code != 200:
                print(f"Binance API returned error status: {response.status_code}")
                return []

            raw_klines = response.json()
            formatted_history = []

            for k in raw_klines:
                formatted_history.append({
                    "time":   int(k[0] / 1000),
                    "open":   float(k[1]),
                    "high":   float(k[2]),
                    "low":    float(k[3]),
                    "close":  float(k[4]),
                    "volume": float(k[5]),
                })
            return formatted_history

    except Exception as e:
        print(f"Error executing historical kline fetch: {e}")
        return []


# --- PIPELINE 1: BOOK TICKER (BEST BID / BEST ASK) ---
@app.websocket("/ws/ticker/btcusdt")
async def websocket_ticker(websocket: WebSocket):
    await websocket.accept()
    print("Frontend client connected to BookTicker pipeline.")
    try:
        last_bid, last_ask = None, None
        while True:
            ticker_data = r.hgetall("ticker:btcusdt")
            if ticker_data:
                current_bid = ticker_data.get("bid")
                current_ask = ticker_data.get("ask")

                if current_bid != last_bid or current_ask != last_ask:
                    await websocket.send_json({"b": current_bid, "a": current_ask})
                    last_bid, last_ask = current_bid, current_ask
            await asyncio.sleep(0.02)
    except WebSocketDisconnect:
        print("Frontend client disconnected from BookTicker pipeline.")


# --- PIPELINE 2: RAW TRADES (FOR CANDLESTICK AGGREGATION) ---
@app.websocket("/ws/trade/btcusdt")
async def websocket_trades(websocket: WebSocket):
    await websocket.accept()
    try:
        last_trade_time = None
        while True:
            trade_data = r.hgetall("ticker:btcusdt:trade")
            if trade_data:
                current_time = trade_data.get("trade_time")
                event_time   = trade_data.get("event_time")

                # Don't send stale data from a previous session
                if event_time and (time.time() * 1000 - float(event_time)) > 5000:
                    await asyncio.sleep(0.02)
                    continue

                if current_time != last_trade_time:
                    await websocket.send_json({
                        "p": trade_data.get("price"),
                        "T": current_time,
                        "q": trade_data.get("qty"),
                        "E": trade_data.get("event_time"),
                    })
                    last_trade_time = current_time
            await asyncio.sleep(0.02)
    except WebSocketDisconnect:
        print("Frontend client disconnected from Raw Trade pipeline.")


# --- PIPELINE 3: ORDER BOOK DEPTH ---
@app.websocket("/ws/depth/btcusdt")
async def websocket_depth(websocket: WebSocket):
    await websocket.accept()
    print("Frontend client connected to Depth pipeline.")
    try:
        last_update = None
        while True:
            raw = r.get("depth:btcusdt")
            if raw and raw != last_update:
                await websocket.send_text(raw)
                last_update = raw
            await asyncio.sleep(0.1)
    except WebSocketDisconnect:
        print("Frontend client disconnected from Depth pipeline.")


# ─────────────────────────────────────────────────────────────────────────────
# NIKDAQ OUCH INBOUND PIPELINE
# ─────────────────────────────────────────────────────────────────────────────

@app.post("/api/nikdaq/order")
async def place_order(order_payload: dict):
    """
    Receives an order from the React frontend, normalizes it, and pushes it 
    to a Redis List data structure for the C++ mediator to pop via BRPOP.
    """
    redis_client = aioredis.from_url(REDIS_URL, decode_responses=True, socket_timeout=None)
    
    try:
        # Fallbacks to ensure multiplexing tokens are present
        user_id = order_payload.get("user_id", "UNKNOWN_USER")
        tab_id = order_payload.get("tab_id", "UNKNOWN_TAB")
        client_order_id = order_payload.get("client_order_id", f"REQ-{int(time.time() * 1000)}")
        
        # Structure payload to map easily to the mediator's expectations
        normalized_order = {
            "user_id": user_id,
            "tab_id": tab_id,
            "client_order_id": client_order_id,
            "symbol": order_payload.get("symbol", "").upper(),
            "side": order_payload.get("side", "").upper(),  # "B" or "S"
            "qty": int(order_payload.get("qty", 0)),
            "price": int(order_payload.get("price", 0))     # Handled as fixed-point int (e.g. cents)
        }
        
        # LPUSH onto a durable queue instead of a volatile Pub/Sub channel
        await redis_client.lpush("OUCH:INBOUND_ORDERS", json.dumps(normalized_order))
        
        return {
            "status": "ORDER_QUEUED",
            "client_order_id": client_order_id,
            "message": "Order successfully buffered in message queue."
        }
        
    except Exception as e:
        print(f"Error handling order entry: {e}")
        return {"status": "ERROR", "message": str(e)}
        
    finally:
        await redis_client.aclose()


@app.post("/api/nikdaq/cancel")
async def cancel_order(payload: dict):
    """
    Pushes a Cancel Order request onto the OUCH inbound queue.
    OUCHAdapter reads msg_type='X' and emits a binary Cancel Order packet.
    qty=0 cancels the entire remaining quantity.
    """
    redis_client = aioredis.from_url(REDIS_URL, decode_responses=True, socket_timeout=None)
    try:
        cancel_msg = {
            "msg_type": "X",
            "tab_id":   payload.get("tab_id", "UNKNOWN_TAB"),
            "user_ref": int(payload.get("user_ref", 0)),
            "qty":      int(payload.get("qty", 0)),    # 0 = cancel all remaining
        }
        await redis_client.lpush("OUCH:INBOUND_ORDERS", json.dumps(cancel_msg))
        return {"status": "ORDER_QUEUED", "message": "Cancel request queued."}
    except Exception as e:
        print(f"Error queuing cancel: {e}")
        return {"status": "ERROR", "message": str(e)}
    finally:
        await redis_client.aclose()


@app.post("/api/nikdaq/replace")
async def replace_order(payload: dict):
    """
    Pushes a Replace Order request onto the OUCH inbound queue.
    OUCHAdapter reads msg_type='U', assigns a new user_ref, and emits a
    binary Replace Order packet.
    """
    redis_client = aioredis.from_url(REDIS_URL, decode_responses=True, socket_timeout=None)
    try:
        replace_msg = {
            "msg_type":        "U",
            "tab_id":          payload.get("tab_id", "UNKNOWN_TAB"),
            "orig_user_ref":   int(payload.get("orig_user_ref", 0)),
            "qty":             int(payload.get("qty", 0)),
            "price":           int(payload.get("price", 0)),   # fixed-point *10000
            "client_order_id": payload.get("client_order_id", f"REPL-{int(time.time()*1000)}"),
        }
        await redis_client.lpush("OUCH:INBOUND_ORDERS", json.dumps(replace_msg))
        return {"status": "ORDER_QUEUED", "message": "Replace request queued."}
    except Exception as e:
        print(f"Error queuing replace: {e}")
        return {"status": "ERROR", "message": str(e)}
    finally:
        await redis_client.aclose()


# ─────────────────────────────────────────────────────────────────────────────
# NIKDAQ ITCH PIPELINES
# ─────────────────────────────────────────────────────────────────────────────

# --- PIPELINE 4: NIKDAQ EXECUTIONS (E / X / D / U messages) ---
@app.websocket("/ws/nikdaq/executions")
async def websocket_nikdaq_executions(websocket: WebSocket):
    await websocket.accept()
    print("Frontend client connected to NikDAQ executions pipeline.")

    redis_client = aioredis.from_url(REDIS_URL, decode_responses=True, socket_timeout=None)
    pubsub = redis_client.pubsub()
    await pubsub.subscribe("ITCH:EXECUTIONS")

    try:
        async for message in pubsub.listen():
            if message["type"] == "message":
                print(f"[REDIS -> EXECUTIONS] Forwarding: {message['data']}")
                await websocket.send_text(message["data"])
    except WebSocketDisconnect:
        print("Frontend client disconnected from NikDAQ executions pipeline.")
    finally:
        await pubsub.unsubscribe("ITCH:EXECUTIONS")
        await redis_client.aclose()


# --- PIPELINE 5: NIKDAQ SESSION (S / R messages — system events + stock directory) ---
@app.websocket("/ws/nikdaq/session")
async def websocket_nikdaq_session(websocket: WebSocket):
    await websocket.accept()
    print("Frontend client connected to NikDAQ session pipeline.")

    redis_client = aioredis.from_url(REDIS_URL, decode_responses=True, socket_timeout=None)
    pubsub = redis_client.pubsub()
    await pubsub.subscribe("ITCH:SESSION")

    try:
        async for message in pubsub.listen():
            if message["type"] == "message":
                print(f"[REDIS -> SESSION] Forwarding: {message['data']}")
                await websocket.send_text(message["data"])
    except WebSocketDisconnect:
        print("Frontend client disconnected from NikDAQ session pipeline.")
    finally:
        await pubsub.unsubscribe("ITCH:SESSION")
        await redis_client.aclose()


# --- PIPELINE 6: NIKDAQ PER-SYMBOL MARKET DATA (A / P messages) ---
# Must be last — {symbol} is a wildcard that would match "executions"/"session" too.
@app.websocket("/ws/nikdaq/{symbol}")
async def websocket_nikdaq_symbol(websocket: WebSocket, symbol: str):
    symbol = symbol.upper()
    await websocket.accept()
    print(f"Frontend client connected to NikDAQ ITCH pipeline for {symbol}.")

    redis_client = aioredis.from_url(REDIS_URL, decode_responses=True, socket_timeout=None)
    pubsub = redis_client.pubsub()
    await pubsub.subscribe(f"ITCH:{symbol}")

    try:
        async for message in pubsub.listen():
            if message["type"] == "message":
                print(f"[REDIS -> ITCH:{symbol}] Forwarding: {message['data']}")
                await websocket.send_text(message["data"])
    except WebSocketDisconnect:
        print(f"Frontend client disconnected from NikDAQ ITCH pipeline for {symbol}.")
    finally:
        await pubsub.unsubscribe(f"ITCH:{symbol}")
        await redis_client.aclose()