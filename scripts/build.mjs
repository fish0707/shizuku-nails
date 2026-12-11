/**
 * 網站建置：把網頁中的價格代號換成 content/prices.json 的價格，輸出到 dist/
 *
 *   {{p:代號}}  → 1,600（千分位，前面自己寫 $）
 *   {{n:代號}}  → 1600（純數字，用在程式與結構化資料）
 *   {{n:min}} / {{n:max}} → 服務項目（第一組）的最低／最高價
 *
 * Vercel 部署時執行（vercel.json 的 buildCommand）。
 * 有任何代號找不到對應價格就中止，Vercel 會保留上一版網站。
 * 本機預覽：node scripts/build.mjs 後開 dist/index.html
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist');

// 不輸出到網站的檔案與資料夾（api/ 由 Vercel 另外處理成函式）
const SKIP = new Set([
  '.git', '.github', '.vercel', 'node_modules', 'dist', 'api', 'scripts', 'content',
  'docs', 'legacy', 'gas', '.vercelignore', 'vercel.json', 'package.json', 'package-lock.json',
]);
const RENDER_EXT = new Set(['.html', '.txt', '.xml', '.json']);

export function loadPrices(file = path.join(ROOT, 'content', 'prices.json')) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  return pricesFrom(data);
}

export function pricesFrom(data) {
  const map = {};
  if (!Array.isArray(data.groups) || !data.groups.length) throw new Error('prices.json 缺少 groups');
  for (const g of data.groups) {
    for (const it of g.items || []) {
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(it.key)) throw new Error(`價目代號不合法：${it.key}`);
      if (!Number.isInteger(it.price) || it.price < 0 || it.price > 99999) {
        throw new Error(`價格需為 0–99999 的整數：${it.key}=${it.price}`);
      }
      if (it.key in map) throw new Error(`價目代號重複：${it.key}`);
      map[it.key] = it.price;
    }
  }
  const services = data.groups[0].items.map((i) => i.price);
  map.min = Math.min(...services);
  map.max = Math.max(...services);
  return map;
}

export function render(text, prices, where = '') {
  const missing = new Set();
  const out = text.replace(/\{\{([pn]):([A-Za-z0-9]+)\}\}/g, (_, kind, key) => {
    if (!(key in prices)) {
      missing.add(key);
      return '';
    }
    return kind === 'p' ? prices[key].toLocaleString('en-US') : String(prices[key]);
  });
  if (missing.size) throw new Error(`${where} 找不到價格代號：${[...missing].join(', ')}`);
  const leftover = out.match(/\{\{[pn]:[^}]*\}\}/);
  if (leftover) throw new Error(`${where} 價格代號格式錯誤：${leftover[0]}`);
  return out;
}

function copyTree(src, dst, prices, stats) {
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    if (src === ROOT && (SKIP.has(name) || name.endsWith('.md'))) continue;
    const from = path.join(src, name);
    const to = path.join(dst, name);
    const st = fs.statSync(from);
    if (st.isDirectory()) {
      copyTree(from, to, prices, stats);
    } else if (RENDER_EXT.has(path.extname(name))) {
      const text = fs.readFileSync(from, 'utf8');
      const rendered = render(text, prices, path.relative(ROOT, from));
      if (rendered !== text) stats.rendered.push(path.relative(ROOT, from));
      fs.writeFileSync(to, rendered);
    } else {
      fs.copyFileSync(from, to);
    }
    stats.files++;
  }
}

function main() {
  const prices = loadPrices();
  fs.rmSync(OUT, { recursive: true, force: true });
  const stats = { files: 0, rendered: [] };
  copyTree(ROOT, OUT, prices, stats);

  // 後台用來確認新價格是否已上線
  const info = {
    commit: process.env.VERCEL_GIT_COMMIT_SHA || null,
    builtAt: new Date().toISOString(),
    prices,
  };
  fs.writeFileSync(path.join(OUT, 'build-info.json'), JSON.stringify(info));

  console.log(`build ok: ${stats.files} files, prices applied to ${stats.rendered.join(', ')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error('BUILD FAILED:', err.message);
    process.exit(1);
  }
}
