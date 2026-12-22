import React, { useState, useEffect, useReducer, useRef } from 'react';

// ── Constants ─────────────────────────────────────────────────────────────────
const ACCOUNT_LIMIT = 10000; // Hard-coded, not user-adjustable

// ── Trading state reducer ─────────────────────────────────────────────────────
// Manages cash, position, realized P&L, and open orders in one atomic place
// so fills, cancels, and replaces can never produce inconsistent state.
const initialTradingState = {
  cash:        ACCOUNT_LIMIT,
  position:    { qty: 0, avgCost: 0 }, // net position for the current symbol
  realizedPnL: 0,
  openOrders:  {},                     // userRef(number) → { side, price, qty, symbol }
};

function tradingReducer(state, action) {
  switch (action.type) {

    case 'ACCEPTED': {
      const { userRef, side, price, qty, symbol } = action;
      return {
        ...state,
        openOrders: {
          ...state.openOrders,
          [userRef]: { side, price, qty, symbol: symbol?.trim() ?? '' },
        },
      };
    }

    case 'FILLED': {
      const { userRef, fillQty, fillPrice } = action;
      const order = state.openOrders[userRef];
      if (!order) return state;

      let { cash, position, realizedPnL } = state;

      if (order.side === 'B') {
        cash -= fillQty * fillPrice;
        const newQty     = position.qty + fillQty;
        const newAvgCost = position.qty === 0
          ? fillPrice
          : (position.avgCost * position.qty + fillPrice * fillQty) / newQty;
        position = { qty: newQty, avgCost: newAvgCost };
      } else {
        cash        += fillQty * fillPrice;
        realizedPnL += fillQty * (fillPrice - position.avgCost);
        position     = { ...position, qty: Math.max(0, position.qty - fillQty) };
      }

      // Remove fully-filled order; update qty if partial
      const remaining = (order.qty ?? 0) - fillQty;
      const newOrders = { ...state.openOrders };
      if (remaining <= 0) delete newOrders[userRef];
      else newOrders[userRef] = { ...order, qty: remaining };

      return { cash, position, realizedPnL, openOrders: newOrders };
    }

    case 'CANCELED': {
      const { [action.userRef]: _, ...rest } = state.openOrders;
      return { ...state, openOrders: rest };
    }

    case 'REPLACED': {
      const { origRef, newRef, side, price, qty, symbol } = action;
      const oldOrder = state.openOrders[origRef];
      const next = { ...state.openOrders };
      delete next[origRef];
      if (newRef != null) {
        next[newRef] = {
          side:   side ?? oldOrder?.side ?? '?',
          price,
          qty,
          symbol: symbol?.trim() ?? oldOrder?.symbol ?? '',
        };
      }
      return { ...state, openOrders: next };
    }

    case 'REJECTED': {
      const { [action.userRef]: _, ...rest } = state.openOrders;
      return { ...state, openOrders: rest };
    }

    default:
      return state;
  }
}

// ── Shared input style ────────────────────────────────────────────────────────
const inputStyle = {
  padding: '6px', background: '#22272e',
  border: '1px solid #444c56', color: '#fff', borderRadius: '3px',
  fontSize: '12px', fontFamily: 'monospace',
};
const labelStyle = {
  color: '#8b949e', fontSize: '10px', textTransform: 'uppercase',
  letterSpacing: '0.05em', marginBottom: '6px',
};
const sectionStyle = { padding: '12px 16px', borderBottom: '1px solid #30363d' };

// ── Component ─────────────────────────────────────────────────────────────────
export default function NikdaqPanel({ symbol, symbolLogs, executionLogs, tabId }) {

  // Order-entry state
  const [price,       setPrice]       = useState('');
  const [qty,         setQty]         = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Replace-order state
  const [replOrigRef,   setReplOrigRef]   = useState('');
  const [replPrice,     setReplPrice]     = useState('');
  const [replQty,       setReplQty]       = useState('');
  const [isReplacing,   setIsReplacing]   = useState(false);

  // Cancel-order state
  const [cancelRef,     setCancelRef]     = useState('');
  const [cancelQty,     setCancelQty]     = useState('0');
  const [isCancelling,  setIsCancelling]  = useState(false);

  // Trading / PnL state (managed by reducer)
  const [ts, dispatch] = useReducer(tradingReducer, initialTradingState);

  // ── Combined activity log (OUCH events + ITCH book events in arrival order) ──
  const [activityLog, setActivityLog] = useState([]);
  // WeakSet tracks object identity — safe across the 50-item rolling cap in hooks
  const seenExec = useRef(new WeakSet());
  const seenSym  = useRef(new WeakSet());

  // Ref for auto-scrolling the activity feed to the bottom
  const feedBottomRef = useRef(null);

  useEffect(() => {
    const fresh = executionLogs.filter(m => !seenExec.current.has(m));
    fresh.forEach(m => seenExec.current.add(m));
    if (fresh.length)
      setActivityLog(prev => [...prev, ...fresh.map(m => ({ ...m, _src: 'OUCH' }))].slice(-150));
  }, [executionLogs]);

  useEffect(() => {
    const fresh = symbolLogs.filter(m => !seenSym.current.has(m));
    fresh.forEach(m => seenSym.current.add(m));
    if (fresh.length)
      setActivityLog(prev => [...prev, ...fresh.map(m => ({ ...m, _src: 'ITCH' }))].slice(-150));
  }, [symbolLogs]);

  // Auto-scroll to bottom whenever activityLog updates
  useEffect(() => {
    feedBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activityLog]);

  // ── PnL dispatch — only process our tab's OUCH confirmations ─────────────────
  // Tab-id guard prevents fills from other browser tabs or sessions from
  // moving this tab's cash balance.
  const processedKeys = useRef(new Set());

  useEffect(() => {
    [...executionLogs].reverse().forEach(msg => {
      // Skip anything that isn't addressed to this tab
      if (!msg.tab_id || msg.tab_id !== tabId) return;

      // Build a stable dedup key
      const key = `${msg.msg_type}-${msg.user_ref}-${msg.match_id ?? msg.qty_executed ?? ''}`;
      if (processedKeys.current.has(key)) return;
      processedKeys.current.add(key);

      switch (msg.msg_type) {
        case 'A':
          dispatch({ type: 'ACCEPTED', userRef: msg.user_ref, side: msg.side,
                     price: msg.price, qty: msg.qty, symbol: msg.symbol });
          break;
        case 'E':
          dispatch({ type: 'FILLED',   userRef: msg.user_ref,
                     fillQty: msg.qty_executed, fillPrice: msg.price });
          break;
        case 'C':
          dispatch({ type: 'CANCELED', userRef: msg.user_ref });
          break;
        case 'U':
          dispatch({ type: 'REPLACED', origRef: msg.orig_user_ref, newRef: msg.user_ref,
                     side: msg.side, price: msg.price, qty: msg.qty, symbol: msg.symbol });
          break;
        case 'J':
          dispatch({ type: 'REJECTED', userRef: msg.user_ref });
          break;
        default: break;
      }
    });
  }, [executionLogs, tabId]);

  // ── API helpers ─────────────────────────────────────────────────────────────
  const apiBase = `${window.location.protocol}//${window.location.hostname}`;

  const postOrder = async (endpoint, payload, onSuccess) => {
    const res    = await fetch(`${apiBase}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const result = await res.json();
    if (result.status === 'ORDER_QUEUED') onSuccess();
    else alert(`Request failed: ${result.message}`);
    return result;
  };

  // ── Handlers ────────────────────────────────────────────────────────────────
  const handlePlaceOrder = async (side) => {
    if (!price || !qty) { alert('Enter both Price and Qty.'); return; }
    setIsSubmitting(true);
    try {
      await postOrder('/api/nikdaq/order', {
        user_id:         'ANONYMOUS_TRADER',
        tab_id:          tabId,
        client_order_id: `CLORD-${Date.now()}`,
        symbol:          symbol.toUpperCase(),
        side,
        qty:             parseInt(qty, 10),
        price:           Math.round(parseFloat(price) * 10000),
      }, () => { setPrice(''); setQty(''); });
    } catch { alert('Network error reaching order gateway.'); }
    finally  { setIsSubmitting(false); }
  };

  const handleReplace = async () => {
    if (!replOrigRef || !replPrice || !replQty) {
      alert('Fill in Orig Ref, New Price, and New Qty.');
      return;
    }
    setIsReplacing(true);
    try {
      await postOrder('/api/nikdaq/replace', {
        tab_id:          tabId,
        orig_user_ref:   parseInt(replOrigRef, 10),
        qty:             parseInt(replQty, 10),
        price:           Math.round(parseFloat(replPrice) * 10000),
        client_order_id: `REPL-${Date.now()}`,
      }, () => { setReplOrigRef(''); setReplPrice(''); setReplQty(''); });
    } catch { alert('Network error reaching order gateway.'); }
    finally  { setIsReplacing(false); }
  };

  const handleCancel = async () => {
    if (!cancelRef) { alert('Enter an Order Ref.'); return; }
    setIsCancelling(true);
    try {
      await postOrder('/api/nikdaq/cancel', {
        tab_id:   tabId,
        user_ref: parseInt(cancelRef, 10),
        qty:      parseInt(cancelQty || '0', 10), // 0 = cancel all
      }, () => { setCancelRef(''); setCancelQty('0'); });
    } catch { alert('Network error reaching order gateway.'); }
    finally  { setIsCancelling(false); }
  };

  // ── Derived display values ───────────────────────────────────────────────────
  const pnlColor    = ts.realizedPnL >= 0 ? '#3fb950' : '#f85149';
  const cashColor   = ts.cash < 0         ? '#f85149' : '#f0f6fc';
  const openEntries = Object.entries(ts.openOrders);

  // ── Render ───────────────────────────────────────────────────────────────────
  return (
    <div style={{
      display: 'flex', flexDirection: 'column', width: '400px',
      background: '#1c2128', borderLeft: '1px solid #30363d',
      color: '#adbac7', fontFamily: 'monospace', fontSize: '12px',
      overflowY: 'auto',
    }}>

      {/* ── HEADER ─────────────────────────────────────────────────────────── */}
      <div style={{ ...sectionStyle }}>
        <h3 style={{ margin: '0 0 2px 0', color: '#f0f6fc', fontSize: '13px' }}>
          NikDAQ Order Control ({symbol})
        </h3>
        <div style={{ fontSize: '10px', color: '#57626f' }}>
          Tab: <span style={{ color: '#8b949e' }}>
            {tabId ? tabId.substring(0, 13) + '…' : 'Initializing…'}
          </span>
        </div>
      </div>

      {/* ── ACCOUNT SUMMARY ────────────────────────────────────────────────── */}
      <div style={{ ...sectionStyle, background: '#161b22' }}>
        <div style={labelStyle}>💰 Account</div>
        <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr', rowGap: '3px' }}>
          <span style={{ color: '#57626f' }}>Limit</span>
          <span style={{ color: '#8b949e' }}>${ACCOUNT_LIMIT.toLocaleString()}</span>

          <span style={{ color: '#57626f' }}>Cash</span>
          <span style={{ color: cashColor }}>${ts.cash.toFixed(2)}</span>

          <span style={{ color: '#57626f' }}>Position</span>
          <span style={{ color: '#f0f6fc' }}>
            {ts.position.qty} sh @ ${ts.position.avgCost.toFixed(4)}
          </span>

          <span style={{ color: '#57626f' }}>Realized P&L</span>
          <span style={{ color: pnlColor, fontWeight: 'bold' }}>
            {ts.realizedPnL >= 0 ? '+' : ''}${ts.realizedPnL.toFixed(2)}
          </span>
        </div>
      </div>

      {/* ── OPEN ORDERS ────────────────────────────────────────────────────── */}
      {openEntries.length > 0 && (
        <div style={{ ...sectionStyle }}>
          <div style={labelStyle}>📋 Open Orders</div>
          <div style={{ maxHeight: '90px', overflowY: 'auto' }}>
            {openEntries.map(([ref, o]) => (
              <div key={ref} style={{
                display: 'flex', justifyContent: 'space-between',
                fontSize: '11px', padding: '3px 0',
                borderBottom: '1px solid #21262d',
              }}>
                <span style={{ color: '#8b949e', width: '36px' }}>#{ref}</span>
                <span style={{ color: o.side === 'B' ? '#3fb950' : '#f85149', width: '32px' }}>
                  {o.side === 'B' ? 'BUY' : 'SELL'}
                </span>
                <span style={{ width: '40px' }}>{o.qty}</span>
                <span style={{ color: '#e3b341', width: '70px' }}>${o.price?.toFixed(4)}</span>
                <span style={{ color: '#57626f' }}>{o.symbol}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── NEW ORDER ──────────────────────────────────────────────────────── */}
      <div style={sectionStyle}>
        <div style={labelStyle}>New Order</div>
        <div style={{ display: 'flex', gap: '8px', marginBottom: '8px' }}>
          <input placeholder="Price (e.g. 150.25)" value={price} type="number"
            step="0.0001" disabled={isSubmitting} onChange={e => setPrice(e.target.value)}
            style={{ ...inputStyle, flex: 1 }} />
          <input placeholder="Qty" value={qty} type="number"
            disabled={isSubmitting} onChange={e => setQty(e.target.value)}
            style={{ ...inputStyle, width: '72px' }} />
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button onClick={() => handlePlaceOrder('B')} disabled={isSubmitting} style={{
            flex: 1, padding: '7px', background: '#2e7d32', color: '#fff',
            border: 'none', borderRadius: '3px', fontWeight: 'bold',
            cursor: isSubmitting ? 'not-allowed' : 'pointer', opacity: isSubmitting ? 0.5 : 1,
          }}>
            {isSubmitting ? '…' : 'BUY (OUCH)'}
          </button>
          <button onClick={() => handlePlaceOrder('S')} disabled={isSubmitting} style={{
            flex: 1, padding: '7px', background: '#c62828', color: '#fff',
            border: 'none', borderRadius: '3px', fontWeight: 'bold',
            cursor: isSubmitting ? 'not-allowed' : 'pointer', opacity: isSubmitting ? 0.5 : 1,
          }}>
            {isSubmitting ? '…' : 'SELL (OUCH)'}
          </button>
        </div>
      </div>

      {/* ── REPLACE ORDER ──────────────────────────────────────────────────── */}
      <div style={sectionStyle}>
        <div style={labelStyle}>Replace Order</div>
        <div style={{ display: 'flex', gap: '6px', marginBottom: '6px' }}>
          <input placeholder="Orig Ref #" value={replOrigRef} type="number"
            onChange={e => setReplOrigRef(e.target.value)}
            style={{ ...inputStyle, width: '88px' }} />
          <input placeholder="New Price" value={replPrice} type="number" step="0.0001"
            onChange={e => setReplPrice(e.target.value)}
            style={{ ...inputStyle, flex: 1 }} />
          <input placeholder="New Qty" value={replQty} type="number"
            onChange={e => setReplQty(e.target.value)}
            style={{ ...inputStyle, width: '68px' }} />
        </div>
        <button onClick={handleReplace} disabled={isReplacing} style={{
          width: '100%', padding: '7px', background: '#5a3e85', color: '#fff',
          border: 'none', borderRadius: '3px',
          cursor: isReplacing ? 'not-allowed' : 'pointer', opacity: isReplacing ? 0.5 : 1,
        }}>
          {isReplacing ? 'Sending…' : 'Replace Order'}
        </button>
      </div>

      {/* ── CANCEL ORDER ───────────────────────────────────────────────────── */}
      <div style={sectionStyle}>
        <div style={labelStyle}>Cancel Order</div>
        <div style={{ display: 'flex', gap: '6px' }}>
          <input placeholder="Order Ref #" value={cancelRef} type="number"
            onChange={e => setCancelRef(e.target.value)}
            style={{ ...inputStyle, flex: 1 }} />
          <input placeholder="Qty (0=all)" value={cancelQty} type="number"
            onChange={e => setCancelQty(e.target.value)}
            style={{ ...inputStyle, width: '90px' }} />
          <button onClick={handleCancel} disabled={isCancelling} style={{
            padding: '6px 10px', background: '#37474f', color: '#fff',
            border: 'none', borderRadius: '3px',
            cursor: isCancelling ? 'not-allowed' : 'pointer', opacity: isCancelling ? 0.5 : 1,
          }}>
            {isCancelling ? '…' : 'Cancel'}
          </button>
        </div>
      </div>

      {/* ── UNIFIED ACTIVITY FEED ─────────────────────────────────────────── */}
      <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', flex: 1, minHeight: '200px' }}>
        <h4 style={{ margin: '0 0 6px 0', color: '#e1b434', fontSize: '11px' }}>
          ⚡ Activity — {symbol}
          <span style={{ color: '#57626f', fontWeight: 'normal', marginLeft: '8px' }}>
            <span style={{ color: '#4ba3e3' }}>■</span> OUCH &nbsp;
            <span style={{ color: '#8b949e' }}>■</span> ITCH
          </span>
        </h4>
        <div style={{ flex: 1, background: '#22272e', padding: '8px', overflowY: 'auto', borderRadius: '4px' }}>
          {activityLog.length === 0
            ? <span style={{ color: '#57626f' }}>Awaiting activity…</span>
            : activityLog.map((entry, i) => {
                const isOuch = entry._src === 'OUCH';
                // Strip the internal _src tag from the displayed JSON
                const { _src, ...display } = entry;
                return (
                  <pre key={i} style={{
                    margin: '0 0 2px 0', fontSize: '10px',
                    color: isOuch ? '#4ba3e3' : '#8b949e',
                    whiteSpace: 'pre-wrap', wordBreak: 'break-all',
                  }}>
                    {JSON.stringify(display)}
                  </pre>
                );
              })
          }
          {/* Invisible anchor — scrolled into view on every new message */}
          <div ref={feedBottomRef} />
        </div>
      </div>

    </div>
  );
}