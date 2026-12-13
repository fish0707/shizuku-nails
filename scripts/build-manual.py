# 由 docs/manual.md 產生 admin/manual.html（截圖放在 admin/manual/）。需要：pip install markdown
# 用法：python3 scripts/build-manual.py
import sys, re
import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import markdown
src = open(os.path.join(ROOT, 'docs/manual.md'), encoding='utf-8').read()
lines = src.split('\n')
# drop title + byline (page has its own header)
lines = [l for l in lines if not l.startswith('# ') and not re.match(r'^[A-Z][a-z]{2} \d+, \d{4} ·', l)]
src = '\n'.join(lines)
figs = [
  ('**登入**', [('01-login.jpg', '登入畫面')]),
  ('**篩選按鈕**', [('02-bookings.jpg', '預約分頁：上方篩選，下方依日期列出預約')]),
  ('每張預約卡片顯示', [('03-booking-card.jpg', '一張預約卡片：狀態在左下角的下拉選單修改')]),
  ('**步驟**', [('04-book-form.jpg', '幫客人預約：從會員帶入後，選日期、時間、服務')]),
  ('建立後畫面會顯示預約碼', [('05-book-done.jpg', '建立完成：按「複製訊息」貼到 LINE 給客人')]),
  ('**看月曆**', [('06-calendar.jpg', '月曆：綠點可預約、黃點已預約、灰點暫停（手機版）')]),
  ('| 想做的事 |', [('07-day-panel.jpg', '點某一天：每個時段可改狀態、刪除或幫客人預約'), ('08-day-off.jpg', '休假日：按「這天空檔全部暫停」後，三個時段都變成暫停')]),
  ('**批次新增（一次開很多天）**', [('09-batch.jpg', '批次新增：選日期範圍、星期與時間')]),
  ('**查看與搜尋**', [('10-members.jpg', '會員分頁：狀態下拉選單、老闆備註、預約按鈕')]),
  ('**新增會員**', [('11-member-form.jpg', '新增會員視窗')]),
  ('**修改首頁介紹**', [('18-about.jpg', '首頁介紹：上面編輯，下面預覽網站上的樣子')]),
  ('**修改服務項目**', [('12-prices.jpg', '服務項目：每一項都可以改名稱、價格、說明、照片與順序')]),
  ('**新增服務項目**', [('16-service-photo.jpg', '點照片框：選現有照片、上傳新照片或不要照片')]),
  ('**修改加購項目**', [('17-addons.jpg', '加購分類：項目可以改名稱、價格、顯示方式、備註，也能新增、排序、刪除')]),
  ('**發布**', [('13-price-publish.jpg', '下方列出將修改的內容，確認後按「發布」')]),
  ('**還原舊版本**', [('14-price-history.jpg', '修改紀錄：按「載入」可填回當時的內容')]),
  ('**進入**', [('15-richmenu.jpg', 'LINE 圖文選單編輯頁：上方是目前線上的選單，點預覽格子可編輯')]),
]
ls = src.split('\n')
out = []
pending = None
i = 0
for idx, l in enumerate(ls):
  out.append(l)
  for anchor, imgs in figs:
    if l.startswith(anchor):
      pending = imgs
  # end of a block = blank line after content, but only once the block following the anchor has ended
  if pending is not None:
    nxt = ls[idx+1] if idx+1 < len(ls) else ''
    cur_is_anchor_para = any(l.startswith(a) for a,_ in figs) and not l.startswith('|') and not l.startswith('**') is False
    # place after the first block that ends after the anchor line (skip the bold label line itself)
    if l.strip() and nxt.strip() == '' and not re.match(r'^\*\*[^*]+\*\*\s*$', l):
      out.append('')
      for f, cap in pending:
        out.append(f'<figure><img src="/admin/manual/{f}" alt="{cap}" loading="lazy" /><figcaption>{cap}</figcaption></figure>')
      pending = None
body = markdown.markdown('\n'.join(out), extensions=['tables', 'sane_lists'])
body = body.replace('<li>[ ] ', '<li class="task">').replace('<li>[x] ', '<li class="task done">')
# add ids to h2 for TOC
toc = []
def h2(m):
  n = len(toc) + 1; toc.append(m.group(1)); return f'<h2 id="s{n}">{m.group(1)}</h2>'
body = re.sub(r'<h2>(.*?)</h2>', h2, body)
toc_html = ''.join(f'<li><a href="#s{i+1}">{t}</a></li>' for i, t in enumerate(toc))
tpl = open(os.path.join(ROOT, 'scripts/manual.tpl.html'), encoding='utf-8').read()
open(os.path.join(ROOT, 'admin/manual.html'), 'w', encoding='utf-8').write(tpl.replace('%%TOC%%', toc_html).replace('%%BODY%%', body))
print(len(toc), 'sections,', body.count('<figure>'), 'figures')
