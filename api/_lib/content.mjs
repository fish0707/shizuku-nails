/**
 * 網站內容（content/prices.json）的格式檢查，網站建置（scripts/build.mjs）與後台 API（api/admin/content.js）共用。
 *
 * {
 *   "about":    "首頁「關於工作室」介紹，**粗體**",                        也用在搜尋引擎描述與 llms.txt
 *   "services": [ { key, name, price, from, desc, image, badge }, … ],   服務項目（後台可新增／改名／刪除／排序）
 *   "addons":   [ { title, items: [ { key, name, note, price, show, booking } ] }, … ]   加購（後台可新增／改名／刪除／排序）
 *               show：price＝$200、plus＝+$100、finger＝$100 / 指；booking：線上預約頁可勾選
 *   "repair":   150                                                     補甲政策的逾期單指補色
 * }
 */

export const MAX_SERVICES = 12;
export const MAX_ABOUT = 300;
export const DEFAULT_ABOUT = '**Shizuku.nails 雫** 是台中市西區勤美商圈的私人美甲工作室，由美甲師 **Lilca** 主理。以**極日系美甲**風格為核心，提供單色漸層、貓眼鏡面、法式美甲、造型款與傳圖客製設計，所有項目皆含基礎保養。服務親民、高CP值，採完全預約制。';
export const MAX_ADDON_GROUPS = 8;
export const MAX_ADDON_ITEMS = 12;
export const SHOW = ['price', 'plus', 'finger'];
const RESERVED_KEYS = ['min', 'max', 'repair'];
export const BUILTIN_IMAGES = ['ombre.jpg', 'french.jpg', 'design.jpg', 'care.jpg', 'hero.jpg'];
export const UPLOAD_DIR = 'uploads/services';
const UPLOAD_RE = /^uploads\/services\/[a-z0-9-]{6,40}\.jpg$/;
// 文字會直接放進 HTML、網址、JS 字串與 JSON，所以不允許這些符號
const UNSAFE = /[<>&"'\\{}#%`\u0000-\u001f\u007f]/;

export function isServiceImage(v) {
  return v === '' || BUILTIN_IMAGES.includes(v) || UPLOAD_RE.test(v);
}

// 舊格式轉成目前格式：
//   v1：服務項目放在 groups[0]
//   v2：services ＋ groups（加購只能改價格）
//   v3：services ＋ addons ＋ repair（目前）
const LEGACY_IMAGES = { single: 'ombre.jpg', frenchPlain: 'french.jpg', frenchColor: 'french.jpg', design: 'design.jpg', custom: 'care.jpg' };
const LEGACY_TITLES = { '卸甲': '卸甲服務', '延甲・飾品': '延甲 · 飾品', '特殊加購': '特殊加購（勿自填）' };
const LEGACY_ITEMS = {
  removeOurs: { name: '我家卸甲續作', show: 'price', booking: true },
  removeOther: { name: '他店卸甲續作', show: 'price', booking: true },
  removeOnly: { name: '我家單卸甲', note: '不接他店', show: 'price', booking: false },
  extension: { name: '延甲（最多兩指）', show: 'finger', booking: true },
  jewelry: { name: '卸鑽、飾品', note: '請事先告知', show: 'finger', booking: true },
  colorMix: { name: '調色', show: 'plus', booking: true },
  curved: { name: '上翹甲、甲型彎曲', show: 'plus', booking: true },
  shortNail: { name: '超短甲（指甲齊肉）', show: 'plus', booking: false },
};

export function normalize(data) {
  if (!data || typeof data !== 'object') throw new Error('價目資料格式錯誤');
  let { services, groups } = data;
  groups = Array.isArray(groups) ? groups : [];
  if (!Array.isArray(services)) {
    const first = groups[0] || { items: [] };
    services = (first.items || []).map((it) => {
      const from = /（起）$/.test(it.label);
      return { key: it.key, name: it.label.replace(/（起）$/, ''), price: it.price, from, desc: '', image: LEGACY_IMAGES[it.key] || '', badge: '' };
    });
    groups = groups.slice(1);
  }
  if (Array.isArray(data.addons)) return { about: DEFAULT_ABOUT, ...data, services };
  // v2 → v3
  const all = new Map();
  for (const g of groups) for (const it of g.items || []) all.set(it.key, it);
  const hard = all.get('removeHard');
  const addons = groups
    .map((g) => ({
      title: LEGACY_TITLES[g.title] || g.title || '加購',
      items: (g.items || []).filter((it) => it.key !== 'removeHard' && it.key !== 'repair').map((it) => {
        const known = LEGACY_ITEMS[it.key] || { name: it.label, show: 'price', booking: false };
        let note = known.note || '';
        if (it.key === 'removeOther' && hard) note = `難卸 +$${Number(hard.price).toLocaleString('en-US')}`;
        return { key: it.key, name: known.name, note, price: it.price, show: known.show, booking: known.booking };
      }),
    }))
    .filter((g) => g.items.length);
  const repair = all.has('repair') ? all.get('repair').price : 150;
  const { groups: _drop, ...rest } = data;
  return { about: DEFAULT_ABOUT, ...rest, services, addons, repair };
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

  const addons = data.addons;
  if (!Array.isArray(addons)) throw new Error('缺少加購項目');
  if (addons.length > MAX_ADDON_GROUPS) throw new Error(`加購分類最多 ${MAX_ADDON_GROUPS} 個`);
  const itemKeys = new Set(RESERVED_KEYS);
  const itemNames = new Set();
  const cleanAddons = addons.map((g, gi) => {
    if (!g || typeof g !== 'object' || !Array.isArray(g.items)) throw new Error(`第 ${gi + 1} 個加購分類格式錯誤`);
    const title = text(g.title, `第 ${gi + 1} 個加購分類的標題`, 20, true);
    if (g.items.length > MAX_ADDON_ITEMS) throw new Error(`「${title}」最多 ${MAX_ADDON_ITEMS} 個項目`);
    return {
      title,
      items: g.items.map((it, i) => {
        const where = `「${title}」第 ${i + 1} 個項目`;
        if (!it || typeof it !== 'object') throw new Error(`${where}格式錯誤`);
        if (typeof it.key !== 'string' || !/^[a-z][A-Za-z0-9]{0,23}$/.test(it.key)) throw new Error(`${where}的代號不合法`);
        if (itemKeys.has(it.key)) throw new Error(`${where}的代號重複`);
        itemKeys.add(it.key);
        const name = text(it.name, `${where}的名稱`, 30, true);
        if (itemNames.has(name)) throw new Error(`加購名稱「${name}」重複了`);
        itemNames.add(name);
        if (!SHOW.includes(it.show)) throw new Error(`${name} 的價格顯示方式不合法`);
        return { key: it.key, name, note: text(it.note || '', `${name} 的備註`, 30, false), price: price(it.price, name), show: it.show, booking: it.booking === true };
      }),
    };
  });

  const about = text(typeof data.about === 'string' ? data.about.replace(/\s*\n\s*/g, '') : data.about, '首頁介紹', MAX_ABOUT, true);
  const out = { about, services: cleanServices, addons: cleanAddons, repair: price(data.repair, '逾期單指補色') };
  if (data['_說明']) out['_說明'] = data['_說明'];
  return out;
}

// 價格代號表：加購項目的 key、補甲（repair），加上服務項目的最低／最高價（min / max）
export function priceMap(data) {
  const map = {};
  for (const g of data.addons) for (const it of g.items) map[it.key] = it.price;
  map.repair = data.repair;
  const ps = data.services.map((s) => s.price);
  map.min = Math.min(...ps);
  map.max = Math.max(...ps);
  return map;
}

const fmt = (n) => n.toLocaleString('en-US');

// 首頁介紹：**粗體** → <strong>；純文字版拿掉 **
export function aboutHtml(about) {
  return about.replace(/\*\*([^*]+)\*\*/g, '<strong style="color:#4A3F35;">$1</strong>');
}
export function aboutText(about) {
  return about.replace(/\*\*([^*]+)\*\*/g, '$1');
}

// 價格顯示：網站價目表、預約頁標籤
export function addonDisplay(it) {
  return it.show === 'plus' ? `+$${fmt(it.price)}` : it.show === 'finger' ? `$${fmt(it.price)} / 指` : `$${fmt(it.price)}`;
}
export function addonTag(it) {
  return it.show === 'finger' ? `$${fmt(it.price)}/指` : `+$${fmt(it.price)}`;
}

// 兩版內容的差異（中文），給發布確認與修改紀錄用
export function describeChanges(before, after) {
  const out = [];
  if ((before.about || '') !== (after.about || '')) out.push('修改首頁介紹');
  const money = (n) => (Number.isInteger(n) ? `$${fmt(n)}` : '?');
  const diff = (oldList, newList, label, fields, addWord, delWord, orderWord) => {
    const byKey = new Map(oldList.map((x) => [x.key, x]));
    const now = new Set(newList.map((x) => x.key));
    for (const x of newList) {
      const name = String(x.name || '').trim() || '未命名';
      const o = byKey.get(x.key);
      if (!o) { out.push(`${addWord}「${name}」${money(x.price)}`); continue; }
      if (o.name !== name) out.push(`改名「${o.name}」→「${name}」`);
      if (o.price !== x.price) out.push(`${name} ${money(o.price)} → ${money(x.price)}`);
      const f = fields.filter(([k]) => String(o[k] ?? '').trim() !== String(x[k] ?? '').trim()).map((f) => f[1]);
      if (f.length) out.push(`調整 ${name} 的${f.join('、')}`);
    }
    for (const o of oldList) if (!now.has(o.key)) out.push(`${delWord}「${o.name}」`);
    const order = (l) => l.filter((x) => byKey.has(x.key) && now.has(x.key)).map((x) => x.key).join();
    if (order(oldList) !== order(newList)) out.push(orderWord);
  };
  diff(before.services, after.services, '服務', [['desc', '說明'], ['image', '照片'], ['badge', '標籤'], ['from', '「起」']], '新增', '刪除', '調整服務順序');
  const flat = (d) => d.addons.flatMap((g, gi) => g.items.map((it) => ({ ...it, group: gi })));
  const fb = flat(before), fa = flat(after);
  diff(fb, fa, '加購', [['note', '備註'], ['show', '顯示方式'], ['booking', '預約頁勾選']], '新增加購', '刪除加購', '調整加購順序');
  const titles = (d) => d.addons.map((g) => g.title).join('｜');
  if (titles(before) !== titles(after)) out.push('調整加購分類');
  else {
    const grp = new Map(fb.map((x) => [x.key, x.group]));
    if (fa.some((x) => grp.has(x.key) && grp.get(x.key) !== x.group) && !out.includes('調整加購順序')) out.push('調整加購順序');
  }
  if (before.repair !== after.repair) out.push(`逾期單指補色 ${money(before.repair)} → ${money(after.repair)}`);
  return out;
}
