/**
 * 網站建置：把網頁中的價格與服務項目代號換成 content/prices.json 的內容，輸出到 dist/
 *
 *   {{p:代號}}  → 1,600（千分位，前面自己寫 $）；代號為加購項目的 key
 *   {{n:代號}}  → 1600（純數字，用在程式與結構化資料）
 *   {{p:min}} / {{n:max}} … → 服務項目的最低／最高價
 *   {{services:list}} → 「單色／漸層 $800，…，傳圖客製設計 $2,000 起」
 *
 *   {{#services}} … {{/services}}  每個服務項目重複一次，裡面可用：
 *     {{s:name}} {{s:desc}} {{s:price}}(1,600) {{s:n}}(1600) {{s:image}} {{s:badge}} {{s:key}}
 *     {{s:comma}}（最後一個以外是逗號，給 JSON 用） {{s:delay}}（動畫延遲 0.05、0.10…）
 *     {{?image}}…{{/?image}}  {{?badge}}…{{/?badge}}  {{?from}}…{{/?from}}（有「起」才輸出）
 *     {{?desc}}…{{/?desc}}
 *
 * 服務項目可在後台新增／刪除，所以網頁裡不要用服務項目的代號寫死價格，一律用 {{#services}} 區塊。
 * Vercel 部署時執行（vercel.json 的 buildCommand）。有任何代號找不到就中止，Vercel 會保留上一版網站。
 * 本機預覽：node scripts/build.mjs 後開 dist/index.html
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate, priceMap } from '../api/_lib/content.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist');

// 不輸出到網站的檔案與資料夾（api/ 由 Vercel 另外處理成函式）
const SKIP = new Set([
  '.git', '.github', '.vercel', 'node_modules', 'dist', 'api', 'scripts', 'content',
  'docs', 'legacy', 'gas', '.vercelignore', 'vercel.json', 'package.json', 'package-lock.json',
]);
const RENDER_EXT = new Set(['.html', '.txt', '.xml', '.json']);

export function loadContent(file = path.join(ROOT, 'content', 'prices.json')) {
  return contentFrom(JSON.parse(fs.readFileSync(file, 'utf8')));
}

// 回傳 { data（整理過的內容）, prices（價格代號表） }
export function contentFrom(raw) {
  const data = validate(raw);
  return { data, prices: priceMap(data) };
}

const fmt = (n) => n.toLocaleString('en-US');

function renderService(block, s, i, all) {
  let out = block;
  for (let prev = null; prev !== out;) { // 由內而外展開（可巢狀）
    prev = out;
    out = out.replace(/\{\{\?(image|badge|from|desc)\}\}((?:(?!\{\{\?)[\s\S])*?)\{\{\/\?\1\}\}/g, (_, f, inner) => (s[f] ? inner : ''));
  }
  const vals = {
    name: s.name, desc: s.desc, price: fmt(s.price), n: String(s.price), image: s.image, badge: s.badge, key: s.key,
    comma: i < all.length - 1 ? ',' : '', delay: (0.05 * (i + 1)).toFixed(2),
  };
  return out.replace(/\{\{s:([a-z]+)\}\}/g, (m, k) => {
    if (!(k in vals)) throw new Error(`未知的服務欄位：${m}`);
    return vals[k];
  });
}

export function render(text, content, where = '') {
  const { data, prices } = content;
  let out = text.replace(/\{\{#services\}\}([\s\S]*?)\{\{\/services\}\}/g, (_, block) =>
    data.services.map((s, i, all) => renderService(block, s, i, all)).join(''));
  out = out.replace(/\{\{services:list\}\}/g, () =>
    data.services.map((s) => `${s.name} $${fmt(s.price)}${s.from ? ' 起' : ''}`).join('，'));
  const missing = new Set();
  out = out.replace(/\{\{([pn]):([A-Za-z0-9]+)\}\}/g, (_, kind, key) => {
    if (!(key in prices)) {
      missing.add(key);
      return '';
    }
    return kind === 'p' ? fmt(prices[key]) : String(prices[key]);
  });
  if (missing.size) throw new Error(`${where} 找不到價格代號：${[...missing].join(', ')}`);
  const leftover = out.match(/\{\{[#\/?a-z][^}]*\}\}/);
  if (leftover) throw new Error(`${where} 代號格式錯誤：${leftover[0]}`);
  return out;
}

function copyTree(src, dst, content, stats) {
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    if (src === ROOT && (SKIP.has(name) || name.endsWith('.md'))) continue;
    const from = path.join(src, name);
    const to = path.join(dst, name);
    const st = fs.statSync(from);
    if (st.isDirectory()) {
      copyTree(from, to, content, stats);
    } else if (RENDER_EXT.has(path.extname(name))) {
      const text = fs.readFileSync(from, 'utf8');
      const rendered = render(text, content, path.relative(ROOT, from));
      if (rendered !== text) stats.rendered.push(path.relative(ROOT, from));
      fs.writeFileSync(to, rendered);
    } else {
      fs.copyFileSync(from, to);
    }
    stats.files++;
  }
}

function main() {
  const content = loadContent();
  fs.rmSync(OUT, { recursive: true, force: true });
  const stats = { files: 0, rendered: [] };
  copyTree(ROOT, OUT, content, stats);

  // 後台用來確認新價格是否已上線
  const info = {
    commit: process.env.VERCEL_GIT_COMMIT_SHA || null,
    builtAt: new Date().toISOString(),
    prices: content.prices,
    services: content.data.services.map(({ key, name, price, from }) => ({ key, name, price, from })),
  };
  fs.writeFileSync(path.join(OUT, 'build-info.json'), JSON.stringify(info));

  console.log(`build ok: ${stats.files} files, ${content.data.services.length} services, rendered ${stats.rendered.join(', ')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error('BUILD FAILED:', err.message);
    process.exit(1);
  }
}
