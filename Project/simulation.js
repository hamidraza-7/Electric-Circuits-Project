/*
 * simulation.js
 * DC circuit solver using Modified Nodal Analysis (MNA).
 *
 * This file is pure mathematics. It never touches the DOM and never looks at
 * grid coordinates: it only reads component types, values, terminal ids,
 * wires (from / to) and junction ids from the circuit data model.
 *
 *   Simulation.solve(circuit)  ->  { status: 'ok', ... }  or  { status: 'error', message, details }
 *
 * HOW IT WORKS
 *   1. Validate component values and types.
 *   2. Node detection (union-find): terminals joined by wires / junctions form
 *      one node. All Ground symbols share the single reference node (GND).
 *      Component terminals are never merged "through" a component.
 *   3. Check for short circuits and conflicting ideal voltage sources, and for
 *      floating nodes (nodes with no DC path to ground).
 *   4. Build and solve the MNA system  [G B; C 0] [v; i] = [s; e]  with Gaussian
 *      elimination and partial pivoting. Diodes / LEDs make the system nonlinear,
 *      so then it is solved repeatedly with Newton-Raphson.
 *   5. Derive voltage, current and power of every component, and the current in every
 *      wire segment (for the animation).
 *
 * SIGN CONVENTIONS (the same everywhere)
 *   - Terminal 1 (key 'a') is the positive reference, terminal 2 (key 'b') the negative.
 *   - Component voltage  V = V(terminal 1) - V(terminal 2).
 *   - Component current  I is positive when it flows from terminal 1 to terminal 2
 *     THROUGH the component (passive sign convention).
 *   - Power P = V * I. Positive: the component absorbs power. Negative: it supplies power.
 *   - Voltage source: terminal 1 is "+", terminal 2 is "-". A source that drives a
 *     load therefore shows a NEGATIVE current and NEGATIVE power.
 *   - Current source: its internal current flows from terminal 1 ("in") to terminal 2
 *     ("out"), i.e. it pushes current into the node connected to terminal 2.
 *
 * COMPONENT MODELS (DC steady state)
 *   resistor          I = V / R
 *   DC voltage source ideal, V(1) - V(2) = value, current is an MNA unknown
 *   DC current source ideal, forces `value` from terminal 1 to terminal 2
 *   ground            reference node, 0 V
 *   switch            closed: ideal short (a 0 V source, so its current is solved)
 *                     open: ideal open circuit
 *   inductor          ideal short in DC steady state (a 0 V source, current is solved)
 *   capacitor         ideal open circuit, I = 0
 *   diode / LED       Shockley model  I = Is * (exp(V / Vt) - 1)  with a small parallel
 *                     Gmin. The stored "forward voltage" is the voltage at 10 mA, which
 *                     fixes Is. Solved with Newton-Raphson using SPICE-style junction
 *                     voltage limiting, an iteration limit and convergence checks.
 */
const Simulation = (function () {
  'use strict';

  const THERMAL_VOLTAGE = 0.025852;  // volts at 300 K
  const DIODE_REFERENCE_CURRENT = 0.01; // forward voltage is specified at this current (A)
  const MAX_FORWARD_VOLTAGE = 10;    // keeps exp() far from overflow
  const GMIN = 1e-12;                // tiny conductance across every diode (siemens)
  const MAX_ITERATIONS = 200;
  const EXP_ARGUMENT_LIMIT = 500;    // exp() argument above this is extended linearly
  const VOLTAGE_TOLERANCE = 1e-9;    // Newton convergence: absolute + relative
  const RELATIVE_TOLERANCE = 1e-9;
  const PIVOT_TOLERANCE = 1e-13;     // relative to the largest matrix entry
  const RESIDUAL_TOLERANCE = 1e-8;
  const OPAMP_RAIL = 12;             // op amp output limit in volts (+12 V / -12 V supply)
  const CURRENT_NOISE = 1e-12;      // currents below this (amps) count as zero

  const SUPPORTED_TYPES = [
    'vsource', 'isource', 'ground', 'opamp', 'resistor', 'capacitor', 'inductor', 'diode', 'led', 'switch'
  ];

  const MESSAGES = {
    empty: 'Simulation failed: There are no components to simulate.',
    noground: 'Simulation failed: No reference ground node was detected.',
    floating: 'Simulation failed: The circuit contains a floating node (no connection to ground).',
    unsupported: 'Simulation failed: This component is not yet supported by the DC solver.',
    short: 'Simulation failed: The voltage source is short-circuited.',
    conflict: 'Simulation failed: Conflicting ideal voltage sources were detected.',
    singular: 'Simulation failed: The circuit equations are singular or cannot be solved.',
    noconverge: 'Simulation failed: The solver did not converge.',
    wire: 'Simulation failed: A wire is connected to something that no longer exists.',
    internal: 'Simulation failed: An unexpected internal error occurred.'
  };

  // Stops the solver and reports a user-friendly error (caught in solve()).
  function fail(code, details, message) {
    throw { isSimError: true, code: code, message: message || MESSAGES[code], details: details || [] };
  }

  // 0 -> A, 25 -> Z, 26 -> AA, ...
  function letterLabel(index) {
    let n = index;
    let s = '';
    do {
      s = String.fromCharCode(65 + (n % 26)) + s;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return s;
  }

  // ---------- 1. Validation ----------
  function validateComponent(c) {
    const v = c.value;
    if (SUPPORTED_TYPES.indexOf(c.type) < 0) {
      fail('unsupported', [c.name + ' (' + c.type + ') cannot be simulated.']);
    }
    switch (c.type) {
      case 'resistor':
        if (!(typeof v === 'number' && Number.isFinite(v) && v > 0)) {
          fail('badvalue', [c.name + ' has resistance ' + v + '.'], 'Simulation failed: Resistance must be greater than zero.');
        }
        break;
      case 'capacitor':
        if (!(typeof v === 'number' && Number.isFinite(v) && v > 0)) {
          fail('badvalue', [c.name + ' has capacitance ' + v + '.'], 'Simulation failed: Capacitance must be greater than zero.');
        }
        break;
      case 'inductor':
        if (!(typeof v === 'number' && Number.isFinite(v) && v > 0)) {
          fail('badvalue', [c.name + ' has inductance ' + v + '.'], 'Simulation failed: Inductance must be greater than zero.');
        }
        break;
      case 'vsource':
        if (!(typeof v === 'number' && Number.isFinite(v))) {
          fail('badvalue', [c.name + ' has voltage ' + v + '.'], 'Simulation failed: The voltage source value must be a number.');
        }
        break;
      case 'isource':
        if (!(typeof v === 'number' && Number.isFinite(v))) {
          fail('badvalue', [c.name + ' has current ' + v + '.'], 'Simulation failed: The current source value must be a number.');
        }
        break;
      case 'diode':
      case 'led':
        if (!(typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= MAX_FORWARD_VOLTAGE)) {
          fail('badvalue', [c.name + ' has forward voltage ' + v + '.'],
            'Simulation failed: Forward voltage must be greater than zero and at most ' + MAX_FORWARD_VOLTAGE + ' V.');
        }
        break;
      case 'switch':
        if (v !== 'open' && v !== 'closed') {
          fail('badvalue', [c.name + ' has state ' + v + '.'], 'Simulation failed: A switch must be open or closed.');
        }
        break;
      default:
        break;
    }
    const wantedTerminals = c.type === 'opamp' ? 3 : 2;
    if (c.type !== 'ground' && (!c.terminals || c.terminals.length !== wantedTerminals)) {
      fail('wire', [c.name + ' has no valid terminals.']);
    }
  }

  // ---------- 2. Node detection (union-find) ----------
  function buildNodes(circuit) {
    const parent = new Map();
    const find = (x) => {
      let root = x;
      while (parent.get(root) !== root) root = parent.get(root);
      while (parent.get(x) !== root) {
        const next = parent.get(x);
        parent.set(x, root);
        x = next;
      }
      return root;
    };
    const union = (a, b) => {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    };

    circuit.components.forEach((c) => (c.terminals || []).forEach((t) => parent.set(t.id, t.id)));
    circuit.junctions.forEach((j) => parent.set(j.id, j.id));

    const wired = new Set(); // endpoints that have at least one wire
    circuit.wires.forEach((w) => {
      if (!parent.has(w.from) || !parent.has(w.to)) fail('wire', ['Wire ' + w.id + ' has a missing end.']);
      union(w.from, w.to);
      wired.add(w.from);
      wired.add(w.to);
    });

    // Every Ground symbol is the same reference node.
    const grounds = circuit.components.filter((c) => c.type === 'ground');
    if (grounds.length === 0) fail('noground', ['Add a Ground symbol and wire it into the circuit.']);
    grounds.forEach((g) => union(grounds[0].terminals[0].id, g.terminals[0].id));
    const refRoot = find(grounds[0].terminals[0].id);

    // Group endpoints by root. Order: GND first, then by first appearance in the component list.
    const byRoot = new Map();
    const order = [];
    const addToNode = (root, endpointId, isJunction) => {
      if (!byRoot.has(root)) {
        byRoot.set(root, { root: root, terminals: [], junctions: [] });
        order.push(root);
      }
      (isJunction ? byRoot.get(root).junctions : byRoot.get(root).terminals).push(endpointId);
    };
    byRoot.set(refRoot, { root: refRoot, terminals: [], junctions: [] });
    order.push(refRoot);
    circuit.components.forEach((c) => (c.terminals || []).forEach((t) => addToNode(find(t.id), t.id, false)));
    // A group of wires that touches no component terminal is not a node (it is just drawn wire).
    circuit.junctions.forEach((j) => { if (byRoot.has(find(j.id))) addToNode(find(j.id), j.id, true); });

    const nodes = order.map((root, i) => {
      const group = byRoot.get(root);
      const isGround = root === refRoot;
      return {
        id: 'N' + i,
        number: i,                       // 0 is the reference; matrix index is number - 1
        label: isGround ? 'GND' : 'Node ' + letterLabel(i - 1),
        isGround: isGround,
        terminals: group.terminals,
        junctions: group.junctions,
        voltage: 0
      };
    });
    const nodeByRoot = new Map(order.map((root, i) => [root, nodes[i]]));
    const nodeOf = (endpointId) => nodeByRoot.get(find(endpointId));

    return { nodes: nodes, nodeOf: nodeOf, wired: wired };
  }

  // ---------- 3. Linear algebra ----------
  // Gaussian elimination with partial pivoting. Returns x for A x = b, or null if singular.
  function solveLinear(A, b) {
    const N = b.length;
    const M = A.map((row, i) => row.concat([b[i]]));
    let scale = 0;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) scale = Math.max(scale, Math.abs(A[i][j]));
    const tiny = Math.max(scale, 1e-300) * PIVOT_TOLERANCE;

    for (let col = 0; col < N; col++) {
      let best = col;
      for (let r = col + 1; r < N; r++) if (Math.abs(M[r][col]) > Math.abs(M[best][col])) best = r;
      if (Math.abs(M[best][col]) < tiny) return null;
      if (best !== col) { const t = M[col]; M[col] = M[best]; M[best] = t; }
      for (let r = col + 1; r < N; r++) {
        const f = M[r][col] / M[col][col];
        if (f === 0) continue;
        for (let c = col; c <= N; c++) M[r][c] -= f * M[col][c];
      }
    }

    const x = new Array(N).fill(0);
    for (let r = N - 1; r >= 0; r--) {
      let s = M[r][N];
      for (let c = r + 1; c < N; c++) s -= M[r][c] * x[c];
      x[r] = s / M[r][r];
    }
    if (x.some((v) => !Number.isFinite(v))) return null;

    // Residual check: catches nearly singular systems that slipped past the pivot test.
    for (let i = 0; i < N; i++) {
      let sum = 0, mag = Math.abs(b[i]);
      for (let j = 0; j < N; j++) { sum += A[i][j] * x[j]; mag += Math.abs(A[i][j] * x[j]); }
      if (Math.abs(sum - b[i]) > RESIDUAL_TOLERANCE * mag + 1e-18) return null;
    }
    return x;
  }

  // ---------- Diode model ----------
  function makeDiode(forwardVoltage) {
    const vt = THERMAL_VOLTAGE;
    const Is = DIODE_REFERENCE_CURRENT / (Math.exp(forwardVoltage / vt) - 1);
    return { Is: Is, vt: vt, vcrit: vt * Math.log(vt / (Math.SQRT2 * Is)), v: 0 };
  }

  // Current and conductance at junction voltage v (exp is continued linearly past the limit).
  function diodeEval(d, v) {
    const arg = v / d.vt;
    let e, de;
    if (arg > EXP_ARGUMENT_LIMIT) {
      const em = Math.exp(EXP_ARGUMENT_LIMIT);
      e = em * (1 + arg - EXP_ARGUMENT_LIMIT);
      de = em;
    } else {
      e = Math.exp(arg);
      de = e;
    }
    return { i: d.Is * (e - 1), g: d.Is * de / d.vt };
  }

  // SPICE-style limiting of the junction voltage change between Newton steps.
  function limitJunction(vNew, vOld, d) {
    if (vNew > d.vcrit && Math.abs(vNew - vOld) > 2 * d.vt) {
      if (vOld > 0) {
        const arg = 1 + (vNew - vOld) / d.vt;
        return arg > 0 ? vOld + d.vt * Math.log(arg) : d.vcrit;
      }
      return d.vt * Math.log(vNew / d.vt);
    }
    return vNew;
  }

  /*
   * Current in every wire segment (used by the animation).
   *
   * The wires form a graph: junctions and component terminals are the vertices,
   * wire segments are the edges. Every component pushes its current into / out of the
   * wire graph at its terminals (a current that flows a -> b through a component
   * leaves the wires at terminal a and re-enters them at terminal b). Kirchhoff's
   * current law then fixes the current in every segment of a tree-shaped network:
   * each segment carries the sum of the currents entering the part of the network
   * beyond it. The result is positive when the current flows along the segment from
   * its `from` end to its `to` end. If wires are drawn in a closed loop the split of
   * current around the loop cannot be determined (the wires have no resistance), so
   * the segments that close a loop are given 0.
   */
  function computeWireCurrents(circuit, componentResults, comps) {
    const injection = new Map();
    const byId = new Map(comps.map((c) => [c.id, c]));
    componentResults.forEach((r) => {
      const c = byId.get(r.id);
      if (c.type === 'opamp') {
        injection.set(c.terminals[2].id, r.current); // the output terminal supplies the current
        return;
      }
      injection.set(c.terminals[0].id, -r.current);
      injection.set(c.terminals[1].id, r.current);
    });
    const groundTerminals = new Set(comps.filter((c) => c.type === 'ground').map((c) => c.terminals[0].id));

    const adjacent = new Map(); // vertex -> [{ wire, other }]
    const link = (a, b, wire) => {
      if (!adjacent.has(a)) adjacent.set(a, []);
      adjacent.get(a).push({ wire: wire, other: b });
    };
    circuit.wires.forEach((w) => { link(w.from, w.to, w); link(w.to, w.from, w); });

    const currents = {};
    circuit.wires.forEach((w) => { currents[w.id] = 0; });

    const visited = new Set();
    adjacent.forEach((_, start) => {
      if (visited.has(start)) return;

      // Breadth-first spanning tree of this connected group of wires.
      const order = [start];
      const parentEdge = new Map([[start, null]]);
      visited.add(start);
      for (let i = 0; i < order.length; i++) {
        adjacent.get(order[i]).forEach((edge) => {
          if (!visited.has(edge.other)) {
            visited.add(edge.other);
            parentEdge.set(edge.other, { wire: edge.wire, parent: order[i] });
            order.push(edge.other);
          }
        });
      }

      // Net current entering the wires in this group. Whatever is left over flows to ground.
      const sum = new Map(order.map((v) => [v, injection.get(v) || 0]));
      const total = order.reduce((acc, v) => acc + sum.get(v), 0);
      const ground = order.find((v) => groundTerminals.has(v));
      if (ground) sum.set(ground, sum.get(ground) - total);

      for (let i = order.length - 1; i > 0; i--) {
        const v = order[i];
        const edge = parentEdge.get(v);
        const flowToParent = sum.get(v);          // current from v toward its parent
        currents[edge.wire.id] = edge.wire.from === v ? flowToParent : -flowToParent;
        sum.set(edge.parent, sum.get(edge.parent) + flowToParent);
      }
    });

    Object.keys(currents).forEach((id) => { if (Math.abs(currents[id]) < CURRENT_NOISE) currents[id] = 0; });
    return currents;
  }

  // ---------- Main entry point ----------
  function solve(circuit) {
    try {
      return runSolve(circuit);
    } catch (e) {
      if (e && e.isSimError) {
        return { status: 'error', stale: false, code: e.code, message: e.message, details: e.details || [], warnings: [] };
      }
      if (typeof console !== 'undefined') console.error(e); // for the developer only, never shown to the user
      return { status: 'error', stale: false, code: 'internal', message: MESSAGES.internal, details: [], warnings: [] };
    }
  }

  function runSolve(circuit) {
    const comps = circuit.components;
    if (comps.length === 0) fail('empty');
    comps.forEach(validateComponent);

    const net = buildNodes(circuit);
    const nodes = net.nodes;
    const idx = (node) => (node.isGround ? -1 : node.number - 1); // matrix row of a node

    // Elements = every simulated component with the nodes on its two terminals.
    const elements = comps
      .filter((c) => c.type !== 'ground')
      .map((c) => ({
        comp: c,
        type: c.type,
        na: net.nodeOf(c.terminals[0].id),
        nb: net.nodeOf(c.terminals[1].id),
        nc: c.type === 'opamp' ? net.nodeOf(c.terminals[2].id) : null  // op amp: in-, in+, out
      }));

    // Warnings: terminals that have no wire (the circuit still solves).
    const warnings = [];
    elements.forEach((el) => {
      const open = el.comp.terminals.filter((t) => !net.wired.has(t.id));
      if (open.length) warnings.push(el.comp.name + ' has an unconnected terminal (' + open.map((t) => t.name).join(', ') + ').');
    });

    // Elements that fix a voltage: sources, closed switches and inductors (0 V).
    const branches = [];
    elements.forEach((el) => {
      const isZero = (el.type === 'inductor') || (el.type === 'switch' && el.comp.value === 'closed');
      if (el.type === 'vsource' || isZero) {
        el.branchVoltage = el.type === 'vsource' ? el.comp.value : 0;
        if (el.na === el.nb) {
          if (el.type === 'vsource' && el.branchVoltage !== 0) {
            fail('short', [el.comp.name + ' has both terminals on the same node (' + el.na.label + ').']);
          }
          el.degenerate = true; // both ends on one node: carries no solvable current
        } else {
          branches.push(el);
        }
      }
    });

    // Short circuits and conflicting sources, found with a weighted union-find over potentials.
    const parent = nodes.map((n, i) => i);
    const offset = nodes.map(() => 0); // offset[i] = V(i) - V(parent[i])
    const wfind = (x) => {
      if (parent[x] === x) return x;
      const p = parent[x];
      const r = wfind(p);
      offset[x] += offset[p];
      parent[x] = r;
      return r;
    };
    branches.forEach((el) => {
      const p = el.na.number, q = el.nb.number, c = el.branchVoltage;
      const rp = wfind(p), rq = wfind(q);
      if (rp === rq) {
        const implied = offset[p] - offset[q];
        const tol = 1e-9 * Math.max(1, Math.abs(c), Math.abs(implied));
        if (Math.abs(implied - c) > tol) {
          if (implied === 0 || c === 0) {
            fail('short', [el.comp.name + ' forces ' + c + ' V across a path that is already a short circuit.']);
          }
          fail('conflict', [el.comp.name + ' disagrees with the other ideal voltage sources in the same loop.']);
        }
        fail('singular', [el.comp.name + ' is in a loop of ideal sources / inductors / closed switches. Its current cannot be determined.']);
      }
      parent[rp] = rq;
      offset[rp] = c - offset[p] + offset[q];
    });

    // Floating nodes: every node needs a DC path to ground.
    // DC conductive links: resistor, diode/LED, voltage source, closed switch, inductor.
    // Not links: capacitor, open switch, current source.
    const adjacent = nodes.map(() => []);
    elements.forEach((el) => {
      const conducts = el.type === 'resistor' || el.type === 'diode' || el.type === 'led' ||
        el.type === 'vsource' || el.type === 'inductor' || (el.type === 'switch' && el.comp.value === 'closed');
      if (conducts) {
        adjacent[el.na.number].push(el.nb.number);
        adjacent[el.nb.number].push(el.na.number);
      }
      if (el.type === 'opamp') {
        // The two inputs are held at the same voltage and the output is driven: for this
        // check all three nodes count as linked (the solver still rejects unsolvable circuits).
        [[el.na, el.nb], [el.nb, el.nc]].forEach((pair) => {
          adjacent[pair[0].number].push(pair[1].number);
          adjacent[pair[1].number].push(pair[0].number);
        });
      }
    });
    const seen = new Set([0]);
    const queue = [0];
    while (queue.length) {
      const n = queue.pop();
      adjacent[n].forEach((m) => { if (!seen.has(m)) { seen.add(m); queue.push(m); } });
    }
    const floating = nodes.filter((n) => !seen.has(n.number));
    if (floating.length) {
      fail('floating', floating.map((n) => {
        const parts = [];
        elements.forEach((el) => {
          if (el.na === n) parts.push(el.comp.name + ' (' + el.comp.terminals[0].name + ')');
          if (el.nb === n) parts.push(el.comp.name + ' (' + el.comp.terminals[1].name + ')');
        });
        return n.label + ' has no DC path to ground' + (parts.length ? ': ' + parts.join(', ') + '.' : '.');
      }));
    }

    // ---------- Build the MNA system ----------
    const n = nodes.length - 1;       // non-reference nodes
    const m = branches.length;        // voltage-source-like unknown currents
    const opamps = elements.filter((el) => el.type === 'opamp'); // one unknown output current each
    const size = n + m + opamps.length;
    const diodes = elements.filter((el) => el.type === 'diode' || el.type === 'led');
    diodes.forEach((el) => { el.model = makeDiode(el.comp.value); });

    function assemble() {
      const A = Array.from({ length: size }, () => new Array(size).fill(0));
      const b = new Array(size).fill(0);
      const addA = (i, j, v) => { if (i >= 0 && j >= 0) A[i][j] += v; };
      const addB = (i, v) => { if (i >= 0) b[i] += v; };
      const conductance = (na, nb, g) => {
        const i = idx(na), j = idx(nb);
        addA(i, i, g); addA(j, j, g); addA(i, j, -g); addA(j, i, -g);
      };

      elements.forEach((el) => {
        const i = idx(el.na), j = idx(el.nb);
        if (el.type === 'resistor') {
          conductance(el.na, el.nb, 1 / el.comp.value);
        } else if (el.type === 'isource') {
          // Internal current flows from terminal 1 to terminal 2: leaves node 1, enters node 2.
          addB(i, -el.comp.value);
          addB(j, el.comp.value);
        } else if (el.type === 'diode' || el.type === 'led') {
          const d = diodeEval(el.model, el.model.v);
          const g = d.g + GMIN;
          const ieq = d.i - d.g * el.model.v; // linearised: I = g*V + ieq
          conductance(el.na, el.nb, g);
          addB(i, -ieq);
          addB(j, ieq);
        }
      });

      branches.forEach((el, k) => {
        const row = n + k;
        const i = idx(el.na), j = idx(el.nb);
        addA(i, row, 1);  addA(j, row, -1);   // branch current leaves node 1, enters node 2
        addA(row, i, 1);  addA(row, j, -1);   // V(1) - V(2) = value
        b[row] = el.branchVoltage;
      });

      // Ideal op amp: unknown I = current flowing from the output node into the op amp.
      // KCL at the output node gets +I; the extra equation is V(in+) - V(in-) = 0.
      // A saturated op amp (el.sat = +1 / -1) instead holds its output at the supply rail.
      opamps.forEach((el, k) => {
        const row = n + m + k;
        addA(idx(el.nc), row, 1);
        if (el.sat) {
          addA(row, idx(el.nc), 1);
          b[row] = el.sat * OPAMP_RAIL;
        } else {
          addA(row, idx(el.nb), 1);
          addA(row, idx(el.na), -1);
        }
      });
      return { A: A, b: b };
    }

    // ---------- Solve (once for linear circuits, Newton-Raphson for diodes) ----------
    let x = [];
    let iterations = 1;
    function solveSystem() {
      if (size === 0) return;
      if (diodes.length === 0) {
        const sys = assemble();
        x = solveLinear(sys.A, sys.b);
        if (!x) fail('singular');
      } else {
        let previous = null;
        let converged = false;
        iterations = 0;
        while (iterations < MAX_ITERATIONS && !converged) {
          iterations += 1;
          const sys = assemble();
          x = solveLinear(sys.A, sys.b);
          if (!x) fail('singular');

          let limited = false;
          let diodeSettled = true;
          diodes.forEach((el) => {
            const va = idx(el.na) >= 0 ? x[idx(el.na)] : 0;
            const vb = idx(el.nb) >= 0 ? x[idx(el.nb)] : 0;
            const raw = va - vb;
            const next = limitJunction(raw, el.model.v, el.model);
            if (Math.abs(next - raw) > 1e-15) limited = true;
            if (Math.abs(raw - el.model.v) > VOLTAGE_TOLERANCE + RELATIVE_TOLERANCE * Math.abs(raw)) diodeSettled = false;
            el.model.v = next;
          });

          let nodesSettled = previous !== null;
          if (previous) {
            for (let k = 0; k < n; k++) {
              if (Math.abs(x[k] - previous[k]) > VOLTAGE_TOLERANCE + RELATIVE_TOLERANCE * Math.abs(x[k])) nodesSettled = false;
            }
          }
          previous = x.slice();
          converged = nodesSettled && diodeSettled && !limited;
        }
        if (!converged) fail('noconverge', ['Stopped after ' + MAX_ITERATIONS + ' iterations.']);
      }
    }

    /*
     * Op amp supply rails: an output that would go beyond +/- OPAMP_RAIL stops at the rail
     * (saturates). Solve, pin any op amp that is out of range, solve again, and let one go
     * again if its inputs say it should come back inside the rails.
     */
    opamps.forEach((el) => { el.sat = 0; });
    const volt = (node) => (idx(node) >= 0 ? x[idx(node)] : 0);
    for (let pass = 0; ; pass++) {
      solveSystem();
      let changed = false;
      opamps.forEach((el) => {
        const out = volt(el.nc);
        const diff = volt(el.nb) - volt(el.na);   // V(in+) - V(in-)
        if (el.sat === 0 && Math.abs(out) > OPAMP_RAIL + 1e-9) {
          el.sat = out > 0 ? 1 : -1;
          changed = true;
        } else if (el.sat !== 0 && el.sat * diff < -1e-9) {
          el.sat = 0;
          changed = true;
        }
      });
      if (!changed) break;
      if (pass >= 20) fail('noconverge', ['The op amp output kept switching between the supply rails.']);
    }
    opamps.forEach((el) => {
      if (el.sat) warnings.push(el.comp.name + ' is saturated: its output stops at ' + (el.sat > 0 ? '+' : '\u2212') + OPAMP_RAIL + ' V (the supply rail).');
    });

    // ---------- Results ----------
    nodes.forEach((node) => { node.voltage = node.isGround ? 0 : x[node.number - 1]; });

    const branchIndex = new Map(branches.map((el, k) => [el, k]));
    const componentResults = elements.map((el) => {
      const va = el.na.voltage, vb = el.nb.voltage;
      let voltage = va - vb;
      let current = 0;
      let note = '';
      switch (el.type) {
        case 'resistor': current = voltage / el.comp.value; break;
        case 'isource': current = el.comp.value; break;
        case 'capacitor': current = 0; note = 'Open circuit in DC steady state.'; break;
        case 'vsource':
        case 'inductor':
        case 'switch':
          if (branchIndex.has(el)) current = x[n + branchIndex.get(el)];
          else if (el.degenerate) { voltage = 0; current = 0; note = 'Both terminals are on the same node.'; }
          else { current = 0; note = 'Open circuit.'; }
          if (el.type === 'inductor') note = 'Short circuit in DC steady state.';
          if (el.type === 'switch' && branchIndex.has(el)) note = 'Closed: ideal short circuit.';
          break;
        case 'diode':
        case 'led': {
          const d = diodeEval(el.model, voltage);
          current = d.i + GMIN * voltage;
          break;
        }
        case 'opamp':
          // Voltage = output voltage. Current = what the output terminal supplies to the circuit.
          voltage = el.nc.voltage;
          current = -x[n + m + opamps.indexOf(el)];
          note = el.sat
            ? 'Saturated at the ' + (el.sat > 0 ? '+' : '\u2212') + OPAMP_RAIL + ' V supply rail. Current shown is the output current.'
            : 'Ideal op amp: V(+) = V(-), no input current. Current shown is the output current.';
          break;
        default: break;
      }
      const terminalNodes = { a: el.na.id, b: el.nb.id };
      if (el.nc) terminalNodes.c = el.nc.id;
      return {
        id: el.comp.id,
        name: el.comp.name,
        type: el.type,
        value: el.comp.value,
        terminals: terminalNodes,
        voltage: voltage,
        current: current,         // positive from terminal 1 to terminal 2 (op amp: out of the output)
        magnitude: Math.abs(current),
        direction: Math.abs(current) < CURRENT_NOISE ? 'none' : current > 0 ? 'a->b' : 'b->a',
        power: el.type === 'opamp' ? -voltage * current : voltage * current, // positive = absorbed, negative = supplied
        note: note
      };
    });

    const wireNodes = {};
    circuit.wires.forEach((w) => {
      const node = net.nodeOf(w.from);
      if (node) wireNodes[w.id] = node.id; // wires that touch no component have no node
    });
    const wireCurrents = computeWireCurrents(circuit, componentResults, comps);

    return {
      status: 'ok',
      stale: false,
      method: 'Modified Nodal Analysis',
      nonlinear: diodes.length > 0,
      iterations: iterations,
      referenceNodeId: nodes[0].id,
      nodes: nodes,
      components: componentResults,
      wireNodes: wireNodes,
      wireCurrents: wireCurrents,
      warnings: warnings
    };
  }

  return { solve: solve, letterLabel: letterLabel };
})();

if (typeof module !== 'undefined') module.exports = Simulation; // lets Node load it for tests
