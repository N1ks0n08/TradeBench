import { useState, useEffect } from 'react';
import { useTicker }    from './hooks/useTicker';
import { useTradeFeed } from './hooks/useTradeFeed';
import { useDepth } from './hooks/useDepth';

// ── NIKDAQ HOOK IMPORTS ──────────────────────────────────────────────────────
import { useNikdaqExecutions } from './hooks/useNikdaqExecutions';
import { useNikdaqSymbol }     from './hooks/useNikdaqSymbol';

// ── NIKDAQ UI IMPORT (UPDATED PATH) ──────────────────────────────────────────
import NikdaqPanel from './components/ui/NikdaqPanel';

import TopBar  from './components/TopBar';
import Sidebar from './components/Sidebar';
import Chart   from './components/Chart';

export default function App() {
  const [utcTime, setUtcTime] = useState('');
  const [tabId, setTabId] = useState('');
  
  // State tracking which asset ticker the NikDAQ stream should display
  const [selectedNikdaqSymbol, setSelectedNikdaqSymbol] = useState('AAPL');

  useEffect(() => {
    // ── INITIALIZE COLLISION-RESISTANT BROWSER TAB ID ───────────────────────
    // Using sessionStorage ensures the ID stays identical across refreshes, 
    // but is completely unique if the user opens a brand new tab.
    let currentTabId = sessionStorage.getItem('tradebench_tab_id');
    if (!currentTabId) {
      currentTabId = typeof crypto.randomUUID === 'function' 
        ? crypto.randomUUID() 
        : `tab-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
      sessionStorage.setItem('tradebench_tab_id', currentTabId);
    }
    setTabId(currentTabId);

    const tick = () =>
      setUtcTime(new Date().toUTCString().slice(17, 25) + ' UTC');
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  // Standard Binance Pipes
  const { bid, ask, status: tickerStatus } = useTicker();
  const { bids, asks, status: depthStatus } = useDepth();

  const {
    completedCandles,
    currentCandle,
    sessionOpen,
    sessionHigh,
    sessionLow,
    tradeCount,
    latency,
    status: tradeStatus,
    seedSession,
  } = useTradeFeed();

  // ── ACTIVATE NIKDAQ STREAM LISTENERS ────────────────────────────────────────
  const { executionLogs, executionStatus } = useNikdaqExecutions();
  const { symbolLogs, symbolStatus } = useNikdaqSymbol(selectedNikdaqSymbol);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <TopBar
        tickerStatus={tickerStatus}
        tradeStatus={tradeStatus}
        depthStatus={depthStatus} 
        utcTime={utcTime}
      />

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        <Sidebar
          bid={bid}
          ask={ask}
          bids={bids}         
          asks={asks}         
          sessionOpen={sessionOpen}
          sessionHigh={sessionHigh}
          sessionLow={sessionLow}
          tradeCount={tradeCount}
        />
        <Chart
          completedCandles={completedCandles}
          currentCandle={currentCandle}
          latency={latency}
          onSessionSeed={seedSession}
        />

        {/* ── NIKDAQ MONITOR INTERFACE GRID ATTACHMENT ───────────────────────── */}
        <NikdaqPanel 
          symbol={selectedNikdaqSymbol}
          symbolLogs={symbolLogs}
          executionLogs={executionLogs}
          tabId={tabId} // Passed tabId token downwards
          onSymbolChange={setSelectedNikdaqSymbol} 
        />
      </div>
    </div>
  );
}