// 地図の図形（多角形・線）をマス目に塗る処理。
// ゲーム（ブラウザ）と、地形データを作るスクリプト（scripts/bake-tokyo.js）の両方で使う。
(function (root) {
'use strict';

const CELL = 20; // 1マス = 20m
const mLngAt = lat => 111320 * Math.cos(lat * Math.PI / 180);
const makeOrigin = (north, west, midLat) => ({ lat0: north, lng0: west, mLat: 111320, mLng: mLngAt(midLat) });
// G = { W, H, origin } の盤面で、緯度経度 → マス目の座標（小数）
const toGrid = (G, lat, lng) => [(lng - G.origin.lng0) * G.origin.mLng / CELL, (G.origin.lat0 - lat) * G.origin.mLat / CELL];
const all = G => ({ x0: 0, y0: 0, x1: G.W, y1: G.H });

// 多角形を塗る（横に1行ずつ走査する方式。穴あき・飛び地にも対応）。1マスでも塗れば true
function scanFill(G, rings, clip, f) {
  let minY = Infinity, maxY = -Infinity;
  for (const r of rings) for (const p of r) { if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]; }
  const y0 = Math.max(clip.y0, Math.ceil(minY - .5)), y1 = Math.min(clip.y1 - 1, Math.ceil(maxY - .5) - 1);
  if (y0 > y1) return false;
  const rows = Array.from({ length: y1 - y0 + 1 }, () => []);
  for (const r of rings) {
    for (let k = 0; k < r.length; k++) {
      const [xa, ya] = r[k], [xb, yb] = r[(k + 1) % r.length];
      if (ya === yb) continue;
      const lo = Math.min(ya, yb), hi = Math.max(ya, yb);
      const c0 = Math.max(y0, Math.ceil(lo - .5)), c1 = Math.min(y1, Math.ceil(hi - .5) - 1);
      for (let cy = c0; cy <= c1; cy++) rows[cy - y0].push(xa + (cy + .5 - ya) * (xb - xa) / (yb - ya));
    }
  }
  let hit = false;
  for (let r = 0; r < rows.length; r++) {
    const xs = rows[r].sort((p, q) => p - q), base = (y0 + r) * G.W;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const a = Math.max(clip.x0, Math.ceil(xs[k] - .5)), b = Math.min(clip.x1 - 1, Math.ceil(xs[k + 1] - .5) - 1);
      for (let x = a; x <= b; x++) { f(base + x); hit = true; }
    }
  }
  return hit;
}
function strokeLine(G, g, clip, f) {
  for (let k = 1; k < g.length; k++) {
    const [ax, ay] = g[k - 1], [bx, by] = g[k];
    if (Math.max(ax, bx) < clip.x0 - 1 || Math.min(ax, bx) > clip.x1 + 1 || Math.max(ay, by) < clip.y0 - 1 || Math.min(ay, by) > clip.y1 + 1) continue;
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / .25));
    for (let s = 0; s <= steps; s++) {
      const x = Math.floor(ax + (bx - ax) * s / steps), y = Math.floor(ay + (by - ay) * s / steps);
      if (x >= clip.x0 && y >= clip.y0 && x < clip.x1 && y < clip.y1) f(y * G.W + x);
    }
  }
}
function strokeWide(G, g, w, clip, f) { // 幅のある線（運河・川）
  if (w <= 1) { strokeLine(G, g, clip, f); return; }
  const r = w / 2, R = Math.ceil(r);
  for (let k = 1; k < g.length; k++) {
    const [ax, ay] = g[k - 1], [bx, by] = g[k];
    if (Math.max(ax, bx) < clip.x0 - R || Math.min(ax, bx) > clip.x1 + R || Math.max(ay, by) < clip.y0 - R || Math.min(ay, by) > clip.y1 + R) continue;
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / .25));
    for (let s = 0; s <= steps; s++) {
      const px = ax + (bx - ax) * s / steps, py = ay + (by - ay) * s / steps;
      for (let y = Math.floor(py) - R; y <= Math.floor(py) + R; y++) for (let x = Math.floor(px) - R; x <= Math.floor(px) + R; x++) {
        if (x < clip.x0 || y < clip.y0 || x >= clip.x1 || y >= clip.y1) continue;
        if ((x + .5 - px) ** 2 + (y + .5 - py) ** 2 <= r * r) f(y * G.W + x);
      }
    }
  }
}
// 途切れた線をつないで輪にする（OpenStreetMap の relation 用）
function joinRings(ways) {
  const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;
  const pool = ways.map(w => w.slice()), rings = [];
  while (pool.length) {
    let ring = pool.shift();
    for (let guard = 0; !same(ring[0], ring[ring.length - 1]) && guard < 5000; guard++) {
      const end = ring[ring.length - 1];
      const k = pool.findIndex(w => same(w[0], end) || same(w[w.length - 1], end));
      if (k < 0) break;
      let w = pool.splice(k, 1)[0];
      if (!same(w[0], end)) w = w.reverse();
      ring = ring.concat(w.slice(1));
    }
    rings.push(ring);
  }
  return rings;
}
function simplify(ring, meters) { // 近すぎる点を間引く（[緯度, 経度] の輪）
  const out = [ring[0]];
  for (const p of ring) {
    const q = out[out.length - 1];
    if (Math.hypot((p[0] - q[0]) * 111320, (p[1] - q[1]) * mLngAt(p[0])) > meters) out.push(p);
  }
  out.push(ring[ring.length - 1]);
  return out;
}
const isWaterArea = t => t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir';
const isWaterLine = t => (t.waterway === 'river' || t.waterway === 'canal') && !t.tunnel;
// 川・池・運河を塗る。exclude に名前が合うものは使わない（only=true なら合うものだけ使う）
function importWater(G, els, clip, exclude, set, only) {
  const conv = geom => geom.map(p => toGrid(G, p.lat, p.lon));
  for (const el of els) {
    const t = el.tags || {};
    if (exclude && exclude.test(t.name || '') !== !!only) continue;
    if (el.type === 'way' && el.geometry) {
      if (isWaterArea(t)) scanFill(G, [conv(el.geometry)], clip, set);
      else if (isWaterLine(t)) strokeWide(G, conv(el.geometry), t.waterway === 'canal' ? 2 : 1.2, clip, set);
    } else if (el.type === 'relation' && el.members && isWaterArea(t)) {
      const outs = el.members.filter(m => m.role === 'outer' && m.geometry).map(m => conv(m.geometry));
      for (const r of joinRings(outs)) scanFill(G, [r], clip, set);
    }
  }
}
// 海岸線を壁にして、海の中の1点から塗り広げる。塗れたマスの印を返す（壁が途切れていたら null）
function floodSea(G, lines, seed) {
  const n = G.W * G.H, wall = new Uint8Array(n);
  for (const g of lines) strokeLine(G, g, all(G), i => { wall[i] = 1; });
  const [sx, sy] = toGrid(G, seed[0], seed[1]).map(Math.floor);
  if (sx < 0 || sy < 0 || sx >= G.W || sy >= G.H || wall[sy * G.W + sx]) return null;
  const q = new Int32Array(n), sea = new Uint8Array(n);
  let h = 0, t = 0;
  q[t++] = sy * G.W + sx; sea[sy * G.W + sx] = 1;
  while (h < t) {
    const i = q[h++], x = i % G.W;
    for (const j of [x > 0 ? i - 1 : -1, x < G.W - 1 ? i + 1 : -1, i - G.W, i + G.W]) {
      if (j < 0 || j >= n || sea[j] || wall[j]) continue;
      sea[j] = 1; q[t++] = j;
    }
  }
  return t > n * .5 ? null : sea;
}

// ===== 東京23区の地形 =====
const TOKYO_SEA = [35.54, 139.88];        // 東京湾の中の1点（海の塗りつぶしの起点）
const TOKYO_BBOX = '35.48,139.55,35.84,139.94';
// 23区の境界・海岸線・川や池を取ってくる問い合わせ。大きすぎないよう、川や池は範囲を4つに分ける
function tokyoQueries() {
  const head = '[out:json][timeout:300];';
  const [s, w, n, e] = TOKYO_BBOX.split(',').map(Number), ms = (s + n) / 2, mw = (w + e) / 2;
  const parts = [[s, w, ms, mw], [s, mw, ms, e], [ms, w, n, mw], [ms, mw, n, e]].map(b => b.join(','));
  return [
    head + `relation["boundary"="administrative"]["admin_level"="7"]["name"~"区$"](${TOKYO_BBOX});out geom;
way["natural"="coastline"](${TOKYO_BBOX});out geom;`,
    ...parts.map(B => head + `(way["natural"="water"](${B});way["waterway"="riverbank"](${B});relation["natural"="water"](${B});
way["waterway"~"^(river|canal)$"](${B}););out geom;`),
  ];
}
// ゲームの中で一度に取るとき用（遅い）
const tokyoQuery = () => tokyoQueries().map((q, i) => i ? q.replace('[out:json][timeout:300];', '\n') : q).join('');

// 1マス1バイトにまとめる: 下5ビット = 区の番号(1〜23), 32 = 今の海, 64 = 川・池, 128 = 江戸時代にはなかった川
const SEA = 32, INLAND = 64, NEW_WATER = 128;
function buildTokyo(elements, exclude) {
  const wards = [], coast = [], waters = [];
  for (const el of elements) {
    const tg = el.tags || {};
    if (tg.natural === 'coastline') coast.push(el.geometry || []);
    else if (tg.boundary !== 'administrative') waters.push(el);
    else if (el.type === 'relation' && el.members) {
      const outs = el.members.filter(m => m.role === 'outer' && m.geometry).map(m => m.geometry.map(p => [p.lat, p.lon]));
      const rings = joinRings(outs).filter(r => r.length > 3).map(r => simplify(r, 15));
      // 東京23区は admin_level 7 で名前が「区」で終わるもの（市も 7、政令指定都市の区は 8）
      if (rings.length && String(tg.admin_level) === '7' && /区$/.test(tg.name || '')) wards.push({ name: tg.name, rings });
    }
  }
  if (wards.length !== 23) throw new Error('23区の境界が正しく見つかりませんでした（' + wards.length + '区: ' + wards.map(w => w.name).join(' ') + '）');
  wards.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  let s = 90, n = -90, w = 180, e = -180;
  for (const wd of wards) for (const r of wd.rings) for (const [la, lo] of r) {
    s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo);
  }
  const m = .004, origin = makeOrigin(n + m, w - m, (s + n) / 2);
  const G = { W: Math.ceil((e - w + 2 * m) * origin.mLng / CELL), H: Math.ceil((n - s + 2 * m) * origin.mLat / CELL), origin };
  const cells = new Uint8Array(G.W * G.H), A = all(G), g = r => r.map(([la, lo]) => toGrid(G, la, lo));
  wards.forEach((wd, k) => scanFill(G, wd.rings.map(g), A, i => { cells[i] = (cells[i] & ~31) | (k + 1); }));
  const sea = floodSea(G, coast.map(c => c.map(p => toGrid(G, p.lat, p.lon))), TOKYO_SEA);
  if (sea) for (let i = 0; i < cells.length; i++) if (sea[i]) cells[i] |= SEA;
  importWater(G, waters, A, exclude, i => { cells[i] |= INLAND; });
  if (exclude) importWater(G, waters, A, exclude, i => { cells[i] |= NEW_WATER; }, true);
  return { ...G, cells, wards, seaOk: !!sea };
}
// 時代ごとの水面を作る
function eraWater(T, era, EDO) {
  const n = T.W * T.H, water = new Uint8Array(n), c = T.cells;
  if (era !== 'edo') {
    for (let i = 0; i < n; i++) if (c[i] & (SEA | INLAND | NEW_WATER)) water[i] = 1;
    return water;
  }
  const A = all(T), g = r => r.map(([la, lo]) => toGrid(T, la, lo));
  const sea = floodSea(T, [g(EDO.coast)], TOKYO_SEA);
  for (let i = 0; i < n; i++) if ((c[i] & INLAND && !(c[i] & NEW_WATER)) || (sea && sea[i])) water[i] = 1;
  for (const k of EDO.canals) strokeWide(T, g(k.pts), k.w, A, i => { water[i] = 1; });
  for (const p of EDO.ponds) scanFill(T, [g(p.ring)], A, i => { water[i] = 1; });
  for (const p of EDO.islands) scanFill(T, [g(p.ring)], A, i => { water[i] = 0; });
  return water;
}

// 同じ値が続くところをまとめて小さくする（値1バイト + 長さ）
function encodeRuns(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length;) {
    let j = i + 1;
    while (j < bytes.length && bytes[j] === bytes[i]) j++;
    out.push(bytes[i]);
    let len = j - i;
    while (len >= 128) { out.push((len & 127) | 128); len >>>= 7; }
    out.push(len);
    i = j;
  }
  return Uint8Array.from(out);
}
function decodeRuns(runs, n) {
  const out = new Uint8Array(n);
  let p = 0, o = 0;
  while (p < runs.length && o < n) {
    const v = runs[p++];
    let len = 0, shift = 0, b;
    do { b = runs[p++]; len |= (b & 127) << shift; shift += 7; } while (b & 128);
    out.fill(v, o, o + len); o += len;
  }
  return out;
}

const Raster = { CELL, mLngAt, makeOrigin, toGrid, scanFill, strokeLine, strokeWide, joinRings, simplify,
  isWaterArea, isWaterLine, importWater, floodSea, TOKYO_SEA, TOKYO_BBOX, tokyoQuery, tokyoQueries, buildTokyo, eraWater,
  SEA, INLAND, NEW_WATER, encodeRuns, decodeRuns };
if (typeof module !== 'undefined' && module.exports) module.exports = Raster;
else root.Raster = Raster;
})(typeof window !== 'undefined' ? window : globalThis);
