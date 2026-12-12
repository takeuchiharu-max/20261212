// 東京23区の地形データ（data/tokyo-terrain.json）を作るスクリプト
// 使い方:
//   node scripts/bake-tokyo.js 取ってきたデータ.json
// 取ってきたデータ.json は、raster.js の tokyoQuery() の問い合わせを
// https://overpass-api.de/api/interpreter に送った結果です。
// edo.js の exclude（江戸時代になかった川）を変えたときは、作り直してください。
'use strict';
globalThis.window = globalThis;
require('../edo.js');
const R = require('../raster.js');
const fs = require('fs');
const path = require('path');

const input = process.argv[2];
if (!input) { console.error('使い方: node scripts/bake-tokyo.js 取ってきたデータ.json'); process.exit(1); }
const raw = JSON.parse(fs.readFileSync(input, 'utf8'));
const T = R.buildTokyo(raw.elements || [], window.EDO.exclude);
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
