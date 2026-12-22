/*
 * animation.js
 * Current-flow animation: small white dots that travel along the wires (and through
 * the parts that carry current) in the direction of conventional current.
 *
 * It uses only what the solver stored in circuit.simulation:
 *   - wireCurrents[wireId]  current in each wire segment, positive from the wire's
 *                           `from` end to its `to` end
 *   - components[].current  current through each part, positive from terminal 1 to 2
 * A negative value simply makes the dots travel the other way. Branches with no
 * current get no dots; nothing about direction or speed is hard-coded.
 *
 * Dot speed follows the current on a logarithmic scale (so 10 uA and 1 A are both
 * readable): roughly 20 px/s for tiny currents up to 180 px/s for amps.
 *
 * One requestAnimationFrame loop runs at a time. It is cancelled and all dots are
 * removed when the animation stops. Any change to the circuit stops it at once.
 */
const Animation = (function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const GRID = GRID_SIZE;
  const MIN_CURRENT = 1e-9;     // amps; anything smaller is treated as no current
  const DOT_SPACING = 26;       // pixels between dots
  const DOT_RADIUS = 3.2;
  const MIN_SPEED = 20;         // pixels per second
  const MAX_SPEED = 180;
  const MAX_FRAME_SECONDS = 0.05; // after a pause (hidden tab) do not jump

  let ctx = null;               // { ws, button, flash }
  let layer = null;             // <svg> that holds the dots
  let running = false;
  let rafId = 0;
  let lastTime = 0;
  let paths = [];

  // ---------- Geometry ----------
  // dots per path are placed by distance along the polyline
  function makePath(cells, current, source) {
    const pts = cells.map((p) => ({ x: p.x * GRID, y: p.y * GRID }));
    const cumulative = [0];
    for (let i = 1; i < pts.length; i++) {
      cumulative.push(cumulative[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    }
    const length = cumulative[cumulative.length - 1];
    if (length < 1) return null;

    const count = Math.max(1, Math.round(length / DOT_SPACING));
    const speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, 40 + 30 * Math.log10(Math.abs(current) / 1e-3)));
    const dots = [];
    for (let i = 0; i < count; i++) {
      const dot = document.createElementNS(SVG_NS, 'circle');
      dot.setAttribute('class', 'flow-dot');
      dot.setAttribute('r', DOT_RADIUS);
      dot.dataset.src = source; // which wire or part this dot belongs to
      dot.dataset.k = i;
      layer.appendChild(dot);
      dots.push(dot);
    }
    return {
      pts: pts,
      cumulative: cumulative,
      length: length,
      sign: current > 0 ? 1 : -1,   // +1: from the first point to the last
      speed: speed,
      spacing: length / count,
      offset: 0,
      dots: dots
    };
  }

  function pointAt(path, distance) {
    const c = path.cumulative;
    let i = 1;
    while (i < c.length - 1 && c[i] < distance) i++;
    const segLength = c[i] - c[i - 1] || 1;
    const t = (distance - c[i - 1]) / segLength;
    return {
      x: path.pts[i - 1].x + (path.pts[i].x - path.pts[i - 1].x) * t,
      y: path.pts[i - 1].y + (path.pts[i].y - path.pts[i - 1].y) * t
    };
  }

  // ---------- Building the dots from the stored simulation result ----------
  function build(result) {
    layer.replaceChildren();
    paths = [];

    // Wires
    Model.circuit.wires.forEach((w) => {
      const current = result.wireCurrents[w.id];
      if (current === undefined || Math.abs(current) < MIN_CURRENT) return;
      const path = makePath(w.path, current, w.id);
      if (path) paths.push(path);
    });

    // Parts that carry current: dots cross from terminal 1 to terminal 2 (or back)
    result.components.forEach((c) => {
      if (Math.abs(c.current) < MIN_CURRENT) return;
      const comp = Model.getComponent(c.id);
      if (!comp || comp.terminals.length !== 2) return; // ground and op amp have no 1 -> 2 path
      const a = comp.terminals[0], b = comp.terminals[1];
      const path = makePath([{ x: a.gx, y: a.gy }, { x: b.gx, y: b.gy }], c.current, c.id);
      if (path) paths.push(path);
    });
  }

  // ---------- Animation loop ----------
  function frame(now) {
    if (!running) return;
    const dt = Math.min((now - lastTime) / 1000, MAX_FRAME_SECONDS);
    lastTime = now;

    paths.forEach((p) => {
      p.offset = (p.offset + p.speed * dt) % p.spacing;
      for (let k = 0; k < p.dots.length; k++) {
        const along = k * p.spacing + p.offset;
        const pt = pointAt(p, p.sign > 0 ? along : p.length - along);
        p.dots[k].setAttribute('cx', pt.x.toFixed(2));
        p.dots[k].setAttribute('cy', pt.y.toFixed(2));
      }
    });
    rafId = requestAnimationFrame(frame);
  }

  function setButton(active) {
    ctx.button.classList.toggle('active', active);
    ctx.button.setAttribute('aria-pressed', String(active));
  }

  function notify(message) {
    ctx.flash(message);
    UI.toast(message);
  }

  // ---------- Public controls ----------
  function stop() {
    if (!running && paths.length === 0) return;
    running = false;
    cancelAnimationFrame(rafId);
    rafId = 0;
    paths = [];
    layer.replaceChildren();
    setButton(false);
  }

  function start() {
    if (running) return true; // never two loops at once
    const result = Model.circuit.simulation;
    if (Results.getState() !== 'ok' || !result || result.status !== 'ok') {
      notify('Run a valid simulation before starting current animation.');
      return false;
    }
    build(result);
    if (paths.length === 0) {
      layer.replaceChildren();
      notify('No current flows in this circuit, so there is nothing to animate.');
      return false;
    }
    UI.hideToast();
    running = true;
    lastTime = performance.now();
    setButton(true);
    rafId = requestAnimationFrame(frame);
    return true;
  }

  function toggle() {
    if (running) stop();
    else start();
  }

  // The solver was run again: show the new currents, or stop if the run failed.
  function refresh() {
    if (!running) return;
    const result = Model.circuit.simulation;
    if (Results.getState() === 'ok' && result && result.status === 'ok') {
      build(result);
      if (paths.length === 0) {
        stop();
        notify('No current flows in this circuit, so there is nothing to animate.');
      }
    } else {
      stop();
    }
  }

  function init(context) {
    ctx = context;
    layer = document.createElementNS(SVG_NS, 'svg');
    layer.setAttribute('class', 'flow-layer');
    layer.setAttribute('aria-hidden', 'true');
    ctx.ws.appendChild(layer);
    setButton(false);

    // Editing the circuit invalidates the simulation, so the animation must stop right away.
    Model.onChange(() => {
      if (running) {
        stop();
        ctx.flash('Animation stopped because the circuit changed. Run the simulation again.');
      }
    });
  }

  return {
    init: init,
    toggle: toggle,
    start: start,
    stop: stop,
    refresh: refresh,
    isRunning: () => running,
    dotCount: () => paths.reduce((n, p) => n + p.dots.length, 0)
  };
})();
