// マチツクル — 実在の地図の上でまちづくり
(() => {
'use strict';

// ===== 基本設定 =====
const CELL = 20;              // 1マスの大きさ（メートル）
const CK = 80;                // 1区画 = 80×80 マス（1.6km 四方）。実在データはこの単位で読み込む
const LOAD_ZOOM = 14.75;      // 東京23区モードで、この拡大率以上になると実在データを読み込む
const SAVE_V1 = 'machitsukuru-save-v1';
const E = 0, ROAD = 1, RES = 2, COM = 3, IND = 4, PARK = 5, POWER = 6, OLD = 7;
const NAMES = ['空き地', '道路', '住宅地', '商業地', '工業地', '公園', '発電所', '実在の建物'];
const ZONE_COL = { [RES]: '#2f9e5f', [COM]: '#2f6fd6', [IND]: '#d08a10' };
const ZONE_RGB = { [RES]: [47, 158, 95], [COM]: [47, 111, 214], [IND]: [208, 138, 16] };
const CAP = { [RES]: [0, 12, 36, 90], [COM]: [0, 8, 24, 60], [IND]: [0, 14, 30, 48] };
const POWER_R = 18;           // 発電所から電気が届く距離（マス）
const SPEED_MS = [0, 1500, 700, 250]; // 1か月が進むのにかかる時間
const TOOLS = [
  { id: 'pan', name: '見る・移動', color: '#ffffff', shape: 'none' },
  { id: 'road', name: '道路', cost: 10, type: ROAD, shape: 'line', color: '#555b68' },
  { id: 'res', name: '住宅地', cost: 5, type: RES, shape: 'rect', color: ZONE_COL[RES] },
  { id: 'com', name: '商業地', cost: 5, type: COM, shape: 'rect', color: ZONE_COL[COM] },
  { id: 'ind', name: '工業地', cost: 5, type: IND, shape: 'rect', color: ZONE_COL[IND] },
  { id: 'park', name: '公園', cost: 30, type: PARK, shape: 'rect', color: '#7ccf4f' },
  { id: 'power', name: '発電所', cost: 2500, type: POWER, shape: 'point', color: '#6a46d1' },
  { id: 'bulldoze', name: '取り壊し', cost: 5, type: E, shape: 'rect', color: '#ff5a3c' },
];
const PRESETS = [
  ['東京駅', 35.6812, 139.7671], ['渋谷', 35.6595, 139.7005], ['大阪・梅田', 34.7025, 135.4959],
  ['京都', 35.0036, 135.7681], ['札幌', 43.0687, 141.3508], ['那覇', 26.2124, 127.6809],
  ['ニューヨーク', 40.758, -73.9855], ['パリ', 48.8566, 2.3522],
];
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const HIGHWAY = '^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)(_link)?$';
const TOKYO_SEA = [35.54, 139.88];        // 東京湾の中の1点（海の塗りつぶしの起点）
const TOKYO_BBOX = '35.48,139.55,35.84,139.94';
const LANDUSE = { residential: RES, commercial: COM, retail: COM, industrial: IND };
const RES_B = /^(house|detached|residential|apartments|terrace|dormitory|semidetached_house|bungalow)$/;
const COM_B = /^(commercial|retail|office|hotel|supermarket|kiosk|shop)$/;
const IND_B = /^(industrial|warehouse|factory|manufacture|storage_tank)$/;

const $ = s => document.querySelector(s);
const fmt = n => Math.round(n).toLocaleString('ja-JP');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

// ===== 状態 =====
// S: 保存される街のデータ。D: S から計算し直せる値
let S = null, D = null;
let playing = false, speed = 1, tool = TOOLS[0], drag = null, hover = null, lastCw = 0;
let undoStack = [], pendingName = null, warned = false;
let queue = [], loadingChunk = -1, failedUntil = 0;
const chunkImg = new Map(), baseImg = new Map(); // 縮小表示・地形表示用の区画ごとの画像
const invalidate = (ck, base) => { chunkImg.delete(ck); if (base) baseImg.delete(ck); };
const LAND = { modern: [238, 240, 228, 255], edo: [234, 223, 195, 255] };
const WATER = { modern: [160, 203, 230, 255], edo: [121, 170, 196, 255] };

function newState(mode, W, H, origin) {
  const n = W * H, CW = Math.ceil(W / CK), CHn = Math.ceil(H / CK);
  return { v: 2, mode, name: '', W, H, CW, CHn, origin,
    type: new Uint8Array(n), level: new Uint8Array(n), water: new Uint8Array(n), real: new Uint8Array(n),
    ward: new Uint8Array(n), loaded: new Uint8Array(CW * CHn), chunkWard: new Uint8Array(CW * CHn),
    wards: [], opt: { roads: true, bld: true }, era: 'modern', terrain: false, box: null, year0: 2027,
    money: 20000, month: 0, taxR: 9, taxC: 9, taxI: 9, sandbox: false };
}
function initDerived() {
  const n = S.W * S.H;
  D = { acc: new Uint8Array(n), pw: new Uint8Array(n), val: new Uint8Array(n), reg: null,
    pop: 0, cj: 0, ij: 0, inc: 0, exp: 0, dem: { r: 1, c: .5, i: .7 } };
  chunkImg.clear(); baseImg.clear(); queue = []; loadingChunk = -1;
  updateRegion();
}

// ===== 地図 =====
const map = L.map('map', { zoomControl: false, zoomAnimation: false, zoomSnap: .25, zoomDelta: .5, minZoom: 3, maxZoom: 19, worldCopyJump: true })
  .setView([PRESETS[0][1], PRESETS[0][2]], 15);
const tiles = L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
  subdomains: 'abcd', maxZoom: 20,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
}).addTo(map);
const box = map.getContainer();
const cv = $('#cv'), ctx = cv.getContext('2d');

const mLngAt = lat => 111320 * Math.cos(lat * Math.PI / 180);
const makeOrigin = (north, west, midLat) => ({ lat0: north, lng0: west, mLat: 111320, mLng: mLngAt(midLat) });
const toLL = (x, y) => L.latLng(S.origin.lat0 - y * CELL / S.origin.mLat, S.origin.lng0 + x * CELL / S.origin.mLng);
const toGrid = (lat, lng) => [(lng - S.origin.lng0) * S.origin.mLng / CELL, (S.origin.lat0 - lat) * S.origin.mLat / CELL];
const ckOf = i => (((i / S.W) | 0) / CK | 0) * S.CW + ((i % S.W) / CK | 0);
function chunkClip(ck) {
  const cx = ck % S.CW, cy = (ck / S.CW) | 0;
  return { x0: cx * CK, y0: cy * CK, x1: Math.min(S.W, (cx + 1) * CK), y1: Math.min(S.H, (cy + 1) * CK) };
}
function areaBounds(lat, lng) {
  const h = CK * CELL / 2;
  return L.latLngBounds([lat - h / 111320, lng - h / mLngAt(lat)], [lat + h / 111320, lng + h / mLngAt(lat)]);
}

// ===== 実在の地図データ（OpenStreetMap）を取ってくる =====
async function overpass(q, progress) {
  let lastErr = null;
  for (let k = 0; k < OVERPASS.length * 2; k++) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 180000);
    try {
      const res = await fetch(OVERPASS[k % OVERPASS.length], { method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) });
      if (res.status === 429 || res.status === 504) { lastErr = new Error('サーバーが混雑中 ' + res.status); await sleep(4000); continue; }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const reader = res.body.getReader(), chunks = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value); got += value.length;
        if (progress) progress(got);
      }
      return JSON.parse(await new Blob(chunks).text());
    } catch (e) {
      lastErr = e; console.warn('地図データの取得に失敗', e);
    } finally { clearTimeout(timer); }
  }
  throw lastErr || new Error('地図データを取得できませんでした');
}

// 多角形を塗る（横に1行ずつ走査する方式。穴あき・飛び地にも対応）
function scanFill(rings, clip, f) {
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
    const xs = rows[r].sort((p, q) => p - q), base = (y0 + r) * S.W;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const a = Math.max(clip.x0, Math.ceil(xs[k] - .5)), b = Math.min(clip.x1 - 1, Math.ceil(xs[k + 1] - .5) - 1);
      for (let x = a; x <= b; x++) { f(base + x); hit = true; }
    }
  }
  return hit;
}
function strokeLine(g, clip, f) {
  for (let k = 1; k < g.length; k++) {
    const [ax, ay] = g[k - 1], [bx, by] = g[k];
    if (Math.max(ax, bx) < clip.x0 - 1 || Math.min(ax, bx) > clip.x1 + 1 || Math.max(ay, by) < clip.y0 - 1 || Math.min(ay, by) > clip.y1 + 1) continue;
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / .25));
    for (let s = 0; s <= steps; s++) {
      const x = Math.floor(ax + (bx - ax) * s / steps), y = Math.floor(ay + (by - ay) * s / steps);
      if (x >= clip.x0 && y >= clip.y0 && x < clip.x1 && y < clip.y1) f(y * S.W + x);
    }
  }
}
function strokeWide(g, w, clip, f) { // 幅のある線（運河・川）
  if (w <= 1) { strokeLine(g, clip, f); return; }
  const r = w / 2, R = Math.ceil(r);
  for (let k = 1; k < g.length; k++) {
    const [ax, ay] = g[k - 1], [bx, by] = g[k];
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / .25));
    for (let s = 0; s <= steps; s++) {
      const px = ax + (bx - ax) * s / steps, py = ay + (by - ay) * s / steps;
      for (let y = Math.floor(py) - R; y <= Math.floor(py) + R; y++) for (let x = Math.floor(px) - R; x <= Math.floor(px) + R; x++) {
        if (x < clip.x0 || y < clip.y0 || x >= clip.x1 || y >= clip.y1) continue;
        if ((x + .5 - px) ** 2 + (y + .5 - py) ** 2 <= r * r) f(y * S.W + x);
      }
    }
  }
}
const isWaterArea = t => t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir';
const isWaterLine = t => (t.waterway === 'river' || t.waterway === 'canal') && !t.tunnel;
// 川・池・運河を水面にする。exclude に名前が合うものは使わない
function importWater(els, clip, exclude) {
  const conv = geom => geom.map(p => toGrid(p.lat, p.lon)), set = i => { S.water[i] = 1; };
  for (const el of els) {
    const t = el.tags || {};
    if (exclude && exclude.test(t.name || '')) continue;
    if (el.type === 'way' && el.geometry) {
      if (isWaterArea(t)) scanFill([conv(el.geometry)], clip, set);
      else if (isWaterLine(t)) strokeWide(conv(el.geometry), t.waterway === 'canal' ? 2 : 1.2, clip, set);
    } else if (el.type === 'relation' && el.members && isWaterArea(t)) {
      const outs = el.members.filter(m => m.role === 'outer' && m.geometry).map(m => conv(m.geometry));
      for (const r of joinRings(outs)) scanFill([r], clip, set);
    }
  }
}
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
function classify(t, lu) {
  const b = t.building;
  const z = RES_B.test(b) ? RES : COM_B.test(b) ? COM : IND_B.test(b) ? IND : lu || OLD;
  const n = parseInt(t['building:levels'], 10);
  const lv = n >= 7 ? 3 : n >= 3 ? 2 : n >= 1 ? 1 : /^(apartments|office|commercial|hotel)$/.test(b) ? 2 : 1;
  return [z, lv];
}

// 1区画ぶんの実在データを街に取り込む
function importChunk(data, clip) {
  const park = [], bld = [], roads = [], lus = [];
  const conv = geom => geom.map(p => toGrid(p.lat, p.lon));
  importWater(data.elements || [], clip);
  for (const el of data.elements || []) {
    const t = el.tags || {};
    if (el.type !== 'way' || !el.geometry || isWaterArea(t) || isWaterLine(t)) continue;
    const g = conv(el.geometry);
    if (t.highway) roads.push(g);
    else if (t.building) bld.push([g, t]);
    else if (t.leisure === 'park') park.push(g);
    else if (LANDUSE[t.landuse]) lus.push([g, LANDUSE[t.landuse]]);
  }
  const cw = clip.x1 - clip.x0, lu = new Uint8Array(cw * (clip.y1 - clip.y0));
  const li = i => (((i / S.W) | 0) - clip.y0) * cw + (i % S.W - clip.x0);
  if (S.opt.bld) {
    for (const [g, z] of lus) scanFill([g], clip, i => { lu[li(i)] = z; });
    for (const g of park) scanFill([g], clip, i => { if (S.ward[i]) { S.type[i] = PARK; S.level[i] = 0; S.real[i] = 1; } });
    for (const [g, t] of bld) {
      const put = i => {
        if (!S.ward[i]) return;
        const [z, lv] = classify(t, lu[li(i)]);
        S.type[i] = z; S.level[i] = z === OLD ? 0 : lv; S.real[i] = 1; S.water[i] = 0;
      };
      if (!scanFill([g], clip, put)) { // マスより小さい建物は中心のマスに置く
        let sx = 0, sy = 0;
        for (const p of g) { sx += p[0]; sy += p[1]; }
        const x = Math.floor(sx / g.length), y = Math.floor(sy / g.length);
        if (x >= clip.x0 && y >= clip.y0 && x < clip.x1 && y < clip.y1) put(y * S.W + x);
      }
    }
  }
  if (S.opt.roads) for (const g of roads) strokeLine(g, clip, i => { if (S.ward[i]) { S.type[i] = ROAD; S.level[i] = 0; S.real[i] = 1; } });
}
function chunkQuery(ck) {
  const c = chunkClip(ck), sw = toLL(c.x0, c.y1), ne = toLL(c.x1, c.y0);
  const bb = `${sw.lat},${sw.lng},${ne.lat},${ne.lng}`;
  return `[out:json][timeout:90];(
way["highway"~"${HIGHWAY}"](${bb});
way["building"](${bb});
way["natural"="water"](${bb});way["waterway"="riverbank"](${bb});way["landuse"="reservoir"](${bb});
way["waterway"~"^(river|canal)$"](${bb});relation["natural"="water"](${bb});
way["leisure"="park"](${bb});
way["landuse"~"^(residential|commercial|retail|industrial)$"](${bb}););out geom;`;
}

// ===== 東京23区：境界と海岸線 =====
function simplify(ring) { // 15m より近い点を間引く
  const out = [ring[0]];
  for (const p of ring) {
    const q = out[out.length - 1];
    if (Math.hypot((p[0] - q[0]) * 111320, (p[1] - q[1]) * mLngAt(p[0])) > 15) out.push(p);
  }
  out.push(ring[ring.length - 1]);
  return out;
}
async function loadTokyo(progress, era, terrain) {
  const B = TOKYO_BBOX;
  const q = `[out:json][timeout:240];
area["name"="東京都"]["admin_level"="4"]->.t;
relation(area.t)["boundary"="administrative"]["admin_level"="7"]["name"~"区$"];out geom;
way["natural"="coastline"](${B});out geom;` + (terrain ? `
(way["natural"="water"](${B});way["waterway"="riverbank"](${B});relation["natural"="water"](${B});
way["waterway"~"^(river|canal)$"](${B}););out geom;` : '');
  const data = await overpass(q, progress);
  const wards = [], coast = [], waters = [];
  for (const el of data.elements || []) {
    const tg = el.tags || {};
    if (tg.natural === 'coastline') coast.push(el.geometry || []);
    else if (tg.boundary !== 'administrative') waters.push(el);
    else if (el.type === 'relation' && el.members) {
      const outs = el.members.filter(m => m.role === 'outer' && m.geometry).map(m => m.geometry.map(p => [p.lat, p.lon]));
      const rings = joinRings(outs).filter(r => r.length > 3).map(simplify);
      if (rings.length) wards.push({ name: tg.name || '', rings });
    }
  }
  if (wards.length < 20) throw new Error('23区の境界が見つかりませんでした（' + wards.length + '区）');
  let s = 90, n = -90, w = 180, e = -180;
  for (const wd of wards) for (const r of wd.rings) for (const [la, lo] of r) {
    s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo);
  }
  const m = .004, origin = makeOrigin(n + m, w - m, (s + n) / 2);
  const W = Math.ceil((e - w + 2 * m) * origin.mLng / CELL), H = Math.ceil((n - s + 2 * m) * origin.mLat / CELL);
  S = newState('tokyo', W, H, origin);
  S.era = era; S.terrain = terrain;
  S.name = era === 'edo' ? '江戸（東京23区）' : '東京23区';
  S.year0 = era === 'edo' ? 1800 : 2027;
  S.wards = wards;
  const all = { x0: 0, y0: 0, x1: W, y1: H }, g = r => r.map(([la, lo]) => toGrid(la, lo));
  wards.forEach((wd, k) => scanFill(wd.rings.map(g), all, i => { S.ward[i] = k + 1; }));
  if (era === 'edo') {
    const ED = window.EDO;
    fillSea([g(ED.coast)]);
    if (terrain) importWater(waters, all, ED.exclude);
    for (const c of ED.canals) strokeWide(g(c.pts), c.w, all, i => { S.water[i] = 1; });
    for (const p of ED.ponds) scanFill([g(p.ring)], all, i => { S.water[i] = 1; });
    for (const p of ED.islands) scanFill([g(p.ring)], all, i => { S.water[i] = 0; });
  } else {
    fillSea(coast.map(c => c.map(p => toGrid(p.lat, p.lon))));
    if (terrain) importWater(waters, all);
  }
  for (let i = 0; i < W * H; i++) if (S.ward[i]) S.chunkWard[ckOf(i)] = 1;
  if (terrain) S.loaded.fill(2); // 地形だけなら、もう全部読み込み済み
}
function fillSea(lines) {
  const n = S.W * S.H, wall = new Uint8Array(n), all = { x0: 0, y0: 0, x1: S.W, y1: S.H };
  for (const g of lines) strokeLine(g, all, i => { wall[i] = 1; });
  const [sx, sy] = toGrid(TOKYO_SEA[0], TOKYO_SEA[1]).map(Math.floor);
  if (sx < 0 || sy < 0 || sx >= S.W || sy >= S.H || wall[sy * S.W + sx]) return;
  const q = new Int32Array(n), seen = new Uint8Array(n);
  let h = 0, t = 0;
  q[t++] = sy * S.W + sx; seen[sy * S.W + sx] = 1;
  while (h < t) {
    const i = q[h++], x = i % S.W;
    for (const j of [x > 0 ? i - 1 : -1, x < S.W - 1 ? i + 1 : -1, i - S.W, i + S.W]) {
      if (j < 0 || j >= n || seen[j] || wall[j]) continue;
      seen[j] = 1; q[t++] = j;
    }
  }
  if (t > n * .5) { console.warn('海岸線が途切れていたので、海の塗りつぶしをやめました'); return; }
  for (let k = 0; k < t; k++) S.water[q[k]] = 1;
}

// ===== 区画の読み込み（東京23区モード） =====
const playable = i => {
  const ck = ckOf(i);
  return (S.ward[i] || S.water[i]) && (S.loaded[ck] === 2 || !S.chunkWard[ck]);
};
function expandBox(x0, y0, x1, y1) { // 街に何かがある範囲を広げる
  const b = S.box;
  if (b && x0 >= b.x0 && y0 >= b.y0 && x1 <= b.x1 && y1 <= b.y1) return false;
  S.box = b ? { x0: Math.min(b.x0, x0), y0: Math.min(b.y0, y0), x1: Math.max(b.x1, x1), y1: Math.max(b.y1, y1) } : { x0, y0, x1, y1 };
  return true;
}
function updateRegion() { // 計算が必要な範囲 = 街に何かがある範囲 + 発電所の届く距離
  if (S.box === undefined) { // 古い保存データ
    S.box = null;
    for (let ck = 0; ck < S.loaded.length; ck++) if (S.loaded[ck] === 2) { const c = chunkClip(ck); expandBox(c.x0, c.y0, c.x1, c.y1); }
  }
  const b = S.box, M = POWER_R + 5;
  D.reg = b ? { x0: Math.max(0, b.x0 - M), y0: Math.max(0, b.y0 - M), x1: Math.min(S.W, b.x1 + M), y1: Math.min(S.H, b.y1 + M) } : null;
}
function visibleCells() {
  const sz = map.getSize();
  const tl = map.containerPointToLatLng([0, 0]), br = map.containerPointToLatLng([sz.x, sz.y]);
  const g0 = toGrid(tl.lat, tl.lng), g1 = toGrid(br.lat, br.lng);
  return { x0: clamp(Math.floor(g0[0]), 0, S.W), x1: clamp(Math.ceil(g1[0]), 0, S.W),
    y0: clamp(Math.floor(g0[1]), 0, S.H), y1: clamp(Math.ceil(g1[1]), 0, S.H) };
}
function updateQueue() {
  if (!playing || S.mode !== 'tokyo') return;
  queue = [];
  if (map.getZoom() >= LOAD_ZOOM) {
    const v = visibleCells(), mid = [(v.x0 + v.x1) / 2, (v.y0 + v.y1) / 2];
    for (let cy = Math.floor(v.y0 / CK); cy * CK < v.y1; cy++) for (let cx = Math.floor(v.x0 / CK); cx * CK < v.x1; cx++) {
      const ck = cy * S.CW + cx;
      if (!S.loaded[ck] && S.chunkWard[ck]) queue.push(ck);
    }
    const d = ck => Math.hypot((ck % S.CW + .5) * CK - mid[0], (((ck / S.CW) | 0) + .5) * CK - mid[1]);
    queue.sort((a, b) => d(a) - d(b));
  }
  pump(); hud();
}
async function pump() {
  if (loadingChunk >= 0 || !queue.length || Date.now() < failedUntil) return;
  const ck = queue.shift(), st = S;
  if (st.loaded[ck]) { pump(); return; }
  loadingChunk = ck; st.loaded[ck] = 1; hud(); requestDraw();
  try {
    const data = await overpass(chunkQuery(ck), got => { if (S === st) $('#status').textContent = `実在の建物を読み込み中… ${fmt(got / 1024)} KB`; });
    if (S !== st) return;
    const c = chunkClip(ck);
    importChunk(data, c);
    st.loaded[ck] = 2; invalidate(ck, true);
    expandBox(c.x0, c.y0, c.x1, c.y1); updateRegion(); recompute(); count(); saveSoon();
  } catch (e) {
    if (S !== st) return;
    st.loaded[ck] = 0; failedUntil = Date.now() + 20000;
    toast('実在の地図データを読み込めませんでした。少し待ってから地図を動かすと、もう一度試します');
  } finally {
    if (S === st) { loadingChunk = -1; hud(); requestDraw(); setTimeout(pump, 1200); }
  }
}

// ===== 街の計算 =====
function recompute() {
  const R = D.reg;
  if (!R) return;
  const W = S.W, { acc, pw, val } = D, q = [];
  for (let y = R.y0; y < R.y1; y++) for (let x = R.x0; x < R.x1; x++) {
    const i = y * W + x;
    pw[i] = 0;
    if (S.type[i] === ROAD) { acc[i] = 0; q.push(i); } else acc[i] = 9;
  }
  for (let h = 0; h < q.length; h++) { // 道路からの距離（3マスまで）
    const i = q[h], d = acc[i];
    if (d >= 3) continue;
    const x = i % W, y = (i / W) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < R.x0 || ny < R.y0 || nx >= R.x1 || ny >= R.y1) continue;
      const j = ny * W + nx;
      if (acc[j] > d + 1) { acc[j] = d + 1; q.push(j); }
    }
  }
  for (let y = R.y0; y < R.y1; y++) for (let x = R.x0; x < R.x1; x++) { // 電気
    if (S.type[y * W + x] !== POWER) continue;
    for (let yy = Math.max(R.y0, y - POWER_R); yy <= Math.min(R.y1 - 1, y + POWER_R); yy++)
      for (let xx = Math.max(R.x0, x - POWER_R); xx <= Math.min(R.x1 - 1, x + POWER_R); xx++)
        if ((xx - x) ** 2 + (yy - y) ** 2 <= POWER_R * POWER_R) pw[yy * W + xx] = 1;
  }
  // 地価: 周り4マスの公園・工場・水辺・お店から計算（範囲の合計表を使って高速化）
  const rw = R.x1 - R.x0, rh = R.y1 - R.y0, w1 = rw + 1;
  const sat = f => {
    const s = new Int32Array(w1 * (rh + 1));
    for (let y = 0; y < rh; y++) {
      let row = 0;
      const base = (y + R.y0) * W + R.x0;
      for (let x = 0; x < rw; x++) { row += f(base + x); s[(y + 1) * w1 + x + 1] = s[y * w1 + x + 1] + row; }
    }
    return s;
  };
  const box = (s, x, y) => {
    const a = Math.max(0, x - 4), b = Math.max(0, y - 4), c = Math.min(rw, x + 5), d = Math.min(rh, y + 5);
    return s[d * w1 + c] - s[b * w1 + c] - s[d * w1 + a] + s[b * w1 + a];
  };
  const parks = sat(i => S.type[i] === PARK ? 1 : 0), inds = sat(i => S.type[i] === IND ? 1 : 0);
  const wat = sat(i => S.water[i] && S.type[i] === E ? 1 : 0), coms = sat(i => S.type[i] === COM ? S.level[i] : 0);
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    const v = 40 + Math.min(40, 8 * box(parks, x, y)) - Math.min(45, 6 * box(inds, x, y))
      + Math.min(15, 2 * box(wat, x, y)) + Math.min(15, box(coms, x, y));
    val[(y + R.y0) * W + x + R.x0] = clamp(v, 0, 100);
  }
}
function forRegion(f) {
  const R = D.reg;
  if (!R) return;
  for (let y = R.y0; y < R.y1; y++) for (let i = y * S.W + R.x0, e = y * S.W + R.x1; i < e; i++) f(i);
}
function count() {
  let p = 0, c = 0, ind = 0, road = 0, park = 0, pp = 0;
  forRegion(i => {
    const t = S.type[i], l = S.level[i];
    if (t === RES) p += CAP[RES][l];
    else if (t === COM) c += CAP[COM][l];
    else if (t === IND) ind += CAP[IND][l];
    else if (t === ROAD && !S.real[i]) road++;
    else if (t === PARK && !S.real[i]) park++;
    else if (t === POWER) pp++;
  });
  D.pop = p; D.cj = c; D.ij = ind;
  D.inc = Math.round(p * S.taxR * .012 + c * S.taxC * .02 + ind * S.taxI * .02);
  D.exp = Math.round(road * .15 + park * .3 + pp * 30);
  const jobs = c + ind;
  D.dem = {
    r: clamp((jobs * 1.25 + 80 - p) / (p * .25 + 80) - (S.taxR - 9) * .06, -1, 1),
    c: clamp((p * .32 - c + 20) / (c * .4 + 40) - (S.taxC - 9) * .06, -1, 1),
    i: clamp((p * .42 - ind + 30) / (ind * .4 + 40) - (S.taxI - 9) * .06, -1, 1),
  };
}
function tick() {
  count();
  const d = D.dem;
  forRegion(i => {
    const t = S.type[i];
    if (t < RES || t > IND || S.real[i]) return; // 実在の建物は、取り壊して再開発するまでそのまま
    const lv = S.level[i], ok = D.acc[i] <= 3 && D.pw[i];
    const dm = t === RES ? d.r : t === COM ? d.c : d.i;
    const v = D.val[i], max = t === IND ? 3 : v >= 70 ? 3 : v >= 45 ? 2 : 1;
    if (ok && dm > 0 && lv < max) { if (Math.random() < .03 + .1 * dm) { S.level[i] = lv + 1; invalidate(ckOf(i)); } }
    else if (lv > 0 && (!ok || dm < -.3 || lv > max) && Math.random() < .05) { S.level[i] = lv - 1; invalidate(ckOf(i)); }
  });
  S.month++;
  recompute(); count();
  if (!S.sandbox) S.money += D.inc - D.exp;
  if (S.money < 0 && !warned) { warned = true; toast('資金がマイナスです。税率を上げるか、支出を減らしましょう'); }
  if (S.money >= 0) warned = false;
  if (S.month % 12 === 0) save(true);
  requestDraw(); hud();
}

// ===== 描画 =====
let drawPending = false;
function requestDraw() {
  if (drawPending) return;
  drawPending = true;
  requestAnimationFrame(() => { drawPending = false; draw(); });
}
function building(px, py, cw, ch, col, lv) {
  const m = cw * (lv === 1 ? .2 : lv === 2 ? .12 : .05), w = cw - 2 * m, h = ch - 2 * m;
  ctx.fillStyle = 'rgba(0,0,0,.2)';
  ctx.fillRect(px + m + cw * .07, py + m + ch * .07, w, h);
  ctx.fillStyle = col;
  ctx.fillRect(px + m, py + m, w, h);
  ctx.fillStyle = 'rgba(255,255,255,.38)';
  ctx.fillRect(px + m + w * .12, py + m + h * .12, w * .76, h * .3);
  if (cw > 14 && lv >= 2) {
    ctx.fillStyle = 'rgba(20,30,50,.45)';
    const n = lv + 1, s = w / (n * 2 + 1);
    for (let r = 0; r < 2; r++) for (let k = 0; k < n; k++)
      ctx.fillRect(px + m + s * (k * 2 + 1), py + m + h * (.55 + r * .22), s, h * .12);
  }
}
function drawCell(i, px, py, cw, ch) {
  const t = S.type[i], lv = S.level[i];
  if (S.water[i] && t === E) { if (!S.terrain) { ctx.fillStyle = 'rgba(60,150,220,.18)'; ctx.fillRect(px, py, cw, ch); } return; }
  switch (t) {
    case ROAD:
      ctx.fillStyle = '#555b68'; ctx.fillRect(px - .3, py - .3, cw + .6, ch + .6); break;
    case RES: case COM: case IND: {
      const col = ZONE_COL[t];
      if (lv === 0) {
        ctx.fillStyle = col + '40'; ctx.fillRect(px, py, cw, ch);
        if (cw > 6) { ctx.strokeStyle = col + 'aa'; ctx.lineWidth = 1; ctx.strokeRect(px + 1.5, py + 1.5, cw - 3, ch - 3); }
      } else {
        if (S.real[i]) ctx.globalAlpha = .78;
        building(px, py, cw, ch, col, lv);
        ctx.globalAlpha = 1;
      }
      if (lv > 0 && !S.real[i] && !D.pw[i] && cw > 8) { ctx.fillStyle = '#d6202a'; ctx.beginPath(); ctx.arc(px + cw * .8, py + ch * .2, cw * .12, 0, 7); ctx.fill(); }
      break;
    }
    case PARK:
      ctx.fillStyle = '#a5dc79'; ctx.fillRect(px, py, cw, ch);
      if (cw > 8) {
        ctx.fillStyle = '#4b9d3a';
        for (const [a, b] of [[.3, .3], [.7, .45], [.4, .72]]) { ctx.beginPath(); ctx.arc(px + cw * a, py + ch * b, cw * .14, 0, 7); ctx.fill(); }
      }
      break;
    case POWER:
      ctx.fillStyle = '#6a46d1'; ctx.fillRect(px, py, cw, ch);
      ctx.fillStyle = '#ffd23f'; ctx.beginPath();
      ctx.moveTo(px + cw * .55, py + ch * .12); ctx.lineTo(px + cw * .3, py + ch * .55); ctx.lineTo(px + cw * .5, py + ch * .55);
      ctx.lineTo(px + cw * .42, py + ch * .88); ctx.lineTo(px + cw * .72, py + ch * .42); ctx.lineTo(px + cw * .52, py + ch * .42);
      ctx.closePath(); ctx.fill(); break;
    case OLD:
      ctx.fillStyle = 'rgba(120,108,98,.6)'; ctx.fillRect(px + cw * .06, py + ch * .06, cw * .88, ch * .88); break;
  }
}
function cellRGBA(i) { // 縮小表示用の1マス1ピクセルの色
  const t = S.type[i], lv = S.level[i];
  if (t === E) return S.water[i] && !S.terrain ? [60, 150, 220, 50] : null;
  if (t === ROAD) return [85, 91, 104, 255];
  if (t === PARK) return [165, 220, 121, 255];
  if (t === POWER) return [106, 70, 209, 255];
  if (t === OLD) return [120, 108, 98, 150];
  const c = ZONE_RGB[t];
  return [c[0], c[1], c[2], lv === 0 ? 90 : S.real[i] ? 200 : 255];
}
const baseRGBA = i => S.water[i] ? WATER[S.era] : S.ward[i] ? LAND[S.era] : null; // 地形モードの陸と水
function chunkImage(ck, cache = chunkImg, color = cellRGBA) {
  let c = cache.get(ck);
  if (c) return c;
  const cl = chunkClip(ck), w = cl.x1 - cl.x0, h = cl.y1 - cl.y0;
  c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'), im = g.createImageData(w, h), d = im.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const col = color((cl.y0 + y) * S.W + cl.x0 + x);
    if (col) d.set(col, (y * w + x) * 4);
  }
  g.putImageData(im, 0, 0);
  cache.set(ck, c);
  return c;
}
function draw() {
  const sz = map.getSize(), dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(sz.x * dpr) || cv.height !== Math.round(sz.y * dpr)) {
    cv.width = Math.round(sz.x * dpr); cv.height = Math.round(sz.y * dpr);
    cv.style.width = sz.x + 'px'; cv.style.height = sz.y + 'px';
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, sz.x, sz.y);
  if (!S || !playing) return;
  const v = visibleCells(), { x0, x1, y0, y1 } = v;
  if (x1 <= x0 || y1 <= y0) return;
  // 見えている範囲の四隅から、マスの画面上の大きさを求める
  const a = map.latLngToContainerPoint(toLL(x0, y0)), b = map.latLngToContainerPoint(toLL(x1, y1));
  const cw = (b.x - a.x) / (x1 - x0), ch = (b.y - a.y) / (y1 - y0);
  const px = x => a.x + (x - x0) * cw, py = y => a.y + (y - y0) * ch;
  lastCw = cw;
  if (S.mode === 'free') { ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(px(0), py(0), S.W * cw, S.H * ch); }
  const cx0 = Math.floor(x0 / CK), cx1 = Math.ceil(x1 / CK), cy0 = Math.floor(y0 / CK), cy1 = Math.ceil(y1 / CK);
  if (S.terrain) { // 地形モード: 陸と水を自前で塗る
    ctx.imageSmoothingEnabled = cw < 1;
    for (let cy = cy0; cy < cy1; cy++) for (let cx = cx0; cx < cx1; cx++) {
      const img = chunkImage(cy * S.CW + cx, baseImg, baseRGBA);
      ctx.drawImage(img, px(cx * CK), py(cy * CK), img.width * cw + .6, img.height * ch + .6);
    }
    ctx.imageSmoothingEnabled = true;
  }
  if (cw < 3) { // 縮小表示: 区画ごとの小さな画像を並べる
    for (let cy = cy0; cy < cy1; cy++) for (let cx = cx0; cx < cx1; cx++) {
      const ck = cy * S.CW + cx;
      if (S.loaded[ck] !== 2) continue;
      const img = chunkImage(ck);
      ctx.drawImage(img, px(cx * CK), py(cy * CK), img.width * cw, img.height * ch);
    }
  } else {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * S.W + x;
      if (S.type[i] !== E || (S.water[i] && !S.terrain)) drawCell(i, px(x), py(y), cw, ch);
    }
    if (cw >= 9) {
      ctx.strokeStyle = 'rgba(29,36,51,.08)'; ctx.lineWidth = 1; ctx.beginPath();
      for (let x = x0; x <= x1; x++) { ctx.moveTo(px(x), py(y0)); ctx.lineTo(px(x), py(y1)); }
      for (let y = y0; y <= y1; y++) { ctx.moveTo(px(x0), py(y)); ctx.lineTo(px(x1), py(y)); }
      ctx.stroke();
    }
    if (tool.id === 'power') { // 電気が届く範囲
      ctx.fillStyle = 'rgba(255,200,40,.22)';
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (D.pw[y * S.W + x]) ctx.fillRect(px(x), py(y), cw, ch);
    }
  }
  // 読み込み中の区画
  for (let cy = cy0; cy < cy1; cy++) for (let cx = cx0; cx < cx1; cx++) {
    if (S.loaded[cy * S.CW + cx] !== 1) continue;
    const X = px(cx * CK), Y = py(cy * CK), w = CK * cw, h = CK * ch;
    ctx.fillStyle = 'rgba(255,255,255,.45)'; ctx.fillRect(X, Y, w, h);
    ctx.strokeStyle = '#ff5a3c'; ctx.lineWidth = 2; ctx.setLineDash([6, 6]); ctx.strokeRect(X, Y, w, h); ctx.setLineDash([]);
    ctx.fillStyle = '#1d2433'; ctx.font = '800 15px "M PLUS Rounded 1c", sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('実在の建物を読み込み中…', X + w / 2, Y + h / 2); ctx.textAlign = 'start';
  }
  if (S.mode === 'free') {
    ctx.strokeStyle = '#ff5a3c'; ctx.lineWidth = 2; ctx.setLineDash([8, 6]);
    ctx.strokeRect(px(0), py(0), S.W * cw, S.H * ch); ctx.setLineDash([]);
  }
  // 置く場所の下見
  const cells = drag ? cellsFor(tool, drag.a, drag.b) : hover && tool.shape !== 'none' && cw >= 3 ? cellsFor(tool, hover, hover) : null;
  if (cells) {
    const p = plan(tool, cells), short = !S.sandbox && p.cost > S.money;
    ctx.fillStyle = short ? 'rgba(214,32,42,.5)' : tool.color + '99';
    for (const i of p.ok) ctx.fillRect(px(i % S.W), py((i / S.W) | 0), cw, ch);
  }
}

// ===== 建てる・壊す =====
function cellsFor(t, a, b) {
  const out = [], add = (x, y) => { if (x >= 0 && y >= 0 && x < S.W && y < S.H) out.push(y * S.W + x); };
  if (t.shape === 'point') add(b[0], b[1]);
  else if (t.shape === 'line') {
    const [x0, y0] = a, [x1, y1] = b, sx = Math.sign(x1 - x0) || 1, sy = Math.sign(y1 - y0) || 1;
    if (Math.abs(x1 - x0) >= Math.abs(y1 - y0)) {
      for (let x = x0; x !== x1 + sx; x += sx) add(x, y0);
      for (let y = y0 + sy; y !== y1 + sy; y += sy) add(x1, y);
    } else {
      for (let y = y0; y !== y1 + sy; y += sy) add(x0, y);
      for (let x = x0 + sx; x !== x1 + sx; x += sx) add(x, y1);
    }
  } else if (t.shape === 'rect') {
    for (let y = Math.min(a[1], b[1]); y <= Math.max(a[1], b[1]); y++)
      for (let x = Math.min(a[0], b[0]); x <= Math.max(a[0], b[0]); x++) add(x, y);
  }
  return out;
}
const isZone = t => t >= RES && t <= IND;
function plan(t, cells) {
  const ok = [];
  let cost = 0;
  for (const i of cells) {
    if (!playable(i)) continue;
    const cur = S.type[i];
    if (t.id === 'bulldoze') {
      if (cur === E) continue;
      cost += cur === OLD || S.real[i] && isZone(cur) ? 20 : cur === POWER ? 100 : 5; ok.push(i); continue;
    }
    if (cur === t.type) continue;
    if (cur !== E && !(isZone(cur) && S.level[i] === 0 && isZone(t.type))) continue;
    cost += t.cost * (S.water[i] ? (t.type === ROAD ? 3 : 4) : 1);
    ok.push(i);
  }
  return { ok, cost };
}
function apply(t, cells) {
  const { ok, cost } = plan(t, cells);
  if (!ok.length) return;
  if (!S.sandbox && cost > S.money) { toast(`お金が足りません（必要: ${fmt(cost)}）`); return; }
  // 「元に戻す」用に、変えるマスだけ前の状態を覚えておく
  undoStack.push({ cost: S.sandbox ? 0 : cost, cells: ok.map(i => [i, S.type[i], S.level[i], S.water[i], S.real[i]]) });
  if (undoStack.length > 30) undoStack.shift();
  let x0 = S.W, y0 = S.H, x1 = 0, y1 = 0;
  for (const i of ok) {
    S.type[i] = t.type; S.level[i] = 0; S.real[i] = 0;
    if (t.type !== E && t.type !== ROAD) S.water[i] = 0; // 道路は橋、それ以外は埋め立て
    const ck = ckOf(i), x = i % S.W, y = (i / S.W) | 0;
    invalidate(ck, true);
    if (S.loaded[ck] !== 2) S.loaded[ck] = 2; // 海だけの区画に初めて建てたとき
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
  }
  if (!S.sandbox) S.money -= cost;
  if (expandBox(x0, y0, x1, y1)) updateRegion();
  recompute(); count(); requestDraw(); hud();
}
function undo() {
  const u = undoStack.pop();
  if (!u) return;
  for (const [i, t, l, w, r] of u.cells) { S.type[i] = t; S.level[i] = l; S.water[i] = w; S.real[i] = r; invalidate(ckOf(i), true); }
  S.money += u.cost;
  recompute(); count(); requestDraw(); hud();
}

// ===== 入力 =====
function cellAt(e) {
  const r = box.getBoundingClientRect();
  const ll = map.containerPointToLatLng([e.clientX - r.left, e.clientY - r.top]);
  const [gx, gy] = toGrid(ll.lat, ll.lng);
  return [Math.floor(gx), Math.floor(gy)];
}
const pointers = new Set();
box.addEventListener('pointerdown', e => {
  pointers.add(e.pointerId);
  if (pointers.size > 1) { drag = null; $('#tip').hidden = true; requestDraw(); return; }
  if (!playing || tool.shape === 'none' || e.button > 0) return;
  if (e.target.closest('.leaflet-control')) return;
  e.preventDefault();
  if (lastCw < 3) { toast('もう少し拡大してから建ててください'); return; }
  const c = cellAt(e);
  drag = { a: c, b: c };
  box.setPointerCapture(e.pointerId);
  showTip(e); requestDraw();
});
box.addEventListener('pointermove', e => {
  if (!playing || tool.shape === 'none') return;
  const c = cellAt(e);
  if (drag) { if (c[0] !== drag.b[0] || c[1] !== drag.b[1]) { drag.b = c; requestDraw(); } showTip(e); }
  else if (e.pointerType === 'mouse') { hover = c; requestDraw(); }
});
function endPointer(e) {
  pointers.delete(e.pointerId);
  if (!drag) return;
  const d = drag;
  drag = null; $('#tip').hidden = true;
  if (e.type === 'pointerup') apply(tool, cellsFor(tool, d.a, d.b));
  requestDraw();
}
box.addEventListener('pointerup', endPointer);
box.addEventListener('pointercancel', endPointer);
box.addEventListener('pointerleave', () => { hover = null; requestDraw(); });
function showTip(e) {
  const p = plan(tool, cellsFor(tool, drag.a, drag.b)), tip = $('#tip');
  tip.textContent = `${tool.name} ${p.ok.length}マス ・ ${S.sandbox ? '無料' : fmt(p.cost)}`;
  tip.style.left = e.clientX + 16 + 'px'; tip.style.top = e.clientY - 34 + 'px';
  tip.hidden = false;
}
map.on('click', e => {
  if (!playing || tool.id !== 'pan') return;
  const [gx, gy] = toGrid(e.latlng.lat, e.latlng.lng), x = Math.floor(gx), y = Math.floor(gy);
  if (x < 0 || y < 0 || x >= S.W || y >= S.H) { $('#info').hidden = true; return; }
  inspect(y * S.W + x);
});
map.on('move zoom resize', requestDraw);
map.on('moveend zoomend', () => { updateQueue(); updateLabels(); });

function inspect(i) {
  const t = S.type[i], lv = S.level[i], lines = [], ck = ckOf(i);
  let title = NAMES[t] + (S.real[i] && t !== OLD ? '（実在）' : '');
  if (S.water[i] && t === E) title = '水面';
  if (S.mode === 'tokyo') {
    if (S.ward[i]) lines.push(S.wards[S.ward[i] - 1].name);
    else if (!S.water[i]) { title = '23区の外'; lines.push('ここには建てられません'); }
    if (S.chunkWard[ck] && S.loaded[ck] !== 2) lines.push('まだ実在のデータを読み込んでいません。拡大すると読み込みます');
  }
  if (isZone(t)) {
    lines.push(`発展度 ${lv} / 3`);
    lines.push(t === RES ? `住民 ${CAP[RES][lv]} 人` : `雇用 ${CAP[t][lv]} 人`);
    if (S.real[i]) lines.push('今ある建物です。取り壊すと再開発できます');
  }
  if (t === OLD) lines.push('学校・寺社などの建物です。取り壊すと再開発できます');
  if (S.water[i] && t === E) lines.push('建てると埋め立てになります（費用4倍）');
  if (S.water[i] && t === ROAD) lines.push('水の上の橋です');
  if (t === POWER) lines.push(`半径${POWER_R}マスに電気を送ります（維持費 30/月）`);
  if (D.reg) {
    lines.push(`道路まで ${D.acc[i] <= 3 ? 'OK' : '遠い（3マス以内に道路が必要）'}`);
    lines.push(`電気 ${S.real[i] ? '今の電力網' : D.pw[i] ? 'あり' : 'なし'}`);
    lines.push(`地価 ${D.val[i]}`);
  }
  const el = $('#info');
  el.innerHTML = '<button class="x" type="button" aria-label="閉じる">×</button><h3></h3>' + lines.map(() => '<p></p>').join('');
  el.querySelector('h3').textContent = title;
  el.querySelectorAll('p').forEach((p, k) => { p.textContent = lines[k]; });
  el.querySelector('.x').onclick = () => { el.hidden = true; };
  el.hidden = false;
}

function setTool(id) {
  tool = TOOLS.find(t => t.id === id) || TOOLS[0];
  document.querySelectorAll('#tools button').forEach(b => b.setAttribute('aria-pressed', b.dataset.id === tool.id));
  if (tool.id === 'pan') map.dragging.enable(); else { map.dragging.disable(); $('#info').hidden = true; }
  box.style.cursor = tool.id === 'pan' ? '' : 'crosshair';
  hover = null; requestDraw();
}
$('#tools').innerHTML = TOOLS.map((t, k) =>
  `<button type="button" data-id="${t.id}" title="キー ${k + 1}"><i style="background:${t.color};${t.id === 'pan' ? 'border:2px solid #9aa2b1' : ''}"></i>${t.name}<small>${t.cost ? fmt(t.cost) : '　'}</small></button>`).join('');
$('#tools').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setTool(b.dataset.id); });

function setSpeed(s) {
  speed = s;
  document.querySelectorAll('#speed button').forEach(b => b.setAttribute('aria-pressed', Number(b.dataset.s) === s));
}
$('#speed').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setSpeed(Number(b.dataset.s)); });

document.addEventListener('keydown', e => {
  if (!playing || e.target.closest('input') || $('.modal:not([hidden])')) return;
  if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); return; }
  if (e.key === ' ') { e.preventDefault(); setSpeed(speed ? 0 : 1); return; }
  if (e.key === 'Escape') { drag = null; $('#tip').hidden = true; setTool('pan'); return; }
  const k = Number(e.key);
  if (k >= 1 && k <= TOOLS.length) setTool(TOOLS[k - 1].id);
});

// ===== 区の境界と名前 =====
let wardLayer = null, labelLayer = null;
function ringCenter(r) {
  let A = 0, cx = 0, cy = 0;
  for (let k = 0; k < r.length - 1; k++) {
    const [y1, x1] = r[k], [y2, x2] = r[k + 1], f = x1 * y2 - x2 * y1;
    A += f; cx += (x1 + x2) * f; cy += (y1 + y2) * f;
  }
  return A ? [cy / (3 * A), cx / (3 * A)] : r[0];
}
function addWardLayer() {
  removeWardLayer();
  const rings = S.wards.flatMap(w => w.rings);
  const world = [[-85, -180], [-85, 180], [85, 180], [85, -180]];
  wardLayer = L.layerGroup([
    L.polygon([world, ...rings], { stroke: false, fillColor: '#1d2433', fillOpacity: .22, interactive: false }),
    L.polyline(rings, { color: '#1d2433', weight: 1.2, opacity: .5, interactive: false }),
  ]).addTo(map);
  labelLayer = L.layerGroup(S.wards.map(w => {
    const big = w.rings.reduce((p, q) => q.length > p.length ? q : p);
    return L.marker(ringCenter(big), { interactive: false, keyboard: false,
      icon: L.divIcon({ className: 'ward-label', html: `<span>${esc(w.name)}</span>`, iconSize: null }) });
  }));
  updateLabels();
}
function removeWardLayer() {
  if (wardLayer) wardLayer.remove();
  if (labelLayer) labelLayer.remove();
  wardLayer = labelLayer = null;
}
function updateLabels() {
  if (!labelLayer) return;
  if (map.getZoom() <= 13.5) labelLayer.addTo(map); else labelLayer.remove();
}

// ===== 画面表示 =====
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
}
function setBar(el, v) {
  const h = Math.abs(v) * 50;
  el.style.height = h + '%';
  el.style.top = v > 0 ? (50 - h) + '%' : '50%';
  el.className = v > 0 ? 'up' : 'down';
}
function hud() {
  if (!S || !D) return;
  const m = $('#money');
  m.textContent = S.sandbox ? '∞' : fmt(S.money);
  m.classList.toggle('neg', !S.sandbox && S.money < 0);
  $('#pop').textContent = fmt(D.pop);
  $('#jobs').textContent = fmt(D.cj + D.ij);
  $('#date').textContent = `${(S.year0 || 2027) + Math.floor(S.month / 12)}年${S.month % 12 + 1}月`;
  $('#cityname').textContent = S.name;
  setBar($('#dr'), D.dem.r); setBar($('#dc'), D.dem.c); setBar($('#di'), D.dem.i);
  $('#undo').disabled = !undoStack.length;
  $('#inc').textContent = fmt(D.inc); $('#exp').textContent = fmt(D.exp);
  let st = '';
  if (S.mode === 'tokyo' && playing && !S.terrain) {
    if (loadingChunk >= 0) st = `実在の建物を読み込み中（あと${queue.length + 1}区画）`;
    else if (map.getZoom() < LOAD_ZOOM) st = '拡大すると、その場所の実在の建物を読み込みます';
  }
  $('#status').textContent = st;
  $('#status').hidden = !st;
}

function openModal(id) { $(id).hidden = false; }
document.querySelectorAll('.modal .close').forEach(b => b.addEventListener('click', () => { b.closest('.modal').hidden = true; }));
function ask(msg) {
  return new Promise(res => {
    $('#confirmMsg').textContent = msg; openModal('#confirm');
    $('#confirmYes').onclick = () => { $('#confirm').hidden = true; res(true); };
    $('#confirmNo').onclick = () => { $('#confirm').hidden = true; res(false); };
  });
}

// 予算・ルール
for (const k of ['taxR', 'taxC', 'taxI']) {
  $('#' + k).addEventListener('input', e => {
    S[k] = Number(e.target.value); $('#' + k + 'o').textContent = S[k] + '%'; count(); hud();
  });
}
$('#sandbox').addEventListener('change', e => { S.sandbox = e.target.checked; hud(); });
$('#budgetBtn').onclick = () => {
  for (const k of ['taxR', 'taxC', 'taxI']) { $('#' + k).value = S[k]; $('#' + k + 'o').textContent = S[k] + '%'; }
  $('#sandbox').checked = S.sandbox; count(); hud(); openModal('#budget');
};
$('#helpBtn').onclick = () => openModal('#help');
$('#mapBtn').onclick = () => {
  const on = tiles.options.opacity === 0;
  tiles.setOpacity(on ? .45 : 0);
  $('#mapBtn').textContent = on ? '今の地図を消す' : '今の地図を重ねる';
};
$('#undo').onclick = undo;
$('#saveBtn').onclick = () => save(false);
$('#newBtn').onclick = async () => {
  if (!await ask('今の街を保存して、スタート画面に戻りますか？')) return;
  await save(true); showStart();
};

// ===== 保存（ブラウザの IndexedDB） =====
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('machitsukuru', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbPut(k, v) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(v, k);
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
  });
}
async function idbGet(k) {
  const db = await idb();
  return new Promise((res, rej) => {
    const r = db.transaction('kv').objectStore('kv').get(k);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function save(silent) {
  if (!S || !playing) return;
  try {
    await idbPut('save', { ...S, loaded: S.loaded.map(v => v === 2 ? 2 : 0) });
    if (!silent) toast('保存しました（このブラウザに保存されます）');
  } catch (e) { console.warn(e); if (!silent) toast('保存できませんでした'); }
}
let saveTimer;
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(() => save(true), 3000); }
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function readSave() {
  try { const o = await idbGet('save'); if (o && o.v === 2) return o; } catch (e) { console.warn(e); }
  try { // 最初の版（localStorage）の保存データを読み替える
    const o = JSON.parse(localStorage.getItem(SAVE_V1));
    if (!o || o.v !== 1) return null;
    const [lat, lng] = o.center, h = CK * CELL / 2;
    const st = newState('free', CK, CK, makeOrigin(lat + h / 111320, lng - h / mLngAt(lat), lat));
    Object.assign(st, { name: o.name, money: o.money, month: o.month, taxR: o.taxR, taxC: o.taxC, taxI: o.taxI, sandbox: o.sandbox,
      type: unb64(o.type), level: unb64(o.level), water: unb64(o.water), real: unb64(o.real) });
    st.ward.fill(1); st.chunkWard[0] = 1; st.loaded[0] = 2; st.wards = [{ name: o.name, rings: [] }];
    st.box = { x0: 0, y0: 0, x1: CK, y1: CK };
    return st;
  } catch (e) { return null; }
}

// ===== スタート画面 =====
let areaRect = null;
async function showStart() {
  playing = false; drag = null; queue = [];
  removeWardLayer();
  tiles.setOpacity(1);
  ['#hud', '#tools', '#info'].forEach(s => { $(s).hidden = true; });
  $('#start').hidden = false; $('#cross').hidden = false;
  map.dragging.enable(); box.style.cursor = '';
  if (!areaRect) areaRect = L.rectangle(areaBounds(map.getCenter().lat, map.getCenter().lng),
    { color: '#ff5a3c', weight: 3, dashArray: '8 6', fillOpacity: .08, interactive: false }).addTo(map);
  requestDraw();
  $('#cont').hidden = !(await readSave());
}
map.on('move', () => { if (areaRect) { const c = map.getCenter(); areaRect.setBounds(areaBounds(c.lat, c.lng)); } });
map.on('dragstart', () => { if (!playing) pendingName = null; });

function enterGame() {
  if (areaRect) { areaRect.remove(); areaRect = null; }
  $('#start').hidden = true; $('#cross').hidden = true;
  $('#hud').hidden = false; $('#tools').hidden = false;
  playing = true; undoStack = []; warned = false;
  if (S.mode === 'tokyo') addWardLayer();
  tiles.setOpacity(S.terrain ? 0 : 1);
  $('#mapBtn').hidden = !S.terrain;
  $('#mapBtn').textContent = '今の地図を重ねる';
  map.fitBounds(L.latLngBounds(toLL(0, S.H), toLL(S.W, 0)), { padding: [40, 40] });
  updateRegion(); recompute(); count(); hud(); setTool('pan'); setSpeed(1); requestDraw(); updateQueue();
}
const options = () => ({ roads: $('#optRoads').checked, bld: $('#optBld').checked });
const isSandbox = () => document.querySelector('input[name=mode]:checked').value === 'sandbox';
async function okToOverwrite() {
  return !(await readSave()) || ask('前回の街は上書きされます。新しく始めますか？');
}
async function startFree() {
  if (!await okToOverwrite()) return;
  const c = map.getCenter(), h = CK * CELL / 2;
  S = newState('free', CK, CK, makeOrigin(c.lat + h / 111320, c.lng - h / mLngAt(c.lat), c.lat));
  S.name = pendingName || '私の街';
  S.wards = [{ name: S.name, rings: [] }];
  S.ward.fill(1); S.chunkWard[0] = 1;
  S.sandbox = isSandbox(); S.opt = options();
  S.terrain = !S.opt.roads && !S.opt.bld;
  expandBox(0, 0, CK, CK);
  initDerived();
  if (S.opt.roads || S.opt.bld) {
    $('#loadmsg').textContent = '実在の地図データを読み込み中…';
    openModal('#loading');
    try {
      const data = await overpass(chunkQuery(0), got => { $('#loadmsg').textContent = `実在の地図データを受信中… ${fmt(got / 1024)} KB`; });
      importChunk(data, chunkClip(0));
    } catch (e) { toast('実在の地図データを読み込めませんでした。更地から始めます'); }
    $('#loading').hidden = true;
  }
  S.loaded[0] = 2;
  enterGame();
  save(true);
  setTimeout(() => toast('まず「道路」を引いて、その横に「住宅地」を塗り、「発電所」を建てよう'), 400);
}
async function startTokyo() {
  if (!await okToOverwrite()) return;
  const era = document.querySelector('input[name=era]:checked').value;
  const terrain = era === 'edo' || document.querySelector('input[name=load]:checked').value === 'terrain';
  const what = terrain ? '東京23区の地形' : '東京23区の境界と海岸線';
  $('#loadmsg').textContent = `${what}を読み込み中…（数十秒かかることがあります）`;
  openModal('#loading');
  try {
    await loadTokyo(got => { $('#loadmsg').textContent = `${what}を受信中… ${fmt(got / 1024)} KB`; }, era, terrain);
  } catch (e) {
    console.warn(e);
    $('#loading').hidden = true;
    S = null;
    toast('東京23区のデータを読み込めませんでした。時間をおいてもう一度試してください');
    return;
  }
  S.sandbox = isSandbox(); S.money = 100000;
  S.opt = terrain ? { roads: false, bld: false } : { roads: true, bld: true };
  initDerived();
  $('#loading').hidden = true;
  enterGame();
  save(true);
  setTimeout(() => toast(terrain
    ? (era === 'edo' ? '江戸の地形です。運河と海に囲まれた土地に、一から街をつくろう' : '建物のない東京です。道路を引いて、一から街をつくろう')
    : '作り替えたい場所を拡大すると、そこの実在の建物と道路を読み込みます'), 400);
}
async function continueCity() {
  const o = await readSave();
  if (!o) return;
  S = o;
  initDerived();
  enterGame();
}
$('#go').onclick = startFree;
$('#goTokyo').onclick = startTokyo;
document.querySelectorAll('input[name=era]').forEach(r => r.addEventListener('change', () => { // 江戸時代は地形だけ
  const edo = $('input[name=era][value=edo]').checked;
  $('input[name=load][value=real]').disabled = edo;
  if (edo) $('input[name=load][value=terrain]').checked = true;
}));
$('#cont').onclick = continueCity;
$('#presets').innerHTML = PRESETS.map((p, k) => `<button type="button" data-k="${k}">${p[0]}</button>`).join('');
$('#presets').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  const p = PRESETS[Number(b.dataset.k)];
  map.setView([p[1], p[2]], 15); pendingName = p[0];
});
$('#search').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('#q').value.trim(), list = $('#results');
  if (!q) return;
  list.innerHTML = '<li>探しています…</li>';
  try {
    const r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=ja&q=' + encodeURIComponent(q));
    const rows = await r.json();
    list.innerHTML = rows.length ? rows.map((_, k) => `<li><button type="button" data-k="${k}"></button></li>`).join('') : '<li>見つかりませんでした</li>';
    list.querySelectorAll('button').forEach(b => {
      const row = rows[Number(b.dataset.k)];
      b.textContent = row.display_name;
      b.onclick = () => { map.setView([Number(row.lat), Number(row.lon)], 15); pendingName = row.display_name.split(',')[0].trim(); list.innerHTML = ''; };
    });
  } catch (err) { list.innerHTML = '<li>検索できませんでした。時間をおいて試してください</li>'; }
});

// ===== 時間を進める =====
let last = performance.now(), elapsed = 0;
function loop(now) {
  const dt = Math.min(1000, now - last);
  last = now;
  if (playing && speed > 0) {
    elapsed += dt;
    if (elapsed >= SPEED_MS[speed]) { elapsed = 0; tick(); }
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
document.addEventListener('visibilitychange', () => { if (document.hidden) save(true); });

showStart();
})();
