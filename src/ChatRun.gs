/**
 * ChatRun.gs
 *
 * AI 助手第一階段（B 組）：執行已核對的指令，以及填寫介面〔貼上指令（AI 助手）〕用的 api。
 *
 *   ・拿到指令碼鎖之後**重新讀資料、重新核對**，才執行；和畫面上看到的核對結果不同就不執行。
 *   ・寫入只經現有函式：`saveWeekFromWebApp_()`、`fetchFromRosterForWebApp_()`。不直接寫週報的工作表。
 *   ・每一批開始之前先寫「執行中」。中途停了（超過時間上限）就不會重做，之後標明「中斷」。
 *   ・寫入之後再讀一次核對，不靠儲存函式回報。
 *
 * 確認碼：`更新事奉名單` 會取消其他人改過的名字，所以分兩步。確認碼只在畫面和寄給提交人的電郵顯示；存放在
 *   Script Property（遺失了只是要再取一次），不寫入工作表和「週報現況」。
 */

'use strict';

/** 確認碼有效多少小時、最多可以試多少次。 */
var CHAT_CONFIRM_HOURS_ = 24;
var CHAT_CONFIRM_MAX_TRIES_ = 3;
var CHAT_CONFIRM_PREFIX_ = 'CHAT_CONFIRM_';
/** 〔最近的批次〕與「週報現況」列出多少批。 */
var CHAT_RECENT_LIMIT_ = 10;

/**
 * 用途：一次執行最多用多少秒（Config `CHAT_TIME_BUDGET_SEC`；最多 240，令單次執行不會超過 5 分鐘）。
 * Args: （無）
 * Returns:
 *   {number} 毫秒。
 */
function chatTimeBudgetMs_() {
  var sec = Number(getConfig_(CONFIG_KEYS.CHAT_TIME_BUDGET_SEC, '180'));
  if (!(sec > 0)) sec = 180;
  return Math.min(sec, 240) * 1000;
}

/**
 * 用途：確認碼的存放位置（每個主日、每位提交人、每個動作一個）。純函式。
 */
function chatConfirmKey_(isoDate, action, email) {
  return CHAT_CONFIRM_PREFIX_ + chatHash_([isoDate, action, String(email || '').trim().toLowerCase()].join('|'));
}

/**
 * 用途：讀現時有效的確認碼。
 * Args:
 *   isoDate {string}　action {string}　email {string}
 * Returns:
 *   {?{code:string, impact:string, tries:number}}
 */
function readChatConfirm_(isoDate, action, email) {
  var raw = readTimedScriptProperty_(chatConfirmKey_(isoDate, action, email), CHAT_CONFIRM_HOURS_ * 3600);
  try { return raw ? JSON.parse(raw) : null; } catch (err) { return null; }
}

/**
 * 用途：核對確認碼；正確就即時作廢（只可以用一次）。影響和發出確認碼時不同，亦當作不正確。
 * Args:
 *   isoDate {string}　action {string}　email {string}　code {string} 指令寫的 4 個數字。　impact {string} 影響的摘要。
 * Returns:
 *   {{ok:boolean, reason:string, reissue:boolean}} `reissue`＝要發新的確認碼。
 */
function checkChatConfirm_(isoDate, action, email, code, impact) {
  var key = chatConfirmKey_(isoDate, action, email);
  var saved = readChatConfirm_(isoDate, action, email);
  if (!saved) return { ok: false, reason: '沒有有效的確認碼（可能已經過期或者用過），這是新的確認碼', reissue: true };
  if (saved.impact !== impact) return { ok: false, reason: '會更改的崗位和之前列出的不同，請重新看清楚；這是新的確認碼', reissue: true };
  if (saved.code !== code) {
    saved.tries = Number(saved.tries || 0) + 1;
    if (saved.tries >= CHAT_CONFIRM_MAX_TRIES_) {
      deleteTimedScriptProperty_(key);
      return { ok: false, reason: '確認碼不正確，已經試了 ' + saved.tries + ' 次，這個確認碼已作廢；請重新提交一次，取得新的確認碼', reissue: false };
    }
    writeTimedScriptProperty_(key, JSON.stringify(saved));
    return { ok: false, reason: '確認碼不正確，沒有執行', reissue: false };
  }
  deleteTimedScriptProperty_(key);
  return { ok: true, reason: '', reissue: false };
}

/**
 * 用途：發出一個新的 4 位確認碼。
 * Args:
 *   isoDate {string}　action {string}　email {string}　impact {string}
 * Returns:
 *   {string}
 */
function issueChatConfirm_(isoDate, action, email, impact) {
  var code = String(1000 + Math.floor(Math.random() * 9000));
  writeTimedScriptProperty_(chatConfirmKey_(isoDate, action, email), JSON.stringify({ code: code, impact: impact, tries: 0 }));
  return code;
}

/**
 * 用途：執行一批（要在指令碼鎖之內）。會先寫紀錄，再逐步執行。
 * Args:
 *   plan {Object} `planChatBatch_()` 剛剛在同一個鎖之內核對的結果；會填上每行的結果。
 *   ctx {{email:string, fileId:string=, fileName:string=, late:function():boolean}} `late()`＝時間不夠，不再開始新的一步。
 * Returns:
 *   {string} 整批的狀態（`CHAT_STATUS_`）。
 */
function executeChatBatch_(plan, ctx) {
  var S = CHAT_STATUS_;
  if (!scriptLockHeldInThisExecution_()) throw new Error('executeChatBatch_：要在指令碼鎖之內執行。');
  plan.rows.forEach(function (r) { if (r.status === S.READY) r.status = S.RUNNING; });
  openChatBatchLog_(plan, ctx, S.RUNNING);
  runChatBatchSteps_(plan, ctx);
  return closeChatBatch_(plan);
}

/**
 * 用途：在紀錄加入一批（總結行＋每行指令）。
 * Args:
 *   plan {Object} 會填上 `headRowNo` 和每行的 `rowNo`。　ctx {Object}　status {string}
 * Returns:
 *   {void}
 */
function openChatBatchLog_(plan, ctx, status) {
  var F = CHAT_FIELDS_;
  var base = { BATCH_ID: plan.logId, SOURCE_BATCH_ID: plan.id, SERVICE_DATE: plan.isoDate, SUBMITTED_BY: ctx.email, OPERATOR: plan.operator,
    FILE_ID: ctx.fileId || '', FILE_NAME: ctx.fileName || '', CONTENT_HASH: plan.hash, UPDATED_AT: chatTimeText_() };
  var rows = [Object.assign({ LINE_NO: 0, ACTION: '', STATUS: status, REPLY: plan.error }, base)].concat(plan.rows.map(function (r) {
    return Object.assign({ LINE_NO: r.no, ACTION: r.action, FIELD: r.fields[F.TARGET], WAS_VALUE: r.fields[F.WAS],
      CONTENT: r.code ? '確認碼（已略去）' : r.fields[F.CONTENT], SOURCE_TEXT: hideChatCodes_(r.fields[F.SOURCE_TEXT] || ''),
      STATUS: r.status, REPLY: hideChatCodes_(r.reply) }, base);
  }));
  var nos = appendChatLogRows_(rows);
  plan.headRowNo = nos[0];
  plan.rows.forEach(function (r, i) { r.rowNo = nos[i + 1]; });
  SpreadsheetApp.flush();                                  // 超過時間上限時，未寫出的內容會失去。
}

/**
 * 用途：逐步執行狀態是「執行中」的行：填寫或還原（一次儲存）→ 更新事奉名單 → 電郵。
 * Args:
 *   plan {Object}　ctx {Object}
 * Returns:
 *   {void}
 */
function runChatBatchSteps_(plan, ctx) {
  var A = CHAT_ACTIONS_;
  var S = CHAT_STATUS_;
  [{ actions: [A.FILL], run: runChatFill_ }, { actions: [A.RESTORE], run: runChatRestore_ },
    { actions: [A.ROSTER], run: runChatRoster_ }, { actions: [A.MAIL], run: runChatMailWord_ }].forEach(function (step, i) {
    var rows = plan.rows.filter(function (r) { return r.status === S.RUNNING && step.actions.indexOf(r.action) !== -1; });
    if (rows.length === 0) return;
    if (ctx.late()) {
      rows.forEach(function (r) { r.status = S.PARTIAL; r.reply = '這次時間不夠，未開始，下次繼續'; });
    } else {
      try {
        step.run(plan, rows, ctx);
      } catch (err) {
        var message = enrichAuthError_(err);
        rows.forEach(function (r) { r.status = S.FAILED; r.reply = '執行失敗：' + message.replace(/\s*\n\s*/g, ' '); });
        appendErrorLog_({ source: ERROR_LOG_SOURCE.SERVER, functionName: 'runChatBatchSteps_', errorCode: (err && err.code) || 'CHAT_STEP_FAILED',
          message: 'AI 助手批次 ' + plan.logId + '（' + plan.isoDate + '）執行失敗：' + message, detail: buildErrorDetail_(err) });
      }
    }
    rows.forEach(function (r) {
      updateChatLogRow_(r.rowNo, { STATUS: r.status, REPLY: hideChatCodes_(r.reply), CHANGES_JSON: chatChangesJson_(r.logged) });
    });
  });
}

/**
 * 用途：由各行的狀態得出整批的狀態，寫入總結行和 AuditLog。
 * Args:
 *   plan {Object}
 * Returns:
 *   {string}
 */
function closeChatBatch_(plan) {
  var status = chatBatchStatus_(plan.rows);
  var done = plan.rows.filter(function (r) { return r.status === CHAT_STATUS_.DONE; }).length;
  plan.status = status;
  plan.summary = '共 ' + plan.rows.length + ' 行；' + countChatStatuses_(plan.rows);
  updateChatLogRow_(plan.headRowNo, { STATUS: status, REPLY: plan.summary });
  if (done > 0) {
    appendAuditLog_({ action: 'CHAT_COMMAND_EXECUTED', sheetName: SHEETS.CHAT_COMMAND_LOG, rowKey: plan.isoDate + '#' + plan.logId,
      newValue: '執行 ' + done + ' 行', notes: 'AI 助手指令；逐格改動由各個儲存函式另外記錄。' });
  }
  return status;
}

/**
 * 用途：各行狀態 → 整批狀態。純函式。
 * Args:
 *   rows {Object[]} `{status}`。
 * Returns:
 *   {string}
 */
function chatBatchStatus_(rows) {
  var S = CHAT_STATUS_;
  function has(list) { return rows.some(function (r) { return list.indexOf(r.status) !== -1; }); }
  if (has([S.PARTIAL])) return S.PARTIAL;
  if (has([S.FAILED, S.BROKEN])) return S.FAILED;
  if (has([S.WAITING])) return S.WAITING;
  if (has([S.BAD, S.CONFLICT, S.STOPPED])) return S.OPEN;
  return S.DONE;
}

/**
 * 用途：「已執行 2 行、不合格 1 行」這種摘要。純函式。
 */
function countChatStatuses_(rows) {
  var count = {};
  rows.forEach(function (r) { count[r.status] = (count[r.status] || 0) + 1; });
  return Object.keys(count).map(function (s) { return s + ' ' + count[s] + ' 行'; }).join('、');
}

/**
 * 用途：把幾個欄位經 `saveWeekFromWebApp_()` 一次寫入，然後讀回核對。
 * Args:
 *   isoDate {string}
 *   fields {{key:string, before:string, after:string}[]}
 *   dutyEdits {Object[]=} 事奉格（還原才有）。
 * Returns:
 *   {{snapshotId:string, wrong:Object<string,boolean>}} `snapshotId` 是這次儲存之前的版本；`wrong`＝讀回來和要寫的不同的欄位。
 */
function saveChatFields_(isoDate, fields, dutyEdits) {
  forgetReadSheetMemo_();
  var row = findBulletinWeekRow_(readSheet_(SHEETS.BULLETIN_WEEKS), isoDate);
  var payload = { isoDate: isoDate, week: {}, baseWeek: {}, lastSavedAt: canonicalSaveToken_(row ? row.LAST_SAVED_AT : null) };
  fields.forEach(function (f) { payload.week[f.key] = f.after; payload.baseWeek[f.key] = f.before; });
  if (dutyEdits && dutyEdits.length) { payload.dutyEdits = dutyEdits; payload.payloadVersion = SAVE_PAYLOAD_VERSION_; }
  var known = {};
  groupWeekSnapshots_(readSheet_(SHEETS.WEEK_SNAPSHOTS), isoDate).forEach(function (g) { known[g.snapshotId] = true; });

  saveWeekFromWebApp_(payload);

  forgetReadSheetMemo_();
  var fresh = groupWeekSnapshots_(readSheet_(SHEETS.WEEK_SNAPSHOTS), isoDate).filter(function (g) { return !known[g.snapshotId]; })[0];
  var now = findBulletinWeekRow_(readSheet_(SHEETS.BULLETIN_WEEKS), isoDate) || {};
  var wrong = {};
  fields.forEach(function (f) { if (chatValueText_(now[f.key]) !== chatValueText_(f.after)) wrong[f.key] = true; });
  return { snapshotId: fresh ? fresh.snapshotId : '', wrong: wrong };
}

/** 用途：執行「填寫欄位」：同一批全部欄位一次儲存。見 `runChatBatchSteps_()`。 */
function runChatFill_(plan, rows) {
  var saved = saveChatFields_(plan.isoDate, rows.map(function (r) { return r.change; }));
  rows.forEach(function (r) {
    r.logged = [{ type: 'FIELD', key: r.change.key, before: r.change.before, after: r.change.after, snapshotId: saved.snapshotId }];
    if (saved.wrong[r.change.key]) { r.status = CHAT_STATUS_.FAILED; r.reply = r.change.label + '：儲存之後核對，內容和指令不同，請在填寫介面查看'; return; }
    r.status = CHAT_STATUS_.DONE;
  });
}

/** 用途：執行「還原批次」：欄位和事奉覆寫一次儲存。見 `runChatBatchSteps_()`。 */
function runChatRestore_(plan, rows) {
  var row = rows[0];
  var back = row.change;
  var saved = saveChatFields_(plan.isoDate, back.fields, back.dutyBack.map(function (d) {
    return d.after ? { postId: d.postId, slotIndex: d.slotIndex, name: d.after } : { postId: d.postId, slotIndex: d.slotIndex, name: '', followRoster: true };
  }));
  row.logged = back.fields.map(function (f) { return { type: 'FIELD', key: f.key, before: f.before, after: f.after, snapshotId: saved.snapshotId }; })
    .concat(back.dutyBack.map(function (d) { return { type: 'DUTY', postId: d.postId, slotIndex: d.slotIndex, label: d.label, before: d.before, after: d.after }; }));
  var wrong = back.fields.filter(function (f) { return saved.wrong[f.key]; });
  row.status = wrong.length ? CHAT_STATUS_.FAILED : CHAT_STATUS_.DONE;
  if (wrong.length) row.reply = '還原之後核對，這些欄位和預期不同，請在填寫介面查看：' + wrong.map(function (f) { return f.label; }).join('、');
}

/** 用途：執行「更新事奉名單」：先核對確認碼，才把列出的崗位改回跟隨職事表。見 `runChatBatchSteps_()`。 */
function runChatRoster_(plan, rows, ctx) {
  var row = rows[0];
  var items = row.change.duty;
  var impact = chatHash_(JSON.stringify(items));
  if (row.code) {
    var check = checkChatConfirm_(plan.isoDate, row.action, ctx.email, row.code, impact);
    if (!check.ok) {
      row.reply = check.reason;
      row.status = check.reissue ? CHAT_STATUS_.WAITING : CHAT_STATUS_.BAD;
      if (check.reissue) row.confirmCode = issueChatConfirm_(plan.isoDate, row.action, ctx.email, impact);
      return;
    }
  } else {
    row.status = CHAT_STATUS_.WAITING;
    row.reply = '未更改。以下 ' + items.length + ' 個崗位在介面改過的名字會取消，改回職事表的名字；確認碼見畫面或電郵';
    row.confirmCode = issueChatConfirm_(plan.isoDate, row.action, ctx.email, impact);
    return;
  }
  var result = fetchFromRosterForWebApp_(plan.isoDate, items.map(function (d) { return { postId: d.postId, slotIndex: d.slotIndex }; }));
  row.logged = items.map(function (d) { return { type: 'DUTY', postId: d.postId, slotIndex: d.slotIndex, label: d.label, before: d.bulletinName, after: '' }; });
  forgetReadSheetMemo_();
  var left = getRosterFetchCandidates_(plan.isoDate).rows.length;
  row.status = left > 0 ? CHAT_STATUS_.FAILED : CHAT_STATUS_.DONE;
  row.reply = left > 0 ? '更新之後仍有 ' + left + ' 個崗位和職事表不同，請在填寫介面查看' : '已把 ' + result.clearedCount + ' 個崗位改回職事表的名字';
}

/** 用途：執行「電郵給我」：用現有函式產生 Word，寄給提交人；不更新雲端硬碟的最新 Word。見 `runChatBatchSteps_()`。 */
function runChatMailWord_(plan, rows, ctx) {
  var row = rows[0];
  var word = generateBulletinDocx_(plan.isoDate);
  if (!word.ok) { row.status = CHAT_STATUS_.FAILED; row.reply = '未能產生 Word：' + (word.message || '原因不明'); return; }
  var mail = sendChatSelfMail_(ctx.email, congregationName_() + '週報 ' + plan.isoDate + '（草稿預覽）',
    '附件是 ' + plan.isoDate + ' 的週報 Word 預覽，由 AI 助手指令（批次 ' + plan.logId + '）要求。這是草稿，不是正式發佈的版本。', [word.blob]);
  row.status = mail.sent ? CHAT_STATUS_.DONE : CHAT_STATUS_.STOPPED;
  row.reply = mail.sent ? '已把 Word 預覽寄給提交人' : mail.message;
}

// =====================================================================
// 填寫介面〔貼上指令（AI 助手）〕
// =====================================================================

/**
 * 用途：核對結果的指紋：執行之前重新核對，和畫面上看到的不同就不執行。純函式。
 */
function chatPlanFingerprint_(planned) {
  return chatHash_(JSON.stringify(planned.batches.map(function (b) {
    return [b.id, b.logId, b.isoDate, b.error, b.hash, b.rows.map(function (r) { return [r.no, r.action, r.status, r.reply, r.change]; })];
  })));
}

/**
 * 用途：給畫面的內容（不含崗位 ID、欄位機器鍵、檔案 ID）。純函式。
 * Args:
 *   planned {{batches:Object[]}}　checked {boolean} true＝只核對過。
 * Returns:
 *   {{batches:Object[], readyCount:number, answerCount:number, fingerprint:string, resultText:string}}
 */
function describeChatPlan_(planned, checked) {
  var ready = 0;
  var answers = 0;
  var batches = planned.batches.map(function (b) {
    b.rows.forEach(function (r) { if (r.status === CHAT_STATUS_.READY) ready++; if (r.status === CHAT_STATUS_.ANSWER) answers++; });
    return { id: b.logId, sourceId: b.id, isoDate: b.isoDate, operator: b.operator, error: b.error, status: b.status || '',
      rows: b.rows.map(function (r) {
        return { no: r.no, action: r.action, status: r.status, reply: r.reply, lines: r.lines || [], sourceText: r.fields[CHAT_FIELDS_.SOURCE_TEXT] || '',
          confirmCode: r.confirmCode || '' };
      }) };
  });
  return { batches: batches, readyCount: ready, answerCount: answers, fingerprint: chatPlanFingerprint_(planned),
    // 〔複製結果〕是貼回 Gemini 用的，所以略去確認碼；確認碼只在畫面顯示。
    resultText: planned.batches.map(function (b) { return chatResultLines_(b, { checked: checked }).join('\n'); }).join('\n\n') };
}

/**
 * 用途：〔核對〕貼上的指令。**唯讀。**
 * Args:
 *   text {string} 貼上的文字。
 * Returns:
 *   {{ok:boolean, data:Object, error?:Object}} `data` 見 `describeChatPlan_()`。
 */
function apiCheckChatCommand(text) {
  return withApiResult_(function () {
    return describeChatPlan_(planChatText_(limitChatText_(text)), true);
  }, { functionName: 'apiCheckChatCommand', argsSummary: '字數=' + String(text || '').length });
}

/**
 * 用途：〔執行〕貼上的指令。拿到鎖之後重新核對；和畫面上的核對結果不同就一行都不執行。
 * Args:
 *   text {string}　fingerprint {string} 核對時的指紋。
 * Returns:
 *   {{ok:boolean, data:Object, error?:Object}} `data` 加 `message`。
 */
function apiRunChatCommand(text, fingerprint) {
  return withApiResult_(function () { return runChatPaste_(limitChatText_(text), String(fingerprint || '')); },
    { functionName: 'apiRunChatCommand', argsSummary: '字數=' + String(text || '').length });
}

/**
 * 用途：貼上的文字太長就拒絕（一批最多 60 行，幾萬字已經足夠）。純函式。
 * Raises:
 *   Error 超過 100,000 字。
 */
function limitChatText_(text) {
  var t = String(text === null || text === undefined ? '' : text);
  if (t.length > 100000) throw new Error('貼上的文字太長，請只貼上由「#指令」至「#完」的部分。');
  return t;
}

/**
 * 用途：`apiRunChatCommand()` 的實作。
 * Args:
 *   text {string}　fingerprint {string}
 * Returns:
 *   {Object}
 * Raises:
 *   Error（`code:'CHAT_PLAN_CHANGED'`）核對之後資料或指令有改動；`LOCK_TIMEOUT`。都沒有寫入任何內容。
 */
function runChatPaste_(text, fingerprint) {
  var started = new Date().getTime();
  var email = getCallerEmail_();
  return withScriptLock_('apiRunChatCommand', SAVE_LOCK_WAIT_MS_, function () {
    forgetReadSheetMemo_();
    clearConfigCache_();
    var planned = planChatText_(text);
    if (planned.batches.length === 0) throw new Error('找不到指令。請由「#指令」複製到「#完」，再貼一次。');
    if (chatPlanFingerprint_(planned) !== fingerprint) {
      var changed = new Error('核對之後，指令或者週報的資料有改動，所以沒有執行。請重新按〔核對〕，看過結果再執行。');
      changed.code = 'CHAT_PLAN_CHANGED';
      throw changed;
    }
    var ctx = { email: email, late: function () { return new Date().getTime() - started > chatTimeBudgetMs_(); } };
    var ran = 0;
    var notes = [];
    planned.batches.forEach(function (batch, i) {
      if (batch.error) return;
      var plan = batch;
      if (i > 0) {
        // 前一批可能改了同一個主日，所以用最新的資料再核對；「原本=」不再相同的行會變成不合格，不會執行。
        forgetReadSheetMemo_();
        plan = planChatBatch_(extractChatBatches_(text)[i], readChatLog_());
        planned.batches[i] = plan;
        if (plan.error) return;
      }
      var status = executeChatBatch_(plan, ctx);
      if (status === CHAT_STATUS_.PARTIAL) {
        plan.rows.forEach(function (r) {
          if (r.status !== CHAT_STATUS_.PARTIAL) return;
          r.status = CHAT_STATUS_.STOPPED;
          r.reply = '這次時間不夠，未執行；請用新的批次編號再提交這一行';
          updateChatLogRow_(r.rowNo, { STATUS: r.status, REPLY: r.reply });
        });
        status = closeChatBatch_(plan);
      }
      ran++;
      var mail = sendChatResultMail_(email, plan, status, '');
      if (!mail.sent) notes.push('批次 ' + plan.logId + ' 的結果電郵沒有寄出：' + mail.message);
    });
    markChatStatusDirty_();
    var out = describeChatPlan_(planned, false);
    out.message = ran === 0 ? '沒有執行任何指令。' : planned.batches.filter(function (b) { return b.status; }).map(function (b) {
      return '批次 ' + b.logId + '：' + b.status + '（' + b.summary + '）';
    }).join('；') + '。';
    out.notes = notes;
    return out;
  }, function () {
    throw buildLockTimeoutError_(SAVE_LOCK_WAIT_MS_, '指令仍在畫面上，請稍等再按〔執行〕。');
  });
}

/**
 * 用途：〔最近的批次〕。**唯讀。** 確認碼只顯示給取得它的那一位提交人。
 * Args: （無）
 * Returns:
 *   {{ok:boolean, data:{batches:Object[]}, error?:Object}}
 */
function apiListChatBatches() {
  return withApiResult_(function () {
    var email = getCallerEmail_();
    var log = readChatLog_();
    var heads = chatLogHeads_(log).slice(-CHAT_RECENT_LIMIT_).reverse();
    return { batches: heads.map(function (h) {
      var saved = h.STATUS === CHAT_STATUS_.WAITING && String(h.SUBMITTED_BY).toLowerCase() === String(email).toLowerCase()
        ? readChatConfirm_(h.SERVICE_DATE, CHAT_ACTIONS_.ROSTER, email) : null;
      return { at: h.UPDATED_AT, id: h.BATCH_ID, isoDate: h.SERVICE_DATE, status: h.STATUS, reply: h.REPLY, fileName: h.FILE_NAME, operator: h.OPERATOR,
        confirmCode: saved ? saved.code : '',
        rows: h.BATCH_ID ? log.filter(function (r) { return Number(r.LINE_NO) > 0 && r.SERVICE_DATE === h.SERVICE_DATE && r.BATCH_ID === h.BATCH_ID; })
          .map(function (r) { return { no: r.LINE_NO, action: r.ACTION, field: r.FIELD, status: r.STATUS, reply: r.REPLY }; }) : [] };
    }) };
  }, { functionName: 'apiListChatBatches' });
}
