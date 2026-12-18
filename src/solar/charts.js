// Small SVG charts for the room card: a day profile (line) and twelve months (bars). One series each,
// so no legend; the card's headings say what is plotted. Hover updates a readout line above the chart.
const SVG = 'http://www.w3.org/2000/svg';
const W = 240;

function el(name, attrs, parent) {
  const e = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.append(e);
  return e;
}

/** A round axis maximum: 1, 2, 2.5 or 5 × 10^n, at least `v`. */
export function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((m) => m >= v);
}

/**
 * Day profile. minutes[] (local clock) and values[]; fmt(v) formats a value; cursor = minute of the page's time.
 * Returns { setCursor(minute) }. readout: element whose text shows the hovered (or the cursor's) value.
 */
export function lineChart(svg, { minutes, values, fmt, cursor, readout, label }) {
  const H = 98, x0 = 30, x1 = W - 4, y0 = 9, y1 = H - 16;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.textContent = '';
  const max = niceMax(Math.max(...values));
  const X = (m) => x0 + (m / 1440) * (x1 - x0), Y = (v) => y1 - (v / max) * (y1 - y0);
  for (const v of [0, max / 2, max]) {
    el('line', { x1: x0, x2: x1, y1: Y(v), y2: Y(v), class: v ? 'grid' : 'axis' }, svg);
    el('text', { x: x0 - 4, y: Y(v), class: 'tick', 'text-anchor': 'end', 'dominant-baseline': 'central' }, svg).textContent = fmt(v, true);
  }
  for (let h = 0; h <= 24; h += 6) el('text', { x: X(h * 60), y: H - 4, class: 'tick', 'text-anchor': 'middle' }, svg).textContent = String(h).padStart(2, '0');
  const pts = minutes.map((m, i) => `${X(m).toFixed(1)},${Y(values[i]).toFixed(1)}`).join(' ');
  el('polygon', { points: `${X(minutes[0]).toFixed(1)},${y1} ${pts} ${X(minutes[minutes.length - 1]).toFixed(1)},${y1}`, class: 'area' }, svg);
  el('polyline', { points: pts, class: 'line' }, svg);
  const cur = el('line', { y1: y0, y2: y1, class: 'cursor' }, svg);
  const dot = el('circle', { r: 3.5, class: 'dot' }, svg);
  const nearest = (m) => { let best = 0; minutes.forEach((x, i) => { if (Math.abs(x - m) < Math.abs(minutes[best] - m)) best = i; }); return best; };
  const show = (m, hovered) => {
    const i = nearest(m);
    dot.setAttribute('cx', X(minutes[i])); dot.setAttribute('cy', Y(values[i]));
    if (readout) readout.textContent = `${label(minutes[i])}: ${fmt(values[i])}${hovered ? '' : ' (now)'}`;
  };
  let cursorMinute = cursor;
  const api = {
    setCursor(m) {
      cursorMinute = m;
      cur.setAttribute('x1', X(m)); cur.setAttribute('x2', X(m));
      if (!svg.matches(':hover')) show(m, false);
    },
  };
  svg.onpointermove = (e) => {
    const r = svg.getBoundingClientRect();
    const m = ((((e.clientX - r.left) / r.width) * W - x0) / (x1 - x0)) * 1440;
    if (m >= 0 && m <= 1440) show(m, true);
  };
  svg.onpointerleave = () => show(cursorMinute, false);
  api.setCursor(cursor);
  return api;
}

/** Twelve bars. values[12]; highlight = month index drawn with an outline (the page's month). */
export function barChart(svg, { values, fmt, labels, highlight, readout, title }) {
  const H = 90, x0 = 4, x1 = W - 4, y0 = 14, y1 = H - 14;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.textContent = '';
  const max = niceMax(Math.max(...values));
  const slot = (x1 - x0) / values.length, bw = slot - 2; // 2 px gap between bars
  el('line', { x1: x0, x2: x1, y1, y2: y1, class: 'axis' }, svg);
  const top = values.indexOf(Math.max(...values));
  const reset = () => { if (readout) readout.textContent = title; };
  values.forEach((v, i) => {
    const h = (v / max) * (y1 - y0), x = x0 + i * slot + 1, y = y1 - h, r = Math.min(3, h, bw / 2);
    // rounded data end (top), square at the baseline
    const d = h > 0 ? `M${x},${y1}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${y1}Z` : '';
    if (d) el('path', { d, class: `bar${i === highlight ? ' current' : ''}` }, svg);
    el('text', { x: x + bw / 2, y: H - 3, class: 'tick', 'text-anchor': 'middle' }, svg).textContent = labels[i];
    if (i === top) el('text', { x: x + bw / 2, y: y - 3, class: 'value', 'text-anchor': 'middle' }, svg).textContent = fmt(v, true);
    const hit = el('rect', { x: x - 1, y: y0 - 10, width: slot, height: y1 - y0 + 10, class: 'hit' }, svg);
    hit.addEventListener('pointerenter', () => { if (readout) readout.textContent = `${MONTHS[i]}: ${fmt(v)}`; });
    hit.addEventListener('pointerleave', reset);
  });
  reset();
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
