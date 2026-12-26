/*
 * results.js
 * Connects the solver (simulation.js) to the screen:
 *   - Run: solves the current circuit and shows the outcome
 *   - fills the Component Results and Node Voltages tables
 *   - shows success / error / "outdated" messages
 *   - draws node labels on the workspace
 *   - marks results as outdated as soon as the circuit changes
 *
 * The latest outcome is also stored in circuit.simulation (see simulation.js for
 * its structure) so the Animation feature in Stage 4 can use it.
 */
const Results = (function () {
  'use strict';

  const GRID = GRID_SIZE;
  const NOISE = { V: 1e-9, A: 1e-12, W: 1e-15 }; // smaller magnitudes are shown as 0 (rounding noise)

  const SI_STEPS = [
    [1e9, 'G', 1e9], [1e6, 'M', 1e6], [1e3, 'k', 1e3],
    [1, '', 0.1],          // 0.1 up to 999 stays unprefixed (0.5 A, 0.7 V)
    [1e-3, 'm', 1e-3], [1e-6, '\u00B5', 1e-6], [1e-9, 'n', 1e-9], [1e-12, 'p', 0]
  ];

  let ctx = null;            // { ws, flash }
  let state = 'idle';        // idle | ok | error | stale
  let lastResult = null;
  let badgeLayer = null;

  const $ = (id) => document.getElementById(id);

  // ---------- Number formatting ----------
  // 4 significant digits with an SI prefix. Display only: stored values are never rounded.
  function formatQuantity(value, unit) {
    if (!Number.isFinite(value)) return '\u2013';
    if (Math.abs(value) < NOISE[unit]) return '0 ' + unit;
    const abs = Math.abs(value);
    for (let i = 0; i < SI_STEPS.length; i++) {
      const step = SI_STEPS[i];
      if (abs >= step[2]) {
        return parseFloat((value / step[0]).toPrecision(4)) + ' ' + step[1] + unit;
      }
    }
    return value.toExponential(3) + ' ' + unit;
  }

  const exact = (value, unit) => (Number.isFinite(value) ? value.toPrecision(10) + ' ' + unit : '');

  // ---------- Status box ----------
  function setStatus(kind, message, details) {
    const box = $('simStatus');
    box.dataset.state = kind;
    $('simMessage').textContent = message;
    const list = $('simDetails');
    list.replaceChildren();
    (details || []).forEach((text) => {
      const li = document.createElement('li');
      li.textContent = text;
      list.appendChild(li);
    });
    list.hidden = !details || details.length === 0;
    document.querySelector('.results').dataset.sim = kind;
  }

  // ---------- Error banner ----------
  function showBanner(message, details) {
    $('errorTitle').textContent = message.replace(/^Simulation failed:\s*/, 'Error: ');
    $('errorDetail').textContent = (details && details.length) ? details.join(' ') : '';
    $('errorBanner').hidden = false;
  }

  function hideBanner() {
    $('errorBanner').hidden = true;
  }

  // ---------- Tables ----------
  function fillCell(tr, text, title) {
    const td = document.createElement('td');
    td.textContent = text;
    if (title) td.title = title;
    tr.appendChild(td);
  }

  // Power table (hidden until "Show power table" is pressed). Positive = absorbed, negative = supplied.
  function renderPower(result) {
    const body = document.querySelector('#powerResults tbody');
    const note = $('powerNote');
    body.replaceChildren();
    if (!result || result.status !== 'ok') {
      note.textContent = 'Empty until a simulation has run.';
      return;
    }
    let absorbed = 0, supplied = 0;
    result.components.forEach((c) => {
      if (c.type === 'ground') return;
      const noise = Math.abs(c.power) < NOISE.W;
      if (!noise) { if (c.power > 0) absorbed += c.power; else supplied -= c.power; }
      const tr = document.createElement('tr');
      fillCell(tr, COMPONENT_DEFS[c.type].label);
      fillCell(tr, c.name);
      fillCell(tr, formatQuantity(c.power, 'W'), exact(c.power, 'W'));
      fillCell(tr, noise ? '\u2013' : c.power > 0 ? 'Absorbs' : 'Supplies');
      body.appendChild(tr);
    });
    note.textContent = 'Total supplied: ' + formatQuantity(supplied, 'W') +
      ' \u00B7 total absorbed: ' + formatQuantity(absorbed, 'W') +
      ' \u00B7 difference: ' + formatQuantity(supplied - absorbed, 'W') + '. Positive power is absorbed, negative is supplied.';
  }

  function renderTables(result) {
    const compBody = document.querySelector('#componentResults tbody');
    const nodeBody = document.querySelector('#nodeVoltages tbody');
    compBody.replaceChildren();
    nodeBody.replaceChildren();
    renderPower(result);
    if (!result || result.status !== 'ok') return;

    result.components.forEach((c) => {
      const tr = document.createElement('tr');
      fillCell(tr, COMPONENT_DEFS[c.type].label);
      fillCell(tr, c.name, c.note);
      fillCell(tr, formatQuantity(c.voltage, 'V'), exact(c.voltage, 'V'));
      fillCell(tr, formatQuantity(c.current, 'A'), exact(c.current, 'A'));
      fillCell(tr, formatQuantity(c.power, 'W'), exact(c.power, 'W'));
      compBody.appendChild(tr);
    });

    result.nodes.forEach((n) => {
      const tr = document.createElement('tr');
      fillCell(tr, n.label);
      fillCell(tr, formatQuantity(n.voltage, 'V'), exact(n.voltage, 'V'));
      nodeBody.appendChild(tr);
    });
  }

  function setNotes(hasResults) {
    $('componentNote').textContent = hasResults
      ? 'Voltage = V(terminal 1) \u2212 V(terminal 2). Current is positive from terminal 1 to terminal 2 (for sources: from + to \u2212). Positive power is absorbed, negative power is supplied.'
      : 'Empty until a simulation has run.';
    $('nodeNote').textContent = hasResults
      ? 'Node labels match the labels drawn on the grid. All voltages are relative to GND.'
      : 'Empty until a simulation has run.';
  }

  // ---------- Node labels on the grid ----------
  function clearBadges() {
    if (badgeLayer) badgeLayer.replaceChildren();
  }

  // Where to draw a node's label: next to a junction if it has one, else next to a terminal.
  function badgePosition(node) {
    if (node.junctions.length) {
      const j = Model.getJunction(node.junctions[0]);
      if (j) return { x: j.gx * GRID + 22, y: j.gy * GRID - 12 };
    }
    for (let i = 0; i < node.terminals.length; i++) {
      const t = Model.getTerminal(node.terminals[i]);
      if (!t) continue;
      // Label GND next to a Ground symbol rather than next to some other part's terminal.
      if (node.isGround && Model.getComponent(t.id.split('.')[0]).type !== 'ground') continue;
      if (t.dirX !== 0) return { x: t.gx * GRID + t.dirX * 26, y: t.gy * GRID - 12 };
      return { x: t.gx * GRID + 24, y: t.gy * GRID + t.dirY * 14 };
    }
    return null;
  }

  function renderBadges(result) {
    clearBadges();
    if (!result || result.status !== 'ok') return;
    result.nodes.forEach((node) => {
      const pos = badgePosition(node);
      if (!pos) return;
      const badge = document.createElement('div');
      badge.className = 'node-badge' + (node.isGround ? ' gnd' : '');
      badge.textContent = node.label;
      badge.title = node.label + ': ' + formatQuantity(node.voltage, 'V');
      badge.style.left = pos.x + 'px';
      badge.style.top = pos.y + 'px';
      badgeLayer.appendChild(badge);
    });
  }

  // Live voltage / current label next to each part (same numbers as the Component Results table).
  function renderComponentBadges(result) {
    if (!result || result.status !== 'ok') return;
    result.components.forEach((c) => {
      if (c.type === 'ground') return; // nothing meaningful to show
      const comp = Model.getComponent(c.id);
      if (!comp) return;
      const vertical = comp.rotation === 90 || comp.rotation === 270;
      const badge = document.createElement('div');
      badge.className = 'node-badge comp-badge';
      badge.textContent = formatQuantity(c.voltage, 'V') + ' \u00B7 ' + formatQuantity(c.current, 'A');
      badge.title = c.name + ': V = ' + exact(c.voltage, 'V') + ', I = ' + exact(c.current, 'A');
      badge.style.left = (comp.gx * GRID + (vertical ? -62 : 0)) + 'px';
      badge.style.top = (comp.gy * GRID + (vertical ? 0 : 30)) + 'px';
      if (vertical) badge.style.transform = 'translate(-100%, -50%)';
      badgeLayer.appendChild(badge);
    });
  }

  // ---------- Run ----------
  function run() {
    const result = Simulation.solve(Model.circuit);
    Model.circuit.simulation = result;
    lastResult = result;
    hideBanner();

    if (result.status === 'ok') {
      state = 'ok';
      renderTables(result);
      renderBadges(result);
      renderComponentBadges(result);
      setNotes(true);
      const details = [];
      details.push(result.nodes.length + ' nodes, ' + result.components.length + ' components.');
      if (result.nonlinear) details.push('Diodes / LEDs solved with Newton-Raphson: converged in ' + result.iterations + ' iterations.');
      result.warnings.forEach((w) => details.push('Note: ' + w));
      setStatus('ok', 'Simulation successful.', details);
      ctx.flash('Simulation successful.');
      Animation.refresh(); // an animation that is already running switches to the new currents
    } else {
      state = 'error';
      renderTables(null);
      clearBadges();
      setNotes(false);
      setStatus('error', result.message, result.details);
      showBanner(result.message, result.details);
      Animation.refresh(); // stops a running animation
    }
  }

  // ---------- Invalidation ----------
  // Called whenever the circuit changes (add / remove / move / rotate / edit / wire changes).
  function markStale() {
    if (state === 'idle' || state === 'stale') return; // nothing to outdate
    state = 'stale';
    if (lastResult) lastResult.stale = true;
    clearBadges(); // labels would no longer match the circuit
    hideBanner();
    setStatus('stale', 'Simulation results outdated \u2014 Run again.', []);
  }

  // Back to "never simulated" (Remove All): no tables, no labels, no stored result.
  function reset() {
    state = 'idle';
    lastResult = null;
    Model.circuit.simulation = null;
    hideBanner();
    renderTables(null);
    clearBadges();
    setNotes(false);
    setStatus('idle', 'Press Run to simulate the circuit.', []);
  }

  function init(context) {
    ctx = context;
    badgeLayer = document.createElement('div');
    badgeLayer.className = 'node-layer';
    ctx.ws.appendChild(badgeLayer);
    setNotes(false);
    setStatus('idle', 'Press Run to simulate the circuit.', []);
    Model.onChange(markStale);

    const toggle = $('powerToggle');
    toggle.addEventListener('click', () => {
      const show = $('powerSection').hidden;
      $('powerSection').hidden = !show;
      toggle.textContent = show ? 'Hide power table' : 'Show power table';
      toggle.setAttribute('aria-expanded', String(show));
    });
  }

  return {
    init: init,
    run: run,
    markStale: markStale,
    reset: reset,
    showBanner: showBanner,
    hideBanner: hideBanner,
    formatQuantity: formatQuantity,
    getState: () => state,
    getLastResult: () => lastResult
  };
})();
