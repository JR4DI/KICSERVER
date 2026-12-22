// GFX scene runtime. Include in every scene (after hub.js):
//   <script src="/hub.js"></script>
//   <script src="/gfx.js"></script>
//
// What it does:
//  - Follows this scene's on-air state and adds classes to <html>:
//      .gfx-visible (on screen)  .gfx-in (animate in)  .gfx-out (animate out)
//  - Fills data fields:  <span data-field="teamA"></span>   <img data-field-src="logoA">
//  - Countdown:          <span data-timer data-timer-done="STARTING NOW"></span>
//      adds .gfx-timer-running / .gfx-timer-done to <html>
//  - Scales the .gfx-stage element (designed at 1920x1080, 16:9) to fit the window.
//  - Fires window events "gfx:show", "gfx:hide", "gfx:data" for custom JS.
//
// Optional meta tag in the scene <head>:
//  <meta name="gfx-out-ms" content="800">   how long the OUT animation lasts before hiding
(function () {
  const root = document.documentElement;
  const sceneName = (document.currentScript && document.currentScript.dataset.scene)
    || decodeURIComponent(location.pathname.split('/')[2] || '');
  const outMeta = document.querySelector('meta[name="gfx-out-ms"]');
  const OUT_MS = outMeta ? Number(outMeta.content) : 800;

  // ?preview forces the scene visible (handy while designing)
  const forceShow = new URLSearchParams(location.search).has('preview');

  let isVisible = null;
  let hideTimer = null;
  let timer = null;
  let heldFx = 0, holdTimer = null;   // outgoing scene stays put while a mix transition covers it

  function setVisible(v, immediate) {
    if (forceShow) v = true;
    if (v === isVisible) return;
    isVisible = v;
    clearTimeout(hideTimer);
    if (v) {
      root.classList.remove('gfx-out');
      root.classList.add('gfx-visible');
      void root.offsetWidth; // restart CSS animations
      root.classList.add('gfx-in');
      document.querySelectorAll('video[data-gfx-restart]').forEach(el => {
        try { el.currentTime = 0; el.play().catch(() => {}); } catch (e) {}
      });
      window.dispatchEvent(new Event('gfx:show'));
    } else if (immediate) {
      // another scene of the same group took over: cut straight away so the two never stack
      root.classList.remove('gfx-in', 'gfx-out', 'gfx-visible');
      document.querySelectorAll('video[data-gfx-restart]').forEach(el => el.pause());
      window.dispatchEvent(new Event('gfx:hide'));
    } else {
      root.classList.remove('gfx-in');
      root.classList.add('gfx-out');
      window.dispatchEvent(new Event('gfx:hide'));
      hideTimer = setTimeout(() => {
        root.classList.remove('gfx-visible', 'gfx-out');
        document.querySelectorAll('video[data-gfx-restart]').forEach(el => el.pause());
      }, OUT_MS);
    }
  }

  function applyData(d) {
    document.querySelectorAll('[data-field]').forEach(el => {
      const k = el.dataset.field;
      if (el.__def === undefined) el.__def = el.textContent;
      const t = k in d ? d[k] : el.__def;   // a cleared field goes back to the scene's default
      if (el.textContent !== t) el.textContent = t;
    });
    document.querySelectorAll('[data-field-src]').forEach(el => {
      const v = d[el.dataset.fieldSrc];
      if (v) { if (el.getAttribute('src') !== v) el.setAttribute('src', v); }
      else if (v === '') el.removeAttribute('src');
    });
    window.dispatchEvent(new CustomEvent('gfx:data', { detail: d }));
  }

  function formatMs(ms) {
    const t = Math.ceil(ms / 1000);
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    const pad = n => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function renderTimer() {
    if (!timer) return;
    const ms = timer.running ? Math.max(0, timer.endsAt - GFXHub.serverNow()) : timer.remaining;
    const done = ms <= 0;
    const text = formatMs(ms);
    document.querySelectorAll('[data-timer]').forEach(el => {
      const t = done && el.dataset.timerDone ? el.dataset.timerDone : text;
      if (el.textContent !== t) el.textContent = t;
    });
    root.classList.toggle('gfx-timer-done', done);
    root.classList.toggle('gfx-timer-running', timer.running && !done);
  }
  setInterval(renderTimer, 100);

  function fitStage() {
    document.querySelectorAll('.gfx-stage').forEach(stage => {
      const w = 1920, h = 1080;
      const s = Math.min(innerWidth / w, innerHeight / h);
      stage.style.transformOrigin = '0 0';
      stage.style.transform = `translate(${(innerWidth - w * s) / 2}px, ${(innerHeight - h * s) / 2}px) scale(${s})`;
    });
  }
  addEventListener('resize', fitStage);

  function start() {
    fitStage();
    const unsubscribe = GFXHub.subscribe(state => {
      applyData(state.data || {});
      timer = state.timer || null;
      renderTimer();
      const me = (state.scenes || []).find(s => s.name === sceneName);
      const replaced = !!(me && !me.visible && me.group && (state.scenes || []).some(s => s.name !== me.name && s.group === me.group && s.visible));
      const fx = state.fx;
      if (me && me.visible) { clearTimeout(holdTimer); holdTimer = null; }
      else if (holdTimer) return;
      if (replaced && isVisible && fx && fx.kind === 'mix' && fx.ms && fx.id !== heldFx && fx.from.includes(sceneName)) {
        heldFx = fx.id;
        holdTimer = setTimeout(() => { holdTimer = null; setVisible(false, true); }, fx.ms);
        return;
      }
      setVisible(!!(me && me.visible), replaced);
    });
    addEventListener('pagehide', unsubscribe);
  }

  // true when rendered inside the control panel's preview (mute audio there)
  let isPreview = false;
  try { isPreview = !!window.top.GFX_PREVIEW; } catch (e) {}

  window.GFX = { scene: sceneName, get visible() { return isVisible; }, isPreview, formatMs };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
