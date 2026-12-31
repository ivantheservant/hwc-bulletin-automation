/**
 * ChatRun.gs
 *
 * AI 助手第一階段（B 組）：執行已核對的指令，以及填寫介面〔貼上指令（AI 助手）〕用的 api。
 *
 *   ・拿到指令碼鎖之後**重新讀資料、重新核對**，才執行；和畫面上看到的核對結果不同就不執行。
 *   ・寫入只經填寫介面用的現有函式（見 src/ChatActions.gs 檔頭）。不直接寫週報的工作表。
 *   ・每一批開始之前先寫「執行中」。中途停了（超過時間上限）就不會重做，之後標明「中斷」。
 *   ・寫入之後再讀一次核對，不靠儲存函式回報。
 *
 * 確認碼：寄給其他人、發佈，以及一次過改變整個主日或其他人改動的動作（`chatActionSpecs_()` 的 `confirm`）分兩步。
 *   確認碼只在畫面和寄給提交人的電郵顯示；存放在
 *   Script Property（遺失了只是要再取一次），不寫入工作表和「週報現況」。
 */

'use strict';

/** 確認碼有效多少小時、最多可以試多少次。 */
var CHAT_CONFIRM_HOURS_ = 24;
var CHAT_CONFIRM_MAX_TRIES_ = 3;
var CHAT_CONFIRM_PREFIX_ = 'CHAT_CONFIRM_';
/** 〔最近的批次〕與「週報現況」列出多少批。 */
var CHAT_RECENT_LIMIT_ = 10;

/** 紀錄內一行查詢答案最多多少字。 */
var CHAT_LOG_ANSWER_LIMIT_ = 4000;
/** 這些狀態的紀錄，回覆第二行起是逐項的內容：查詢的答案、等候確認的影響。 */
var CHAT_LINED_STATUSES_ = Object.freeze(['查詢結果', '等候確認']);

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
  if (saved.impact !== impact) return { ok: false, reason: '影響和之前列出的不同，請重新看清楚；這是新的確認碼', reissue: true };
  if (saved.code !== code) {
    saved.tries = Number(saved.tries || 0) + 1;
    if (saved.tries >= CHAT_CONFIRM_MAX_TRIES_) {
      deleteTimedScriptProperty_(key);
      return { ok: false, reason: '確認碼不正確，已經試了 ' + saved.tries + ' 次，這個確認碼已作廢；請重新提交一次，取得新的確認碼', reissue: false };
    }
    writeTimedScriptProperty_(key, JSON.stringify(saved));
    return { ok: false, reason: '確認碼不正確，沒有執行；還可以試 ' + (CHAT_CONFIRM_MAX_TRIES_ - saved.tries) + ' 次；請看畫面或電郵內的 4 個數字', reissue: false };
  }
  deleteTimedScriptProperty_(key);
  // 刪不到就不執行，否則同一個確認碼可以再用一次。
  if (readChatConfirm_(isoDate, action, email)) return { ok: false, reason: '系統暫時記不到這個確認碼已經用過，所以沒有執行；請稍後用新的批次編號再提交', reissue: false };
  return { ok: true, reason: '', reissue: false };
}

/**
 * 用途：發出一個新的 4 位確認碼。
 * Args:
 *   isoDate {string}　action {string}　email {string}　impact {string}
 * Returns:
 *   {string} 空字串＝存不到，不可以用。
 */
function issueChatConfirm_(isoDate, action, email, impact) {
  var code = String(1000 + Math.floor(Math.random() * 9000));
  writeTimedScriptProperty_(chatConfirmKey_(isoDate, action, email), JSON.stringify({ code: code, impact: impact, tries: 0 }));
  var saved = readChatConfirm_(isoDate, action, email);
  return saved && saved.code === code ? code : '';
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
 * 用途：寫入紀錄的回覆。查詢的答案和等候確認的影響一併寫入，否則自動收件而又沒有結果電郵（測試模式）時，沒有地方看得到。純函式。
 * Args:
 *   row {Object} 一行指令。
 * Returns:
 *   {string} 查詢、等候確認＝第一行是回覆，之後每行一項；太長就截斷並寫明。
 */
function chatLoggedReply_(row) {
  if (CHAT_LINED_STATUSES_.indexOf(row.status) === -1 || !row.lines || row.lines.length === 0) return row.reply;
  var text = [row.reply].concat(row.lines).join('\n');
  return text.length > CHAT_LOG_ANSWER_LIMIT_ ? text.slice(0, CHAT_LOG_ANSWER_LIMIT_) + '\n（餘下的略去，請在填寫介面查看）' : text;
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
      CONTENT: chatLoggedContent_(r), SOURCE_TEXT: hideChatCodes_(r.fields[F.SOURCE_TEXT] || ''),
      STATUS: r.status, REPLY: hideChatCodes_(chatLoggedReply_(r)) }, base);
  }));
  var nos = appendChatLogRows_(rows);
  plan.headRowNo = nos[0];
  plan.rows.forEach(function (r, i) { r.rowNo = nos[i + 1]; });
  SpreadsheetApp.flush();                                  // 超過時間上限時，未寫出的內容會失去。
}

/**
 * 用途：紀錄「內容」一格：連同位置、立坐、收件人、附件；確認碼一律略去。純函式。
 */
function chatLoggedContent_(row) {
  var F = CHAT_FIELDS_;
  var parts = [hideChatCodes_(row.fields[F.CONTENT] || '')].concat([F.POSITION, F.POSTURE, F.RECIPIENT, F.ATTACH].filter(function (k) { return row.fields[k]; })
    .map(function (k) { return k + '=' + row.fields[k]; }));
  return parts.filter(Boolean).join('｜');
}

/**
 * 用途：逐步執行狀態是「執行中」的行。
 * Args:
 *   plan {Object}　ctx {Object}
 * Returns:
 *   {void}
 */
function runChatBatchSteps_(plan, ctx) {
  var A = CHAT_ACTIONS_;
  var S = CHAT_STATUS_;
  var specs = chatActionSpecs_();
  var saves = Object.keys(specs).filter(function (name) { return specs[name].save; });
  // 次序：先寫入（同一批一次儲存），再匯入、版本、特別崇拜，然後才製作檔案；發佈和寄出排最後。
  [{ actions: saves, run: runChatSave_ }].concat([A.RESTORE, A.ROSTER, A.IMPORT, A.RESTORE_VERSION, A.RESET, A.SPECIAL_ADD, A.SPECIAL_SOURCE, A.SPECIAL_CANCEL,
    A.FILE, A.MAIL, A.PUBLISH, A.SEND].map(function (name) { return { actions: [name], run: specs[name].run }; })).forEach(function (step) {
    var rows = plan.rows.filter(function (r) { return r.status === S.RUNNING && step.actions.indexOf(r.action) !== -1; });
    if (rows.length === 0) return;
    if (ctx.late()) {
      rows.forEach(function (r) { r.status = S.PARTIAL; r.reply = '這次時間不夠，未開始，下次繼續'; });
    } else {
      try {
        var passed = rows.filter(function (r) { return !specs[r.action].confirm || passChatConfirm_(plan, r, ctx); });
        if (passed.length) {
          // 和填寫介面的儲存一樣：工作表結構落後就不寫。
          if (specs[passed[0].action].edits || specs[passed[0].action].noWeek) assertSheetSchemaUpToDate_('執行指令');
          step.run(plan, passed, ctx);
        }
      } catch (err) {
        var message = enrichAuthError_(err);
        explainChatFailure_(plan, rows.filter(function (r) { return r.status === S.RUNNING; }), err);
        appendErrorLog_({ source: ERROR_LOG_SOURCE.SERVER, functionName: 'runChatBatchSteps_', errorCode: (err && err.code) || 'CHAT_STEP_FAILED',
          message: 'AI 助手批次 ' + plan.logId + '（' + plan.isoDate + '）執行失敗：' + message, detail: buildErrorDetail_(err) });
      }
    }
    rows.forEach(function (r) {
      noteChatLogRow_(plan, r.rowNo, { STATUS: r.status, REPLY: hideChatCodes_(chatLoggedReply_(r)), CHANGES_JSON: chatChangesJson_(r.logged) });
    });
  });
}

/**
 * 用途：更新紀錄的一行；寫不到就再試一次，仍然不行就記在 `plan.logProblem`，不拋錯。
 *   ⚠️ 這時週報可能已經更改，所以不可以因為紀錄寫不到就只回覆一句錯誤，令人以為沒有做過。
 * Args:
 *   plan {Object}　rowNo {number}　values {Object}
 * Returns:
 *   {void}
 */
function noteChatLogRow_(plan, rowNo, values) {
  for (var i = 0; i < 2; i++) {
    try { updateChatLogRow_(rowNo, values); return; } catch (err) { /* 再試一次 */ }
  }
  plan.logProblem = true;
}

/** 用途：錯誤 → 給同工看的原因；技術內容只留在 ErrorLog。純函式。 */
function chatReasonText_(err) {
  var message = enrichAuthError_(err).replace(/\s*\n\s*/g, ' ');
  return /[\u4e00-\u9fff]/.test(message) ? message : 'Google 服務暫時沒有回應，或者出現未知的問題';
}

/**
 * 用途：一個步驟中途出錯：逐行寫明有沒有寫入，以及下一步。經儲存寫入的行會讀回核對；其他動作不能逐項核對，就寫明怎樣查。
 * Args:
 *   plan {Object}　rows {Object[]} 仍然是「執行中」的行。　err {Error}
 * Returns:
 *   {void} 已經寫入的行會記下改動，令「還原批次」可以還原。
 */
function explainChatFailure_(plan, rows, err) {
  var A = CHAT_ACTIONS_;
  var again = '請稍後用新的批次編號再提交';
  var reason = chatReasonText_(err);
  rows.forEach(function (r) {
    r.status = CHAT_STATUS_.FAILED;
    var after = '';
    if (chatActionSpecs_()[r.action].save && r.change) {
      var written = isChatChangeWritten_(plan.isoDate, r.change);
      if (written) r.logged = [r.change.first && r.change.first !== r.no ? { type: 'WITH', no: r.change.first } : chatChangeRecord_(r.change, '')];
      after = written === null ? '未能核對有沒有寫入，請先用「' + A.QUERY_WEEK + '」查看，再決定要不要提交'
        : (written ? '這一項已經寫入週報，不用再提交；要取消可以用「' + A.RESTORE + '」' : '這一項沒有寫入；' + again);
    } else if (r.action === A.PUBLISH || r.action === A.SEND) {
      after = '可能已經發佈或者寄出一部分。不要立即再提交，請先用「' + A.QUERY_PUBLISH + '」和寄送紀錄核對';
    } else if (r.action === A.FILE || r.action === A.MAIL) {
      after = '週報內容沒有更改；' + again;
    } else {
      after = '可能已經做了一部分。請先用「' + A.QUERY_WEEK + '」核對；更改之前的內容在「' + A.QUERY_VERSIONS + '」';
    }
    r.reply = '執行失敗：' + reason + '。' + after;
  });
}

/**
 * 用途：一項改動現在是不是已經在工作表。只讀，不拋錯。
 * Args:
 *   isoDate {string}　change {Object} 欄位或事奉人員的改動。
 * Returns:
 *   {?boolean} `null`＝讀不到。
 */
function isChatChangeWritten_(isoDate, change) {
  try {
    forgetReadSheetMemo_();
    if (change.duty) return chatActiveOverride_(change.isoDate, change.postId, change.slotIndex) === change.after;
    var now = findBulletinWeekRow_(readSheet_(SHEETS.BULLETIN_WEEKS), isoDate);
    return now ? chatValueText_(now[change.key]) === chatValueText_(change.after) : null;
  } catch (err) {
    return null;
  }
}

/** 用途：一項改動 → 紀錄用的格式（還原批次用）。純函式。 */
function chatChangeRecord_(c, snapshotId) {
  return c.duty ? { type: 'DUTY', isoDate: c.isoDate, postId: c.postId, slotIndex: c.slotIndex, label: c.slotName, before: c.before, after: c.after }
    : { type: 'FIELD', key: c.key, before: c.before, after: c.after, snapshotId: snapshotId };
}

/**
 * 用途：要確認碼的動作：沒有寫確認碼，或者確認碼不正確，就不執行，並回覆影響（`row.lines`）和新的確認碼。
 * Args:
 *   plan {Object}　row {Object}　ctx {Object}
 * Returns:
 *   {boolean} true＝可以執行。
 */
function passChatConfirm_(plan, row, ctx) {
  var check = row.code ? checkChatConfirm_(plan.isoDate, row.action, ctx.email, row.code, row.impact) : { ok: false, reason: '', reissue: true };
  if (check.ok) return true;
  row.status = check.reissue ? CHAT_STATUS_.WAITING : CHAT_STATUS_.BAD;
  row.reply = check.reason || '仍未執行。請看清楚以下影響；確認碼見畫面或電郵';
  if (!check.reissue) return false;
  row.confirmCode = issueChatConfirm_(plan.isoDate, row.action, ctx.email, row.impact);
  if (!row.confirmCode) {
    row.status = CHAT_STATUS_.FAILED;
    row.reply = '沒有執行：系統暫時存不到確認碼。請稍後用新的批次編號再提交';
  }
  return false;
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
  var partly = plan.rows.filter(function (r) { return r.status === CHAT_STATUS_.OPEN; });
  var done = plan.rows.filter(function (r) { return r.status === CHAT_STATUS_.DONE; }).length + partly.length;
  plan.status = status;
  // 只做了一部分的，在總結寫明：〔最近的批次〕和「週報現況」只顯示總結。
  plan.summary = '共 ' + plan.rows.length + ' 行；' + countChatStatuses_(plan.rows) + partly.map(function (r) { return '；第 ' + r.no + ' 行' + r.reply; }).join('');
  noteChatLogRow_(plan, plan.headRowNo, { STATUS: status, REPLY: plan.summary });
  if (done > 0) {
    try {
      appendAuditLog_({ action: 'CHAT_COMMAND_EXECUTED', sheetName: SHEETS.CHAT_COMMAND_LOG, rowKey: plan.isoDate + '#' + plan.logId,
        newValue: '執行 ' + done + ' 行', notes: 'AI 助手指令；逐格改動由各個儲存函式另外記錄。' });
    } catch (err) {
      plan.logProblem = true;
    }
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
  if (has([S.BAD, S.CONFLICT, S.STOPPED, S.OPEN])) return S.OPEN;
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
 * 用途：把幾個欄位和事奉格經 `saveWeekFromWebApp_()` 一次寫入，然後讀回核對。
 * Args:
 *   isoDate {string}
 *   fields {{key:string, before:string, after:string}[]}
 *   duties {{isoDate:string, postId:string, slotIndex:number, after:string, edit:Object}[]=} `isoDate` 不是這個主日的，當作「下週事奉」。
 * Returns:
 *   {{snapshotId:string, wrong:Object<string,boolean>}} `snapshotId` 是這次儲存之前的版本；`wrong`＝讀回來和要寫的不同的項目
 *     （欄位機器鍵，或者 `chatDutyKey_()`）。
 */
function saveChatFields_(isoDate, fields, duties) {
  forgetReadSheetMemo_();
  var row = findBulletinWeekRow_(readSheet_(SHEETS.BULLETIN_WEEKS), isoDate);
  var payload = { isoDate: isoDate, week: {}, baseWeek: {}, lastSavedAt: canonicalSaveToken_(row ? row.LAST_SAVED_AT : null) };
  fields.forEach(function (f) { payload.week[f.key] = f.after; payload.baseWeek[f.key] = f.before; });
  var all = duties || [];
  var mine = all.filter(function (d) { return d.isoDate === isoDate; });
  var next = all.filter(function (d) { return d.isoDate !== isoDate; });
  if (all.length) payload.payloadVersion = SAVE_PAYLOAD_VERSION_;
  if (mine.length) payload.dutyEdits = mine.map(function (d) { return d.edit; });
  if (next.length) payload.nextWeekDutyEdits = next.map(function (d) { return d.edit; });
  var known = {};
  groupWeekSnapshots_(readSheet_(SHEETS.WEEK_SNAPSHOTS), isoDate).forEach(function (g) { known[g.snapshotId] = true; });

  saveWeekFromWebApp_(payload);

  forgetReadSheetMemo_();
  var fresh = groupWeekSnapshots_(readSheet_(SHEETS.WEEK_SNAPSHOTS), isoDate).filter(function (g) { return !known[g.snapshotId]; })[0];
  var now = findBulletinWeekRow_(readSheet_(SHEETS.BULLETIN_WEEKS), isoDate) || {};
  var wrong = {};
  fields.forEach(function (f) { if (chatValueText_(now[f.key]) !== chatValueText_(f.after)) wrong[f.key] = true; });
  all.forEach(function (d) { if (chatActiveOverride_(d.isoDate, d.postId, d.slotIndex) !== d.after) wrong[chatDutyKey_(d)] = true; });
  return { snapshotId: fresh ? fresh.snapshotId : '', wrong: wrong };
}

/** 用途：一格事奉的識別（連同主日）。純函式。 */
function chatDutyKey_(d) {
  return d.isoDate + '|' + dutyOverrideKey_(d.postId, d.slotIndex);
}

/** 用途：執行全部經儲存寫入的行（填寫欄位、事奉人員、次序、程序增刪）：同一批一次儲存。見 `runChatBatchSteps_()`。 */
function runChatSave_(plan, rows) {
  var fields = [];
  var duties = [];
  rows.forEach(function (r) {
    if (r.change.duty) duties.push(r.change);
    else if (!fields.some(function (f) { return f.key === r.change.key; })) fields.push(r.change);
  });
  var saved = saveChatFields_(plan.isoDate, fields, duties);
  rows.forEach(function (r) {
    var c = r.change;
    // 幾行合併成一個值：只在第一行記錄。
    r.logged = [c.first && c.first !== r.no ? { type: 'WITH', no: c.first } : chatChangeRecord_(c, saved.snapshotId)];
    var failed = saved.wrong[c.duty ? chatDutyKey_(c) : c.key];
    r.status = failed ? CHAT_STATUS_.FAILED : CHAT_STATUS_.DONE;
    if (failed) r.reply = (c.slotName || c.label) + '：儲存之後核對，內容和指令不同，請在填寫介面查看';
  });
}

/** 用途：執行「還原批次」：欄位和事奉覆寫一次儲存。見 `runChatBatchSteps_()`。 */
function runChatRestore_(plan, rows) {
  var row = rows[0];
  var back = row.change;
  var saved = saveChatFields_(plan.isoDate, back.fields, back.dutyBack.map(function (d) {
    return Object.assign({ edit: d.after ? { postId: d.postId, slotIndex: d.slotIndex, name: d.after }
      : { postId: d.postId, slotIndex: d.slotIndex, name: '', followRoster: true } }, d);
  }));
  row.logged = back.fields.map(function (f) { return { type: 'FIELD', key: f.key, before: f.before, after: f.after, snapshotId: saved.snapshotId }; })
    .concat(back.dutyBack.map(function (d) { return { type: 'DUTY', isoDate: d.isoDate, postId: d.postId, slotIndex: d.slotIndex, label: d.label, before: d.before, after: d.after }; }));
  var wrong = back.fields.filter(function (f) { return saved.wrong[f.key]; }).concat(back.dutyBack.filter(function (d) { return saved.wrong[chatDutyKey_(d)]; }));
  row.status = wrong.length ? CHAT_STATUS_.FAILED : CHAT_STATUS_.DONE;
  if (!wrong.length && row.notRestored) {
    row.status = CHAT_STATUS_.OPEN;
    row.reply = '⚠ 還原了 ' + (back.fields.length + back.dutyBack.length) + ' 項，有 ' + row.notRestored + ' 項沒有還原';
  }
  if (wrong.length) row.reply = '還原之後核對，這些項目和預期不同，請在填寫介面查看：' + wrong.map(function (f) { return f.label; }).join('、');
}

/** 用途：執行「更新事奉名單」（確認碼已經核對）：把列出的崗位改回跟隨職事表。見 `runChatBatchSteps_()`。 */
function runChatRoster_(plan, rows) {
  var row = rows[0];
  var items = row.change.duty;
  var result = fetchFromRosterForWebApp_(plan.isoDate, items.map(function (d) { return { postId: d.postId, slotIndex: d.slotIndex }; }));
  row.logged = items.map(function (d) { return { type: 'DUTY', postId: d.postId, slotIndex: d.slotIndex, label: d.label, before: d.bulletinName, after: '' }; });
  forgetReadSheetMemo_();
  var left = getRosterFetchCandidates_(plan.isoDate).rows.length;
  row.status = left > 0 ? CHAT_STATUS_.FAILED : CHAT_STATUS_.DONE;
  row.reply = left > 0 ? '更新之後仍有 ' + left + ' 個崗位和職事表不同，請在填寫介面查看' : '已把 ' + result.clearedCount + ' 個崗位改回職事表的名字';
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
    var planned;
    try {
      forgetReadSheetMemo_();
      clearConfigCache_();
      planned = planChatText_(text);
    } catch (err) {
      throw chatNotRunError_(err);
    }
    if (planned.batches.length === 0) throw new Error('找不到指令。請由「#指令」複製到「#完」，再貼一次。');
    if (chatPlanFingerprint_(planned) !== fingerprint) {
      var changed = new Error('核對之後，指令或者週報的資料有改動，所以沒有執行。請重新按〔核對〕，看過結果再執行。');
      changed.code = 'CHAT_PLAN_CHANGED';
      throw changed;
    }
    var ctx = { email: email, late: function () { return new Date().getTime() - started > chatTimeBudgetMs_(); } };
    var ran = 0;
    var notes = [];
    // 拿到鎖而仍然見到「執行中」，即是以前有一批中途停止：標明「中斷」，不會重做。
    try { closeBrokenChatBatches_(null, { handled: 0 }); } catch (err) { /* 下一次再處理 */ }
    planned.batches.forEach(function (batch, i) { try {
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
          noteChatLogRow_(plan, r.rowNo, { STATUS: r.status, REPLY: r.reply });
        });
        status = closeChatBatch_(plan);
      }
      ran++;
      var mail = sendChatResultMail_(email, plan, status, '');
      if (!mail.sent) notes.push('批次 ' + plan.logId + ' 的結果電郵沒有寄出：' + mail.message);
      if (plan.logProblem) notes.push('批次 ' + plan.logId + ' 的紀錄未能完整寫入，〔最近的批次〕可能顯示「中斷」；結果以這一頁為準');
    } catch (err) {
      // 執行的錯誤已經逐行處理；這裏是開始之前出錯，這一批未做過任何事，前面各批的結果照樣列出。
      planned.batches[i].error = 'Google 服務出錯，這一批沒有執行，前面各批不受影響；請稍後用新的批次編號再提交';
      planned.batches[i].rows.forEach(function (r) { r.status = CHAT_STATUS_.STOPPED; });
      appendErrorLog_({ source: ERROR_LOG_SOURCE.SERVER, functionName: 'runChatPaste_', errorCode: 'CHAT_BATCH_FAILED',
        message: 'AI 助手批次 ' + planned.batches[i].id + ' 未能開始：' + ((err && err.message) ? err.message : String(err)), detail: buildErrorDetail_(err) });
    } });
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
 * 用途：開始執行之前出錯：寫明未執行任何指令，以及下一步。授權問題照原來的訊息。
 * Args:
 *   err {Error}
 * Returns:
 *   {Error} `code:'CHAT_NOT_RUN'`；技術內容由 `withApiResult_()` 記入 ErrorLog。
 */
function chatNotRunError_(err) {
  var out = new Error('沒有執行任何指令，週報沒有更改。原因：' + chatReasonText_(err) + '。請稍後再按〔核對〕。');
  out.code = 'CHAT_NOT_RUN';
  if (err && err.stack) out.stack = err.stack;              // ErrorLog 的詳情要看得到原來的錯誤。
  return out;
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
      // 等候確認的行：只有取得確認碼的那一位看得到。
      var waiting = h.STATUS === CHAT_STATUS_.WAITING && String(h.SUBMITTED_BY).toLowerCase() === String(email).toLowerCase()
        ? log.filter(function (r) { return Number(r.LINE_NO) > 0 && r.SERVICE_DATE === h.SERVICE_DATE && r.BATCH_ID === h.BATCH_ID && r.STATUS === CHAT_STATUS_.WAITING; })[0] : null;
      var saved = waiting ? readChatConfirm_(h.SERVICE_DATE, waiting.ACTION, email) : null;
      return { at: h.UPDATED_AT, id: h.BATCH_ID, isoDate: h.SERVICE_DATE, status: h.STATUS, reply: h.REPLY, fileName: h.FILE_NAME, operator: h.OPERATOR,
        confirmCode: saved ? saved.code : '',
        rows: h.BATCH_ID ? log.filter(function (r) { return Number(r.LINE_NO) > 0 && r.SERVICE_DATE === h.SERVICE_DATE && r.BATCH_ID === h.BATCH_ID; })
          .map(function (r) {
            // 查詢的答案和等候確認的影響寫在回覆的第二行起（`chatLoggedReply_()`）。
            var parts = CHAT_LINED_STATUSES_.indexOf(r.STATUS) !== -1 ? String(r.REPLY).split('\n') : [r.REPLY];
            return { no: r.LINE_NO, action: r.ACTION, field: r.FIELD, status: r.STATUS, reply: parts[0], lines: parts.slice(1) };
          }) : [] };
    }) };
  }, { functionName: 'apiListChatBatches' });
}
