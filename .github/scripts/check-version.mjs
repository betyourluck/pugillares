// 配布の前に、版の番号がそろっているかを確かめる (failures #15)。
// release.yml は Release のタグを tauri.conf.json の version から決め、push したタグの名前は見ない。
// 版を上げ忘れてタグを push すると、前の版の Release に新しい中身が載る。ずれていたら何も作らずに止める。
// 使い方: node .github/scripts/check-version.mjs [タグ]   (タグは v0.3.1 の形。手で流したときは渡さない)
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

const conf = JSON.parse(read('app/src-tauri/tauri.conf.json')).version;
const pkg = JSON.parse(read('app/package.json'));
const lock = JSON.parse(read('app/package-lock.json'));
const cargoToml = read('app/src-tauri/Cargo.toml').match(/^\[package\][^[]*?^version\s*=\s*"([^"]+)"/m)?.[1];
const cargoLock = read('app/src-tauri/Cargo.lock').match(/^name = "pugillares"\r?\nversion = "([^"]+)"/m)?.[1];

const found = {
  'app/src-tauri/tauri.conf.json': conf,
  'app/package.json': pkg.version,
  'app/package-lock.json': lock.version,
  'app/package-lock.json (packages[""])': lock.packages?.['']?.version,
  'app/src-tauri/Cargo.toml': cargoToml,
  'app/src-tauri/Cargo.lock': cargoLock,
};

const errors = [];
for (const [file, v] of Object.entries(found)) {
  if (v !== conf) errors.push(`${file} の版は ${v ?? '(読めない)'}。tauri.conf.json は ${conf}`);
}
const tag = process.argv[2];
if (tag && tag !== `v${conf}`) {
  errors.push(`タグ ${tag} と tauri.conf.json の版 ${conf} が違う。版を上げてコミットし、タグをそのコミットに付け直す`);
}

if (errors.length > 0) {
  for (const e of errors) console.log(`::error::${e}`);
  process.exit(1);
}
console.log(`版 ${conf}${tag ? `・タグ ${tag}` : ''} はそろっている`);
