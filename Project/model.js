/*
 * model.js
 * The circuit data model. Pure data and geometry: nothing here touches the DOM,
 * so the simulator and the animation can read it directly.
 *
 *   circuit.components[]  { id, type, name, gx, gy, rotation, value, unit, terminals[] }
 *   terminal              { id, key, name, gx, gy, dirX, dirY }          id = "<componentId>.<key>"
 *   circuit.wires[]       { id, from, to, fromType, toType, orientation, path[] }
 *                           from / to = a terminal id or a junction id
 *   circuit.junctions[]   { id, gx, gy, wires[], terminals[] }
 *                           wires = ids of the wire segments that end here,
 *                           terminals = ids of the component terminals wired directly to it
 *   circuit.simulation    latest solver result (set by results.js)
 *
 * Electrical connectivity comes ONLY from wire endpoints (from / to):
 *   - A wire segment connects the two things at its ends (a terminal or a junction).
 *   - Segments that share a junction id are electrically connected.
 *   - Junctions are placed by the user (every point where a wire is placed or
 *     branched) and stay until their wires are removed.
 *   - Two wires that merely cross are NOT connected.
 * Wire paths are lists of grid cells {x, y}; they are for drawing only, never for connectivity.
 */
const Model = (function () {
  'use strict';

  const circuit = {
    components: [],
    wires: [],
    junctions: [],
    counters: {},       // per-prefix counters for default names (R1, R2, ...)
    nextId: 1,          // component ids: c1, c2, ...
    nextWireId: 1,      // wire ids: w1, w2, ...
    nextJunctionId: 1   // junction ids: j1, j2, ...
  };
  window.circuit = circuit;

  // Anything that wants to know when the circuit changes (e.g. to mark simulation
  // results as outdated) registers here. touch() is called after every change.
  const changeListeners = [];
  const onChange = (fn) => { changeListeners.push(fn); };
  const touch = () => { changeListeners.forEach((fn) => fn()); };

  // ---------- Lookups ----------
  const typeOf = (id) => (id.charAt(0) === 'j' ? 'junction' : 'terminal');
  const getComponent = (id) => circuit.components.find((c) => c.id === id) || null;
  const getWire = (id) => circuit.wires.find((w) => w.id === id) || null;
  const getJunction = (id) => circuit.junctions.find((j) => j.id === id) || null;

  function getTerminal(id) {
    const comp = getComponent(id.split('.')[0]);
    return comp ? comp.terminals.find((t) => t.id === id) || null : null;
  }

  // Position and exit direction of a wire endpoint (terminal or junction).
  function getEndpoint(id) {
    if (typeOf(id) === 'junction') {
      const j = getJunction(id);
      return j ? { id: id, x: j.gx, y: j.gy, dirX: 0, dirY: 0 } : null;
    }
    const t = getTerminal(id);
    return t ? { id: id, x: t.gx, y: t.gy, dirX: t.dirX, dirY: t.dirY } : null;
  }

  function describeEndpoint(id) {
    if (typeOf(id) === 'junction') return 'a junction';
    const comp = getComponent(id.split('.')[0]);
    const t = getTerminal(id);
    return comp && t ? comp.name + ' (' + t.name + ')' : id;
  }

  // ---------- Terminals ----------
  // Rotate a vector by 90 degrees clockwise, `rotation / 90` times (screen coordinates).
  function rotateVec(x, y, rotation) {
    let turns = ((Math.round(rotation / 90) % 4) + 4) % 4;
    while (turns-- > 0) {
      const t = x;
      x = -y;
      y = t;
    }
    return { x: x + 0, y: y + 0 }; // "+ 0" turns -0 into 0
  }

  // Recompute absolute terminal positions from the component's position and rotation.
  function updateTerminals(comp) {
    const def = COMPONENT_DEFS[comp.type];
    comp.terminals = def.terminals.map((t) => {
      const o = rotateVec(t.x, t.y, comp.rotation);
      const d = rotateVec(t.dirX, t.dirY, comp.rotation);
      return {
        id: comp.id + '.' + t.id,
        key: t.id,
        name: t.name,
        gx: comp.gx + o.x,
        gy: comp.gy + o.y,
        dirX: d.x,
        dirY: d.y
      };
    });
  }

  // ---------- Names ----------
  function nameInUse(name, exceptId) {
    const wanted = name.toLowerCase();
    return circuit.components.some((c) => c.id !== exceptId && c.name.toLowerCase() === wanted);
  }

  // Next free default name for a prefix: R1, R2, ... (skips names already taken)
  function uniqueName(prefix) {
    let n = circuit.counters[prefix] || 0;
    let name;
    do {
      n += 1;
      name = prefix + n;
    } while (nameInUse(name));
    circuit.counters[prefix] = n;
    return name;
  }

  // ---------- Geometry ----------
  // Drop repeated points and middle points of straight runs.
  function simplify(points) {
    const out = [];
    points.forEach((p) => {
      const last = out[out.length - 1];
      if (!last || last.x !== p.x || last.y !== p.y) out.push({ x: p.x, y: p.y });
    });
    // Remove middle points of straight runs, but keep points where the path turns back on itself.
    for (let i = 1; i < out.length - 1; ) {
      const a = out[i - 1], b = out[i], c = out[i + 1];
      const sameX = a.x === b.x && b.x === c.x;
      const sameY = a.y === b.y && b.y === c.y;
      const forward = sameX ? (b.y - a.y) * (c.y - b.y) >= 0 : sameY ? (b.x - a.x) * (c.x - b.x) >= 0 : false;
      if (forward) out.splice(i, 1);
      else i += 1;
    }
    return out;
  }

  /*
   * Orthogonal route between two endpoints {x, y, dirX, dirY}.
   * Uses only horizontal and vertical segments on grid points, and leaves a
   * terminal in its exit direction where possible.
   */
  function routePath(s, e) {
    const S = { x: s.x, y: s.y };
    const E = { x: e.x, y: e.y };
    const sdx = s.dirX || 0, sdy = s.dirY || 0;
    const edx = e.dirX || 0, edy = e.dirY || 0;

    if (S.x === E.x || S.y === E.y) return simplify([S, E]);

    // Target is behind the start terminal: step out one cell, then turn toward it
    // so the wire does not cut back through the component.
    if ((E.x - S.x) * sdx + (E.y - S.y) * sdy < 0) {
      const first = { x: S.x + sdx, y: S.y + sdy };
      const turnX = sdx === 0 ? Math.sign(E.x - first.x) : 0;
      const turnY = sdy === 0 ? Math.sign(E.y - first.y) : 0;
      const rest = routePath({ x: first.x, y: first.y, dirX: turnX, dirY: turnY }, e);
      return simplify([S].concat(rest));
    }

    const sH = sdx !== 0, sV = sdy !== 0;
    const eH = edx !== 0, eV = edy !== 0;
    let pts;
    if (sH && eH) {
      const mx = Math.round((S.x + E.x) / 2);
      pts = [S, { x: mx, y: S.y }, { x: mx, y: E.y }, E];
    } else if (sV && eV) {
      const my = Math.round((S.y + E.y) / 2);
      pts = [S, { x: S.x, y: my }, { x: E.x, y: my }, E];
    } else if (sH) {
      pts = [S, { x: E.x, y: S.y }, E];
    } else if (sV) {
      pts = [S, { x: S.x, y: E.y }, E];
    } else if (eH) {
      pts = [S, { x: S.x, y: E.y }, E];
    } else if (eV) {
      pts = [S, { x: E.x, y: S.y }, E];
    } else if (Math.abs(E.x - S.x) >= Math.abs(E.y - S.y)) {
      pts = [S, { x: E.x, y: S.y }, E];
    } else {
      pts = [S, { x: S.x, y: E.y }, E];
    }
    return simplify(pts);
  }

  // Index of the path segment that contains the grid cell, or -1.
  function segmentIndex(path, c) {
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], b = path[i + 1];
      if (a.x === b.x && c.x === a.x && c.y >= Math.min(a.y, b.y) && c.y <= Math.max(a.y, b.y)) return i;
      if (a.y === b.y && c.y === a.y && c.x >= Math.min(a.x, b.x) && c.x <= Math.max(a.x, b.x)) return i;
    }
    return -1;
  }

  // Grid point on the path that is closest to the given cell.
  function nearestPointOnPath(path, c) {
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], b = path[i + 1];
      const p = a.x === b.x
        ? { x: a.x, y: Math.min(Math.max(c.y, Math.min(a.y, b.y)), Math.max(a.y, b.y)) }
        : { x: Math.min(Math.max(c.x, Math.min(a.x, b.x)), Math.max(a.x, b.x)), y: a.y };
      const d = (p.x - c.x) * (p.x - c.x) + (p.y - c.y) * (p.y - c.y);
      if (d < bestDist) {
        bestDist = d;
        best = p;
      }
    }
    return best || { x: path[0].x, y: path[0].y };
  }

  // ---------- Wires ----------
  // 'horizontal', 'vertical' or 'orthogonal' (has both kinds of legs)
  function pathOrientation(path) {
    let h = false, v = false;
    for (let i = 0; i < path.length - 1; i++) {
      if (path[i].y === path[i + 1].y) h = true;
      else v = true;
    }
    return h && v ? 'orthogonal' : v ? 'vertical' : 'horizontal';
  }

  function setPath(w, path) {
    w.path = simplify(path);
    w.orientation = pathOrientation(w.path);
  }

  // Automatic route between the current endpoint positions (used when a part moves).
  function rerouteWire(w) {
    const s = getEndpoint(w.from);
    const e = getEndpoint(w.to);
    if (s && e) setPath(w, routePath(s, e));
  }

  /*
   * Manual orthogonal route: a straight line if the two points are aligned,
   * otherwise one right-angle turn. hFirst chooses whether the first leg is horizontal.
   */
  function routeManual(s, e, hFirst) {
    const S = { x: s.x, y: s.y };
    const E = { x: e.x, y: e.y };
    if (S.x === E.x || S.y === E.y) return simplify([S, E]);
    return simplify(hFirst ? [S, { x: E.x, y: S.y }, E] : [S, { x: S.x, y: E.y }, E]);
  }

  // Keep each junction's list of wires / terminals up to date (stored in the model).
  function refreshJunctionLinks() {
    circuit.junctions.forEach((j) => {
      j.wires = [];
      j.terminals = [];
    });
    circuit.wires.forEach((w) => {
      [[w.from, w.to], [w.to, w.from]].forEach((pair) => {
        const j = getJunction(pair[0]);
        if (!j) return;
        j.wires.push(w.id);
        if (typeOf(pair[1]) === 'terminal') j.terminals.push(pair[1]);
      });
    });
  }

  // Called after every change to wires / junctions / components.
  function commit() {
    refreshJunctionLinks();
    touch();
  }

  const wiresAt = (endpointId) => circuit.wires.filter((w) => w.from === endpointId || w.to === endpointId);

  // Returns an error message if the two endpoints cannot be joined, otherwise null.
  function canConnect(a, b) {
    if (!a || !b) return 'That wire needs two valid ends.';
    if (a === b) return 'A wire needs two different connection points.';
    if (!getEndpoint(a) || !getEndpoint(b)) return 'One end of that wire no longer exists.';
    const dup = circuit.wires.some((w) => (w.from === a && w.to === b) || (w.from === b && w.to === a));
    if (dup) return 'Those two points are already connected by a wire.';
    return null;
  }

  // Add a wire segment. Without an explicit path it is routed automatically.
  function addWire(from, to, path) {
    const w = {
      id: 'w' + circuit.nextWireId++,
      from: from,
      to: to,
      fromType: typeOf(from),
      toType: typeOf(to),
      orientation: 'horizontal',
      path: []
    };
    if (path) setPath(w, path);
    else rerouteWire(w);
    circuit.wires.push(w);
    commit();
    return w;
  }

  // ---------- Junctions ----------
  const junctionAt = (cell) => circuit.junctions.find((j) => j.gx === cell.x && j.gy === cell.y) || null;

  // The junction at a grid cell; created if there is none yet. Returns its id.
  function addJunction(x, y) {
    let j = junctionAt({ x: x, y: y });
    if (!j) {
      j = { id: 'j' + circuit.nextJunctionId++, gx: x, gy: y, wires: [], terminals: [] };
      circuit.junctions.push(j);
      commit();
    }
    return j.id;
  }

  // Terminal at a grid cell, if any.
  function terminalAt(cell) {
    for (let i = 0; i < circuit.components.length; i++) {
      const t = circuit.components[i].terminals.find((q) => q.gx === cell.x && q.gy === cell.y);
      if (t) return t;
    }
    return null;
  }

  // Wire (other than those ending exactly here) passing through a grid cell, if any.
  function wireThrough(cell) {
    return circuit.wires.find((w) => segmentIndex(w.path, cell) >= 0) || null;
  }

  /*
   * What is already at this grid cell?
   *   { kind: 'node', id }                     a junction or terminal
   *   { kind: 'wirepoint', wireId, cell }      the middle of a wire
   *   null                                     nothing: free grid space
   * Used so that a new point can never silently overlap an existing connection.
   */
  function pointInfoAt(cell) {
    const j = junctionAt(cell);
    if (j) return { kind: 'node', id: j.id };
    const t = terminalAt(cell);
    if (t) return { kind: 'node', id: t.id };
    const w = wireThrough(cell);
    if (w) return { kind: 'wirepoint', wireId: w.id, cell: { x: cell.x, y: cell.y } };
    return null;
  }

  /*
   * Return a connection point for a spot on an existing wire.
   * If the spot is one of the wire's ends, that end is returned. Otherwise the
   * wire is split in two at that cell with a junction (the wire's drawn geometry
   * does not change) and the junction id is returned. Null if no wire is there.
   */
  function connectPointOnWire(cell, preferredWireId) {
    let w = getWire(preferredWireId);
    if (!w || segmentIndex(w.path, cell) < 0) w = wireThrough(cell);
    if (!w) return null;

    const s = getEndpoint(w.from);
    const e = getEndpoint(w.to);
    if (s && s.x === cell.x && s.y === cell.y) return w.from;
    if (e && e.x === cell.x && e.y === cell.y) return w.to;

    let j = junctionAt(cell);
    if (!j) {
      j = { id: 'j' + circuit.nextJunctionId++, gx: cell.x, gy: cell.y, wires: [], terminals: [] };
      circuit.junctions.push(j);
    }

    const i = segmentIndex(w.path, cell);
    const here = { x: cell.x, y: cell.y };
    const firstHalf = w.path.slice(0, i + 1).concat([here]);
    const secondHalf = [here].concat(w.path.slice(i + 1));

    const tail = {
      id: 'w' + circuit.nextWireId++,
      from: j.id,
      to: w.to,
      fromType: 'junction',
      toType: w.toType,
      orientation: 'horizontal',
      path: []
    };
    setPath(tail, secondHalf);
    w.to = j.id;
    w.toType = 'junction';
    setPath(w, firstHalf);
    circuit.wires.push(tail);
    commit();
    return j.id;
  }

  /*
   * Remove junctions that no wire uses any more. With cascade = true (used when a
   * component is removed) a wire that is left dangling at a junction is removed as
   * well, working back along the chain, so no orphan stubs stay behind.
   * Only the given junction ids are examined: other free wire ends are left alone.
   */
  function pruneJunctions(candidateIds, cascade) {
    const queue = candidateIds.slice();
    while (queue.length) {
      const id = queue.pop();
      const j = getJunction(id);
      if (!j) continue;
      const attached = wiresAt(id);
      if (attached.length === 0) {
        circuit.junctions.splice(circuit.junctions.indexOf(j), 1);
      } else if (attached.length === 1 && cascade) {
        const w = attached[0];
        circuit.wires.splice(circuit.wires.indexOf(w), 1);
        circuit.junctions.splice(circuit.junctions.indexOf(j), 1);
        const far = w.from === id ? w.to : w.from;
        if (typeOf(far) === 'junction') queue.push(far);
      }
    }
  }

  const junctionEnds = (wires) => {
    const ids = [];
    wires.forEach((w) => [w.from, w.to].forEach((e) => { if (typeOf(e) === 'junction') ids.push(e); }));
    return ids;
  };

  function removeWire(id) {
    const w = getWire(id);
    if (!w) return false;
    circuit.wires.splice(circuit.wires.indexOf(w), 1);
    pruneJunctions(junctionEnds([w]), false);
    commit();
    return true;
  }

  // Remove a component and every wire attached to one of its terminals.
  function removeComponent(id) {
    const comp = getComponent(id);
    if (!comp) return false;
    const prefix = id + '.';
    const attached = circuit.wires.filter((w) => w.from.indexOf(prefix) === 0 || w.to.indexOf(prefix) === 0);
    circuit.wires = circuit.wires.filter((w) => attached.indexOf(w) < 0);
    circuit.components.splice(circuit.components.indexOf(comp), 1);
    pruneJunctions(junctionEnds(attached), true);
    commit();
    return true;
  }

  // After a component moved or rotated: re-route the wires attached to it.
  function rerouteForComponent(comp) {
    const prefix = comp.id + '.';
    circuit.wires.forEach((w) => {
      if (w.from.indexOf(prefix) === 0 || w.to.indexOf(prefix) === 0) rerouteWire(w);
    });
  }

  // Back to an empty circuit (Remove All). Names and ids start again from 1.
  function reset() {
    circuit.components.length = 0;
    circuit.wires.length = 0;
    circuit.junctions.length = 0;
    circuit.counters = {};
    circuit.nextId = 1;
    circuit.nextWireId = 1;
    circuit.nextJunctionId = 1;
    circuit.simulation = null;
    touch();
  }

  return {
    circuit, typeOf, getComponent, getWire, getJunction, getTerminal, getEndpoint,
    describeEndpoint, rotateVec, updateTerminals, nameInUse, uniqueName,
    routePath, routeManual, nearestPointOnPath, canConnect, addWire, addJunction,
    junctionAt, terminalAt, pointInfoAt, connectPointOnWire, wiresAt, pathOrientation,
    removeWire, removeComponent, rerouteForComponent, pruneJunctions, reset,
    onChange, touch, commit
  };
})();
