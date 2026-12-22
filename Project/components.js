/*
 * components.js
 * Definitions for every part in the library.
 *
 * Every symbol is drawn inside an 80 x 40 box (the box is 4 x 2 grid cells at
 * 20px per cell). Terminals sit on the left and right edges at y = 20, so
 * they always land exactly on grid points. The Ground symbol is the exception:
 * its single terminal is at the top centre (40, 0).
 * Each part also lists its terminals (position, direction, name) and, for the
 * Edit Component dialog, which value and units can be edited.
 *
 * A component's position is the grid point at the CENTRE of that box, so
 * rotating it by 90 degrees keeps its terminals on grid points.
 */


// Pixels per grid cell (shared by every script)
const GRID_SIZE = 20;

/*
 * Terminals are described in GRID CELLS relative to the component centre
 * (rotation 0). dirX/dirY is the direction a wire should leave the terminal.
 * model.js rotates these offsets with the component, so terminals always
 * stay on grid points.
 */
function twoTerminals(nameA, nameB) {
  return [
    { id: 'a', name: nameA, x: -2, y: 0, dirX: -1, dirY: 0 },
    { id: 'b', name: nameB, x: 2, y: 0, dirX: 1, dirY: 0 }
  ];
}

/*
 * Editing metadata used by the Edit Component dialog.
 *   units: [label, factor-to-base-unit]; rule: 'positive' | 'nonnegative' | 'any'
 */
const UNITS = {
  ohm: [['m\u03A9', 1e-3], ['\u03A9', 1], ['k\u03A9', 1e3], ['M\u03A9', 1e6]],
  farad: [['pF', 1e-12], ['nF', 1e-9], ['\u00B5F', 1e-6], ['mF', 1e-3], ['F', 1]],
  henry: [['\u00B5H', 1e-6], ['mH', 1e-3], ['H', 1]],
  volt: [['mV', 1e-3], ['V', 1], ['kV', 1e3]],
  amp: [['\u00B5A', 1e-6], ['mA', 1e-3], ['A', 1]],
  vfwd: [['V', 1]]
};

const COMPONENT_DEFS = {
  vsource: {
    label: 'DC Voltage Source',
    prefix: 'V',
    group: 'sources',
    value: 5,
    unit: 'V',
    terminals: twoTerminals('+', '-'),
    edit: { valueLabel: 'Voltage', units: UNITS.volt, rule: 'any' },
    symbol:
      '<path d="M0 20H26M54 20H80"/>' +
      '<circle cx="40" cy="20" r="14"/>' +
      '<path d="M29 20H35M32 17V23M45 20H51"/>'
  },

  isource: {
    label: 'DC Current Source',
    prefix: 'I',
    group: 'sources',
    value: 0.001,
    unit: 'A',
    terminals: twoTerminals('in', 'out'),
    edit: { valueLabel: 'Current', units: UNITS.amp, rule: 'any' },
    symbol:
      '<path d="M0 20H26M54 20H80"/>' +
      '<circle cx="40" cy="20" r="14"/>' +
      '<path d="M31 20H49M44 15L49 20L44 25"/>'
  },

  ground: {
    label: 'Ground',
    prefix: 'GND',
    group: 'sources',
    value: 0,
    unit: 'V',
    terminals: [{ id: 'a', name: 'gnd', x: 0, y: -1, dirX: 0, dirY: -1 }],
    edit: null,
    showValue: false,
    labelSide: 'right',
    symbol: '<path d="M40 0V16M27 16H53M33 22H47M38 28H42"/>'
  },

  // Ideal op amp (infinite gain, no input current): V(in+) = V(in-). Terminals sit on grid
  // points: the two inputs at the left corners of the box, the output at the right middle.
  opamp: {
    label: 'Op Amp',
    prefix: 'U',
    group: 'sources',
    value: 0,
    unit: '',
    terminals: [
      { id: 'a', name: 'in-', x: -2, y: -1, dirX: -1, dirY: 0 },
      { id: 'b', name: 'in+', x: -2, y: 1, dirX: -1, dirY: 0 },
      { id: 'c', name: 'out', x: 2, y: 0, dirX: 1, dirY: 0 }
    ],
    edit: null,
    showValue: false,
    symbol:
      '<path d="M0 0H22M0 40H22M64 20H80"/>' +
      '<path d="M22 -4V44L64 20Z"/>' +
      '<path d="M27 7H33M27 33H33M30 30V36"/>'
  },

  resistor: {
    label: 'Resistor',
    prefix: 'R',
    group: 'components',
    value: 1000,
    unit: '\u03A9',
    terminals: twoTerminals('1', '2'),
    edit: { valueLabel: 'Resistance', units: UNITS.ohm, rule: 'positive' },
    symbol: '<path d="M0 20H20L24 10L32 30L40 10L48 30L56 10L60 20H80"/>'
  },

  capacitor: {
    label: 'Capacitor',
    prefix: 'C',
    group: 'components',
    value: 0.000001,
    unit: 'F',
    terminals: twoTerminals('1', '2'),
    edit: { valueLabel: 'Capacitance', units: UNITS.farad, rule: 'positive' },
    symbol: '<path d="M0 20H35M35 8V32M45 8V32M45 20H80"/>'
  },

  inductor: {
    label: 'Inductor',
    prefix: 'L',
    group: 'components',
    value: 0.001,
    unit: 'H',
    terminals: twoTerminals('1', '2'),
    edit: { valueLabel: 'Inductance', units: UNITS.henry, rule: 'positive' },
    symbol:
      '<path d="M0 20H16a6 6 0 0 1 12 0a6 6 0 0 1 12 0a6 6 0 0 1 12 0a6 6 0 0 1 12 0H80"/>'
  },

  diode: {
    label: 'Diode',
    prefix: 'D',
    group: 'components',
    value: 0.7, // forward voltage drop
    unit: 'V',
    terminals: twoTerminals('anode', 'cathode'),
    edit: { valueLabel: 'Forward voltage', units: UNITS.vfwd, rule: 'positive' },
    symbol: '<path d="M0 20H28M28 8V32L52 20Z M52 8V32M52 20H80"/>'
  },

  led: {
    label: 'LED',
    prefix: 'LED',
    group: 'components',
    value: 2, // forward voltage drop
    unit: 'V',
    terminals: twoTerminals('anode', 'cathode'),
    edit: { valueLabel: 'Forward voltage', units: UNITS.vfwd, rule: 'positive' },
    symbol:
      '<path d="M0 20H28M28 10V30L50 20Z M50 10V30M50 20H80"/>' +
      '<path d="M40 8L48 0M43 0H48V5"/>' +
      '<path d="M48 8L56 0M51 0H56V5"/>'
  },

  switch: {
    label: 'Switch',
    prefix: 'SW',
    group: 'components',
    value: 'open', // state: 'open' or 'closed'
    unit: '',
    terminals: twoTerminals('1', '2'),
    edit: { valueLabel: 'State', options: ['open', 'closed'] },
    symbol:
      '<path d="M0 20H22M58 20H80"/>' +
      '<circle cx="22" cy="20" r="2.5"/>' +
      '<circle cx="58" cy="20" r="2.5"/>' +
      '<path d="M23.5 18.5L54 7"/>',
    // drawn instead of `symbol` when the switch state is 'closed'
    symbolClosed:
      '<path d="M0 20H22M58 20H80"/>' +
      '<circle cx="22" cy="20" r="2.5"/>' +
      '<circle cx="58" cy="20" r="2.5"/>' +
      '<path d="M24.5 20H55.5"/>'
  }
};

// Order in which parts appear in the library
const COMPONENT_ORDER = [
  'vsource', 'isource', 'ground', 'opamp',
  'resistor', 'capacitor', 'inductor', 'diode', 'led', 'switch'
];

// Footprint of every component on the grid (in pixels, 20px per cell)
const COMPONENT_WIDTH = 80;
const COMPONENT_HEIGHT = 40;

/**
 * Format a number with an SI prefix, e.g. 1000 -> "1 k", 0.000001 -> "1 \u00B5".
 * Strings (such as the switch state) are returned unchanged.
 */
function formatValue(value, unit) {
  if (typeof value === 'string') return value;
  if (value === 0) return '0 ' + unit;

  const steps = [
    [1e9, 'G', 1e9],
    [1e6, 'M', 1e6],
    [1e3, 'k', 1e3],
    [1, '', 0.1],      // 0.1 to 999 stays unprefixed (0.7 V, not 700 mV)
    [1e-3, 'm', 1e-3],
    [1e-6, '\u00B5', 1e-6],
    [1e-9, 'n', 1e-9],
    [1e-12, 'p', 0]
  ];

  const abs = Math.abs(value);
  for (const [factor, prefix, threshold] of steps) {
    if (abs >= threshold) {
      const scaled = parseFloat((value / factor).toPrecision(3));
      return scaled + ' ' + prefix + unit;
    }
  }
  return value + ' ' + unit;
}
