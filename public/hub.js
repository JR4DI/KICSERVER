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

  function connect() {
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    ws.onopen = () => { connected = true; emit(statusSubs, true); };
    ws.onmessage = e => {
      last = JSON.parse(e.data);
      if (last.timer) offset = last.timer.now - Date.now();
      emit(subs, last);
      if (!announced && window.parent !== window) { announced = true; window.parent.postMessage('gfx-ready', '*'); }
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
