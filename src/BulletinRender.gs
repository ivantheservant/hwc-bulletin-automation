/**
 * BulletinRender.gs
 *
 * 把 `buildBulletinModel_()` 的週報資料模型，轉成 Word 範本要用的
 * **佔位符表**（單值 ＋ 清單），再串起 `src/DocxTemplate.gs`（純 XML）
 * 與 `src/DocxIo.gs`（Drive IO），產生 `.docx`。
 *
 * 三層分工：
 *   - `buildRenderContext_(model)`　**純函式**，資料模型 → 佔位符表。
 *     不碰任何 Google 服務，方便在 Node 直接測試。
 *   - `generateBulletinDocx_(isoDate)`　真正入口，讀 Config、讀模型、
 *     呼叫 IO 層產生 blob。
 *   - `menuGenerateBulletinDocx_()` 等　選單處理函式。
 *
 * ⚠️ 完整的佔位符清單（含來源欄位與範例值）見
 * docs/佔位符對照表.md；那份文件是寫給**不懂程式的人照住在 Word 加
 * 佔位符**用的，改動本檔案的佔位符名稱時一定要同步更新它。
 */

'use strict';

/**
 * 用途：`PROGRAM` 清單中代表「這是全寬列」的欄位名稱。
 *
 *   ⚠️ 崇拜程序表的一般列與全寬列在原表中是**交錯**出現的（「祈禱會」
 *   排在「家事報告」之後），所以一定要用「一個清單 ＋ 一個旗標」，
 *   不可以拆成兩個清單各自展開——詳見
 *   `src/DocxTemplate.gs` 的 `expandInterleavedRows_()`。
 * Args: （無）
 * Returns:
 *   {string}
 */
function programFullWidthFlagKey_() {
  return 'IS_FULL_WIDTH';
}

/**
 * 用途：`renderDocumentXml_()` 的 `interleavedLists` 參數——列出哪些清單
 *   要走交錯展開。寫成函式而不是頂層常數，是為了不依賴 `.gs` 載入次序
 *   （見 docs/已知bug類型.md 事故一）。
 * Args: （無）
 * Returns:
 *   {Object<string,string>} 清單名稱 → 全寬旗標欄位名。
 */
function interleavedListsConfig_() {
  var config = {};
  config.PROGRAM = programFullWidthFlagKey_();
  return config;
}

/**
 * 用途：把任意值轉成佔位符要用的字串——`null`／`undefined` 一律空字串。
 * Args:
 *   value {*}
 * Returns:
 *   {string}
 */
function renderValueText_(value) {
  return String(value === null || value === undefined ? '' : value);
}

/**
 * 用途：把數字補成至少 `digits` 位，前面補 `0`（例如 `padDutyNumber_(3, 2)`
 *   → `'03'`）。
 * Args:
 *   n {number} 1 起算的序號。
 *   digits {number} 最少位數。
 * Returns:
 *   {string}
 */
function padDutyNumber_(n, digits) {
  var s = String(n);
  while (s.length < digits) s = '0' + s;
  return s;
}

/**
 * 用途：組出「編號事奉佔位符」——`DUTY_01`..`DUTY_NN`／
 *   `NEXT_DUTY_01`..`NEXT_DUTY_NN`（prompt9 §1.2）。範本用的是固定位置的
 *   事奉框（不是像 `{{#EACH:DUTY}}` 那樣的重複列），所以每個崗位要有
 *   自己獨立的佔位符名稱。
 *
 *   ⚠️ **超出實際事奉行數的編號一律輸出空字串**，絕對不可以在成品 Word
 *   留下 `{{DUTY_11}}` 這種原樣未替換的文字——`replaceSimplePlaceholders_()`
 *   對「有提供這個鍵、值是空字串」與「完全沒有提供這個鍵」的處理不同
 *   （後者會依 `TEMPLATE_MISSING_VALUE_MODE` 決定要不要保留原樣），所以
 *   這裡一定要**把 1 到 max 每一個編號都當成鍵寫進 `values`**，即使值是
 *   空字串。
 * Args:
 *   prefix {string} `'DUTY_'` 或 `'NEXT_DUTY_'`。
 *   rows {Object[]} `dutyBoxPage1`／`nextWeekDuty`，每筆 `{label, text}`
 *     （已經套用尊稱與合併規則）。
 *   max {number} 上限（Config `DUTY_PLACEHOLDER_MAX`）。
 * Returns:
 *   {Object<string,string>} 佔位符名稱 → `'崗位名稱：姓名'` 整串，或空字串。
 */
function buildNumberedDutyValues_(prefix, rows, max) {
  var list = rows || [];
  var limit = Math.max(0, Number(max) || 0);
  var digits = Math.max(2, String(limit).length);
  var out = {};

  for (var i = 1; i <= limit; i++) {
    var key = prefix + padDutyNumber_(i, digits);
    var row = list[i - 1];
    out[key] = row ? (renderValueText_(row.label) + '：' + renderValueText_(row.text)) : '';
  }
  return out;
}

/**
 * `{{FLOWER_LINE}}` 沒有另外設定時的字眼（與 Config `FLOWER_THIS_WEEK_LABEL`／`FLOWER_NEXT_WEEK_LABEL`／
 * `FLOWER_LINE_SEPARATOR` 的預設值相同；純函式層不讀 Config，真正入口會把 Config 的值傳進 opts）。
 */
var FLOWER_LINE_DEFAULTS_ = Object.freeze({ thisWeekLabel: '本週主日獻花：', nextWeekLabel: '下週主日獻花：', separator: '  ' });

/**
 * 用途：2026-10-30：組出獻花那一行（`{{FLOWER_LINE}}`）。沒有名字的那一半連字眼一起不印；
 *   兩邊都沒有就回空字串（範本用 `{{#IFP:FLOWER_LINE}}` 整行不印）。純函式。
 *   以前範本寫死「本週主日獻花：{{FLOWER_THIS_WEEK}}  下週主日獻花：{{FLOWER_NEXT_WEEK}}」，下週沒有
 *   獻花仍然印「下週主日獻花：」。
 * Args:
 *   flowers {{thisWeek:string, nextWeek:string}} `model.flowers`。
 *   labels {{thisWeekLabel:string=, nextWeekLabel:string=, separator:string=}=} Config 的字眼；省略用預設。
 * Returns:
 *   {string}
 * Raises:
 *   （無）
 */
function buildFlowerLine_(flowers, labels) {
  var f = flowers || {};
  var l = Object.assign({}, FLOWER_LINE_DEFAULTS_, labels || {});
  var parts = [];
  var thisWeek = renderValueText_(f.thisWeek).trim();
  var nextWeek = renderValueText_(f.nextWeek).trim();
  if (thisWeek) parts.push(String(l.thisWeekLabel) + thisWeek);
  if (nextWeek) parts.push(String(l.nextWeekLabel) + nextWeek);
  return parts.join(String(l.separator));
}

/** `{{FINANCE_TITLE}}` 沒有另外設定 `financeTitlePattern` 時的預設樣式。 */
var FINANCE_TITLE_PATTERN_DEFAULT_ = '聖道堂綜合收支財務報告-{{YEAR}}年 {{MONTH}}月份';

/**
 * 用途：算出「這個主日的財務報告要顯示的月份」——固定是**上一個月**
 *   （財務報告照慣例滯後一個月結算），並處理年份跨年（1 月的上一個月
 *   是去年 12 月）。純函式。
 * Args:
 *   isoDate {string} 主日日期，yyyy-MM-dd。
 * Returns:
 *   {?{year:number, month:number}} `month` 不補零（`1` 不是 `'01'`）；
 *     `isoDate` 格式不對時回 `null`。
 */
function financeReportPreviousMonth_(isoDate) {
  var m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(isoDate || ''));
  if (!m) return null;

  var year = Number(m[1]);
  var month = Number(m[2]) - 1;
  if (month < 1) {
    month = 12;
    year -= 1;
  }
  return { year: year, month: month };
}

/** `{{FINANCE_PERIOD_LABEL}}` 沒有另外設定樣式時的預設值（財政表首欄期別標籤）。 */
var FINANCE_PERIOD_LABEL_PATTERN_DEFAULT_ = '{{MONTH}}月份';

/**
 * 用途：把一個「財務報告樣式字串」內的 `{{YEAR}}`／`{{MONTH}}` 換成
 *   `financeReportPreviousMonth_()` 算出來的年份與月份。純函式。
 *
 *   ⚠️ **`{{FINANCE_TITLE}}` 與 `{{FINANCE_PERIOD_LABEL}}` 一律經過這一個
 *   函式**，所以兩者的月份永遠一致。兩邊各自算一次月份就是同一個狀態有
 *   兩個真相來源（docs/已知bug類型.md 第 3 類）——那樣的話標題印「10月份」
 *   而首欄印「11月份」這種錯，要到印出來才會發現。
 * Args:
 *   pattern {string} 原始樣式字串（例如
 *     `'聖道堂綜合收支財務報告-{{YEAR}}年 {{MONTH}}月份'` 或 `'{{MONTH}}月份'`）。
 *   isoDate {string} 主日日期，yyyy-MM-dd，用來算「上一個月」。
 * Returns:
 *   {string} `isoDate` 格式不對（例如空模型）時回空字串。
 */
function applyFinanceMonthPattern_(pattern, isoDate) {
  var prev = financeReportPreviousMonth_(isoDate);
  if (!prev) return '';
  return String(pattern || '')
    .split('{{YEAR}}').join(String(prev.year))
    .split('{{MONTH}}').join(String(prev.month));
}

/**
 * 用途：組出 `{{FINANCE_TITLE}}` 佔位符的值。純函式。
 * Args:
 *   pattern {string} Config `FINANCE_TITLE_PATTERN` 的原始樣式字串。
 *   isoDate {string} 主日日期，yyyy-MM-dd，用來算「上一個月」。
 * Returns:
 *   {string} `isoDate` 格式不對（例如空模型）時回空字串。
 */
function buildFinanceTitle_(pattern, isoDate) {
  return applyFinanceMonthPattern_(pattern, isoDate);
}

/**
 * 用途：組出 `{{FINANCE_PERIOD_LABEL}}` 佔位符的值——財政表首欄的期別
 *   標籤（原本在範本內硬寫「11月份」，即是不論哪一期都印同一個月）。
 *   純函式。
 * Args:
 *   pattern {string} Config `FINANCE_PERIOD_LABEL_PATTERN` 的原始樣式字串。
 *   isoDate {string} 主日日期，yyyy-MM-dd，用來算「上一個月」。
 * Returns:
 *   {string} `isoDate` 格式不對（例如空模型）時回空字串。
 */
function buildFinancePeriodLabel_(pattern, isoDate) {
  return applyFinanceMonthPattern_(pattern, isoDate);
}

/**
 * 用途：2026-10-31：由報告標題讀出報告月份（例如「聖道堂綜合收支財務報告-2026 年 08 月份」→ 2026 年 8 月）。純函式。
 *   實際週報的財政報告不一定是上一個月：2026-08-02 印六月份、2026-10-04 印八月份。幹事在內容表填了報告標題，
 *   表頭的月份就要跟標題，否則標題寫「08 月份」而表頭印「9月份」。
 * Args:
 *   title {*} 報告標題。
 * Returns:
 *   {?{year:number, month:number}} 標題沒有「yyyy 年 m 月」就回 `null`。
 * Raises:
 *   （無）
 */
function financeMonthFromTitle_(title) {
  var m = /(\d{4})\s*年\s*(\d{1,2})\s*月/.exec(String(title === null || title === undefined ? '' : title));
  if (!m) return null;
  var month = Number(m[2]);
  if (!(month >= 1 && month <= 12)) return null;
  return { year: Number(m[1]), month: month };
}

/**
 * 用途：2026-10-31：期別標籤（`{{FINANCE_PERIOD_LABEL}}`、綜合收支表頭的 `{{PERIOD}}`）。標題有年月就跟標題，
 *   否則照舊用上一個月（`buildFinancePeriodLabel_()`）。純函式。
 * Args:
 *   pattern {string} Config `FINANCE_PERIOD_LABEL_PATTERN`。
 *   isoDate {string} 主日日期（特別崇拜＝上一個主日），yyyy-MM-dd。
 *   reportTitle {*} 綜合收支報告的標題（沒有就空白）。
 * Returns:
 *   {string}
 * Raises:
 *   （無）
 */
function buildFinancePeriodLabelForReport_(pattern, isoDate, reportTitle) {
  var fromTitle = financeMonthFromTitle_(reportTitle);
  if (!fromTitle) return buildFinancePeriodLabel_(pattern, isoDate);
  return String(pattern || '')
    .split('{{YEAR}}').join(String(fromTitle.year))
    .split('{{MONTH}}').join(String(fromTitle.month));
}

/**
 * 用途：把資料模型轉成 Word 範本要用的佔位符表。**純函式**。
 *
 *   完整的佔位符清單見 docs/佔位符對照表.md。這裡刻意把全部鍵都**明確
 *   列出來**（而不是用迴圈由 `BulletinWeeks` 機器鍵自動生成），原因有二：
 *     1. 範本用到的名稱是對外承諾，不可以因為工作表加了一欄就靜靜多出
 *        一個佔位符、或者改欄名就靜靜消失。
 *     2. 「系統提供哪些佔位符」要能被
 *        `inspectTemplatePlaceholders_()` 拿來跟範本實際用到的對帳。
 * Args:
 *   model {Object} `buildBulletinModel_()` 的輸出。
 *   options {{churchName:string=, generatedAt:string=,
 *            cantoneseSubColumnLabel:string=, attendanceCombinedLabel:string=}=} 選填。
 *     `attendanceCombinedLabel`（2026-11-02）只在資料模型沒有 `attendance.combinedLabel` 時用（手砌的模型）；
 *     真正入口的模型已經由 Config `ATTENDANCE_COMBINED_COLUMN_LABEL` 帶入。
 *     資料模型本身沒有這幾樣東西（它們來自 Config 或產生當下的時間），
 *     所以由呼叫方傳進來，純函式層不自己讀 Config。
 * Returns:
 *   {{values:Object<string,string>, lists:Object<string,Object[]>}}
 */
function buildRenderContext_(model, options) {
  var m = model || {};
  var opts = options || {};
  var header = m.header || {};
  var attendance = m.attendance || { columns: [], rows: [] };
  var flowers = m.flowers || {};
  var prayerBlock = m.prayerBlock || { heading: '', items: [] };
  var week = m.weekFields || {};

  var values = {};

  // ---- 封面與標題 ----
  values.SERVICE_DATE_COVER = renderValueText_(header.coverDate);
  values.SERVICE_DATE = renderValueText_(m.isoDate);
  values.PAGE_TITLE = renderValueText_(header.pageTitle);
  values.SPECIAL_TYPE = renderValueText_(m.special && m.special.title);

  // ---- 崇拜程序（非表格部分）----
  values.PRELUDE = renderValueText_(week.PRELUDE);
  values.CALL_TEXT = renderValueText_(week.CALL_TEXT);
  values.CALL_REF = renderValueText_(week.CALL_REF);
  values.CALL_COMBINED = buildCallCombined_(week.CALL_TEXT, week.CALL_REF, opts.callFormat);
  values.RECITATION = renderValueText_(m.recitation);
  values.HYMN_PRAISE = renderValueText_(week.HYMN_PRAISE);
  values.CHOIR_LABEL = renderValueText_(week.CHOIR_LABEL);
  values.CHOIR_TITLE = renderValueText_(week.CHOIR_TITLE);
  values.SCRIPTURE_REF = renderValueText_(week.SCRIPTURE_REF);
  values.SERMON_TITLE = renderValueText_(week.SERMON_TITLE);
  values.RESPONSE_HYMN = renderValueText_(week.RESPONSE_HYMN);

  // ---- 人數表 ----
  values.ATTENDANCE_HEADING = renderValueText_(header.attendanceHeading);
  values.ATTENDANCE_DATE = renderValueText_(header.attendanceDate);
  attendanceValueKeys_().forEach(function (key) {
    values[key] = renderValueText_(week[key]);
  });
  values.CANTONESE_SUBCOLUMN_LABEL = renderValueText_(opts.cantoneseSubColumnLabel);
  // 2026-11-02（Ivan）：合堂主日之後那一期只印一欄「合堂」（三格）。範本兩張人數表：十二格那一張每一列
  //    {{#IF:ATTENDANCE_NORMAL_SHOW}}、一欄那一張每一列 {{#IF:ATTENDANCE_COMBINED_SHOW}}；不印的那一張一列都不剩，
  //    整張拿走（removeRowlessTables_()）。判斷只有 hasCombinedAttendance_() 一處（資料模型的人數表亦用它）。
  combinedAttendanceValueKeys_().forEach(function (key) {
    values[key] = renderValueText_(week[key]);
  });
  var combinedAttendance = hasCombinedAttendance_(week);
  values.ATTENDANCE_COMBINED_SHOW = combinedAttendance ? '有' : '';
  values.ATTENDANCE_NORMAL_SHOW = combinedAttendance ? '' : '有';
  values.ATTENDANCE_COMBINED_LABEL = renderValueText_(attendance.combinedLabel
    || pickWithDefault_(opts.attendanceCombinedLabel, ATTENDANCE_COMBINED_LABEL_DEFAULT_));

  // ---- 事奉與獻花 ----
  values.NEXT_WEEK_HEADING = renderValueText_(header.nextWeekHeading);
  values.NEXT_WEEK_DATE = renderValueText_(header.nextWeekDate);
  values.FLOWER_THIS_WEEK = renderValueText_(flowers.thisWeek);
  values.FLOWER_NEXT_WEEK = renderValueText_(flowers.nextWeek);
  // 2026-10-30：一整行（沒有名字的那一半不印；兩邊都沒有就整行不印，範本用 {{#IFP:FLOWER_LINE}}）。
  values.FLOWER_LINE = buildFlowerLine_(flowers, opts.flowerLine);
  // 2026-11-02（舊週報核對：08-30 合堂沒有團契，印了只有表頭的空表）：這一期有團契聚會才有字。
  //    範本的「本週團契聚會內容：」段落用 {{#IFP:FELLOWSHIP_SHOW}}、表頭列用 {{#IF:FELLOWSHIP_SHOW}}，
  //    沒有團契時兩者都拿走，表格沒有任何一行就整個拿走（removeRowlessTables_()）。
  values.FELLOWSHIP_SHOW = (m.fellowships && m.fellowships.length > 0) ? '有' : '';

  // ---- 其他 ----
  values.PRAYER_BLOCK_HEADING = renderValueText_(prayerBlock.heading);
  values.WEEKLY_BIBLE_READING = renderValueText_(week.WEEKLY_BIBLE_READING);
  values.CHURCH_NAME = renderValueText_(opts.churchName);
  values.ROSTER_VERSION = renderValueText_(m.rosterVersionUsed);
  values.GENERATED_AT = renderValueText_(opts.generatedAt);

  // ---- 財務報告（prompt9 §1.6 補漏）----
  // ⚠️ financeTitlePattern 沒提供時用跟 Config FINANCE_TITLE_PATTERN 一致
  // 的預設值——理由同上面 dutyPlaceholderMax：純函式層不讀 Config，真正
  // 入口（generateBulletinDocx_()）會把 Config 的實際值傳進 opts。
  var financeTitlePattern = opts.financeTitlePattern === undefined
    ? FINANCE_TITLE_PATTERN_DEFAULT_
    : opts.financeTitlePattern;
  // 2026-10-30（Ivan：財政報告全部修正）：兩款報告各自一組佔位符（src/FinanceReports.gs，資料模型已經分好）。
  //    `FINANCE_MAIN_TITLE`／`FINANCE_SPECIAL_TITLE` 只在那一款有資料時才有字，範本用 {{#IF:}}／{{#IFP:}}
  //    令沒有資料的那一款整段不印（表格沒有任何一行就整個拿走，見 removeRowlessTables_()）。
  var financeReports = m.financeReports || {};
  var mainReport = financeReports.main || null;
  var specialReport = financeReports.special || null;
  var financeLabels = financeReports.columnLabels || { main: [], special: [] };
  values.FINANCE_MAIN_TITLE = renderValueText_(mainReport ? mainReport.title : '');
  values.FINANCE_MAIN_NOTE = renderValueText_(mainReport ? mainReport.note : '');
  values.FINANCE_MAIN_BALANCE = renderValueText_(mainReport ? mainReport.balance : '');
  values.FINANCE_SPECIAL_TITLE = renderValueText_(specialReport ? specialReport.title : '');
  values.FINANCE_SPECIAL_NOTE = renderValueText_(specialReport ? specialReport.note : '');
  values.FINANCE_SPECIAL_BALANCE = renderValueText_(specialReport ? specialReport.balance : '');
  [0, 1, 2, 3].forEach(function (i) {
    values['FINANCE_MAIN_HEAD' + (i + 1)] = renderValueText_((financeLabels.main || [])[i]);
  });
  [0, 1].forEach(function (i) {
    values['FINANCE_SPECIAL_HEAD' + (i + 1)] = renderValueText_((financeLabels.special || [])[i]);
  });
  // 舊範本（2026-10-30 之前）只有一個財政表：標題用這一期的報告標題（綜合收支優先），沒有報告就照樣式；
  //    附註、結餘用綜合收支那一份（以前讀 BulletinWeeks.FINANCE_NOTE／FINANCE_BALANCE，介面與內容表都填不到）。
  values.FINANCE_TITLE = mainReport ? renderValueText_(mainReport.title)
    : (specialReport ? renderValueText_(specialReport.title) : buildFinanceTitle_(financeTitlePattern, financeReports.isoDate || m.isoDate));
  values.FINANCE_NOTE = renderValueText_(mainReport ? mainReport.note : (specialReport ? specialReport.note : ''));
  values.FINANCE_BALANCE = renderValueText_(mainReport ? mainReport.balance : '');

  // 財政表首欄的期別標籤。**與 FINANCE_TITLE 共用同一個月份來源**
  // （applyFinanceMonthPattern_ → financeReportPreviousMonth_），兩者
  // 不可能算出不同的月份。
  var financePeriodPattern = opts.financePeriodLabelPattern === undefined
    ? FINANCE_PERIOD_LABEL_PATTERN_DEFAULT_
    : opts.financePeriodLabelPattern;
  // 特別崇拜印的是上一個主日的財政行：月份跟那一個主日（financeReports.isoDate），與兩款報告的標題同一個來源。
  // 2026-10-31：月份跟綜合收支報告的標題（與表頭 {{PERIOD}} 同一個來源，見 buildFinancePeriodLabelForReport_()）。
  values.FINANCE_PERIOD_LABEL = buildFinancePeriodLabelForReport_(financePeriodPattern, financeReports.isoDate || m.isoDate,
    mainReport ? mainReport.title : '');

  // ---- 浸禮合堂副框六欄 ----
  // 顯示文字（單人欄位的尊稱）已經由 buildBaptismBoxFields_() 在資料模型
  // 層算好（那一層才讀得到 PersonDisplay），這裡只負責搬進佔位符表。
  // ⚠️ 六個鍵一定要齊全（沒有值的是空字串）：副框的留空規則靠
  // `isTruthyForTemplate_()` 判斷，缺鍵與空字串的處理完全不同。
  var baptism = m.baptism || {};
  baptismBoxFieldKeys_().forEach(function (key) {
    values[key] = renderValueText_(baptism[key]);
  });

  // ---- 編號事奉佔位符（prompt9 §1.2）----
  // ⚠️ 沒有提供 dutyPlaceholderMax 時用 20（跟 Config DUTY_PLACEHOLDER_MAX
  // 的預設值一致）——這裡刻意用寫死的預設值而不是讀 Config，因為本函式
  // 是純函式層，不可以碰 Apps Script 服務；真正入口
  // （generateBulletinDocx_()）會把 Config 的實際值傳進 opts。
  var dutyMax = opts.dutyPlaceholderMax === undefined ? 20 : Number(opts.dutyPlaceholderMax);
  Object.assign(values, buildNumberedDutyValues_('DUTY_', dutyRowsForPrint_(m.dutyBoxPage1, m.dutyPrintEmptyRows === true), dutyMax));
  Object.assign(values, buildNumberedDutyValues_('NEXT_DUTY_', dutyRowsForPrint_(m.nextWeekDuty, m.dutyPrintEmptyRows === true), dutyMax));

  return { values: values, lists: buildRenderLists_(m) };
}

/**
 * 用途：人數表 12 個人數欄的機器鍵，依英語堂／粵語堂主堂／粵語堂北岸／
 *   華語堂 × 崇拜／祈禱會／兒童 排列。寫成函式延遲求值（載入次序）。
 * Args: （無）
 * Returns:
 *   {string[]}
 */
function attendanceValueKeys_() {
  return [
    'ATT_ENG_WORSHIP', 'ATT_CANE_WORSHIP', 'ATT_CANN_WORSHIP', 'ATT_MAN_WORSHIP',
    'ATT_ENG_PRAYER', 'ATT_CANE_PRAYER', 'ATT_CANN_PRAYER', 'ATT_MAN_PRAYER',
    'ATT_ENG_CHILD', 'ATT_CANE_CHILD', 'ATT_CANN_CHILD', 'ATT_MAN_CHILD'
  ];
}

/**
 * 用途：把宣召經文與出處合成一句（`CALL_COMBINED` 佔位符）。純函式。
 *
 *   三種情況：
 *     - 兩者皆有 → 依 `format` 組合，預設 `經文（出處）`
 *     - 只有其中一個 → 直接用那一個，**不會留下孤零零的括號**
 *     - 兩者皆空 → 空字串
 * Args:
 *   callText {*} 宣召經文。
 *   callRef {*} 宣召出處。
 *   format {string=} 組合樣式，用 `{{CALL_TEXT}}` 與 `{{CALL_REF}}` 兩個
 *     佔位符（亦接受 Config 種子值的 `{{text}}`／`{{ref}}`）；省略時用 `'{{CALL_TEXT}}（{{CALL_REF}}）'`。
 * Returns:
 *   {string}
 */
function buildCallCombined_(callText, callRef, format) {
  var text = renderValueText_(callText).trim();
  var ref = renderValueText_(callRef).trim();

  if (!text && !ref) return '';
  if (text && !ref) return text;
  if (!text && ref) return ref;

  // 獨立審查 A-03：與程序表共用同一支，{{CALL_TEXT}}／{{CALL_REF}} 與 Config 種子值的 {{text}}／{{ref}} 都認。
  return fillCallToWorshipPattern_(format || '{{CALL_TEXT}}（{{CALL_REF}}）', text, ref);
}

/**
 * 用途：把資料模型的各個清單轉成範本要用的清單佔位符資料。純函式。
 *
 *   欄位名稱一律大寫、只含 `A-Z0-9_`，跟單值佔位符同一套規約。
 * Args:
 *   model {Object} `buildBulletinModel_()` 的輸出。
 * Returns:
 *   {Object<string,Object[]>} 清單名稱 → 資料列陣列。
 */
function buildRenderLists_(model) {
  var m = model || {};
  var flagKey = programFullWidthFlagKey_();

  var program = (m.program || []).map(function (row) {
    // 2026-10-28（四份樣本週報對照）：Word 範本的全寬列只有 {{PROGRAM_FW.CONTENT}} 一格，以前全寬列
    //   （祈禱會、拍照）的內容是空白，印出來是一條空行；印刷版那一行印的是項目名稱。全寬列的 CONTENT
    //   改為「項目名稱」（有內容就接「　內容」），與電郵內文的程序表同一個寫法（src/BulletinEmail.gs）。
    var content = renderValueText_(row.content);
    if (row.fullWidth) {
      var itemName = renderValueText_(row.itemName);
      content = [itemName, content].filter(function (s) { return String(s || '') !== ''; }).join('　');
    }
    var item = {
      ITEM: renderValueText_(row.itemName),
      CONTENT: content,
      POSTURE: renderValueText_(row.posture)
    };
    item[flagKey] = Boolean(row.fullWidth);
    return item;
  });

  // 2026-10-27：沒有名字的崗位行印不印（Config DUTY_PRINT_EMPTY_ROWS），見 dutyRowsForPrint_()。
  var duty = dutyRowsForPrint_(m.dutyBoxPage1, m.dutyPrintEmptyRows === true).map(function (row) {
    return { LABEL: renderValueText_(row.label), NAMES: renderValueText_(row.text) };
  });

  var nextDuty = dutyRowsForPrint_(m.nextWeekDuty, m.dutyPrintEmptyRows === true).map(function (row) {
    return { LABEL: renderValueText_(row.label), NAMES: renderValueText_(row.text) };
  });

  var announcement = (m.announcements || []).map(function (row, i) {
    return { NO: String(i + 1), TEXT: renderValueText_(row.text) };
  });

  var prayer = ((m.prayerBlock && m.prayerBlock.items) || []).map(function (row, i) {
    return { NO: String(i + 1), TEXT: renderValueText_(row.text) };
  });

  var fellowship = (m.fellowships || []).map(function (row) {
    return {
      NAME: renderValueText_(row.fellowshipName),
      DATE: renderValueText_(row.meetingDate),
      TIME: renderValueText_(row.meetingTime),
      CONTENT: renderValueText_(row.content)
    };
  });

  var finance = (m.finance || []).map(function (row) {
    return {
      LABEL: renderValueText_(row.rowLabel),
      COL1: renderValueText_(row.specialOverseas),
      COL2: renderValueText_(row.hardship),
      COL3: renderValueText_(row.col3),
      COL4: renderValueText_(row.col4)
    };
  });

  var reports = m.financeReports || {};
  function reportRows(report, withFour) {
    return ((report && report.rows) || []).map(function (row) {
      var out = { LABEL: renderValueText_(row.label), COL1: renderValueText_(row.col1), COL2: renderValueText_(row.col2) };
      if (withFour) {
        out.COL3 = renderValueText_(row.col3);
        out.COL4 = renderValueText_(row.col4);
      }
      return out;
    });
  }

  return {
    PROGRAM: program,
    DUTY: duty,
    NEXT_DUTY: nextDuty,
    ANNOUNCEMENT: announcement,
    PRAYER: prayer,
    FELLOWSHIP: fellowship,
    FINANCE: finance,
    // 2026-10-30：兩款財政報告各自一張表。
    FINANCE_MAIN: reportRows(reports.main, true),
    FINANCE_SPECIAL: reportRows(reports.special, false)
  };
}

/**
 * 用途：列出系統提供的**全部**單值佔位符名稱，供
 *   `inspectTemplatePlaceholders_()` 跟範本實際用到的對帳。
 *
 *   做法是用一個空白模型跑一次 `buildRenderContext_()`，直接讀它的鍵——
 *   這樣「系統提供哪些佔位符」永遠只有**一個真相**（`buildRenderContext_()`
 *   本身），不會出現「對照清單忘記更新」這種必然會發生的落差。
 *   ⚠️ 名單一律照支援的全部佔位符，**不看今次資料**：事奉項目較少的主日，`DUTY_10` 照樣是認得的鍵。
 * Args:
 *   dutyPlaceholderMax {number=} 編號事奉佔位符的上限（Config `DUTY_PLACEHOLDER_MAX`）；省略用預設值。
 * Returns:
 *   {string[]} 依字母序排序。
 */
function supportedValuePlaceholderNames_(dutyPlaceholderMax) {
  var context = buildRenderContext_({}, dutyPlaceholderMax === undefined ? {} : { dutyPlaceholderMax: dutyPlaceholderMax });
  return Object.keys(context.values).sort();
}

/**
 * 用途：列出系統提供的全部清單佔位符與它們的欄位，供對帳用。
 * Args: （無）
 * Returns:
 *   {{list:string, fields:string[]}[]} 依清單名稱字母序排序。
 */
function supportedListPlaceholders_() {
  var flagKey = programFullWidthFlagKey_();
  var fieldsByList = {
    PROGRAM: ['ITEM', 'CONTENT', 'POSTURE'],
    DUTY: ['LABEL', 'NAMES'],
    NEXT_DUTY: ['LABEL', 'NAMES'],
    ANNOUNCEMENT: ['NO', 'TEXT'],
    PRAYER: ['NO', 'TEXT'],
    FELLOWSHIP: ['NAME', 'DATE', 'TIME', 'CONTENT'],
    FINANCE: ['LABEL', 'COL1', 'COL2', 'COL3', 'COL4'],
    FINANCE_MAIN: ['LABEL', 'COL1', 'COL2', 'COL3', 'COL4'],
    FINANCE_SPECIAL: ['LABEL', 'COL1', 'COL2']
  };
  // 旗標欄位不是給範本用的（它只決定選哪一個列範本），所以不列出來。
  void flagKey;

  return Object.keys(fieldsByList).sort().map(function (list) {
    return { list: list, fields: fieldsByList[list] };
  });
}

/**
 * 用途：找出範本裏系統**不認得**的條件標記、清單名稱和清單欄位（獨立審查 A-09）。純函式。
 *
 *   這幾種打錯了不會報錯：`{{#IF:CHOIR_TITEL}}` 那一列每週靜靜消失，`{{ANNOUNCEMENT.TXT}}` 每週印空白。
 *   單值佔位符打錯另有 `PLACEHOLDER_VALUE_MISSING`，不在這裏重複。
 * Args:
 *   preparedXml {string} `prepareXmlForPlaceholders_()` 之後的 document.xml。
 *   supportedValues {string[]} `supportedValuePlaceholderNames_()`。
 *   supportedLists {{list:string, fields:string[]}[]} `supportedListPlaceholders_()`。
 * Returns:
 *   {{type:string, name:string, raw:string}[]} `findPlaceholders_()` 之中不認得的那幾項。
 */
function findUnknownTemplateKeys_(preparedXml, supportedValues, supportedLists) {
  var has = function (map, key) { return Object.prototype.hasOwnProperty.call(map, key); };
  var values = {};
  supportedValues.forEach(function (name) { values[name] = true; });
  var fields = {};
  supportedLists.forEach(function (l) { fields[l.list] = l.fields; });
  var interleaved = interleavedListsConfig_();

  // `PROGRAM_FW` 是 `PROGRAM` 的全寬列寫法；只有交錯清單有 `_FW`。
  var listOf = function (name) {
    if (has(fields, name)) return name;
    var base = name.replace(/_FW$/, '');
    return base !== name && has(interleaved, base) && has(fields, base) ? base : null;
  };

  return findPlaceholders_(preparedXml).filter(function (p) {
    if (p.type === 'IF' || p.type === 'IFP') return !has(values, p.name);
    if (p.type === 'EACH' || p.type === 'EACHP') return !listOf(p.name);
    if (p.type !== 'FIELD') return false;
    var dot = p.name.indexOf('.');
    var list = listOf(p.name.slice(0, dot));
    return !list || fields[list].indexOf(p.name.slice(dot + 1)) === -1;
  });
}

/**
 * 用途：組出「範本有系統不認得的標記」那一項警告。純函式。幹事看的寫法見 `src/FriendlyMessages.gs`。
 * Args:
 *   unknown {{raw:string}[]} `findUnknownTemplateKeys_()` 的輸出（非空）。
 *   templateLabel {string} 範本名稱。
 * Returns:
 *   {{code:string, message:string, templateLabel:string, markers:string[]}}
 */
function buildUnknownTemplateKeyWarning_(unknown, templateLabel) {
  var markers = unknown.map(function (p) { return p.raw; });
  return {
    code: 'TEMPLATE_UNKNOWN_KEY',
    message: 'Word 範本「' + templateLabel + '」有系統不認得的標記：' + markers.join('、')
      + '。這些位置會整列或整段不印、印出空白，或者原樣印出標記。請在 Word 改正，可用選單「檢查範本佔位符」核對。',
    templateLabel: templateLabel,
    markers: markers
  };
}

// =====================================================================
// 真正入口
// =====================================================================

/**
 * 用途：依這一週的程序範本，決定要用哪一個 Word 範本檔案 ID。
 * Args:
 *   templateId {?string} `model.templateId`（`TPL_NORMAL` 等）。
 * Returns:
 *   {{configKey:string, fileId:string, label:string}} `fileId` 是空字串
 *     代表那個範本還沒有設定。
 */
function resolveWordTemplate_(templateId) {
  if (isBaptismTemplateId_(templateId)) {
    return {
      configKey: CONFIG_KEYS.TEMPLATE_FILE_ID_COMBINED_BAPTISM,
      fileId: getConfig_(CONFIG_KEYS.TEMPLATE_FILE_ID_COMBINED_BAPTISM, ''),
      label: '浸禮三堂聯合崇拜'
    };
  }
  if (templateId === PROGRAM_TEMPLATE_ID_ANNIVERSARY_) {
    return {
      configKey: CONFIG_KEYS.TEMPLATE_FILE_ID_ANNIVERSARY,
      fileId: getConfig_(CONFIG_KEYS.TEMPLATE_FILE_ID_ANNIVERSARY, ''),
      label: '堂慶三堂聯合崇拜'
    };
  }
  // v3：三堂聯合崇拜（例如宣教月合堂）。未有自己的 Word 範本就用堂慶合堂那一個（版面一樣是三堂聯合）。
  if (templateId === PROGRAM_TEMPLATE_ID_COMBINED_) {
    var combinedFileId = getConfig_(CONFIG_KEYS.TEMPLATE_FILE_ID_COMBINED, '');
    if (combinedFileId) {
      return { configKey: CONFIG_KEYS.TEMPLATE_FILE_ID_COMBINED, fileId: combinedFileId, label: '三堂聯合崇拜' };
    }
    return {
      configKey: CONFIG_KEYS.TEMPLATE_FILE_ID_ANNIVERSARY,
      fileId: getConfig_(CONFIG_KEYS.TEMPLATE_FILE_ID_ANNIVERSARY, ''),
      label: '三堂聯合崇拜（借用堂慶三堂聯合崇拜的 Word 範本）'
    };
  }
  return {
    configKey: CONFIG_KEYS.TEMPLATE_FILE_ID_NORMAL,
    fileId: getConfig_(CONFIG_KEYS.TEMPLATE_FILE_ID_NORMAL, ''),
    label: '平常主日'
  };
}

/**
 * 用途：組出輸出檔名，把 Config `OUTPUT_FILE_NAME_PATTERN` 內的
 *   `{{SERVICE_DATE}}` 換成主日日期。
 * Args:
 *   isoDate {string} 主日日期，yyyy-MM-dd。
 *   pattern {string=} 檔名樣式；省略時讀 Config。
 * Returns:
 *   {string} 保證以 `.docx` 結尾（樣式漏了副檔名時自動補上）。
 */
function buildOutputFileName_(isoDate, pattern) {
  var raw = pattern === undefined
    ? getConfig_(CONFIG_KEYS.OUTPUT_FILE_NAME_PATTERN, '{{SERVICE_DATE}}_{{CONGREGATION}}週報.docx')
    : pattern;
  var name = applyCongregationToken_(String(raw || '').split('{{SERVICE_DATE}}').join(String(isoDate || '')));
  if (!name) name = String(isoDate || 'bulletin') + '.docx';
  if (name.slice(-5).toLowerCase() !== '.docx') name += '.docx';
  return name;
}

/**
 * 用途：組出「尚未設定 Word 範本」的統一結果物件。
 *
 *   ⚠️ 這個訊息一定要明確講「**尚未設定 Word 範本，請在 Config 填入
 *   範本檔案 ID**」，不可以當成「沒有資料」或者回一個空白對話框——
 *   兩者的處理方式完全不同（一個要去填設定，一個要去填內容），
 *   混在一起會讓幹事完全不知道下一步要做什麼。這是 prompt7 §6 的硬要求。
 * Args:
 *   template {Object} `resolveWordTemplate_()` 的輸出。
 * Returns:
 *   {{ok:boolean, notConfigured:boolean, reason:string, message:string,
 *     templateLabel:string, configKey:string}}
 */
function wordTemplateNotConfiguredResult_(template) {
  return {
    ok: false,
    notConfigured: true,
    reason: 'NO_TEMPLATE',
    templateLabel: template.label,
    configKey: template.configKey,
    message: '尚未設定 Word 範本，請在 Config 填入範本檔案 ID。'
      + '這一週用的是「' + template.label + '」範本，對應的設定鍵是「' + template.configKey + '」。'
      + '（把範本 .docx 上載到雲端硬碟，開啟它，網址中間那一段就是檔案 ID。）'
  };
}

/**
 * 用途：產生一份週報 `.docx`（只產生 blob，不寫檔）。真正入口。
 *
 *   流程：讀資料模型 → 決定用哪個範本 → 組佔位符表 → 讀範本檔、
 *   換掉 `word/document.xml`、壓回去。
 * Args:
 *   isoDate {string} 主日日期，yyyy-MM-dd。
 *   options {{modelOptions:Object=}=} v3：交給 `buildBulletinModel_()` 的選項（草稿用）；省略＝一般路徑。
 * Returns:
 *   {{ok:boolean, blob:(Blob|undefined), fileName:(string|undefined),
 *     stats:(Object|undefined), warnings:(Object[]|undefined),
 *     notConfigured:(boolean|undefined), reason:(string|undefined),
 *     message:(string|undefined), templateLabel:(string|undefined)}}
 *     範本 ID 未設定 → `{ok:false, notConfigured:true, reason:'NO_TEMPLATE'}`；
 *     `RENDER_BLOCK_IF_MISSING_FIELDS=TRUE` 而且有待填欄位 →
 *     `{ok:false, reason:'MISSING_FIELDS'}`。
 * Raises:
 *   Error 如果 `isoDate` 格式不對、職事表讀取失敗、範本檔讀不到，或
 *     `TEMPLATE_MISSING_VALUE_MODE=ERROR` 而且有佔位符找不到值。
 */
function generateBulletinDocx_(isoDate, options) {
  // v3：`options.modelOptions` 只在草稿（包括未儲存的修改）用，見 src/ModelOverlay.gs。
  var model = buildBulletinModel_(isoDate, (options || {}).modelOptions);

  if (model.notConfigured) {
    return {
      ok: false, notConfigured: true, reason: 'ROSTER_NOT_CONFIGURED',
      message: '尚未設定職事表試算表 ID，無法取得事奉名單。請先在 Config 填入 ROSTER_SPREADSHEET_ID。'
    };
  }

  var template = resolveWordTemplate_(model.templateId);
  if (!template.fileId) {
    return wordTemplateNotConfiguredResult_(template);
  }

  var blockIfMissing = normalizeBoolean_(getConfig_(CONFIG_KEYS.RENDER_BLOCK_IF_MISSING_FIELDS, 'FALSE')) === true;
  // F6：只數「一定要填」。獻花這類通常空白的欄位若也算進去，幾乎每一週都被擋。
  var renderMissing = missingCountSummary_(model.missing || []);
  if (blockIfMissing && renderMissing.requiredCount > 0) {
    return {
      ok: false, reason: 'MISSING_FIELDS',
      missingCount: renderMissing.requiredCount,
      message: '這一週還有 ' + renderMissing.requiredCount + ' 個待填欄位'
        + renderMissing.optionalSuffix + '，而 Config 的 '
        + CONFIG_KEYS.RENDER_BLOCK_IF_MISSING_FIELDS + ' 設成了 TRUE，所以拒絕產生。'
        + '請先在填寫介面補齊，或者把那個設定改成 FALSE。'
    };
  }

  var context = buildRenderContext_(model, {
    churchName: getConfig_(CONFIG_KEYS.CHURCH_NAME, ''),
    cantoneseSubColumnLabel: getConfig_(CONFIG_KEYS.CANTONESE_SUBCOLUMN_LABEL, '主堂'),
    callFormat: getConfig_(CONFIG_KEYS.CALL_TO_WORSHIP_FORMAT, '{{CALL_TEXT}}（{{CALL_REF}}）'),
    generatedAt: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'),
    dutyPlaceholderMax: normalizeInt_(getConfig_(CONFIG_KEYS.DUTY_PLACEHOLDER_MAX, '20')),
    flowerLine: {
      thisWeekLabel: getConfig_(CONFIG_KEYS.FLOWER_THIS_WEEK_LABEL, FLOWER_LINE_DEFAULTS_.thisWeekLabel),
      nextWeekLabel: getConfig_(CONFIG_KEYS.FLOWER_NEXT_WEEK_LABEL, FLOWER_LINE_DEFAULTS_.nextWeekLabel),
      separator: getConfig_(CONFIG_KEYS.FLOWER_LINE_SEPARATOR, FLOWER_LINE_DEFAULTS_.separator)
    },
    financeTitlePattern: getConfig_(CONFIG_KEYS.FINANCE_TITLE_PATTERN, FINANCE_TITLE_PATTERN_DEFAULT_),
    financePeriodLabelPattern: getConfig_(CONFIG_KEYS.FINANCE_PERIOD_LABEL_PATTERN, FINANCE_PERIOD_LABEL_PATTERN_DEFAULT_)
  });

  var fileName = buildOutputFileName_(isoDate);
  var renderStats = null;
  var renderWarnings = [];
  var dutySlots = null;
  var unknownKeys = [];

  // 2026-11-02：年度 logo（Config YEAR_LOGO_FILE_ID，src/YearLogo.gs）。換不到不阻止產生，但一定出警告。
  var yearLogoId = yearLogoFileIdForDate_(getConfig_(CONFIG_KEYS.YEAR_LOGO_FILE_ID, ''), isoDate);
  var yearLogoImage = null;
  if (yearLogoId) {
    var logoRead = readYearLogoImage_(yearLogoId);
    if (logoRead.ok) {
      yearLogoImage = logoRead;
    } else {
      renderWarnings.push(buildYearLogoWarning_(logoRead.reason,
        { maskedId: logoRead.maskedId, error: logoRead.error, contentType: logoRead.contentType }));
    }
  }

  var rendered = renderDocxFromTemplate_(template.fileId, fileName, function (xml) {
    // 2026-10-28：用正在渲染的這一份範本數事奉格（不經快取），漏印的項目列入警告（src/DutySlots.gs）。
    var preparedXml = prepareXmlForPlaceholders_(xml).xml;
    dutySlots = templateDutySlotsFromXml_(preparedXml);
    // 獨立審查 A-09：打錯的條件標記、清單欄位會靜靜不印，對照支援清單核對。
    unknownKeys = findUnknownTemplateKeys_(preparedXml,
      supportedValuePlaceholderNames_(normalizeInt_(getConfig_(CONFIG_KEYS.DUTY_PLACEHOLDER_MAX, '20'))),
      supportedListPlaceholders_());
    var result = renderDocumentXml_(xml, {
      values: context.values,
      lists: context.lists,
      interleavedLists: interleavedListsConfig_(),
      // 浸禮副框的留空規則。平常主日／堂慶範本沒有這個副框，
      // applyOptionalLabelledCellRows_() 找不到佔位符就原樣回傳，
      // 所以三個範本可以共用同一份設定。
      optionalCellRows: baptismBoxRowGroups_(),
      missingValueMode: getConfig_(CONFIG_KEYS.TEMPLATE_MISSING_VALUE_MODE, 'BLANK')
    });
    renderStats = result.stats;
    renderWarnings = renderWarnings.concat(result.warnings.map(function (w) {
      // 寫明是哪一個範本（浸禮副框的格子打錯欄位名，只會出這一項）。
      if (w.code !== 'PLACEHOLDER_VALUE_MISSING') return w;
      return { code: w.code, message: 'Word 範本「' + template.label + '」：' + w.message, templateLabel: template.label };
    }));
    return result.xml;
  }, { yearLogo: yearLogoImage });
  if (rendered.yearLogo && !rendered.yearLogo.applied) {
    renderWarnings.push(buildYearLogoWarning_(rendered.yearLogo.reason, { templateLabel: template.label }));
  }
  if (dutySlots) {
    renderWarnings = renderWarnings.concat(buildDutySlotWarnings_(dutySlots, model, template.label));
  }
  if (unknownKeys.length > 0) {
    var unknownWarning = buildUnknownTemplateKeyWarning_(unknownKeys, template.label);
    renderWarnings.push(unknownWarning);
    // 寄週報附件那一條路徑沒有人看警告，所以留一行紀錄（docs/已知bug類型.md 第 13 條）。
    appendErrorLog_({
      source: ERROR_LOG_SOURCE.MENU,
      functionName: 'generateBulletinDocx_',
      errorCode: unknownWarning.code,
      message: unknownWarning.message,
      detail: JSON.stringify({ isoDate: isoDate, templateLabel: template.label, markers: unknownWarning.markers })
    });
  }

  // ---- 產出驗證：回頭實掃真正的產出，不是信上面那幾個數字 ----
  // ⚠️ 這一步刻意排在渲染之後、回傳之前，而且**不共用渲染的任何假設**
  // （重新解壓 blob）。理由見 scanDocxResidualPlaceholders_() 的說明。
  var residual = scanDocxResidualPlaceholders_(rendered.blob);
  if (residual.count !== 0) {
    var residualMessage = buildResidualPlaceholderMessage_(fileName, template.label, residual);
    renderWarnings = renderWarnings.concat([{ code: 'RESIDUAL_PLACEHOLDER', message: residualMessage }]);
    // 殘留代表「印出來的紙上真的有 {{」——一定要留低痕跡，不可以只在
    // 對話框講一次就算（對話框關掉就冇咗，見 docs/已知bug類型.md 第 13 條）。
    appendErrorLog_({
      source: ERROR_LOG_SOURCE.MENU,
      functionName: 'generateBulletinDocx_',
      errorCode: 'RESIDUAL_PLACEHOLDER',
      message: residualMessage,
      detail: JSON.stringify({ isoDate: isoDate, fileName: fileName, residual: residual })
    });
  }

  // ---- 異體字正規化：記錄替換了多少次（保險，見 normalizeVariantCharacters_）----
  // ⚠️ 只在真的有替換過才寫——範本改好之後這個數字會變 0，不應該每次都
  // 洗一次 Diagnostics（那張表是「最新一次報告」快照，見 src/Diagnostics.gs）。
  if (renderStats && renderStats.variantCharsReplaced > 0) {
    writeDiagnosticsReport_('異體字正規化', buildVariantCharsReportLines_(isoDate, fileName, renderStats.variantCharsBreakdown));
  }

  // ---- R-032：內容份量估算與重複段落偵測 ----
  // ⚠️ 兩者都**只是提示，一定不會阻止產生**。重複段落那一項的價值高於
  //    頁數提示：複製漏刪是一種**印出來才見到**的錯——成品多了兩頁，
  //    而每一步都沒有報過錯。R-047 之後連編號前綴不同的重複都捉得到
  //    （範本硬寫那句沒有編號，內容表印出來那句帶「1.」）。
  //
  //    ⚠️ 這裏本來寫住「88 期真實週報之中有三期是複製漏刪多了兩頁」——
  //    **那個結論已經更正（D-6，2026-09-08）**：對照真印刷版 PDF 逐頁看過，
  //    那些「重複」是 Word 文字方塊同時存 mc:Choice 與 mc:Fallback 造成的
  //    純文字擷取假象，印出來只有一次。成因是當年那個一次性分析腳本沒有
  //    挖走 AlternateContent；出貨的偵測器（OutputAssert.gs）一直都有挖。
  //    見 docs/需求登記_第二批.md R-032 與 docs/測試1發現與待辦.md 第九節。
  var contentScan = scanDocxContentSize_(rendered.blob);

  return {
    ok: true,
    blob: rendered.blob,
    fileName: fileName,
    // 存檔時決定子資料夾用（見 outputSubFolderName_()）。
    quarterId: model.quarterId || '',
    templateLabel: template.label,
    stats: renderStats,
    residual: residual,
    contentSize: contentScan.size,
    duplicateParagraphs: contentScan.duplicateParagraphs,
    warnings: renderWarnings.concat(model.warnings || []),
    // F6：只數「一定要填」，通常空白的另外記。
    modelMissingCount: renderMissing.requiredCount,
    modelOptionalCount: renderMissing.optionalCount
  };
}

/**
 * 用途：組出「異體字正規化」Diagnostics 報告的內容行。**純函式。**
 * Args:
 *   isoDate {string} 主日日期，yyyy-MM-dd。
 *   fileName {string} 產生的檔名。
 *   breakdown {Object<string,number>} `normalizeVariantCharacters_()` 的
 *     \`breakdown\`——key 是正確的那個字，value 是替換次數。
 * Returns:
 *   {string[]}
 */
function buildVariantCharsReportLines_(isoDate, fileName, breakdown) {
  var lines = [
    '主日：' + isoDate + '　檔案：' + fileName,
    '',
    '範本原稿有兩個字用了錯誤的 Unicode 異體字（視覺上看不出分別，但複製、',
    '搜尋、朗讀軟件會出問題），本次產生時已經自動修正：'
  ];
  Object.keys(breakdown).forEach(function (correctChar) {
    lines.push('　「' + correctChar + '」：' + breakdown[correctChar] + ' 次');
  });
  lines.push('');
  lines.push('這是輸出前的保險，不是永久修法——請在 Word 範本原稿用「尋找及取代」');
  lines.push('修正，詳見 docs/待確認事項.md 這一輪的記錄。');
  return lines;
}

/**
 * 用途：把 `scanDocxResidualPlaceholders_()` 的結果排版成一句人看得懂的
 *   警告訊息，對話框與 `ErrorLog` 共用同一句（只有一個真相來源）。
 * Args:
 *   fileName {string} 產生的檔名。
 *   templateLabel {string} 用了哪一個範本（平常主日／浸禮／堂慶）。
 *   residual {{count:number, samples:string[], parts:string[], error:string=}}
 *     `scanDocxResidualPlaceholders_()` 的輸出。
 * Returns:
 *   {string}
 */
function buildResidualPlaceholderMessage_(fileName, templateLabel, residual) {
  if (residual.count < 0) {
    return '⚠️ 無法驗證產出（' + fileName + '）有沒有殘留佔位符：'
      + (residual.error || '未知原因')
      + '　請人手開一次那份 Word 確認紙上沒有 {{ 開頭的文字。';
  }

  var head = residual.samples.slice(0, 3);
  return '⚠️ 產出（' + fileName + '，' + templateLabel + '範本）仍然殘留 '
    + residual.count + ' 個佔位符，會原封不動印在紙上。'
    + '頭 ' + head.length + ' 個：' + head.join('　')
    + '　所在部件：' + residual.parts.join('、')
    + '　多數成因：範本那一段被 Word 切成多個格式不同的 run，或者佔位符名稱打錯字。'
    + '修法：在 Word 把那一段整段刪掉重新打一次，再按「檢查範本佔位符」確認。';
}

/**
 * 用途：產生週報 `.docx` 並存到 Config `BULLETIN_OUTPUT_FOLDER_ID` 指定的
 *   輸出資料夾。供選單「產生本週週報（Word）」、整季批次產生與填寫介面
 *   「下載 Word」使用。
 *
 *   ⚠️ 每個主日只保留一份最新的檔案：同名檔案已存在就原地覆寫（檔案
 *   連結不變），不再加 `(2)`、`(3)`。Config `OUTPUT_GROUP_BY_QUARTER` 為
 *   TRUE（預設）時放進以季度 ID 命名的子資料夾。見 `writeLatestOutputFile_()`。
 * Args:
 *   isoDate {string} 主日日期，yyyy-MM-dd。
 *   generated {Object=} 已經由 `generateBulletinDocx_()` 產生好的結果；
 *     省略就在這裏產生。傳入是為了「下載」與「存檔」共用同一個 blob，
 *     不重複渲染一次。
 * Returns:
 *   {Object} `generateBulletinDocx_()` 的輸出，成功時另加
 *     `file: {fileId, fileName, url, folderName, replaced, duplicateCount}`。
 * Raises:
 *   Error 同 `generateBulletinDocx_()`，另加輸出資料夾開不到、查不到同名
 *     檔案的情況。
 */
function saveBulletinDocx_(isoDate, generated) {
  var result = generated || generateBulletinDocx_(isoDate);
  if (!result.ok) return result;

  var written = writeLatestOutputFile_(
    result.blob,
    getConfig_(CONFIG_KEYS.BULLETIN_OUTPUT_FOLDER_ID, ''),
    result.fileName,
    outputSubFolderName_(result.quarterId, getConfig_(CONFIG_KEYS.OUTPUT_GROUP_BY_QUARTER, 'TRUE'))
  );

  return Object.assign({}, result, { file: written });
}

/**
 * 用途：產生（或沿用已產生好的）週報 Word，存成這個主日的最新版，並把檔案
 *   ID 記進 `BulletinWeeks.DOC_ID`。選單、整季批次、填寫介面「下載 Word」、
 *   星期一郵件附件全部走這一支，不各寫一套。
 * Args:
 *   isoDate {string} 主日日期，yyyy-MM-dd。
 *   generated {Object=} 已經產生好的 `generateBulletinDocx_()` 結果；省略就在這裏產生。
 *   audit {{action:string, notes:string}=} `recordBulletinGeneration_()` 的 AuditLog 代碼與備註。
 * Returns:
 *   {Object} 同 `saveBulletinDocx_()`，成功時另加 `recorded:boolean`
 *     （`BulletinWeeks` 有沒有該主日那一行，沒有就記不下 `DOC_ID`）。
 * Raises:
 *   Error 同 `saveBulletinDocx_()`。
 */
function storeLatestBulletinDocx_(isoDate, generated, audit) {
  // 獨立審查 A-20：產生（最慢的一段）在鎖外做；存檔與記下檔案 ID 在鎖內做，兩個人同時產生同一週才不會各建一個檔案。
  var ready = generated || generateBulletinDocx_(isoDate);
  if (!ready.ok) return ready;
  return withScriptLock_('storeLatestBulletinDocx_', SAVE_LOCK_WAIT_MS_, function () {
    return storeLatestBulletinDocxLocked_(isoDate, ready, audit);
  }, function () {
    throw buildLockTimeoutError_(SAVE_LOCK_WAIT_MS_, '請稍等再試一次。');
  });
}

/**
 * 用途：`storeLatestBulletinDocx_()` 拿到指令碼鎖之後的部分：存檔、記下檔案 ID、存版本。
 * Args:
 *   isoDate {string}　generated {Object} 已經產生好的 Word　audit {Object=}
 * Returns:
 *   {Object} 同 `storeLatestBulletinDocx_()`。
 * Raises:
 *   Error 存檔失敗時原樣拋出。
 */
function storeLatestBulletinDocxLocked_(isoDate, generated, audit) {
  var saved = saveBulletinDocx_(isoDate, generated);
  if (!saved.ok) return saved;
  var recorded = recordBulletinGeneration_(isoDate, saved.file.fileId, audit);
  // 第二批階段 2：記下產生這份 Word 當下的內容與檔案 ID（版本記錄會附 Word 連結）。
  // 內容與上一次產生時完全相同就不再多存一個；存不到不影響 Word 本身。
  var snapshot = trySnapshotWeek_(isoDate, 'WORD_GENERATED', {
    docFileId: saved.file.fileId, dedupeSameReason: true
  });
  return Object.assign({}, saved, {
    recorded: recorded,
    snapshotWarning: snapshot.warning
  });
}

/**
 * 用途：`storeLatestBulletinDocx_()` 的不拋錯版本，給「Word 已經產生、
 *   存雲端只是附帶」的呼叫方用（填寫介面下載、郵件附件）：任何失敗都轉成一則
 *   警告，不影響手上那一份檔案。
 * Args:
 *   isoDate {string} 主日日期，yyyy-MM-dd。
 *   generated {Object} `generateBulletinDocx_()` 成功的結果。
 *   audit {{action:string, notes:string}} AuditLog 代碼與備註。
 * Returns:
 *   {{wordFile:?Object, warning:?Object}} 成功時 `warning` 為 `null`；輸出資料夾
 *     未設定、存檔失敗、`BulletinWeeks` 沒有該主日一行時有 `warning`
 *     （`code` 是 `WORD_NOT_STORED`／`WORD_STORE_FAILED`／`WORD_NOT_RECORDED`）。
 *     `wordFile` 形狀見 `buildWordFileInfo_()`。
 */
function tryStoreLatestBulletinDocx_(isoDate, generated, audit) {
  if (!getConfig_(CONFIG_KEYS.BULLETIN_OUTPUT_FOLDER_ID, '')) {
    return { wordFile: null, warning: {
      code: 'WORD_NOT_STORED',
      message: '尚未設定輸出資料夾（Config 的 BULLETIN_OUTPUT_FOLDER_ID），雲端硬碟沒有留存最新版 Word。'
    } };
  }

  try {
    var stored = storeLatestBulletinDocx_(isoDate, generated, audit);
    var wordFile = buildWordFileInfo_(stored.file.fileId, new Date(), isoDate, stored.file.folderId);
    if (!stored.recorded) {
      return { wordFile: wordFile, warning: {
        code: 'WORD_NOT_RECORDED',
        message: 'Word 已存到雲端硬碟，但週報試算表未有 ' + isoDate + ' 這一個主日，檔案 ID 未能記下來，重新載入後看不到連結。'
      } };
    }
    return { wordFile: wordFile, warning: null };
  } catch (err) {
    return { wordFile: null, warning: {
      code: 'WORD_STORE_FAILED',
      message: 'Word 已產生，但存到雲端硬碟失敗：' + ((err && err.message) ? err.message : String(err))
    } };
  }
}

/**
 * 用途：產生週報 `.docx` 並存成一份獨立的副本（同名時加 `(2)`、`(3)`），
 *   不碰這個主日的「最新版」檔案。
 *
 *   給「全季流程演練」用：演練針對的是真實季度的第一個主日，如果用
 *   `saveBulletinDocx_()` 就會把幹事可能已經人手修改過的最新版蓋掉。
 * Args:
 *   isoDate {string} 主日日期，yyyy-MM-dd。
 * Returns:
 *   {Object} 同 `saveBulletinDocx_()`，`file` 只有 `{fileId, fileName, url}`。
 * Raises:
 *   Error 同 `saveBulletinDocx_()`。
 */
function saveBulletinDocxCopy_(isoDate) {
  var result = generateBulletinDocx_(isoDate);
  if (!result.ok) return result;

  var written = writeOutputFile_(
    result.blob,
    getConfig_(CONFIG_KEYS.BULLETIN_OUTPUT_FOLDER_ID, ''),
    result.fileName
  );

  return Object.assign({}, result, { file: written });
}

/**
 * 用途：決定 Word 檔要放進輸出資料夾下哪個子資料夾。純函式。
 * Args:
 *   quarterId {string} 這個主日所屬的季度 ID；未知就傳空字串。
 *   groupSetting {*} Config `OUTPUT_GROUP_BY_QUARTER` 的值（可以是字串
 *     'TRUE'／'FALSE' 或布林）。
 * Returns:
 *   {string} 子資料夾名稱；不分季度或季度未知時回空字串（＝直接存在
 *     輸出資料夾本身）。
 */
function outputSubFolderName_(quarterId, groupSetting) {
  if (normalizeBoolean_(groupSetting) !== true) return '';
  return String(quarterId || '').trim();
}

/**
 * 用途：讀三個 Word 範本，盤點每個範本用到的佔位符，並跟系統提供的
 *   佔位符對帳。**唯讀**，不寫任何檔案。
 *
 *   ⚠️ 範本到手之後**第一件要做的事**就是跑這個——它會直接告訴 Ivan
 *   兩張最重要的清單：
 *     - 範本用到、但系統不提供 → 範本上那個佔位符永遠不會被填
 *     - 系統提供、但範本沒有用到 → 那份資料不會出現在成品上
 *   兩者都是「印出來才發現」的錯，先對帳可以完全避免。
 * Args: （無）
 * Returns:
 *   {{templates:Object[], supportedValues:string[], supportedLists:Object[]}}
 *     `templates` 每個元素是
 *     `{label, configKey, configured, error, placeholders, usedValues,
 *       usedLists, broken, unknownValues, unusedValues}`。
 */
function inspectTemplatePlaceholders_() {
  var supportedValues = supportedValuePlaceholderNames_(
    normalizeInt_(getConfig_(CONFIG_KEYS.DUTY_PLACEHOLDER_MAX, '20')));
  var supportedLists = supportedListPlaceholders_();
  var supportedListNames = supportedLists.map(function (l) { return l.list; });

  var targets = [
    { label: '平常主日', configKey: CONFIG_KEYS.TEMPLATE_FILE_ID_NORMAL },
    { label: '浸禮三堂聯合崇拜', configKey: CONFIG_KEYS.TEMPLATE_FILE_ID_COMBINED_BAPTISM },
    { label: '堂慶三堂聯合崇拜', configKey: CONFIG_KEYS.TEMPLATE_FILE_ID_ANNIVERSARY }
  ];
  // v3：三堂聯合崇拜的 Word 範本可以留空（借用堂慶那一個），所以只在設定了才盤點，留空不當作缺少。
  if (getConfig_(CONFIG_KEYS.TEMPLATE_FILE_ID_COMBINED, '')) {
    targets.push({ label: '三堂聯合崇拜', configKey: CONFIG_KEYS.TEMPLATE_FILE_ID_COMBINED });
  }

  var templates = targets.map(function (target) {
    var fileId = getConfig_(target.configKey, '');
    var entry = {
      label: target.label, configKey: target.configKey, configured: Boolean(fileId),
      error: '', placeholders: [], usedValues: [], usedLists: [], broken: [],
      unknownValues: [], unusedValues: [], unknownLists: [], unusedLists: [],
      unknownConditions: [], unknownFields: []
    };
    if (!fileId) return entry;

    try {
      var entries = unzipDocx_(readTemplateBlob_(fileId));
      var index = findDocumentEntryIndex_(entries);
      if (index === -1) {
        entry.error = '範本內找不到 word/document.xml，可能不是一個 .docx 檔案。';
        return entry;
      }

      // ⚠️ 一定要用**跟渲染完全同一個** prepareXmlForPlaceholders_() 才盤點：
      // 被 Word 拆散的佔位符（尤其是拆成格式不同的多個 run 那一種）不整理
      // 就會漏報，而且對帳與渲染一旦各用一套假設，就會出現「對帳報沒問題、
      // 渲染卻填不到」——那正是這個系統最難查的一類錯。
      var xml = prepareXmlForPlaceholders_(entries[index].blob.getDataAsString('UTF-8')).xml;
      entry.placeholders = findPlaceholders_(xml);
      entry.broken = findBrokenPlaceholders_(xml);
      // 2026-10-28：事奉框／下週事奉的格數（多過這個數的事奉項目不會印出，見 src/DutySlots.gs）。
      entry.dutySlots = templateDutySlotsFromXml_(xml);

      entry.usedValues = entry.placeholders
        .filter(function (p) { return p.type === 'SIMPLE'; })
        .map(function (p) { return p.name; });
      // ⚠️ #EACHP:（段落層清單）跟 #EACH:（列層清單）用同一套對帳——
      // 兩者都是「這個清單名稱系統有沒有提供」，範本用哪一種展開方式
      // 純粹是排版選擇，不應該影響對帳結果。
      entry.usedLists = entry.placeholders
        .filter(function (p) { return p.type === 'EACH' || p.type === 'EACHP'; })
        .map(function (p) { return p.name.replace(/_FW$/, ''); })
        .filter(function (name, i, arr) { return arr.indexOf(name) === i; });

      entry.unknownValues = entry.usedValues.filter(function (n) { return supportedValues.indexOf(n) === -1; });
      entry.unusedValues = supportedValues.filter(function (n) { return entry.usedValues.indexOf(n) === -1; });
      entry.unknownLists = entry.usedLists.filter(function (n) { return supportedListNames.indexOf(n) === -1; });
      entry.unusedLists = supportedListNames.filter(function (n) { return entry.usedLists.indexOf(n) === -1; });
      // 獨立審查 A-09：條件標記、清單欄位亦要對帳（清單名稱上面已經列出）。
      var unknown = findUnknownTemplateKeys_(xml, supportedValues, supportedLists);
      var rawOf = function (types) {
        return unknown.filter(function (p) { return types.indexOf(p.type) !== -1; }).map(function (p) { return p.raw; });
      };
      entry.unknownConditions = rawOf(['IF', 'IFP']);
      entry.unknownFields = rawOf(['FIELD']);
    } catch (err) {
      entry.error = (err && err.message) ? err.message : String(err);
    }

    return entry;
  });

  return { templates: templates, supportedValues: supportedValues, supportedLists: supportedLists };
}

/**
 * 用途：清單名稱系統有提供、但**預期範本不會用到**的清單——不是缺漏，
 *   是設計上就改用其他寫法。目前只有 `DUTY`／`NEXT_DUTY`：prompt9 §1.2
 *   新增了編號單值佔位符 `DUTY_01`..`DUTY_NN`／`NEXT_DUTY_01`..`NN`
 *   （固定位置的事奉框），範本改用那一組之後，`{{#EACH:DUTY}}`／
 *   `{{#EACH:NEXT_DUTY}}` 這兩個清單標記自然不會再出現。寫成函式延遲
 *   求值，理由同其餘 seed／設定小工具（見 docs/已知bug類型.md 事故一）。
 * Args: （無）
 * Returns:
 *   {string[]}
 */
function expectedUnusedListNames_() {
  return ['DUTY', 'NEXT_DUTY'];
}

/**
 * 用途：把「系統提供、但範本沒有用到的清單」報告行裡，`expectedUnusedListNames_()`
 *   列出的清單標成「這是正常的，不是缺漏」，避免每次看報告都要重新
 *   判斷一次「這個是不是真的問題」。
 * Args:
 *   name {string} 清單名稱。
 * Returns:
 *   {string}
 */
function annotateExpectedUnusedList_(name) {
  if (expectedUnusedListNames_().indexOf(name) === -1) return name;
  return name + '（正常，範本改用編號佔位符）';
}

/**
 * 用途：把 `inspectTemplatePlaceholders_()` 的結果排版成 `Diagnostics`
 *   報告的內容行。
 *
 *   ⚠️ 區段標題一律用全形括號「【…】」，不可以用 `===` 開頭——見
 *   docs/已知bug類型.md 事故六。
 * Args:
 *   report {Object} `inspectTemplatePlaceholders_()` 的輸出。
 * Returns:
 *   {string[]}
 */
function buildTemplateInspectionLines_(report) {
  var lines = [];

  lines.push('【系統提供的單值佔位符（' + report.supportedValues.length + ' 個）】');
  lines.push(report.supportedValues.map(function (n) { return '{{' + n + '}}'; }).join('　'));
  lines.push('');
  lines.push('【系統提供的清單佔位符】');
  report.supportedLists.forEach(function (l) {
    lines.push('　{{#EACH:' + l.list + '}}　欄位：'
      + l.fields.map(function (f) { return '{{' + l.list + '.' + f + '}}'; }).join('　'));
  });

  report.templates.forEach(function (t) {
    lines.push('');
    lines.push('【範本：' + t.label + '（' + t.configKey + '）】');

    if (!t.configured) {
      lines.push('　尚未設定 Word 範本，請在 Config 填入範本檔案 ID。');
      return;
    }
    if (t.error) {
      lines.push('　讀取失敗：' + t.error);
      return;
    }

    lines.push('　用到的單值佔位符（' + t.usedValues.length + '）：' + (t.usedValues.join('　') || '（無）'));
    lines.push('　用到的清單（' + t.usedLists.length + '）：' + (t.usedLists.join('　') || '（無）'));
    if (t.dutySlots) lines.push('　' + buildDutySlotCountLine_(t.dutySlots));

    lines.push('　⚠️ 範本用到、但系統不提供（' + t.unknownValues.length + '）：'
      + (t.unknownValues.join('　') || '（無）'));
    lines.push('　⚠️ 範本用到、但系統不提供的清單（' + t.unknownLists.length + '）：'
      + (t.unknownLists.join('　') || '（無）'));
    lines.push('　⚠️ 系統不認得的條件標記（' + t.unknownConditions.length + '）：'
      + (t.unknownConditions.join('　') || '（無）'));
    lines.push('　⚠️ 系統不認得的清單欄位（' + t.unknownFields.length + '）：'
      + (t.unknownFields.join('　') || '（無）'));
    lines.push('　系統提供、但範本沒有用到（' + t.unusedValues.length + '）：'
      + (t.unusedValues.join('　') || '（無）'));
    lines.push('　系統提供、但範本沒有用到的清單（' + t.unusedLists.length + '）：'
      + (t.unusedLists.map(annotateExpectedUnusedList_).join('　') || '（無）'));

    if (t.broken.length > 0) {
      lines.push('　⚠️ 疑似被切斷的佔位符（' + t.broken.length + '）——這些永遠不會被替換，會原樣印出來：');
      t.broken.forEach(function (b) {
        lines.push('　　第 ' + (b.paragraphIndex + 1) + ' 段（' + b.kind + '）：' + b.text);
      });
      lines.push('　　修法：在 Word 把那個佔位符整段刪掉重新打一次，見 docs/Word範本製作指引.md。');
    } else {
      lines.push('　疑似被切斷的佔位符：（無）');
    }
  });

  return lines;
}

// =====================================================================
// 選單處理函式
// =====================================================================

/**
 * 用途：「產生本週週報（Word）」留空時用的主日＝下一個要寄的主日（`resolveNextSendSundayIso_()`）。
 * Args: （無）
 * Returns:
 *   {{isoDate:string, reason:string}} 算不出時 `isoDate` 是空字串，`reason` 講原因。
 * Raises:
 *   （無）
 */
function resolveDefaultGenerateSunday_() {
  try {
    var next = resolveNextSendSundayIso_();
    return { isoDate: next.ok ? next.isoDate : '', reason: next.ok ? '' : next.reason };
  } catch (err) {
    return { isoDate: '', reason: (err && err.message) ? err.message : String(err) };
  }
}

/**
 * 用途：選單項目「產生本週週報（Word）」的處理函式。
 * Args: （無）
 * Returns:
 *   {void}
 */
function menuGenerateBulletinDocx_() {
  var ui = SpreadsheetApp.getUi();
  try {
    // 獨立審查 A-19：預設是下一個要寄的主日，不可以用 ROSTER_TEST_DATE（留空會覆寫那一期的 Word）。
    var next = resolveDefaultGenerateSunday_();
    var resp = ui.prompt(
      '產生本週週報（Word）',
      next.isoDate
        ? '請輸入主日日期，格式 yyyy-MM-dd。\n留空＝' + next.isoDate + '（下一個要寄的主日）。'
        : '系統算不出下一個主日，請輸入主日日期，格式 yyyy-MM-dd。\n原因：' + next.reason,
      ui.ButtonSet.OK_CANCEL
    );
    if (resp.getSelectedButton() !== ui.Button.OK) return;

    var isoDate = resp.getResponseText().trim() || next.isoDate;
    if (!isoDate) {
      ui.alert('未能產生週報', '沒有輸入主日日期，所以沒有產生任何檔案。', ui.ButtonSet.OK);
      return;
    }
    // 存成最新版並記下 DOC_ID——填寫介面的連結靠它。
    var result = storeLatestBulletinDocx_(isoDate, null, {
      action: 'BULLETIN_DOCX_MENU_SAVE',
      notes: '選單「產生本週週報（Word）」更新了這個主日的最新 Word。'
    });

    if (!result.ok) {
      ui.alert('未能產生週報', result.message || ('原因代碼：' + result.reason), ui.ButtonSet.OK);
      return;
    }

    var lines = buildGenerateResultDialogLines_(isoDate, result);
    if (!result.recorded) {
      lines.push('');
      lines.push('⚠️ BulletinWeeks 沒有這個主日的資料列，檔案 ID 未能記下來（檔案本身已經存好）。');
    }
    var residual = result.residual || { count: 0 };
    // 產出真的有殘留時，連對話框標題都要講明——標題是唯一一定看得到的
    // 部分，內文有機會被使用者一眼掃過去。
    // ⚠️ 重複段落一樣要反映在標題：那是「印出來多咗兩頁」級數的問題，
    //    而歷史上三次全部沒有人發現，所以不可以只藏在內文。
    var dupCount = (result.duplicateParagraphs || []).length;
    var hasUnknownKeys = (result.warnings || []).some(function (w) { return w.code === 'TEMPLATE_UNKNOWN_KEY'; });
    var title = (residual.count === 0 && dupCount === 0 && !hasUnknownKeys)
      ? '已產生週報（Word）'
      : '⚠️ 已產生週報，但產出有問題';
    ui.alert(title, lines.join('\n'), ui.ButtonSet.OK);
  } catch (err) {
    logMenuError_('menuGenerateBulletinDocx_', err);
    ui.alert('產生週報失敗', enrichAuthError_(err), ui.ButtonSet.OK);
  }
}

/**
 * 用途：警告之中「範本有系統不認得的標記」那幾句。純函式。
 * Args: warnings {Object[]}
 * Returns: {string[]}
 */
function unknownTemplateKeyMessages_(warnings) {
  return (warnings || []).filter(function (w) { return (w || {}).code === 'TEMPLATE_UNKNOWN_KEY'; })
    .map(function (w) { return String(w.message || ''); });
}

/**
 * 用途：組出「已產生週報（Word）」對話框的內容行。抽成純函式，方便
 *   測試直接驗證「殘留佔位符」那一行真的有出現、數字真的對。
 *
 *   ⚠️ 「殘留佔位符」那一行刻意排在**最前面**（在其餘統計之上）：其餘
 *   數字全部是渲染過程自己算的，只有這一個是回頭實掃產出得出來的，也
 *   只有它能證明紙上到底有沒有 `{{`。見
 *   `scanDocxResidualPlaceholders_()` 與 docs/已知bug類型.md。
 * Args:
 *   isoDate {string} 主日日期。
 *   result {Object} `saveBulletinDocx_()` 的回傳值。
 * Returns:
 *   {string[]}
 */
function buildGenerateResultDialogLines_(isoDate, result) {
  var stats = result.stats || {};
  var residual = result.residual || { count: 0, samples: [], parts: [] };
  var lines = [
    '主日日期：' + isoDate,
    '使用的範本：' + result.templateLabel,
    ''
  ];

  if (residual.count < 0) {
    lines.push('殘留佔位符：⚠️ 驗證不到（' + (residual.error || '未知原因') + '）');
    lines.push('　請人手開一次那份 Word，確認紙上沒有 {{ 開頭的文字。');
    lines.push('');
  } else if (residual.count > 0) {
    lines.push('殘留佔位符：' + residual.count + ' 個　⚠️⚠️ 這些會原封不動印在紙上');
    residual.samples.slice(0, 3).forEach(function (s) { lines.push('　　' + s); });
    lines.push('　修法：在 Word 把那一段整段刪掉、一口氣重新打一次，');
    lines.push('　再按「檢查範本佔位符」確認。詳情已寫入 ErrorLog。');
    lines.push('');
  } else {
    lines.push('殘留佔位符：0 個（已回頭掃描產出檔案確認）');
    lines.push('');
  }

  lines.push('替換的佔位符：' + (stats.replacedCount || 0) + ' 個');
  lines.push('展開的列：' + (stats.expandedRows || 0) + ' 列');
  lines.push('刪除的條件列／段落：' + (stats.removedRows || 0) + ' 列、' + (stats.removedParagraphs || 0) + ' 段');
  if ((stats.collapsedParagraphs || 0) > 0) {
    lines.push('整段壓平的段落：' + stats.collapsedParagraphs + ' 段'
      + '（範本那幾段的佔位符被 Word 切成格式不同的多個 run，已自動救回）');
  }
  lines.push('找不到值的佔位符：' + ((stats.missingKeys || []).length) + ' 個'
    + ((stats.missingKeys || []).length > 0 ? '（' + stats.missingKeys.join('、') + '）' : ''));
  lines.push('疑似被切斷的佔位符：' + ((stats.broken || []).length) + ' 個'
    + ((stats.broken || []).length > 0 ? '　⚠️ 這些會原樣印出來，請檢查範本' : ''));
  lines.push('待填欄位：' + (result.modelMissingCount || 0) + ' 個'
    + ((result.modelOptionalCount || 0) > 0 ? ('（另有 ' + result.modelOptionalCount + ' 項通常空白）') : ''));
  // 2026-11-02：年度 logo 換不到（Config YEAR_LOGO_FILE_ID 填了）——產生照做，但要講出來。
  yearLogoWarningMessages_(result.warnings).forEach(function (m) { lines.push('⚠️ ' + m); });
  unknownTemplateKeyMessages_(result.warnings).forEach(function (m) { lines.push('⚠️ ' + m); });
  lines.push('');

  // ---- R-032：內容份量估算 ----
  buildContentSizeLines_(result.contentSize).forEach(function (line) { lines.push(line); });

  // ---- R-032：重複段落 ----
  var dupLines = buildDuplicateParagraphLines_(result.duplicateParagraphs);
  if (dupLines.length > 0) {
    lines.push('');
    dupLines.forEach(function (line) { lines.push(line); });
  }
  lines.push('');
  lines.push('檔案：' + result.file.fileName);
  if (result.file.folderName) lines.push('存放位置：輸出資料夾 ▸ ' + result.file.folderName);
  lines.push(result.file.replaced
    ? '這個主日原有的檔案已更新為最新版（連結不變，舊內容可在雲端硬碟的「版本記錄」找回）。'
    : '這個主日第一次產生，已新建檔案。');
  if ((result.file.duplicateCount || 0) > 0) {
    lines.push('⚠️ 同一個資料夾內還有 ' + result.file.duplicateCount
      + ' 份同名檔案，系統只更新最舊的一份；請人手整理多餘的檔案。');
  }
  lines.push(result.file.url);

  return lines;
}

/**
 * 用途：選單項目「檢查範本佔位符」的處理函式。唯讀，結果寫入
 *   `Diagnostics`。
 * Args: （無）
 * Returns:
 *   {void}
 */
function menuInspectTemplatePlaceholders_() {
  var ui = SpreadsheetApp.getUi();
  try {
    var report = inspectTemplatePlaceholders_();
    writeDiagnosticsReport_('範本佔位符檢查', buildTemplateInspectionLines_(report));

    var configuredCount = report.templates.filter(function (t) { return t.configured; }).length;
    if (configuredCount === 0) {
      ui.alert(
        '檢查範本佔位符',
        '尚未設定 Word 範本，請在 Config 填入範本檔案 ID。\n\n'
        + '三個設定鍵：\n'
        + report.templates.map(function (t) { return '　' + t.configKey + '（' + t.label + '）'; }).join('\n')
        + '\n\n（把範本 .docx 上載到雲端硬碟，開啟它，網址中間那一段就是檔案 ID。）\n\n'
        + '系統目前提供 ' + report.supportedValues.length + ' 個單值佔位符與 '
        + report.supportedLists.length + ' 個清單，完整清單已經寫入 Diagnostics 工作表。',
        ui.ButtonSet.OK
      );
      return;
    }

    var summary = report.templates.map(function (t) {
      if (!t.configured) return '　' + t.label + '：尚未設定範本檔案 ID';
      if (t.error) return '　' + t.label + '：讀取失敗（' + t.error + '）';
      return '　' + t.label + '：用到 ' + t.usedValues.length + ' 個單值、' + t.usedLists.length + ' 個清單；'
        + '範本用到但系統不提供 ' + t.unknownValues.length + ' 個；'
        + '系統不認得的條件標記或清單欄位 ' + (t.unknownConditions.length + t.unknownFields.length) + ' 個；'
        + '疑似被切斷 ' + t.broken.length + ' 個';
    });

    ui.alert(
      '檢查範本佔位符',
      summary.join('\n') + '\n\n完整對帳結果已寫入 Diagnostics 工作表。',
      ui.ButtonSet.OK
    );
  } catch (err) {
    logMenuError_('menuInspectTemplatePlaceholders_', err);
    ui.alert('檢查範本佔位符失敗', enrichAuthError_(err), ui.ButtonSet.OK);
  }
}
