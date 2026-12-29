// Helpers for the KIC fullscreen scenes (scenes/tomorrow, scenes/today, scenes/prizepool).
//   <text data-max="750">   SVG text that gets narrower instead of growing past that width
//   data-ord                "3RD-4TH PLACE" gets small raised ordinals
window.Full = {
  text(el, t) {
    t = String(t);
    if (el.__t !== t) {
      el.__t = t; el.textContent = '';
      if (!('ord' in el.dataset)) el.textContent = t;
      else {
        let raised = false;
        for (const part of t.split(/((?<=\d)(?:ST|ND|RD|TH)\b)/i)) {
          if (!part) continue;
          const up = /^(ST|ND|RD|TH)$/i.test(part), s = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
          s.textContent = part;
          if (up) { s.setAttribute('dy', '-.52em'); s.style.fontSize = '.58em'; }
          else if (raised) s.setAttribute('dy', '.3em');
          raised = up; el.append(s);
        }
      }
    }
    this.fit(el);
  },
  fit(el) {
    const max = Number(el.dataset.max); if (!max) return;
    el.removeAttribute('textLength'); el.removeAttribute('lengthAdjust');
    if (el.getComputedTextLength() > max) { el.setAttribute('textLength', max); el.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
  },
};
