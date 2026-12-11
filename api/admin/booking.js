/**
 * 預約後台 API（/admin 的預約、時段、會員分頁使用）
 *
 * 瀏覽器 →（ADMIN_PASSWORD）→ 這支 API →（GAS_ADMIN_KEY）→ Google Apps Script
 * Apps Script 密鑰只存在伺服器端，不會出現在網頁上。
 *
 * 需要的 Vercel 環境變數：
 *   ADMIN_PASSWORD   後台密碼（與圖文選單共用）
 *   GAS_ADMIN_KEY    與 Apps Script 指令碼屬性 ADMIN_KEY 相同的密鑰
 *
 * GET  /api/admin/booking?resource=slots|bookings|members
 * POST /api/admin/booking   { op, ... }  op：addSlots、setSlot、deleteSlot、setBooking、setMember、addMember、addBooking
 */

export const config = { runtime: 'nodejs' };

const GAS_URL =
  'https://script.google.com/macros/s/AKfycbyeI9X0gFMZREwQ-dinwJqlgUEx2dsNy_ZGMdW0RE3C7rjrrRBxR-KkXDM5uA_XWcx19A/exec';

const READ = { slots: 'listSlots', bookings: 'listBookings', members: 'listMembers' };
const WRITE = new Set(['addSlots', 'setSlot', 'deleteSlot', 'setBooking', 'setMember', 'addMember', 'addBooking']);
// 每種操作允許轉給 Apps Script 的欄位
const FIELDS = {
  addSlots: ['slots'],
  setSlot: ['row', 'date', 'time', 'status'],
  deleteSlot: ['row', 'date', 'time'],
  setBooking: ['row', 'id', 'status'],
  setMember: ['row', 'id', 'status', 'ownerNote'],
  addMember: ['name', 'lineId', 'phone', 'service', 'note', 'ownerNote', 'status'],
  addBooking: ['name', 'lineId', 'phone', 'service', 'addons', 'total', 'date', 'time', 'note', 'status', 'memberId', 'memberRow', 'saveMember'],
};

export async function GET(req) {
  const denied = await guard(req);
  if (denied) return denied;
  const resource = new URL(req.url).searchParams.get('resource');
  if (!READ[resource]) return json({ error: '未知的資料類型' }, 400);
  return callGas({ op: READ[resource] });
}

export async function POST(req) {
  const denied = await guard(req);
  if (denied) return denied;
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: '資料格式錯誤' }, 400);
  }
  if (!body || !WRITE.has(body.op)) return json({ error: '未知的操作' }, 400);
  const payload = { op: body.op };
  for (const k of FIELDS[body.op]) if (body[k] !== undefined) payload[k] = body[k];
  return callGas(payload);
}

async function guard(req) {
  const password = process.env.ADMIN_PASSWORD || '';
  if (!password) return json({ error: '尚未設定後台密碼（ADMIN_PASSWORD）' }, 503);
  if (password.length < 10) return json({ error: `後台密碼太短（目前 ${password.length} 個字元，至少需要 10 個）` }, 503);
  if (!(await safeEqual(req.headers.get('x-admin-password') || '', password))) {
    await new Promise((r) => setTimeout(r, 600));
    return json({ error: '密碼錯誤' }, 401);
  }
  if (!(process.env.GAS_ADMIN_KEY || '').trim()) {
    return json({ error: '尚未設定預約系統密鑰（GAS_ADMIN_KEY）', code: 'gas_key_missing' }, 503);
  }
  return null;
}

async function callGas(payload) {
  const key = (process.env.GAS_ADMIN_KEY || '').trim();
  let res;
  try {
    // Apps Script 會 302 轉址到 googleusercontent.com，fetch 會自動跟隨
    res = await fetch(GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ admin: { ...payload, key } }),
      redirect: 'follow',
      signal: AbortSignal.timeout(25000),
    });
  } catch (err) {
    console.error('GAS fetch failed:', err && err.message);
    return json({ error: '連不到預約系統（Google Apps Script），請稍後再試' }, 502);
  }

  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    console.error('GAS non-JSON response', res.status, text.slice(0, 300));
    return json({ error: '預約系統回應格式錯誤，可能是 Apps Script 尚未更新到新版或部署權限不是「所有人」' }, 502);
  }

  if (!data.success) {
    const status = data.code === 'forbidden' ? 502 : data.code === 'not_configured' ? 503 : 400;
    const msg =
      data.code === 'forbidden'
        ? 'Vercel 的 GAS_ADMIN_KEY 與 Apps Script 的 ADMIN_KEY 不一致'
        : data.message || '操作失敗';
    return json({ error: msg, code: data.code }, status);
  }
  delete data.success;
  return json(data);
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
