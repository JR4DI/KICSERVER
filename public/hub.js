// Live connection to the GFX server. One WebSocket per top-level page:
// scenes nested inside /output (or the control panel preview) reuse the
// parent's connection instead of opening their own.
//
//   GFXHub.subscribe(state => ...)   called with every state update
//   GFXHub.onStatus(connected => ...)
//   GFXHub.serverNow()               server clock in ms (for timers)
(function () {
  function findParentHub() {
    let w = window;
    try {
      while (w.parent && w.parent !== w) {
        w = w.parent;
        if (w.GFXHub) return w.GFXHub;
      }
    } catch (e) { /* cross-origin parent */ }
    return null;
  }

  // script errors on this page go to the server's report log (at most 5 per page)
  let told = 0;
  function tellError(text, detail) {
    if (!text || told++ >= 5) return;
    try {
      fetch('/api/report/client', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page: location.pathname + location.search, text: String(text), detail: String(detail || '') }) }).catch(function () {});
    } catch (e) { /* never let reporting break a graphic */ }
  }
  addEventListener('error', function (e) { if (e.message && e.message.indexOf('ResizeObserver') < 0) tellError(e.message, (e.error && e.error.stack) || (e.filename + ':' + e.lineno)); });
  addEventListener('unhandledrejection', function (e) {
    const r = e.reason;
    if (r && (r.name === 'AbortError' || /fetch|network/i.test(r.message || ''))) return;   // the server being away is reported elsewhere
    tellError((r && r.message) || r, r && r.stack);
  });

  const parentHub = findParentHub();
  if (parentHub) { window.GFXHub = parentHub; return; }

  const subs = new Set();
  const statusSubs = new Set();
  let last = null;
  let offset = 0;      // serverTime - localTime
  let connected = false;

  function emit(set, value) {
    for (const fn of [...set]) {
      try { fn(value); } catch (e) { set.delete(fn); } // drop listeners from unloaded iframes
    }
  }

  let announced = false;

  // A page somebody opened in a normal browser window, as opposed to a vMix / OBS input (no window frame, or our vMix file
  // around it).  The server does not raise an alarm when such a tab is closed.
  function isTab() {
    try { return window.parent === window && window.outerHeight - window.innerHeight > 40; } catch (e) { return false; }
  }
  let link = null;
  function tellTab() { try { if (link && link.readyState === 1 && isTab()) link.send('tab'); } catch (e) { /* only for the report */ } }
  addEventListener('pagehide', function () { tellTab(); try { if (link) link.close(1000, 'bye'); } catch (e) { /* leaving anyway */ } });

  function connect() {
    const ws = link = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?page=' + encodeURIComponent(location.pathname + location.search));
    ws.onopen = () => { connected = true; emit(statusSubs, true); setTimeout(tellTab, 1500); };      // the window size is not known yet while the page loads
    ws.onmessage = e => {
      last = JSON.parse(e.data);
      if (last.timer) offset = last.timer.now - Date.now();
      emit(subs, last);
      if (!announced && window.parent !== window) { announced = true; window.parent.postMessage('gfx-ready', '*'); if (last.server && last.server.id) window.parent.postMessage('gfx-ready:' + last.server.id, '*'); }
    };
    ws.onclose = () => {
      if (connected) { connected = false; emit(statusSubs, false); }
      setTimeout(connect, 1000);
    };
  }

  window.GFXHub = {
    subscribe(fn) { subs.add(fn); if (last) fn(last); return () => subs.delete(fn); },
    onStatus(fn) { statusSubs.add(fn); fn(connected); return () => statusSubs.delete(fn); },
    serverNow() { return Date.now() + offset; },
    get state() { return last; },
  };
  connect();
})();
