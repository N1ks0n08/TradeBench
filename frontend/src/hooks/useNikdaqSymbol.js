import { useState, useCallback } from 'react';
import { useReconnectingWS } from './useReconnectingWS';
import { WS_NIKDAQ_SYMBOL_BASE } from '../constants';

export function useNikdaqSymbol(symbol = 'AAPL') {
  const [logs, setLogs] = useState([]);

  const onMessage = useCallback((data) => {
    setLogs((prev) => [data, ...prev].slice(0, 50));
  }, []);

  // Concatenate target endpoint dynamically based on selected asset path
  const url = `${WS_NIKDAQ_SYMBOL_BASE}${symbol.toUpperCase()}`;
  const status = useReconnectingWS(url, onMessage);

  return { symbolLogs: logs, symbolStatus: status };
}