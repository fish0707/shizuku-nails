/**
 * Shizuku.nails 雫｜GAS v3.2
 *
 * v3.2 變更：後台可新增會員（addMember）、老闆手動幫客人預約（addBooking）
 *
 * v3.1 變更：
 * - LINE 金鑰改存「指令碼屬性」LINE_CHANNEL_ACCESS_TOKEN（不再寫在程式碼裡）
 * - 新增後台 API（handleAdmin）：時段、預約、會員的查詢與修改，需 ADMIN_KEY
 * - 預約加鎖（LockService），並以「日期＋時間」核對時段，避免重複預約或訂錯格
 * - 預約確認單的地址改為實際地址
 *
 * 部署前請到「專案設定 → 指令碼屬性」新增：
 *   LINE_CHANNEL_ACCESS_TOKEN  官方帳號的 Channel access token
 *   ADMIN_KEY                  後台用的密鑰（隨機長字串，與 Vercel 的 GAS_ADMIN_KEY 相同）
 */
const SHEET_ID = '1ozZYSxYf365iykoocifMA0iuejHEXzFdQLkAq8baF9A';
const SHEET_MEMBERS  = '會員名單';
const SHEET_SLOTS    = '時段管理';
const SHEET_BOOKINGS = '預約紀錄';

const SLOT_STATUSES    = ['可預約', '已預約', '暫停'];
const BOOKING_STATUSES = ['待確認', '已確認', '已完成', '取消'];
const MEMBER_STATUSES  = ['待聯繫', '已聯繫', '已預約', '已完成', '取消/封鎖'];

// 通知名單：老闆們
const LINE_NOTIFY_USERS = [
  'Uf3ed20b18294fe48952b7f76e08a329c',  // Fish
  'U43e56e1e0ce58047534ba548cc525fbf',  // 張容媽
];

function prop(name) {
  return PropertiesService.getScriptProperties().getProperty(name) || '';
}

// ============================================================
// doGet
// ============================================================
function doGet(e) {
  const action = e && e.parameter && e.parameter.action;
  if (action === 'getSlots') return getAvailableSlots();
  if (action === 'saveUserId' && e.parameter.userId) {
    try {
      SpreadsheetApp.openById(SHEET_ID).getSheets()[0]
        .getRange('Z1').setValue('User ID: ' + e.parameter.userId);
    } catch(err) {}
    return buildJsonResponse({ success: true });
  }
  return buildJsonResponse({ success: true, status: 'OK' });
}

// ============================================================
// doPost：處理預約 + LINE Webhook + 後台
// ============================================================
function doPost(e) {
  try {
    let body = {};
    if (e && e.postData && e.postData.contents) body = JSON.parse(e.postData.contents);

    // ── 後台 API ──
    if (body.admin) return handleAdmin(body.admin);

    // ── LINE Webhook 事件 ──
    if (body.events && Array.isArray(body.events)) {
      body.events.forEach(event => {
        if (!event.source || !event.source.userId) return;
        const userId = event.source.userId;
        const msgText = (event.message && event.message.text) ? event.message.text.trim() : '';

        // 客人傳「預約確認 BFXXXXXXXX」→ 解析預約碼並推播 Flex Message
        if (msgText.startsWith('預約確認')) {
          const parts = msgText.split(' ');
          const bookingCode = parts.length > 1 ? parts[1].trim() : null;
          sendBookingConfirmFlex(userId, bookingCode);
        }
      });
      return ContentService.createTextOutput('{"success":true}').setMimeType(ContentService.MimeType.JSON);
    }

    if (body.action === 'booking') return handleBooking(body);
    return handleMember(body);

  } catch (err) {
    console.error('doPost error:', err.toString());
    return buildJsonResponse({ success: false, message: err.toString() });
  }
}

// ============================================================
// sendBookingConfirmFlex：查詢最新預約，推播 Flex Message 給客人
// ============================================================
function sendBookingConfirmFlex(userId, bookingCode) {
  try {
    const ss = SpreadsheetApp.openById(SHEET_ID);
    const sheet = ss.getSheetByName(SHEET_BOOKINGS);
    if (!sheet) return;

    const data = sheet.getDataRange().getValues();
    let booking = null;

    if (bookingCode) {
      // 用預約碼精確查詢（M欄，index 12）
      for (let i = data.length - 1; i >= 1; i--) {
        if (String(data[i][12]).trim() === bookingCode.trim()) {
          booking = {
            name:    data[i][1],
            lineId:  data[i][2],
            service: data[i][4],
            addons:  data[i][5],
            total:   data[i][6],
            date:    data[i][7],
            time:    data[i][8],
            note:    data[i][9],
            code:    data[i][12],
          };
          break;
        }
      }
    }

    // 找不到預約碼時，改找最近一筆
    if (!booking) {
      for (let i = data.length - 1; i >= 1; i--) {
        if (data[i][11] !== '取消') {
          booking = {
            name:    data[i][1],
            lineId:  data[i][2],
            service: data[i][4],
            addons:  data[i][5],
            total:   data[i][6],
            date:    data[i][7],
            time:    data[i][8],
            note:    data[i][9],
            code:    data[i][12] || '',
          };
          break;
        }
      }
    }

    if (!booking) {
      pushLineMessage(userId, [{ type: 'text', text: '找不到您的預約紀錄，請確認是否已完成預約，或聯繫老闆 LINE @949fqzap 😊' }]);
      return;
    }

    booking.date = fmtDate(booking.date);
    booking.time = fmtTime(booking.time);

    // 建立 Flex Message
    const flex = buildBookingFlex(booking);
    pushLineMessage(userId, [flex]);

  } catch (err) {
    console.error('sendBookingConfirmFlex error:', err.toString());
  }
}

// ============================================================
// buildBookingFlex：建立預約確認 Flex Message
// ============================================================
function buildBookingFlex(b) {
  return {
    type: 'flex',
    altText: `Shizuku.nails 雫 預約確認｜${b.date} ${b.time}`,
    contents: {
      type: 'bubble',
      size: 'mega',
      header: {
        type: 'box',
        layout: 'vertical',
        contents: [
          {
            type: 'box',
            layout: 'vertical',
            contents: [
              { type: 'text', text: 'Shizuku.nails 雫', color: '#ffffff', size: 'xl', weight: 'bold', align: 'center' },
              { type: 'text', text: '預約確認單', color: '#C8BDB4', size: 'sm', align: 'center', margin: 'sm' }
            ]
          }
        ],
        backgroundColor: '#4A3F35',
        paddingAll: '20px'
      },
      body: {
        type: 'box',
        layout: 'vertical',
        contents: [
          // 日期時間
          {
            type: 'box', layout: 'horizontal', margin: 'none',
            contents: [
              { type: 'text', text: '📅 日期', color: '#9A8F84', size: 'sm', flex: 2 },
              { type: 'text', text: String(b.date), color: '#2C2824', size: 'sm', weight: 'bold', flex: 3, align: 'end' }
            ]
          },
          { type: 'separator', margin: 'sm', color: '#E5E0D8' },
          {
            type: 'box', layout: 'horizontal', margin: 'sm',
            contents: [
              { type: 'text', text: '⏰ 時段', color: '#9A8F84', size: 'sm', flex: 2 },
              { type: 'text', text: String(b.time), color: '#2C2824', size: 'sm', weight: 'bold', flex: 3, align: 'end' }
            ]
          },
          { type: 'separator', margin: 'sm', color: '#E5E0D8' },
          // 服務
          {
            type: 'box', layout: 'horizontal', margin: 'sm',
            contents: [
              { type: 'text', text: '💅 服務', color: '#9A8F84', size: 'sm', flex: 2 },
              { type: 'text', text: String(b.service), color: '#2C2824', size: 'sm', flex: 3, align: 'end', wrap: true }
            ]
          },
          // 加購（若有）
          ...(b.addons && b.addons !== '無' ? [
            { type: 'separator', margin: 'sm', color: '#E5E0D8' },
            {
              type: 'box', layout: 'horizontal', margin: 'sm',
              contents: [
                { type: 'text', text: '➕ 加購', color: '#9A8F84', size: 'sm', flex: 2 },
                { type: 'text', text: String(b.addons), color: '#2C2824', size: 'sm', flex: 3, align: 'end', wrap: true }
              ]
            }
          ] : []),
          { type: 'separator', margin: 'sm', color: '#E5E0D8' },
          // 金額
          {
            type: 'box', layout: 'horizontal', margin: 'sm',
            contents: [
              { type: 'text', text: '💰 預估金額', color: '#9A8F84', size: 'sm', flex: 2 },
              { type: 'text', text: '$' + String(b.total) + ' 起', color: '#6B5F54', size: 'md', weight: 'bold', flex: 3, align: 'end' }
            ]
          },
          // 提醒
          { type: 'separator', margin: 'lg', color: '#D4CBC0' },
          {
            type: 'box', layout: 'vertical', margin: 'lg',
            backgroundColor: '#F9F8F6', cornerRadius: '8px', paddingAll: '12px',
            contents: [
              { type: 'text', text: '📌 注意事項', color: '#4A3F35', size: 'sm', weight: 'bold', margin: 'none' },
              { type: 'text', text: '・請準時到，勿提早', color: '#6B5F54', size: 'xs', margin: 'sm' },
              { type: 'text', text: '・遲到 5 分鐘視同取消', color: '#6B5F54', size: 'xs', margin: 'xs' },
              { type: 'text', text: '・更改請提前兩天告知', color: '#6B5F54', size: 'xs', margin: 'xs' },
              { type: 'text', text: '・地址：台中市西區四維街50號', color: '#6B5F54', size: 'xs', margin: 'xs', wrap: true },
            ]
          },
          { type: 'separator', margin: 'lg', color: '#D4CBC0' },
          {
            type: 'box', layout: 'vertical', margin: 'lg',
            backgroundColor: '#FDF6F0', cornerRadius: '8px', paddingAll: '12px',
            contents: [
              { type: 'text', text: '📸 請傳送指甲照片', color: '#4A3F35', size: 'sm', weight: 'bold', margin: 'none' },
              { type: 'text', text: '請在此聊天室傳送您目前指甲的清晰照片', color: '#6B5F54', size: 'xs', margin: 'sm', wrap: true },
              { type: 'text', text: '（無論素甲或有做指甲皆需上傳）', color: '#9A8F84', size: 'xs', margin: 'xs', wrap: true },
            ]
          }
        ],
        backgroundColor: '#FDFCFB',
        paddingAll: '20px',
        spacing: 'none'
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [
          {
            type: 'button',
            action: { type: 'message', label: '我收到確認了 ✓', text: '我收到預約確認了！' },
            style: 'primary',
            color: '#6B5F54',
            height: 'sm'
          }
        ],
        paddingAll: '16px',
        backgroundColor: '#F9F8F6'
      }
    }
  };
}

// ============================================================
// pushLineMessage：推播訊息給指定 User
// ============================================================
function pushLineMessage(userId, messages) {
  try {
    const response = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + prop('LINE_CHANNEL_ACCESS_TOKEN')
      },
      payload: JSON.stringify({ to: userId, messages: messages }),
      muteHttpExceptions: true
    });
    console.log('LINE API response:', response.getContentText());
  } catch(err) {
    console.error('pushLineMessage error:', err.toString());
  }
}

// ============================================================
// getAvailableSlots
// ============================================================
function getAvailableSlots() {
  try {
    const ss = SpreadsheetApp.openById(SHEET_ID);
    const sheet = getOrCreateSlotsSheet(ss);
    const data = sheet.getDataRange().getValues();
    const slots = [];
    for (let i = 1; i < data.length; i++) {
      const row = data[i];
      if (!row[0] || !row[1]) continue;
      slots.push({ date: fmtDate(row[0]), time: fmtTime(row[1]), status: String(row[2]||'可預約').trim(), rowIndex: i+1 });
    }
    return buildJsonResponse({ success: true, slots });
  } catch (err) {
    return buildJsonResponse({ success: false, slots: [] });
  }
}

// ============================================================
// handleBooking
// ============================================================
function handleBooking(data) {
  const s = str => String(str||'').replace(/[<>"']/g,'').substring(0,300);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return buildJsonResponse({ success: false, message: '系統忙碌，請稍後再試' });

  try {
    const ss = SpreadsheetApp.openById(SHEET_ID);
    const slotsSheet = getOrCreateSlotsSheet(ss);
    const bookingsSheet = getOrCreateBookingsSheet(ss);

    // 以「日期＋時間」核對時段；列號只當提示（時段被刪除或排序後列號會變）
    if (data.date && data.time) {
      const row = findSlotRow(slotsSheet, fmtDate(data.date), fmtTime(data.time), parseInt(data.slotRowIndex));
      if (row) {
        const status = String(slotsSheet.getRange(row, 3).getValue()).trim();
        if (status === '已預約') return buildJsonResponse({ success: false, message: '此時段已被預約' });
        if (status === '暫停')   return buildJsonResponse({ success: false, message: '此時段暫停預約' });
        slotsSheet.getRange(row, 3).setValue('已預約');
      }
    }

    // 產生預約碼：BF + 日期 + 4位亂數
    const dateStr = s(data.date).replace(/\//g,'');
    const rand = Math.floor(1000 + Math.random() * 9000);
    const bookingCode = 'BF' + dateStr + rand;

    bookingsSheet.appendRow([
      new Date(), s(data.name), s(data.lineId), s(data.phone||''),
      s(data.service), s(data.addons||'無'), data.totalPrice||0,
      s(data.date), s(data.time), s(data.note||''),
      s(data.source||'Shizuku.nails 雫 官網'), '待確認', bookingCode
    ]);
    SpreadsheetApp.flush();

    // 推播通知給老闆們
    sendOwnerNotify(data);
    return buildJsonResponse({ success: true, message: '預約送出成功', bookingCode: bookingCode });
  } finally {
    lock.releaseLock();
  }
}

// ============================================================
// sendOwnerNotify：推播通知給老闆
// ============================================================
function sendOwnerNotify(data) {
  const message = [
    '✦ Shizuku.nails 雫 新預約通知',
    '─────────────────',
    `📅 日期：${data.date}`,
    `⏰ 時段：${data.time}`,
    '─────────────────',
    `👤 姓名：${data.name}`,
    `💬 LINE：${data.lineId}`,
    `📱 手機：${data.phone || '未填'}`,
    '─────────────────',
    `💅 服務：${data.service}`,
    `➕ 加購：${data.addons || '無'}`,
    `💰 金額：$${data.totalPrice} 起`,
    `📝 備註：${data.note || '無'}`,
    '─────────────────',
    '請到後台確認狀態 ✨ https://shizuku-nails.vercel.app/admin'
  ].join('\n');

  LINE_NOTIFY_USERS.forEach(userId => {
    try {
      pushLineMessage(userId, [{ type: 'text', text: message }]);
    } catch(err) {}
  });
}

// ============================================================
// handleMember
// ============================================================
function handleMember(data) {
  const s = str => String(str||'').replace(/[<>"']/g,'').substring(0,200);
  if (!data.name||!data.lineId||!data.service)
    return buildJsonResponse({ success: false, message: '缺少必填欄位' });
  const ss = SpreadsheetApp.openById(SHEET_ID);
  getOrCreateMembersSheet(ss).appendRow([
    new Date(), s(data.name), s(data.lineId), s(data.service),
    s(data.note||''), s(data.source||'Shizuku.nails 雫 官網'), '待聯繫', ''
  ]);
  return buildJsonResponse({ success: true });
}

// ============================================================
// handleAdmin：後台 API（由 Vercel /api/admin/booking 呼叫）
// ============================================================
function handleAdmin(req) {
  const key = prop('ADMIN_KEY');
  if (!key || key.length < 20) return buildJsonResponse({ success: false, code: 'not_configured', message: 'Apps Script 尚未設定 ADMIN_KEY（至少 20 字元）' });
  if (String(req.key || '') !== key) return buildJsonResponse({ success: false, code: 'forbidden', message: '後台密鑰錯誤' });

  const op = String(req.op || '');
  const readOps = { listSlots: 1, listBookings: 1, listMembers: 1 };
  const ss = SpreadsheetApp.openById(SHEET_ID);

  if (readOps[op]) {
    if (op === 'listSlots')    return buildJsonResponse({ success: true, slots: adminListSlots(ss) });
    if (op === 'listBookings') return buildJsonResponse({ success: true, bookings: adminListBookings(ss) });
    if (op === 'listMembers')  return buildJsonResponse({ success: true, members: adminListMembers(ss) });
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return buildJsonResponse({ success: false, message: '系統忙碌，請稍後再試' });
  try {
    let result;
    if (op === 'addSlots')        result = adminAddSlots(ss, req);
    else if (op === 'setSlot')    result = adminSetSlot(ss, req);
    else if (op === 'deleteSlot') result = adminDeleteSlot(ss, req);
    else if (op === 'setBooking') result = adminSetBooking(ss, req);
    else if (op === 'setMember')  result = adminSetMember(ss, req);
    else if (op === 'addMember')  result = adminAddMember(ss, req);
    else if (op === 'addBooking') result = adminAddBooking(ss, req);
    else return buildJsonResponse({ success: false, message: '未知的操作：' + op });
    SpreadsheetApp.flush();
    return buildJsonResponse(Object.assign({ success: true }, result));
  } catch (err) {
    return buildJsonResponse({ success: false, message: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

// ---- 時段 ----
function adminListSlots(ss) {
  const data = getOrCreateSlotsSheet(ss).getDataRange().getValues();
  const slots = [];
  for (let i = 1; i < data.length; i++) {
    if (!data[i][0] || !data[i][1]) continue;
    slots.push({ row: i + 1, date: fmtDate(data[i][0]), time: fmtTime(data[i][1]), status: String(data[i][2] || '可預約').trim() });
  }
  return slots;
}

function adminAddSlots(ss, req) {
  const items = Array.isArray(req.slots) ? req.slots : [];
  if (!items.length || items.length > 300) throw new Error('一次可新增 1–300 個時段');
  const sheet = getOrCreateSlotsSheet(ss);
  const existing = {};
  adminListSlots(ss).forEach(s => { existing[s.date + ' ' + s.time] = true; });

  const rows = [];
  items.forEach(it => {
    const d = String(it.date || ''), t = String(it.time || '');
    if (!/^\d{4}\/\d{2}\/\d{2}$/.test(d) || !/^\d{2}:\d{2}$/.test(t)) throw new Error('日期或時間格式錯誤：' + d + ' ' + t);
    if (existing[d + ' ' + t]) return;
    existing[d + ' ' + t] = true;
    rows.push([d, t, '可預約']);
  });
  if (rows.length) {
    const start = sheet.getLastRow() + 1;
    const range = sheet.getRange(start, 1, rows.length, 3);
    range.setNumberFormat('@'); // 以文字存，避免試算表自動轉成日期造成時區偏移
    range.setValues(rows);
    // 依日期、時間排序（不含標題列）
    const last = sheet.getLastRow();
    if (last > 2) sheet.getRange(2, 1, last - 1, 3).sort([{ column: 1, ascending: true }, { column: 2, ascending: true }]);
  }
  return { added: rows.length, skipped: items.length - rows.length };
}

function adminSetSlot(ss, req) {
  if (SLOT_STATUSES.indexOf(req.status) < 0) throw new Error('時段狀態不正確');
  const sheet = getOrCreateSlotsSheet(ss);
  const row = findSlotRow(sheet, req.date, req.time, req.row);
  if (!row) throw new Error('找不到這個時段，請重新整理');
  sheet.getRange(row, 3).setValue(req.status);
  return {};
}

function adminDeleteSlot(ss, req) {
  const sheet = getOrCreateSlotsSheet(ss);
  const row = findSlotRow(sheet, req.date, req.time, req.row);
  if (!row) throw new Error('找不到這個時段，請重新整理');
  if (String(sheet.getRange(row, 3).getValue()).trim() === '已預約') throw new Error('已被預約的時段不能刪除，請先取消該筆預約');
  sheet.deleteRow(row);
  return {};
}

// ---- 預約 ----
function bookingId(r) {
  if (r[12]) return String(r[12]).trim();
  return r[0] instanceof Date ? 'T' + r[0].getTime() : 'T' + String(r[0]);
}

function adminListBookings(ss) {
  const data = getOrCreateBookingsSheet(ss).getDataRange().getValues();
  const out = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (!r[0] && !r[1]) continue;
    out.push({
      row: i + 1, id: bookingId(r),
      createdAt: r[0] instanceof Date ? r[0].toISOString() : String(r[0] || ''),
      name: String(r[1] || ''), lineId: String(r[2] || ''), phone: String(r[3] || ''),
      service: String(r[4] || ''), addons: String(r[5] || ''), total: r[6] || 0,
      date: fmtDate(r[7]), time: fmtTime(r[8]), note: String(r[9] || ''),
      source: String(r[10] || ''), status: String(r[11] || '待確認'), code: String(r[12] || ''),
    });
  }
  return out.slice(-500);
}

function adminSetBooking(ss, req) {
  if (BOOKING_STATUSES.indexOf(req.status) < 0) throw new Error('預約狀態不正確');
  const sheet = getOrCreateBookingsSheet(ss);
  const row = findRowById(sheet, 13, bookingId, req.id, req.row);
  if (!row) throw new Error('找不到這筆預約，請重新整理');

  const r = sheet.getRange(row, 1, 1, 13).getValues()[0];
  const prev = String(r[11] || '').trim();
  sheet.getRange(row, 12).setValue(req.status);

  // 取消預約時，自動把該時段放回「可預約」
  let slotFreed = false;
  if (req.status === '取消' && prev !== '取消' && r[7] && r[8]) {
    const slots = getOrCreateSlotsSheet(ss);
    const sRow = findSlotRow(slots, fmtDate(r[7]), fmtTime(r[8]));
    if (sRow && String(slots.getRange(sRow, 3).getValue()).trim() === '已預約') {
      slots.getRange(sRow, 3).setValue('可預約');
      slotFreed = true;
    }
  }
  return { slotFreed: slotFreed };
}

// 老闆手動幫客人預約：不推播老闆通知；若該時間有時段就標成已預約（暫停的時段老闆也可以用）
function adminAddBooking(ss, req) {
  const s = (v, n) => String(v == null ? '' : v).replace(/[<>"']/g, '').trim().substring(0, n || 200);
  const name = s(req.name, 50), date = fmtDate(req.date), time = fmtTime(req.time);
  if (!name) throw new Error('請填寫客人姓名');
  if (!/^\d{4}\/\d{2}\/\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw new Error('日期或時間格式錯誤');
  if (!s(req.service)) throw new Error('請填寫服務項目');
  const total = Math.max(0, Math.min(99999, parseInt(req.total, 10) || 0));
  const status = req.status === '待確認' ? '待確認' : '已確認';

  const bookings = getOrCreateBookingsSheet(ss);
  // 同一時間已有未取消的預約 → 擋下（老闆一次只能服務一位）
  const data = bookings.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (fmtDate(data[i][7]) === date && fmtTime(data[i][8]) === time && String(data[i][11]).trim() !== '取消') {
      throw new Error(date + ' ' + time + ' 已經有 ' + String(data[i][1]) + ' 的預約');
    }
  }

  const slots = getOrCreateSlotsSheet(ss);
  const sRow = findSlotRow(slots, date, time);
  if (sRow) slots.getRange(sRow, 3).setValue('已預約');

  const code = 'BF' + date.replace(/\//g, '') + Math.floor(1000 + Math.random() * 9000);
  bookings.appendRow([
    new Date(), name, s(req.lineId, 60), s(req.phone, 30),
    s(req.service), s(req.addons) || '無', total,
    date, time, s(req.note, 300), '後台手動新增', status, code
  ]);

  // 會員名單：指定既有會員就把狀態改成已預約；勾選「加入會員」就新增一筆
  if (req.memberId) {
    const mSheet = getOrCreateMembersSheet(ss);
    const mRow = findRowById(mSheet, 8, memberId, req.memberId, req.memberRow);
    if (mRow) {
      const cur = String(mSheet.getRange(mRow, 7).getValue()).trim();
      if (cur === '' || cur === '待聯繫' || cur === '已聯繫') mSheet.getRange(mRow, 7).setValue('已預約');
    }
  } else if (req.saveMember) {
    getOrCreateMembersSheet(ss).appendRow([
      new Date(), name, s(req.lineId, 60), s(req.service), s(req.phone, 30) ? '手機 ' + s(req.phone, 30) : '',
      '後台新增', '已預約', ''
    ]);
  }
  return { bookingCode: code, slotMarked: !!sRow };
}

// ---- 會員 ----
function memberId(r) {
  return (r[0] instanceof Date ? 'T' + r[0].getTime() : 'T' + String(r[0])) + '|' + String(r[2] || '');
}

function adminListMembers(ss) {
  const data = getOrCreateMembersSheet(ss).getDataRange().getValues();
  const out = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (!r[0] && !r[1]) continue;
    out.push({
      row: i + 1, id: memberId(r),
      createdAt: r[0] instanceof Date ? r[0].toISOString() : String(r[0] || ''),
      name: String(r[1] || ''), lineId: String(r[2] || ''), service: String(r[3] || ''),
      note: String(r[4] || ''), source: String(r[5] || ''), status: String(r[6] || '待聯繫'), ownerNote: String(r[7] || ''),
    });
  }
  return out.slice(-500);
}

function adminSetMember(ss, req) {
  const sheet = getOrCreateMembersSheet(ss);
  const row = findRowById(sheet, 8, memberId, req.id, req.row);
  if (!row) throw new Error('找不到這位會員，請重新整理');
  if (req.status !== undefined) sheet.getRange(row, 7).setValue(String(req.status).substring(0, 20));
  if (req.ownerNote !== undefined) sheet.getRange(row, 8).setValue(String(req.ownerNote).replace(/[<>]/g, '').substring(0, 300));
  return {};
}

function adminAddMember(ss, req) {
  const s = (v, n) => String(v == null ? '' : v).replace(/[<>"']/g, '').trim().substring(0, n || 200);
  const name = s(req.name, 50);
  if (!name) throw new Error('請填寫會員姓名');
  const status = MEMBER_STATUSES.indexOf(req.status) >= 0 ? req.status : '已聯繫';
  const note = [s(req.phone, 30) ? '手機 ' + s(req.phone, 30) : '', s(req.note, 300)].filter(String).join('・');
  const sheet = getOrCreateMembersSheet(ss);
  const now = new Date();
  const row = [now, name, s(req.lineId, 60), s(req.service), note, '後台新增', status, s(req.ownerNote, 300)];
  sheet.appendRow(row);
  return { member: { row: sheet.getLastRow(), id: memberId(row) } };
}

// ---- 列定位：先用提示列號核對，不符再全表搜尋 ----
function findSlotRow(sheet, date, time, hintRow) {
  date = fmtDate(date); time = fmtTime(time);
  const last = sheet.getLastRow();
  if (hintRow && hintRow >= 2 && hintRow <= last) {
    const v = sheet.getRange(hintRow, 1, 1, 2).getValues()[0];
    if (fmtDate(v[0]) === date && fmtTime(v[1]) === time) return hintRow;
  }
  if (last < 2) return 0;
  const data = sheet.getRange(2, 1, last - 1, 2).getValues();
  for (let i = 0; i < data.length; i++) {
    if (fmtDate(data[i][0]) === date && fmtTime(data[i][1]) === time) return i + 2;
  }
  return 0;
}

function findRowById(sheet, width, idFn, id, hintRow) {
  if (!id) return 0;
  const last = sheet.getLastRow();
  if (hintRow && hintRow >= 2 && hintRow <= last) {
    if (idFn(sheet.getRange(hintRow, 1, 1, width).getValues()[0]) === id) return hintRow;
  }
  if (last < 2) return 0;
  const data = sheet.getRange(2, 1, last - 1, width).getValues();
  for (let i = data.length - 1; i >= 0; i--) {
    if (idFn(data[i]) === id) return i + 2;
  }
  return 0;
}

// ============================================================
// 工具函式
// ============================================================
function fmtDate(val) {
  if (val instanceof Date) {
    return `${val.getFullYear()}/${String(val.getMonth()+1).padStart(2,'0')}/${String(val.getDate()).padStart(2,'0')}`;
  }
  const m = String(val || '').trim().match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
  return m ? `${m[1]}/${m[2].padStart(2,'0')}/${m[3].padStart(2,'0')}` : String(val || '').trim();
}

function fmtTime(val) {
  if (val instanceof Date) {
    return `${String(val.getHours()).padStart(2,'0')}:${String(val.getMinutes()).padStart(2,'0')}`;
  }
  const m = String(val || '').trim().match(/^(\d{1,2}):(\d{2})/);
  return m ? `${m[1].padStart(2,'0')}:${m[2]}` : String(val || '').trim();
}

function getOrCreateSlotsSheet(ss) {
  let sheet = ss.getSheetByName(SHEET_SLOTS);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_SLOTS);
    sheet.appendRow(['日期','時間','狀態']);
    sheet.getRange(1,1,1,3).setBackground('#6B5F54').setFontColor('#FFF').setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.getRange('C2:C1000').setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(SLOT_STATUSES,true).build()
    );
  }
  return sheet;
}

function getOrCreateBookingsSheet(ss) {
  let sheet = ss.getSheetByName(SHEET_BOOKINGS);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_BOOKINGS);
    sheet.appendRow(['時間戳記','姓名','LINE ID','手機','服務','加購','總金額','預約日期','預約時段','備註','來源','狀態','預約碼']);
    sheet.getRange(1,1,1,13).setBackground('#4A3F35').setFontColor('#FFF').setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.getRange('L2:L1000').setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(BOOKING_STATUSES,true).build()
    );
  } else {
    // 檢查是否已有預約碼欄位，沒有就加上
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    if (!headers.includes('預約碼')) {
      const nextCol = sheet.getLastColumn() + 1;
      sheet.getRange(1, nextCol).setValue('預約碼');
      sheet.getRange(1, nextCol).setBackground('#4A3F35').setFontColor('#FFF').setFontWeight('bold');
    }
  }
  return sheet;
}

function getOrCreateMembersSheet(ss) {
  let sheet = ss.getSheetByName(SHEET_MEMBERS);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_MEMBERS);
    sheet.appendRow(['時間戳記','姓名','LINE ID','預約服務','備註','來源','狀態','備注（老闆用）']);
    sheet.getRange(1,1,1,8).setBackground('#4A3F35').setFontColor('#FFF').setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function buildJsonResponse(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

// ============================================================
// 測試函式
// ============================================================
function testFlexMessage() {
  const testBooking = {
    date: '2026/05/20', time: '14:00', service: '單色／漸層',
    addons: '我家卸甲續作', total: 800, note: '無'
  };
  // 推播給自己測試
  const flex = buildBookingFlex(testBooking);
  pushLineMessage(LINE_NOTIFY_USERS[0], [flex]);
  Logger.log('Flex Message 已送出，請查看 LINE！');
}

function testOwnerNotify() {
  sendOwnerNotify({
    date:'2026/05/20', time:'14:00', name:'測試客人',
    lineId:'@testline', phone:'0912345678',
    service:'單色／漸層', addons:'我家卸甲續作',
    totalPrice:800, note:'測試通知'
  });
  Logger.log('老闆通知已送出！');
}

// 產生後台密鑰並存入指令碼屬性 ADMIN_KEY（只需執行一次）
// 執行後到「執行紀錄」複製密鑰，貼到 Vercel 環境變數 GAS_ADMIN_KEY
function generateAdminKey() {
  const key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('ADMIN_KEY', key);
  Logger.log('已產生 ADMIN_KEY，請複製到 Vercel 的 GAS_ADMIN_KEY：\n' + key);
}

// 檢查指令碼屬性是否設定好（在編輯器執行此函式，看執行紀錄）
function checkSetup() {
  Logger.log('LINE_CHANNEL_ACCESS_TOKEN：' + (prop('LINE_CHANNEL_ACCESS_TOKEN') ? '已設定' : '❌ 未設定'));
  const k = prop('ADMIN_KEY');
  Logger.log('ADMIN_KEY：' + (k.length >= 20 ? '已設定（' + k.length + ' 字元）' : '❌ 未設定或少於 20 字元'));
}
