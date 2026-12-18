/*
 * ui.js
 * Reusable interface pieces: the right-click context menu and the
 * Edit Component dialog. They only touch the DOM and call back into
 * script.js; they never change circuit data themselves.
 */
const UI = (function () {
  'use strict';

  let menu = null;              // the open context menu element, if any
  let modal = null;             // the open modal backdrop element, if any
  let modalKeyHandler = null;   // keydown handler that exists only while a modal is open
  let modalReturnFocus = null;

  // ---------- Context menu ----------
  function closeMenu() {
    if (menu) {
      menu.remove();
      menu = null;
    }
  }

  /*
   * items: [{ label, action, danger }]
   * bounds: element the menu must stay inside (also clamped to the browser window)
   */
  function openMenu(opts) {
    closeMenu();
    menu = document.createElement('div');
    menu.className = 'ctx-menu';
    menu.setAttribute('role', 'menu');

    opts.items.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ctx-item' + (item.danger ? ' danger' : '');
      btn.setAttribute('role', 'menuitem');
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        closeMenu();
        item.action();
      });
      menu.appendChild(btn);
    });

    menu.style.visibility = 'hidden';
    document.body.appendChild(menu);

    const size = menu.getBoundingClientRect();
    const b = opts.bounds ? opts.bounds.getBoundingClientRect() : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    const pad = 4;
    const minX = Math.max(b.left, 0) + pad;
    const minY = Math.max(b.top, 0) + pad;
    const maxX = Math.min(b.right, window.innerWidth) - pad;
    const maxY = Math.min(b.bottom, window.innerHeight) - pad;

    let left = opts.x;
    let top = opts.y;
    if (left + size.width > maxX) left = maxX - size.width;
    if (top + size.height > maxY) top = maxY - size.height;
    menu.style.left = Math.max(left, minX) + 'px';
    menu.style.top = Math.max(top, minY) + 'px';
    menu.style.visibility = '';

    menu.querySelector('.ctx-item').focus();
  }

  // These listeners are added once, when the page loads.
  document.addEventListener('pointerdown', (e) => {
    if (menu && !menu.contains(e.target)) closeMenu();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (!menu) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = Array.from(menu.querySelectorAll('.ctx-item'));
      const i = items.indexOf(document.activeElement);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      items[(i + step + items.length) % items.length].focus();
    } else if (e.key === 'Tab') {
      closeMenu();
    }
  }, true);

  window.addEventListener('resize', closeMenu);
  window.addEventListener('blur', closeMenu);
  document.addEventListener('scroll', closeMenu, true);
  document.addEventListener('contextmenu', (e) => {
    if (menu && menu.contains(e.target)) e.preventDefault();
  });

  // ---------- Modal ----------
  function closeModal() {
    if (!modal) return;
    document.removeEventListener('keydown', modalKeyHandler, true);
    modalKeyHandler = null;
    modal.remove();
    modal = null;
    if (modalReturnFocus && document.contains(modalReturnFocus)) modalReturnFocus.focus();
    modalReturnFocus = null;
  }

  // Escape cancels the open dialog; Tab stays inside it. The listener exists only while it is open.
  function trapModalKeys(dialog) {
    modalKeyHandler = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeModal();
      } else if (e.key === 'Tab') {
        const focusable = Array.from(dialog.querySelectorAll('input, select, button'));
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', modalKeyHandler, true);
  }

  /*
   * Yes / no dialog.
   *   opts.title, opts.message, opts.confirmLabel, opts.cancelLabel, opts.danger, opts.onConfirm()
   * Focus starts on Cancel, so an accidental Enter never confirms.
   */
  function openConfirm(opts) {
    closeModal();
    modalReturnFocus = document.activeElement;

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const dialog = document.createElement('div');
    dialog.className = 'modal';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'modalTitle');
    dialog.setAttribute('aria-describedby', 'modalMessage');

    const title = document.createElement('h2');
    title.id = 'modalTitle';
    title.textContent = opts.title;
    const message = document.createElement('p');
    message.id = 'modalMessage';
    message.className = 'modal-message';
    message.textContent = opts.message;

    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn';
    cancelBtn.textContent = opts.cancelLabel || 'Cancel';
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'btn ' + (opts.danger ? 'btn-danger-solid' : 'btn-primary');
    confirmBtn.textContent = opts.confirmLabel || 'Confirm';
    actions.append(cancelBtn, confirmBtn);

    dialog.append(title, message, actions);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);
    modal = backdrop;

    cancelBtn.addEventListener('click', closeModal);
    confirmBtn.addEventListener('click', () => {
      closeModal();
      opts.onConfirm();
    });
    trapModalKeys(dialog);
    cancelBtn.focus();
  }

  // ---------- Toast (short message that fades away) ----------
  let toastEl = null;
  let toastTimer = null;
  function toast(message) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'toast';
      toastEl.setAttribute('role', 'status');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3500);
  }

  function hideToast() {
    if (toastEl) toastEl.classList.remove('show');
  }

  function field(labelText, control, id) {
    const row = document.createElement('div');
    row.className = 'field';
    const label = document.createElement('label');
    label.htmlFor = id;
    label.textContent = labelText;
    const error = document.createElement('p');
    error.className = 'field-error';
    error.setAttribute('role', 'alert');
    row.append(label, control, error);
    return { row: row, error: error };
  }

  // Largest unit that does not make the number smaller than 1 (e.g. 1e-6 F -> 1 uF).
  function pickUnit(units, value) {
    let best = units[0];
    units.forEach((u) => {
      if (Math.abs(value) >= u[1] && u[1] >= best[1]) best = u;
    });
    return best;
  }

  /*
   * Edit dialog for one component.
   *   opts.title, opts.def (COMPONENT_DEFS entry),
   *   opts.name, opts.value (current values, copied into the inputs),
   *   opts.onApply({ name, value }) -> null when saved, or { name?, value? } error messages.
   * Nothing is changed until Apply; Cancel / Escape simply close the dialog.
   */
  function openComponentDialog(opts) {
    closeModal();
    modalReturnFocus = document.activeElement;

    const edit = opts.def.edit;
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';

    const dialog = document.createElement('div');
    dialog.className = 'modal';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'modalTitle');

    const title = document.createElement('h2');
    title.id = 'modalTitle';
    title.textContent = opts.title;

    const form = document.createElement('form');
    form.noValidate = true;

    // Name
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.id = 'editName';
    nameInput.value = opts.name;
    nameInput.maxLength = 12;
    nameInput.autocomplete = 'off';
    nameInput.spellcheck = false;
    const nameField = field('Name', nameInput, 'editName');
    form.appendChild(nameField.row);

    // Value (number + unit, or a state list for switches)
    let valueField = null;
    let readValue = () => null;

    if (edit && edit.options) {
      const select = document.createElement('select');
      select.id = 'editValue';
      edit.options.forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o;
        opt.textContent = o.charAt(0).toUpperCase() + o.slice(1);
        select.appendChild(opt);
      });
      select.value = opts.value;
      valueField = field(edit.valueLabel, select, 'editValue');
      readValue = () => ({ value: select.value });
    } else if (edit) {
      const wrap = document.createElement('div');
      wrap.className = 'value-row';
      const num = document.createElement('input');
      num.type = 'number';
      num.step = 'any';
      num.id = 'editValue';
      const unitSelect = document.createElement('select');
      unitSelect.setAttribute('aria-label', 'Unit');
      edit.units.forEach((u, i) => {
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = u[0];
        unitSelect.appendChild(opt);
      });
      const initial = pickUnit(edit.units, opts.value);
      unitSelect.value = String(edit.units.indexOf(initial));
      num.value = String(parseFloat((opts.value / initial[1]).toPrecision(6)));
      wrap.append(num, unitSelect);
      valueField = field(edit.valueLabel, wrap, 'editValue');
      readValue = () => {
        const text = num.value.trim();
        const factor = edit.units[Number(unitSelect.value)][1];
        const n = text === '' ? NaN : Number(text);
        return { value: Number.isFinite(n) ? Number((n * factor).toPrecision(12)) : NaN };
      };
    }
    if (valueField) form.appendChild(valueField.row);

    // Buttons
    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn';
    cancelBtn.textContent = 'Cancel';
    const applyBtn = document.createElement('button');
    applyBtn.type = 'submit';
    applyBtn.className = 'btn btn-primary';
    applyBtn.textContent = 'Apply';
    actions.append(cancelBtn, applyBtn);
    form.appendChild(actions);

    dialog.append(title, form);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);
    modal = backdrop;

    cancelBtn.addEventListener('click', closeModal);

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      nameField.error.textContent = '';
      if (valueField) valueField.error.textContent = '';

      const result = readValue();
      const errors = opts.onApply({ name: nameInput.value.trim(), value: result ? result.value : null });
      if (!errors) {
        closeModal();
        return;
      }
      if (errors.name) nameField.error.textContent = errors.name;
      if (errors.value && valueField) valueField.error.textContent = errors.value;
      (errors.name ? nameInput : form.querySelector('#editValue')).focus();
    });

    trapModalKeys(dialog);

    nameInput.focus();
    nameInput.select();
  }

  return {
    openMenu: openMenu,
    closeMenu: closeMenu,
    isMenuOpen: () => menu !== null,
    openComponentDialog: openComponentDialog,
    openConfirm: openConfirm,
    toast: toast,
    hideToast: hideToast,
    closeModal: closeModal,
    isModalOpen: () => modal !== null
  };
})();
