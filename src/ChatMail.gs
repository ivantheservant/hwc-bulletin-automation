/**
 * ChatMail.gs
 *
 * AI 助手第一階段（B 組）：寄給提交人自己的電郵（處理結果、Word 預覽）。
 *
 *   ⚠️ 只寄給提交人，不可以有其他收件人、副本。寄出只經全系統唯一的 `sendEmailAllowlisted_()`，所以照樣受
 *      `DRY_RUN`（總開關）和 Config `EMAIL_ALLOWLIST` 限制。
 *   ⚠️ `SendLog` 的 `SERVICE_DATE` 留空、`ROSTER_VERSION_USED` 記 `AI_ASSISTANT`，狀態以 `CHAT_` 開頭：
 *      「下一個要寄的主日」、星期一流程和不變量 I04 都不可以把它當成一次週報寄出。
 */

'use strict';

/** AI 助手的 SendLog 標記。 */
var CHAT_SEND_LOG_TAG_ = 'AI_ASSISTANT';

/**
 * 用途：判斷一行 `SendLog` 是不是 AI 助手寄給提交人的電郵。純函式。
 * Args:
 *   row {Object}
 * Returns:
 *   {boolean}
 */
function isChatSendLogRow_(row) {
  return String((row && row.ROSTER_VERSION_USED) || '').trim() === CHAT_SEND_LOG_TAG_;
}

/**
 * 用途：寄一封電郵給提交人。
 * Args:
 *   email {string} 提交人（呼叫方已核對在「可以修改」名單內；這裏再核對一次）。
 *   subject {string}　body {string}　attachments {Blob[]=}
 * Returns:
 *   {{sent:boolean, message:string}} `message` 是沒有寄出的原因；寄出就是空字串。不拋錯。
 */
function sendChatSelfMail_(email, subject, body, attachments) {
  var status = 'CHAT_SENT';
  var error = '';
  var dryRun = isDryRun_();
  if (!isValidEmailShape_(email) || !isChatEditor_(email)) return { sent: false, message: '提交人不在「可以修改」的名單內' };
  if (dryRun) {
    status = 'CHAT_DRY_RUN';
    error = '現時是測試模式，沒有寄出電郵';
  } else {
    try {
      var message = { to: email, subject: subject, body: body };
      if (attachments && attachments.length) message.attachments = attachments;
      var outcome = sendEmailAllowlisted_(message, 'sendChatSelfMail_');
      if (!outcome.sent) { status = 'CHAT_NOT_ALLOWED'; error = '提交人的電郵不在寄送名單內，沒有寄出'; }
    } catch (err) {
      status = 'CHAT_FAILED';
      error = '電郵寄不出：' + ((err && err.message) ? err.message : String(err));
    }
  }
  try {
    writeSendLogRows_([{
      TIMESTAMP: new Date(), SERVICE_DATE: '', RECIPIENT_EMAIL: sanitizeCellText_(email), SUBJECT: sanitizeCellText_(subject),
      STATUS: status, DRY_RUN: dryRun, ROSTER_VERSION_USED: CHAT_SEND_LOG_TAG_, ERROR: sanitizeCellText_(error),
      // 確認碼不寫入紀錄。
      BODY_PREVIEW: buildSendLogBodyPreview_(hideChatCodes_(body))
    }]);
  } catch (logErr) {
    appendErrorLog_({ source: ERROR_LOG_SOURCE.SERVER, functionName: 'sendChatSelfMail_', errorCode: 'CHAT_SEND_LOG_FAILED',
      message: (logErr && logErr.message) ? logErr.message : String(logErr) });
  }
  return { sent: error === '', message: error };
}

/**
 * 用途：把文字內的確認碼略去（紀錄、「週報現況」、給 AI 改正的內容用）。純函式。
 * Args:
 *   text {*}
 * Returns:
 *   {string}
 */
function hideChatCodes_(text) {
  return String(text === null || text === undefined ? '' : text)
    .replace(/([確确][認认][碼码][^\d０-９\n]{0,8})[0-9０-９]{4}(?![0-9０-９-])/g, '$1（已略去）')
    .replace(/([內内]容\s*[=＝]\s*)[0-9０-９]{4}(?![0-9０-９-])(?=\s*(?:[｜|]|$))/g, '$1（已略去）');
}

/**
 * 用途：一批的結果寫成文字（畫面〔複製結果〕與結果電郵共用）。純函式。
 * Args:
 *   plan {Object} `planChatBatch_()` 的結果（執行之後）。
 *   options {{fileName:string=, withCode:boolean=, checked:boolean=}=} `withCode`＝顯示確認碼（只限畫面和寄給提交人的電郵）；
 *     `checked`＝只核對過、未執行。
 * Returns:
 *   {string[]}
 */
function chatResultLines_(plan, options) {
  var o = options || {};
  var sourceId = plan.id;
  var lines = [(o.checked ? '核對結果（未執行）' : '執行結果') + '｜批次 ' + plan.logId
    + (plan.logId !== sourceId ? '（指令寫 ' + sourceId + '，這個編號已經用過）' : '') + '｜主日 ' + (plan.isoDate || '（不正確）')];
  if (o.fileName) lines.push('檔案：' + o.fileName);
  if (plan.error) lines.push('整批沒有執行：' + plan.error);
  plan.rows.forEach(function (r) {
    lines.push('第 ' + r.no + ' 行｜' + r.status + '｜' + r.action + (r.reply ? '｜' + r.reply : ''));
    if (r.confirmCode && o.withCode) lines.push('　確認碼 ' + r.confirmCode + '（' + CHAT_CONFIRM_HOURS_ + ' 小時內有效）。確定要做，請用新的批次編號，把同一行再提交一次，並加上「確認碼=' + r.confirmCode + '」');
    (r.lines || []).forEach(function (l) { lines.push('　' + l); });
    var problem = [CHAT_STATUS_.BAD, CHAT_STATUS_.CONFLICT, CHAT_STATUS_.FAILED, CHAT_STATUS_.STOPPED].indexOf(r.status) !== -1;
    if (problem && r.raw) lines.push('　原指令：' + r.raw);
  });
  return o.withCode ? lines : lines.map(hideChatCodes_);
}

/**
 * 用途：把一批的結果寄給提交人。
 * Args:
 *   email {string}　plan {Object}　status {string} 整批的狀態。　fileName {string}
 * Returns:
 *   {{sent:boolean, message:string}}
 */
function sendChatResultMail_(email, plan, status, fileName) {
  var body = chatResultLines_(plan, { fileName: fileName, withCode: true }).concat(['',
    '不合格或沒有執行的項目，請改正之後用新的批次編號再提交。「失敗」和「需要處理」的項目可能已經寫入一部分，請照該行的說明處理；其餘未列為「已執行」的項目，沒有改動週報。',
    '這封電郵只寄給提交人，請不要把確認碼轉交其他人。']).join('\n');
  return sendChatSelfMail_(email, congregationName_() + '週報 AI 助手：' + (plan.isoDate || '主日不正確') + ' 批次 ' + plan.logId + '　' + status, body);
}
