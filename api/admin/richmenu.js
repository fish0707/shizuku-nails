/**
 * LINE 圖文選單管理 API（後台 /admin/richmenu.html 使用）
 *
 * 需要在 Vercel 專案設定兩個環境變數（Production）：
 *   LINE_CHANNEL_ACCESS_TOKEN  官方帳號 Messaging API 的 Channel access token（長期）
 *   ADMIN_PASSWORD             後台登入密碼（至少 10 個字元）
 *
 * GET  /api/admin/richmenu   讀取目前的預設圖文選單（設定 + 圖片）
 * POST /api/admin/richmenu   建立新選單 → 上傳圖片 → 設為預設 → 刪除後台舊選單
 *
 * 執行環境：Node.js（Edge 會被 LINE 拒絕）
 *
 * 只會刪除由本後台建立（name 以 NAME_PREFIX 開頭）的舊選單，
 * 不會動到其他程式或 LINE 後台建立的選單。
 */

// 使用 Node.js 執行環境：Edge 執行環境對外連線會經過代理，
// LINE API 會回 400「Invalid proxied address」。
export const config = { runtime: 'nodejs' };

export function GET(req) {
  return handler(req);
}

export function POST(req) {
  return handler(req);
}

const API = 'https://api.line.me/v2/bot';
const API_DATA = 'https://api-data.line.me/v2/bot';
const NAME_PREFIX = 'web-admin|';
const MAX_IMAGE_BYTES = 1024 * 1024; // LINE 規定圖片上限 1 MB
const ALLOWED_SIZES = [
  { width: 2500, height: 1686 },
  { width: 2500, height: 843 },
];

async function handler(req) {
  const password = process.env.ADMIN_PASSWORD || '';
  // 去掉貼上時常帶到的空白、換行或 "Bearer " 前綴
  const token = (process.env.LINE_CHANNEL_ACCESS_TOKEN || '').trim().replace(/^Bearer\s+/i, '');

  if (!password) {
    return json({ error: '尚未設定後台密碼（ADMIN_PASSWORD）' }, 503);
  }
  if (password.length < 10) {
    return json({ error: `後台密碼太短（目前 ${password.length} 個字元，至少需要 10 個）` }, 503);
  }
  if (!(await safeEqual(req.headers.get('x-admin-password') || '', password))) {
    await new Promise((r) => setTimeout(r, 600)); // 拖慢暴力猜密碼
    return json({ error: '密碼錯誤' }, 401);
  }
  if (!token) {
    return json({ error: '尚未設定 LINE 金鑰（LINE_CHANNEL_ACCESS_TOKEN）' }, 503);
  }

  try {
    if (req.method === 'GET') return await getCurrent(token);
    if (req.method === 'POST') return await publish(req, token);
    return json({ error: 'Method not allowed' }, 405);
  } catch (err) {
    if (err instanceof LineError) {
      return json({ error: err.message, detail: err.detail }, 502);
    }
    console.error('richmenu error:', err && err.message);
    return json({ error: '伺服器錯誤，請稍後再試' }, 500);
  }
}

/* ---------- GET：目前的預設選單 ---------- */

async function getCurrent(token) {
  // 先確認這組金鑰連到的是哪個官方帳號，讓後台顯示出來給業主核對
  const info = await (await line(token, 'GET', `${API}/info`)).json();
  const bot = { name: info.displayName || '', basicId: info.basicId || '', pictureUrl: info.pictureUrl || '' };

  const res = await line(token, 'GET', `${API}/user/all/richmenu`, null, { allow404: true, allow403: true });
  if (!res) return json({ bot, current: null });
  if (res.status === 403) {
    // 目前預設選單是其他 channel（其他系統）設定的，本金鑰無法讀取；發布新選單仍可取代它
    return json({ bot, current: null, foreignDefault: true });
  }

  const { richMenuId } = await res.json();
  const menu = await (await line(token, 'GET', `${API}/richmenu/${richMenuId}`)).json();

  let image = null;
  const img = await line(token, 'GET', `${API_DATA}/richmenu/${richMenuId}/content`, null, { allow404: true });
  if (img) {
    const type = img.headers.get('content-type') || 'image/jpeg';
    image = `data:${type};base64,${toBase64(new Uint8Array(await img.arrayBuffer()))}`;
  }

  return json({
    bot,
    current: {
      richMenuId,
      createdByAdmin: typeof menu.name === 'string' && menu.name.startsWith(NAME_PREFIX),
      richMenu: menu,
      image,
    },
  });
}

/* ---------- POST：發布新選單 ---------- */

async function publish(req, token) {
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: '資料格式錯誤' }, 400);
  }

  const problem = validate(body);
  if (problem) return json({ error: problem }, 400);

  const { richMenu, image } = body;
  const { mime, bytes } = decodeImage(image);
  const menu = {
    size: richMenu.size,
    selected: !!richMenu.selected,
    name: (NAME_PREFIX + (richMenu.name || '')).slice(0, 300),
    chatBarText: richMenu.chatBarText,
    areas: richMenu.areas,
  };

  await line(token, 'POST', `${API}/richmenu/validate`, menu);
  const { richMenuId } = await (await line(token, 'POST', `${API}/richmenu`, menu)).json();

  try {
    await line(token, 'POST', `${API_DATA}/richmenu/${richMenuId}/content`, bytes, { contentType: mime });
    await line(token, 'POST', `${API}/user/all/richmenu/${richMenuId}`);
  } catch (err) {
    // 新選單沒成功套用，刪掉避免留下孤兒選單；原本的預設選單不受影響
    await line(token, 'DELETE', `${API}/richmenu/${richMenuId}`).catch(() => {});
    throw err;
  }

  // 清掉本後台以前建立的舊選單（失敗不影響發布結果）
  let removed = 0;
  try {
    const { richmenus = [] } = await (await line(token, 'GET', `${API}/richmenu/list`)).json();
    for (const m of richmenus) {
      if (m.richMenuId !== richMenuId && typeof m.name === 'string' && m.name.startsWith(NAME_PREFIX)) {
        await line(token, 'DELETE', `${API}/richmenu/${m.richMenuId}`);
        removed++;
      }
    }
  } catch (err) {
    console.error('cleanup failed:', err && err.message);
  }

  return json({ ok: true, richMenuId, removed });
}

/* ---------- 驗證 ---------- */

function validate(body) {
  if (!body || typeof body !== 'object') return '資料格式錯誤';
  const { richMenu, image } = body;
  if (!richMenu || typeof richMenu !== 'object') return '缺少選單設定';

  const size = richMenu.size || {};
  if (!ALLOWED_SIZES.some((s) => s.width === size.width && s.height === size.height)) {
    return '選單尺寸只支援 2500×1686 或 2500×843';
  }

  const bar = richMenu.chatBarText;
  if (typeof bar !== 'string' || !bar.trim() || [...bar].length > 14) {
    return '選單列文字必填，最多 14 個字';
  }

  const areas = richMenu.areas;
  if (!Array.isArray(areas) || areas.length < 1 || areas.length > 20) return '按鈕區塊需 1–20 個';

  for (const [i, a] of areas.entries()) {
    const n = i + 1;
    const b = a && a.bounds;
    if (!b || ![b.x, b.y, b.width, b.height].every(Number.isInteger)) return `第 ${n} 格位置錯誤`;
    if (b.x < 0 || b.y < 0 || b.width <= 0 || b.height <= 0 ||
        b.x + b.width > size.width || b.y + b.height > size.height) return `第 ${n} 格超出選單範圍`;

    const act = a.action;
    if (!act || typeof act !== 'object') return `第 ${n} 格缺少動作`;
    if (act.label !== undefined && (typeof act.label !== 'string' || [...act.label].length > 20)) {
      return `第 ${n} 格標題最多 20 個字`;
    }
    if (act.type === 'uri') {
      if (typeof act.uri !== 'string' || act.uri.length > 1000 || !/^(https?:\/\/|line:\/\/|tel:)/i.test(act.uri)) {
        return `第 ${n} 格網址需以 https://、http://、line:// 或 tel: 開頭`;
      }
    } else if (act.type === 'message') {
      if (typeof act.text !== 'string' || !act.text.trim() || [...act.text].length > 300) {
        return `第 ${n} 格傳送文字必填，最多 300 個字`;
      }
    } else {
      return `第 ${n} 格動作類型不支援`;
    }
  }

  if (typeof image !== 'string') return '缺少選單圖片';
  const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(image);
  if (!m) return '圖片需為 JPG 或 PNG';
  if (Math.floor((m[2].length * 3) / 4) - (m[2].endsWith('==') ? 2 : m[2].endsWith('=') ? 1 : 0) > MAX_IMAGE_BYTES) {
    return '圖片超過 1 MB';
  }
  return null;
}

/* ---------- 工具 ---------- */

class LineError extends Error {
  constructor(message, detail) {
    super(message);
    this.detail = detail;
  }
}

async function line(token, method, url, body, opts = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  let payload;
  if (body instanceof Uint8Array) {
    headers['Content-Type'] = opts.contentType;
    payload = body;
  } else if (body) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const res = await fetch(url, { method, headers, body: payload });
  if (res.ok) return res;
  if (res.status === 404 && opts.allow404) return null;
  if (res.status === 403 && opts.allow403) return res;

  const raw = await res.text().catch(() => '');
  let detail = null;
  try {
    detail = JSON.parse(raw);
  } catch {}
  const step = `${method} ${url.replace(/^https:\/\/api(-data)?\.line\.me\/v2\/bot/, '').replace(/richmenu-[0-9a-f]+/, '{id}')}`;
  console.error('LINE API error', res.status, step, raw.slice(0, 500));
  const hint = res.status === 401 ? 'LINE 金鑰無效或已過期' : `LINE API 錯誤（${res.status}）`;
  const reason = (detail && detail.message) || raw.slice(0, 200) || '（LINE 沒有回傳說明）';
  throw new LineError(`${hint}：${reason}\n步驟：${step}`, detail && detail.details);
}

function decodeImage(dataUrl) {
  const [, mime, b64] = /^data:(image\/(?:jpeg|png));base64,(.+)$/.exec(dataUrl);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { mime, bytes };
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
