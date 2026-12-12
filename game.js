// マチツクル — 実在の地図の上でまちづくり
(() => {
'use strict';

// ===== 基本設定 =====
const CELL = 20;              // 1マスの大きさ（メートル）
const N = 80;                 // 街の広さ: N×N マス（80×20m = 1.6km 四方）
const SAVE_KEY = 'machitsukuru-save-v1';
const E = 0, ROAD = 1, RES = 2, COM = 3, IND = 4, PARK = 5, POWER = 6, OLD = 7;
const NAMES = ['空き地', '道路', '住宅地', '商業地', '工業地', '公園', '発電所', '実在の建物'];
const ZONE_COL = { [RES]: '#2f9e5f', [COM]: '#2f6fd6', [IND]: '#d08a10' };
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

const $ = s => document.querySelector(s);
const fmt = n => Math.round(n).toLocaleString('ja-JP');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ===== 状態 =====
const newState = () => ({
  center: null, name: '', type: new Uint8Array(N * N), level: new Uint8Array(N * N),
  water: new Uint8Array(N * N), real: new Uint8Array(N * N),
  money: 20000, month: 0, taxR: 9, taxC: 9, taxI: 9, sandbox: false,
});
let S = newState();
const D = { acc: new Uint8Array(N * N), pw: new Uint8Array(N * N), val: new Uint8Array(N * N),
  pop: 0, cj: 0, ij: 0, inc: 0, exp: 0, dem: { r: 1, c: .5, i: .7 } };
let geo = null, playing = false, speed = 1, tool = TOOLS[0], drag = null, hover = null;
let undoStack = [], pendingName = null, warned = false;

// ===== 地図 =====
const map = L.map('map', { zoomControl: false, zoomAnimation: false, zoomSnap: .25, zoomDelta: .5, minZoom: 3, maxZoom: 19, worldCopyJump: true })
  .setView([PRESETS[0][1], PRESETS[0][2]], 15);
L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
  subdomains: 'abcd', maxZoom: 20,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
}).addTo(map);
const box = map.getContainer();
const cv = $('#cv'), ctx = cv.getContext('2d');

function areaBounds(lat, lng) {
  const mLat = 111320, mLng = 111320 * Math.cos(lat * Math.PI / 180), h = N * CELL / 2;
  return L.latLngBounds([lat - h / mLat, lng - h / mLng], [lat + h / mLat, lng + h / mLng]);
}
function setGeo(lat, lng) {
  const mLat = 111320, mLng = 111320 * Math.cos(lat * Math.PI / 180), h = N * CELL / 2;
  geo = { lat0: lat + h / mLat, lng0: lng - h / mLng, mLat, mLng };
}
const toLL = (x, y) => L.latLng(geo.lat0 - y * CELL / geo.mLat, geo.lng0 + x * CELL / geo.mLng);
const toGrid = (lat, lng) => [(lng - geo.lng0) * geo.mLng / CELL, (geo.lat0 - lat) * geo.mLat / CELL];

// ===== 実在の地図データ（OpenStreetMap）を読み込む =====
async function fetchOSM() {
  const a = toLL(0, N), b = toLL(N, 0);
  const bb = `${a.lat},${a.lng},${b.lat},${b.lng}`;
  const q = `[out:json][timeout:40];(
way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)(_link)?$"](${bb});
way["building"](${bb});
way["natural"="water"](${bb});way["waterway"="riverbank"](${bb});way["landuse"="reservoir"](${bb});
relation["natural"="water"](${bb});
way["leisure"="park"](${bb}););out geom;`;
  for (const url of OVERPASS) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 60000);
    try {
      const res = await fetch(url, { method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const reader = res.body.getReader(), chunks = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value); got += value.length;
        $('#loadmsg').textContent = `実在の地図データを受信中… ${fmt(got / 1024)} KB`;
      }
      return JSON.parse(await new Blob(chunks).text());
    } catch (e) {
      console.warn('地図データの取得に失敗', url, e);
    } finally { clearTimeout(timer); }
  }
  return null;
}

function inside(px, py, g) {
  let c = false;
  for (let i = 0, j = g.length - 1; i < g.length; j = i++) {
    const [xi, yi] = g[i], [xj, yj] = g[j];
    if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function fillPoly(g, f, small) {
  let minx = 1e9, miny = 1e9, maxx = -1e9, maxy = -1e9;
  for (const [x, y] of g) { minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y); }
  if (maxx < 0 || maxy < 0 || minx >= N || miny >= N) return;
  const x0 = Math.max(0, Math.floor(minx)), x1 = Math.min(N - 1, Math.floor(maxx));
  const y0 = Math.max(0, Math.floor(miny)), y1 = Math.min(N - 1, Math.floor(maxy));
  let hit = false;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (inside(x + .5, y + .5, g)) { f(y * N + x); hit = true; }
  }
  if (!hit && small) {
    const cx = Math.floor((minx + maxx) / 2), cy = Math.floor((miny + maxy) / 2);
    if (cx >= 0 && cy >= 0 && cx < N && cy < N) f(cy * N + cx);
  }
}
function strokeLine(g, f) {
  for (let k = 1; k < g.length; k++) {
    const [ax, ay] = g[k - 1], [bx, by] = g[k];
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / .25));
    for (let s = 0; s <= steps; s++) {
      const x = Math.floor(ax + (bx - ax) * s / steps), y = Math.floor(ay + (by - ay) * s / steps);
      if (x >= 0 && y >= 0 && x < N && y < N) f(y * N + x);
    }
  }
}
function joinRings(ways) {
  const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;
  const pool = ways.map(w => w.slice()), rings = [];
  while (pool.length) {
    let ring = pool.shift();
    for (let guard = 0; !same(ring[0], ring[ring.length - 1]) && guard < 2000; guard++) {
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
function importOSM(data, opt) {
  const water = [], park = [], bld = [], roads = [];
  const conv = geom => geom.map(p => toGrid(p.lat, p.lon));
  for (const el of data.elements || []) {
    const t = el.tags || {};
    if (el.type === 'way' && el.geometry) {
      const g = conv(el.geometry);
      if (t.highway) roads.push(g);
      else if (t.building) bld.push(g);
      else if (t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir') water.push(g);
      else if (t.leisure === 'park') park.push(g);
    } else if (el.type === 'relation' && el.members) {
      const outs = el.members.filter(m => m.role === 'outer' && m.geometry).map(m => conv(m.geometry));
      water.push(...joinRings(outs));
    }
  }
  for (const g of water) fillPoly(g, i => { S.water[i] = 1; });
  if (opt.bld) {
    for (const g of park) fillPoly(g, i => { S.type[i] = PARK; S.real[i] = 1; });
    for (const g of bld) fillPoly(g, i => { S.type[i] = OLD; S.real[i] = 1; }, true);
  }
  if (opt.roads) for (const g of roads) strokeLine(g, i => { S.type[i] = ROAD; S.real[i] = 1; });
}

// ===== 街の計算 =====
function sat(f) { // 範囲の合計をすばやく求めるための表
  const W = N + 1, s = new Int32Array(W * W);
  for (let y = 0; y < N; y++) {
    let row = 0;
    for (let x = 0; x < N; x++) { row += Number(f(y * N + x)); s[(y + 1) * W + x + 1] = s[y * W + x + 1] + row; }
  }
  return s;
}
function boxSum(s, x, y, r) {
  const W = N + 1, x0 = Math.max(0, x - r), y0 = Math.max(0, y - r), x1 = Math.min(N, x + r + 1), y1 = Math.min(N, y + r + 1);
  return s[y1 * W + x1] - s[y0 * W + x1] - s[y1 * W + x0] + s[y0 * W + x0];
}
function recompute() {
  const { acc, pw, val } = D;
  acc.fill(9); pw.fill(0);
  const q = [];
  for (let i = 0; i < N * N; i++) if (S.type[i] === ROAD) { acc[i] = 0; q.push(i); }
  for (let h = 0; h < q.length; h++) {
    const i = q[h], d = acc[i];
    if (d >= 3) continue;
    const x = i % N, y = (i / N) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
      const j = ny * N + nx;
      if (acc[j] > d + 1) { acc[j] = d + 1; q.push(j); }
    }
  }
  for (let i = 0; i < N * N; i++) {
    if (S.type[i] !== POWER) continue;
    const x = i % N, y = (i / N) | 0;
    for (let yy = Math.max(0, y - POWER_R); yy <= Math.min(N - 1, y + POWER_R); yy++)
      for (let xx = Math.max(0, x - POWER_R); xx <= Math.min(N - 1, x + POWER_R); xx++)
        if ((xx - x) ** 2 + (yy - y) ** 2 <= POWER_R * POWER_R) pw[yy * N + xx] = 1;
  }
  const parks = sat(i => S.type[i] === PARK), inds = sat(i => S.type[i] === IND);
  const wat = sat(i => S.water[i] && S.type[i] === E), coms = sat(i => S.type[i] === COM ? S.level[i] : 0);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const v = 40 + Math.min(40, 8 * boxSum(parks, x, y, 4)) - Math.min(45, 6 * boxSum(inds, x, y, 4))
      + Math.min(15, 2 * boxSum(wat, x, y, 4)) + Math.min(15, boxSum(coms, x, y, 4));
    val[y * N + x] = clamp(v, 0, 100);
  }
}
function count() {
  let p = 0, c = 0, ind = 0, road = 0, park = 0, pp = 0;
  for (let i = 0; i < N * N; i++) {
    const t = S.type[i], l = S.level[i];
    if (t === RES) p += CAP[RES][l];
    else if (t === COM) c += CAP[COM][l];
    else if (t === IND) ind += CAP[IND][l];
    else if (t === ROAD && !S.real[i]) road++;
    else if (t === PARK && !S.real[i]) park++;
    else if (t === POWER) pp++;
  }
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
  for (let i = 0; i < N * N; i++) {
    const t = S.type[i];
    if (t < RES || t > IND) continue;
    const lv = S.level[i], ok = D.acc[i] <= 3 && D.pw[i];
    const dm = t === RES ? d.r : t === COM ? d.c : d.i;
    const v = D.val[i], max = t === IND ? 3 : v >= 70 ? 3 : v >= 45 ? 2 : 1;
    if (ok && dm > 0 && lv < max) { if (Math.random() < .03 + .1 * dm) S.level[i] = lv + 1; }
    else if (lv > 0 && (!ok || dm < -.3 || lv > max) && Math.random() < .05) S.level[i] = lv - 1;
  }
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
  if (S.water[i] && t === E) { ctx.fillStyle = 'rgba(60,150,220,.18)'; ctx.fillRect(px, py, cw, ch); return; }
  switch (t) {
    case ROAD:
      ctx.fillStyle = '#555b68'; ctx.fillRect(px - .3, py - .3, cw + .6, ch + .6); break;
    case RES: case COM: case IND: {
      const col = ZONE_COL[t];
      if (lv === 0) {
        ctx.fillStyle = col + '40'; ctx.fillRect(px, py, cw, ch);
        if (cw > 6) { ctx.strokeStyle = col + 'aa'; ctx.lineWidth = 1; ctx.strokeRect(px + 1.5, py + 1.5, cw - 3, ch - 3); }
      } else building(px, py, cw, ch, col, lv);
      if (lv > 0 && !D.pw[i] && cw > 8) { ctx.fillStyle = '#d6202a'; ctx.beginPath(); ctx.arc(px + cw * .8, py + ch * .2, cw * .12, 0, 7); ctx.fill(); }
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
function draw() {
  const sz = map.getSize(), dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(sz.x * dpr) || cv.height !== Math.round(sz.y * dpr)) {
    cv.width = Math.round(sz.x * dpr); cv.height = Math.round(sz.y * dpr);
    cv.style.width = sz.x + 'px'; cv.style.height = sz.y + 'px';
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, sz.x, sz.y);
  if (!geo || !playing) return;
  const a = map.latLngToContainerPoint(toLL(0, 0)), b = map.latLngToContainerPoint(toLL(N, N));
  const cw = (b.x - a.x) / N, ch = (b.y - a.y) / N;
  const x0 = clamp(Math.floor(-a.x / cw), 0, N), x1 = clamp(Math.ceil((sz.x - a.x) / cw), 0, N);
  const y0 = clamp(Math.floor(-a.y / ch), 0, N), y1 = clamp(Math.ceil((sz.y - a.y) / ch), 0, N);
  ctx.fillStyle = 'rgba(255,255,255,.18)';
  ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * N + x;
    if (S.type[i] !== E || S.water[i]) drawCell(i, a.x + x * cw, a.y + y * ch, cw, ch);
  }
  if (cw >= 9) {
    ctx.strokeStyle = 'rgba(29,36,51,.08)'; ctx.lineWidth = 1; ctx.beginPath();
    for (let x = x0; x <= x1; x++) { ctx.moveTo(a.x + x * cw, a.y + y0 * ch); ctx.lineTo(a.x + x * cw, a.y + y1 * ch); }
    for (let y = y0; y <= y1; y++) { ctx.moveTo(a.x + x0 * cw, a.y + y * ch); ctx.lineTo(a.x + x1 * cw, a.y + y * ch); }
    ctx.stroke();
  }
  if (tool.id === 'power') { // 電気が届く範囲
    ctx.fillStyle = 'rgba(255,200,40,.22)';
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (D.pw[y * N + x]) ctx.fillRect(a.x + x * cw, a.y + y * ch, cw, ch);
  }
  ctx.strokeStyle = '#ff5a3c'; ctx.lineWidth = 2; ctx.setLineDash([8, 6]);
  ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y); ctx.setLineDash([]);
  // 置く場所の下見
  const cells = drag ? cellsFor(tool, drag.a, drag.b) : hover && tool.shape !== 'none' ? cellsFor(tool, hover, hover) : null;
  if (cells) {
    const p = plan(tool, cells), short = !S.sandbox && p.cost > S.money;
    ctx.fillStyle = short ? 'rgba(214,32,42,.5)' : tool.color + '99';
    for (const i of p.ok) ctx.fillRect(a.x + (i % N) * cw, a.y + ((i / N) | 0) * ch, cw, ch);
  }
}

// ===== 建てる・壊す =====
function cellsFor(t, a, b) {
  const out = [], add = (x, y) => { if (x >= 0 && y >= 0 && x < N && y < N) out.push(y * N + x); };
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
    const cur = S.type[i];
    if (t.id === 'bulldoze') {
      if (cur === E) continue;
      cost += cur === OLD ? 20 : cur === POWER ? 100 : 5; ok.push(i); continue;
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
  for (const i of ok) {
    S.type[i] = t.type; S.level[i] = 0; S.real[i] = 0;
    if (t.type !== E && t.type !== ROAD) S.water[i] = 0; // 道路は橋、それ以外は埋め立て
  }
  if (!S.sandbox) S.money -= cost;
  recompute(); count(); requestDraw(); hud();
}
function undo() {
  const u = undoStack.pop();
  if (!u) return;
  for (const [i, t, l, w, r] of u.cells) { S.type[i] = t; S.level[i] = l; S.water[i] = w; S.real[i] = r; }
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
  if (x < 0 || y < 0 || x >= N || y >= N) { $('#info').hidden = true; return; }
  inspect(y * N + x);
});
map.on('move zoom resize', requestDraw);

function inspect(i) {
  const t = S.type[i], lv = S.level[i], lines = [];
  let title = NAMES[t] + (S.real[i] && t !== OLD ? '（実在）' : '');
  if (S.water[i] && t === E) title = '水面';
  if (isZone(t)) {
    lines.push(`発展度 ${lv} / 3`);
    lines.push(t === RES ? `住民 ${CAP[RES][lv]} 人` : `雇用 ${CAP[t][lv]} 人`);
  }
  if (t === OLD) lines.push('取り壊すと再開発できます');
  if (S.water[i] && t === E) lines.push('建てると埋め立てになります（費用4倍）');
  if (S.water[i] && t === ROAD) lines.push('水の上の橋です');
  if (t === POWER) lines.push(`半径${POWER_R}マスに電気を送ります（維持費 30/月）`);
  lines.push(`道路まで ${D.acc[i] <= 3 ? 'OK' : '遠い（3マス以内に道路が必要）'}`);
  lines.push(`電気 ${D.pw[i] ? 'あり' : 'なし'}`);
  lines.push(`地価 ${D.val[i]}`);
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

// ===== 画面表示 =====
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}
function setBar(el, v) {
  const h = Math.abs(v) * 50;
  el.style.height = h + '%';
  el.style.top = v > 0 ? (50 - h) + '%' : '50%';
  el.className = v > 0 ? 'up' : 'down';
}
function hud() {
  const m = $('#money');
  m.textContent = S.sandbox ? '∞' : fmt(S.money);
  m.classList.toggle('neg', !S.sandbox && S.money < 0);
  $('#pop').textContent = fmt(D.pop);
  $('#jobs').textContent = fmt(D.cj + D.ij);
  $('#date').textContent = `${2027 + Math.floor(S.month / 12)}年${S.month % 12 + 1}月`;
  $('#cityname').textContent = S.name;
  setBar($('#dr'), D.dem.r); setBar($('#dc'), D.dem.c); setBar($('#di'), D.dem.i);
  $('#undo').disabled = !undoStack.length;
  $('#inc').textContent = fmt(D.inc); $('#exp').textContent = fmt(D.exp);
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
$('#undo').onclick = undo;
$('#saveBtn').onclick = () => save(false);
$('#newBtn').onclick = async () => {
  if (!await ask('今の街を保存して、新しい場所を選びますか？')) return;
  save(true); showStart();
};

// ===== 保存 =====
const b64 = a => { let s = ''; for (let i = 0; i < a.length; i += 4096) s += String.fromCharCode.apply(null, a.subarray(i, i + 4096)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
function save(silent) {
  if (!S.center) return;
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({ v: 1, center: S.center, name: S.name,
      type: b64(S.type), level: b64(S.level), water: b64(S.water), real: b64(S.real),
      money: S.money, month: S.month, taxR: S.taxR, taxC: S.taxC, taxI: S.taxI, sandbox: S.sandbox }));
    if (!silent) toast('保存しました（このブラウザに保存されます）');
  } catch (e) { if (!silent) toast('保存できませんでした'); }
}
function readSave() {
  try { const o = JSON.parse(localStorage.getItem(SAVE_KEY)); return o && o.v === 1 ? o : null; } catch (e) { return null; }
}

// ===== スタート画面 =====
let areaRect = null;
function showStart() {
  playing = false; drag = null;
  ['#hud', '#tools', '#info'].forEach(s => { $(s).hidden = true; });
  $('#start').hidden = false; $('#cross').hidden = false;
  $('#cont').hidden = !readSave();
  map.dragging.enable(); box.style.cursor = '';
  if (!areaRect) areaRect = L.rectangle(areaBounds(map.getCenter().lat, map.getCenter().lng),
    { color: '#ff5a3c', weight: 3, dashArray: '8 6', fillOpacity: .08, interactive: false }).addTo(map);
  requestDraw();
}
map.on('move', () => { if (areaRect) { const c = map.getCenter(); areaRect.setBounds(areaBounds(c.lat, c.lng)); } });
map.on('dragstart', () => { if (!playing) pendingName = null; });

function enterGame() {
  if (areaRect) { areaRect.remove(); areaRect = null; }
  $('#start').hidden = true; $('#cross').hidden = true;
  $('#hud').hidden = false; $('#tools').hidden = false;
  playing = true; undoStack = []; warned = false;
  map.fitBounds(L.latLngBounds(toLL(0, N), toLL(N, 0)), { padding: [40, 40] });
  recompute(); count(); hud(); setTool('pan'); setSpeed(1); requestDraw();
}
async function startCity() {
  const c = map.getCenter();
  S = newState();
  S.center = [c.lat, c.lng];
  S.name = pendingName || '私の街';
  S.sandbox = document.querySelector('input[name=mode]:checked').value === 'sandbox';
  setGeo(c.lat, c.lng);
  const opt = { roads: $('#optRoads').checked, bld: $('#optBld').checked };
  if (opt.roads || opt.bld) {
    $('#loadmsg').textContent = '実在の地図データを読み込み中…';
    openModal('#loading');
    const data = await fetchOSM();
    $('#loading').hidden = true;
    if (data) importOSM(data, opt);
    else toast('実在の地図データを読み込めませんでした。更地から始めます');
  }
  enterGame();
  save(true);
  setTimeout(() => toast('まず「道路」を引いて、その横に「住宅地」を塗り、「発電所」を建てよう'), 400);
}
function continueCity() {
  const o = readSave();
  if (!o) return;
  S = newState();
  Object.assign(S, { center: o.center, name: o.name, money: o.money, month: o.month,
    taxR: o.taxR, taxC: o.taxC, taxI: o.taxI, sandbox: o.sandbox,
    type: unb64(o.type), level: unb64(o.level), water: unb64(o.water), real: unb64(o.real) });
  setGeo(o.center[0], o.center[1]);
  enterGame();
}
$('#go').onclick = startCity;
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
window.addEventListener('beforeunload', () => { if (playing) save(true); });

showStart();
})();
