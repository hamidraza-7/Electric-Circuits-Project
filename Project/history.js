/*
 * history.js
 * Undo / Redo and Save / Load. Runs fully in the browser (no network).
 *
 *   Undo / Redo  Ctrl+Z, Ctrl+Y (or Ctrl+Shift+Z) and the toolbar buttons. Every change to
 *                the circuit (place, move, rotate, edit, wire, delete, load, ...) is one step.
 *                A drag is one step, however many grid cells it crosses.
 *   Save         downloads the circuit as a .json file.
 *   Load         reads such a file and rebuilds exactly the same circuit (same ids, names,
 *                values, positions, rotations, wire routes). The solver only sees that
 *                data, so the same circuit gives the same answer. If the circuit had been
 *                simulated when it was saved, it is simulated again on load.
 *
 * Depends on model.js, results.js and ui.js. script.js passes in the pieces it owns.
 */
const History = (function () {
  'use strict';

  const FORMAT = 'circuit-sim';
  const VERSION = 1;
  const LIMIT = 100;                 // undo steps kept

  let ctx = null;                    // { clearAll, createComponent, renderWires, isEmpty, flash, buttons... }
  let undoStack = [];                // earlier states (JSON strings)
  let redoStack = [];
  let current = '';                  // the state as of the last settled change
  let pendingBefore = null;          // state before a change that has not settled yet
  let gesture = false;               // a mouse button / finger is down (a drag is one step)
  let restoring = false;             // true while a snapshot is being put back

  const isInt = (n) => Number.isInteger(n);

  // ---------- Snapshot ----------
  function snapshot(simulated) {
    const c = Model.circuit;
    return {
      format: FORMAT,
      version: VERSION,
      simulated: !!simulated,
      components: c.components.map((k) => ({
        id: k.id, type: k.type, name: k.name, gx: k.gx, gy: k.gy, rotation: k.rotation, value: k.value
      })),
      wires: c.wires.map((w) => ({
        id: w.id, from: w.from, to: w.to,
        path: w.path.map((p) => ({ x: p.x, y: p.y }))
      })),
      junctions: c.junctions.map((j) => ({ id: j.id, gx: j.gx, gy: j.gy })),
      counters: Object.assign({}, c.counters),
      nextId: c.nextId,
      nextWireId: c.nextWireId,
      nextJunctionId: c.nextJunctionId
    };
  }

  // The part of a snapshot that counts as "the circuit" for undo (results do not).
  const stateString = () => JSON.stringify(snapshot(false));

  // ---------- Check a file before using it ----------
  function validate(d) {
    if (!d || typeof d !== 'object' || d.format !== FORMAT) return 'This is not a circuit file saved by this simulator.';
    if (!Array.isArray(d.components) || !Array.isArray(d.wires) || !Array.isArray(d.junctions)) return 'The file is missing its circuit data.';

    const ends = new Set();
    const compIds = new Set();
    const names = new Set();
    for (const k of d.components) {
      const def = k && COMPONENT_DEFS[k.type];
      if (!def) return 'The file contains an unknown component type.';
      if (typeof k.id !== 'string' || !/^c\d+$/.test(k.id) || compIds.has(k.id)) return 'The file has a bad component id.';
      if (typeof k.name !== 'string' || !k.name || names.has(k.name.toLowerCase())) return 'The file has a missing or repeated component name.';
      if (!isInt(k.gx) || !isInt(k.gy)) return 'The file has a component without a grid position.';
      if ([0, 90, 180, 270].indexOf(k.rotation) < 0) return 'The file has a component with a bad rotation.';
      if (typeof k.value !== 'number' && typeof k.value !== 'string') return 'The file has a component without a value.';
      if (typeof k.value === 'number' && !Number.isFinite(k.value)) return 'The file has a component with a bad value.';
      compIds.add(k.id);
      names.add(k.name.toLowerCase());
      def.terminals.forEach((t) => ends.add(k.id + '.' + t.id));
    }
    const jIds = new Set();
    for (const j of d.junctions) {
      if (!j || typeof j.id !== 'string' || !/^j\d+$/.test(j.id) || jIds.has(j.id) || !isInt(j.gx) || !isInt(j.gy)) return 'The file has a bad junction.';
      jIds.add(j.id);
      ends.add(j.id);
    }
    const wIds = new Set();
    for (const w of d.wires) {
      if (!w || typeof w.id !== 'string' || !/^w\d+$/.test(w.id) || wIds.has(w.id)) return 'The file has a bad wire id.';
      if (!ends.has(w.from) || !ends.has(w.to) || w.from === w.to) return 'The file has a wire that is not attached to anything.';
      if (!Array.isArray(w.path) || w.path.length < 2 || !w.path.every((p) => p && isInt(p.x) && isInt(p.y))) return 'The file has a wire without a valid route.';
      wIds.add(w.id);
    }
    if (!isInt(d.nextId) || !isInt(d.nextWireId) || !isInt(d.nextJunctionId)) return 'The file is missing its id counters.';
    if (!d.counters || typeof d.counters !== 'object') return 'The file is missing its name counters.';
    return null;
  }

  // ---------- Put a snapshot back ----------
  function apply(d) {
    restoring = true;
    try {
      ctx.clearAll(); // empties DOM, model and results
      d.components.forEach((k) => {
        ctx.createComponent(k.type, k.gx, k.gy, { id: k.id, name: k.name, rotation: k.rotation, value: k.value, silent: true });
      });
      const c = Model.circuit;
      d.junctions.forEach((j) => c.junctions.push({ id: j.id, gx: j.gx, gy: j.gy, wires: [], terminals: [] }));
      d.wires.forEach((w) => {
        const wire = {
          id: w.id, from: w.from, to: w.to,
          fromType: Model.typeOf(w.from), toType: Model.typeOf(w.to),
          orientation: 'horizontal',
          path: w.path.map((p) => ({ x: p.x, y: p.y }))
        };
        wire.orientation = Model.pathOrientation(wire.path);
        c.wires.push(wire);
      });
      c.counters = Object.assign({}, d.counters);
      c.nextId = d.nextId;
      c.nextWireId = d.nextWireId;
      c.nextJunctionId = d.nextJunctionId;
      Model.commit();      // junction links + "circuit changed"
      ctx.renderWires();
    } finally {
      restoring = false;
    }
    pendingBefore = null;
    current = stateString();
  }

  // ---------- Recording changes ----------
  // Several changes made by one action (e.g. a junction and its wire) become one undo step.
  function settle() {
    if (restoring || gesture) return;
    if (pendingBefore !== null) {
      const now = stateString();
      if (now !== pendingBefore) {
        undoStack.push(pendingBefore);
        if (undoStack.length > LIMIT) undoStack.shift();
        redoStack = [];
        current = now;
      }
      pendingBefore = null;
    }
    refreshButtons();
  }

  function onModelChange() {
    if (restoring) return;
    if (pendingBefore === null) pendingBefore = current;
    setTimeout(settle, 0);
  }

  // ---------- Undo / Redo ----------
  function undo() {
    if (gesture) return;
    settle();
    if (!undoStack.length) { ctx.flash('Nothing to undo.'); return; }
    redoStack.push(current);
    apply(JSON.parse(undoStack.pop()));
    refreshButtons();
    ctx.flash('Undone.');
  }

  function redo() {
    if (gesture) return;
    settle();
    if (!redoStack.length) { ctx.flash('Nothing to redo.'); return; }
    undoStack.push(current);
    apply(JSON.parse(redoStack.pop()));
    refreshButtons();
    ctx.flash('Redone.');
  }

  function refreshButtons() {
    ctx.undoBtn.disabled = undoStack.length === 0;
    ctx.redoBtn.disabled = redoStack.length === 0;
  }

  // ---------- Save / Load ----------
  function save() {
    settle();
    const data = snapshot(Results.getState() === 'ok');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'circuit.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    ctx.flash('Circuit saved as circuit.json.');
  }

  function loadData(d) {
    settle();
    const before = current;
    apply(d);
    undoStack.push(before);          // loading can itself be undone
    if (undoStack.length > LIMIT) undoStack.shift();
    redoStack = [];
    refreshButtons();
    ctx.flash('Circuit loaded.');
    if (d.simulated && d.components.length) Results.run(); // same circuit, same answer as when it was saved
  }

  function loadFile(file) {
    if (!file) return;
    file.text().then((text) => {
      let d;
      try { d = JSON.parse(text); } catch (e) { UI.toast('That file is not a valid circuit file.'); return; }
      const problem = validate(d);
      if (problem) { UI.toast(problem); return; }
      if (ctx.isEmpty()) { loadData(d); return; }
      UI.openConfirm({
        title: 'Replace the circuit',
        message: 'The grid will be cleared and replaced by the saved circuit. Continue?',
        confirmLabel: 'Load',
        cancelLabel: 'Cancel',
        danger: true,
        onConfirm: () => loadData(d)
      });
    }).catch(() => UI.toast('That file could not be read.'));
  }

  // ---------- Start ----------
  function init(context) {
    ctx = context;
    current = stateString();
    Model.onChange(onModelChange);

    document.addEventListener('pointerdown', () => { gesture = true; }, true);
    const release = () => { if (gesture) { gesture = false; setTimeout(settle, 0); } };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('blur', release);

    ctx.undoBtn.addEventListener('click', undo);
    ctx.redoBtn.addEventListener('click', redo);
    ctx.saveBtn.addEventListener('click', save);
    ctx.loadBtn.addEventListener('click', () => {
      ctx.loadInput.value = '';      // choosing the same file again must still fire "change"
      ctx.loadInput.click();
    });
    ctx.loadInput.addEventListener('change', () => loadFile(ctx.loadInput.files[0]));

    document.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (UI.isModalOpen() || UI.isMenuOpen()) return;
      const tag = e.target.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
    });

    refreshButtons();
  }

  return { init: init, undo: undo, redo: redo, save: save, validate: validate };
})();
