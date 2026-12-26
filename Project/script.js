/*
 * script.js
 * Application logic: library, placing / moving / rotating components,
 * context menu actions, editing and removing components.
 * Depends on components.js, model.js, ui.js and wires.js (loaded before it).
 *
 * Stage 1 behaviour is unchanged. Stage 2 added terminals, wires (wires.js),
 * the right-click menu, the Edit Component dialog and component removal.
 * Stage 3 added the Run button (results.js / simulation.js) and the switch toggle.
 * Stage 4 adds the current animation (animation.js), LTspice-style wiring (wires.js)
 * and Remove All.
 */
(function () {
  'use strict';

  const GRID = GRID_SIZE;   // pixels per grid cell
  const EDGE_MARGIN = 3;    // cells kept free around the edge of the workspace
  const THEME_KEY = 'circuit-sim-theme';
  const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,11}$/;

  // The circuit data model is created in model.js (also available as window.circuit).
  const circuit = Model.circuit;

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const ws = $('workspace');
  const canvasWrap = document.querySelector('.canvas-wrap');
  const library = $('library');
  const emptyHint = $('emptyHint');
  const statusMsg = $('statusMsg');
  const statusCoords = $('statusCoords');
  const rotateBtn = $('rotateBtn');
  const themeBtn = $('themeToggle');
  const themeLabel = $('themeLabel');

  // ---------- State ----------
  const elements = new Map(); // component id -> DOM element
  let selectedId = null;      // selected component (a selected wire is tracked by Wires)
  let armedType = null;       // library item chosen for click-to-place
  let dragType = null;        // library item currently being dragged (HTML5 drag)
  let drag = null;            // placed component currently being moved
  let ghostEl = null;
  let ghostType = null;
  let flashTimer = null;

  // ---------- Grid helpers ----------
  function clampCell(gx, gy) {
    const maxX = Math.floor(ws.clientWidth / GRID) - EDGE_MARGIN;
    const maxY = Math.floor(ws.clientHeight / GRID) - EDGE_MARGIN;
    return {
      gx: Math.min(Math.max(gx, EDGE_MARGIN), maxX),
      gy: Math.min(Math.max(gy, EDGE_MARGIN), maxY)
    };
  }

  // Convert a mouse position to the nearest (clamped) grid point.
  function pointToCell(clientX, clientY) {
    const r = ws.getBoundingClientRect(); // includes the scroll offset
    return clampCell(
      Math.round((clientX - r.left) / GRID),
      Math.round((clientY - r.top) / GRID)
    );
  }

  const byId = (id) => Model.getComponent(id);

  // ---------- Building the library ----------
  function buildLibrary() {
    COMPONENT_ORDER.forEach((type) => {
      const def = COMPONENT_DEFS[type];
      const item = document.createElement('div');
      item.className = 'lib-item';
      item.dataset.type = type;
      item.draggable = true;
      item.tabIndex = 0;
      item.setAttribute('role', 'button');
      item.setAttribute('aria-pressed', 'false');
      item.innerHTML =
        '<svg class="lib-symbol" viewBox="-2 -3 84 46" aria-hidden="true">' +
        '<g class="sym">' + def.symbol + '</g></svg>' +
        '<span class="lib-name"></span>';
      item.querySelector('.lib-name').textContent = def.label;
      const list = def.group === 'sources' ? $('libSources') : $('libComponents');
      list.appendChild(item);
    });
  }

  function refreshLibraryHighlight() {
    library.querySelectorAll('.lib-item').forEach((item) => {
      const on = item.dataset.type === armedType;
      item.classList.toggle('armed', on);
      item.setAttribute('aria-pressed', String(on));
    });
  }

  // ---------- Component elements ----------
  // withTerminals is false for the placement ghost, which must not take mouse events.
  function buildElement(type, withTerminals) {
    const def = COMPONENT_DEFS[type];
    const half = COMPONENT_WIDTH / 2;
    const halfH = COMPONENT_HEIGHT / 2;
    const terminals = withTerminals
      ? def.terminals.map((t) => {
          const cx = half + t.x * GRID;
          const cy = halfH + t.y * GRID;
          return '<g class="term" data-term="' + t.id + '">' +
            '<circle class="term-halo" cx="' + cx + '" cy="' + cy + '" r="9"/>' +
            '<circle class="term-dot" cx="' + cx + '" cy="' + cy + '" r="3.5"/></g>';
        }).join('')
      : '';

    const el = document.createElement('div');
    el.className = 'comp';
    el.innerHTML =
      '<svg class="comp-body" viewBox="0 0 ' + COMPONENT_WIDTH + ' ' + COMPONENT_HEIGHT +
      '" width="' + COMPONENT_WIDTH + '" height="' + COMPONENT_HEIGHT + '" aria-hidden="true">' +
      '<rect class="sel-box" x="1" y="1" width="78" height="38" rx="4"/>' +
      '<g class="sym">' + def.symbol + '</g>' +
      '<rect class="hit" x="0" y="0" width="80" height="40"/>' +
      terminals +
      '</svg>' +
      '<div class="comp-label"><span class="comp-name"></span><span class="comp-value"></span></div>';
    if (def.labelSide === 'right') el.dataset.label = 'side';
    return el;
  }

  function positionElement(el, gx, gy, rotation) {
    el.style.left = (gx * GRID - COMPONENT_WIDTH / 2) + 'px';
    el.style.top = (gy * GRID - COMPONENT_HEIGHT / 2) + 'px';
    el.dataset.rot = String(rotation);
    el.querySelector('.comp-body').style.transform = 'rotate(' + rotation + 'deg)';
  }

  /*
   * Draw a component from its data. Also keeps the electrical side in sync:
   * terminal positions are recalculated and attached wires are re-routed,
   * so wires follow every move, rotation or edit.
   */
  function renderComponent(comp) {
    const el = elements.get(comp.id);
    const def = COMPONENT_DEFS[comp.type];
    positionElement(el, comp.gx, comp.gy, comp.rotation);
    if (def.symbolClosed) {
      el.querySelector('.sym').innerHTML = comp.value === 'closed' ? def.symbolClosed : def.symbol;
    }
    el.querySelector('.comp-name').textContent = comp.name;
    el.querySelector('.comp-value').textContent =
      def.showValue === false ? '' : formatValue(comp.value, comp.unit);

    Model.updateTerminals(comp);
    Model.rerouteForComponent(comp);
    Wires.render();
    Model.touch(); // the circuit changed: any simulation results are now outdated
  }

  // ---------- Creating components ----------
  // opts (optional, used by the image import): { name, rotation, value, silent }
  function createComponent(type, gx, gy, opts) {
    const def = COMPONENT_DEFS[type];
    opts = opts || {};

    const comp = {
      id: opts.id || 'c' + circuit.nextId++,
      type: type,
      name: opts.name || Model.uniqueName(def.prefix),
      gx: gx,
      gy: gy,
      rotation: opts.rotation || 0,
      value: opts.value !== undefined ? opts.value : def.value,
      unit: def.unit,
      terminals: []
    };
    circuit.components.push(comp);

    const el = buildElement(type, true);
    el.dataset.id = comp.id;
    elements.set(comp.id, el);
    ws.appendChild(el);
    renderComponent(comp);

    emptyHint.hidden = true;
    if (!opts.silent) select(comp.id);
    return comp;
  }

  // ---------- Selection, rotation, removal ----------
  function select(id) {
    if (selectedId && elements.has(selectedId)) {
      elements.get(selectedId).classList.remove('selected');
    }
    selectedId = id;
    if (id) {
      elements.get(id).classList.add('selected');
      Wires.deselect(); // only one thing is selected at a time
    }
    rotateBtn.disabled = !id;
    refreshStatus();
  }

  function rotateComponent(comp) {
    if (!comp) return;
    comp.rotation = (comp.rotation + 90) % 360;
    renderComponent(comp);
  }

  function rotateSelected() {
    rotateComponent(byId(selectedId));
  }

  function toggleSwitch(comp) {
    const simulated = Results.getState() !== 'idle'; // the circuit has been run: keep the answer live
    comp.value = comp.value === 'closed' ? 'open' : 'closed';
    renderComponent(comp);
    if (simulated) Results.run(); // re-solve at once (also updates a running animation)
    flash(comp.name + ' is now ' + comp.value + '.');
  }

  function removeComponent(id) {
    const comp = byId(id);
    if (!comp) return;
    if (selectedId === id) select(null);

    const el = elements.get(id);
    if (el) el.remove();
    elements.delete(id);

    Model.removeComponent(id); // also removes its wires and tidies junctions
    Wires.render();
    emptyHint.hidden = circuit.components.length > 0;
    flash(comp.name + ' removed.');
  }

  // ---------- Remove All ----------
  // Empties the workspace without reloading the page. The library, grid and toolbar stay.
  function removeAll() {
    Animation.stop();
    Wires.reset();                       // ends any wire operation, clears wire selection
    select(null);
    disarm();
    drag = null;
    ws.classList.remove('moving');

    elements.forEach((el) => el.remove());
    elements.clear();

    Model.reset();                       // components, wires, junctions, name counters, ids
    Results.reset();                     // tables, node labels, stored result, status
    Wires.render();
    if (ghostEl) {                       // drop the (hidden) placement preview as well
      ghostEl.remove();
      ghostEl = null;
      ghostType = null;
    }
    emptyHint.hidden = false;
    refreshStatus();
    flash('Workspace cleared.');
  }

  // ---------- Edit Component dialog ----------
  function openEditDialog(comp) {
    const def = COMPONENT_DEFS[comp.type];
    UI.openComponentDialog({
      title: 'Edit ' + comp.name,
      def: def,
      name: comp.name,
      value: comp.value,
      // Called only when Apply is pressed. Returns error messages, or null once saved.
      onApply: (input) => {
        const errors = {};

        if (!NAME_PATTERN.test(input.name)) {
          errors.name = 'Use 1 to 12 letters, digits or underscores, starting with a letter.';
        } else if (Model.nameInUse(input.name, comp.id)) {
          errors.name = 'Another component is already called ' + input.name + '.';
        }

        if (def.edit && !def.edit.options) {
          const v = input.value;
          if (!Number.isFinite(v)) errors.value = 'Enter a number.';
          else if (def.edit.rule === 'positive' && v <= 0) errors.value = 'Must be greater than zero.';
          else if (def.edit.rule === 'nonnegative' && v < 0) errors.value = 'Must be zero or more.';
        }

        if (errors.name || errors.value) return errors;

        const simulated = Results.getState() !== 'idle';
        const before = comp.value;
        comp.name = input.name;
        if (def.edit) comp.value = input.value; // unit stays the base unit (e.g. F); display adds the prefix
        renderComponent(comp);
        if (simulated && comp.type === 'switch' && comp.value !== before) Results.run(); // switch flipped in the dialog
        refreshStatus();
        return null;
      }
    });
  }

  // ---------- Ghost preview (shows where a part will land) ----------
  function showGhost(type, gx, gy) {
    if (!ghostEl || ghostType !== type) {
      if (ghostEl) ghostEl.remove();
      ghostEl = buildElement(type, false);
      ghostEl.classList.add('ghost');
      ws.appendChild(ghostEl);
      ghostType = type;
    }
    positionElement(ghostEl, gx, gy, 0);
    ghostEl.style.display = '';
  }

  function hideGhost() {
    if (ghostEl) ghostEl.style.display = 'none';
  }

  // ---------- Click-to-place ----------
  function arm(type) {
    armedType = type;
    ws.classList.add('placing');
    refreshLibraryHighlight();
    refreshStatus();
  }

  function disarm() {
    armedType = null;
    ws.classList.remove('placing');
    hideGhost();
    refreshLibraryHighlight();
    refreshStatus();
  }

  function toggleArm(type) {
    if (armedType === type) disarm();
    else arm(type);
  }

  library.addEventListener('click', (e) => {
    const item = e.target.closest('.lib-item');
    if (item) toggleArm(item.dataset.type);
  });

  library.addEventListener('keydown', (e) => {
    const item = e.target.closest('.lib-item');
    if (item && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      toggleArm(item.dataset.type);
    }
  });

  // ---------- Drag from the library (HTML5 drag and drop) ----------
  library.addEventListener('dragstart', (e) => {
    const item = e.target.closest('.lib-item');
    if (!item) return;
    dragType = item.dataset.type;
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', dragType); // Firefox needs data to start a drag
  });

  library.addEventListener('dragend', () => {
    dragType = null;
    hideGhost();
  });

  ws.addEventListener('dragover', (e) => {
    if (!dragType) return;
    e.preventDefault(); // allow dropping here
    e.dataTransfer.dropEffect = 'copy';
    const cell = pointToCell(e.clientX, e.clientY);
    showGhost(dragType, cell.gx, cell.gy);
    statusCoords.textContent = 'x ' + cell.gx + ', y ' + cell.gy;
  });

  ws.addEventListener('dragleave', (e) => {
    if (!ws.contains(e.relatedTarget)) hideGhost();
  });

  ws.addEventListener('drop', (e) => {
    if (!dragType) return;
    e.preventDefault();
    const cell = pointToCell(e.clientX, e.clientY);
    createComponent(dragType, cell.gx, cell.gy);
    dragType = null;
    hideGhost();
  });

  // ---------- Pointer events on the workspace ----------
  ws.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;

    // Wires, terminals and junctions get the first chance.
    if (Wires.handlePointerDown(e)) return;

    const compEl = e.target.closest('.comp');
    if (compEl && !compEl.classList.contains('ghost')) {
      const comp = byId(compEl.dataset.id);
      select(comp.id);
      drag = {
        id: comp.id,
        startX: e.clientX,
        startY: e.clientY,
        gx0: comp.gx,
        gy0: comp.gy
      };
      compEl.classList.add('dragging');
      ws.classList.add('moving');
      ws.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }

    if (armedType) {
      const cell = pointToCell(e.clientX, e.clientY);
      createComponent(armedType, cell.gx, cell.gy);
      if (!e.shiftKey) disarm(); // hold Shift to keep placing the same part
      return;
    }

    select(null); // clicked empty grid
    Wires.deselect();
    refreshStatus();
  });

  ws.addEventListener('pointermove', (e) => {
    const cell = pointToCell(e.clientX, e.clientY);

    if (drag) {
      const comp = byId(drag.id);
      const next = clampCell(
        drag.gx0 + Math.round((e.clientX - drag.startX) / GRID),
        drag.gy0 + Math.round((e.clientY - drag.startY) / GRID)
      );
      if (next.gx !== comp.gx || next.gy !== comp.gy) {
        comp.gx = next.gx;
        comp.gy = next.gy;
        renderComponent(comp); // wires follow the component
      }
      statusCoords.textContent = 'x ' + comp.gx + ', y ' + comp.gy;
      return;
    }

    statusCoords.textContent = 'x ' + cell.gx + ', y ' + cell.gy;
    if (Wires.handlePointerMove(e)) return;
    if (armedType) showGhost(armedType, cell.gx, cell.gy);
  });

  function endDrag() {
    if (!drag) return;
    const el = elements.get(drag.id);
    if (el) el.classList.remove('dragging');
    ws.classList.remove('moving');
    drag = null;
  }

  ws.addEventListener('pointerup', (e) => {
    if (Wires.handlePointerUp(e)) return;
    endDrag();
  });

  ws.addEventListener('pointercancel', () => {
    Wires.handlePointerCancel();
    endDrag();
  });

  ws.addEventListener('pointerleave', () => {
    if (drag) return;
    statusCoords.textContent = '';
    hideGhost();
  });

  // ---------- Right-click menu ----------
  ws.addEventListener('contextmenu', (e) => {
    if (Wires.isWiring()) {
      e.preventDefault();
      Wires.cancel();
      return;
    }

    const compEl = e.target.closest('.comp');
    if (compEl && !compEl.classList.contains('ghost')) {
      e.preventDefault();
      const comp = byId(compEl.dataset.id);
      select(comp.id);
      UI.openMenu({
        x: e.clientX,
        y: e.clientY,
        bounds: canvasWrap,
        items: [
          // Quick way to change a switch state (it can also be set in Edit Component).
          ...(comp.type === 'switch'
            ? [{ label: comp.value === 'closed' ? 'Open Switch' : 'Close Switch', action: () => toggleSwitch(comp) }]
            : []),
          { label: 'Edit Component', action: () => openEditDialog(comp) },
          { label: 'Rotate Component', action: () => rotateComponent(comp) },
          { label: 'Remove Component', danger: true, action: () => removeComponent(comp.id) }
        ]
      });
      return;
    }

    const wireEl = e.target.closest('.wire-hit');
    if (wireEl) {
      e.preventDefault();
      const wireId = wireEl.dataset.id;
      Wires.select(wireId);
      UI.openMenu({
        x: e.clientX,
        y: e.clientY,
        bounds: canvasWrap,
        items: [{ label: 'Remove Wire', danger: true, action: () => Wires.removeWire(wireId) }]
      });
    }
  });

  // ---------- Keyboard ----------
  document.addEventListener('keydown', (e) => {
    if (UI.isModalOpen() || UI.isMenuOpen()) return;
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return; // leave browser shortcuts alone

    if (e.key === 'Escape') {
      if (Wires.isWiring()) {
        Wires.cancel();
      } else if (armedType) {
        disarm();
      } else {
        select(null);
        Wires.deselect();
        refreshStatus();
      }
    } else if (e.key === ' ' && Wires.isWiring()) {
      e.preventDefault();
      Wires.flip();                      // flip the corner of the wire being drawn
    } else if (e.key === 'Enter' && Wires.isWiring()) {
      Wires.cancel();                    // end the wire here; placed segments stay
    } else if (e.key === 'r' || e.key === 'R') {
      rotateSelected();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (Wires.removeSelected()) e.preventDefault();
      else if (selectedId) { e.preventDefault(); removeComponent(selectedId); } // Delete also removes the selected part
    }
  });

  rotateBtn.addEventListener('click', rotateSelected);

  // ---------- Status bar ----------
  function refreshStatus() {
    if (flashTimer) return; // a temporary message is showing
    const wireText = Wires.statusText();
    if (wireText) {
      statusMsg.textContent = wireText;
    } else if (armedType) {
      statusMsg.textContent = 'Placing ' + COMPONENT_DEFS[armedType].label +
        '. Click the grid to place it (hold Shift to place more). Esc cancels.';
    } else if (selectedId) {
      statusMsg.textContent = byId(selectedId).name +
        ' selected. Drag to move, R to rotate, right-click for more.';
    } else {
      statusMsg.textContent = 'Drag a part onto the grid, or click a part and then click the grid. Drag from a terminal to draw a wire.';
    }
  }

  function flash(message) {
    clearTimeout(flashTimer);
    statusMsg.textContent = message;
    flashTimer = setTimeout(() => {
      flashTimer = null;
      refreshStatus();
    }, 2500);
  }

  // Run solves the circuit (results.js). Animation shows the solved currents (animation.js).
  $('runBtn').addEventListener('click', () => {
    Wires.cancel(); // finish any wire that is half drawn
    Results.run();
  });
  $('animBtn').addEventListener('click', () => Animation.toggle());
  $('removeAllBtn').addEventListener('click', () => {
    if (circuit.components.length === 0 && circuit.wires.length === 0 && circuit.junctions.length === 0) {
      flash('The workspace is already empty.');
      return;
    }
    UI.openConfirm({
      title: 'Remove all',
      message: 'Are you sure you want to remove all components and wires from the workspace?',
      confirmLabel: 'Confirm',
      cancelLabel: 'Cancel',
      danger: true,
      onConfirm: removeAll
    });
  });

  // ---------- Theme ----------
  function applyTheme(theme) {
    root.dataset.theme = theme;
    themeLabel.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
    themeBtn.setAttribute('aria-pressed', String(theme === 'dark'));
  }

  themeBtn.addEventListener('click', () => {
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try { localStorage.setItem(THEME_KEY, next); } catch (err) { /* storage unavailable */ }
  });

  // ---------- Start ----------
  let savedTheme = 'light';
  try { savedTheme = localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'; } catch (err) { /* ignore */ }
  applyTheme(savedTheme);

  Wires.init({
    ws: ws,
    pointToCell: pointToCell,
    flash: flash,
    refreshStatus: refreshStatus,
    deselectComponent: () => select(null)
  });

  Animation.init({ ws: ws, button: $('animBtn'), flash: flash });
  Results.init({ ws: ws, flash: flash });

  Importer.init({
    button: $('uploadBtn'),
    input: $('uploadInput'),
    createComponent: createComponent,
    clearAll: removeAll,
    isEmpty: () => circuit.components.length === 0 && circuit.wires.length === 0 && circuit.junctions.length === 0,
    renderWires: () => Wires.render(),
    flash: flash
  });

  History.init({
    undoBtn: $('undoBtn'),
    redoBtn: $('redoBtn'),
    saveBtn: $('saveBtn'),
    loadBtn: $('loadBtn'),
    loadInput: $('loadInput'),
    createComponent: createComponent,
    clearAll: removeAll,
    isEmpty: () => circuit.components.length === 0 && circuit.wires.length === 0 && circuit.junctions.length === 0,
    renderWires: () => Wires.render(),
    flash: flash
  });

  buildLibrary();
  refreshStatus();
})();
