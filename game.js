(() => {
  'use strict';

  // ---------- World layout (world pixels) ----------
  const W = 2400;
  const H = 270;
  const GROUND = 196;
  const SOIL_TOP = 228;
  const FEET_MIN = 205;
  const FEET_RANGE = 16;
  const FOREST_END = 900;
  const MINE_START = 1500;
  const ENT_X = 1690;
  const ENT_TOP = 146;
  const FOCUS_Y = 200;
  const SKY_TOP_Y = -500;
  const FONT = '"Pixelify Sans", "Trebuchet MS", sans-serif';

  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');

  // ---------- Helpers ----------
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const mod = (a, n) => ((a % n) + n) % n;
  const pick = arr => arr[Math.floor(Math.random() * arr.length)];
  const hash = (a, b) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };

  const colCache = new Map();
  function col(c) {
    if (typeof c !== 'string') return c;
    let v = colCache.get(c);
    if (!v) {
      const n = parseInt(c.slice(1), 16);
      v = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
      colCache.set(c, v);
    }
    return v;
  }
  const toHex = rgb => '#' + rgb.map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
  const mix = (a, b, t) => { const A = col(a), B = col(b); return toHex(A.map((v, i) => v + (B[i] - v) * t)); };
  const darker = c => mix(mix(c, '#000000', 0.3), '#40306a', 0.18);
  const lighter = (c, t = 0.35) => mix(c, '#fff8e8', t);
  const tones = arr => arr.map(col);

  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + 0.5) / 16);
  const bayer = (x, y) => BAYER[((y & 3) << 2) | (x & 3)];
  const quantize = (b, tn, x, y) => tn[clamp(Math.floor(b * (tn.length - 1) + bayer(x, y)), 0, tn.length - 1)];

  function rng(seed) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return [c, c.getContext('2d')];
  }

  class Pix {
    constructor(w, h) {
      this.w = w;
      this.h = h;
      this.img = new ImageData(w, h);
      this.d = this.img.data;
    }
    set(x, y, c) {
      x = Math.round(x); y = Math.round(y);
      if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
      c = col(c);
      const i = (y * this.w + x) * 4;
      this.d[i] = c[0]; this.d[i + 1] = c[1]; this.d[i + 2] = c[2]; this.d[i + 3] = 255;
    }
    tint(x, y, c, a) {
      x = Math.round(x); y = Math.round(y);
      if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
      const i = (y * this.w + x) * 4;
      if (!this.d[i + 3]) return;
      c = col(c);
      for (let k = 0; k < 3; k++) this.d[i + k] += (c[k] - this.d[i + k]) * a;
    }
    rect(x, y, w, h, c) {
      x = Math.round(x); y = Math.round(y);
      c = col(c);
      for (let j = y; j < y + Math.round(h); j++) for (let i = x; i < x + Math.round(w); i++) this.set(i, j, c);
    }
    toCanvas() {
      const [cv, g] = makeCanvas(this.w, this.h);
      g.putImageData(this.img, 0, 0);
      return cv;
    }
  }

  // Rasterises a shape whose brightness comes from fn(x, y) (or -1 = outside),
  // quantised to a tone ramp with ordered dithering, plus an optional outline.
  function shadedMask(P, x0, y0, x1, y1, fn, tn, outline) {
    x0 = Math.floor(x0); y0 = Math.floor(y0); x1 = Math.ceil(x1); y1 = Math.ceil(y1);
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const v = new Float32Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) v[j * w + i] = fn(x0 + i, y0 + j);
    const inside = (i, j) => i >= 0 && j >= 0 && i < w && j < h && v[j * w + i] >= 0;
    if (outline) {
      const oc = col(outline);
      for (let j = -1; j <= h; j++) {
        for (let i = -1; i <= w; i++) {
          if (!inside(i, j) && (inside(i - 1, j) || inside(i + 1, j) || inside(i, j - 1) || inside(i, j + 1))) P.set(x0 + i, y0 + j, oc);
        }
      }
    }
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const b = v[j * w + i];
        if (b >= 0) P.set(x0 + i, y0 + j, quantize(b, tn, x0 + i, y0 + j));
      }
    }
  }

  const LIGHT = (() => { const v = [-0.5, -0.7, 0.5], l = Math.hypot(...v); return v.map(a => a / l); })();

  // Sphere-lit overlapping blobs (later blobs are in front).
  function blobFn(blobs, { clipY = Infinity, grain = 0.25, coarse = 1, ambient = null } = {}) {
    return (px, py) => {
      if (py > clipY) return -1;
      let res = -1;
      for (const [bx, by, br] of blobs) {
        const dx = px - bx, dy = py - by, d2 = dx * dx + dy * dy;
        if (d2 > br * br) continue;
        const nz = Math.sqrt(br * br - d2) / br;
        let b = (dx / br) * LIGHT[0] + (dy / br) * LIGHT[1] + nz * LIGHT[2];
        b = b * 0.55 + 0.4 + (hash(Math.floor(px / coarse), Math.floor(py / coarse)) - 0.5) * grain;
        if (ambient) b -= ambient(py);
        res = clamp(b, 0, 1);
      }
      return res;
    };
  }

  // ---------- Palettes (16-bit style, hue-shifted shadows) ----------
  const LEAF = tones(['#1a3828', '#22523a', '#2c703e', '#46923e', '#74b84a', '#acdc6c']);
  const LEAF_OUT = '#0f2218';
  const FAR_LEAF = tones(['#122a1e', '#183824', '#1f4a2c', '#2a5e34']);
  const PINE = tones(['#14342a', '#1c4a34', '#28643e', '#3a8248', '#62a858']);
  const PINE_OUT = '#0c1e16';
  const TRUNK = tones(['#38221a', '#563624', '#784e30', '#9a6a44']);
  const TRUNK_OUT = '#22140e';
  const ROCK = tones(['#36344a', '#504e66', '#6c6a84', '#8c8aa0', '#aeacbe', '#d0cedc']);
  const ROCK_OUT = '#1e1c2a';
  const GRASS = tones(['#357a3a', '#449040', '#56a646', '#6cbc52', '#8ed062', '#b4e47c']);
  const FLOOR = tones(['#22482c', '#2a5a30', '#346c36', '#40803c', '#58984a']);
  const GRAVEL = tones(['#5a5048', '#766a5e', '#928472', '#ae9e88', '#c8baa2']);
  const DIRT = tones(['#2e1a14', '#4a2c1c', '#643e26', '#805432', '#a06e44']);
  const WOOD = tones(['#4a2c1a', '#6e4426', '#946036', '#b8804a', '#dca468']);
  const WOOD_OUT = '#2a160c';
  const METAL = tones(['#34364a', '#53566c', '#777b94', '#a0a4ba', '#d0d4e4']);
  const MINE_DARK = tones(['#05040a', '#0e0b14', '#1a141e', '#2a2028']);
  const CLOUD = tones(['#9cb0dc', '#b8c8ee', '#d6e0f6', '#eef2fc', '#ffffff']);
  const SKY = tones(['#2a4cb0', '#3058c0', '#3a68d0', '#4a7cdc', '#5c90e4', '#72a6ec', '#8cbcf2', '#a8d0f6', '#c6e2fa', '#e2f2fe']);
  const HAZE = '#b6d2f2';

  // ---------- Tiny pixel font for signs ----------
  const GLYPHS = {
    F: ['111', '100', '110', '100', '100'],
    O: ['111', '101', '101', '101', '111'],
    R: ['110', '101', '110', '101', '101'],
    E: ['111', '100', '110', '100', '111'],
    S: ['111', '100', '111', '001', '111'],
    T: ['111', '010', '010', '010', '010'],
    M: ['10001', '11011', '10101', '10001', '10001'],
    I: ['111', '010', '010', '010', '111'],
    N: ['1001', '1101', '1011', '1001', '1001'],
  };
  const textWidth = s => [...s].reduce((w, ch) => w + GLYPHS[ch][0].length + 1, -1);
  function ptext(P, s, x, y, c) {
    for (const ch of s) {
      const gl = GLYPHS[ch];
      gl.forEach((row, r) => { for (let k = 0; k < row.length; k++) if (row[k] === '1') P.set(x + k, y + r, c); });
      x += gl[0].length + 1;
    }
  }

  // ---------- Scenery pieces ----------
  function trunk(P, x, top, base, tw) {
    x = Math.round(x); top = Math.round(top); base = Math.round(base);
    for (let y = top; y <= base; y++) {
      const half = Math.floor(tw / 2) + Math.max(0, y - (base - 4));
      P.set(x - half - 1, y, TRUNK_OUT);
      P.set(x + half, y, TRUNK_OUT);
      for (let i = -half; i < half; i++) {
        const b = 0.9 - (i + half) / (2 * half) * 0.75 + (hash(x + i * 3, y >> 1) - 0.5) * 0.3;
        P.set(x + i, y, quantize(b, TRUNK, x + i, y));
      }
    }
  }

  function oak(P, x, base, h, R) {
    trunk(P, x, base - h * 0.55, base, h > 85 ? 8 : 6);
    const cy = base - h * 0.72, r = h * 0.25;
    const blobs = [];
    const n = 7 + Math.floor(R() * 4);
    for (let i = 0; i < n; i++) {
      const a = R() * Math.PI * 2, dd = R() * r * 0.75;
      blobs.push([x + Math.cos(a) * dd * 1.2, cy + Math.sin(a) * dd * 0.8, r * (0.45 + R() * 0.3)]);
    }
    blobs.push([x, cy - r * 0.25, r * 0.65]);
    blobs.sort((a, b) => a[1] - b[1]);
    const fn = blobFn(blobs, { coarse: 2, grain: 0.3, ambient: py => clamp((py - (cy - r)) / (3 * r), 0, 1) * 0.2 });
    shadedMask(P, x - 2.1 * r, cy - 2 * r, x + 2.1 * r, cy + 2 * r, fn, LEAF, LEAF_OUT);
  }

  function pine(P, x, base, h) {
    trunk(P, x, base - h * 0.25, base, 4);
    const lh = h * 0.34;
    const layers = [0, 1, 2, 3].map(k => ({ bottom: base - h * 0.16 - k * h * 0.2, wb: h * 0.3 * (1 - k * 0.2) }));
    const fn = (px, py) => {
      let res = -1;
      for (const l of layers) {
        const row = py - (l.bottom - lh);
        if (row < 0 || row > lh) continue;
        const w = (l.wb * row / lh) * (0.82 + 0.18 * ((Math.floor(row) % 4) / 3));
        const dx = px - x;
        if (Math.abs(dx) > w) continue;
        const b = 0.72 - dx / (w + 1) * 0.35 - (row / lh) * 0.3 + (hash(px >> 1, py) - 0.5) * 0.22;
        res = clamp(b, 0, 1);
      }
      return res;
    };
    shadedMask(P, x - h * 0.32, base - h * 1.2, x + h * 0.32, base - h * 0.15, fn, PINE, PINE_OUT);
  }

  function bush(P, x, y, R, tn = LEAF, out = LEAF_OUT) {
    const r = 5 + R() * 3;
    const blobs = [[x - r * 0.75, y - r * 0.35, r * 0.7], [x + r * 0.75, y - r * 0.35, r * 0.7], [x, y - r * 0.7, r * 0.85]];
    shadedMask(P, x - 2 * r, y - 2 * r, x + 2 * r, y, blobFn(blobs, { clipY: y, coarse: 2 }), tn, out);
  }

  function stone(P, x, y, r) {
    const blobs = [[x, y, r], [x + r * 0.7, y + r * 0.2, r * 0.7]];
    shadedMask(P, x - r - 1, y - r - 1, x + 2 * r, y + 1, blobFn(blobs, { clipY: y + 1, grain: 0.2 }), ROCK, ROCK_OUT);
  }

  function mushroom(P, x, y, cap) {
    x = Math.round(x); y = Math.round(y);
    for (let j = y - 4; j <= y; j++) {
      P.set(x - 2, j, '#3a2418');
      P.set(x - 1, j, '#fff4e0');
      P.set(x, j, '#e8d4b4');
      P.set(x + 1, j, '#3a2418');
    }
    const cy = y - 4;
    const fn = (px, py) => {
      const dx = px - x + 0.5, dy = py - cy;
      if (dy > 0 || dx * dx / 20 + dy * dy / 12 > 1) return -1;
      return clamp(0.75 - dx * 0.07 + dy * 0.06, 0, 1);
    };
    shadedMask(P, x - 6, cy - 5, x + 6, cy, fn, tones(cap), '#3a0a14');
    P.set(x - 2, cy - 2, '#ffffff');
    P.set(x + 1, cy - 3, '#ffffff');
    P.set(x + 2, cy - 1, '#f0e8f0');
  }

  const FLOWERS = [['#ff6890', '#c83060'], ['#fff060', '#d8a830'], ['#ffffff', '#c0c8e8'], ['#b884ff', '#7850c8'], ['#68c8ff', '#3080d0']];
  function flower(P, x, y, [petal, shade]) {
    P.set(x, y, '#2e6a2a');
    P.set(x, y - 1, '#3e8a34');
    P.set(x - 1, y - 3, petal);
    P.set(x + 1, y - 3, shade);
    P.set(x, y - 4, petal);
    P.set(x, y - 2, shade);
    P.set(x, y - 3, '#fff2a0');
  }

  function tuft(P, x, y) {
    P.set(x, y, GRASS[1]);
    P.set(x - 1, y - 1, GRASS[2]);
    P.set(x + 1, y - 1, GRASS[2]);
    P.set(x + 1, y - 2, GRASS[4]);
    P.set(x - 2, y - 2, GRASS[4]);
  }

  function log(P, x, y) {
    x = Math.round(x); y = Math.round(y);
    for (let j = 0; j < 7; j++) {
      for (let i = 0; i < 24; i++) {
        const b = 0.85 - Math.abs(j - 2) * 0.17 + (hash((x + i) >> 2, j) - 0.5) * 0.15;
        P.set(x + i, y - 7 + j, quantize(b, WOOD, x + i, y - 7 + j));
      }
    }
    for (let i = -1; i <= 24; i++) { P.set(x + i, y - 8, WOOD_OUT); P.set(x + i, y, WOOD_OUT); }
    const fn = (px, py) => {
      const d = Math.hypot(px - (x + 24), py - (y - 4));
      if (d > 3.6) return -1;
      return d < 1 ? 0.45 : d < 2.2 ? 0.9 : 0.65;
    };
    shadedMask(P, x + 19, y - 9, x + 29, y + 1, fn, WOOD, WOOD_OUT);
  }

  function plank(P, x, y, w, h, vertical, outline = true) {
    x = Math.round(x); y = Math.round(y);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const t = vertical ? i / Math.max(1, w - 1) : j / Math.max(1, h - 1);
        const grain = vertical ? hash(x + i, (y + j) >> 2) : hash((x + i) >> 2, y + j);
        P.set(x + i, y + j, quantize(0.92 - t * 0.65 + (grain - 0.5) * 0.2, WOOD, x + i, y + j));
      }
    }
    if (outline) {
      for (let i = -1; i <= w; i++) { P.set(x + i, y - 1, WOOD_OUT); P.set(x + i, y + h, WOOD_OUT); }
      for (let j = 0; j < h; j++) { P.set(x - 1, y + j, WOOD_OUT); P.set(x + w, y + j, WOOD_OUT); }
    }
  }

  function board(P, x0, y0, w, left, label) {
    for (let row = 0; row < 11; row++) {
      const ext = Math.max(0, 5 - Math.abs(row - 5));
      const ox = left ? x0 - ext : x0;
      const len = w + ext;
      for (let i = 0; i < len; i++) {
        const edge = row === 0 || row === 10 || i === 0 || i === len - 1;
        const b = 0.95 - row / 10 * 0.55 + (hash((ox + i) >> 2, y0 + row) - 0.5) * 0.15;
        P.set(ox + i, y0 + row, edge ? WOOD_OUT : quantize(b, WOOD, ox + i, y0 + row));
      }
    }
    ptext(P, label, x0 + Math.round((w - textWidth(label)) / 2), y0 + 3, '#3a2014');
  }

  function signpost(P, x) {
    plank(P, x - 2, GROUND - 34, 4, 41, true);
    board(P, x - 34, GROUND - 33, 32, true, 'FOREST');
    board(P, x + 2, GROUND - 20, 28, false, 'MINE');
  }

  function crate(P, x, y, s) {
    plank(P, x, y - s, s, s, false);
    for (let i = 0; i < s; i++) {
      P.set(x + i, y - s + i, WOOD[1]);
      P.set(x + s - 1 - i, y - s + i, WOOD[1]);
    }
    for (let i = 0; i < s; i++) { P.set(x + i, y - s, WOOD[4]); P.set(x + i, y - 1, WOOD[0]); }
  }

  function barrel(P, x, y) {
    x = Math.round(x);
    for (let j = 0; j < 15; j++) {
      const half = j === 0 || j === 14 ? 5 : 6;
      P.set(x - half - 1, y - 15 + j, WOOD_OUT);
      P.set(x + half, y - 15 + j, WOOD_OUT);
      for (let i = -half; i < half; i++) {
        const hoop = j === 3 || j === 11;
        const b = 0.9 - (i + half) / (2 * half) * 0.75;
        P.set(x + i, y - 15 + j, quantize(b, hoop ? METAL : WOOD, x + i, y - 15 + j));
      }
    }
    for (let i = -5; i < 5; i++) { P.set(x + i, y - 16, WOOD_OUT); P.set(x + i, y, WOOD_OUT); }
  }

  const ORES = [
    { h: '#70707e', b: '#34343e', s: '#1a1a22', o: '#0c0c12', w: 40 },
    { h: '#f8e0c8', b: '#d0a070', s: '#9a6a40', o: '#3a2414', w: 25 },
    { h: '#fffbd0', b: '#ffd030', s: '#c88a10', o: '#4a2c08', w: 18, spark: true },
    { h: '#ffffff', b: '#58e8f0', s: '#2a98c0', o: '#0c3048', w: 10, spark: true },
    { h: '#ffd0d8', b: '#f03050', s: '#a01030', o: '#3a0818', w: 7, spark: true },
  ];
  function nugget(P, x, y, o) {
    for (const [dx, dy] of [[0, -1], [1, -1], [-1, 0], [2, 0], [-1, 1], [2, 1], [0, 2], [1, 2]]) P.set(x + dx, y + dy, o.o);
    P.set(x, y, o.h);
    P.set(x + 1, y, o.b);
    P.set(x, y + 1, o.b);
    P.set(x + 1, y + 1, o.s);
  }

  // ---------- Static world layer ----------
  const sparkPoints = [];
  const lanterns = [];

  function buildMain() {
    const P = new Pix(W, H);
    const R = rng(1234);
    const forestW = x => clamp((FOREST_END + 50 - x) / 100, 0, 1);
    const mineW = x => clamp((x - MINE_START + 60) / 100, 0, 1);
    const zoneAt = (x, y) => {
      const r = bayer(x, y), f = forestW(x);
      if (r < f) return 0;
      if (r < f + mineW(x)) return 2;
      return 1;
    };

    // Walkable ground: forest floor, meadow and gravel, ordered-dithered between zones
    for (let x = 0; x < W; x++) {
      const streak = Math.floor(hash(x, 0) * 4);
      for (let y = GROUND; y < SOIL_TOP; y++) {
        const z = zoneAt(x, y);
        const t = (y - GROUND) / (SOIL_TOP - GROUND);
        let c;
        if (z === 1) {
          let b = y < GROUND + 2 ? 0.95 : 0.4 + t * 0.35 + (hash(x, (y + streak) >> 2) - 0.5) * 0.35;
          c = quantize(b, GRASS, x, y);
        } else if (z === 0) {
          let b = y < GROUND + 2 ? 0.8 : 0.3 + t * 0.3 + (hash(x, (y + streak) >> 2) - 0.5) * 0.3;
          if (Math.sin(x * 0.05) * Math.sin(y * 0.35 + x * 0.021) > 0.55) b += 0.3;
          c = quantize(b, FLOOR, x, y);
        } else {
          const b = y < GROUND + 2 ? 0.75 : 0.35 + t * 0.25 + (hash(x, y) - 0.5) * 0.5;
          c = quantize(b, GRAVEL, x, y);
        }
        P.set(x, y, c);
      }
      const z = zoneAt(x, GROUND);
      if (z !== 2 && hash(x, 99) < 0.55) {
        const h = 1 + Math.floor(hash(x, 98) * 3);
        const tn = z === 0 ? FLOOR : GRASS;
        for (let k = 1; k <= h; k++) P.set(x, GROUND - k, tn[clamp(tn.length - 1 - (h - k), 2, tn.length - 1)]);
      }
    }

    // Earth cross-section with a grassy overhang; rock near the mine
    for (let x = 0; x < W; x++) {
      const lip = 2 + Math.floor(hash(x >> 1, 3) * 3);
      const wave = Math.floor(4 * Math.sin(x * 0.03));
      for (let y = SOIL_TOP; y < H; y++) {
        const z = zoneAt(x, y);
        const d = y - SOIL_TOP;
        if (d < lip && z !== 2) { P.set(x, y, (z === 0 ? FLOOR : GRASS)[d === lip - 1 ? 0 : 1]); continue; }
        if (d === lip && z !== 2) { P.set(x, y, DIRT[0]); continue; }
        let b = 0.85 - d / (H - SOIL_TOP) * 0.7 + (hash(x >> 1, y >> 1) - 0.5) * 0.25;
        if ((y + wave) % 14 === 0) b -= 0.3;
        P.set(x, y, quantize(b, z === 2 ? ROCK : DIRT, x, y));
      }
    }

    // Mountain that holds the mine
    const mtTop = new Int16Array(W).fill(GROUND);
    const ridge = x => {
      const t = clamp((x - (MINE_START - 30)) / 260, 0, 1);
      if (t <= 0) return GROUND;
      const bumps = 9 * Math.sin(x * 0.013) + 5 * Math.sin(x * 0.047 + 1) + 3 * Math.sin(x * 0.13);
      return GROUND - Math.max(2, Math.pow(t, 0.7) * 150 + bumps * t);
    };
    for (let x = 0; x < W; x++) mtTop[x] = Math.round(ridge(x - (x % 2)));
    const rockOut = col(ROCK_OUT);
    for (let x = MINE_START - 30; x < W; x++) {
      const top = mtTop[x];
      if (top >= GROUND) continue;
      const slope = mtTop[Math.min(W - 1, x + 3)] - mtTop[Math.max(0, x - 3)];
      const lit = slope < 0 ? 0.15 : slope > 0 ? -0.2 : 0;
      for (let y = top; y < GROUND; y++) {
        const dy = y - top;
        if (dy < 1 || (mtTop[x - 1] > y || mtTop[x + 1] > y) && dy < 2) { P.set(x, y, rockOut); continue; }
        let b = 0.55 + lit + (dy < 4 ? 0.3 : 0);
        b += (hash(x >> 1, (y + Math.floor(5 * Math.sin(x * 0.03))) >> 3) - 0.5) * 0.35;
        b += (hash(x, y) - 0.5) * 0.15;
        b -= clamp((y - (GROUND - 24)) / 24, 0, 1) * 0.25;
        P.set(x, y, quantize(b, ROCK, x, y));
      }
      if (slope <= 0 && hash(x, 7) < 0.35 && top < GROUND - 6) {
        P.set(x, top - 1, GRASS[3]);
        if (hash(x, 8) < 0.5) P.set(x, top - 2, GRASS[5]);
      }
    }
    for (let i = 0; i < 40; i++) {
      let x = Math.round(MINE_START + 30 + R() * (W - MINE_START - 40));
      let y = Math.round(mtTop[x] + 6 + R() * 30);
      for (let k = 0; k < 8 && y < GROUND - 2; k++) {
        P.set(x, y, ROCK[0]);
        P.set(x + 1, y, ROCK[4]);
        x += R() < 0.5 ? 1 : -1;
        y += 1;
      }
    }

    // ----- Forest (left) -----
    for (let x = 0; x < FOREST_END + 80; x++) {
      const m = clamp((FOREST_END + 80 - x) / 160, 0, 1);
      const hb = (62 + 14 * Math.sin(x * 0.045) + 7 * Math.sin(x * 0.13 + 2)) * m;
      if (hb < 1) continue;
      const top = Math.round(GROUND - hb);
      P.set(x, top, LEAF_OUT);
      for (let y = top + 1; y < GROUND; y++) {
        const b = 0.75 - (y - top) / 70 * 0.6 + (hash(x >> 2, y >> 2) - 0.5) * 0.45;
        P.set(x, y, quantize(b, FAR_LEAF, x, y));
      }
    }
    const trees = [];
    for (let i = 0; i < 80; i++) {
      const x = R() * (FOREST_END + 40);
      const edge = (x - (FOREST_END - 200)) / 240;
      if (edge > 0 && R() < edge) continue;
      trees.push({ x, base: GROUND - 6 + R() * 8, h: 55 + R() * 65, pine: R() < 0.45 });
    }
    trees.sort((a, b) => a.base - b.base);
    for (const t of trees) {
      if (t.pine) pine(P, t.x, t.base, t.h);
      else oak(P, t.x, t.base, t.h, R);
    }
    for (let i = 0; i < 18; i++) bush(P, 20 + R() * (FOREST_END - 40), GROUND + 3 + R() * 3, R);
    for (let i = 0; i < 22; i++) {
      mushroom(P, 10 + R() * (FOREST_END - 60), GROUND + 6 + R() * 4, R() < 0.75
        ? ['#6a1020', '#a01828', '#d83038', '#f86858']
        : ['#6a3a08', '#a86010', '#e09020', '#ffc050']);
    }
    log(P, 300, 204);
    log(P, 640, 203);

    // ----- Plain (center) -----
    for (let i = 0; i < 300; i++) tuft(P, Math.round(R() * (MINE_START - 40)), Math.round(GROUND + 5 + R() * 21));
    for (let i = 0; i < 6; i++) bush(P, FOREST_END + 40 + R() * (MINE_START - FOREST_END - 120), GROUND + 3, R);
    for (let i = 0; i < 10; i++) stone(P, FOREST_END + R() * (MINE_START - FOREST_END), GROUND + 4 + R() * 2, 2 + R() * 2.5);
    for (let i = 0; i < 340; i++) {
      flower(P, Math.round(FOREST_END - 60 + R() * (MINE_START - FOREST_END + 60)), Math.round(GROUND + 5 + R() * 21), FLOWERS[Math.floor(R() * FLOWERS.length)]);
    }
    signpost(P, 1200);

    // ----- Mine (right) -----
    for (let i = 0; i < 10; i++) stone(P, MINE_START + 100 + R() * (W - MINE_START - 120), GROUND + 4 + R() * 3, 2 + R() * 3);
    const totalW = ORES.reduce((s, o) => s + o.w, 0);
    for (let i = 0; i < 90; i++) {
      const x = Math.round(MINE_START + 40 + R() * (W - MINE_START - 50));
      const top = mtTop[x];
      if (top > GROUND - 20) continue;
      const y = Math.round(top + 8 + R() * (GROUND - top - 16));
      if (Math.abs(x - ENT_X) < 46 && y > ENT_TOP - 30) continue;
      let r = R() * totalW, ore = ORES[0];
      for (const o of ORES) { if ((r -= o.w) < 0) { ore = o; break; } }
      for (let k = 0; k < 3; k++) nugget(P, x + Math.floor(R() * 7 - 3), y + Math.floor(R() * 7 - 3), ore);
      if (ore.spark) sparkPoints.push([x, y]);
    }

    // Mine entrance: dark tunnel, timber frame, sign and lanterns
    const ex0 = ENT_X - 22, ex1 = ENT_X + 21;
    for (let y = ENT_TOP; y <= GROUND + 2; y++) {
      for (let x = ex0; x <= ex1; x++) {
        const e = Math.min(x - ex0, ex1 - x, y - ENT_TOP);
        const b = clamp(1 - e / 9, 0, 1) * 0.55 + (y > GROUND - 5 ? 0.25 : 0);
        P.set(x, y, quantize(b, MINE_DARK, x, y));
      }
    }
    for (const [inset, c] of [[6, '#2e2018'], [12, '#1e1610']]) {
      P.rect(ex0 + inset, ENT_TOP + inset + 4, ex1 - ex0 - 2 * inset + 1, 2, c);
      P.rect(ex0 + inset, ENT_TOP + inset + 4, 2, GROUND - ENT_TOP - inset - 3, c);
      P.rect(ex1 - inset - 1, ENT_TOP + inset + 4, 2, GROUND - ENT_TOP - inset - 3, c);
    }
    plank(P, ENT_X - 29, ENT_TOP - 2, 7, GROUND - ENT_TOP + 5, true);
    plank(P, ENT_X + 22, ENT_TOP - 2, 7, GROUND - ENT_TOP + 5, true);
    plank(P, ENT_X - 35, ENT_TOP - 10, 70, 9, false);
    for (let i = 0; i < 7; i++) {
      P.set(ENT_X - 22 + i, ENT_TOP + 6 - i, WOOD[2]);
      P.set(ENT_X - 22 + i, ENT_TOP + 7 - i, WOOD[0]);
      P.set(ENT_X + 21 - i, ENT_TOP + 6 - i, WOOD[2]);
      P.set(ENT_X + 21 - i, ENT_TOP + 7 - i, WOOD[0]);
    }
    P.rect(ENT_X - 10, ENT_TOP - 14, 1, 4, WOOD_OUT);
    P.rect(ENT_X + 9, ENT_TOP - 14, 1, 4, WOOD_OUT);
    plank(P, ENT_X - 15, ENT_TOP - 25, 30, 11, false);
    ptext(P, 'MINE', ENT_X - 9, ENT_TOP - 22, '#3a2014');

    for (const [lx, p] of [[ENT_X - 32, 0], [ENT_X + 32, 2.1]]) {
      P.rect(lx, ENT_TOP - 1, 1, 3, '#2a2a34');
      P.rect(lx - 2, ENT_TOP + 1, 5, 1, '#53566c');
      P.rect(lx - 2, ENT_TOP + 2, 5, 7, '#1e1e28');
      P.rect(lx - 1, ENT_TOP + 3, 3, 5, '#ffc848');
      P.set(lx - 1, ENT_TOP + 3, '#fff4c0');
      P.rect(lx - 2, ENT_TOP + 9, 5, 1, '#53566c');
      lanterns.push({ x: lx + 0.5, y: ENT_TOP + 5.5, p });
    }

    // Rails coming out of the tunnel
    const railX = 1583, railEnd = ENT_X + 14;
    for (let x = railX; x < railEnd; x += 7) plank(P, x, 203, 4, 2, false);
    for (let x = railX - 2; x < railEnd; x++) {
      P.set(x, 200, '#e8ecf8');
      P.set(x, 201, '#9aa0b8');
      P.set(x, 202, '#50546a');
    }
    for (let y = 199; y < 206; y++) for (let x = ex0 + 1; x < railEnd; x++) P.tint(x, y, '#05040a', 0.55);

    // Minecart full of ore
    for (const [bx, by, br] of [[1607, 187, 4], [1614, 185, 5], [1622, 187, 4]]) {
      shadedMask(P, bx - br - 1, by - br - 1, bx + br + 1, by + 1, blobFn([[bx, by, br]], { clipY: by, grain: 0.4 }), ROCK, ROCK_OUT);
    }
    for (const [x, y] of [[1606, 184], [1612, 181], [1617, 183], [1621, 184]]) nugget(P, x, y, ORES[2]);
    for (let y = 187; y <= 197; y++) {
      const inset = Math.floor((y - 187) / 5);
      const x0 = 1600 + inset, x1 = 1630 - inset;
      for (let x = x0; x <= x1; x++) {
        const edge = x === x0 || x === x1 || y === 197;
        const band = x === 1606 || x === 1624;
        const b = 0.85 - (y - 187) / 10 * 0.55 - (band ? 0.3 : 0);
        P.set(x, y, edge ? '#1e1e28' : y === 187 ? METAL[4] : quantize(b, METAL, x, y));
      }
    }
    for (const wx of [1607, 1623]) {
      shadedMask(P, wx - 3, 195, wx + 3, 201, (px, py) => (Math.hypot(px - wx, py - 198) <= 2.6 ? (px === wx && py === 198 ? 1 : 0.25) : -1), METAL, '#14141c');
    }

    barrel(P, 1570, 200);
    crate(P, 1738, 200, 12);
    crate(P, 1751, 200, 12);
    crate(P, 1744, 187, 12);
    for (let i = 0; i < 17; i++) {
      P.set(1773 - i * 0.4, 199 - i, WOOD[3]);
      P.set(1774 - i * 0.4, 199 - i, WOOD[1]);
    }
    for (let i = 0; i < 14; i++) {
      const dy = Math.round(Math.abs(i - 6.5) * 0.35);
      P.set(1760 + i, 181 + dy, METAL[4]);
      P.set(1760 + i, 182 + dy, METAL[2]);
      P.set(1760 + i, 183 + dy, '#1e1e28');
    }

    // Pebbles and roots in the earth cross-section
    for (let i = 0; i < 120; i++) {
      const x = R() * W, y = SOIL_TOP + 8 + R() * (H - SOIL_TOP - 10);
      stone(P, x, y, 1 + R() * 2);
    }
    for (let i = 0; i < 26; i++) {
      let x = Math.round(R() * (FOREST_END - 20)), y = SOIL_TOP + 3;
      for (let k = 0; k < 14 + R() * 14; k++) {
        P.set(x, y, TRUNK[1]);
        P.set(x + 1, y, TRUNK[0]);
        y += 1;
        x += R() < 0.3 ? -1 : R() < 0.6 ? 1 : 0;
      }
    }

    return P.toCanvas();
  }

  // ---------- Parallax layers ----------
  function buildSky() {
    const h = GROUND + 10 - SKY_TOP_Y;
    const P = new Pix(4, h);
    for (let y = 0; y < h; y++) {
      const t = Math.pow(clamp(y / (GROUND - SKY_TOP_Y), 0, 1), 1.5);
      const pos = t * (SKY.length - 1), i = Math.floor(pos), f = pos - i;
      for (let x = 0; x < 4; x++) P.set(x, y, bayer(x, y) < f ? SKY[Math.min(i + 1, SKY.length - 1)] : SKY[i]);
    }
    return P.toCanvas();
  }

  function buildFar() {
    const P = new Pix(W, H);
    const FAR = tones(['#5a68a8', '#6a78b8', '#7c8ac8', '#909ed6', '#a6b2e2']);
    const SNOW = tones(['#b0bce4', '#d0d8f2', '#eef2fc', '#ffffff']);
    const hz = col(HAZE);
    const ridge = x => GROUND - 70 - 40 * Math.sin(x * 0.004 + 1) - 22 * Math.sin(x * 0.011) - 10 * Math.sin(x * 0.027 + 2) - 5 * Math.sin(x * 0.07);
    for (let x = 0; x < W; x++) {
      const top = Math.round(ridge(x));
      const lit = clamp((ridge(x - 6) - ridge(x + 6)) / 6, -1, 1);
      const snowLine = GROUND - 118;
      for (let y = top; y < GROUND + 4; y++) {
        const depth = y - top;
        let c;
        if (top < snowLine && y < snowLine + (snowLine - top) * 0.3 + 3 * Math.sin(x * 0.2)) {
          c = quantize(0.6 + lit * 0.3 + (hash(x >> 1, y >> 1) - 0.5) * 0.2, SNOW, x, y);
        } else {
          c = quantize(0.5 + lit * 0.25 - depth / 160 + (hash(x >> 2, y >> 2) - 0.5) * 0.15, FAR, x, y);
        }
        if (bayer(x, y) < clamp((y - (GROUND - 70)) / 70, 0, 1) * 0.85) c = hz;
        P.set(x, y, c);
      }
    }
    return P.toCanvas();
  }

  function buildHills() {
    const P = new Pix(W, H);
    const R = rng(99);
    const HILL = tones(['#2c6448', '#387a50', '#469258', '#5aaa62', '#7cc272', '#a2d888']);
    const TREE = tones(['#1e4a38', '#28603e', '#347848', '#4a9052']);
    const ridge = x => GROUND - 32 - 18 * Math.sin(x * 0.009 + 0.5) - 10 * Math.sin(x * 0.023 + 1.7) - 5 * Math.sin(x * 0.051);
    for (let x = 0; x < W; x++) {
      const top = Math.round(ridge(x));
      const lit = ridge(x + 2) - ridge(x - 2) < 0 ? 0.1 : -0.1;
      for (let y = top; y < GROUND + 4; y++) {
        const d = y - top;
        const b = d === 0 ? 1 : 0.85 + lit - d / 50 * 0.6 + (hash(x >> 1, y >> 1) - 0.5) * 0.15;
        let c = quantize(b, HILL, x, y);
        if (bayer(x, y) < clamp((y - (GROUND - 20)) / 30, 0, 1) * 0.35) c = col(HAZE);
        P.set(x, y, c);
      }
    }
    for (let i = 0; i < 70; i++) {
      const x = R() * W;
      bush(P, x, ridge(x) + 6 + R() * 10, R, TREE, '#163628');
    }
    return P.toCanvas();
  }

  function buildCloud(w, h, seed) {
    const P = new Pix(w, h);
    const R = rng(seed);
    const n = 6;
    const blobs = [];
    for (let i = 0; i < n; i++) {
      const bx = w * 0.2 + i * (w * 0.6 / (n - 1));
      const r = h * 0.28 * (0.75 + Math.sin(i / (n - 1) * Math.PI) * 0.45 + R() * 0.1);
      blobs.push([bx, h * 0.64 - r * 0.35, r]);
    }
    const fn = blobFn(blobs, { clipY: Math.floor(h * 0.8), grain: 0.08 });
    shadedMask(P, 1, 1, w - 2, h - 2, (x, y) => { const b = fn(x, y); return b < 0 ? b : clamp(b + 0.15, 0, 1); }, CLOUD, '#9aaedc');
    return P.toCanvas();
  }

  // ---------- Characters (chibi) ----------
  const HAIR_TOP = [
    '.....hhhhhh.....',
    '...hhhhhhhhhh...',
    '..hhhLLLhhhhhh..',
    '.hhhLLhhhhhhhhh.',
    '.hhhhhhhhhhhhhh.',
    'Hhhhhhhhhhhhhhh.',
  ];
  const CAP_TOP = [
    '.....tttttt.....',
    '...tttttttttt...',
    '..tttttwwttttt..',
    '.ttttwwwwtttttt.',
    '.tttttwwtttttttt',
    'HhhhhhhhhTTTTTTT',
  ];
  const BOW_TOP = [
    '.....hhhhhh.....',
    '.xx.hhhhhhhhh...',
    'xXxhhLLLhhhhhh..',
    '.xxhLLhhhhhhhhh.',
    '.hhhhhhhhhhhhhh.',
    'Hhhhhhhhhhhhhhh.',
  ];
  const FACE = [
    'Hhhhhshhhhhhshh.',
    'Hhhsssssssssssk.',
    'Hhhssseessseesk.',
    'Hhhssswessswesk.',
    'HhhsssEEsssEEsk.',
    'Hhhssrrssssrrsk.',
    '.HhSsssssmsssS..',
    '..HSSsssssssS...',
  ];
  const FACE_BLINK = [
    'Hhhhhshhhhhhshh.',
    'Hhhsssssssssssk.',
    'Hhhsssssssssssk.',
    'Hhhssseessseesk.',
    'Hhhsssssssssssk.',
    'Hhhssrrssssrrsk.',
    '.HhSsssssmsssS..',
    '..HSSsssssssS...',
  ];
  const BOY_BODY = [
    '....cccccccc....',
    '...cccccccccC...',
    '...ccccccccCC...',
    '..sccccccccCCs..',
    '....pppppppP....',
    '....pppppppP....',
  ];
  const GIRL_BODY = [
    '.HHhccccccc.....',
    '.HHhcccccccC....',
    '.HH.cccccccCC...',
    '..HsccccccccCs..',
    '...ccccccccCC...',
    '..cccccccccCCC..',
  ];
  const BOY_LEGS = {
    stand: ['....ppp..ppP....', '....ppp..ppP....', '....bbbb.bbbb...', '....BBBB.BBBB...'],
    w1: ['...ppp....ppP...', '..ppp......ppP..', '.bbbb.......bbbb', '.BBBB.......BBBB'],
    w2: ['.....pppppP.....', '......pppP......', '.....bbbbbb.....', '.....BBBBBB.....'],
  };
  const GIRL_LEGS = {
    stand: ['..CCCCCCCCCCCC..', '.....ss..sS.....', '....bbbb.bbbb...', '....BBBB.BBBB...'],
    w1: ['..CCCCCCCCCCCC..', '....ss....sS....', '..bbbb....bbbb..', '..BBBB....BBBB..'],
    w2: ['..CCCCCCCCCCCC..', '......ssS.......', '.....bbbbbb.....', '.....BBBBBB.....'],
  };
  const OUTLINE = '#2a1a2e';

  const NPC_DEFS = [
    { name: 'Tom', kind: 'boy', top: CAP_TOP, c: { hair: '#7a4424', skin: '#ffd0b0', shirt: '#e8383c', pants: '#3058d0', shoes: '#6a3a1c', eye: '#3a2030', accent: '#e8383c' } },
    { name: 'Max', kind: 'boy', top: HAIR_TOP, spiky: true, c: { hair: '#2a2a3a', skin: '#d89a6a', shirt: '#38b058', pants: '#6a4a30', shoes: '#2a2a34', eye: '#2a3a8a', accent: '#38b058' } },
    { name: 'Lily', kind: 'girl', top: BOW_TOP, c: { hair: '#ffd858', skin: '#ffd8c0', shirt: '#ff80b8', pants: '#ff80b8', shoes: '#c82868', eye: '#2a6a9a', accent: '#ff4890' } },
    { name: 'Mia', kind: 'girl', top: BOW_TOP, c: { hair: '#d04820', skin: '#f8c098', shirt: '#9060e8', pants: '#9060e8', shoes: '#3a2a6a', eye: '#2a6a3a', accent: '#40c0f8' } },
  ];

  function chibiPalette(def) {
    const c = def.c;
    return {
      h: c.hair, H: darker(c.hair), L: lighter(c.hair, 0.45),
      s: c.skin, S: darker(c.skin),
      k: def.kind === 'boy' ? darker(c.skin) : c.hair,
      c: c.shirt, C: darker(c.shirt),
      p: c.pants, P: darker(c.pants),
      b: c.shoes, B: darker(c.shoes),
      t: c.accent, T: darker(c.accent), x: c.accent, X: darker(c.accent),
      e: c.eye, E: lighter(c.eye, 0.45), w: '#ffffff', r: '#ff9cae', m: '#b0485a',
    };
  }

  function renderSprite(rows, pal, outline = OUTLINE) {
    const w = rows[0].length, h = rows.length;
    const [c, g] = makeCanvas(w + 2, h + 2);
    const solid = (x, y) => y >= 0 && y < h && x >= 0 && x < w && rows[y][x] !== '.';
    g.fillStyle = outline;
    for (let y = -1; y <= h; y++) {
      for (let x = -1; x <= w; x++) {
        if (!solid(x, y) && (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1))) g.fillRect(x + 1, y + 1, 1, 1);
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const ch = rows[y][x];
        if (ch === '.') continue;
        g.fillStyle = pal[ch];
        g.fillRect(x + 1, y + 1, 1, 1);
      }
    }
    return c;
  }

  function flip(src) {
    const [c, g] = makeCanvas(src.width, src.height);
    g.translate(src.width, 0);
    g.scale(-1, 1);
    g.drawImage(src, 0, 0);
    return c;
  }

  const EMOTES = (() => {
    const defs = {
      heart: [['.XX.XX.', 'XwXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'], { X: '#ff4870', w: '#ffffff' }],
      note: [['..XX..', '..XXX.', '..X.XX', '..X...', 'XXX...', 'XXX...'], { X: '#4848c8' }],
      star: [['...X...', '..XXX..', 'XXXwXXX', '.XXXXX.', '..XXX..', '.XX.XX.', 'X.....X'], { X: '#ffd030', w: '#ffffff' }],
      bang: [['XX', 'XX', 'XX', 'XX', '..', 'XX'], { X: '#ff3838' }],
    };
    const out = {};
    for (const k in defs) out[k] = renderSprite(defs[k][0], defs[k][1], '#ffffff');
    return out;
  })();

  let time = 0;
  const npcs = [];

  class NPC {
    constructor(def, id) {
      this.name = def.name;
      this.id = id;
      const pal = chibiPalette(def);
      let top = def.top;
      if (def.spiky) top = ['....h.hhh.h.....'].concat(top.slice(1));
      const body = def.kind === 'boy' ? BOY_BODY : GIRL_BODY;
      const legs = def.kind === 'boy' ? BOY_LEGS : GIRL_LEGS;
      this.frames = {};
      for (const k of ['stand', 'w1', 'w2']) {
        this.frames[k] = [FACE, FACE_BLINK].map(face => {
          const right = renderSprite(top.concat(face, body, legs[k]), pal);
          return [flip(right), right];
        });
      }
      this.x = 1020 + id * 55 + Math.random() * 20;
      this.y = Math.random() * FEET_RANGE;
      this.tx = this.x;
      this.ty = this.y;
      this.dir = Math.random() < 0.5 ? -1 : 1;
      this.state = 'idle';
      this.timer = 0.5 + Math.random() * 2;
      this.speed = 16 + Math.random() * 8;
      this.anim = 0;
      this.jump = 0;
      this.dancing = false;
      this.race = null;
      this.say = '';
      this.sayT = 0;
      this.emote = null;
      this.emoteT = 0;
      this.blinkT = 1 + Math.random() * 3;
    }

    get feet() { return FEET_MIN + this.y; }

    walkTo(x, y) {
      this.tx = clamp(x, 30, W - 40);
      this.ty = clamp(y, 0, FEET_RANGE);
      this.state = 'walk';
    }

    speak(text, t) { this.say = text; this.sayT = t; }
    showEmote(kind, t) { this.emote = kind; this.emoteT = t; }

    pickTarget() {
      const others = npcs.filter(n => n !== this && n.state !== 'talk' && !n.race);
      if (others.length && Math.random() < 0.4) {
        const o = pick(others);
        this.walkTo(o.x + (o.x > this.x ? -22 : 22), o.y);
      } else {
        const range = 150 + Math.random() * 550;
        this.walkTo(this.x + (Math.random() < 0.5 ? -range : range), Math.random() * FEET_RANGE);
      }
    }

    finishRace() {
      const race = this.race;
      this.race = null;
      if (!race.winner) { race.winner = this; this.speak('I win!', 2); this.showEmote('star', 2); }
      else this.speak('So close!', 2);
    }

    update(dt) {
      if (this.sayT > 0) this.sayT -= dt;
      if (this.emoteT > 0) this.emoteT -= dt;
      this.blinkT -= dt;
      if (this.blinkT < -0.12) this.blinkT = 1.5 + Math.random() * 3.5;
      if (this.state === 'talk') return;
      this.jump = 0;
      if (this.state === 'idle') {
        this.anim = 0;
        this.timer -= dt;
        if (this.timer <= 0) this.pickTarget();
        else if (Math.random() < dt * 0.25) this.dir = -this.dir;
        return;
      }
      const sp = this.speed * (this.race ? 2.6 : 1);
      const dx = this.tx - this.x;
      this.y += clamp(this.ty - this.y, -8 * dt, 8 * dt);
      if (Math.abs(dx) < 1) {
        if (this.race) this.finishRace();
        this.state = 'idle';
        this.timer = 1 + Math.random() * 3;
        return;
      }
      this.dir = Math.sign(dx);
      this.x += this.dir * Math.min(Math.abs(dx), sp * dt);
      this.anim += dt * sp / 4;
    }

    get bob() { return this.state === 'walk' && Math.floor(this.anim) % 2 ? -1 : 0; }

    sprite() {
      let k = 'stand';
      if (this.state === 'walk') k = Math.floor(this.anim) % 2 ? 'w2' : 'w1';
      else if (this.dancing) k = Math.floor(time * 6) % 2 ? 'w1' : 'stand';
      return this.frames[k][this.blinkT < 0 ? 1 : 0][this.dir > 0 ? 1 : 0];
    }
  }

  // ---------- Interactions ----------
  const CHATS = [
    ['Hi {b}!', 'Hey {a}!'],
    ['Nice day, huh?', 'The best!'],
    ['Been in the mine?', 'Too spooky!'],
    ['I found gold!', 'No way!'],
    ['Saw a mushroom!', 'Red with spots?'],
    ['I love the forest.', 'Me too!'],
    ['Wanna be friends?', 'Yes!!'],
    ['Merry Christmas!', 'You too, {a}!'],
    ['Race you!', "You're on!", 'race'],
  ];
  const interactions = [];
  const cooldowns = new Map();
  const particles = [];
  const pairKey = (a, b) => (a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`);

  function burst(x, y, cols, n) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = 15 + Math.random() * 30;
      particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 15, life: 0.6 + Math.random() * 0.5, col: pick(cols) });
    }
  }

  function startInteraction(a, b) {
    const fmt = s => s.replace('{a}', a.name).replace('{b}', b.name);
    const r = Math.random();
    let steps, race = false, after = 'heart';
    if (r < 0.6) {
      const c = pick(CHATS);
      steps = [{ who: a, text: fmt(c[0]) }, { who: b, text: fmt(c[1]) }];
      race = c[2] === 'race';
      if (race) after = 'bang';
    } else if (r < 0.8) {
      steps = [{ who: a, text: 'High five!' }, { who: b, text: 'Yeah!', fx: 'jump' }];
      after = 'star';
    } else {
      steps = [{ who: a, text: 'Dance party!' }, { who: b, text: '\u266A \u266B \u266A', fx: 'dance', dur: 2.6 }];
      after = 'note';
    }
    for (const n of [a, b]) { n.state = 'talk'; n.anim = 0; }
    a.dir = Math.sign(b.x - a.x) || 1;
    b.dir = -a.dir;
    b.showEmote('bang', 0.7);
    interactions.push({ a, b, steps, i: 0, t: 0, race, after, fxDone: false });
  }

  function endInteraction(it) {
    const { a, b } = it;
    for (const n of [a, b]) {
      n.jump = 0;
      n.dancing = false;
      n.state = 'idle';
      n.timer = 0.3 + Math.random();
      n.showEmote(it.after, 1.2);
    }
    cooldowns.set(pairKey(a, b), 10 + Math.random() * 10);
    const left = a.x < b.x ? a : b, right = left === a ? b : a;
    if (it.race) {
      const dir = left.x > W / 2 ? -1 : 1;
      const goal = left.x + dir * (250 + Math.random() * 200);
      const race = { winner: null };
      for (const n of [a, b]) { n.race = race; n.speed = 16 + Math.random() * 8; n.walkTo(goal, n.y); }
    } else {
      left.walkTo(left.x - 60 - Math.random() * 200, Math.random() * FEET_RANGE);
      right.walkTo(right.x + 60 + Math.random() * 200, Math.random() * FEET_RANGE);
    }
  }

  function checkInteractions(dt) {
    for (const [k, v] of cooldowns) cooldowns.set(k, v - dt);
    for (let i = 0; i < npcs.length; i++) {
      for (let j = i + 1; j < npcs.length; j++) {
        const a = npcs[i], b = npcs[j];
        if (a.state === 'talk' || b.state === 'talk' || a.race || b.race) continue;
        const dx = Math.abs(a.x - b.x);
        if (dx < 16 || dx > 30 || Math.abs(a.y - b.y) > 7) continue;
        if ((cooldowns.get(pairKey(a, b)) || 0) > 0) continue;
        startInteraction(a, b);
      }
    }
  }

  function updateInteractions(dt) {
    for (let k = interactions.length - 1; k >= 0; k--) {
      const it = interactions[k], st = it.steps[it.i], { a, b } = it;
      it.t += dt;
      a.jump = b.jump = 0;
      a.dancing = b.dancing = false;
      if (st.fx === 'jump') {
        a.jump = b.jump = it.t < 0.6 ? Math.sin(it.t / 0.6 * Math.PI) * 8 : 0;
        if (!it.fxDone && it.t > 0.3) {
          it.fxDone = true;
          burst((a.x + b.x) / 2, Math.min(a.feet, b.feet) - 30, ['#ffffff', '#fce060', '#ffb020'], 16);
        }
      } else if (st.fx === 'dance') {
        a.dancing = b.dancing = true;
        a.jump = Math.abs(Math.sin(it.t * 7)) * 4;
        b.jump = Math.abs(Math.cos(it.t * 7)) * 4;
        a.dir = Math.sin(it.t * 3.5) > 0 ? 1 : -1;
        b.dir = -a.dir;
        if (Math.random() < dt * 8) {
          const n = pick([a, b]);
          burst(n.x, n.feet - 26, ['#ff5fa0', '#3cb4f0', '#fce060', '#6cd060'], 2);
        }
      }
      if (it.t >= (st.dur || 1.8)) {
        it.i++;
        it.t = 0;
        it.fxDone = false;
        if (it.i >= it.steps.length) {
          endInteraction(it);
          interactions.splice(k, 1);
        }
      }
    }
  }

  // ---------- Ambient life ----------
  const sparkles = [];
  let sparkTimer = 0;
  const butterflies = [['#ffffff', '#c0c8e8'], ['#fce060', '#d0a020'], ['#ff9ad0', '#d05890'], ['#9ad0ff', '#4a90d8']].map(([c1, c2]) => ({
    x: FOREST_END + 100 + Math.random() * (MINE_START - FOREST_END - 200),
    base: 172 + Math.random() * 20,
    ph: Math.random() * 10,
    vx: (Math.random() < 0.5 ? -1 : 1) * (6 + Math.random() * 6),
    c1, c2,
  }));
  const fireflies = Array.from({ length: 14 }, () => ({
    x: 40 + Math.random() * (FOREST_END - 80),
    y: 150 + Math.random() * 50,
    ph: Math.random() * 10,
    sp: 0.5 + Math.random(),
  }));

  // ---------- Setup ----------
  const skyCanvas = buildSky();
  const skyPattern = ctx.createPattern(skyCanvas, 'repeat-x');
  skyPattern.setTransform(new DOMMatrix([1, 0, 0, 1, 0, SKY_TOP_Y]));
  const farLayer = buildFar();
  const hillsLayer = buildHills();
  const mainLayer = buildMain();
  const cloudImgs = [buildCloud(64, 28, 5), buildCloud(44, 20, 9), buildCloud(84, 34, 13)];
  const CLOUD_SPAN = 2600;
  const clouds = Array.from({ length: 16 }, () => ({
    x: Math.random() * CLOUD_SPAN,
    y: -150 + Math.random() * 220,
    img: pick(cloudImgs),
    v: 2 + Math.random() * 4,
  }));
  NPC_DEFS.forEach((def, i) => npcs.push(new NPC(def, i)));

  const cam = { x: (FOREST_END + MINE_START) / 2, zoom: 1, minZoom: 0.35, maxZoom: 5 };
  let baseScale = 1, dpr = 1, sized = false;

  function resize() {
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(innerWidth * dpr);
    canvas.height = Math.round(innerHeight * dpr);
    baseScale = canvas.height / H;
    cam.minZoom = Math.max(canvas.width / W / baseScale, 0.35);
    if (!sized) {
      // Start wide enough to see the forest edge, the plain and the mine entrance.
      cam.zoom = Math.max(canvas.width / 1100 / baseScale, 0.7);
      sized = true;
    }
    cam.zoom = clamp(cam.zoom, cam.minZoom, cam.maxZoom);
  }
  addEventListener('resize', resize);
  resize();

  const keys = {};
  const KEY_NAMES = { Left: 'ArrowLeft', Right: 'ArrowRight', Up: 'ArrowUp', Down: 'ArrowDown' };
  const arrowKey = e => {
    const k = KEY_NAMES[e.key] || e.key;
    return k.startsWith('Arrow') ? k : e.code && e.code.startsWith('Arrow') ? e.code : null;
  };
  addEventListener('keydown', e => {
    const k = arrowKey(e);
    if (!k) return;
    e.preventDefault();
    if (!e.repeat) stepCamera(k);
    keys[k] = true;
  });
  addEventListener('keyup', e => {
    const k = arrowKey(e);
    if (k) keys[k] = false;
  });
  addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
  canvas.tabIndex = 0;
  canvas.addEventListener('pointerdown', () => { window.focus(); canvas.focus(); });
  window.focus();
  canvas.focus();

  function stepCamera(k) {
    if (k === 'ArrowUp') cam.zoom *= 1.15;
    if (k === 'ArrowDown') cam.zoom /= 1.15;
    cam.zoom = clamp(cam.zoom, cam.minZoom, cam.maxZoom);
    const viewW = canvas.width / (baseScale * cam.zoom);
    if (k === 'ArrowLeft') cam.x -= viewW * 0.1;
    if (k === 'ArrowRight') cam.x += viewW * 0.1;
  }

  // ---------- Update ----------
  function update(dt) {
    if (keys.ArrowUp) cam.zoom *= Math.exp(1.2 * dt);
    if (keys.ArrowDown) cam.zoom *= Math.exp(-1.2 * dt);
    cam.zoom = clamp(cam.zoom, cam.minZoom, cam.maxZoom);
    const scale = baseScale * cam.zoom;
    const pan = (canvas.width * 0.6 / scale) * dt;
    if (keys.ArrowLeft) cam.x -= pan;
    if (keys.ArrowRight) cam.x += pan;
    const viewW = canvas.width / scale;
    cam.x = clamp(cam.x, viewW / 2, W - viewW / 2);

    for (const n of npcs) n.update(dt);
    checkInteractions(dt);
    updateInteractions(dt);

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      p.vy += 60 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.life <= 0) particles.splice(i, 1);
    }

    sparkTimer -= dt;
    if (sparkTimer <= 0 && sparkPoints.length) {
      sparkTimer = 0.15 + Math.random() * 0.3;
      const [x, y] = pick(sparkPoints);
      sparkles.push({ x: x + Math.round(Math.random() * 4 - 2), y: y + Math.round(Math.random() * 4 - 2), t: 0 });
    }
    for (let i = sparkles.length - 1; i >= 0; i--) {
      sparkles[i].t += dt;
      if (sparkles[i].t > 0.6) sparkles.splice(i, 1);
    }

    for (const b of butterflies) {
      b.ph += dt;
      b.x += b.vx * dt;
      if (b.x < FOREST_END + 50 || b.x > MINE_START - 50) b.vx = -b.vx;
    }
    for (const f of fireflies) f.ph += dt * f.sp;
  }

  // ---------- Render ----------
  function stepRect(x, y, w, h, r) {
    ctx.fillRect(x + r, y, w - 2 * r, h);
    ctx.fillRect(x, y + r, w, h - 2 * r);
    ctx.fillRect(x + r / 2, y + r / 2, w - r, h - r);
  }

  function bubble(text, sx, sy, fs) {
    ctx.font = `600 ${fs}px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const padX = Math.round(fs * 0.6), padY = Math.round(fs * 0.3);
    const b = Math.max(2, Math.round(fs / 8)), u = 2 * Math.round(fs * 0.3);
    const bw = Math.round(ctx.measureText(text).width) + padX * 2, bh = Math.round(fs * 1.15) + padY * 2;
    sx = Math.round(sx);
    const bx = clamp(sx - Math.round(bw / 2), 2 * b + 4, canvas.width - bw - 2 * b - 4);
    const by = Math.round(sy - bh - u);
    ctx.fillStyle = 'rgba(30,10,50,0.3)';
    stepRect(bx + b, by + 2 * b, bw + 2 * b, bh + 2 * b, 2 * b);
    ctx.fillStyle = OUTLINE;
    stepRect(bx - b, by - b, bw + 2 * b, bh + 2 * b, 2 * b);
    ctx.fillRect(sx - u / 2 - b, by + bh, u + 2 * b, u / 2 + b);
    ctx.fillRect(sx - u / 4 - b, by + bh + u / 2, u / 2 + 2 * b, u / 2 + b);
    ctx.fillStyle = '#fffaf0';
    stepRect(bx, by, bw, bh, b);
    ctx.fillRect(sx - u / 2, by + bh - b, u, u / 2 + b);
    ctx.fillRect(sx - u / 4, by + bh + u / 2, u / 2, u / 2);
    ctx.fillStyle = '#eadcc8';
    ctx.fillRect(bx + b, by + bh - b, sx - u / 2 - bx - b, b);
    ctx.fillRect(sx + u / 2, by + bh - b, bx + bw - b - sx - u / 2, b);
    ctx.fillStyle = OUTLINE;
    ctx.fillText(text, bx + padX, by + bh / 2 + 1);
  }

  function windowBox(x, y, w, h) {
    const b = Math.max(2, Math.round(2 * dpr));
    ctx.fillStyle = '#0c0c24';
    stepRect(x - 2 * b, y - 2 * b, w + 4 * b, h + 4 * b, 2 * b);
    ctx.fillStyle = '#e8ecff';
    stepRect(x - b, y - b, w + 2 * b, h + 2 * b, b);
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, '#4060d8');
    g.addColorStop(1, '#101c68');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);
  }

  function shadowText(text, x, y, fs, color, align, weight = 600) {
    ctx.font = `${weight} ${fs}px ${FONT}`;
    ctx.textAlign = align;
    ctx.textBaseline = 'top';
    const o = Math.max(1, Math.round(fs / 10));
    ctx.fillStyle = '#0c0c24';
    ctx.fillText(text, x + o, y + o);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  function render() {
    const scale = baseScale * cam.zoom;
    const viewW = canvas.width / scale, viewH = canvas.height / scale;
    const camX = cam.x - viewW / 2;
    const camY = Math.min(H - viewH, FOCUS_Y - viewH / 2);
    const ox = Math.round(camX * scale), oy = Math.round(camY * scale);
    const snap = v => Math.round(v * scale) / scale;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = toHex(SKY[0]);
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(scale, 0, 0, scale, -ox, -oy);
    ctx.fillStyle = skyPattern;
    ctx.fillRect(Math.floor(camX) - 4, SKY_TOP_Y, Math.ceil(viewW) + 8, GROUND + 10 - SKY_TOP_Y);

    for (const c of clouds) {
      const lx = mod(c.x + time * c.v - camX * 0.3, CLOUD_SPAN) - 100;
      if (lx > viewW + 10) continue;
      ctx.drawImage(c.img, snap(camX + lx), snap(c.y));
    }
    ctx.drawImage(farLayer, snap(camX * 0.75), 0);
    ctx.drawImage(hillsLayer, snap(camX * 0.45), 0);
    ctx.drawImage(mainLayer, 0, 0);

    for (const L of lanterns) {
      const f = 0.75 + 0.25 * Math.sin(time * 9 + L.p) * Math.sin(time * 5.3 + L.p);
      const grd = ctx.createRadialGradient(L.x, L.y, 0, L.x, L.y, 22);
      grd.addColorStop(0, `rgba(255,200,90,${0.5 * f})`);
      grd.addColorStop(1, 'rgba(255,200,90,0)');
      ctx.fillStyle = grd;
      ctx.fillRect(L.x - 22, L.y - 22, 44, 44);
    }

    for (const f of fireflies) {
      const glow = Math.max(0, Math.sin(f.ph * 2.2));
      if (glow < 0.05) continue;
      const x = Math.round(f.x + Math.sin(f.ph * 0.7) * 20), y = Math.round(f.y + Math.sin(f.ph * 1.3) * 8);
      ctx.fillStyle = `rgba(220,255,120,${0.25 * glow})`;
      ctx.fillRect(x - 1, y - 1, 3, 3);
      ctx.fillStyle = `rgba(250,255,190,${glow})`;
      ctx.fillRect(x, y, 1, 1);
    }

    for (const s of sparkles) {
      const k = Math.sin(s.t / 0.6 * Math.PI);
      const arm = k > 0.66 ? 2 : k > 0.33 ? 1 : 0;
      ctx.fillStyle = '#fff8c0';
      ctx.fillRect(s.x - arm, s.y, 2 * arm + 1, 1);
      ctx.fillRect(s.x, s.y - arm, 1, 2 * arm + 1);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(s.x, s.y, 1, 1);
    }

    for (const b of butterflies) {
      const x = Math.round(b.x), y = Math.round(b.base + Math.sin(b.ph * 2) * 6);
      if (Math.sin(b.ph * 22) > 0) {
        ctx.fillStyle = b.c1; ctx.fillRect(x - 2, y - 2, 2, 2); ctx.fillRect(x + 1, y - 2, 2, 2);
        ctx.fillStyle = b.c2; ctx.fillRect(x - 2, y, 2, 1); ctx.fillRect(x + 1, y, 2, 1);
      } else {
        ctx.fillStyle = b.c1; ctx.fillRect(x - 1, y - 3, 1, 3); ctx.fillRect(x + 1, y - 3, 1, 3);
      }
      ctx.fillStyle = '#2a1a2e';
      ctx.fillRect(x, y - 2, 1, 3);
    }

    const sorted = npcs.slice().sort((a, b) => a.y - b.y);
    for (const n of sorted) {
      const f = Math.round(n.feet);
      const sw = Math.max(6, Math.round(14 - n.jump));
      ctx.fillStyle = 'rgba(20,10,40,0.3)';
      ctx.fillRect(Math.round(n.x - sw / 2), f - 1, sw, 2);
      ctx.fillRect(Math.round(n.x - sw / 2) + 1, f - 2, sw - 2, 1);
      ctx.drawImage(n.sprite(), Math.round(n.x) - 9, Math.round(f - 25 - n.jump + n.bob));
      if (n.emoteT > 0 && n.emote) {
        const img = EMOTES[n.emote];
        const hop = Math.round(Math.abs(Math.sin(n.emoteT * 6)) * 2);
        ctx.drawImage(img, Math.round(n.x) - Math.floor(img.width / 2), Math.round(f - 34 - img.height - n.jump - hop));
      }
    }

    for (const p of particles) {
      ctx.fillStyle = p.col;
      ctx.fillRect(Math.round(p.x), Math.round(p.y), 1, 1);
    }

    // Screen-space overlays
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const toScreen = (x, y) => [x * scale - ox, y * scale - oy];
    const fs = Math.round(clamp(scale * 3.2, 13 * dpr, 26 * dpr));
    const speaking = new Set();
    for (const it of interactions) {
      const n = it.steps[it.i].who;
      speaking.add(n);
      const [sx, sy] = toScreen(n.x, n.feet - 28 - n.jump);
      bubble(it.steps[it.i].text, sx, sy, fs);
    }
    for (const n of npcs) {
      if (n.sayT > 0 && !speaking.has(n)) {
        speaking.add(n);
        const [sx, sy] = toScreen(n.x, n.feet - 28 - n.jump);
        bubble(n.say, sx, sy, fs);
      }
    }
    if (cam.zoom >= 1.5) {
      const nfs = Math.round(clamp(scale * 1.8, 11 * dpr, 18 * dpr));
      for (const n of npcs) {
        if (speaking.has(n) || n.emoteT > 0) continue;
        const [sx, sy] = toScreen(n.x, n.feet - 28 - n.jump);
        shadowText(n.name, Math.round(sx), Math.round(sy - nfs - 2 * dpr), nfs, '#ffffff', 'center');
      }
    }

    const hfs = Math.round(14 * dpr), pad = Math.round(14 * dpr);
    ctx.font = `600 ${hfs}px ${FONT}`;
    const lines = ['\u2190 \u2192  Look around', '\u2191 \u2193  Zoom in / out'];
    const boxW = Math.max(...lines.map(l => ctx.measureText(l).width)) + hfs * 1.4;
    windowBox(pad, pad, boxW, hfs * 3.4);
    lines.forEach((l, i) => shadowText(l, pad + hfs * 0.7, pad + hfs * 0.55 + i * hfs * 1.25, hfs, '#ffffff', 'left'));

    const zone = cam.x < FOREST_END ? 'The Forest' : cam.x > MINE_START ? 'The Mine' : 'The Plain';
    const zfs = Math.round(18 * dpr);
    ctx.font = `700 ${zfs}px ${FONT}`;
    const zw = ctx.measureText(zone).width + zfs * 1.6;
    let zx = Math.max(canvas.width / 2 - zw / 2, pad * 3 + boxW);
    let zy = pad;
    if (zx + zw > canvas.width - pad) {
      zx = pad;
      zy = pad * 3 + hfs * 3.4;
    }
    windowBox(Math.round(zx), zy, zw, zfs * 1.7);
    shadowText(zone, zx + zw / 2, zy + zfs * 0.32, zfs, '#ffe880', 'center', 700);

    if (!document.hasFocus() && Math.floor(time * 2) % 2 === 0) {
      shadowText('Click here to play', canvas.width / 2, zy + zfs * 2.6, Math.round(16 * dpr), '#ffffff', 'center');
    }
  }

  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    time += dt;
    update(dt);
    render();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
