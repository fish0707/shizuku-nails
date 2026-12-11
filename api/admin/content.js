/**
 * 價目後台 API（/admin 的「價目」分頁使用）
 *
 * 價目存在 GitHub repo 的 content/prices.json；發布＝提交一次修改到 main，
 * Vercel 自動重新部署（scripts/build.mjs 把價格套進網頁）。
 *
 * 需要的 Vercel 環境變數：
 *   ADMIN_PASSWORD  後台密碼
 *   GITHUB_TOKEN    fine-grained token，只開這個 repo 的 Contents: Read and write
 *
 * GET  /api/admin/content              目前價目（含 sha）
 * GET  /api/admin/content?history=1    最近 15 次價目修改
 * GET  /api/admin/content?ref=<commit> 某次修改當時的價目
 * POST /api/admin/content  { services: [...], prices: { 加購代號: 價格 }, sha }  發布
 * POST /api/admin/content  { op: 'upload', image: 'data:image/jpeg;base64,…' }  上傳服務照片（先存進 repo，回傳路徑）
 */

// Vercel 把這支編成 CommonJS，不能 require() .mjs，所以用動態 import 載入共用驗證
let lib;
const loadLib = async () => (lib ??= await import('../_lib/content.mjs'));

export const config = { runtime: 'nodejs' };
const MAX_IMAGE_BYTES = 700 * 1024;

const REPO = 'fish0707/shizuku-nails';
const BRANCH = 'main';
const FILE = 'content/prices.json';
const GH = 'https://api.github.com';

export async function GET(req) {
  const denied = await guard(req);
  if (denied) return denied;
  await loadLib();
  try {
    const url = new URL(req.url);
    if (url.searchParams.get('history')) return json({ history: await history() });
    const ref = url.searchParams.get('ref');
    if (ref && !/^[0-9a-f]{7,40}$/.test(ref)) return json({ error: '版本代碼格式錯誤' }, 400);
    const { data, sha } = await readFile(ref || BRANCH);
    return json({ data: lib.normalize(data), sha });
  } catch (err) {
    return fail(err);
  }
}

export async function POST(req) {
  const denied = await guard(req);
  if (denied) return denied;
  await loadLib();
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: '資料格式錯誤' }, 400);
  }
  if (body && body.op === 'upload') return upload(body.image);
  if (!body || typeof body.prices !== 'object' || !body.prices || !Array.isArray(body.services) || typeof body.sha !== 'string') {
    return json({ error: '缺少價目或版本資訊' }, 400);
  }

  try {
    const { data: raw, sha } = await readFile(BRANCH);
    if (sha !== body.sha) {
      return json({ error: '價目剛被其他人修改過，請重新整理後再改', code: 'conflict' }, 409);
    }
    const old = lib.validate(raw);

    // 加購項目：只能改既有代號的價格
    const groups = old.groups.map((g) => ({ ...g, items: g.items.map((it) => ({ ...it })) }));
    const known = new Map();
    for (const g of groups) for (const it of g.items) known.set(it.key, it);
    const changes = [];
    for (const [key, v] of Object.entries(body.prices)) {
      const item = known.get(key);
      if (!item) return json({ error: `未知的價目：${key}` }, 400);
      const price = Number(v);
      if (!Number.isInteger(price) || price < 0 || price > 99999) return json({ error: `「${item.label}」價格需為 0–99999 的整數` }, 400);
      if (price !== item.price) { changes.push(`${item.label} ${item.price}→${price}`); item.price = price; }
    }

    let next;
    try {
      next = lib.validate({ ...old, services: body.services, groups });
    } catch (err) {
      return json({ error: err.message }, 400);
    }
    changes.unshift(...serviceChanges(old.services, next.services));
    if (!changes.length) return json({ error: '內容沒有變動' }, 400);

    const content = JSON.stringify(next, null, 2) + '\n';
    const message = `後台更新價目：${changes.join('、')}`.slice(0, 300);
    const res = await gh(`/repos/${REPO}/contents/${FILE}`, {
      method: 'PUT',
      body: JSON.stringify({ message, content: Buffer.from(content, 'utf8').toString('base64'), sha, branch: BRANCH }),
    });
    const out = await res.json();
    return json({ ok: true, commit: out.commit && out.commit.sha, changes });
  } catch (err) {
    return fail(err);
  }
}

function serviceChanges(before, after) {
  const out = [];
  const byKey = new Map(before.map((s) => [s.key, s]));
  const afterKeys = new Set(after.map((s) => s.key));
  for (const s of after) {
    const o = byKey.get(s.key);
    if (!o) { out.push(`新增 ${s.name} ${s.price}`); continue; }
    if (o.name !== s.name) out.push(`改名 ${o.name}→${s.name}`);
    if (o.price !== s.price) out.push(`${s.name} ${o.price}→${s.price}`);
    const other = ['desc', 'image', 'badge', 'from'].filter((f) => o[f] !== s[f]);
    if (other.length) out.push(`調整 ${s.name} 的${other.map((f) => ({ desc: '說明', image: '照片', badge: '標籤', from: '「起」' })[f]).join('、')}`);
  }
  for (const o of before) if (!afterKeys.has(o.key)) out.push(`刪除 ${o.name}`);
  const order = (list) => list.filter((s) => byKey.has(s.key) && afterKeys.has(s.key)).map((s) => s.key).join();
  if (order(before) !== order(after)) out.push('調整服務順序');
  return out;
}

async function upload(image) {
  try {
    const m = typeof image === 'string' && image.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return json({ error: '照片格式錯誤，請選 JPG 或 PNG 照片' }, 400);
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length < 1000 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return json({ error: '照片格式錯誤' }, 400);
    if (buf.length > MAX_IMAGE_BYTES) return json({ error: '照片太大，請換一張' }, 400);
    const d = new Date();
    const stamp = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
    const rand = [...crypto.getRandomValues(new Uint8Array(5))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const path = `${lib.UPLOAD_DIR}/${stamp}-${rand}.jpg`;
    await gh(`/repos/${REPO}/contents/${path}`, {
      method: 'PUT',
      body: JSON.stringify({ message: '後台上傳服務照片', content: buf.toString('base64'), branch: BRANCH }),
    });
    return json({ ok: true, path });
  } catch (err) {
    return fail(err);
  }
}

/* ---------- GitHub ---------- */

class GhError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function gh(path, init = {}) {
  const token = (process.env.GITHUB_TOKEN || '').trim();
  const res = await fetch(GH + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'site-admin',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
    signal: AbortSignal.timeout(20000),
  });
  if (res.ok) return res;
  let msg = '';
  try {
    msg = (await res.json()).message || '';
  } catch {}
  console.error('GitHub API error', res.status, path.split('?')[0], msg);
  if (res.status === 401) throw new GhError(502, 'GitHub 金鑰無效或已過期（GITHUB_TOKEN）');
  if (res.status === 403 || res.status === 404) {
    throw new GhError(502, 'GitHub 金鑰沒有這個 repo 的 Contents 讀寫權限');
  }
  if (res.status === 409) throw new GhError(409, '價目剛被其他人修改過，請重新整理後再改');
  throw new GhError(502, `GitHub 錯誤（${res.status}）${msg ? '：' + msg : ''}`);
}

async function readFile(ref) {
  const res = await gh(`/repos/${REPO}/contents/${FILE}?ref=${encodeURIComponent(ref)}`);
  const meta = await res.json();
  const text = Buffer.from(meta.content || '', 'base64').toString('utf8');
  return { data: JSON.parse(text), sha: meta.sha };
}

async function history() {
  const res = await gh(`/repos/${REPO}/commits?path=${encodeURIComponent(FILE)}&sha=${BRANCH}&per_page=15`);
  const list = await res.json();
  return list.map((c) => ({
    sha: c.sha,
    message: (c.commit && c.commit.message ? c.commit.message.split('\n')[0] : '').slice(0, 200),
    date: c.commit && c.commit.author ? c.commit.author.date : null,
  }));
}

/* ---------- 共用 ---------- */

async function guard(req) {
  const password = process.env.ADMIN_PASSWORD || '';
  if (!password) return json({ error: '尚未設定後台密碼（ADMIN_PASSWORD）' }, 503);
  if (password.length < 10) return json({ error: `後台密碼太短（目前 ${password.length} 個字元，至少需要 10 個）` }, 503);
  if (!(await safeEqual(req.headers.get('x-admin-password') || '', password))) {
    await new Promise((r) => setTimeout(r, 600));
    return json({ error: '密碼錯誤' }, 401);
  }
  if (!(process.env.GITHUB_TOKEN || '').trim()) {
    return json({ error: '尚未設定 GitHub 金鑰（GITHUB_TOKEN）', code: 'github_token_missing' }, 503);
  }
  return null;
}

function fail(err) {
  if (err instanceof GhError) return json({ error: err.message }, err.status);
  console.error('content api error:', err && err.message);
  return json({ error: '伺服器錯誤，請稍後再試' }, 500);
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
