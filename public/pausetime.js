// Technical pause clock, shared by scenes/u3-pause and the control panel so both always read the same.
//   tp_ms: time on the clock at the moment tp_at (server ms, empty = paused).  tp_dir: up (default) | down
window.GFXTime = {
  pauseMs(d, now) {
    const base = Number(d.tp_ms) || 0, at = Number(d.tp_at) || 0, run = at ? Math.max(0, now - at) : 0;
    return Math.max(0, d.tp_dir === 'down' ? base - run : base + run);
  },
  pauseText(d, now) {
    const ms = this.pauseMs(d, now), s = d.tp_dir === 'down' ? Math.ceil(ms / 1000) : Math.floor(ms / 1000);
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  },
};
