/*
 * importer.js
 * "Upload" button: the user picks a picture (snip) of a circuit and the same circuit is
 * rebuilt on the grid. Everything happens inside the browser (see scanner.js): no network,
 * no external service.
 *
 *   1. Scanner.scan(file) reads the picture and returns parts (type, name, value, position,
 *      which side terminal "a" is on) and nets (lists of pins that are wired together).
 *   2. The result is validated (bad values are replaced by defaults).
 *   3. Parts are placed on the grid with the same relative layout as the picture, then
 *      every net is wired (two pins: one wire; more: a junction with one wire per pin).
 */
const Importer = (function () {
  'use strict';

  const MIN_SPACING = 10;                // closest two parts may be this many grid cells apart
  const MAX_SPAN_X = 105;                // layout limits in grid cells (workspace is 120 x 80)
  const MAX_SPAN_Y = 66;
  const ORIGIN = 8;                      // grid margin kept free around the circuit
  const SIDE_TO_ROTATION = { left: 0, up: 90, right: 180, down: 270 };         // terminal "a" side
  const GROUND_ROTATION = { up: 0, right: 90, down: 180, left: 270 };          // side of the wire
  const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,11}$/;

  let ctx = null;
  let busy = false;

  const $ = (id) => document.getElementById(id);

  function setBusy(on) {
    busy = on;
    ctx.button.disabled = on;
    $('uploadLabel').textContent = on ? 'Reading\u2026' : 'Upload';
  }

  function showError(message) {
    Results.showBanner('Upload failed: ' + message, []);
    ctx.flash('Upload failed.');
  }

  // ---------- Validation ----------
  function cleanValue(def, type, raw) {
    if (type === 'switch') return raw === 'closed' ? 'closed' : raw === 'open' ? 'open' : undefined;
    if (!def.edit || def.edit.options) return undefined;
    const v = typeof raw === 'number' ? raw : parseFloat(raw);
    if (!Number.isFinite(v)) return undefined;
    if (def.edit.rule === 'positive' && v <= 0) return undefined;
    if ((type === 'diode' || type === 'led') && v > 10) return undefined;
    return v;
  }

  function cleanSpec(raw) {
    const parts = [];
    (raw.components || []).forEach((c) => {
      const def = COMPONENT_DEFS[c.type];
      if (!def || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return;
      const rotationMap = c.type === 'ground' ? GROUND_ROTATION : SIDE_TO_ROTATION;
      parts.push({
        key: String(c.key),
        type: c.type,
        x: c.x,
        y: c.y,
        name: c.name && NAME_PATTERN.test(c.name) ? c.name : '',
        rotation: rotationMap[c.a_side] || 0,
        value: cleanValue(def, c.type, c.value)
      });
    });
    return { parts: parts, nets: raw.nets || [] };
  }

  // ---------- Layout ----------
  // Grid footprint of a part (cells it covers around its centre).
  function footprint(type, rotation) {
    return type === 'ground' ? { hx: 2, hy: 1 } : { hx: 2, hy: 2 }; // roomy: parts are 4 x 2 cells, op amp 4 x 3
  }

  function layout(parts) {
    const xs = parts.map((p) => p.x), ys = parts.map((p) => p.y);
    const minX = Math.min.apply(null, xs), minY = Math.min.apply(null, ys);
    const spanX = Math.max.apply(null, xs) - minX, spanY = Math.max.apply(null, ys) - minY;

    let minDist = Infinity;
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        minDist = Math.min(minDist, Math.hypot(parts[i].x - parts[j].x, parts[i].y - parts[j].y));
      }
    }
    let k = Number.isFinite(minDist) && minDist > 0 ? MIN_SPACING / minDist : 0.05;
    if (spanX > 0) k = Math.min(k, MAX_SPAN_X / spanX);
    if (spanY > 0) k = Math.min(k, MAX_SPAN_Y / spanY);

    const taken = new Set();
    const mark = (gx, gy, fp) => {
      for (let dx = -fp.hx; dx <= fp.hx; dx++) for (let dy = -fp.hy; dy <= fp.hy; dy++) taken.add((gx + dx) + ',' + (gy + dy));
    };
    const free = (gx, gy, fp) => {
      for (let dx = -fp.hx; dx <= fp.hx; dx++) for (let dy = -fp.hy; dy <= fp.hy; dy++) if (taken.has((gx + dx) + ',' + (gy + dy))) return false;
      return true;
    };

    parts.forEach((p) => {
      const fp = footprint(p.type, p.rotation);
      const wantX = Math.round((p.x - minX) * k) + ORIGIN;
      const wantY = Math.round((p.y - minY) * k) + ORIGIN;
      let spot = null;
      for (let r = 0; r <= 30 && !spot; r++) {
        for (let dx = -r; dx <= r && !spot; dx++) {
          for (let dy = -r; dy <= r && !spot; dy++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
            if (free(wantX + dx, wantY + dy, fp)) spot = { gx: wantX + dx, gy: wantY + dy };
          }
        }
      }
      spot = spot || { gx: wantX, gy: wantY };
      p.gx = spot.gx;
      p.gy = spot.gy;
      mark(p.gx, p.gy, fp);
    });
    return taken;
  }

  // ---------- Build the circuit on the grid ----------
  function freeJunctionCell(near, taken) {
    for (let r = 0; r <= 12; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const cell = { x: near.x + dx, y: near.y + dy };
          if (cell.x < 3 || cell.y < 3) continue;
          if (taken.has(cell.x + ',' + cell.y)) continue;
          if (Model.pointInfoAt(cell)) continue;
          return cell;
        }
      }
    }
    return near;
  }

  function build(spec) {
    const taken = layout(spec.parts);
    const byKey = new Map();

    spec.parts.forEach((p) => {
      const def = COMPONENT_DEFS[p.type];
      const name = p.name && !Model.nameInUse(p.name) ? p.name : Model.uniqueName(def.prefix);
      const comp = ctx.createComponent(p.type, p.gx, p.gy, {
        name: name,
        rotation: p.rotation,
        value: p.value,
        silent: true
      });
      byKey.set(p.key, comp);
    });

    const resolvePin = (text) => {
      const dot = text.lastIndexOf('.');
      if (dot < 1) return null;
      const comp = byKey.get(text.slice(0, dot));
      const pin = text.slice(dot + 1).toLowerCase();
      if (!comp || (pin !== 'a' && pin !== 'b' && pin !== 'c')) return null;
      return comp.terminals.find((q) => q.key === pin) || null;
    };

    let wireCount = 0;
    spec.nets.forEach((net) => {
      const seen = new Set();
      const pins = [];
      net.forEach((text) => {
        const t = resolvePin(String(text));
        if (t && !seen.has(t.id)) { seen.add(t.id); pins.push(t); }
      });
      if (pins.length < 2) return;

      if (pins.length === 2) {
        if (!Model.canConnect(pins[0].id, pins[1].id)) { Model.addWire(pins[0].id, pins[1].id); wireCount++; }
        return;
      }
      const cx = Math.round(pins.reduce((s, t) => s + t.gx, 0) / pins.length);
      const cy = Math.round(pins.reduce((s, t) => s + t.gy, 0) / pins.length);
      const cell = freeJunctionCell({ x: cx, y: cy }, taken);
      const junction = Model.addJunction(cell.x, cell.y);
      pins.forEach((t) => { Model.addWire(t.id, junction); wireCount++; });
    });

    ctx.renderWires();
    return { parts: spec.parts.length, wires: wireCount };
  }

  // ---------- Flow ----------
  async function process(file) {
    setBusy(true);
    ctx.flash('Reading the picture\u2026');
    try {
      await new Promise((resolve) => setTimeout(resolve, 30)); // let the button repaint first
      const raw = await Scanner.scan(file);
      const spec = cleanSpec(raw);
      if (spec.parts.length === 0) throw new Error('No circuit components were found in the picture.');
      if (!ctx.isEmpty()) ctx.clearAll();
      Results.hideBanner();
      const made = build(spec);
      ctx.flash('Built ' + made.parts + ' components and ' + made.wires + ' wires from the picture.');
      if (raw.warnings && raw.warnings.length) UI.toast(raw.warnings.join(' '));
    } catch (e) {
      showError(e.message || 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  function onFileChosen(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) { showError('Please choose a picture file (PNG, JPG, ...).'); return; }
    if (ctx.isEmpty()) { process(file); return; }
    UI.openConfirm({
      title: 'Replace the circuit',
      message: 'The grid will be cleared and replaced by the circuit from the picture. Continue?',
      confirmLabel: 'Replace',
      cancelLabel: 'Cancel',
      danger: true,
      onConfirm: () => process(file)
    });
  }

  function init(context) {
    ctx = context;
    Model.onChange(() => { if (!busy) Results.hideBanner(); }); // an upload error goes away once the circuit is edited
    ctx.button.addEventListener('click', () => {
      if (busy) return;
      ctx.input.value = '';               // choosing the same file again must still fire "change"
      ctx.input.click();                  // the normal "browse a file" window
    });
    ctx.input.addEventListener('change', () => onFileChosen(ctx.input.files[0]));
  }

  return { init: init };
})();
