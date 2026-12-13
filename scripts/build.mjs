/**
 * 網站建置：把網頁中的價格與服務項目代號換成 content/prices.json 的內容，輸出到 dist/
 *
 *   {{p:代號}}  → 1,600（千分位，前面自己寫 $）
 *   {{n:代號}}  → 1600（純數字，用在程式與結構化資料）
 *   可用代號只有 min / max（服務項目最低／最高價）與 repair（逾期單指補色）
 *   {{about:html}} / {{about:text}} → 首頁介紹（含 <strong>／純文字）
 *   {{services:list}} → 「單色／漸層 $800，…，傳圖客製設計 $2,000 起」
 *
 *   {{#services}} … {{/services}}  每個服務項目重複一次，裡面可用：
 *     {{s:name}} {{s:desc}} {{s:price}}(1,600) {{s:n}}(1600) {{s:image}} {{s:badge}} {{s:key}}
 *     {{s:comma}}（最後一個以外是逗號，給 JSON 用） {{s:delay}}（動畫延遲 0.05、0.10…）
 *     {{?image}}…{{/?image}}  {{?badge}}…{{/?badge}}  {{?from}}…{{/?from}}（有「起」才輸出）
 *     {{?desc}}…{{/?desc}}
 *
 *   {{#addonGroups}} … {{/addonGroups}}  每個加購分類一次：{{g:title}}、{{?last}}，裡面再用
 *     {{#items}} … {{/items}} 每個項目一次
 *   {{#bookingAddons}} … {{/bookingAddons}}  線上預約頁可勾選的加購
 *   {{#addonItems}} … {{/addonItems}}  全部加購
 *     加購欄位：{{a:name}} {{a:note}} {{a:price}} {{a:n}} {{a:key}}
 *       {{a:display}}（$200／+$100／$100 / 指） {{a:tag}}（預約頁用：+$100／$100/指）
 *       {{?note}}…{{/?note}}  {{?last}}…{{/?last}}（同一組最後一個）
 *
 * 服務項目與加購都可在後台新增／刪除，所以網頁裡不要用服務項目的代號寫死價格，一律用 {{#services}} 區塊。
 * Vercel 部署時執行（vercel.json 的 buildCommand）。有任何代號找不到就中止，Vercel 會保留上一版網站。
 * 本機預覽：node scripts/build.mjs 後開 dist/index.html
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate, priceMap, addonDisplay, addonTag, aboutHtml, aboutText } from '../api/_lib/content.mjs';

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

// 展開 {{?旗標}}…{{/?旗標}}（由內而外，可巢狀），再換掉 {{前綴:欄位}}
function fill(block, prefix, vals, flags, what) {
  let out = block;
  for (let prev = null; prev !== out;) {
    prev = out;
    out = out.replace(/\{\{\?([a-z]+)\}\}((?:(?!\{\{\?)[\s\S])*?)\{\{\/\?\1\}\}/g, (m, f, inner) => {
      if (!(f in flags)) throw new Error(`未知的${what}條件：${m.slice(0, 20)}`);
      return flags[f] ? inner : '';
    });
  }
  return out.replace(new RegExp(`\\{\\{${prefix}:([a-z]+)\\}\\}`, 'g'), (m, k) => {
    if (!(k in vals)) throw new Error(`未知的${what}欄位：${m}`);
    return vals[k];
  });
}

function renderService(block, s, i, all) {
  const vals = {
    name: s.name, desc: s.desc, price: fmt(s.price), n: String(s.price), image: s.image, badge: s.badge, key: s.key,
    comma: i < all.length - 1 ? ',' : '', delay: (0.05 * (i + 1)).toFixed(2),
  };
  return fill(block, 's', vals, { image: s.image, badge: s.badge, from: s.from, desc: s.desc }, '服務');
}

function renderAddon(block, it, i, all) {
  const vals = { name: it.name, note: it.note, price: fmt(it.price), n: String(it.price), key: it.key, display: addonDisplay(it), tag: addonTag(it) };
  return fill(block, 'a', vals, { note: it.note, last: i === all.length - 1 }, '加購');
}

const each = (text, name, fn) => text.replace(new RegExp(`\\{\\{#${name}\\}\\}([\\s\\S]*?)\\{\\{/${name}\\}\\}`, 'g'), (_, block) => fn(block));

export function render(text, content, where = '') {
  const { data, prices } = content;
  let out = each(text, 'services', (block) => data.services.map((s, i, all) => renderService(block, s, i, all)).join(''));
  // {{#addonGroups}} 每個加購分類一次，裡面 {{g:title}}、{{#items}}…{{/items}}
  out = each(out, 'addonGroups', (block) => data.addons.filter((g) => g.items.length).map((g, gi, groups) =>
    fill(each(block, 'items', (ib) => g.items.map((it, i, all) => renderAddon(ib, it, i, all)).join('')),
      'g', { title: g.title }, { last: gi === groups.length - 1 }, '加購分類')).join(''));
  // {{#bookingAddons}} 線上預約頁可勾選的加購；{{#addonItems}} 全部加購
  const bookable = data.addons.flatMap((g) => g.items).filter((it) => it.booking);
  out = each(out, 'bookingAddons', (block) => bookable.map((it, i, all) => renderAddon(block, it, i, all)).join(''));
  out = each(out, 'addonItems', (block) => data.addons.flatMap((g) => g.items).map((it, i, all) => renderAddon(block, it, i, all)).join(''));
  out = out.replace(/\{\{about:html\}\}/g, () => aboutHtml(data.about)).replace(/\{\{about:text\}\}/g, () => aboutText(data.about));
  out = out.replace(/\{\{services:list\}\}/g, () =>
    data.services.map((s) => `${s.name} $${fmt(s.price)}${s.from ? ' 起' : ''}`).join('，'));
  const missing = new Set();
  out = out.replace(/\{\{([pn]):([A-Za-z0-9]+)\}\}/g, (_, kind, key) => {
    if (!['min', 'max', 'repair'].includes(key)) { missing.add(key); return ''; }
    return kind === 'p' ? fmt(prices[key]) : String(prices[key]);
  });
  if (missing.size) throw new Error(`${where} 不能直接用的價格代號：${[...missing].join(', ')}（加購可能被刪除，請用 {{#addonGroups}} 等區塊）`);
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
    addons: content.data.addons.flatMap((g) => g.items).map(({ key, name, price }) => ({ key, name, price })),
  };
  fs.writeFileSync(path.join(OUT, 'build-info.json'), JSON.stringify(info));
  // 後台用同一份檢查與差異說明
  fs.copyFileSync(path.join(ROOT, 'api', '_lib', 'content.mjs'), path.join(OUT, 'admin', 'content-lib.js'));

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
