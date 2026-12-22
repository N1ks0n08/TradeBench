// Derive backend host dynamically so the app works regardless of where it is served.
// In local Docker (ports mapped to host) this resolves to localhost:8000.
// In any other deployment it automatically picks up the correct hostname.
const _host     = window.location.hostname;
const _wsProto  = window.location.protocol === 'https:' ? 'wss' : 'ws';
const _httpProto = window.location.protocol;
const _api = _host;

export const WS_TICKER = `${_wsProto}://${_api}/ws/ticker/btcusdt`;
export const WS_TRADE  = `${_wsProto}://${_api}/ws/trade/btcusdt`;
export const WS_DEPTH  = `${_wsProto}://${_api}/ws/depth/btcusdt`;

export const MAX_CANDLES   = 200;
export const LADDER_LEVELS = 5;

export const RECONNECT_BASE = 1000;
export const RECONNECT_MAX  = 30000;

export const HISTORY_URL = `${_httpProto}//${_api}/api/history/btcusdt`;

// ── NikDAQ WebSocket Endpoints ────────────────────────────────────────────────
export const WS_NIKDAQ_EXECUTIONS  = `${_wsProto}://${_api}/ws/nikdaq/executions`;
export const WS_NIKDAQ_SYMBOL_BASE = `${_wsProto}://${_api}/ws/nikdaq/`;