/*
 * scanner.js
 * Reads a picture (snip) of a textbook circuit diagram, entirely inside the browser.
 * No network, no AI service: classic image processing only.
 *
 *   Scanner.scan(file)      -> Promise of { components, nets, warnings }
 *   Scanner.analyze(image)  -> same, from { data, width, height } (RGBA, like ImageData)
 *
 * The result uses the same shape that importer.js turns into parts and wires:
 *   components[] { key, type, name?, value?, x, y, a_side }
 *   nets[]       [ "key.a", "key.b", ... ]  pins that are wired together
 *
 * PIPELINE
 *   1. Black / white (Otsu). Big solid blobs (phone status bars ...) are thrown away.
 *   2. Connected pieces of ink: the biggest one(s) are the drawing, the small ones are text.
 *   3. Straight horizontal / vertical strokes are found with run-length analysis.
 *      Collinear strokes form "lanes". A GAP in a lane is where a symbol sits.
 *   4. Each gap is classified by its shape (see classifyGap). Several drawing styles are
 *      accepted for the same part:
 *        resistor    zig-zag, or open rectangle (IEC)
 *        capacitor   two equal parallel plates
 *        battery     two unequal plates (long = +)          -> DC voltage source
 *        v source    circle with + / - marks                -> DC voltage source
 *        i source    circle with an arrow                   -> DC current source
 *        inductor    row of loops / humps
 *        diode / LED triangle + bar (LED has two small arrows)
 *        switch      open blade between two contacts
 *        ground      stack of shorter and shorter bars, or a bar with hatch marks
 *   5. Wires: strokes that touch (L / T corners) are one node; two strokes that merely
 *      cross are joined only if a solid dot is drawn there (textbook rule).
 *   6. Labels: the small ink pieces are read with a built-in template matcher (digits, a few
 *      letters, SI prefixes, units). The nearest label with the right unit becomes the
 *      value (100 Ω -> resistor, 3 A -> current source, 5 V -> voltage source ...).
 *      Everything else (titles, captions, arrows, +/- marks) is ignored.
 */
const Scanner = (function () {
  'use strict';

  const MIN_SIDE = 900;      // smaller pictures are enlarged to this
  const MAX_SIDE = 1600;     // bigger pictures are shrunk to this
  const PATCH_W = 12;
  const PATCH_H = 16;

  // ====================================================================
  // 1. Picture -> black / white
  // ====================================================================
  function otsu(hist, total) {
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, thr = 128;
    for (let i = 0; i < 256; i++) {
      wB += hist[i];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += i * hist[i];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; thr = i; }
    }
    return thr;
  }

  function binarize(img) {
    const w = img.width, h = img.height, n = w * h, d = img.data;
    const gray = new Uint8Array(n);
    const hist = new Array(256).fill(0);
    for (let i = 0; i < n; i++) {
      const a = d[i * 4 + 3];
      const g = a < 128 ? 255 : Math.round(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]);
      gray[i] = g;
      hist[g]++;
    }
    // Pass 1: find big solid dark areas (phone status bars ...) and blank them, so they do not
    // drag the threshold down and swallow thin, lighter lines.
    let thr = otsu(hist, n);
    let ink = new Uint8Array(n);
    let count = 0;
    for (let i = 0; i < n; i++) if (gray[i] <= thr) { ink[i] = 1; count++; }
    if (count > n * 0.5) { // dark background: invert the picture
      for (let i = 0; i < n; i++) gray[i] = 255 - gray[i];
      hist.fill(0);
      for (let i = 0; i < n; i++) hist[gray[i]]++;
      thr = otsu(hist, n);
      ink = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (gray[i] <= thr) ink[i] = 1;
    }
    const first = labelComps(ink, w, h);
    let masked = 0;
    first.comps.forEach((c) => {
      if (!c) return;
      const area = (c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1);
      if (area < 0.03 * n || c.count / area <= 0.4) return;
      for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) { gray[y * w + x] = 255; masked++; }
    });
    if (masked) {
      hist.fill(0);
      for (let i = 0; i < n; i++) hist[gray[i]]++;
      thr = otsu(hist, n);
    }
    thr = Math.min(thr + 20, 200); // a little generous: thin lines are often anti-aliased grey
    ink = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (gray[i] <= thr) ink[i] = 1;
    return { w: w, h: h, ink: ink, thr: thr };
  }

  // ====================================================================
  // 2. Connected pieces of ink
  // ====================================================================
  function labelComps(ink, w, h) {
    const n = w * h;
    const lab = new Int32Array(n);
    const stack = new Int32Array(n);
    const comps = [null];
    for (let start = 0; start < n; start++) {
      if (!ink[start] || lab[start]) continue;
      const id = comps.length;
      const c = { id: id, x0: w, y0: h, x1: 0, y1: 0, count: 0 };
      let sp = 0;
      stack[sp++] = start;
      lab[start] = id;
      while (sp) {
        const p = stack[--sp];
        const x = p % w, y = (p - x) / w;
        c.count++;
        if (x < c.x0) c.x0 = x;
        if (x > c.x1) c.x1 = x;
        if (y < c.y0) c.y0 = y;
        if (y > c.y1) c.y1 = y;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const q = yy * w + xx;
            if (ink[q] && !lab[q]) { lab[q] = id; stack[sp++] = q; }
          }
        }
      }
      comps.push(c);
    }
    return { lab: lab, comps: comps };
  }

  // Typical stroke thickness: the most common short run of ink.
  function estimateThickness(D, w, h) {
    const hist = new Int32Array(30);
    for (let y = 0; y < h; y++) {
      let run = 0;
      for (let x = 0; x <= w; x++) {
        if (x < w && D[y * w + x]) run++;
        else { if (run > 0 && run < 30) hist[run]++; run = 0; }
      }
    }
    for (let x = 0; x < w; x++) {
      let run = 0;
      for (let y = 0; y <= h; y++) {
        if (y < h && D[y * w + x]) run++;
        else { if (run > 0 && run < 30) hist[run]++; run = 0; }
      }
    }
    let best = 2;
    for (let i = 2; i < 30; i++) if (hist[i] > hist[best]) best = i;
    return best;
  }

  // ====================================================================
  // 3. Straight strokes ("bands") and lanes
  // ====================================================================
  // vertical = false: horizontal strokes {c: row, a: x start, b: x end}
  // vertical = true:  vertical strokes   {c: column, a: y start, b: y end}
  function bands(D, w, h, vertical, minLen, tol) {
    const outer = vertical ? w : h;
    const inner = vertical ? h : w;
    const pix = vertical ? (o, i) => D[i * w + o] : (o, i) => D[o * w + i];
    const out = [];
    let open = [];
    for (let o = 0; o < outer; o++) {
      const next = [];
      let i = 0;
      while (i < inner) {
        if (!pix(o, i)) { i++; continue; }
        const s = i;
        while (i < inner && pix(o, i)) i++;
        const e = i - 1;
        if (e - s + 1 < minLen) continue;
        let found = null;
        for (let k = 0; k < open.length; k++) {
          const b = open[k];
          if (!b.used && Math.abs(s - b.a0) <= tol && Math.abs(e - b.b0) <= tol) { found = b; break; }
        }
        if (found) {
          found.used = true;
          found.rows++;
          found.cSum += o;
          found.a = Math.min(found.a, s);
          found.b = Math.max(found.b, e);
          found.a0 = s;
          found.b0 = e;
          next.push(found);
        } else {
          next.push({ cSum: o, rows: 1, a: s, b: e, a0: s, b0: e, used: true });
        }
      }
      open.forEach((b) => { if (!b.used) out.push(b); });
      next.forEach((b) => { b.used = false; });
      open = next;
    }
    open.forEach((b) => out.push(b));
    return out.map((b) => ({ c: b.cSum / b.rows, a: b.a, b: b.b, rows: b.rows }));
  }

  // Group strokes on the same line; merge those that touch. Returns lanes of runs.
  function buildLanes(segs, orient, laneTol, gapMin, minLane, maxRows) {
    // a real wire is as thick as the pen; a thicker "stroke" is a slanted line (switch blade) or a filled shape
    const cand = segs.filter((s) => s.b - s.a + 1 >= minLane && s.rows <= maxRows).sort((p, q) => p.c - q.c);
    const clusters = [];
    cand.forEach((s) => {
      const last = clusters[clusters.length - 1];
      if (last && Math.abs(s.c - last.mean) <= laneTol) {
        last.items.push(s);
        last.mean = last.items.reduce((acc, q) => acc + q.c, 0) / last.items.length;
      } else {
        clusters.push({ mean: s.c, items: [s] });
      }
    });
    return clusters.map((cl) => {
      const items = cl.items.slice().sort((p, q) => p.a - q.a);
      const runs = [];
      let cur = null;
      items.forEach((s) => {
        if (cur && s.a - cur.b <= gapMin) {
          cur.cSum += s.c * (s.b - s.a + 1);
          cur.cW += s.b - s.a + 1;
          cur.b = Math.max(cur.b, s.b);
        } else {
          cur = { orient: orient, a: s.a, b: s.b, cSum: s.c * (s.b - s.a + 1), cW: s.b - s.a + 1 };
          runs.push(cur);
        }
      });
      runs.forEach((r) => { r.c = r.cSum / r.cW; });
      return runs;
    });
  }

  // ====================================================================
  // Small helpers on the black / white drawing
  // ====================================================================
  function inkAt(D, w, h, x, y) {
    x = Math.round(x);
    y = Math.round(y);
    return x >= 0 && y >= 0 && x < w && y < h && D[y * w + x] === 1;
  }

  // How much of a circle outline (radius r, centre cx cy) is drawn.
  function ringFraction(D, w, h, cx, cy, r, band) {
    let hit = 0;
    const steps = 90;
    for (let k = 0; k < steps; k++) {
      const ang = (k / steps) * Math.PI * 2;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      let ok = false;
      for (let dr = -band; dr <= band && !ok; dr++) {
        if (inkAt(D, w, h, cx + (r + dr) * ca, cy + (r + dr) * sa)) ok = true;
      }
      if (ok) hit++;
    }
    return hit / steps;
  }

  // 0..1: how much of a circle outline is drawn. A circle is also HOLLOW just inside its
  // outline (a thick triangle + bar, or a box, is not).
  function ringScore(D, w, h, cx, cy, r, t) {
    const band = Math.ceil(t / 2) + 1;
    const ring = ringFraction(D, w, h, cx, cy, r, band);
    if (ring < 0.5) return ring;
    const innerR = r - 2.2 * t - 1;
    if (innerR >= 0.4 * r && ringFraction(D, w, h, cx, cy, innerR, 1) > 0.4) return ring * 0.5;
    return ring;
  }

  // Pixels of the drawing around a lane, turned so the lane runs left -> right.
  function extractBox(D, w, h, orient, c, s0, s1, Hm) {
    const bw = s1 - s0 + 1, bh = 2 * Hm + 1;
    const px = new Uint8Array(bw * bh);
    const cr = Math.round(c);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const s = s0 + x, p = cr - Hm + y;
        const X = orient === 'H' ? s : p;
        const Y = orient === 'H' ? p : s;
        if (X >= 0 && Y >= 0 && X < w && Y < h) px[y * bw + x] = D[Y * w + X];
      }
    }
    return { w: bw, h: bh, px: px, Hm: Hm };
  }

  // Keep only the ink that touches the left or right edge (the part that is wired in).
  function pruneBox(box) {
    const w = box.w, h = box.h, px = box.px;
    const keep = new Uint8Array(w * h);
    const stack = [];
    for (let y = 0; y < h; y++) {
      [0, w - 1].forEach((x) => {
        if (px[y * w + x] && !keep[y * w + x]) { keep[y * w + x] = 1; stack.push(y * w + x); }
      });
    }
    while (stack.length) {
      const p = stack.pop();
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const q = yy * w + xx;
          if (px[q] && !keep[q]) { keep[q] = 1; stack.push(q); }
        }
      }
    }
    box.px = keep;
  }

  // ====================================================================
  // 4a. Circles: voltage source / current source
  // ====================================================================
  function classifyCircle(D, w, h, orient, c, s1, s2, t) {
    const L = s2 - s1;
    const r = L / 2;
    const mid = (s1 + s2) / 2;
    const cx = orient === 'H' ? mid : c;
    const cy = orient === 'H' ? c : mid;

    // Ink inside the circle, in lane coordinates (s along the lane, p across it).
    let shaftBest = 0, shaftRun = 0;
    let plusSide = 0, minusSide = 0;
    let inkTotal = 0;
    const inner = r * 0.82;
    for (let k = -Math.floor(inner); k <= Math.floor(inner); k++) {
      let any = false;
      for (let p = -t - 1; p <= t + 1; p++) {
        const x = orient === 'H' ? cx + k : cx + p;
        const y = orient === 'H' ? cy + p : cy + k;
        if (inkAt(D, w, h, x, y)) { any = true; break; }
      }
      if (any) { shaftRun++; if (shaftRun > shaftBest) shaftBest = shaftRun; } else shaftRun = 0;
    }
    for (let k = -Math.floor(inner); k <= Math.floor(inner); k++) {
      for (let p = -Math.floor(inner); p <= Math.floor(inner); p++) {
        if (k * k + p * p > inner * inner) continue;
        const x = orient === 'H' ? cx + k : cx + p;
        const y = orient === 'H' ? cy + p : cy + k;
        if (!inkAt(D, w, h, x, y)) continue;
        inkTotal++;
        if (Math.abs(k) > 0.12 * r) { if (k > 0) plusSide++; else minusSide++; }
      }
    }
    const side = plusSide + minusSide > 0 ? (plusSide - minusSide) / (plusSide + minusSide) : 0;
    const isArrow = shaftBest >= 0.5 * L;
    const out = { cx: cx, cy: cy, ink: inkTotal };
    if (isArrow) {
      out.type = 'isource';
      out.flip = side < 0; // arrow head toward the lane start: terminal a (tail) is at the end
      out.sure = Math.abs(side) > 0.05;
    } else {
      out.type = 'vsource';
      out.flip = side > 0; // the side with more ink holds the "+" : terminal a (+) goes there
      out.sure = Math.abs(side) > 0.05;
    }
    return out;
  }

  // ====================================================================
  // 4b. Other two-terminal symbols
  // ====================================================================
  function smooth(arr, k) {
    const out = arr.slice();
    for (let i = 0; i < arr.length; i++) {
      let s = 0, n = 0;
      for (let j = -k; j <= k; j++) {
        const v = arr[i + j];
        if (v !== undefined && v !== null) { s += v; n++; }
      }
      out[i] = n ? s / n : null;
    }
    return out;
  }

  function classifyShape(box, t, innerStart, innerEnd) {
    pruneBox(box);
    const w = box.w, h = box.h, px = box.px, Hm = box.Hm;
    const colInk = new Array(w).fill(0), top = new Array(w).fill(0), bot = new Array(w).fill(0);
    const mean = new Array(w).fill(null);
    const rowInk = new Array(h).fill(0);
    for (let x = 0; x < w; x++) {
      let first = -1, last = -1, sum = 0;
      for (let y = 0; y < h; y++) {
        if (px[y * w + x]) {
          colInk[x]++;
          rowInk[y]++;
          sum += y - Hm;
          if (first < 0) first = y;
          last = y;
        }
      }
      if (colInk[x]) {
        top[x] = first - Hm;
        bot[x] = last - Hm;
        mean[x] = sum / colInk[x];
      }
    }
    const ext = colInk.map((c, x) => (c ? bot[x] - top[x] + 1 : 0));
    let maxExt = 0;
    ext.forEach((e) => { if (e > maxExt) maxExt = e; });
    let allTop = 0, allBot = 0;
    for (let x = 0; x < w; x++) if (colInk[x]) { allTop = Math.min(allTop, top[x]); allBot = Math.max(allBot, bot[x]); }
    const info = { maxExt: maxExt, total: allBot - allTop + 1 };
    if (info.total < 3 * t) return { type: null, info: info };

    // --- tall solid columns = plates / bars ---
    const solid = ext.map((e, x) => e >= 0.5 * maxExt && e >= 5 * t && colInk[x] >= 0.7 * e);
    const barList = [];
    for (let x = 0; x < w; x++) {
      if (!solid[x]) continue;
      let x2 = x;
      while (x2 + 1 < w && solid[x2 + 1]) x2++;
      let sumExt = 0;
      for (let k = x; k <= x2; k++) sumExt += ext[k];
      barList.push({ x0: x, x1: x2, ext: sumExt / (x2 - x + 1) });
      x = x2;
    }
    const bars = barList.filter((b) => b.x1 - b.x0 + 1 <= 3 * t + 3);
    info.bars = bars.length;

    if (bars.length >= 2) {
      const first = bars[0], last = bars[bars.length - 1];
      let empty = 0, total = 0;
      for (let x = first.x1 + 1; x < last.x0; x++) { total++; if (!colInk[x]) empty++; }
      const emptyFrac = total ? empty / total : 0;
      if (emptyFrac >= 0.6) {
        const ratio = Math.min(first.ext, last.ext) / Math.max(first.ext, last.ext);
        if (ratio >= 0.8) return { type: 'capacitor', flip: false, info: info };
        // battery: the longer plate is the + terminal (terminal a)
        return { type: 'vsource', flip: last.ext > first.ext, info: info, sure: true };
      }
      // triangle + bar
      const zone0 = first.x1 + 1, zone1 = last.x0 - 1;
      if (zone1 - zone0 >= 4) {
        const at = (f) => ext[Math.round(zone0 + f * (zone1 - zone0))];
        const e20 = at(0.2), e80 = at(0.8);
        if (Math.abs(e20 - e80) >= 0.35 * maxExt && Math.max(e20, e80) >= 0.55 * maxExt) {
          return { type: 'diode', flip: e80 > e20, info: info }; // base (anode) is the tall side
        }
      }
    }

    // --- open rectangle (IEC resistor) ---
    const inner0 = Math.max(0, innerStart), inner1 = Math.min(w - 1, innerEnd);
    const iw = inner1 - inner0 + 1;
    if (iw > 4) {
      let rails = 0, railsAbove = false, railsBelow = false;
      for (let y = 0; y < h; y++) {
        const off = y - Hm;
        if (Math.abs(off) < 3 * t) continue;
        let cnt = 0;
        for (let x = inner0; x <= inner1; x++) if (px[y * w + x]) cnt++;
        if (cnt >= 0.8 * iw) { rails++; if (off < 0) railsAbove = true; else railsBelow = true; }
      }
      let centreInk = 0, centreCells = 0;
      const m0 = inner0 + Math.floor(iw * 0.2), m1 = inner1 - Math.floor(iw * 0.2);
      for (let x = m0; x <= m1; x++) {
        for (let y = Hm - t; y <= Hm + t; y++) { centreCells++; if (px[y * w + x]) centreInk++; }
      }
      if (railsAbove && railsBelow && centreCells && centreInk / centreCells < 0.2) {
        return { type: 'resistor', flip: false, info: info, style: 'rect' };
      }
    }

    // --- zig-zag / coil / blade: look at where the ink sits across the lane ---
    let inkCols = 0;
    for (let x = inner0; x <= inner1; x++) if (colInk[x]) inkCols++;
    const inkFrac = iw > 0 ? inkCols / iw : 0;
    const sm = smooth(mean, 1);
    let amp = 0;
    sm.forEach((m) => { if (m !== null && Math.abs(m) > amp) amp = Math.abs(m); });
    info.amp = amp;
    info.inkFrac = inkFrac;

    if (inkFrac >= 0.7 && amp >= 2 * t) {
      // count crossings of the lane centre
      let crossings = 0, sign = 0;
      for (let x = inner0; x <= inner1; x++) {
        const m = sm[x];
        if (m === null) continue;
        if (Math.abs(m) < 0.25 * amp) continue;
        const s = m > 0 ? 1 : -1;
        if (sign && s !== sign) crossings++;
        sign = s;
      }
      info.crossings = crossings;
      if (crossings >= 3) return { type: 'resistor', flip: false, info: info, style: 'zigzag' };

      // humps all on one side = coil
      let above = 0, below = 0;
      for (let y = 0; y < h; y++) {
        const off = y - Hm;
        if (off < -t) above += rowInk[y];
        else if (off > t) below += rowInk[y];
      }
      const oneSided = Math.max(above, below) / Math.max(1, above + below);
      info.oneSided = oneSided;
      if (oneSided >= 0.8) {
        const env = [];
        for (let x = inner0; x <= inner1; x++) env.push(above > below ? -top[x] : bot[x]);
        const es = smooth(env, 2);
        const lo = Math.min.apply(null, es), hi = Math.max.apply(null, es);
        // count crests: stretches above the middle level (loops meet at a vertical stroke, so the dips are shallow)
        let humps = 0;
        if (hi >= 2 * t && hi - lo >= Math.max(1, 0.12 * hi)) {
          const mid = (hi + lo) / 2;
          let up = false;
          es.forEach((v) => {
            if (!up && v > mid) { humps++; up = true; } else if (up && v <= mid) up = false;
          });
        }
        info.humps = humps;
        if (humps >= 3) return { type: 'inductor', flip: false, info: info };
      }
    }

    // --- open switch: one slanted blade ---
    if (inkFrac >= 0.35) {
      // follow the outer edge of the blade (the side it leans to), ignoring the flat leads and contacts
      const upSide = -allTop >= allBot;
      const xs = [], ys = [];
      for (let x = inner0; x <= inner1; x++) {
        if (!colInk[x]) continue;
        const edge = upSide ? top[x] : bot[x];
        if (Math.abs(edge) >= 2 * t) { xs.push(x); ys.push(edge); }
      }
      if (xs.length >= 6) {
        const n = xs.length;
        const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
        let sxx = 0, sxy = 0, syy = 0;
        for (let i = 0; i < n; i++) { sxx += (xs[i] - mx) * (xs[i] - mx); sxy += (xs[i] - mx) * (ys[i] - my); syy += (ys[i] - my) * (ys[i] - my); }
        const slope = sxx ? sxy / sxx : 0;
        const r2 = sxx && syy ? (sxy * sxy) / (sxx * syy) : 0;
        info.slope = slope;
        info.r2 = r2;
        if (Math.abs(slope) >= 0.12 && r2 >= 0.85) return { type: 'switch', flip: false, info: info };
      }
    }
    return { type: null, info: info };
  }

  // ====================================================================
  // 4c. LED: a diode with two small arrows next to it
  // ====================================================================
  function momentsOf(lab, w, comp) {
    let n = 0, sx = 0, sy = 0;
    for (let y = comp.y0; y <= comp.y1; y++) for (let x = comp.x0; x <= comp.x1; x++) if (lab[y * w + x] === comp.id) { n++; sx += x; sy += y; }
    if (!n) return null;
    const mx = sx / n, my = sy / n;
    let cxx = 0, cyy = 0, cxy = 0;
    for (let y = comp.y0; y <= comp.y1; y++) {
      for (let x = comp.x0; x <= comp.x1; x++) {
        if (lab[y * w + x] !== comp.id) continue;
        cxx += (x - mx) * (x - mx);
        cyy += (y - my) * (y - my);
        cxy += (x - mx) * (y - my);
      }
    }
    cxx /= n; cyy /= n; cxy /= n;
    const tr = cxx + cyy, det = cxx * cyy - cxy * cxy;
    const disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
    const l1 = tr / 2 + disc, l2 = Math.max(1e-6, tr / 2 - disc);
    const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy) * 180 / Math.PI;
    return { elong: Math.sqrt(l1 / l2), angle: angle, cx: mx, cy: my };
  }

  function looksLikeLed(box3, others, lab, w, gapLen) {
    let arrows = 0;
    others.forEach((o) => {
      const ow = o.x1 - o.x0 + 1, oh = o.y1 - o.y0 + 1;
      if (Math.max(ow, oh) > 0.8 * gapLen || Math.max(ow, oh) < 0.15 * gapLen) return;
      const cx = (o.x0 + o.x1) / 2, cy = (o.y0 + o.y1) / 2;
      if (cx < box3.x0 || cx > box3.x1 || cy < box3.y0 || cy > box3.y1) return;
      const m = momentsOf(lab, w, o);
      if (!m || m.elong < 3) return;
      const a = Math.abs(m.angle);
      if (a >= 25 && a <= 65) arrows++;
    });
    return arrows >= 2;
  }

  // ====================================================================
  // 4d. Ground: bars of decreasing length at the end of a wire
  // ====================================================================
  // bars: strokes across the stub direction, stubs: strokes along it (same {c,a,b} shape).
  function findGrounds(bars, stubs, t, span, drawing, inkW, inkH, horizontalBars) {
    const found = [];
    const usedBars = new Set();
    const minBar = Math.max(3 * t, 0.02 * span);
    const maxBar = Math.max(0.16 * span, 8 * t);   // ground bars are small; long strokes are wires
    const sorted = bars.filter((b) => b.b - b.a + 1 >= minBar && b.b - b.a + 1 <= maxBar).sort((p, q) => (q.b - q.a) - (p.b - p.a));
    // drawing pixel in (along the bar, across the bar) coordinates
    const dAt = (u, v) => inkAt(drawing, inkW, inkH, horizontalBars ? u : v, horizontalBars ? v : u);
    sorted.forEach((B) => {
      if (usedBars.has(B)) return;
      const len = B.b - B.a + 1;
      const cx = (B.a + B.b) / 2;
      const tol = 2 * t + 2;
      // the ends of the bar must be free: a bar with a wire running on is part of a wire
      let free = true;
      for (let k = 2; k <= 2 * t + 3 && free; k++) {
        for (let v = -1; v <= 1; v++) {
          if (dAt(B.a - k, B.c + v) || dAt(B.b + k, B.c + v)) { free = false; break; }
        }
      }
      if (!free) return;
      // the wire arrives at the middle of the bar, from one side
      let stub = null, dir = 0;
      stubs.forEach((S) => {
        if (Math.abs(S.c - cx) > Math.max(2 * t, 0.15 * len)) return;
        if (S.b - S.a < 2 * t) return;
        if (Math.abs(S.b - B.c) <= tol) { stub = S; dir = 1; }       // stub above the bar, bars below
        else if (Math.abs(S.a - B.c) <= tol) { stub = S; dir = -1; } // stub below the bar
      });
      if (!stub) return;
      // the bar must not be a through wire: nothing attached at its ends
      const chain = [B];
      let prev = B;
      sorted.slice().sort((p, q) => (p.c - q.c) * dir).forEach((O) => {
        if (O === B || usedBars.has(O)) return;
        const gap = (O.c - prev.c) * dir;
        const olen = O.b - O.a + 1;
        const ocx = (O.a + O.b) / 2;
        if (gap > t && gap <= Math.max(0.6 * len, 5 * t) && olen < prev.b - prev.a + 1 && Math.abs(ocx - cx) <= 0.3 * len) {
          chain.push(O);
          prev = O;
        }
      });
      // nothing may continue past the last bar: a wire running on (capacitor / battery plates) is no ground
      const lastBar = chain[chain.length - 1];
      const reachK = t + 2 + Math.max(4 * t, Math.round(0.5 * len));
      let along = 0;
      for (let k = t + 2; k <= reachK; k++) {
        const v = lastBar.c + dir * k;
        if (dAt(cx, v) || dAt(cx - 1, v) || dAt(cx + 1, v)) along++;
      }
      if (along >= 0.5 * (reachK - t - 1)) return;

      let ok = chain.length >= 2;
      if (!ok) {
        // a bar with hatch marks below it (chassis ground): ink under the bar, bar ends free
        let hatch = 0;
        const lo = Math.round(Math.min(B.c + dir * (t + 1), B.c + dir * 0.9 * len));
        const hi = Math.round(Math.max(B.c + dir * (t + 1), B.c + dir * 0.9 * len));
        for (let u = Math.round(B.a); u <= Math.round(B.b); u++) {
          for (let v = lo; v <= hi; v++) {
            const x = horizontalBars ? u : v, y = horizontalBars ? v : u;
            if (inkAt(drawing, inkW, inkH, x, y)) hatch++;
          }
        }
        ok = hatch >= 0.5 * len * t && hatch <= 6 * len * t;
      }
      if (!ok) return;
      chain.forEach((q) => usedBars.add(q));
      found.push({ bar: B, stub: stub, dir: dir, cx: cx, len: len, chain: chain });
    });
    return { found: found, used: usedBars };
  }

  // ====================================================================
  // Label reading (template matching)
  // ====================================================================
  let templates = null;

  // The glyph's bounding box is resampled to a PATCH_W x PATCH_H grid of ink coverage (0..1).
  function patchFrom(isInk, x0, y0, x1, y1) {
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const patch = new Float32Array(PATCH_W * PATCH_H);
    const cw = bw / PATCH_W, ch = bh / PATCH_H;
    for (let py = 0; py < PATCH_H; py++) {
      const sy0 = y0 + py * ch, sy1 = sy0 + ch;
      for (let px = 0; px < PATCH_W; px++) {
        const sx0 = x0 + px * cw, sx1 = sx0 + cw;
        let acc = 0, area = 0;
        for (let y = Math.floor(sy0); y < Math.ceil(sy1); y++) {
          const wy = Math.min(y + 1, sy1) - Math.max(y, sy0);
          if (wy <= 0) continue;
          for (let x = Math.floor(sx0); x < Math.ceil(sx1); x++) {
            const wx = Math.min(x + 1, sx1) - Math.max(x, sx0);
            if (wx <= 0) continue;
            area += wx * wy;
            if (isInk(x, y)) acc += wx * wy;
          }
        }
        patch[py * PATCH_W + px] = area > 0 ? acc / area : 0;
      }
    }
    return { patch: patch, aspect: bw / bh };
  }

  function buildTemplates() {
    if (templates) return templates;
    templates = [];
    const chars = '0123456789.+-=kKMmuµnpΩAVFHRCLD'.split('').concat(['\u2212']);
    const fonts = [
      '"Times New Roman", Times, serif',
      'Georgia, serif',
      '"Segoe UI", Arial, sans-serif'
    ];
    const styles = ['', 'italic '];
    const cv = document.createElement('canvas');
    cv.width = 140;
    cv.height = 140;
    const g = cv.getContext('2d', { willReadFrequently: true });
    chars.forEach((ch) => {
      const cls = ch === '\u2212' ? '-' : ch === 'µ' ? 'u' : ch === 'K' ? 'k' : ch;
      fonts.forEach((font) => {
        styles.forEach((style) => {
          g.fillStyle = '#fff';
          g.fillRect(0, 0, 140, 140);
          g.fillStyle = '#000';
          g.font = style + '80px ' + font;
          g.textBaseline = 'alphabetic';
          g.fillText(ch, 30, 100);
          const d = g.getImageData(0, 0, 140, 140).data;
          let x0 = 140, y0 = 140, x1 = -1, y1 = -1;
          for (let y = 0; y < 140; y++) {
            for (let x = 0; x < 140; x++) {
              if (d[(y * 140 + x) * 4] < 128) {
                if (x < x0) x0 = x;
                if (x > x1) x1 = x;
                if (y < y0) y0 = y;
                if (y > y1) y1 = y;
              }
            }
          }
          if (x1 < 0) return;
          const p = patchFrom((x, y) => d[(y * 140 + x) * 4] < 128, x0, y0, x1, y1);
          templates.push({ ch: cls, patch: p.patch, aspect: p.aspect });
        });
      });
    });
    return templates;
  }

  function matchGlyph(patch, aspect) {
    let best = null, bestD = Infinity;
    templates.forEach((tpl) => {
      let d = 0;
      for (let i = 0; i < patch.length; i++) d += Math.abs(patch[i] - tpl.patch[i]);
      d = d / patch.length + 0.5 * Math.abs(Math.log(aspect / tpl.aspect));
      if (d < bestD) { bestD = d; best = tpl.ch; }
    });
    return { ch: best, dist: bestD };
  }

  const PREFIX = { k: 1e3, K: 1e3, M: 1e6, m: 1e-3, u: 1e-6, n: 1e-9, p: 1e-12, '': 1 };
  const UNIT_OF = { resistor: 'Ω', capacitor: 'F', inductor: 'H', vsource: 'V', isource: 'A', diode: 'V', led: 'V' };
  const PREFIX_OF = { resistor: 'R', capacitor: 'C', inductor: 'L', vsource: 'V', isource: 'I', diode: 'D', led: 'D' };

  function parseLabel(text) {
    const s = text.replace(/\s+/g, '');
    let m = s.match(/^(\+)?(-?\d+(?:\.\d+)?)([kKMmunp]?)(Ω|A|V|F|H)(-)?$/);
    if (m) {
      return { kind: 'value', value: parseFloat(m[2]) * PREFIX[m[3]], unit: m[4], polarity: !!(m[1] || m[5]) };
    }
    m = s.match(/^([RCLVID])(\d{1,2})(?:=(.*))?$/);
    if (m) {
      const out = { kind: 'name', name: m[1] + m[2], letter: m[1] };
      if (m[3]) {
        const v = parseLabel(m[3]);
        if (v && v.kind === 'value') { out.value = v.value; out.unit = v.unit; }
      }
      return out;
    }
    return null;
  }

  // Turn the small ink pieces into lines of text with a bounding box.
  function readTexts(textComps, lab, w, warnings) {
    if (!textComps.length) return [];
    buildTemplates();
    const heights = textComps.map((c) => c.y1 - c.y0 + 1).filter((v) => v >= 8 && v <= 80).sort((a, b) => a - b);
    const H0 = heights.length ? heights[Math.floor(heights.length / 2)] : 20;

    let glyphs = textComps
      .filter((c) => (c.y1 - c.y0 + 1) <= 2.6 * H0 && (c.x1 - c.x0 + 1) <= 3 * H0)
      .map((c) => ({ ids: [c.id], x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 }));

    // join pieces stacked on top of each other (i, =, Ω feet ...)
    let merged = true;
    while (merged) {
      merged = false;
      outer:
      for (let i = 0; i < glyphs.length; i++) {
        for (let j = i + 1; j < glyphs.length; j++) {
          const a = glyphs[i], b = glyphs[j];
          const ov = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1;
          const minW = Math.min(a.x1 - a.x0 + 1, b.x1 - b.x0 + 1);
          const gapY = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1) - 1;
          if (ov >= 0.5 * minW && gapY <= 0.4 * H0 && gapY >= -2 * H0 && Math.max(a.y1, b.y1) - Math.min(a.y0, b.y0) + 1 <= 1.6 * H0) {
            a.ids = a.ids.concat(b.ids);
            a.x0 = Math.min(a.x0, b.x0); a.x1 = Math.max(a.x1, b.x1);
            a.y0 = Math.min(a.y0, b.y0); a.y1 = Math.max(a.y1, b.y1);
            glyphs.splice(j, 1);
            merged = true;
            break outer;
          }
        }
      }
    }

    // Read one glyph; two letters that touch (k + Ω) are split at a thin column when the
    // pieces match clearly better than the whole.
    const recognize = (g, depth) => {
      const idSet = new Set(g.ids);
      const inRange = (x, y, a, b) => x >= a && x <= b && idSet.has(lab[y * w + x]);
      const whole = patchFrom((x, y) => inRange(x, y, g.x0, g.x1), g.x0, g.y0, g.x1, g.y1);
      const wm = matchGlyph(whole.patch, whole.aspect);
      const gw = g.x1 - g.x0 + 1, gh = g.y1 - g.y0 + 1;
      if (depth < 2 && gw >= 1.05 * gh && wm.dist > 0.06) {
        const colInk = [];
        for (let x = g.x0; x <= g.x1; x++) {
          let n = 0;
          for (let y = g.y0; y <= g.y1; y++) if (idSet.has(lab[y * w + x])) n++;
          colInk.push(n);
        }
        let best = null;
        for (let k = Math.ceil(gw * 0.25); k <= Math.floor(gw * 0.75); k++) {
          if (colInk[k] > (colInk[k - 1] || 0) || colInk[k] > (colInk[k + 1] || 0)) continue; // local minimum only
          if (colInk[k] > Math.max(1, 0.15 * gh)) continue; // glued letters touch at a point; the arches of an "m" are thicker
          const cut = g.x0 + k;
          const piece = (a, b) => {
            let y0 = g.y1, y1 = g.y0;
            for (let y = g.y0; y <= g.y1; y++) for (let x = a; x <= b; x++) if (idSet.has(lab[y * w + x])) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
            return y1 >= y0 ? { ids: g.ids, x0: a, x1: b, y0: y0, y1: y1 } : null;
          };
          const L = piece(g.x0, cut), R = piece(cut + 1, g.x1);
          if (!L || !R || L.x1 - L.x0 < 2 || R.x1 - R.x0 < 2) continue;
          const parts = recognize(L, depth + 1).concat(recognize(R, depth + 1));
          if (parts.some((q) => q.dist > 0.22)) continue; // every piece must look like a real character
          const total = parts.reduce((s, q) => s + q.dist * (q.x1 - q.x0 + 1), 0) / gw;
          if (!best || total < best.total) best = { total: total, parts: parts };
        }
        if (best && best.total + 0.04 < wm.dist) return best.parts;
      }
      return [{ ids: g.ids, x0: g.x0, x1: g.x1, y0: g.y0, y1: g.y1, ch: wm.dist <= 0.5 ? wm.ch : '?', dist: wm.dist }];
    };
    glyphs = glyphs.reduce((acc, g) => acc.concat(recognize(g, 0)), []);

    glyphs.sort((a, b) => a.x0 - b.x0);
    const lines = [];
    glyphs.forEach((g) => {
      const cy = (g.y0 + g.y1) / 2;
      let line = null;
      for (let i = 0; i < lines.length; i++) {
        const L = lines[i];
        const last = L.glyphs[L.glyphs.length - 1];
        const gap = g.x0 - last.x1;
        if (Math.abs(cy - L.cy) <= 0.8 * H0 && gap >= -0.3 * H0 && gap <= 1.3 * H0) { line = L; break; }
      }
      if (!line) { line = { glyphs: [], cy: cy }; lines.push(line); }
      line.glyphs.push(g);
      line.cy = line.glyphs.reduce((acc, q) => acc + (q.y0 + q.y1) / 2, 0) / line.glyphs.length;
    });

    return lines.map((L) => {
      let text = '';
      let prev = null;
      L.glyphs.forEach((g) => {
        if (prev && g.x0 - prev.x1 > 0.45 * H0) text += ' ';
        text += g.ch;
        prev = g;
      });
      const x0 = Math.min.apply(null, L.glyphs.map((g) => g.x0)), x1 = Math.max.apply(null, L.glyphs.map((g) => g.x1));
      const y0 = Math.min.apply(null, L.glyphs.map((g) => g.y0)), y1 = Math.max.apply(null, L.glyphs.map((g) => g.y1));
      return { text: text, x0: x0, y0: y0, x1: x1, y1: y1, parsed: parseLabel(text), detail: L.glyphs.map((g) => g.ch + ':' + g.dist.toFixed(2)).join(' ') };
    });
  }

  function distToBox(px, py, b) {
    const dx = Math.max(b.x0 - px, 0, px - b.x1);
    const dy = Math.max(b.y0 - py, 0, py - b.y1);
    return Math.hypot(dx, dy);
  }

  // ====================================================================
  // Main analysis
  // ====================================================================
  function analyze(img, opts) {
    const warnings = [];
    const dbg = { notes: [] };
    const bin = binarize(img);
    const w = bin.w, h = bin.h;
    const labelled = labelComps(bin.ink, w, h);
    const lab = labelled.lab;
    const comps = labelled.comps;

    // --- drawing vs text vs solid blobs ---
    const isBlob = (c) => {
      const area = (c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1);
      return area >= 0.03 * w * h && c.count / area > 0.4;
    };
    let maxCount = 0;
    comps.forEach((c) => { if (c && !isBlob(c) && c.count > maxCount) maxCount = c.count; });
    const mainSet = new Set();
    const others = [];
    comps.forEach((c) => {
      if (!c || isBlob(c)) return;
      const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
      if (c.count >= 30 && c.count >= 0.2 * maxCount && Math.min(bw, bh) >= 6) mainSet.add(c.id);
      else if (c.count >= 3) others.push(c);
    });
    if (!mainSet.size) throw new Error('No circuit drawing was found in the picture.');

    const D = new Uint8Array(w * h);
    let dx0 = w, dy0 = h, dx1 = 0, dy1 = 0;
    for (let i = 0; i < w * h; i++) if (mainSet.has(lab[i])) D[i] = 1;
    mainSet.forEach((id) => {
      const c = comps[id];
      dx0 = Math.min(dx0, c.x0); dy0 = Math.min(dy0, c.y0); dx1 = Math.max(dx1, c.x1); dy1 = Math.max(dy1, c.y1);
    });
    const textComps = others.filter((c) => c.x1 >= 0);
    const span = Math.max(dx1 - dx0, dy1 - dy0);
    const t = estimateThickness(D, w, h);
    dbg.size = [w, h];
    dbg.t = t;
    dbg.thr = bin.thr;
    dbg.span = span;
    dbg.drawing = [dx0, dy0, dx1, dy1];

    // --- straight strokes ---
    const minRaw = Math.max(6, Math.round(2.5 * t));
    const tolBand = t + 2;
    let Hraw = bands(D, w, h, false, minRaw, tolBand);
    let Vraw = bands(D, w, h, true, minRaw, tolBand);

    // --- ground symbols (found first: their bars look like short wires) ---
    // The lower bars of a ground symbol are usually NOT touching the wire, so the bars are
    // searched in all ink, while the wire that leads to the symbol comes from the drawing.
    const INK = bin.ink;
    const HrawAll = bands(INK, w, h, false, minRaw, tolBand);
    const VrawAll = bands(INK, w, h, true, minRaw, tolBand);
    const grounds = [];
    const regions = [];  // areas that belong to a symbol: text found there is ignored

    // --- lanes ---
    const laneTol = 2 * t;
    const gapMin = 2 * t + 2;
    const minLane = Math.max(4 * t, Math.round(0.025 * span));
    const maxRows = 2 * t + 3;
    const hLanes = buildLanes(Hraw, 'H', laneTol, gapMin, minLane, maxRows);
    const vLanes = buildLanes(Vraw, 'V', laneTol, gapMin, minLane, maxRows);
    const allRuns = [];
    hLanes.concat(vLanes).forEach((lane) => lane.forEach((r) => allRuns.push(r)));

    // --- symbols in the gaps ---
    const parts = [];
    const removeBoxes = [];
    const minGap = Math.max(2 * t + 3, 7);
    const maxGap = 0.3 * span;
    const consumed = new Set();

    hLanes.concat(vLanes).forEach((runs) => {
      for (let i = 0; i + 1 < runs.length; i++) {
        const left = runs[i], right = runs[i + 1];
        const orient = left.orient;
        const c = (left.c + right.c) / 2;
        let s1 = left.b, s2 = right.a;
        let L = s2 - s1;
        let leftRun = left, rightRun = right;

        // a circle with an arrow / sign inside: the inside strokes show up as a short run
        if (i + 2 < runs.length) {
          const mid = right, far = runs[i + 2];
          const L3 = far.a - left.b;
          if (mid.b - mid.a < 0.9 * L3 && L3 >= minGap && L3 <= maxGap) {
            const cx = orient === 'H' ? (left.b + far.a) / 2 : c;
            const cy = orient === 'H' ? c : (left.b + far.a) / 2;
            if (ringScore(D, w, h, cx, cy, L3 / 2, t) >= 0.82) {
              consumed.add(mid);
              s2 = far.a;
              L = L3;
              rightRun = far;
              i++;
            }
          }
        }
        if (L < minGap || L > maxGap) continue;

        const Hm = Math.max(Math.round(0.9 * L), 8 * t);
        const part = { orient: orient, c: c, s1: s1, s2: s2, L: L, leftRun: leftRun, rightRun: rightRun, Hm: Hm };
        const ring = ringScore(D, w, h, orient === 'H' ? (s1 + s2) / 2 : c, orient === 'H' ? c : (s1 + s2) / 2, L / 2, t);
        part.ring = ring;
        let cls = null;
        if (ring >= 0.82) {
          cls = classifyCircle(INK, w, h, orient, c, s1, s2, t);
          regions.push({ cx: cls.cx, cy: cls.cy, r: L / 2 + 2 * t });
          part.type = cls.type;
          part.flip = cls.flip;
          part.sure = cls.sure;
        } else {
          const e = Math.round(1.5 * t);
          const box = extractBox(D, w, h, orient, c, s1 - e, s2 + e, Hm);
          cls = classifyShape(box, t, e, e + L);
          if (!cls || !cls.type) {
            const px = Math.round(orient === 'H' ? (s1 + s2) / 2 : c), py = Math.round(orient === 'H' ? c : (s1 + s2) / 2);
            dbg.notes.push('unknown symbol at ' + px + ',' + py + ' ' + JSON.stringify(cls && cls.info));
            // a gap with (almost) nothing in it is just a break in a wire: stay quiet about it
            if (cls && cls.info && Math.max(cls.info.maxExt, cls.info.total || 0) >= 6 * t) {
              warnings.push('A symbol near x=' + px + ', y=' + py + ' was not recognised and was skipped.');
            }
            removeBoxes.push({ orient: orient, c: c, s1: s1, s2: s2, Hm: Hm, skip: true });
            continue;
          }
          part.type = cls.type;
          part.flip = cls.flip;
          part.sure = cls.sure !== false;
          part.info = cls.info;
          if (part.type === 'diode') {
            const mx = (s1 + s2) / 2;
            const centre = orient === 'H' ? { x: mx, y: c } : { x: c, y: mx };
            const reach = 1.4 * L;
            const box3 = { x0: centre.x - reach, x1: centre.x + reach, y0: centre.y - reach, y1: centre.y + reach };
            if (looksLikeLed(box3, others, lab, w, L)) part.type = 'led';
          }
        }
        const mid = (s1 + s2) / 2;
        part.x = orient === 'H' ? mid : c;
        part.y = orient === 'H' ? c : mid;
        parts.push(part);
        removeBoxes.push({ orient: orient, c: c, s1: s1, s2: s2, Hm: Hm, left: leftRun, right: rightRun });
      }
    });

    // --- drop strokes that belong to a symbol (plates, arcs, blades ...) ---
    const e2 = 2 * t;
    const inside = (run) => removeBoxes.some((bx) => {
      if (run === bx.left || run === bx.right) return false;
      let x0, x1, y0, y1;
      if (bx.orient === 'H') { x0 = bx.s1 - e2; x1 = bx.s2 + e2; y0 = bx.c - bx.Hm; y1 = bx.c + bx.Hm; }
      else { y0 = bx.s1 - e2; y1 = bx.s2 + e2; x0 = bx.c - bx.Hm; x1 = bx.c + bx.Hm; }
      const rx0 = run.orient === 'H' ? run.a : run.c, rx1 = run.orient === 'H' ? run.b : run.c;
      const ry0 = run.orient === 'H' ? run.c : run.a, ry1 = run.orient === 'H' ? run.c : run.b;
      return rx0 >= x0 && rx1 <= x1 && ry0 >= y0 && ry1 <= y1;
    });
    const keep = new Set(allRuns.filter((r) => !consumed.has(r) && !inside(r)));
    parts.forEach((p) => { keep.add(p.leftRun); keep.add(p.rightRun); });
    let wires = Array.from(keep);

    // --- ground symbols ---
    // The lower bars of a ground symbol usually do NOT touch the wire, so the bars are searched
    // in all ink while the wire that leads to the symbol comes from the wire list. Bars that sit
    // inside another symbol (plates, circle arcs ...) are never ground.
    const boxRects = removeBoxes.map((bx) => (bx.orient === 'H'
      ? { x0: bx.s1 - e2, x1: bx.s2 + e2, y0: bx.c - bx.Hm, y1: bx.c + bx.Hm }
      : { y0: bx.s1 - e2, y1: bx.s2 + e2, x0: bx.c - bx.Hm, x1: bx.c + bx.Hm }));
    const inPart = (x, y) => boxRects.some((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1);
    const barsH = HrawAll.filter((b) => !inPart((b.a + b.b) / 2, b.c));
    const barsV = VrawAll.filter((b) => !inPart(b.c, (b.a + b.b) / 2));
    const gH = findGrounds(barsH, wires.filter((r) => r.orient === 'V'), t, span, INK, w, h, true);   // wire above / below the bars
    const gV = findGrounds(barsV, wires.filter((r) => r.orient === 'H'), t, span, INK, w, h, false);  // wire beside the bars
    gH.found.forEach((g) => {
      grounds.push({ g: g, x: g.cx, y: g.bar.c + g.dir * g.len * 0.6, side: g.dir === 1 ? 'up' : 'down', stubOrient: 'V', stub: g.stub, bar: g.bar });
      const lo = Math.min(g.bar.c, g.bar.c + g.dir * g.len * 1.3), hi = Math.max(g.bar.c, g.bar.c + g.dir * g.len * 1.3);
      regions.push({ x0: g.cx - g.len, x1: g.cx + g.len, y0: lo - 2, y1: hi + 2 });
    });
    gV.found.forEach((g) => {
      grounds.push({ g: g, x: g.bar.c + g.dir * g.len * 0.6, y: g.cx, side: g.dir === 1 ? 'left' : 'right', stubOrient: 'H', stub: g.stub, bar: g.bar });
      const lo = Math.min(g.bar.c, g.bar.c + g.dir * g.len * 1.3), hi = Math.max(g.bar.c, g.bar.c + g.dir * g.len * 1.3);
      regions.push({ x0: lo - 2, x1: hi + 2, y0: g.cx - g.len, y1: g.cx + g.len });
    });
    // the first bar of a ground symbol is also a stroke in the wire list: it is not a wire
    const sameBar = (run, used) => {
      for (const b of used) if (Math.abs(b.c - run.c) <= t + 1 && run.a <= b.b + 1 && b.a <= run.b + 1) return true;
      return false;
    };
    wires = wires.filter((r) => !(r.orient === 'H' && sameBar(r, gH.used)) && !(r.orient === 'V' && sameBar(r, gV.used)));

    // --- wire connectivity ---
    const parent = new Map(wires.map((r) => [r, r]));
    const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    const tol = 2 * t + 2;
    const rho = Math.max(2, Math.ceil(1.5 * t));
    const disc = [];
    for (let yy = -rho; yy <= rho; yy++) for (let xx = -rho; xx <= rho; xx++) if (xx * xx + yy * yy <= rho * rho) disc.push([xx, yy]);
    const dotNear = (x, y) => {
      const R = tol;
      for (let oy = -R; oy <= R; oy++) {
        for (let ox = -R; ox <= R; ox++) {
          let all = true;
          for (let k = 0; k < disc.length && all; k++) if (!inkAt(D, w, h, x + ox + disc[k][0], y + oy + disc[k][1])) all = false;
          if (all) return true;
        }
      }
      return false;
    };
    const Hs = wires.filter((r) => r.orient === 'H'), Vs = wires.filter((r) => r.orient === 'V');
    Hs.forEach((a) => Hs.forEach((b) => {
      if (a !== b && Math.abs(a.c - b.c) <= tol && a.a <= b.b + 1 && b.a <= a.b + 1) union(a, b);
    }));
    Vs.forEach((a) => Vs.forEach((b) => {
      if (a !== b && Math.abs(a.c - b.c) <= tol && a.a <= b.b + 1 && b.a <= a.b + 1) union(a, b);
    }));
    Hs.forEach((hr) => Vs.forEach((vr) => {
      const x = vr.c, y = hr.c;
      if (x < hr.a - tol || x > hr.b + tol || y < vr.a - tol || y > vr.b + tol) return;
      const touches = Math.abs(vr.a - y) <= tol || Math.abs(vr.b - y) <= tol || Math.abs(hr.a - x) <= tol || Math.abs(hr.b - x) <= tol;
      if (touches || dotNear(x, y)) union(hr, vr);
    }));

    // --- components + pins ---
    const comps2 = [];
    const counters = {};
    const nameFor = (type) => {
      const px = COMPONENT_DEFS[type].prefix;
      counters[px] = (counters[px] || 0) + 1;
      return px + counters[px];
    };
    const pinMap = new Map();    // root run -> [pin strings]
    const addPin = (run, pin) => {
      if (!run || !parent.has(run)) return;
      const r = find(run);
      if (!pinMap.has(r)) pinMap.set(r, []);
      pinMap.get(r).push(pin);
    };

    parts.forEach((p) => {
      const key = 'P' + (comps2.length + 1);
      const aRun = p.flip ? p.rightRun : p.leftRun, bRun = p.flip ? p.leftRun : p.rightRun;
      const aSide = p.orient === 'H' ? (p.flip ? 'right' : 'left') : (p.flip ? 'down' : 'up');
      comps2.push({ key: key, type: p.type, x: p.x, y: p.y, a_side: aSide, size: p.L, sure: p.sure, info: p.info, ring: p.ring });
      addPin(aRun, key + '.a');
      addPin(bRun, key + '.b');
    });

    grounds.forEach((gr) => {
      const key = 'P' + (comps2.length + 1);
      comps2.push({ key: key, type: 'ground', x: gr.x, y: gr.y, a_side: gr.side, size: gr.g.len, sure: true });
      addPin(gr.stub, key + '.a'); // the wire the bar hangs on
    });

    // --- labels (ink that belongs to a symbol - arrows in circles, lower ground bars - is not text) ---
    const inRegion = (c) => {
      const cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2;
      return regions.some((r) => (r.r !== undefined
        ? Math.hypot(cx - r.cx, cy - r.cy) <= r.r
        : cx >= r.x0 && cx <= r.x1 && cy >= r.y0 && cy <= r.y1));
    };
    const lines = readTexts(textComps.filter((c) => !inRegion(c)), lab, w, warnings);
    dbg.lines = lines.map((l) => l.text + '  @' + l.x0 + ',' + l.y0 + '  [' + l.detail + ']');

    const claimed = new Set();
    const pairs = [];
    comps2.forEach((c) => {
      if (c.type === 'ground') return;
      const reach = Math.max(1.8 * c.size, 60);
      lines.forEach((l, li) => {
        if (!l.parsed) return;
        const d = distToBox(c.x, c.y, l);
        if (d > reach) return;
        pairs.push({ comp: c, line: li, d: d });
      });
    });
    pairs.sort((a, b) => a.d - b.d);
    const done = new Set();
    pairs.forEach((pr) => {
      if (done.has(pr.comp) && pr.comp.valueSet && pr.comp.nameSet) return;
      const l = lines[pr.line];
      if (claimed.has(pr.line)) return;
      const p = l.parsed;
      const c = pr.comp;
      if (p.kind === 'name' && !c.nameSet && PREFIX_OF[c.type] === p.letter) {
        c.name = p.name;
        c.nameSet = true;
        claimed.add(pr.line);
        if (p.value !== undefined && !c.valueSet && p.unit === UNIT_OF[c.type]) { c.value = p.value; c.valueSet = true; }
      } else if (p.kind === 'value' && !c.valueSet && p.unit === UNIT_OF[c.type] && !p.polarity) {
        if ((c.type === 'diode' || c.type === 'led') && p.value <= 0) return;
        if ((c.type === 'resistor' || c.type === 'capacitor' || c.type === 'inductor') && p.value <= 0) return;
        c.value = p.value;
        c.valueSet = true;
        claimed.add(pr.line);
      }
    });

    // names must be unique and valid; unnamed parts get the usual R1, R2 ...
    const used = new Set();
    comps2.forEach((c) => { if (c.name) { if (used.has(c.name)) c.name = null; else used.add(c.name); } });
    comps2.forEach((c) => {
      if (c.name) return;
      let nm;
      do { nm = nameFor(c.type); } while (used.has(nm));
      used.add(nm);
      c.name = nm;
    });

    const missing = comps2.filter((c) => c.type !== 'ground' && c.type !== 'switch' && c.value === undefined);
    if (missing.length) warnings.push('No label was found for ' + missing.map((c) => c.name).join(', ') + ': default values were used.');
    const unsure = comps2.filter((c) => c.sure === false);
    if (unsure.length) warnings.push('The polarity of ' + unsure.map((c) => c.name).join(', ') + ' could not be read: check it.');

    const nets = [];
    pinMap.forEach((pins) => { if (pins.length >= 2) nets.push(pins); });

    const components = comps2.map((c) => ({
      key: c.key, type: c.type, name: c.name, value: c.value, x: c.x, y: c.y, a_side: c.a_side
    }));
    dbg.parts = comps2.map((c) => c.name + ' ' + c.type + ' @' + Math.round(c.x) + ',' + Math.round(c.y) + ' a=' + c.a_side + ' v=' + c.value + (c.ring !== undefined ? ' ring=' + c.ring.toFixed(2) : '') + (c.info ? ' ' + JSON.stringify(c.info) : ''));
    dbg.nets = nets.map((n) => n.join(' '));
    if (opts && opts.debug) dbg.D = D;             // developer test page only
    dbg.runs = wires.map((r) => [r.orient, Math.round(r.a), Math.round(r.b), Math.round(r.c)]);
    dbg.rawH = Hraw.map((r) => [Math.round(r.a), Math.round(r.b), Math.round(r.c)]);
    dbg.rawV = Vraw.map((r) => [Math.round(r.a), Math.round(r.b), Math.round(r.c)]);
    return { components: components, nets: nets, warnings: warnings, debug: dbg };
  }

  // ====================================================================
  // File -> picture -> analyze
  // ====================================================================
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a picture the browser can open.')); };
      img.src = url;
    });
  }

  function imageToData(img) {
    const side = Math.max(img.naturalWidth, img.naturalHeight);
    let scale = 1;
    if (side > MAX_SIDE) scale = MAX_SIDE / side;
    else if (side < MIN_SIDE) scale = Math.min(3, MIN_SIDE / side);
    const cw = Math.max(1, Math.round(img.naturalWidth * scale));
    const ch = Math.max(1, Math.round(img.naturalHeight * scale));
    const cv = document.createElement('canvas');
    cv.width = cw;
    cv.height = ch;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, cw, ch);
    g.drawImage(img, 0, 0, cw, ch);
    return g.getImageData(0, 0, cw, ch);
  }

  async function scan(file) {
    const img = await loadImage(file);
    return analyze(imageToData(img));
  }

  return { scan: scan, analyze: analyze, imageToData: imageToData };
})();

if (typeof module !== 'undefined') module.exports = Scanner;
