/**
 * 網站內容（content/prices.json）的格式檢查，網站建置（scripts/build.mjs）與後台 API（api/admin/content.js）共用。
 *
 * {
 *   "services": [ { key, name, price, from, desc, image, badge }, … ],   服務項目（後台可新增／改名／刪除／排序）
 *   "groups":   [ { title, items: [ { key, label, price } ] }, … ]        加購等固定項目（後台只改價格）
 * }
 */

export const MAX_SERVICES = 12;
export const BUILTIN_IMAGES = ['ombre.jpg', 'french.jpg', 'design.jpg', 'care.jpg', 'hero.jpg'];
export const UPLOAD_DIR = 'uploads/services';
const UPLOAD_RE = /^uploads\/services\/[a-z0-9-]{6,40}\.jpg$/;
// 文字會直接放進 HTML、網址、JS 字串與 JSON，所以不允許這些符號
const UNSAFE = /[<>&"'\\{}#%`\u0000-\u001f\u007f]/;

export function isServiceImage(v) {
  return v === '' || BUILTIN_IMAGES.includes(v) || UPLOAD_RE.test(v);
}

// 舊格式（服務項目放在 groups[0]）轉成新格式
export function normalize(data) {
  if (!data || typeof data !== 'object') throw new Error('價目資料格式錯誤');
  if (Array.isArray(data.services)) return data;
  const groups = Array.isArray(data.groups) ? data.groups : [];
  const first = groups[0] || { items: [] };
  const images = { single: 'ombre.jpg', frenchPlain: 'french.jpg', frenchColor: 'french.jpg', design: 'design.jpg', custom: 'care.jpg' };
  return {
    ...data,
    services: (first.items || []).map((it) => {
      const from = /（起）$/.test(it.label);
      return { key: it.key, name: it.label.replace(/（起）$/, ''), price: it.price, from, desc: '', image: images[it.key] || '', badge: '' };
    }),
    groups: groups.slice(1),
  };
}

function text(v, field, max, required) {
  if (typeof v !== 'string') throw new Error(`${field} 必須是文字`);
  const s = v.trim();
  if (required && !s) throw new Error(`${field} 不能空白`);
  if ([...s].length > max) throw new Error(`${field} 最多 ${max} 個字`);
  if (UNSAFE.test(s)) throw new Error(`${field} 不能包含 < > & " ' \\ { } # % 等符號`);
  return s;
}

function price(v, field) {
  if (!Number.isInteger(v) || v < 0 || v > 99999) throw new Error(`${field} 的價格需為 0–99999 的整數`);
  return v;
}

// 檢查並整理成乾淨的資料；有問題就丟出中文錯誤訊息
export function validate(input) {
  const data = normalize(input);
  const services = data.services;
  if (!Array.isArray(services) || services.length < 1) throw new Error('至少要有 1 個服務項目');
  if (services.length > MAX_SERVICES) throw new Error(`服務項目最多 ${MAX_SERVICES} 個`);
  const keys = new Set();
  const names = new Set();
  const cleanServices = services.map((s, i) => {
    const where = `第 ${i + 1} 個服務項目`;
    if (!s || typeof s !== 'object') throw new Error(`${where}格式錯誤`);
    if (typeof s.key !== 'string' || !/^[a-z][A-Za-z0-9]{0,23}$/.test(s.key)) throw new Error(`${where}的代號不合法`);
    if (keys.has(s.key)) throw new Error(`${where}的代號重複`);
    keys.add(s.key);
    const name = text(s.name, `${where}的名稱`, 30, true);
    if (names.has(name)) throw new Error(`服務名稱「${name}」重複了`);
    names.add(name);
    const badge = text(s.badge || '', `${name} 的英文標籤`, 16, false);
    if (badge && !/^[A-Za-z][A-Za-z ]*$/.test(badge)) throw new Error(`${name} 的英文標籤只能用英文字母`);
    const image = typeof s.image === 'string' ? s.image : '';
    if (!isServiceImage(image)) throw new Error(`${name} 的照片不合法`);
    return {
      key: s.key,
      name,
      price: price(s.price, name),
      from: s.from === true,
      desc: text(s.desc || '', `${name} 的說明`, 120, false),
      image,
      badge,
    };
  });

  if (!Array.isArray(data.groups)) throw new Error('缺少加購項目（groups）');
  const itemKeys = new Set(['min', 'max']);
  const groups = data.groups.map((g) => ({
    title: String(g.title || ''),
    items: (g.items || []).map((it) => {
      if (typeof it.key !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(it.key)) throw new Error(`價目代號不合法：${it.key}`);
      if (itemKeys.has(it.key)) throw new Error(`價目代號重複：${it.key}`);
      itemKeys.add(it.key);
      return { key: it.key, label: String(it.label || it.key), price: price(it.price, it.label || it.key) };
    }),
  }));

  const out = { services: cleanServices, groups };
  if (data['_說明']) out['_說明'] = data['_說明'];
  return out;
}

// 價格代號表：加購項目的 key，加上服務項目的最低／最高價（min / max）
export function priceMap(data) {
  const map = {};
  for (const g of data.groups) for (const it of g.items) map[it.key] = it.price;
  const ps = data.services.map((s) => s.price);
  map.min = Math.min(...ps);
  map.max = Math.max(...ps);
  return map;
}
