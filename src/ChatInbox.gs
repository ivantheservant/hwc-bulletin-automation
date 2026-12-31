/**
 * ChatInbox.gs
 *
 * AI 助手第一階段（D 組）：自動收件——定時讀取 Gemini 建立的指令檔案並執行。**預設關閉。**
 *
 * ── 讀哪裏 ────────────────────────────────────────────────────────
 *   只讀兩個位置，不搜尋整個雲端硬碟：
 *     1. 「週報交收」資料夾（其他同工的 Gemini 建立在這裏）；
 *     2. 系統帳戶自己「我的雲端硬碟」最外層。系統帳戶是共用資料夾的擁有人，把檔案放進去時 Google 會問要不要更改
 *        「誰可以存取」，而 Gemini 不顯示這個問題，會一直停在「Connecting to Google Drive」，所以要放在最外層。
 *   只讀檔名以「週報指令」開頭、48 小時內建立、Google 文件或純文字、內容已有「#完」的檔案。
 *
 * ── 相信誰 ────────────────────────────────────────────────────────
 *   提交人＝檔案擁有人，要在填寫介面「可以修改」的名單內。指令寫的「操作者」只作紀錄，不用來判斷權限。
 *   資料夾內其他人改得到檔案，所以最後修改的人不是擁有人，就不執行。
 *
 * ── 不會做兩次、不會漏掉 ──────────────────────────────────────────
 *   以 `ChatCommandLog` 為準（檔案 ID＋內容摘要；Script Property 只是令檢查快一點）。鎖被佔用、時間不夠、檔案未寫完，
 *   都留待下一次檢查。一批做到一半而時間不夠，下次只做未做的行；中途停止（超過時間上限）就標明「中斷」，不會重做。
 */

'use strict';

var CHAT_INBOX_TRIGGER_HANDLER_ = 'chatInboxCheckTrigger_';
var CHAT_INBOX_STATE_PROP_ = 'CHAT_INBOX_STATE';
/** 檔案未寫完、讀不到：過了這段時間才放棄並通知提交人。 */
var CHAT_INBOX_WAIT_MS_ = 30 * 60 * 1000;
var CHAT_INBOX_FILE_FIELDS_ = 'id,name,mimeType,createdTime,modifiedTime,owners(emailAddress),lastModifyingUser(emailAddress)';
/** 「已經處理完的檔案」最多記多少個（Script Property 一格最多 9 KB）。 */
var CHAT_INBOX_SEEN_MAX_ = 60;
/** Apps Script 的定時檢查只接受這幾個分鐘數。 */
var CHAT_INBOX_MINUTES_ = [5, 10, 15, 30];
var CHAT_INBOX_AGAIN_TEXT_ = '請在 Gemini 改正之後，用新的批次編號再提交一次（會建立新的檔案，不要修改原來的檔案）。';

/**
 * 用途：自動收件的設定。
 * Args: （無）
 * Returns:
 *   {{enabled:boolean, hours:number, minutes:number}}
 */
function readChatInboxConfig_() {
  var minutes = Number(getConfig_(CONFIG_KEYS.CHAT_INBOX_INTERVAL_MINUTES, '5'));
  var hours = Number(getConfig_(CONFIG_KEYS.CHAT_INBOX_LOOKBACK_HOURS, '48'));
  return {
    // 只有明確寫 TRUE 才算開啟：空白、寫錯一律當作關閉。
    enabled: String(getConfig_(CONFIG_KEYS.CHAT_INBOX_ENABLED, 'FALSE')).trim().toUpperCase() === 'TRUE',
    hours: hours > 0 ? hours : 48,
    minutes: CHAT_INBOX_MINUTES_.indexOf(minutes) !== -1 ? minutes : 5
  };
}

/** 用途：最近一次檢查的結果，以及已經處理完的檔案。讀不到當作未有。 */
function readChatInboxState_() {
  var empty = { at: 0, text: '', seen: {} };
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(CHAT_INBOX_STATE_PROP_);
    return raw ? Object.assign(empty, JSON.parse(raw)) : empty;
  } catch (err) {
    return empty;
  }
}

/** 用途：記下最近一次檢查的結果；寫不到只是下一次多看一次檔案。 */
function writeChatInboxState_(state) {
  try {
    PropertiesService.getScriptProperties().setProperty(CHAT_INBOX_STATE_PROP_, JSON.stringify(state));
  } catch (err) {
    // 做過的以 ChatCommandLog 為準，不會重做。
  }
}

// =====================================================================
// 檢查
// =====================================================================

/**
 * 用途：定時檢查的入口。設定是關閉時不收件，並移除自己（關閉之後不可以留下定時檢查）。不拋錯，下一次再試。
 * Args: （無）
 * Returns:
 *   {void}
 */
function chatInboxCheckTrigger_() {
  var started = new Date().getTime();
  try {
    if (!readChatInboxConfig_().enabled) { removeChatInboxTriggers_(); return; }
    runChatInboxCheck_({ started: started });
    // 處理完指令，或者資料有改變，就更新「週報現況」。時間不夠就留待下一次（已經記下要更新）。
    if (new Date().getTime() - started < 150000) refreshChatStatusDocIfDue_({ until: started + 210000 });
  } catch (err) {
    var message = (err && err.message) ? err.message : String(err);
    var before = readChatInboxState_();
    var text = '檢查失敗：' + message;
    writeChatInboxState_(Object.assign({}, before, { at: started, text: text }));
    // 每 5 分鐘檢查一次：同一個原因只在第一次寫 ErrorLog，否則一日會有幾百行。
    if (before.text !== text) appendErrorLog_({ source: ERROR_LOG_SOURCE.TRIGGER, functionName: 'chatInboxCheckTrigger_', errorCode: (err && err.code) || 'CHAT_INBOX_FAILED',
      message: 'AI 助手自動收件檢查失敗：' + message, detail: buildErrorDetail_(err) });
  }
}

/**
 * 用途：檢查一次。
 * Args:
 *   options {{started:number=, manual:boolean=}=} `manual`＝有人按〔現在檢查一次〕：收件關閉時亦檢查這一次。
 * Returns:
 *   {{text:string, handled:number}} `handled`＝處理了多少批（包括不可以執行的）。
 * Raises:
 *   Error（`code:'CHAT_FOLDER'`／`'CHAT_NAMES_INVALID'`）資料夾或名稱設定有問題；雲端硬碟讀不到。
 */
function runChatInboxCheck_(options) {
  var o = options || {};
  var started = o.started || new Date().getTime();
  var names = readChatNames_();
  var folder = requireChatFolder_();
  var state = readChatInboxState_();
  var work = { started: started, handled: 0, late: 0, failed: [], names: names,
    isLate: function () { return new Date().getTime() - started > chatTimeBudgetMs_(); } };

  var files = listChatInboxFiles_(folder.id, names, readChatInboxConfig_().hours);
  var todo = files.filter(function (f) { return state.seen[f.id] !== f.modifiedTime; });
  todo.forEach(function (f) { prepareChatInboxFile_(f, started); });
  var ready = todo.filter(function (f) { return !f.wait; });
  var open = chatLogHeads_(readChatLog_()).some(isChatHeadOpen_);

  var busy = false;
  if (ready.length || open) {
    withScriptLock_('自動收件', 5000, function () {
      clearConfigCache_();
      forgetReadSheetMemo_();
      if (!o.manual && !readChatInboxConfig_().enabled) return;    // 剛剛被關閉。
      closeBrokenChatBatches_(files, work);
      ready.forEach(function (f) {
        if (work.isLate()) { work.late++; return; }
        try {
          if (processChatInboxFile_(f, work)) state.seen[f.id] = f.modifiedTime; else work.late++;
        } catch (err) {
          // 一個檔案出錯，不可以令其他檔案亦處理不到。
          failChatInboxFile_(f, err, work, state);
        }
      });
    }, function () { busy = true; });
  }
  if (work.handled) markChatStatusDirty_();

  var seen = {};
  files.filter(function (f) { return state.seen[f.id]; }).slice(-CHAT_INBOX_SEEN_MAX_).forEach(function (f) { seen[f.id] = state.seen[f.id]; });
  var text = busy ? '有另一個動作正在進行，下一次再檢查'
    : (work.handled ? '處理了 ' + work.handled + ' 批' : (todo.length ? '未有處理任何指令' : '沒有新的指令（只看 ' + readChatInboxConfig_().hours + ' 小時內建立的檔案）'))
      + (work.late ? '；時間不夠，有 ' + work.late + ' 個檔案下一次再處理' : '') + chatInboxWaitText_(todo.filter(function (f) { return f.wait; }).concat(work.failed));
  writeChatInboxState_({ at: started, text: text, seen: seen });
  return { text: text, handled: work.handled };
}

/**
 * 用途：處理一個檔案時出錯：下一次再試，寫明原因；檔案已等了 30 分鐘仍然出錯，就不再試，並通知擁有人。不拋錯。
 *   已經開始執行的一批不會重做：下一次檢查會標明「中斷」。
 * Args:
 *   file {Object}　err {Error}　work {Object}　state {Object} `readChatInboxState_()`。
 * Returns:
 *   {void}
 */
function failChatInboxFile_(file, err, work, state) {
  var reason = chatReasonText_(err);
  file.waitReason = '處理時出錯：' + reason;
  work.failed.push(file);
  // 每 5 分鐘檢查一次：同一個原因只在第一次寫 ErrorLog。
  if (state.text.indexOf(reason) === -1) appendErrorLog_({ source: ERROR_LOG_SOURCE.TRIGGER, functionName: 'processChatInboxFile_', errorCode: (err && err.code) || 'CHAT_FILE_FAILED',
    message: 'AI 助手處理指令檔案時出錯：' + ((err && err.message) ? err.message : String(err)), detail: buildErrorDetail_(err) });
  if (work.started - new Date(file.modifiedTime).getTime() <= CHAT_INBOX_WAIT_MS_) return;
  try {
    file.stop = '系統處理這個檔案時一再出錯：' + reason;
    stopChatInboxFile_(file, work);
    state.seen[file.id] = file.modifiedTime;
  } catch (stopErr) {
    // 紀錄亦寫不到：下一次再試。
  }
}

/** 用途：未處理的檔案：逐個寫明檔名和原因（最多三個）。純函式。 */
function chatInboxWaitText_(files) {
  if (!files.length) return '';
  return '；有 ' + files.length + ' 個檔案未處理，下一次再看：' + files.slice(0, 3).map(function (f) {
    var title = f.name;
    return '「' + title.slice(0, 40) + '」' + f.waitReason;
  }).join('；') + (files.length > 3 ? '；另外還有 ' + (files.length - 3) + ' 個' : '');
}

/**
 * 用途：列出符合條件的檔案，由舊至新。只看指定的兩個位置。
 * Args:
 *   folderId {string}　names {Object} `readChatNames_()`。　hours {number}
 * Returns:
 *   {{id:string, name:string, mimeType:string, createdTime:string, modifiedTime:string, owner:string, editor:string}[]}
 */
function listChatInboxFiles_(folderId, names, hours) {
  var since = new Date(new Date().getTime() - hours * 3600000).toISOString();
  var kinds = [CHAT_MIME_.DOC, CHAT_MIME_.TEXT];
  var found = {};
  ["'" + folderId + "' in parents", "'root' in parents and 'me' in owners"].forEach(function (place) {
    driveListFiles_(place + " and trashed = false and createdTime > '" + since + "' and ("
      + kinds.map(function (m) { return "mimeType = '" + m + "'"; }).join(' or ') + ')', CHAT_INBOX_FILE_FIELDS_)
      .forEach(function (f) { found[f.id] = f; });
  });
  return Object.keys(found).map(function (id) { return describeChatInboxFile_(found[id]); }).filter(function (f) {
    return f.name.indexOf(names.prefix) === 0 && f.name.indexOf(names.statusDoc) !== 0 && kinds.indexOf(f.mimeType) !== -1 && f.createdTime > since;
  }).sort(function (a, b) { return a.createdTime < b.createdTime ? -1 : (a.createdTime > b.createdTime ? 1 : 0); });
}

/** 用途：雲端硬碟的檔案資料 → 收件用的格式。純函式。 */
function describeChatInboxFile_(f) {
  var owners = f.owners || [];
  function mail(u) { return String((u && u.emailAddress) || '').trim().toLowerCase(); }
  return { id: f.id, name: String(f['name'] || '').trim(), mimeType: f.mimeType, createdTime: String(f.createdTime || ''), modifiedTime: String(f.modifiedTime || ''),
    owner: owners.length === 1 ? mail(owners[0]) : '', editor: mail(f.lastModifyingUser) };
}

/**
 * 用途：核對檔案可不可以相信，然後讀內容。結果寫在 `file`：`stop`＝整個檔案不執行的原因；`wait`＝未寫完，下一次再看；
 *   `waitReason`＝原因（不可以有檔案內容）；`batches`＝抽出的批次。不相信的檔案連內容都不讀。
 * Args:
 *   file {Object}　nowMs {number}
 * Returns:
 *   {void}
 */
function prepareChatInboxFile_(file, nowMs) {
  file.stop = '';
  file.wait = false;
  file.waitReason = '';
  file.batches = [];
  if (!file.owner) file.stop = '讀不到檔案的擁有人';
  else if (!isChatEditor_(file.owner)) file.stop = '檔案擁有人不在填寫介面「可以修改」的名單內';
  else if (file.editor !== file.owner) file.stop = '檔案建立之後，被擁有人以外的人修改過，或者讀不到最後修改的人';
  if (file.stop) return;
  var old = nowMs - new Date(file.modifiedTime).getTime() > CHAT_INBOX_WAIT_MS_;
  var problem = '';
  var giveUp = '仍然不完整';
  try {
    var text = file.mimeType === CHAT_MIME_.TEXT ? driveReadTextFile_(file.id) : driveExportText_(file.id);
    file.batches = extractChatBatches_(text);
    if (isChatTextUnfinished_(file.batches)) problem = file.batches.length ? '檔案未寫完，欠最後一行「#完」' : '檔案內沒有「#指令」';
    else {
      // 讀的期間檔案有改動 ⇒ 下一次再看。
      var now = describeChatInboxFile_(driveGetFileFields_(file.id, CHAT_INBOX_FILE_FIELDS_));
      if (now.modifiedTime !== file.modifiedTime || now.editor !== file.editor || now.owner !== file.owner) {
        file.wait = true;
        file.waitReason = '檢查期間有改動';
        return;
      }
    }
  } catch (err) {
    if (err && err.code === 'CHAT_DOC_EMPTY') problem = '未寫完：' + err.message;
    else {
      // 只用系統自己寫的原因：Google 的錯誤訊息可能有檔案內容。
      problem = '讀不到檔案內容：' + (err && err.code === 'CHAT_DOC_READ' ? err.message : '雲端硬碟沒有回覆，或者檔案格式不正確');
      giveUp = '仍然讀不到';
    }
  }
  if (!problem) return;
  if (old) file.stop = problem + '；等了 30 分鐘' + giveUp;
  else {
    file.wait = true;
    file.waitReason = problem;
  }
}

/** 用途：這一批還要處理：做到一半，或者中途停止。純函式。 */
function isChatHeadOpen_(head) {
  return head.STATUS === CHAT_STATUS_.RUNNING || head.STATUS === CHAT_STATUS_.PARTIAL;
}

/** 因為未確定而沒有執行的一批，紀錄的內容摘要加上這個開頭：得到確定之後再交同樣的內容，才不會當作已經處理過。 */
var CHAT_UNASKED_HASH_PREFIX_ = '未確定-';

/**
 * 用途：處理一個檔案（在鎖之內）。
 * Args:
 *   file {Object} `prepareChatInboxFile_()` 之後的檔案。　work {Object}
 * Returns:
 *   {boolean} true＝這個檔案已經處理完；false＝下一次要再看。
 */
function processChatInboxFile_(file, work) {
  if (file.stop) { stopChatInboxFile_(file, work); return true; }
  for (var i = 0; i < file.batches.length; i++) {
    var batch = file.batches[i];
    var hash = chatBatchHash_(batch);
    var log = readChatLog_();
    var head = chatLogHeads_(log).filter(function (r) {
      return r.FILE_ID === file.id && r.SOURCE_BATCH_ID === batch.id && (r.CONTENT_HASH === hash || r.CONTENT_HASH === CHAT_UNASKED_HASH_PREFIX_ + hash);
    })[0] || null;
    if (head && head.STATUS !== CHAT_STATUS_.PARTIAL) continue;              // 這個檔案的這一批已經做過。
    if (work.isLate()) return false;
    if (runChatInboxBatch_(file, batch, hash, head, log, work) === CHAT_STATUS_.PARTIAL) return false;
  }
  return true;
}

/**
 * 用途：核對及執行一批，和〔貼上指令〕用同一支函式；以檔案擁有人的身分記錄，結果只寄給他。
 * Args:
 *   file {Object}　batch {Object}　hash {string}　head {?Object} 上次做到一半的總結行。　log {Object[]}　work {Object}
 * Returns:
 *   {string} 整批的狀態。
 */
function runChatInboxBatch_(file, batch, hash, head, log, work) {
  var ctx = { email: file.owner, fileId: file.id, fileName: file.name, late: work.isLate };
  var plan = null;
  var status = withChatActor_(file.owner, function () {
    plan = planChatBatch_(batch, log, head ? { resume: head } : {});
    plan.hash = hash;
    if (head) return resumeChatBatch_(plan, head, ctx);
    var unasked = plan.error ? '' : chatAskFirstProblem_(batch);
    if (unasked) {
      plan.error = unasked;
      plan.hash = CHAT_UNASKED_HASH_PREFIX_ + hash;
      plan.rows.forEach(function (r) { r.status = CHAT_STATUS_.STOPPED; r.reply = ''; r.lines = []; });
    }
    if (!plan.error) return executeChatBatch_(plan, ctx);
    // 整批不可以執行：一樣留下紀錄，下一次才不會再通知。
    plan.logId = uniqueChatBatchId_(log, plan.isoDate, plan.id || 'B0');
    openChatBatchLog_(plan, ctx, CHAT_STATUS_.STOPPED);
    return CHAT_STATUS_.STOPPED;
  });
  work.handled++;
  if (status !== CHAT_STATUS_.PARTIAL) noteChatMailFailure_(plan.headRowNo, plan.summary || plan.error, sendChatResultMail_(file.owner, plan, status, file.name));
  return status;
}

/**
 * 用途：繼續上次因為時間不夠而未做完的一批：只做狀態是「未完成」的行。
 * Args:
 *   plan {Object} `planChatBatch_(…, {resume})` 的結果。　head {Object}　ctx {Object}
 * Returns:
 *   {string}
 */
function resumeChatBatch_(plan, head, ctx) {
  plan.headRowNo = head.__rowNo;
  if (plan.error) {
    plan.rows.forEach(function (r) { r.reply = plan.error; });
    updateChatLogRow_(plan.headRowNo, { STATUS: CHAT_STATUS_.STOPPED, REPLY: plan.error });
    return CHAT_STATUS_.STOPPED;
  }
  updateChatLogRow_(plan.headRowNo, { STATUS: CHAT_STATUS_.RUNNING });
  plan.rows.forEach(function (r) {
    if (!r.resumed) return;
    if (r.status === CHAT_STATUS_.READY) r.status = CHAT_STATUS_.RUNNING;
    updateChatLogRow_(r.rowNo, { STATUS: r.status, REPLY: hideChatCodes_(r.reply) });
  });
  SpreadsheetApp.flush();
  runChatBatchSteps_(plan, ctx);
  return closeChatBatch_(plan);
}

/**
 * 用途：整個檔案都不執行：記錄一次，並通知擁有人（擁有人在名單內才通知）。同一個檔案、同一原因不會通知第二次。
 * Args:
 *   file {Object}　work {Object}
 * Returns:
 *   {void}
 */
function stopChatInboxFile_(file, work) {
  var hash = chatHash_(file.stop);
  if (chatLogHeads_(readChatLog_()).some(function (r) { return r.FILE_ID === file.id && r.CONTENT_HASH === hash; })) return;
  var plan = { id: '', logId: '', isoDate: '', operator: '', error: file.stop, hash: hash, rows: [] };
  openChatBatchLog_(plan, { email: file.owner, fileId: file.id, fileName: file.name }, CHAT_STATUS_.STOPPED);
  work.handled++;
  if (!isChatEditor_(file.owner)) return;
  var names = work.names;
  var title = file.name;
  noteChatMailFailure_(plan.headRowNo, file.stop, sendChatSelfMail_(file.owner, congregationName_() + '週報 AI 助手：指令檔案沒有執行',
    ['檔案：' + title, '沒有執行：' + file.stop + '。', '', CHAT_INBOX_AGAIN_TEXT_, '「' + names.folderName + '」內的指令檔案建立之後，請不要讓其他人修改。'].join('\n')));
}

/**
 * 用途：結果電郵寄不到就寫在總結行，令〔最近的批次〕看得到。
 */
function noteChatMailFailure_(rowNo, reply, mail) {
  if (!mail.sent) noteChatLogRow_({}, rowNo, { REPLY: String(reply || '') + '（結果電郵沒有寄出：' + mail.message + '）' });
}

/**
 * 用途：處理停在一半的批次。拿到鎖而仍然見到「執行中」，即是上一次中途停止：不重做，標明「中斷」並通知提交人。
 *   「未完成」而檔案已經不在檢查範圍（刪除了、過了 48 小時）亦一樣。
 * Args:
 *   files {?Object[]} 這次列出的檔案；`null`＝不是由收件呼叫，只處理「執行中」，不理會等候下次繼續的批次。　work {Object}
 * Returns:
 *   {void}
 */
function closeBrokenChatBatches_(files, work) {
  var ids = (files || []).map(function (f) { return f.id; });
  var log = readChatLog_();
  chatLogHeads_(log).filter(function (h) {
    return h.STATUS === CHAT_STATUS_.RUNNING || (files && h.STATUS === CHAT_STATUS_.PARTIAL && ids.indexOf(h.FILE_ID) === -1);
  }).forEach(function (h) {
    var note = h.STATUS === CHAT_STATUS_.RUNNING
      ? '執行到一半停止，多數是超過單次執行的時間上限；已做的部分沒有還原，系統亦不會自動重做。請在填寫介面核對'
      : '未做完，而指令檔案已經不在；餘下的行沒有執行';
    log.filter(function (r) { return Number(r.LINE_NO) > 0 && r.SERVICE_DATE === h.SERVICE_DATE && r.BATCH_ID === h.BATCH_ID && isChatHeadOpen_(r); })
      .forEach(function (r) { updateChatLogRow_(r.__rowNo, { STATUS: r.STATUS === CHAT_STATUS_.RUNNING ? CHAT_STATUS_.BROKEN : CHAT_STATUS_.STOPPED }); });
    updateChatLogRow_(h.__rowNo, { STATUS: CHAT_STATUS_.BROKEN, REPLY: note });
    work.handled++;
    if (!isChatEditor_(h.SUBMITTED_BY)) return;
    noteChatMailFailure_(h.__rowNo, note, sendChatSelfMail_(h.SUBMITTED_BY, congregationName_() + '週報 AI 助手：' + h.SERVICE_DATE + ' 批次 ' + h.BATCH_ID + '　' + CHAT_STATUS_.BROKEN,
      note + '。\n\n請在填寫介面〔貼上指令（AI 助手）〕按〔最近的批次〕，看清楚哪些行已經執行；未做的，請用新的批次編號再提交。'));
  });
}

// =====================================================================
// 開啟、關閉、現在檢查一次
// =====================================================================

/**
 * 用途：觸發器預期清單（src/TriggerInventory.gs）內自動收件的一項。從未建立交收資料夾（沒有用過 AI 助手）就不列，
 *   令自我檢測、上線前檢查和觸發器狀態與以前完全一樣。
 * Args: （無）
 * Returns:
 *   {Object[]} 0 或 1 項，形狀同 `expectedProjectTriggers_()`。
 */
function chatInboxExpectedTriggers_() {
  var cfg = readChatInboxConfig_();
  if (!cfg.enabled && !String(getConfig_(CONFIG_KEYS.CHAT_INBOX_FOLDER_ID, '') || '').trim()) return [];
  return [{
    // AI 助手第一階段：自動收件（src/ChatInbox.gs）。由填寫介面開啟和關閉；關閉時預期 0 個。
    handler: CHAT_INBOX_TRIGGER_HANDLER_, label: 'AI 助手自動收件',
    expected: cfg.enabled ? 1 : 0, retired: false,
    missingHint: '設定是開啟，但沒有定時檢查，Gemini 提交的指令不會自動執行。請在填寫介面〔貼上指令（AI 助手）〕按〔關閉自動收件〕，再按〔開啟自動收件〕。',
    duplicateHint: '預期只有 1 個；如果自動收件已經關閉，就不應該有。請在填寫介面〔貼上指令（AI 助手）〕按〔關閉自動收件〕（會全部移除），需要時再開啟。'
  }];
}

/**
 * 用途：移除自動收件的定時檢查（只移除自己的，不影響其他觸發器）。
 * Args: （無）
 * Returns:
 *   {number} 移除了多少個。
 */
function removeChatInboxTriggers_() {
  var removed = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === CHAT_INBOX_TRIGGER_HANDLER_) { ScriptApp.deleteTrigger(t); removed++; }
  });
  return removed;
}

/**
 * 用途：填寫介面自動收件一區的資料。**唯讀。** 不包括任何人的電郵。每次都即場讀一次「週報現況」，不顯示以前記下的錯誤。
 * Args: （無）
 * Returns:
 *   {{ok:boolean, data:Object, error?:Object}}
 */
function apiGetChatInboxPanel() {
  return withApiResult_(function () {
    var cfg = readChatInboxConfig_();
    var state = readChatInboxState_();
    var doc = readChatStatusState_();
    var out = { enabled: cfg.enabled, installed: null, minutes: cfg.minutes, folderUrl: '', folderProblem: '',
      lastCheck: state.at ? chatTimeText_(state.at) : '', lastText: state.text,
      docUpdated: doc.at ? chatTimeText_(doc.at) : '', docError: doc.error, readError: chatDocReadProblem_(doc), dryRun: isDryRun_() };
    try {
      out.installed = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === CHAT_INBOX_TRIGGER_HANDLER_; });
    } catch (err) {
      out.installed = null;                                // 讀不到不等於沒有安裝。
    }
    try {
      out.folderUrl = requireChatFolder_().webViewLink || '';
    } catch (err) {
      out.folderProblem = err.message;
    }
    return out;
  }, { functionName: 'apiGetChatInboxPanel' });
}

/**
 * 用途：開啟或關閉自動收件。開啟之前核對資料夾，並實際試一次系統讀不讀得到 Google 文件；讀不到就不開啟。
 * Args:
 *   enabled {boolean}
 * Returns:
 *   {{ok:boolean, data:{message:string}, error?:Object}}
 */
function apiSetChatInboxEnabled(enabled) {
  return withApiResult_(function () { return enabled === true ? openChatInbox_() : closeChatInbox_(); },
    { functionName: 'apiSetChatInboxEnabled', argsSummary: 'enabled=' + (enabled === true) });
}

/** 用途：`apiSetChatInboxEnabled(true)` 的實作。Raises: Error（`code:'CHAT_INBOX_NOT_READY'`）未符合條件，設定和定時檢查都不變。 */
function openChatInbox_() {
  readChatNames_();
  requireChatFolder_();
  var doc = refreshChatStatusDoc_();
  if (doc.error || doc.readError !== '') {
    var err = new Error(doc.error ? '「週報現況」未能更新，所以沒有開啟自動收件：' + doc.error + '。'
      : '系統讀不到 Google 文件的內容，所以沒有開啟自動收件；請繼續用〔貼上指令〕，並通知管理員。原因：' + doc.readError + '。');
    err.code = 'CHAT_INBOX_NOT_READY';
    throw err;
  }
  return withScriptLock_('apiSetChatInboxEnabled', SAVE_LOCK_WAIT_MS_, function () {
    clearConfigCache_();
    syncChatFolderShare_(requireChatFolder_());
    var minutes = readChatInboxConfig_().minutes;
    removeChatInboxTriggers_();
    setConfig_(CONFIG_KEYS.CHAT_INBOX_ENABLED, 'TRUE', 'openChatInbox_');
    try {
      ScriptApp.newTrigger(CHAT_INBOX_TRIGGER_HANDLER_).timeBased().everyMinutes(minutes).create();
    } catch (err) {
      setConfig_(CONFIG_KEYS.CHAT_INBOX_ENABLED, 'FALSE', 'openChatInbox_');
      throw err;
    }
    return { message: '已開啟自動收件，每 ' + minutes + ' 分鐘檢查一次。' };
  });
}

/** 用途：`apiSetChatInboxEnabled(false)` 的實作：先改設定，移除定時檢查失敗亦不會再收件。 */
function closeChatInbox_() {
  return withScriptLock_('apiSetChatInboxEnabled', SAVE_LOCK_WAIT_MS_, function () {
    clearConfigCache_();
    setConfig_(CONFIG_KEYS.CHAT_INBOX_ENABLED, 'FALSE', 'closeChatInbox_');
    var removed = removeChatInboxTriggers_();
    return { message: '已關閉自動收件' + (removed ? '，定時檢查已移除' : '') + '。資料夾和檔案保留。' };
  });
}

/**
 * 用途：〔現在檢查一次〕：收件關閉時亦可以用，只檢查這一次。
 * Args: （無）
 * Returns:
 *   {{ok:boolean, data:{message:string, handled:number}, error?:Object}}
 */
function apiCheckChatInboxNow() {
  return withApiResult_(function () {
    var result = runChatInboxCheck_({ manual: true });
    return { handled: result.handled, message: '檢查完成：' + result.text + '。' };
  }, { functionName: 'apiCheckChatInboxNow' });
}
