/**
 * SheetUtils.gs
 *
 * 工作表存取的共用工具：確保工作表存在（ensureSheet_）、通用讀取
 * （readSheet_）、通用附加寫入（writeSheet_），型別正規化層
 * （normalizeBoolean_／normalizeText_／normalizeDate_／normalizeInt_），
 * 以及防止字串被 Sheets 當成公式求值的 sanitizeCellText_()。
 *
 * 型別正規化層存在的原因：Google Sheets 會自動把 `TRUE`／`FALSE` 正規化成
 * boolean、把日期形狀的字串正規化成 Date 物件，如果不處理，「本來想要字串
 * 卻拿到 Date」這類狀況會被靜靜當成正常值往下傳。readSheet_() 內部一律呼叫
 * 這四個函式，缺失或型別不符一律明確拋錯。
 */

'use strict';

// =====================================================================
// 型別警告收集——normalizeText_() 偵測到「文字欄位拿到 Date 物件」時，
// 不會拋錯（因為已經自動轉回文字、資料沒有遺失），但會記一筆警告在這裡，
// 由呼叫方（例如 Bootstrap.gs 的 initializeAllSheets_()）決定何時、以什麼
// 形式（通常是 writeDiagnosticsReport_()）呈現出來。
// =====================================================================

var SHEETUTILS_TYPE_WARNINGS_ = [];

/**
 * 用途：取得目前累積的型別警告清單。
 * Args: （無）
 * Returns:
 *   {{sheet:string, key:string, row:(number|null), message:string}[]}
 */
function getSheetUtilsTypeWarnings_() {
  return SHEETUTILS_TYPE_WARNINGS_.slice();
}

/**
 * 用途：清空型別警告清單（通常在警告已經寫進 Diagnostics 之後呼叫）。
 * Args: （無）
 * Returns:
 *   {void}
 */
function clearSheetUtilsTypeWarnings_() {
  SHEETUTILS_TYPE_WARNINGS_ = [];
}

// =====================================================================
// 型別正規化
// =====================================================================

/**
 * 用途：把儲存格值正規化成 boolean。
 * Args:
 *   v {*} 儲存格原始值。
 * Returns:
 *   {?boolean} 正規化後的值；空值（''／null／undefined）回 null，
 *     代表「未填」，不是 false。
 * Raises:
 *   Error 如果 v 不是 boolean、'TRUE'/'FALSE'（不分大小寫）、'是'/'否'、或空值。
 *     無法判斷時一律拋錯，不可以默默當 false。
 */
function normalizeBoolean_(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    var t = v.trim();
    var upper = t.toUpperCase();
    if (upper === 'TRUE') return true;
    if (upper === 'FALSE') return false;
    if (t === '是') return true;
    if (t === '否') return false;
  }
  throw new Error('normalizeBoolean_：無法判斷是否為 TRUE/FALSE，值＝' + JSON.stringify(v));
}

/**
 * 用途：把儲存格值正規化成文字。如果偵測到 Sheets 把本來的文字誤判成
 *   Date 物件，會用 Session.getScriptTimeZone() 轉回 yyyy-MM-dd 文字，
 *   並在 SHEETUTILS_TYPE_WARNINGS_ 記一筆警告（不會拋錯，因為資料沒有遺失）。
 * Args:
 *   v {*} 儲存格原始值。
 *   context {{sheet:string, key:string, row:number}=} 選填，只用來讓警告
 *     訊息講得出「哪一個工作表、哪一欄、第幾行」，不影響回傳值本身。
 * Returns:
 *   {string} 正規化後的文字；空值一律回 ''。
 * Raises:
 *   Error 如果 v 不是 string／number／boolean／Date／null／undefined。
 */
function normalizeText_(v, context) {
  if (v === null || v === undefined || v === '') return '';
  if (v instanceof Date) {
    var tz = Session.getScriptTimeZone();
    var formatted = Utilities.formatDate(v, tz, 'yyyy-MM-dd');
    SHEETUTILS_TYPE_WARNINGS_.push({
      sheet: (context && context.sheet) || '（未知工作表）',
      key: (context && context.key) || '（未知欄位）',
      row: (context && context.row) || null,
      message: '欄位本應為文字，但讀到 Date 物件（已自動轉回文字：' + formatted + '）。'
        + '請檢查這個儲存格是否被 Google Sheets 誤判成日期格式。'
    });
    return formatted;
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return v.trim();
  throw new Error('normalizeText_：無法處理的型別（' + (typeof v) + '），值＝' + String(v));
}

/**
 * 用途：把儲存格值正規化成 Date 物件。
 * Args:
 *   v {*} 儲存格原始值。
 * Returns:
 *   {?Date} 正規化後的 Date；空值回 null。
 * Raises:
 *   Error 如果 v 不是 Date 物件，也不是合法的 yyyy-MM-dd 字串（含格式對但
 *     日期不存在，例如 2026-13-40）。
 */
function normalizeDate_(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return v;
  if (typeof v === 'string') {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
    if (m) {
      var y = Number(m[1]);
      var mo = Number(m[2]);
      var d = Number(m[3]);
      var date = new Date(y, mo - 1, d);
      // JS 的 Date 建構子對超出範圍的月／日會自動進位（例如 13 月會變成
      // 下一年的 1 月），必須反查回去確認三個欄位真的對得上，否則
      // 「格式正確但日期不存在」的錯字會被靜靜接受成另一個日期。
      if (date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d) {
        return date;
      }
    }
  }
  throw new Error('normalizeDate_：不是 Date 物件、也不是合法的 yyyy-MM-dd 字串，值＝' + JSON.stringify(v));
}

/**
 * 用途：把儲存格值正規化成整數。
 * Args:
 *   v {*} 儲存格原始值。
 * Returns:
 *   {?number} 正規化後的整數；空值回 null。
 * Raises:
 *   Error 如果 v 不是空值，也不是合法整數（number 或整數形狀的字串）。
 */
function normalizeInt_(v) {
  if (v === null || v === undefined || v === '') return null;
  var n;
  if (typeof v === 'number') {
    n = v;
  } else if (typeof v === 'string') {
    var t = v.trim();
    if (t === '') return null;
    n = Number(t);
  } else {
    throw new Error('normalizeInt_：不是數字，值＝' + JSON.stringify(v));
  }
  if (!Number.isFinite(n) || Math.floor(n) !== n) {
    throw new Error('normalizeInt_：不是合法整數，值＝' + JSON.stringify(v));
  }
  return n;
}

/**
 * 用途：依 COLUMN_TYPES 的型別名稱，分派到對應的 normalize*_() 函式。
 *   readSheet_() 內部用這個函式逐欄正規化。
 * Args:
 *   type {string} COLUMN_TYPES 的其中一個值。
 *   raw {*} 儲存格原始值。
 *   context {{sheet:string, key:string, row:number}=} 選填，轉交給
 *     normalizeText_() 用來標註警告訊息。
 * Returns:
 *   {*} 正規化後的值，型別依 type 而定。
 * Raises:
 *   Error 如果 type 不是 COLUMN_TYPES 內任何一個已知值，或底層 normalize*_()
 *     函式拋錯（原樣往上拋）。
 */
function normalizeByType_(type, raw, context) {
  switch (type) {
    case COLUMN_TYPES.TEXT:
      return normalizeText_(raw, context);
    case COLUMN_TYPES.DATE:
      return normalizeDate_(raw);
    case COLUMN_TYPES.BOOLEAN:
      return normalizeBoolean_(raw);
    case COLUMN_TYPES.INT:
      return normalizeInt_(raw);
    default:
      throw new Error('normalizeByType_：未知的欄位型別「' + type + '」。');
  }
}

// =====================================================================
// 防止字串被當成公式求值
// =====================================================================

/**
 * 用途：防止字串被 Google Sheets 的 `setValues()`／`setValue()` 當成公式
 *   求值。凡是字串以 `=`／`+`／`-`／`@` 其中一個字元開頭，就在前面加一個
 *   半形單引號，強制 Sheets 當成純文字；其餘型別與不需要跳脫的字串一律
 *   原樣回傳。
 *
 *   ⚠️ 事故：「週報資料模型預覽」的區段標題 `'=== 基本資料 ==='` 經
 *   `writeDiagnosticsReport_()` 的 `setValues()` 寫入 Diagnostics 後，
 *   因為以 `=` 開頭，被 Sheets 當成公式求值，整格變成 `#ERROR!`。
 *   `setValues()`／`setValue()` 跟使用者在儲存格介面手動打字不一樣，
 *   沒有「這一欄是純文字格式」這道防線可以攔（`textFormatColumns` 只保護
 *   固定的欄，Diagnostics／AuditLog 這類每次內容都不一樣的欄位沒辦法
 *   預先鎖死格式）——凡是**系統自己組出來、經 `writeSheet_()` 整批寫入**
 *   的文字，尤其是 `Diagnostics`／`AuditLog`／`SendLog`（見
 *   docs/已知bug類型.md 事故六），一律要在寫入前經過這個函式。
 * Args:
 *   value {*} 任意值。
 * Returns:
 *   {*} 只有「字串、而且以 `=`／`+`／`-`／`@` 開頭」才會加上前導單引號；
 *     其餘型別（`number`／`boolean`／`Date`／`null`／`undefined`）與不需要
 *     跳脫的字串一律原樣回傳。
 */
function sanitizeCellText_(value) {
  if (typeof value !== 'string' || value.length === 0) return value;
  var firstChar = value.charAt(0);
  if (firstChar === '=' || firstChar === '+' || firstChar === '-' || firstChar === '@') {
    return "'" + value;
  }
  return value;
}

/**
 * 用途：把一封郵件的內文縮成 `SendLog.BODY_PREVIEW` 要存的摘要——去掉
 *   HTML 標籤、壓平連續空白、截到 `SEND_LOG_BODY_PREVIEW_CHARS` 個字元，
 *   最後再經 `sanitizeCellText_()`。**純函式。**
 *
 *   ⚠️ 存在理由：`DRY_RUN=TRUE` 之下如果只記收件人而不記內容，就沒有
 *   辦法在不真寄的情況下檢查電郵格式——而那正是試行模式最主要的用途。
 *
 *   ⚠️ 去 HTML 標籤不是為了美觀，是為了**讓人一眼看得出內容對不對**：
 *   原始 HTML 塞進一個儲存格只會看到一堆 `<td style=...>`，真正的文字
 *   淹沒在裡面。要看原始 HTML 的話有「預覽週報郵件內容」那個選單。
 *
 *   ⚠️ 被截斷時會在結尾加一句講明，不可以靜靜截走——看的人必須分得出
 *   「內文就是這麼短」與「後面還有，只是沒有存」。
 * Args:
 *   body {*} 郵件內文（HTML 或純文字皆可）。
 *   maxChars {number=} 選填，預設 `SEND_LOG_BODY_PREVIEW_CHARS`。
 * Returns:
 *   {*} 經 `sanitizeCellText_()` 處理過的字串；`body` 是空值時回空字串。
 */
function buildSendLogBodyPreview_(body, maxChars) {
  var text = String(body === null || body === undefined ? '' : body);
  if (!text) return '';

  var limit = Number(maxChars) > 0 ? Number(maxChars) : SEND_LOG_BODY_PREVIEW_CHARS;
  var plain = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (plain.length > limit) {
    plain = plain.slice(0, limit) + '…（內文較長，只存前 ' + limit + ' 個字元）';
  }
  return sanitizeCellText_(plain);
}

// =====================================================================
// 工作表存取
// =====================================================================

/**
 * 用途：讀現有的第 2 行機器鍵，和程式定義比較（獨立審查 A-10）。唯讀。
 *
 *   `BLANK`：新工作表（第 2 行全空白、沒有資料行）。
 *   `SAME`：完全相同。
 *   `TAIL_MISSING`：現有的鍵是定義的開頭一段，之後全空白（尾部加欄）。
 *   `CHANGED`：其他情況（次序不同、中間空白、多了或少了欄、第 2 行清空了但仍有資料）。
 * Args:
 *   sheet {Sheet}　def {{keys:string[]}} `COLUMNS` 的一項。
 * Returns:
 *   {{status:string, column:number, expected:string, actual:string}} 後三項只在不是 `SAME`／`BLANK` 時有意思：
 *     第一個不同的欄（1 起算）、那一欄應有的鍵（沒有就是空字串）、實際讀到的字。
 */
function compareSheetKeys_(sheet, def) {
  var keys = def.keys;
  var none = { status: 'BLANK', column: 0, expected: '', actual: '' };
  var maxRows = typeof sheet.getMaxRows === 'function' ? Number(sheet.getMaxRows()) : 2;
  if (maxRows < 2) return none;

  var width = Math.max(Number(sheet.getLastColumn()) || 0, keys.length);
  if (typeof sheet.getMaxColumns === 'function') width = Math.min(width, Number(sheet.getMaxColumns()) || width);
  var actual = sheet.getRange(2, 1, 1, width).getValues()[0].map(function (v) {
    return String(v === null || v === undefined ? '' : v).trim();
  });
  while (actual.length > 0 && !actual[actual.length - 1]) actual.pop();

  var at = function (status, i) {
    return { status: status, column: i + 1, expected: keys[i] || '', actual: actual[i] || '' };
  };
  if (actual.length === 0) return sheet.getLastRow() > 2 ? at('CHANGED', 0) : none;

  for (var i = 0; i < keys.length; i++) {
    if (actual[i] !== keys[i]) return at(i >= actual.length ? 'TAIL_MISSING' : 'CHANGED', i);
  }
  return actual.length > keys.length ? at('CHANGED', keys.length) : { status: 'SAME', column: 0, expected: '', actual: '' };
}

/**
 * 用途：欄位被改動過時要做甚麼（讀取、初始化、結構檢查共用同一句）。寫成函式延遲求值（載入次序）。
 * Args: （無）
 * Returns:
 *   {string}
 */
function changedColumnsAdvice_() {
  return '有人改動過這張工作表的欄位，請用版本記錄還原，不要按「初始化工作表」。';
}

/**
 * 用途：確保指定工作表存在，並且第 1／2 行標題正確、凍結前兩行、套用
 *   textFormatColumns 指定的純文字格式。冪等：已存在的工作表只會補回
 *   標題，不會清空第 3 行以後的資料。
 *
 *   ⚠️ 獨立審查 A-10：第 2 行機器鍵和程式定義對不上（不只是尾部欠欄）時，**第 1、2 行一格都不寫**，
 *   亦不套用欄位格式——無條件改寫會把移位的欄「蓋成正確」，之後讀寫全部錯欄而沒有人發現。
 * Args:
 *   ss {Spreadsheet} 目標試算表。
 *   sheetId {string} SHEETS／COLUMNS 共用的 key（例如 'BULLETIN_WEEKS'）。
 *   refused {Object[]=} 選填；被拒絕改寫時加一項 `{sheetId, sheetName, column, expected, actual}`。
 * Returns:
 *   {Sheet} 對應的工作表物件。
 * Raises:
 *   Error 如果 sheetId 不在 SHEETS／COLUMNS 定義內。
 */
function ensureSheet_(ss, sheetId, refused) {
  var name = SHEETS[sheetId];
  var def = COLUMNS[sheetId];
  if (!name || !def) {
    throw new Error('ensureSheet_：未知的 sheetId「' + sheetId + '」。');
  }

  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }

  var check = compareSheetKeys_(sheet, def);
  if (check.status === 'CHANGED') {
    if (refused) {
      refused.push({ sheetId: sheetId, sheetName: name, column: check.column, expected: check.expected, actual: check.actual });
    }
    return sheet;
  }

  sheet.getRange(1, 1, 1, def.headers.length).setValues([def.headers]);
  sheet.getRange(2, 1, 1, def.keys.length).setValues([def.keys]);
  sheet.getRange(1, 1, 2, def.headers.length).setFontWeight('bold');
  sheet.getRange(1, 1, 1, def.headers.length).setBackground('#d9d9d9');
  if (sheet.getFrozenRows() < 2) {
    sheet.setFrozenRows(2);
  }

  (def.textFormatColumns || []).forEach(function (key) {
    var colIndex = def.keys.indexOf(key) + 1;
    if (colIndex > 0) {
      var maxRows = Math.max(sheet.getMaxRows() - 2, 1);
      sheet.getRange(3, colIndex, maxRows, 1).setNumberFormat('@');
    }
  });

  return sheet;
}

/**
 * 用途：讀取指定工作表由第 3 行開始的資料，依 COLUMNS 定義做型別正規化。
 * Args:
 *   sheetName {string} 工作表名稱（即 SHEETS 內的其中一個值，例如
 *     'BulletinWeeks'）。
 * Returns:
 *   {Object[]} 陣列，每個元素是一個以機器鍵為 key 的物件。整行皆空白的
 *     資料列會被略過，不會出現在回傳結果內。
 * Raises:
 *   Error 如果工作表不存在，或第 2 行機器鍵與 COLUMNS 定義不符（代表工作表
 *     結構跑位，必須先重新執行「初始化工作表」），或任何一格的值無法正規化。
 */
function readSheet_(sheetName) {
  var sheetId = SHEET_ID_BY_NAME[sheetName];
  if (!sheetId) {
    throw new Error('readSheet_：未知的工作表名稱「' + sheetName + '」。');
  }
  // 2026-11-03（載入慢）：只在 withReadSheetMemo_() 的範圍之內，同一張工作表只讀一次（每次回一份新的拷貝）。
  if (READ_SHEET_MEMO_ && Object.prototype.hasOwnProperty.call(READ_SHEET_MEMO_, sheetName)) {
    return READ_SHEET_MEMO_[sheetName].map(function (r) { return Object.assign({}, r); });
  }
  var readStart = Date.now();
  var fresh = readSheetUncached_(sheetName, sheetId);
  recordReadSheetStat_(sheetName, Date.now() - readStart);
  if (READ_SHEET_MEMO_) READ_SHEET_MEMO_[sheetName] = fresh.map(function (r) { return Object.assign({}, r); });
  return fresh;
}

/**
 * 用途：2026-11-03：`readSheet_()` 的記憶（工作表名稱 → 讀到的資料）。`null`＝不在記憶範圍之內（預設）。
 *   ⚠️ 只在**一次執行之內、只讀的流程**用（填寫介面載入：apiBootstrap、apiLoadWeek、apiAutoImportWeek 的重新載入），
 *   不跨執行；範圍之內任何經 `writeSheet_()`／`setCellValueTextSafe_()` 的寫入都會清走全部記憶。
 */
var READ_SHEET_MEMO_ = null;

/**
 * 用途：2026-11-03：在 `fn` 執行期間記住 `readSheet_()` 讀過的工作表（同一張只讀一次）；完成（或拋錯）之後清走。
 *   巢狀呼叫時沿用外面那一份。
 * Args:
 *   fn {function(): *}
 * Returns:
 *   {*} `fn` 的回傳值。
 * Raises:
 *   `fn` 拋出的錯誤原樣拋出。
 */
function withReadSheetMemo_(fn) {
  if (READ_SHEET_MEMO_) return fn();
  READ_SHEET_MEMO_ = {};
  try {
    return fn();
  } finally {
    READ_SHEET_MEMO_ = null;
  }
}

/**
 * 2026-11-03（先量度後才改）：這一次載入讀了哪幾張週報工作表、各用多少毫秒。`null`＝不記錄（預設）。
 *   只給填寫介面的分段用時顯示，不影響任何判斷。
 */
var READ_SHEET_STATS_ = null;

/** 用途：開始記錄讀工作表的用時（見 READ_SHEET_STATS_）。Returns: {void} */
function beginReadSheetStats_() {
  READ_SHEET_STATS_ = { count: 0, ms: 0, bySheet: {} };
}

/**
 * 用途：記一次讀工作表的用時（沒有開始記錄就甚麼都不做）。
 * Args: sheetName {string}　ms {number}
 * Returns: {void}
 */
function recordReadSheetStat_(sheetName, ms) {
  if (!READ_SHEET_STATS_) return;
  READ_SHEET_STATS_.count++;
  READ_SHEET_STATS_.ms += ms;
  READ_SHEET_STATS_.bySheet[sheetName] = (READ_SHEET_STATS_.bySheet[sheetName] || 0) + ms;
}

/**
 * 用途：取出記錄並停止記錄，組成一句「其中」說明（最慢的三張）。純函式以外只讀 READ_SHEET_STATS_。
 * Returns:
 *   {?{label:string, ms:number}} 沒有記錄或者一次都沒有讀＝`null`。
 */
function takeReadSheetStatsNote_() {
  var s = READ_SHEET_STATS_;
  READ_SHEET_STATS_ = null;
  if (!s || s.count === 0) return null;
  var slowest = Object.keys(s.bySheet).sort(function (a, b) { return s.bySheet[b] - s.bySheet[a]; }).slice(0, 3)
    .map(function (name) { return name + ' ' + (s.bySheet[name] / 1000).toFixed(1); });
  return { label: '（其中讀週報試算表 ' + s.count + ' 次；最慢：' + slowest.join('、') + ' 秒）', ms: s.ms };
}

/** 2026-11-03：寫入工作表之後清走 `readSheet_()` 的記憶（在記憶範圍之內才有作用）。 */
function forgetReadSheetMemo_() {
  if (READ_SHEET_MEMO_) READ_SHEET_MEMO_ = {};
}

/**
 * R-061（2026-11-17）：`readRowsWithRowNo_()`（帶行號的讀法）要不要也記住讀過的工作表。預設不記，**只有儲存**
 *   （`saveWeekFromWebApp_()`）在指令碼鎖之內才打開——儲存一次要找同一個主日那一行好幾次（比對樂觀鎖、存版本……）。
 *   記憶放在 `READ_SHEET_MEMO_` 之內（鍵 `#rows:工作表名`），所以 `forgetReadSheetMemo_()` 一併清走；只在這個開關打開、
 *   而且 `READ_SHEET_MEMO_` 存在時才有作用。
 */
var READ_ROWS_MEMO_ON_ = false;

/**
 * 用途：R-061：在 `fn` 執行期間，`readSheet_()` 與 `readRowsWithRowNo_()` 都記住讀過的工作表（同一張只讀一次，
 *   直到有寫入——所有寫入路徑都要 `forgetReadSheetMemo_()`，bug class 3）。完成（或拋錯）之後還原開關。
 * Args:
 *   fn {function(): *}
 * Returns:
 *   {*} `fn` 的回傳值。
 * Raises:
 *   `fn` 拋出的錯誤原樣拋出。
 */
function withReadRowsMemo_(fn) {
  var previous = READ_ROWS_MEMO_ON_;
  READ_ROWS_MEMO_ON_ = true;
  try {
    return withReadSheetMemo_(fn);
  } finally {
    READ_ROWS_MEMO_ON_ = previous;
  }
}

/**
 * 用途：`readSheet_()` 真正讀工作表的部分（不經記憶）。
 * Args:
 *   sheetName {string}　sheetId {string}
 * Returns:
 *   {Object[]}
 * Raises:
 *   Error 同 `readSheet_()`。
 */
function readSheetUncached_(sheetName, sheetId) {
  var def = COLUMNS[sheetId];

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    throw new Error('readSheet_：找不到工作表「' + sheetName + '」，請先執行「初始化工作表」。');
  }

  var lastRow = sheet.getLastRow();
  var colCount = def.keys.length;
  if (lastRow < 2) {
    throw new Error('readSheet_：工作表「' + sheetName + '」連標題都不完整，請先執行「初始化工作表」。');
  }

  var actualKeys = sheet.getRange(2, 1, 1, colCount).getValues()[0];
  for (var i = 0; i < def.keys.length; i++) {
    if (String(actualKeys[i]).trim() !== def.keys[i]) {
      throw new Error(
        'readSheet_：工作表「' + sheetName + '」第 2 行機器鍵與程式定義不符（第 ' + (i + 1)
        + ' 欄，預期「' + def.keys[i] + '」，實際讀到「' + actualKeys[i] + '」）。'
        + (compareSheetKeys_(sheet, def).status === 'TAIL_MISSING'
          ? '只欠尾部的新欄位，請執行「初始化工作表」補上。'
          : changedColumnsAdvice_())
      );
    }
  }

  if (lastRow < 3) return [];

  var values = sheet.getRange(3, 1, lastRow - 2, colCount).getValues();
  var results = [];

  for (var r = 0; r < values.length; r++) {
    var row = values[r];
    var isBlank = row.every(function (cell) { return cell === '' || cell === null; });
    if (isBlank) continue;

    var obj = {};
    for (var c = 0; c < def.keys.length; c++) {
      var key = def.keys[c];
      var type = def.types[c];
      var raw = row[c];
      var context = { sheet: sheetName, key: key, row: r + 3 };
      try {
        obj[key] = normalizeByType_(type, raw, context);
      } catch (err) {
        throw new Error(
          'readSheet_：工作表「' + sheetName + '」第 ' + (r + 3) + ' 行、欄位「' + key
          + '」的值無法正規化：' + err.message
        );
      }
    }
    results.push(obj);
  }

  return results;
}

/**
 * 用途：把一批資料列附加寫入指定工作表的最後面（由現有資料的下一行開始），
 *   依 COLUMNS 定義的欄位順序寫入。不會刪除或覆寫任何既有資料列，符合
 *   「不刪行」的慣例。
 * Args:
 *   sheetName {string} 工作表名稱。
 *   rows {Object[]} 每個元素是以機器鍵為 key 的物件；缺少的鍵一律寫成
 *     空字串，值是 undefined／null 的鍵也一律寫成空字串。
 * Returns:
 *   {number} 實際寫入的資料列數（rows 是空陣列或未提供時回 0）。
 * Raises:
 *   Error 如果工作表不存在，或 rows 內含 COLUMNS 定義以外的機器鍵
 *     （代表呼叫方拼錯欄位名稱，寧可拋錯也不要靜靜寫進錯的欄）。
 */
function writeSheet_(sheetName, rows) {
  if (!rows || rows.length === 0) return 0;
  forgetReadSheetMemo_();

  var sheetId = SHEET_ID_BY_NAME[sheetName];
  if (!sheetId) {
    throw new Error('writeSheet_：未知的工作表名稱「' + sheetName + '」。');
  }
  var def = COLUMNS[sheetId];

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    throw new Error('writeSheet_：找不到工作表「' + sheetName + '」，請先執行「初始化工作表」。');
  }

  var values = rows.map(function (rowObj) {
    var unknownKeys = Object.keys(rowObj).filter(function (k) { return def.keys.indexOf(k) === -1; });
    if (unknownKeys.length > 0) {
      throw new Error(
        'writeSheet_：工作表「' + sheetName + '」不認識的機器鍵：' + unknownKeys.join('、')
      );
    }
    return def.keys.map(function (key) {
      var v = rowObj[key];
      return (v === undefined || v === null) ? '' : v;
    });
  });

  var startRow = Math.max(sheet.getLastRow() + 1, 3);
  // ⚠️ 一定要**先設純文字格式再寫值**。setValues() 會令 Google Sheets
  //    自作主張把 '42,150' 解讀成數字 42150；寫完之後再設 '@' 已經太遲，
  //    那時千分位逗號已經沒有了。見 docs/已知bug類型.md 事故二十八。
  applyTextFormatToRange_(sheet, def, startRow, values.length);
  sheet.getRange(startRow, 1, values.length, def.keys.length).setValues(values);
  return values.length;
}

/**
 * 用途：把某張工作表 `textFormatColumns` 列出的欄位，在指定的資料列範圍內
 *   設成純文字格式（`setNumberFormat('@')`）。
 *
 *   ⚠️ 呼叫時機一律是**寫值之前**。`ensureSheet_()` 建表時雖然已經設過
 *   一次，但那是按當時的 `getMaxRows()` 設的；資料長過那個範圍、或者
 *   工作表是舊版本升上來的，新行就沒有這道保護。所以每次寫入都補設。
 * Args:
 *   sheet {Sheet} 目標工作表。
 *   def {Object} `COLUMNS` 其中一項。
 *   startRow {number} 由第幾行開始（1 起算的真實行號）。
 *   numRows {number} 幾行。
 * Returns:
 *   {number} 實際設過格式的欄數。
 */
function applyTextFormatToRange_(sheet, def, startRow, numRows) {
  if (!sheet || !def || !numRows || numRows < 1) return 0;
  var keys = def.textFormatColumns || [];
  var done = 0;
  keys.forEach(function (key) {
    var colIndex = def.keys.indexOf(key) + 1;
    if (colIndex <= 0) return;
    sheet.getRange(startRow, colIndex, numRows, 1).setNumberFormat('@');
    done++;
  });
  return done;
}

/**
 * 用途：R-060：某一欄設計上是不是純文字（`COLUMNS.*.textFormatColumns`）。`setCellValueTextSafe_()` 與批次版本
 *   `setRowCellsTextSafe_()` **共用這一支**判斷，不可以兩處各寫一份（事故二十八：文字欄被試算表轉成數字）。
 * Args:
 *   def {Object} `COLUMNS` 其中一項。
 *   fieldKey {string} 機器鍵。
 * Returns:
 *   {boolean}
 */
function isTextFormatField_(def, fieldKey) {
  return Boolean(def) && (def.textFormatColumns || []).indexOf(fieldKey) !== -1;
}

/**
 * 用途：寫入單一格，如果那一欄設計上是純文字，先設格式再寫值。
 *
 *   ⚠️ 所有「一格一格寫」的地方都應該經這裡，不要直接 `setValue()`。
 *   直接寫的話，設計上是文字的欄位會被試算表偷偷轉成數字或日期。
 * Args:
 *   sheet {Sheet} 目標工作表。
 *   def {Object} `COLUMNS` 其中一項。
 *   rowNo {number} 真實行號。
 *   fieldKey {string} 機器鍵。
 *   value {*} 要寫的值。
 * Returns:
 *   {boolean} 找不到那一欄回 `false`。
 */
function setCellValueTextSafe_(sheet, def, rowNo, fieldKey, value) {
  forgetReadSheetMemo_();
  if (!sheet || !def) return false;
  var colIndex = def.keys.indexOf(fieldKey) + 1;
  if (colIndex <= 0) return false;
  var range = sheet.getRange(rowNo, colIndex, 1, 1);
  if (isTextFormatField_(def, fieldKey)) {
    range.setNumberFormat('@');
  }
  range.setValue(value);
  return true;
}

/**
 * 用途：R-060：寫回去也不會被試算表轉型的格值（`setRowCellsTextSafe_()` 合併相鄰兩段時，中間那幾格要原值寫回）。
 *
 *   ⚠️ 判斷從嚴，不確定就當作不安全（那兩段就不合併，各寫各的）：
 *   - 空白一律安全；
 *   - 純文字欄（`textFormatColumns`）只有空白才安全——數字或日期寫進純文字格會變成文字，反過來亦然；
 *   - 字串：含任何數字、開頭是 = + - @ '、或者是 TRUE／FALSE，都有機會被當成數字、日期、公式或布林而轉型
 *     （例如格式不是純文字的格子裏有一個用「'12」輸入的文字 '12'，原值寫回就變成數字 12），不安全；
 *   - 數字、布林、日期（讀出來已經是有型別的值）寫回去型別不變，安全。
 * Args:
 *   value {*} `getValues()` 讀出來的原始值。
 *   isTextColumn {boolean} 這一格所在的欄是不是純文字欄。
 * Returns:
 *   {boolean}
 */
function isRoundTripSafeCellValue_(value, isTextColumn) {
  if (value === '' || value === null) return true;
  if (value === undefined) return false;
  if (isTextColumn) return false;
  if (typeof value === 'string') {
    if (/\d/.test(value)) return false;
    if (/^[=+\-@']/.test(value)) return false;
    if (/^(true|false)$/i.test(value.trim())) return false;
    return true;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return true;
  return Object.prototype.toString.call(value) === '[object Date]';
}

/**
 * 用途：R-060：同一行的多個欄位一次寫入（`setCellValueTextSafe_()` 的批次版本）。
 *
 *   只寫**有改動的格**：欄位連續的合成一段，每一段先把其中屬於純文字欄的部分設成 '@'（與單格版本同一個判斷，
 *   `isTextFormatField_()`），再用一次 `setValues()` 寫值（先設格式再寫值，事故二十八）。
 *
 *   沒有列出的格一律不碰，唯一例外：呼叫方給了 `options.currentRow`（這一行 `getValues()` 的原始值）與 `options.maxGap`，
 *   兩段之間相隔不超過 `maxGap` 格，而且中間每一格的值都通過 `isRoundTripSafeCellValue_()`，就把中間那幾格用原值
 *   一併寫回，合成一段——「崇拜程序」三格與「崇拜人數」十二格之間隔着兩格沒有匯入的欄，這樣每個主日是一次寫入而不是兩次。
 *   中間有任何一格不安全就不合併。
 * Args:
 *   sheet {Sheet} 目標工作表。
 *   def {Object} `COLUMNS` 其中一項。
 *   rowNo {number} 真實行號。
 *   valuesByField {Object<string,*>} 機器鍵 → 要寫的值（呼叫方已經 `sanitizeCellText_()`）。不在 `def.keys` 的鍵略過
 *     （與單格版本回 `false` 一樣）。
 *   options {{currentRow:(Array|function():Array|undefined), maxGap:(number|undefined)}=} 見上。
 * Returns:
 *   {{segments:number, cells:number, gapCells:number}} 寫了幾段（＝`setValues()`／`setValue()` 的次數）、
 *     幾格有改動的、幾格是原值寫回的。
 */
function setRowCellsTextSafe_(sheet, def, rowNo, valuesByField, options) {
  forgetReadSheetMemo_();
  var out = { segments: 0, cells: 0, gapCells: 0 };
  if (!sheet || !def) return out;
  var opts = options || {};
  var currentRow = Array.isArray(opts.currentRow) ? opts.currentRow : null;
  // 給函式的話，真的要合併時才讀（獨立審查 C-10：要用寫入前一刻的值）。
  var readCurrentRow = typeof opts.currentRow === 'function' ? opts.currentRow : null;
  var maxGap = ((currentRow || readCurrentRow) && Number(opts.maxGap) > 0) ? Number(opts.maxGap) : 0;

  var cells = [];
  Object.keys(valuesByField || {}).forEach(function (fieldKey) {
    var colIndex = def.keys.indexOf(fieldKey) + 1;
    if (colIndex <= 0) return;
    cells.push({ col: colIndex, key: fieldKey, value: valuesByField[fieldKey], changed: true });
  });
  if (cells.length === 0) return out;
  cells.sort(function (a, b) { return a.col - b.col; });

  function gapCellsBetween(fromCol, toCol) {
    if (!currentRow) currentRow = readCurrentRow();
    var gap = [];
    for (var col = fromCol + 1; col < toCol; col++) {
      var key = def.keys[col - 1];
      var current = currentRow[col - 1];
      if (!isRoundTripSafeCellValue_(current, isTextFormatField_(def, key))) return null;
      gap.push({ col: col, key: key, value: current === null ? '' : current, changed: false });
    }
    return gap;
  }

  var segments = [];
  var segment = [cells[0]];
  for (var n = 1; n < cells.length; n++) {
    var prev = segment[segment.length - 1];
    var next = cells[n];
    var gapSize = next.col - prev.col - 1;
    var gap = [];
    if (gapSize > 0 && gapSize <= maxGap) gap = gapCellsBetween(prev.col, next.col);
    if (gapSize === 0 || (gap && gapSize <= maxGap)) {
      segment = segment.concat(gap || [], [next]);
    } else {
      segments.push(segment);
      segment = [next];
    }
  }
  segments.push(segment);

  segments.forEach(function (run) {
    // 先把這一段之內「有改動而且屬於純文字欄」的連續部分設成 '@'，再一次寫值。
    var k = 0;
    while (k < run.length) {
      if (!(run[k].changed && isTextFormatField_(def, run[k].key))) { k++; continue; }
      var m = k;
      while (m + 1 < run.length && run[m + 1].changed && isTextFormatField_(def, run[m + 1].key)) m++;
      sheet.getRange(rowNo, run[k].col, 1, m - k + 1).setNumberFormat('@');
      k = m + 1;
    }
    if (run.length === 1) {
      sheet.getRange(rowNo, run[0].col, 1, 1).setValue(run[0].value);
    } else {
      sheet.getRange(rowNo, run[0].col, 1, run.length).setValues([run.map(function (c) { return c.value; })]);
    }
    out.segments++;
    run.forEach(function (c) { if (c.changed) out.cells++; else out.gapCells++; });
  });
  return out;
}

/**
 * 用途：第二批測試修正 G23 補充：放指令碼鎖之前先 `SpreadsheetApp.flush()`，再放鎖。
 *
 *   Apps Script 會把試算表的寫入暫存起來，批次寫出；官方建議放鎖之前先 flush，否則下一個
 *   拿到鎖的執行，有機會讀到上一個執行仍未寫出的舊值——鎖就白拿了。D12 起專案內只有
 *   `withScriptLock_()`（src/ScriptLock.gs）拿指令碼鎖，最外層一律經這裏放鎖。
 *
 *   ⚠️ 複審修正：這一支在呼叫方的 finally 之內執行。以前 flush 拋錯會原樣拋出，蓋走 try 段
 *   本來的結果——例如發佈加寄出其實已經做完，回應卻變成 ok:false，幹事會再做一次。現在 flush
 *   的錯誤只記 `ErrorLog`（`FLUSH_FAILED`），不拋出；鎖照放，主結果照原樣回傳。
 *   揀「只記 ErrorLog、不在畫面講」的理由：flush 只是提早寫出，執行結束時 Apps Script 本來就會
 *   寫出暫存；這一刻 flush 失敗多數是一時的服務錯誤，在發佈結果加一句「記錄可能未寫好」會令幹事
 *   以為要再做一次（正正是要避免的事）。IT 看 ErrorLog 便知道要核對那一次的記錄。
 *   `appendErrorLog_()` 自己失敗亦不會拋出。
 * Args:
 *   lock {Lock} `LockService.getScriptLock()` 拿到、已經 `tryLock()` 成功的鎖。
 * Returns:
 *   {void}
 * Raises:
 *   （無）flush 的錯誤記入 ErrorLog；`releaseLock()` 本身拋錯則原樣拋出。
 */
function flushAndReleaseLock_(lock) {
  try {
    SpreadsheetApp.flush();
  } catch (flushErr) {
    appendErrorLog_({
      source: ERROR_LOG_SOURCE.SERVER,
      functionName: 'flushAndReleaseLock_',
      errorCode: 'FLUSH_FAILED',
      message: '放指令碼鎖之前 SpreadsheetApp.flush() 失敗（鎖照樣放了，主動作的結果照原樣回傳）：'
        + ((flushErr && flushErr.message) ? flushErr.message : String(flushErr))
    });
  }
  lock.releaseLock();
}
