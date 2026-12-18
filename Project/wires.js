/*
 * wires.js
 * Draws wires and junctions in an SVG layer under the components and handles all
 * wire interaction. All electrical data lives in model.js; this file changes it only
 * through Model functions and then calls render().
 *
 * HOW WIRING WORKS (LTspice style)
 *   Start:      press / click a component terminal, an existing junction or wire end,
 *               or click on the middle of an existing wire (that starts a branch).
 *   Place:      click an empty grid point. The segment is placed for good and its end
 *               becomes a junction, so you simply keep clicking to continue the wire.
 *   Finish:     click a terminal, a junction, or a wire (a branch junction is created
 *               there). Esc, right-click, Enter or a click on the last point ends the
 *               operation. Segments that were already placed stay.
 *   Shortcut:   press on a terminal, drag, release on another terminal: one wire,
 *               routed automatically.
 *   Corners:    segments are orthogonal. If the new point is not in line with the last
 *               one, a single right-angle turn is used; Space flips which way it turns.
 *
 * Wires are never re-routed when other wires are added. Only the wires attached to a
 * component that is moved or rotated follow it.
 */
const Wires = (function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const GRID = GRID_SIZE;
  const DRAG_THRESHOLD = 4;   // pixels of movement that make a press a drag
  const FRESH_MS = 900;       // how long a new junction is highlighted

  let ctx = null;             // set by init(): { ws, pointToCell, flash, refreshStatus, deselectComponent }
  let wireLayer, junctionLayer, previewLayer;
  let selectedId = null;      // selected wire id
  let wiring = null;          // wire operation in progress (see begin())
  let hotEl = null;           // terminal / junction currently highlighted as a target
  const fresh = new Map();    // junction id -> timer, for the "new junction" highlight

  function svgEl(name, attrs) {
    const el = document.createElementNS(SVG_NS, name);
    Object.keys(attrs || {}).forEach((k) => el.setAttribute(k, attrs[k]));
    return el;
  }

  function pathData(points) {
    return points.map((p, i) => (i ? 'L' : 'M') + p.x * GRID + ' ' + p.y * GRID).join(' ');
  }

  function init(context) {
    ctx = context;
    const svg = svgEl('svg', { class: 'wire-layer', 'aria-hidden': 'true' });
    wireLayer = svgEl('g');
    junctionLayer = svgEl('g');
    previewLayer = svgEl('g');
    svg.append(wireLayer, junctionLayer, previewLayer);
    ctx.ws.prepend(svg); // first child, so components are drawn above it
    render();
  }

  // ---------- Rendering ----------
  function render() {
    if (selectedId && !Model.getWire(selectedId)) selectedId = null;

    wireLayer.replaceChildren();
    junctionLayer.replaceChildren();

    // The selected wire is drawn last so it sits on top.
    const wires = Model.circuit.wires.slice().sort((a, b) => (a.id === selectedId) - (b.id === selectedId));
    wires.forEach((w) => {
      const g = svgEl('g', { class: 'wire' + (w.id === selectedId ? ' selected' : ''), 'data-id': w.id });
      const d = pathData(w.path);
      g.append(svgEl('path', { class: 'wire-line', d: d }), svgEl('path', { class: 'wire-hit', d: d, 'data-id': w.id }));
      wireLayer.appendChild(g);
    });

    /*
     * Junction look depends on how many wires meet there:
     *   3 or more -> filled dot (a real branch)
     *   1         -> small hollow square (a free end the user can continue from)
     *   2         -> a plain corner: invisible, except while a wire is being drawn
     * Every junction has an invisible hit circle so it can be clicked.
     */
    Model.circuit.junctions.forEach((j) => {
      const degree = Model.wiresAt(j.id).length;
      const kind = degree >= 3 ? 'branch' : degree <= 1 ? 'end' : 'corner';
      const cx = j.gx * GRID, cy = j.gy * GRID;
      const g = svgEl('g', {
        class: 'junction-g ' + kind + (fresh.has(j.id) ? ' new' : ''),
        'data-id': j.id
      });
      g.appendChild(svgEl('circle', { class: 'junction-halo', cx: cx, cy: cy, r: 8 }));
      if (kind === 'branch') g.appendChild(svgEl('circle', { class: 'junction', cx: cx, cy: cy, r: 4.5 }));
      else if (kind === 'end') g.appendChild(svgEl('rect', { class: 'endpoint', x: cx - 3.5, y: cy - 3.5, width: 7, height: 7 }));
      else g.appendChild(svgEl('circle', { class: 'corner-dot', cx: cx, cy: cy, r: 2.5 }));
      junctionLayer.appendChild(g);
    });

    // Terminals that have at least one wire are drawn filled.
    const used = new Set();
    Model.circuit.wires.forEach((w) => {
      used.add(w.from);
      used.add(w.to);
    });
    ctx.ws.querySelectorAll('.term').forEach((t) => {
      const comp = t.closest('.comp');
      t.classList.toggle('connected', used.has(comp.dataset.id + '.' + t.dataset.term));
    });
  }

  // Highlight a junction that was just created.
  function markFresh(id) {
    clearTimeout(fresh.get(id));
    fresh.set(id, setTimeout(() => {
      fresh.delete(id);
      const el = junctionLayer.querySelector('.junction-g[data-id="' + id + '"]');
      if (el) el.classList.remove('new');
    }, FRESH_MS));
  }

  // ---------- Selection and removal ----------
  function select(id) {
    if (id === selectedId) return;
    selectedId = id;
    if (id) ctx.deselectComponent();
    render();
    ctx.refreshStatus();
  }

  function deselect() {
    if (selectedId) {
      selectedId = null;
      render();
    }
  }

  function removeWire(id) {
    if (wiring) endOperation();
    if (!Model.removeWire(id)) return false;
    if (selectedId === id) selectedId = null;
    render();
    ctx.flash('Wire removed.');
    return true;
  }

  function removeSelected() {
    return selectedId ? removeWire(selectedId) : false;
  }

  // ---------- Hit testing ----------
  // What is under the mouse? A terminal, a junction, a spot on a wire, or nothing.
  function hitTest(e) {
    const t = document.elementFromPoint(e.clientX, e.clientY);
    if (!t || !ctx.ws.contains(t)) return null;

    const term = t.closest('.term');
    if (term) {
      const comp = term.closest('.comp');
      return { kind: 'node', id: comp.dataset.id + '.' + term.dataset.term, el: term };
    }
    const junction = t.closest('.junction-g');
    if (junction) return { kind: 'node', id: junction.dataset.id, el: junction };

    const wireEl = t.closest('.wire-hit');
    if (wireEl) {
      const wire = Model.getWire(wireEl.dataset.id);
      if (wire) {
        const c = ctx.pointToCell(e.clientX, e.clientY);
        return { kind: 'wirepoint', wireId: wire.id, cell: Model.nearestPointOnPath(wire.path, { x: c.gx, y: c.gy }) };
      }
    }
    return null;
  }

  /*
   * What does a click mean here? Falls back to the snapped grid cell, so a new point
   * can never be placed on top of an existing junction, terminal or wire without
   * connecting to it: { kind: 'node' | 'wirepoint' | 'free', ... }
   */
  function resolveTarget(e) {
    const hit = hitTest(e);
    if (hit) return hit;
    const c = ctx.pointToCell(e.clientX, e.clientY);
    const cell = { x: c.gx, y: c.gy };
    return Model.pointInfoAt(cell) || { kind: 'free', cell: cell };
  }

  // Position and exit direction of a wire start / end reference.
  function refPoint(ref) {
    if (ref.kind === 'node') return Model.getEndpoint(ref.id);
    const cell = ref.cell;
    return { x: cell.x, y: cell.y, dirX: 0, dirY: 0 };
  }

  // The same place as the anchor?
  function isAnchor(target) {
    if (wiring.anchor.kind === 'node') return target.kind === 'node' && target.id === wiring.anchor.id;
    return target.kind === 'wirepoint' && target.cell.x === wiring.anchor.cell.x && target.cell.y === wiring.anchor.cell.y;
  }

  // ---------- Routing ----------
  // Should the first leg of an L-shaped route be horizontal?
  function chooseHFirst(start, end) {
    if (wiring.hFirst !== null) return wiring.hFirst;                    // flipped with Space
    if (end.dirX || end.dirY) return end.dirX === 0;                     // arrive along the target terminal's axis
    if (start.dirX || start.dirY) return start.dirX !== 0;               // leave a terminal the way it points
    if (wiring.lastLeg) return wiring.lastLeg === 'v';                   // turn after the previous leg
    return Math.abs(end.x - start.x) >= Math.abs(end.y - start.y);       // longest leg first
  }

  function computeRoute(start, end) {
    const bothTerminals = (start.dirX || start.dirY) && (end.dirX || end.dirY);
    if (wiring.hFirst === null && bothTerminals) return Model.routePath(start, end); // quick terminal-to-terminal wire
    return Model.routeManual(start, end, chooseHFirst(start, end));
  }

  function lastLegOf(path) {
    const a = path[path.length - 2], b = path[path.length - 1];
    return a.y === b.y ? 'h' : 'v';
  }

  // ---------- Wire operation ----------
  function clearHot() {
    if (hotEl) hotEl.classList.remove('hot');
    hotEl = null;
  }

  function endOperation(message) {
    if (!wiring) return;
    wiring = null;
    previewLayer.replaceChildren();
    clearHot();
    ctx.ws.classList.remove('wiring');
    render(); // updates the free-end markers
    ctx.refreshStatus();
    if (message) ctx.flash(message);
  }

  // Esc / right-click / Enter. Segments that were already placed stay.
  function cancel(message) {
    if (!wiring) return;
    endOperation(message === undefined ? (wiring.placed ? 'Wire ended. The placed segments were kept.' : '') : message);
  }

  function begin(ref, e) {
    // Starting on a wire keeps that wire highlighted, so Delete can still remove it.
    selectedId = ref.kind === 'wirepoint' ? ref.wireId : null;
    ctx.deselectComponent();
    wiring = {
      anchor: ref,
      pressed: true,
      sx: e.clientX,
      sy: e.clientY,
      moved: false,
      placed: 0,          // segments placed in this operation
      hFirst: null,       // set by Space
      lastLeg: null,      // 'h' or 'v': direction of the last placed leg
      lastX: e.clientX,
      lastY: e.clientY,
      previewH: true
    };
    ctx.ws.classList.add('wiring');
    // A focused toolbar button would react to the Space key (flip corner), so release focus.
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    ctx.ws.setPointerCapture(e.pointerId); // keeps events coming even if the mouse moves fast
    e.preventDefault();
    render();
    updatePreview(e);
    ctx.refreshStatus();
  }

  function updatePreview(e) {
    const start = refPoint(wiring.anchor);
    if (!start) {
      endOperation('Wire cancelled: its start no longer exists.');
      return;
    }
    wiring.lastX = e.clientX;
    wiring.lastY = e.clientY;

    clearHot();
    const target = resolveTarget(e);
    const end = target.kind === 'free' ? { x: target.cell.x, y: target.cell.y, dirX: 0, dirY: 0 } : refPoint(target);
    const same = isAnchor(target) || (end.x === start.x && end.y === start.y);
    const hit = hitTest(e);
    if (hit && hit.el) {
      hotEl = hit.el;
      hotEl.classList.add('hot');
    }

    wiring.previewH = chooseHFirst(start, end);
    const state = target.kind === 'free' ? '' : same ? 'invalid' : 'valid';
    previewLayer.replaceChildren();
    if (!same) {
      previewLayer.appendChild(svgEl('path', { class: 'wire-preview ' + state, d: pathData(computeRoute(start, end)) }));
    }
    previewLayer.appendChild(svgEl('circle', { class: 'wire-anchor', cx: start.x * GRID, cy: start.y * GRID, r: 7 }));
    if (target.kind === 'free') {
      previewLayer.appendChild(svgEl('circle', { class: 'wire-cursor', cx: end.x * GRID, cy: end.y * GRID, r: 3 }));
    }
  }

  // Turn a start / end reference into a real connection id (splitting a wire if needed).
  function materialize(ref) {
    if (ref.kind === 'node') return ref.id;
    const before = Model.circuit.junctions.length;
    const id = Model.connectPointOnWire(ref.cell, ref.wireId);
    if (id && Model.circuit.junctions.length > before) markFresh(id);
    return id;
  }

  // Place a segment from the anchor to an empty grid point; the point becomes a junction.
  function placeSegment(cell) {
    const start = refPoint(wiring.anchor);
    if (!start) {
      endOperation('Wire cancelled: its start no longer exists.');
      return;
    }
    if (start.x === cell.x && start.y === cell.y) {
      cancel();
      return;
    }
    const from = materialize(wiring.anchor);
    if (!from) {
      endOperation('Wire cancelled: the wire it started from is gone.');
      return;
    }
    const startPoint = Model.getEndpoint(from);
    const path = computeRoute(startPoint, { x: cell.x, y: cell.y, dirX: 0, dirY: 0 });
    const to = Model.addJunction(cell.x, cell.y);
    markFresh(to);
    Model.addWire(from, to, path);

    wiring.anchor = { kind: 'node', id: to };
    wiring.placed += 1;
    wiring.hFirst = null;
    wiring.lastLeg = lastLegOf(path);
    selectedId = null;
    render();
    updatePreview({ clientX: wiring.lastX, clientY: wiring.lastY });
    ctx.refreshStatus();
  }

  // Connect the anchor to a terminal, junction or wire and end the operation.
  function finishConnection(target) {
    const placed = wiring.placed;
    const from = materialize(wiring.anchor);
    const to = from ? materialize(target) : null;
    const reason = Model.canConnect(from, to);
    if (reason) {
      endOperation(placed ? 'Wire rejected: ' + reason + ' The placed segments were kept.' : 'Wire rejected: ' + reason);
      return;
    }
    const path = computeRoute(Model.getEndpoint(from), Model.getEndpoint(to));
    Model.addWire(from, to, path);
    render();
    endOperation('Connected ' + Model.describeEndpoint(from) + ' to ' + Model.describeEndpoint(to) + '.');
  }

  // A click (or release after a drag) while a wire operation is active.
  function clickWhileWiring(target) {
    if (target.kind === 'free') {
      placeSegment(target.cell);
    } else if (isAnchor(target)) {
      cancel(); // clicking the active point again ends the wire (like a double-click)
    } else {
      finishConnection(target);
    }
  }

  // ---------- Pointer events (called from script.js; return true when handled) ----------
  function handlePointerDown(e) {
    if (e.button !== 0) return false;

    if (wiring && !wiring.pressed) {
      e.preventDefault();
      clickWhileWiring(resolveTarget(e));
      return true;
    }

    const target = e.target;
    const term = target.closest && target.closest('.term');
    if (term) {
      const comp = term.closest('.comp');
      begin({ kind: 'node', id: comp.dataset.id + '.' + term.dataset.term }, e);
      return true;
    }
    const junction = target.closest && target.closest('.junction-g');
    if (junction) {
      begin({ kind: 'node', id: junction.dataset.id }, e);
      return true;
    }
    if (target.closest && target.closest('.wire-hit')) {
      const hit = hitTest(e);
      if (hit && hit.kind === 'wirepoint') {
        begin(hit, e); // a click on a wire starts a branch from that spot
        return true;
      }
    }
    return false;
  }

  function handlePointerMove(e) {
    if (!wiring) return false;
    if (wiring.pressed && !wiring.moved &&
        Math.hypot(e.clientX - wiring.sx, e.clientY - wiring.sy) > DRAG_THRESHOLD) {
      wiring.moved = true;
    }
    updatePreview(e);
    return true;
  }

  function handlePointerUp(e) {
    if (!wiring || !wiring.pressed) return false;
    wiring.pressed = false;
    if (!wiring.moved) {
      ctx.refreshStatus(); // a plain click: keep the wire open and wait for the next click
      return true;
    }
    clickWhileWiring(resolveTarget(e));
    return true;
  }

  function handlePointerCancel() {
    if (wiring && wiring.pressed) cancel('');
  }

  // Space: flip which way the next corner turns.
  function flip() {
    if (!wiring) return;
    wiring.hFirst = !wiring.previewH;
    updatePreview({ clientX: wiring.lastX, clientY: wiring.lastY });
  }

  // Back to a clean state (Remove All).
  function reset() {
    if (wiring) {
      wiring = null;
      previewLayer.replaceChildren();
      clearHot();
      ctx.ws.classList.remove('wiring');
    }
    fresh.forEach((timer) => clearTimeout(timer));
    fresh.clear();
    selectedId = null;
    render();
    ctx.refreshStatus();
  }

  // Text for the status bar while wiring or when a wire is selected (or null).
  function statusText() {
    if (wiring) {
      if (wiring.pressed) {
        return 'Drawing a wire. Release on a terminal, junction or wire to connect, or on a grid point to place a segment.';
      }
      if (wiring.placed === 0) {
        return 'Wire started. Click a grid point to place a segment, or a terminal or wire to connect. Space flips the corner. Esc cancels.';
      }
      return wiring.placed + (wiring.placed === 1 ? ' segment' : ' segments') +
        ' placed. Keep clicking grid points, or click a terminal or wire to finish. Space flips the corner. Esc or double-click ends here.';
    }
    if (selectedId) return 'Wire selected. Press Delete to remove it, or right-click for options.';
    return null;
  }

  return {
    init: init,
    render: render,
    select: select,
    deselect: deselect,
    removeWire: removeWire,
    removeSelected: removeSelected,
    cancel: cancel,
    flip: flip,
    reset: reset,
    isWiring: () => wiring !== null,
    getSelectedId: () => selectedId,
    statusText: statusText,
    handlePointerDown: handlePointerDown,
    handlePointerMove: handlePointerMove,
    handlePointerUp: handlePointerUp,
    handlePointerCancel: handlePointerCancel
  };
})();
