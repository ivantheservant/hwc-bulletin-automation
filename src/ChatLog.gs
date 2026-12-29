/**
 * ChatLog.gs
 *
 * AI 助手第一階段（B 組）：`ChatCommandLog` 的讀寫，以及「自動收件期間的操作人」。
 *
 *   一批指令一行總結（`LINE_NO` 是 0：狀態、提交人、檔案、內容摘要），之後每行指令各一行。
 *   「同一批不可以執行兩次」「還原批次」「最近的批次」都以這張表為準，不靠 Script Property（bug class 36）。
 *
 * ⚠️ 確認碼不寫入這張表。`CHANGES_JSON` 只由系統產生，記下改動之前和之後的值。
 */

'use strict';

/** 一行指令或一批的狀態。「週報現況」、畫面、電郵都用同一套字眼。 */
var CHAT_STATUS_ = Object.freeze({
  READY: '可以執行', SAME: '不用改', BAD: '不合格', CONFLICT: '有矛盾', ANSWER: '查詢結果',
  RUNNING: '執行中', DONE: '已執行', FAILED: '失敗', STOPPED: '未執行', WAITING: '等候確認', PARTIAL: '未完成',
  OPEN: '需要處理', BROKEN: '中斷'
});

/** 一格最多 50,000 字；改動記錄放不下就不記，並講明不可以自動還原。 */
var CHAT_LOG_CELL_LIMIT_ = 45000;

/**
 * 自動收件期間的操作人（已核對在「可以修改」名單內的檔案擁有人）。觸發器沒有登入者，AuditLog、版本記錄、
 * 事奉覆寫要記得是誰提交的。
 * ⚠️ 專案規則不准全域狀態，這是刻意的例外，理由與 `SCRIPT_LOCK_DEPTH_`（src/ScriptLock.gs）相同：它描述的正是
 *    「這一次執行」，每次執行由頭開始都是空字串。只准本檔案讀寫；`google.script.run` 叫不到底線結尾的函式。
 */
var CHAT_ACTOR_EMAIL_ = '';

/**
 * 用途：現在代表哪一位提交人執行；不在自動收件之內一律是空字串。
 * Args: （無）
 * Returns:
 *   {string}
 */
function chatActorEmail_() {
  return CHAT_ACTOR_EMAIL_;
}

/**
 * 用途：以提交人的身分執行 `fn`，之後一定還原。這裏再核對一次提交人在「可以修改」名單內。
 * Args:
 *   email {string} 檔案擁有人。　fn {function():*}
 * Returns:
 *   {*} `fn()` 的結果。
 * Raises:
 *   Error（`code:'FORBIDDEN'`）提交人不可以修改；`fn()` 的錯誤原樣拋出。
 */
function withChatActor_(email, fn) {
  if (!isChatEditor_(email)) {
    var err = new Error('提交人不在填寫介面「可以修改」的名單內。');
    err.code = 'FORBIDDEN';
    throw err;
  }
  var previous = CHAT_ACTOR_EMAIL_;
  CHAT_ACTOR_EMAIL_ = String(email).trim().toLowerCase();
  try {
    return fn();
  } finally {
    CHAT_ACTOR_EMAIL_ = previous;
  }
}

/**
 * 用途：一個電郵是不是填寫介面「可以修改」的用戶（與填寫介面同一支 `webAppRoleForEmail_()`）。
 * Args:
 *   email {string}
 * Returns:
 *   {boolean}
 */
function isChatEditor_(email) {
  return webAppRoleForEmail_(email,
    getConfigTextList_(CONFIG_KEYS.WEBAPP_ALLOWED_EMAILS, ''),
    getConfigTextList_(CONFIG_KEYS.WEBAPP_VIEWER_EMAILS, ''),
    getEffectiveEmail_()) === WEBAPP_ROLE_.EDIT;
}

/**
 * 用途：毫秒 → 給人看的時間（Config `SYS_TIMEZONE`）。
 * Args:
 *   ms {number=} 省略＝現在。
 * Returns:
 *   {string} yyyy-MM-dd HH:mm:ss。
 */
function chatTimeText_(ms) {
  return Utilities.formatDate(ms ? new Date(ms) : new Date(), getConfig_(CONFIG_KEYS.SYS_TIMEZONE, 'Pacific/Auckland'), 'yyyy-MM-dd HH:mm:ss');
}

/**
 * 用途：讀全部指令紀錄（帶 `__rowNo`，次序＝加入次序）。
 * Args: （無）
 * Returns:
 *   {Object[]}
 * Raises:
 *   Error 工作表不存在（未按「初始化工作表」）。
 */
function readChatLog_() {
  return readRowsWithRowNo_(SHEETS.CHAT_COMMAND_LOG);
}

/**
 * 用途：只取每一批的總結行（`LINE_NO` 是 0）。純函式。
 * Args:
 *   log {Object[]} `readChatLog_()` 的結果。
 * Returns:
 *   {Object[]}
 */
function chatLogHeads_(log) {
  return (log || []).filter(function (r) { return Number(r.LINE_NO) === 0; });
}

/**
 * 用途：這個主日未用過的批次編號：B1 用過就改為 B1-2、B1-3……。純函式。
 * Args:
 *   log {Object[]}　isoDate {string}　id {string} 指令寫的編號。
 * Returns:
 *   {string}
 */
function uniqueChatBatchId_(log, isoDate, id) {
  var used = chatLogHeads_(log).filter(function (r) { return r.SERVICE_DATE === isoDate; }).map(function (r) { return r.BATCH_ID; });
  if (used.indexOf(id) === -1) return id;
  var n = 2;
  while (used.indexOf(id + '-' + n) !== -1) n++;
  return id + '-' + n;
}

/**
 * 用途：這一批是否已經處理過：同一個主日、同一個原批次編號、內容相同。純函式。
 * Args:
 *   log {Object[]}　batch {Object} 批次。　hash {string} `chatBatchHash_()`。
 * Returns:
 *   {?Object} 之前那一批的總結行；沒有回 `null`。
 */
function findChatTwin_(log, batch, hash) {
  return chatLogHeads_(log).filter(function (r) {
    return r.SERVICE_DATE === batch.isoDate && r.SOURCE_BATCH_ID === batch.id && r.CONTENT_HASH === hash;
  })[0] || null;
}

/**
 * 用途：在 `ChatCommandLog` 加入幾行，並回傳每一行的行號（之後更新狀態用）。
 * Args:
 *   rows {Object[]} 以機器鍵為 key。用戶輸入的文字在這裏統一經 `sanitizeCellText_()`。
 * Returns:
 *   {number[]} 行號。
 */
function appendChatLogRows_(rows) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.CHAT_COMMAND_LOG);
  if (!sheet) throw new Error('找不到工作表「' + SHEETS.CHAT_COMMAND_LOG + '」，請先執行「初始化工作表」。');
  var first = Math.max(sheet.getLastRow() + 1, 3);
  writeSheet_(SHEETS.CHAT_COMMAND_LOG, rows.map(chatLogSafeRow_));
  return rows.map(function (r, i) { return first + i; });
}

/**
 * 用途：更新紀錄的一行。
 * Args:
 *   rowNo {number}　values {Object} 只含要改的機器鍵。
 * Returns:
 *   {void}
 */
function updateChatLogRow_(rowNo, values) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.CHAT_COMMAND_LOG);
  setRowCellsTextSafe_(sheet, COLUMNS.CHAT_COMMAND_LOG, rowNo,
    chatLogSafeRow_(Object.assign({ UPDATED_AT: chatTimeText_() }, values)));
}

/**
 * 用途：紀錄的文字一律防止被當成公式；改動記錄由系統產生（JSON，以「[」開頭），不處理。純函式。
 * Args:
 *   row {Object}
 * Returns:
 *   {Object}
 */
function chatLogSafeRow_(row) {
  var out = {};
  Object.keys(row).forEach(function (k) {
    out[k] = (k === 'CHANGES_JSON' || k === 'LINE_NO') ? row[k] : sanitizeCellText_(String(row[k] === null || row[k] === undefined ? '' : row[k]));
  });
  return out;
}

/**
 * 用途：改動記錄 → JSON；太長就回空字串（呼叫方要講明不可以自動還原）。純函式。
 * Args:
 *   changes {Object[]}
 * Returns:
 *   {string}
 */
function chatChangesJson_(changes) {
  if (!changes || changes.length === 0) return '';
  var json = JSON.stringify(changes);
  return json.length > CHAT_LOG_CELL_LIMIT_ ? '' : json;
}

/**
 * 用途：最近幾批的結果，由新至舊。不包括電郵、檔案 ID。純函式。
 * Args:
 *   log {Object[]}　limit {number}
 * Returns:
 *   {{at:string, batchId:string, isoDate:string, status:string, reply:string, fileName:string, operator:string}[]}
 */
function listRecentChatBatches_(log, limit) {
  return chatLogHeads_(log).slice(-limit).reverse().map(function (r) {
    return { at: r.UPDATED_AT, batchId: r.BATCH_ID, isoDate: r.SERVICE_DATE, status: r.STATUS, reply: r.REPLY,
      fileName: r.FILE_NAME, operator: r.OPERATOR };
  });
}
