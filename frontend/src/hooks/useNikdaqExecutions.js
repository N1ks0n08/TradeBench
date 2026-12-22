import { useState, useCallback } from 'react';
import { useReconnectingWS } from './useReconnectingWS';
import { WS_NIKDAQ_EXECUTIONS } from '../constants';

export function useNikdaqExecutions() {
  const [logs, setLogs] = useState([]);

  const onMessage = useCallback((data) => {
    setLogs((prev) => [data, ...prev].slice(0, 50)); // Keep rolling 50 items
  }, []);

  const status = useReconnectingWS(WS_NIKDAQ_EXECUTIONS, onMessage);

  return { executionLogs: logs, executionStatus: status };
}