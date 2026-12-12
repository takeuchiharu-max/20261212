// 東京23区の地形データ（data/tokyo-terrain.json）を作るスクリプト
// 使い方:
//   node scripts/bake-tokyo.js 取ってきたデータ1.json 取ってきたデータ2.json …
// 取ってきたデータは、次のどちらかです（.github/workflows/bake-tokyo.yml が自動でやります）
//  - OpenStreetMap のデータを osmium export で書き出した .geojsonseq
//  - raster.js の tokyoQueries() の問い合わせを Overpass API に送った結果の .json
// edo.js の exclude（江戸時代になかった川）を変えたときは、作り直してください。
'use strict';
globalThis.window = globalThis;
require('../edo.js');
const R = require('../raster.js');
const fs = require('fs');
const path = require('path');

const inputs = process.argv.slice(2);
if (!inputs.length) { console.error('使い方: node scripts/bake-tokyo.js 取ってきたデータ.json …'); process.exit(1); }
const seen = new Set(), elements = [];
// osmium export の GeoJSON（1行1図形）を、Overpass と同じ形に直す
function fromGeoJSONSeq(text) {
  const out = [], ll = c => ({ lat: c[1], lon: c[0] });
  for (const line of text.split('\n')) {
    const t = line.replace(/^\x1e/, '').trim();
    if (!t) continue;
    const f = JSON.parse(t), g = f.geometry, tags = f.properties || {};
    if (!g) continue;
    if (g.type === 'LineString') out.push({ type: 'way', tags, geometry: g.coordinates.map(ll) });
    else if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
      if (tags.natural === 'coastline') { // 島の海岸線は線として使う
        for (const p of polys) out.push({ type: 'way', tags, geometry: p[0].map(ll) });
      } else {
        out.push({ type: 'relation', tags, members: polys.map(p => ({ role: 'outer', geometry: p[0].map(ll) })) });
      }
    }
  }
  return out;
}
const read = f => f.endsWith('.geojsonseq') ? fromGeoJSONSeq(fs.readFileSync(f, 'utf8'))
  : JSON.parse(fs.readFileSync(f, 'utf8')).elements || [];
for (const f of inputs) { // 分けて取ったデータをまとめる（重なりは1つにする）
  for (const el of read(f)) {
    const key = el.type + el.id;
    if (el.id !== undefined && seen.has(key)) continue;
    seen.add(key); elements.push(el);
  }
}
const T = R.buildTokyo(elements, window.EDO.exclude);
const round = v => Math.round(v * 1e5) / 1e5;
const runs = R.encodeRuns(T.cells);
const out = {
  v: 1,
  source: '© OpenStreetMap contributors（ODbL）',
  created: new Date().toISOString().slice(0, 10),
  W: T.W, H: T.H, origin: T.origin,
  wards: T.wards.map(w => ({ name: w.name, rings: w.rings.map(r => R.simplify(r, 30).map(([a, b]) => [round(a), round(b)])) })),
  cells: Buffer.from(runs).toString('base64'),
};
const file = path.join(__dirname, '..', 'data', 'tokyo-terrain.json');
fs.writeFileSync(file, JSON.stringify(out));

// 確認用の集計
const n = T.W * T.H, count = f => { let c = 0; for (let i = 0; i < n; i++) if (f(T.cells[i])) c++; return c; };
console.log(`盤面 ${T.W}×${T.H} マス（${(T.W * 0.02).toFixed(1)}km × ${(T.H * 0.02).toFixed(1)}km）`);
console.log(`区 ${T.wards.length}: ${T.wards.map(w => w.name).join(' ')}`);
console.log(`海 ${count(c => c & R.SEA)} / 川・池 ${count(c => c & R.INLAND)} / 江戸になかった川 ${count(c => c & R.NEW_WATER)} / 23区内 ${count(c => c & 31)} マス`);
console.log(`海の塗りつぶし: ${T.seaOk ? 'OK' : '失敗（海岸線が途切れている）'}`);
console.log(`ファイル ${file}: ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
