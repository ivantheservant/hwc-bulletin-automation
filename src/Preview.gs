/**
 * Preview.gs
 *
 * R-033：**草稿預覽網頁**——一版由 Web App 自己出的純 HTML，讓 CC、DB
 * 在星期一就看到「下一個主日目前為止有什麼內容」。
 *
 * ─────────────────────────────────────────────────────────────────────
 * 三個刻意的設計決定
 * ─────────────────────────────────────────────────────────────────────
 *
 * 1. **只做 HTML，不做 PDF、不做 Word、不經 Drive、不做任何轉檔。**
 *    要看的是**內容**，不是版面。轉檔那條路要處理 Drive 配額、暫存檔清理、
 *    格式走樣，換來的只是一份「看起來像但其實不是」的成品——而正式成品
 *    本來就會發佈。所以刻意不做。
 *
 * 2. **連結固定不變**（`?page=preview`，不帶日期就是下一個主日）。
 *    與 master 連結同一個道理：貼一次進群組，之後每星期打開都是最新一期。
 *    每星期換一條連結，等於每星期都要有人記得去換。
 *
 * 3. **完全唯讀**。頁面沒有任何 `<form>`、沒有 `google.script.run`、
 *    沒有任何可以改資料的入口。正因為唯讀，授權才可以放寬到網域內任何人
 *    （Config `PREVIEW_REQUIRE_ALLOWLIST`，預設 `FALSE`）——它的用途正是
 *    讓一堆人核對內容，逐個加進 `WEBAPP_ALLOWED_EMAILS` 不切實際。
 *
 * ⚠️ 頁面最頂**必須**有提示（Config `PREVIEW_NOTICE`）：純 HTML 與排版後的
 * 成品長得完全不同，不講清楚，看的人會以為週報就是排成這個樣。
 *
 * ⚠️ 未填的欄位一律顯示灰色的「（未填）」，**不留空白**——預覽的用途就是
 * 讓人看到有什麼未填。留空白等於把「未填」偽裝成「沒有這一項」。
 */

'use strict';

/** 未填欄位的顯示文字。集中一處，免得各處各寫一個。 */
var PREVIEW_BLANK_TEXT_ = '（未填）';

/**
 * 用途：讀出預覽相關的 Config。
 * Args: （無）
 * Returns:
 *   {{enabled:boolean, requireAllowlist:boolean, notice:string,
 *     sendGroups:string[], webAppUrl:string, timezone:string}}
 */
function previewConfig_() {
  return {
    enabled: normalizeBoolean_(getConfig_(CONFIG_KEYS.PREVIEW_ENABLED, 'TRUE')) === true,
    requireAllowlist: normalizeBoolean_(getConfig_(CONFIG_KEYS.PREVIEW_REQUIRE_ALLOWLIST, 'FALSE')) === true,
    notice: getConfig_(CONFIG_KEYS.PREVIEW_NOTICE,
      '這是草稿預覽，只供核對內容。版面與正式印刷版不同，一切以正式發佈的週報為準。'),
    sendGroups: getConfigTextList_(CONFIG_KEYS.PREVIEW_SEND_GROUPS, 'CC,DB,ADMIN'),
    webAppUrl: String(getConfig_(CONFIG_KEYS.PREVIEW_WEBAPP_URL, '') || '').trim(),
    timezone: getConfig_(CONFIG_KEYS.SYS_TIMEZONE, 'Pacific/Auckland')
  };
}

/**
 * 用途：組出預覽網頁的連結。
 *
 *   ⚠️ 優先用 Config 的 `PREVIEW_WEBAPP_URL`：`ScriptApp.getService().getUrl()`
 *   在**觸發器**情境下有機會取不到（回空字串或拋錯），而星期一寄信正正是
 *   觸發器情境。取不到就寄一封沒有連結的信，那封信等於白寄。
 * Args:
 *   isoDate {string=} 選填。指定主日；不傳就是「下一個主日」那條固定連結。
 *   snapshotId {string=} v3：選填。預覽某個版本（只在指定了主日時才加）。
 * Returns:
 *   {string} 完全取不到網址時回空字串——呼叫方要自己處理，不可以當成有連結。
 */
function buildPreviewUrl_(isoDate, snapshotId) {
  var base = String(getConfig_(CONFIG_KEYS.PREVIEW_WEBAPP_URL, '') || '').trim();
  if (!base) {
    try {
      base = String(ScriptApp.getService().getUrl() || '').trim();
    } catch (err) {
      base = '';
    }
  }
  if (!base) return '';

  var url = base + (base.indexOf('?') === -1 ? '?' : '&') + 'page=preview';
  var iso = String(isoDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    url += '&date=' + iso;
    var snap = String(snapshotId || '').trim();
    if (snap) url += '&snapshot=' + encodeURIComponent(snap);
  }
  return url;
}

/**
 * 用途：判斷這一次預覽請求有沒有權限。
 *
 *   ⚠️ 預設**不受** `WEBAPP_ALLOWED_EMAILS` 限制（`PREVIEW_REQUIRE_ALLOWLIST`
 *   預設 `FALSE`）。理由見檔頭第 3 點：頁面完全唯讀，而它的用途正是讓一堆人
 *   核對內容。
 * Args: （無）
 * Returns:
 *   {boolean}
 */
function isPreviewCallerAuthorized_() {
  if (!previewConfig_().requireAllowlist) return true;
  return isCallerAuthorized_();
}

/**
 * 用途：決定預覽要顯示哪一個主日。
 *
 *   ⚠️ 不帶日期就是「下一個主日」＝今日（主日當日就是今日）或之後第一個主日，「今日」與填寫介面同一個
 *   （`webAppTodayIso_()`，測試時模擬今日填了就用它）。
 *   v3 重測（2026-10-27）修正：以前用星期一寄週報那一支 `resolveNextSendSundayIso_()`，它會略過「已經
 *   寄出（SENT）」的主日——正式寄送（DRY_RUN=FALSE）之後，星期一早上六時寄出那一週的週報，同一日開預覽
 *   連結就跳去再下一個主日，整個星期都顯示錯的一期（DRY_RUN=TRUE 時不會發生，所以測試一直見不到）。
 *   F10：網址有帶 `date` 但格式不對（例如 `date=abcd`）時，照樣顯示下一個
 *   主日，但一定要用 `warning` 講出來——靜靜改顯示另一個主日，核對的人會
 *   以為自己看的就是自己指定的那一期。
 * Args:
 *   requestedIso {*} 網址帶來的 `date` 參數；不合法一律當成沒有傳（有帶
 *     內容的話會附 `warning`）。
 * Returns:
 *   {{isoDate:string, requested:boolean, message:string, warning:string}}
 *     `isoDate` 空字串代表連下一個主日都算不到。`warning` 是給人看的純文字
 *     （含網址帶來的原文，**未經跳脫**，渲染時一定要經 `escapeHtml_()`），
 *     沒有問題時是空字串。
 */
function resolvePreviewIsoDate_(requestedIso) {
  var iso = String(requestedIso || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    return { isoDate: iso, requested: true, message: '', warning: '' };
  }

  var todayIso = webAppTodayIso_().todayIso;
  var comingSunday = nextSundayOnOrAfter_(todayIso);
  if (comingSunday) {
    // 網址原文可以任意長，只取頭 40 字顯示。
    var shown = iso.length > 40 ? (iso.slice(0, 40) + '…') : iso;
    var warning = iso === ''
      ? ''
      : '網址的日期「' + shown + '」格式不正確（應為 YYYY-MM-DD），以下顯示下一個主日 '
        + comingSunday + '。';
    return { isoDate: comingSunday, requested: false, message: '', warning: warning };
  }
  return {
    isoDate: '',
    requested: false,
    warning: '',
    message: '算不到下一個主日（今日：' + todayIso + '）'
      + '　請在網址加上 &date=YYYY-MM-DD 指定要看哪一個主日。'
  };
}

/**
 * 用途：把一個值變成可以直接放進 HTML 的文字；空值一律變成灰色的
 *   「（未填）」。**純函式。**
 *
 *   ⚠️ 空值**不可以**回空字串。預覽的用途就是讓人看到有什麼未填；
 *   留空白等於把「未填」偽裝成「沒有這一項」。
 * Args:
 *   value {*} 任意值。
 * Returns:
 *   {string} 已經跳脫過的 HTML 片段。
 */
function previewCell_(value) {
  var text = String(value === null || value === undefined ? '' : value).trim();
  if (!text) return '<span class="blank">' + escapeHtml_(PREVIEW_BLANK_TEXT_) + '</span>';
  return escapeHtml_(text);
}

/**
 * 用途：組出預覽網頁的完整 HTML。**純函式**（除了跳脫，什麼都不做）。
 *
 *   ⚠️ 刻意不用 `HtmlService.createTemplateFromFile()`：這一版是唯讀的
 *   靜態內容，用樣板反而要多一個檔案、多一層變數傳遞，而且樣板那邊很容易
 *   不小心加了 `google.script.run`（就不再是唯讀了）。整版由這一支砌出來，
 *   「頁面沒有任何寫入入口」這件事一眼看得完。
 * Args:
 *   data {Object} `buildPreviewData_()` 的輸出。
 * Returns:
 *   {string} 完整的 HTML。
 */
function renderPreviewHtml_(data) {
  var d = data || {};
  var html = [];

  html.push('<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8">');
  html.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
  html.push('<title>' + escapeHtml_(d.pageTitle || '週報草稿預覽') + '</title>');
  html.push('<style>' + previewCss_() + '</style>');
  html.push('</head><body>');

  // ---- 最頂那段提示：一定要在最前，而且要明顯 ----
  html.push('<div class="notice">' + escapeHtml_(d.notice || '') + '</div>');

  html.push('<h1>' + escapeHtml_(d.pageTitle || '週報草稿預覽') + '</h1>');
  html.push('<p class="meta">' + escapeHtml_(d.dateLabel || '主日日期') + '：<b>' + previewCell_(d.isoDate) + '</b>'
    + '　　使用的範本：' + previewCell_(d.templateLabel) + '</p>');

  if (d.errorMessage) {
    html.push('<p class="error">' + escapeHtml_(d.errorMessage) + '</p>');
    html.push('</body></html>');
    return html.join('');
  }

  // F10：網址日期格式不對時的提示。內容含網址帶來的原文，一定要跳脫。
  if (d.dateWarning) {
    html.push('<p class="pending">' + escapeHtml_(d.dateWarning) + '</p>');
  }

  if (d.rosterPendingNote) {
    html.push('<p class="pending">' + escapeHtml_(d.rosterPendingNote) + '</p>');
  }

  (d.sections || []).forEach(function (section) {
    html.push('<h2>' + escapeHtml_(section.title) + '</h2>');
    html.push(renderPreviewSection_(section));
  });

  html.push('<div class="footer">');
  (d.footerLines || []).forEach(function (line) {
    html.push('<div>' + escapeHtml_(line) + '</div>');
  });
  html.push('</div>');

  html.push('</body></html>');
  return html.join('');
}

/**
 * 用途：把一個區塊排成 HTML。**純函式。**
 * Args:
 *   section {{title:string, kind:string, columns:string[]=, rows:Array=,
 *     items:Array=, notes:string[]=}} 區塊定義。`kind` 是 `TABLE`／`LIST`／`PAIRS`；`notes` 是表下的文字
 *     （只限 `TABLE`，例如財政報告的附註）。
 * Returns:
 *   {string}
 */
function renderPreviewSection_(section) {
  var s = section || {};
  var out = [];

  if (s.kind === 'LIST') {
    var items = s.items || [];
    if (items.length === 0) {
      return '<p class="blank">' + escapeHtml_(PREVIEW_BLANK_TEXT_) + '</p>';
    }
    out.push('<ol>');
    items.forEach(function (item) { out.push('<li>' + previewCell_(item) + '</li>'); });
    out.push('</ol>');
    return out.join('');
  }

  if (s.kind === 'PAIRS') {
    var pairs = s.rows || [];
    if (pairs.length === 0) {
      return '<p class="blank">' + escapeHtml_(PREVIEW_BLANK_TEXT_) + '</p>';
    }
    out.push('<table class="pairs">');
    pairs.forEach(function (pair) {
      out.push('<tr><th>' + escapeHtml_(pair[0]) + '</th><td>' + previewCell_(pair[1]) + '</td></tr>');
    });
    out.push('</table>');
    return out.join('');
  }

  // TABLE
  var rows = s.rows || [];
  if (rows.length === 0) {
    return '<p class="blank">' + escapeHtml_(PREVIEW_BLANK_TEXT_) + '</p>';
  }
  out.push('<table>');
  if (s.columns && s.columns.length > 0) {
    out.push('<tr>');
    s.columns.forEach(function (c) { out.push('<th>' + escapeHtml_(c) + '</th>'); });
    out.push('</tr>');
  }
  rows.forEach(function (row) {
    out.push('<tr>');
    (row || []).forEach(function (cell) { out.push('<td>' + previewCell_(cell) + '</td>'); });
    out.push('</tr>');
  });
  out.push('</table>');
  // 2026-10-30：表下的文字（財政報告的附註、銀行結餘）。
  (s.notes || []).forEach(function (note) { out.push('<p>' + previewCell_(note) + '</p>'); });
  return out.join('');
}

/**
 * 用途：預覽網頁的樣式。刻意極簡——這一版的用途是核對內容，不是排版。
 * Args: （無）
 * Returns:
 *   {string}
 */
function previewCss_() {
  return [
    'body{font-family:"Noto Sans TC","Microsoft JhengHei",sans-serif;max-width:52em;',
    'margin:0 auto;padding:1em 1.2em 4em;line-height:1.7;color:#222;}',
    '.notice{background:#fff4d6;border:1px solid #e0be5e;border-radius:4px;',
    'padding:0.8em 1em;margin:0 0 1.2em;font-weight:bold;color:#6b4e00;}',
    'h1{font-size:1.5em;margin:0.6em 0 0.2em;}',
    'h2{font-size:1.1em;margin:1.6em 0 0.4em;padding-bottom:0.2em;border-bottom:2px solid #dde3ea;}',
    '.meta{color:#555;margin:0 0 1em;}',
    '.pending{background:#eef4ff;border-left:4px solid #4a7dd0;padding:0.6em 0.9em;color:#1e3f75;}',
    '.error{background:#fdeceb;border-left:4px solid #c0392b;padding:0.6em 0.9em;color:#8c231c;}',
    'table{border-collapse:collapse;width:100%;margin:0.2em 0 0.6em;}',
    'th,td{border:1px solid #dde3ea;padding:0.35em 0.6em;text-align:left;vertical-align:top;}',
    'th{background:#f4f7fa;font-weight:600;white-space:nowrap;}',
    'table.pairs th{width:11em;}',
    'ol{margin:0.2em 0 0.6em;padding-left:1.6em;}',
    'li{margin:0.15em 0;}',
    '.blank{color:#999;}',
    '.footer{margin-top:2.5em;padding-top:0.8em;border-top:1px solid #dde3ea;',
    'color:#666;font-size:0.9em;}'
  ].join('');
}

/**
 * 用途：把週報資料模型攤成預覽網頁要顯示的區塊。**純函式。**
 *
 *   ⚠️ 次序刻意照足週報本身：主日日期／範本 → 崇拜程序 → 本週事奉 →
 *   上週人數 → 下週事奉 → 獻花 → 家事報告 → 代禱 → 團契 → 財政。
 *   核對的人是拿住紙本或者印象在對，次序一亂就要重新找。
 *
 *   ⚠️ 空的清單**不可以**靜靜不顯示那個區塊——區塊照出，內容顯示
 *   「（未填）」。看不見「代禱事項」那一段，看的人分不出「這一期沒有代禱」
 *   與「這一段還未填」。
 * Args:
 *   model {Object} `buildBulletinModel_()` 的輸出。
 *   options {{notice:string, footerLines:string[]=,
 *     rosterPendingNote:string=, dateWarning:string=}=} 選填。
 * Returns:
 *   {Object} 見 `renderPreviewHtml_()`。
 */
function buildPreviewData_(model, options) {
  var m = model || {};
  var o = options || {};
  var header = m.header || {};

  var sections = [];

  // ---- 崇拜程序 ----
  sections.push({
    title: '崇拜程序',
    kind: 'TABLE',
    columns: ['項目', '內容', '姿勢'],
    rows: (m.program || []).map(function (row) {
      return [row.itemName, row.content, row.posture];
    })
  });

  // ---- 本週事奉 ----
  sections.push({
    title: '本週事奉',
    kind: 'PAIRS',
    rows: dutyRowsForPrint_(m.dutyBoxPage1, m.dutyPrintEmptyRows === true).map(function (row) { return [row.label, row.text]; })
  });

  // ---- 上週崇拜人數 ----
  var attendance = m.attendance || { columns: [], rows: [] };
  sections.push({
    title: (header.attendanceHeading || '上週崇拜人數')
      + '（' + (header.attendanceDate || '') + '）',
    kind: 'TABLE',
    columns: [''].concat(attendance.columns || []),
    rows: (attendance.rows || []).map(function (row) {
      return [row.label].concat(row.values || []);
    })
  });

  // ---- 下週事奉 ----
  sections.push({
    title: (header.nextWeekHeading || '下週事奉')
      + '（' + (header.nextWeekDate || '') + '）',
    kind: 'PAIRS',
    rows: dutyRowsForPrint_(m.nextWeekDuty, m.dutyPrintEmptyRows === true).map(function (row) { return [row.label, row.text]; })
  });

  // ---- 獻花 ----
  var flowers = m.flowers || {};
  sections.push({
    title: '獻花',
    kind: 'PAIRS',
    rows: [['本週', flowers.thisWeek], ['下週', flowers.nextWeek]]
  });

  // ---- 家事報告 ----
  sections.push({
    title: '家事報告',
    kind: 'LIST',
    items: (m.announcements || []).map(function (a) { return a.text; })
  });

  // ---- 代禱事項 ----
  var prayerBlock = m.prayerBlock || {};
  sections.push({
    title: prayerBlock.heading || '代禱事項',
    kind: 'LIST',
    items: (prayerBlock.items || []).map(function (p) { return p.text; })
  });

  // ---- 本週團契聚會 ----
  sections.push({
    title: '本週團契聚會',
    kind: 'TABLE',
    columns: ['團契', '日期', '時間', '內容'],
    rows: (m.fellowships || []).map(function (f) {
      return [f.fellowshipName, f.meetingDate, f.meetingTime, f.content];
    })
  });

  // ---- 財政報告 ----
  // 2026-10-30：兩款報告各自一張表（標題、表頭與 Word 用同一份，src/FinanceReports.gs）；附註、結餘印在表下。
  var reports = m.financeReports || {};
  var labels = reports.columnLabels || { main: [], special: [] };
  var financeSections = [];
  if (reports.main) {
    financeSections.push({
      title: '財政報告：' + reports.main.title, kind: 'TABLE',
      columns: ['項目'].concat(labels.main || []),
      rows: reports.main.rows.map(function (r) { return [r.label, r.col1, r.col2, r.col3, r.col4]; }),
      notes: [reports.main.note, reports.main.balance].filter(function (t) { return String(t || '') !== ''; })
    });
  }
  if (reports.special) {
    financeSections.push({
      title: '財政報告：' + reports.special.title, kind: 'TABLE',
      columns: ['項目'].concat(labels.special || []),
      rows: reports.special.rows.map(function (r) { return [r.label, r.col1, r.col2]; }),
      notes: [reports.special.note, reports.special.balance].filter(function (t) { return String(t || '') !== ''; })
    });
  }
  if (financeSections.length === 0) financeSections.push({ title: '財政報告', kind: 'TABLE', columns: [], rows: [] });
  financeSections.forEach(function (fs) { sections.push(fs); });

  return {
    pageTitle: (header.pageTitle || '崇拜程序') + '　草稿預覽',
    notice: o.notice || '',
    isoDate: m.isoDate || '',
    // 特別崇拜不是主日。
    dateLabel: m.specialService === true ? '崇拜日期' : '主日日期',
    templateLabel: m.templateId || '',
    rosterPendingNote: o.rosterPendingNote || '',
    dateWarning: o.dateWarning || '',
    sections: sections,
    footerLines: o.footerLines || [],
    errorMessage: ''
  };
}

/**
 * 用途：組出預覽頁尾那幾行：資料最後更新時間、內容表最後匯入時間、
 *   目前是否已發佈。
 *
 *   ⚠️ 三樣都要講「幾時」，不只講「有沒有」。核對的人最想知道的是
 *   「我看到的是不是最新的」——沒有時間，那一句答不到。
 * Args:
 *   isoDate {string} 主日日期。
 *   model {Object} 週報資料模型。
 *   timezone {string} 時區。
 * Returns:
 *   {string[]}
 */
function buildPreviewFooterLines_(isoDate, model, timezone) {
  var lines = [];
  var tz = timezone || 'Pacific/Auckland';

  function fmt(value) {
    if (Object.prototype.toString.call(value) !== '[object Date]') return '';
    return Utilities.formatDate(value, tz, 'yyyy-MM-dd HH:mm');
  }

  var weekRow = findBulletinWeekRow_(readSheet_(SHEETS.BULLETIN_WEEKS), isoDate) || {};
  var savedAt = fmt(weekRow.LAST_SAVED_AT);
  lines.push('資料最後更新：' + (savedAt || '（未有紀錄——這一期未經填寫介面儲存過）'));

  var importedAt = '';
  try {
    // 職事表沒有這一日（特別崇拜）時資料模型的季度是空的，用這一行自己的季度。
    var contentRow = findContentSheetRow_((model || {}).quarterId || String(weekRow.QUARTER_ID || '').trim());
    if (contentRow) importedAt = fmt(contentRow.LAST_IMPORTED_AT);
  } catch (err) {
    importedAt = '';
  }
  lines.push('內容表最後匯入：' + (importedAt || '（未匯入過，或者本季未建立內容表）'));
  if ((model || {}).specialService === true) {
    lines.push(isOwnContentSpecialRow_(weekRow)
      ? '特別崇拜：家事報告、代禱事項、團契、財政報告另外填寫（內容表 ' + isoDate + '）；上週崇拜人數跟 '
        + contentSourceIsoForWeek_(weekRow, isoDate) + ' 那一個主日。'
      : '特別崇拜：家事報告、代禱事項、團契、財政報告與上週崇拜人數跟 '
        + contentSourceIsoForWeek_(weekRow, isoDate) + ' 那一個主日。');
  }

  var published = readSheet_(SHEETS.PUBLISH_LOG).filter(function (r) {
    return r.IS_SELFTEST !== true && publishRowIsoDate_(r) === isoDate;
  });
  if (published.length === 0) {
    lines.push('發佈狀態：尚未發佈');
  } else {
    var maxVersion = 0;
    published.forEach(function (r) {
      var v = Number(r.VERSION_NO || 0);
      if (v > maxVersion) maxVersion = v;
    });
    lines.push('發佈狀態：已發佈（第 ' + maxVersion + ' 版）');
  }

  lines.push('這一頁是唯讀的草稿預覽，改資料請去填寫介面。');
  return lines;
}

/**
 * 用途：預覽網頁的**真正入口**：由主日日期組出整版 HTML。
 * Args:
 *   requestedIso {*} 網址帶來的 `date` 參數（可以是空的）。
 *   options {{snapshotId:string=}=} v3：網址帶來的 `snapshot` 參數——預覽那個版本還原之後的樣子
 *     （見 src/ModelOverlay.gs）；只在 `date` 有明確日期時才看。
 * Returns:
 *   {{html:string, isoDate:string, ok:boolean}}
 */
function buildPreviewPage_(requestedIso, options) {
  var config = previewConfig_();
  var resolved = resolvePreviewIsoDate_(requestedIso);
  // v3（第 14 項）：`snapshot` 參數＝預覽某個版本還原之後的樣子（只限網址帶了明確日期）。
  var snapshotId = String(((options || {}).snapshotId) || '').trim();
  if (snapshotId && !resolved.requested) snapshotId = '';

  if (!resolved.isoDate) {
    return {
      ok: false,
      isoDate: '',
      html: renderPreviewHtml_({
        pageTitle: '週報草稿預覽',
        notice: config.notice,
        isoDate: '',
        templateLabel: '',
        sections: [],
        footerLines: [],
        errorMessage: resolved.message
      })
    };
  }

  var model;
  var snapshotNotice = '';
  try {
    if (snapshotId) {
      var snap = buildSnapshotModelOptions_(resolved.isoDate, snapshotId);
      model = buildBulletinModel_(resolved.isoDate, snap.options);
      snapshotNotice = '這是版本「' + restoreVersionLabel_(snap.group) + '」還原之後的樣子（唯讀）：'
        + '填寫介面的欄位與事奉框用那個版本；內容表的內容（經文、講題、家事報告、代禱等）與四張清單用現在的。';
    } else {
      model = buildBulletinModel_(resolved.isoDate);
    }
  } catch (err) {
    // 獨立審查 A-31：畫面只講人話，原文記入 ErrorLog。
    var rawMessage = (err && err.message) ? err.message : String(err);
    appendErrorLog_({
      source: ERROR_LOG_SOURCE.SERVER, functionName: 'buildPreviewPage_', errorCode: (err && err.code) || 'PREVIEW_FAILED',
      message: '草稿預覽（' + resolved.isoDate + '）：' + rawMessage, detail: buildErrorDetail_(err)
    });
    return {
      ok: false,
      isoDate: resolved.isoDate,
      html: renderPreviewHtml_({
        pageTitle: '週報草稿預覽',
        notice: config.notice,
        isoDate: resolved.isoDate,
        templateLabel: '',
        sections: [],
        footerLines: [],
        errorMessage: '組不出這一個主日的資料：'
          + friendlyApiError_((err && err.code) || 'ERROR', rawMessage).message
      })
    };
  }

  // ⚠️ 職事表未有該季資料時**照樣顯示**，只是加一句說明——那正是 R-036
  //    的整個用意：未到時候不是錯誤。
  var pendingNote = '';
  // 特別崇拜：職事表本來就沒有這一日（事奉在填寫介面填），不是「事奉資料未定」。
  if (model.found !== true && model.specialService !== true) {
    pendingNote = getConfig_(CONFIG_KEYS.BULLETIN_ROSTER_PENDING_NOTE,
      '本期事奉資料尚未確定，稍後另行通知。');
  }

  var data = buildPreviewData_(model, {
    notice: snapshotNotice ? (snapshotNotice + (config.notice ? '　' + config.notice : '')) : config.notice,
    rosterPendingNote: pendingNote,
    dateWarning: resolved.warning,
    footerLines: buildPreviewFooterLines_(resolved.isoDate, model, config.timezone)
  });

  return { ok: true, isoDate: resolved.isoDate, html: renderPreviewHtml_(data) };
}

// =====================================================================
// 星期一寄出草稿預覽連結（R-033）
// =====================================================================

/**
 * 用途：把草稿預覽的連結寄給 `PREVIEW_SEND_GROUPS` 那幾組人。
 *
 *   ⚠️ 沿用**現有那一支**星期一觸發器（`weeklyBulletinSendTrigger_`），
 *   不另外安裝一個。多一個觸發器就多一個要記得安裝、記得移除、記得檢查
 *   有沒有重複的東西；而且兩個觸發器的執行時間不保證一致，「週報同預覽
 *   講的是不是同一個主日」會變成一條要查的問題。
 *
 *   ⚠️ 職事表未有該季資料時**照樣寄**，並在信中加一句
 *   `BULLETIN_ROSTER_PENDING_NOTE`。R-036 的整個用意就是「未到時候不是
 *   錯誤」——預覽正正是給人看「目前為止有什麼」，事奉未定更加要看得到。
 *
 *   ⚠️ 受 `DRY_RUN` 保護，而且**不論真寄與否都寫 `SendLog`**
 *   （`STATUS='PREVIEW'`）。只在真寄時才寫的話，`DRY_RUN` 之下就完全看不出
 *   「本來會寄給誰」，等於試行模式什麼都驗不到。
 * Args:
 *   isoDate {string} 下一個主日。
 * Returns:
 *   {{sent:boolean, reason:string, dryRun:boolean, recipientCount:number,
 *     previewUrl:string, message:string}}
 *     `sent:false` 有幾種原因，一律用 `reason` 分辨，不會拋錯——寄不到預覽
 *     不應該連累寄週報。
 */
function sendPreviewNotice_(isoDate) {
  var config = previewConfig_();
  var dryRun = isDryRun_();
  var out = {
    sent: false, reason: '', dryRun: dryRun, recipientCount: 0,
    previewUrl: '', message: ''
  };

  if (!config.enabled) {
    out.reason = 'DISABLED';
    out.message = 'Config 的 ' + CONFIG_KEYS.PREVIEW_ENABLED + ' 是 FALSE，沒有寄草稿預覽。';
    return out;
  }

  // v3 重測（獨立審查）：這封信講的主日就是下一個主日的話，用那條固定不變的連結（不帶日期）；不是的話
  //    （例如選單試寄另一個主日、或者測試時填了模擬今日）帶日期，免得信講一個主日、連結開另一個。
  var comingSunday = nextSundayOnOrAfter_(webAppTodayIso_().todayIso);
  var previewUrl = buildPreviewUrl_(String(isoDate || '').trim() === comingSunday ? '' : isoDate);
  out.previewUrl = previewUrl;
  if (!previewUrl) {
    out.reason = 'NO_URL';
    out.message = '取不到 Web App 的網址，所以沒有寄——寄一封沒有連結的信等於白寄。'
      + '請在 Config 的 ' + CONFIG_KEYS.PREVIEW_WEBAPP_URL + ' 填入部署後的網頁應用程式網址。';
    return out;
  }

  var recipientsResult = buildRecipientList_(
    readSheet_(SHEETS.RECIPIENTS), config.sendGroups, normalizeDate_(isoDate));
  if (recipientsResult.recipients.length === 0) {
    out.reason = 'NO_RECIPIENTS';
    out.message = 'Recipients 內沒有任何屬於 ' + config.sendGroups.join('、')
      + ' 而且有效的收件人，所以沒有寄。';
    return out;
  }

  var template = readSheet_(SHEETS.EMAIL_TEMPLATES).filter(function (t) {
    return t.TEMPLATE_ID === PREVIEW_EMAIL_TEMPLATE_ID_ && t.ACTIVE === true;
  })[0];
  if (!template) {
    out.reason = 'TEMPLATE_NOT_FOUND';
    out.message = 'EmailTemplates 找不到啟用中的範本「' + PREVIEW_EMAIL_TEMPLATE_ID_
      + '」，所以沒有寄。請執行選單「初始化工作表」補回那一行。';
    return out;
  }

  // 職事表未有資料時要加的那一句。
  var pendingNote = '';
  try {
    var model = buildBulletinModel_(isoDate);
    if (model.found !== true && model.specialService !== true) {
      pendingNote = getConfig_(CONFIG_KEYS.BULLETIN_ROSTER_PENDING_NOTE,
        '本期事奉資料尚未確定，稍後另行通知。');
    }
  } catch (modelErr) {
    // 組不出模型不應該令預覽信寄不出——那封信的重點是那條連結。
    pendingNote = '';
  }

  // v3（第 5 項）：一併附上本季內容表的連結。工作表上的舊範本沒有 {{ContentSheetUrl}} 的話，在信末加一段，
  //    不要求幹事先改範本。
  var contentSheet = contentSheetLinkForIsoDate_(isoDate);
  var contentSheetUrl = contentSheet.url;
  // 2026-11-04（Ivan）：稱呼按組別、主旨加版本號。
  var version = noticeVersionVars_(isoDate, null);
  var vars = {
    ChurchName: getConfig_(CONFIG_KEYS.CHURCH_NAME, ''),
    CongregationName: congregationName_(),
    Salutation: emailSalutationForGroups_(config.sendGroups),
    VersionNo: version.VersionNo,
    VersionLabel: version.VersionLabel,
    ServiceDate: isoDate,
    PreviewUrl: previewUrl,
    ContentSheetUrl: contentSheet.text,
    RosterPendingNote: pendingNote
  };
  var bodyTemplate = String(template.BODY || '');
  if (contentSheetUrl && bodyTemplate.indexOf('{{ContentSheetUrl}}') === -1) {
    // 放在預覽連結之後（與現行範本同一個位置）；舊範本連預覽連結都沒有的話才加在信末。以前一律加在「敬上」之後。
    var contentParagraph = '本季內容表（家事報告、代禱事項、崇拜程序等內容在這裏填）：\n\n{{ContentSheetUrl}}';
    bodyTemplate = bodyTemplate.indexOf('{{PreviewUrl}}') !== -1
      ? bodyTemplate.replace('{{PreviewUrl}}', '{{PreviewUrl}}\n\n' + contentParagraph)
      : bodyTemplate + '\n\n' + contentParagraph;
  }
  var subject = renderEmailTemplate_(String(template.SUBJECT || ''), vars, []);
  var plainBody = tidyEmailBlankLines_(renderEmailTemplate_(bodyTemplate, vars, []));

  // 獨立審查 A-11：正式寄出時每寄一封就記一行，寄到一半被中斷，已寄出的仍然有紀錄。
  var sendLog = createSendLogger_(dryRun);
  var failed = [];
  // 2026-11-02：不在 Config EMAIL_ALLOWLIST 的收件人（src/MailGuard.gs）。
  var blocked = 0;
  recipientsResult.recipients.forEach(function (recipient) {
    var status = 'PREVIEW';
    var errorMessage = '';

    if (!dryRun) {
      try {
        var mailOutcome = sendEmailAllowlisted_({ to: recipient.email, subject: subject, body: plainBody }, 'sendPreviewNotice_');
        if (!mailOutcome.sent) {
          status = 'NOT_ALLOWED';
          errorMessage = mailOutcome.message;
          blocked++;
        }
      } catch (mailErr) {
        status = 'FAILED';
        errorMessage = (mailErr && mailErr.message) ? mailErr.message : String(mailErr);
        failed.push(errorMessage);
      }
    }

    sendLog.add({
      TIMESTAMP: new Date(),
      SERVICE_DATE: normalizeDate_(isoDate),
      RECIPIENT_EMAIL: sanitizeCellText_(recipient.email),
      SUBJECT: sanitizeCellText_(subject),
      STATUS: status,
      DRY_RUN: dryRun,
      ROSTER_VERSION_USED: '',
      ERROR: sanitizeCellText_(errorMessage),
      BODY_PREVIEW: buildSendLogBodyPreview_(plainBody)
    });
  });

  sendLog.finish();

  // v3 重測（獨立審查）：全部寄不出（額度用完、地址錯）就不可以講成功——觸發器靠 `sent:false` 才會記 ErrorLog。
  var total = recipientsResult.recipients.length;
  if (!dryRun && failed.length === total) {
    out.reason = 'SEND_FAILED';
    out.message = '草稿預覽信全部 ' + total + ' 個收件人都寄不出（第一個錯誤：' + failed[0] + '），詳情見 SendLog。';
    return out;
  }
  // 2026-11-02：一封都沒有寄（其餘全部不在寄送名單）＝不算寄出。
  if (!dryRun && failed.length + blocked === total) {
    out.reason = 'NOT_ALLOWED';
    out.message = '草稿預覽信沒有寄出：' + emailAllowlistResultNote_(blocked)
      + (failed.length > 0 ? '另有 ' + failed.length + ' 個寄不出，詳情見 SendLog。' : '');
    return out;
  }
  // 2026-11-04（獨立審查）：草稿版本號只在真的寄出至少一封之後才加一（試行、全部寄不出都不加）。
  if (!dryRun && total - failed.length - blocked > 0) commitNoticeDraftSeq_(isoDate, version.draftSeq);
  out.sent = true;
  out.reason = 'OK';
  out.recipientCount = total - failed.length - blocked;
  out.message = (dryRun ? '（試行）' : '') + '草稿預覽連結已寄給 ' + (total - failed.length - blocked) + ' 個收件人。'
    + (failed.length > 0 ? '⚠️ 另有 ' + failed.length + ' 個寄不出，詳情見 SendLog。' : '')
    + emailAllowlistResultNote_(blocked);
  return out;
}

/**
 * 用途：v3 重測（2026-10-27）：選單「試寄星期一草稿預覽信（依 DRY_RUN 設定）」。問一個主日日期，經星期一觸發器
 *   用的同一條 `sendPreviewNotice_()` 寄出草稿預覽信（預覽連結＋本季內容表連結），不必等到星期一，亦可以試測試季度
 *   （例如 2028T3）。預設日期是填寫介面「今日」（`webAppTodayIso_()`，即模擬今日填了就用它）之後的第一個主日。
 *   `DRY_RUN` 是 TRUE 時只寫 SendLog，不會真的寄出。
 * Args: （無）
 * Returns:
 *   {void}
 */
function menuTestSendPreviewNotice_() {
  var ui = SpreadsheetApp.getUi();
  try {
    var defaultIso = nextSundayOnOrAfter_(webAppTodayIso_().todayIso) || '';
    var resp = ui.prompt(
      '試寄星期一草稿預覽信（依 DRY_RUN 設定）',
      '請輸入主日日期，格式 yyyy-MM-dd' + (defaultIso ? '（留空就用 ' + defaultIso + '）' : '') + '：',
      ui.ButtonSet.OK_CANCEL
    );
    if (resp.getSelectedButton() !== ui.Button.OK) return;
    var isoDate = resp.getResponseText().trim() || defaultIso;
    if (!isIsoDateShape_(isoDate) || isoDateToTime_(isoDate) === null) {
      ui.alert('日期格式不對：「' + isoDate + '」。請用 yyyy-MM-dd，例如 2028-07-09。');
      return;
    }
    if (!isIsoDateSunday_(isoDate)) {
      ui.alert('「' + isoDate + '」不是星期日，沒有寄。請輸入主日的日期。');
      return;
    }
    if (!isDryRun_()) {
      var confirm = ui.alert('真的寄出',
        'Config 的 DRY_RUN 是 FALSE：會真的把 ' + isoDate + ' 的草稿預覽信寄給 Recipients 內的收件人。確定嗎？',
        ui.ButtonSet.YES_NO);
      if (confirm !== ui.Button.YES) return;
    }
    var out = sendPreviewNotice_(isoDate);
    ui.alert(
      '試寄草稿預覽信',
      [
        '主日日期：' + isoDate,
        out.sent ? out.message : ('沒有寄：' + out.message),
        '是否試行（DRY_RUN）：' + (out.dryRun ? '是（沒有真的寄出任何郵件）' : '否'),
        '',
        '詳情見 SendLog 工作表（狀態 PREVIEW，「內文摘要」一欄是信的內容）。'
      ].join('\n'),
      ui.ButtonSet.OK
    );
  } catch (err) {
    logMenuError_('menuTestSendPreviewNotice_', err);
    ui.alert('試寄失敗', enrichAuthError_(err), ui.ButtonSet.OK);
  }
}

/** 草稿預覽信用哪一個 `EmailTemplates` 範本。 */
var PREVIEW_EMAIL_TEMPLATE_ID_ = 'PREVIEW_NOTICE';
