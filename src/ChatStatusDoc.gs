/**
 * ChatStatusDoc.gs
 *
 * AI 助手第一階段（C 組）：「週報交收」資料夾與「週報現況」Google 文件。
 *
 *   ・只有一份文件，永遠是同一個檔案（ID 記在 Config `CHAT_STATUS_DOC_ID`），每次整份重寫。新建立的檔案，Gemini 要過
 *     幾分鐘才搜尋得到，所以不可以每次建立新檔。
 *   ・只共用給填寫介面「可以修改」的名單。開放給有連結的人、群組或整個網域，就不寫入內容。
 *   ・系統**永遠不會**由這份文件讀回資料來用；寫入之後會讀一次，只為了核對有沒有寫對。
 *   ・文字由 src/ChatStatusText.gs 組成，和〔複製現況〕相同。
 *
 *   更新時機：處理指令之後；定時檢查時，週報試算表、職事表或日期有改變。不拋錯，結果顯示在填寫介面。
 *
 *   職事表系統用「職事表指令」「職事表現況」「職事表交收」；本系統的三個名稱一律不可以有「職事表」，
 *   以免兩個系統讀錯對方的檔案。
 */

'use strict';

/** Script Property：最近一次更新的結果（只供顯示和判斷要不要更新，不是真相來源）。 */
var CHAT_STATUS_STATE_PROP_ = 'CHAT_STATUS_STATE';
/** 寫入「週報現況」之後，讀回來的內容和寫入的不同。 */
var CHAT_READBACK_DIFFERENT_ = '寫入之後讀回來的內容不同';
/** 只因為試算表有改動而更新：兩次之間最少相隔多久。處理指令之後不受這個限制。 */
var CHAT_STATUS_GAP_MS_ = 10 * 60 * 1000;
var CHAT_MIME_ = Object.freeze({
  FOLDER: 'application/vnd.google-apps.folder', DOC: 'application/vnd.google-apps.document', TEXT: 'text/plain'
});
var CHAT_FOLDER_FIELDS_ = 'id,name,mimeType,trashed,driveId,ownedByMe,webViewLink,permissions(id,type,role,emailAddress)';

// =====================================================================
// 名稱、名單、資料夾
// =====================================================================

/**
 * 用途：讀資料夾、指令檔、現況文件的名稱，並核對不會和職事表系統混淆。
 * Args: （無）
 * Returns:
 *   {{folderName:string, prefix:string, statusDoc:string, pdfPrefix:string}}
 * Raises:
 *   Error（`code:'CHAT_NAMES_INVALID'`）名稱含「職事表」，或者現況文件的名稱會被當作指令檔。
 */
function readChatNames_() {
  function text(key, fallback) { return String(getConfig_(key, fallback) || '').trim() || fallback; }
  var out = {
    folderName: text(CONFIG_KEYS.CHAT_INBOX_FOLDER_NAME, '週報交收'),
    prefix: text(CONFIG_KEYS.CHAT_INBOX_FILE_PREFIX, '週報指令'),
    statusDoc: text(CONFIG_KEYS.CHAT_STATUS_DOC_NAME, '週報現況'),
    pdfPrefix: text(CONFIG_KEYS.CHAT_PDF_FILE_PREFIX, '週報PDF')
  };
  var all = [out.folderName, out.prefix, out.statusDoc, out.pdfPrefix];
  var problem = '';
  if (all.some(function (n) { return n.indexOf('職事表') !== -1; })) problem = 'AI 助手的檔案名稱不可以有「職事表」，否則會和職事表系統混淆';
  else if (out.statusDoc.indexOf(out.prefix) === 0) problem = '現況文件的名稱不可以用指令檔的開頭，否則會被當作指令';
  if (problem) {
    var err = new Error(problem + '。請管理員更正設定。');
    err.code = 'CHAT_NAMES_INVALID';
    throw err;
  }
  return out;
}

/**
 * 用途：可以提交指令、可以看「週報現況」的人：填寫介面「可以修改」的名單，加部署者。
 * Args: （無）
 * Returns:
 *   {string[]} 小寫電郵。
 */
function chatEditorEmails_() {
  return getConfigTextList_(CONFIG_KEYS.WEBAPP_ALLOWED_EMAILS, '').concat([getEffectiveEmail_()])
    .map(function (e) { return String(e || '').trim().toLowerCase(); })
    .filter(function (e, i, all) { return isValidEmailShape_(e) && all.indexOf(e) === i; });
}

/**
 * 用途：這個資料夾可不可以用。純函式。
 * Args:
 *   folder {Object} 雲端硬碟的資料（`CHAT_FOLDER_FIELDS_`）。
 * Returns:
 *   {string} 不可以用的原因；空字串＝可以。
 */
function chatFolderProblem_(folder) {
  if (!folder || folder.mimeType !== CHAT_MIME_.FOLDER) return '設定的不是資料夾';
  if (folder.trashed) return '交收資料夾已經在垃圾桶';
  if (folder.driveId) return '交收資料夾在共用雲端硬碟內，其他成員看得到；要用系統帳戶自己的雲端硬碟';
  if (!folder.ownedByMe) return '交收資料夾不是由系統帳戶擁有';
  if ((folder.permissions || []).some(function (p) { return p.type !== 'user'; })) {
    return '交收資料夾開放給有連結的人、群組或整個網域；請在雲端硬碟把「一般存取權」改為「受限制」';
  }
  return '';
}

/**
 * 用途：讀交收資料夾並核對可以用。
 * Args: （無）
 * Returns:
 *   {Object} 雲端硬碟的資料。
 * Raises:
 *   Error（`code:'CHAT_FOLDER'`）未建立、讀不到、不可以用。
 */
function requireChatFolder_() {
  var id = String(getConfig_(CONFIG_KEYS.CHAT_INBOX_FOLDER_ID, '') || '').trim();
  var folder = null;
  var problem = '';
  if (!id) problem = '未有交收資料夾，請先按〔建立交收資料夾〕';
  else {
    try {
      folder = driveGetFileFields_(id, CHAT_FOLDER_FIELDS_);
      problem = chatFolderProblem_(folder);
    } catch (err) {
      problem = '讀不到交收資料夾（' + ((err && err.message) ? err.message : String(err)) + '）';
    }
  }
  if (problem) {
    var e = new Error(problem + '。');
    e.code = 'CHAT_FOLDER';
    throw e;
  }
  return folder;
}

/**
 * 用途：令資料夾只共用給名單上的人：欠的加入，不在名單的移除。不寄出共用通知。
 * Args:
 *   folder {Object} `requireChatFolder_()`。
 * Returns:
 *   {{added:number, removed:number, failed:number}} `failed`＝未能自動共用的人數，要人手共用。
 * Raises:
 *   Error 移除不到名單以外的人（不可以當作已經處理）。
 */
function syncChatFolderShare_(folder) {
  var out = { added: 0, removed: 0, failed: 0 };
  function mailOf(p) { return String(p.emailAddress || '').toLowerCase(); }
  var users = (folder.permissions || []).filter(function (p) { return p.type === 'user'; });
  var owners = users.filter(function (p) { return p.role === 'owner'; }).map(mailOf);
  var wanted = chatEditorEmails_().filter(function (e) { return owners.indexOf(e) === -1; });
  users.forEach(function (p) {
    if (p.role === 'owner' || (wanted.indexOf(mailOf(p)) !== -1 && p.role === 'writer')) return;
    driveRemovePermission_(folder.id, p.id);
    out.removed++;
  });
  wanted.forEach(function (email) {
    if (users.some(function (p) { return mailOf(p) === email && p.role === 'writer'; })) return;
    try {
      driveAddWriter_(folder.id, email);
      out.added++;
    } catch (err) {
      out.failed++;
      appendErrorLog_({ source: ERROR_LOG_SOURCE.SERVER, functionName: 'syncChatFolderShare_', errorCode: 'CHAT_SHARE_FAILED',
        message: '交收資料夾未能自動共用給一位可以修改的人：' + ((err && err.message) ? err.message : String(err)) });
    }
  });
  if (out.added + out.removed > 0) {
    appendAuditLog_({ action: 'CHAT_FOLDER_SHARED', newValue: '加入 ' + out.added + ' 人，移除 ' + out.removed + ' 人', notes: '跟隨填寫介面「可以修改」的名單；沒有寄出通知。' });
  }
  return out;
}

/**
 * 用途：建立交收資料夾（已經有就只更新共用名單），並立即更新一次「週報現況」。
 * Args: （無）
 * Returns:
 *   {{ok:boolean, data:{message:string, folderUrl:string}, error?:Object}}
 */
function apiCreateChatFolder() {
  return withApiResult_(function () {
    var names = readChatNames_();
    var result = withScriptLock_('apiCreateChatFolder', SAVE_LOCK_WAIT_MS_, function () {
      clearConfigCache_();
      var created = false;
      if (!String(getConfig_(CONFIG_KEYS.CHAT_INBOX_FOLDER_ID, '') || '').trim()) {
        // 沒有寫明上層＝建立在系統帳戶「我的雲端硬碟」最外層。
        var id = driveCreateFile_({ name: names.folderName, mimeType: CHAT_MIME_.FOLDER, writersCanShare: false }, null);
        setConfig_(CONFIG_KEYS.CHAT_INBOX_FOLDER_ID, id, 'apiCreateChatFolder');
        created = true;
      }
      var folder = requireChatFolder_();
      return { created: created, url: folder.webViewLink || '', share: syncChatFolderShare_(folder) };
    });
    var status = refreshChatStatusDoc_();
    return {
      folderUrl: result.url,
      message: (result.created ? '已建立「' + names.folderName + '」資料夾。' : '「' + names.folderName + '」資料夾已經存在，共用名單已核對。')
        + (result.share.failed ? '有 ' + result.share.failed + ' 位未能自動共用，請人手共用。' : '沒有寄出共用通知，請自行通知同工。')
        + (status.error ? '「' + names.statusDoc + '」未能更新：' + status.error : '「' + names.statusDoc + '」已更新。')
    };
  }, { functionName: 'apiCreateChatFolder' });
}

// =====================================================================
// 「週報現況」
// =====================================================================

/**
 * 用途：最近一次更新的結果。
 * Args: （無）
 * Returns:
 *   {{at:number, length:number, error:string, readError:string, sourceKey:string, textHash:string}}
 *     `readError`＝系統讀不到 Google 文件的內容（自動收件不可以用）；`null`＝未試過。
 */
function readChatStatusState_() {
  var empty = { at: 0, length: 0, error: '', readError: null, sourceKey: '', textHash: '' };
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(CHAT_STATUS_STATE_PROP_);
    return raw ? Object.assign(empty, JSON.parse(raw)) : empty;
  } catch (err) {
    return empty;
  }
}

/** 用途：記下更新的結果；寫不到只是下一次再做。 */
function writeChatStatusState_(state) {
  try {
    PropertiesService.getScriptProperties().setProperty(CHAT_STATUS_STATE_PROP_, JSON.stringify(state));
  } catch (err) {
    // 下一次再做。
  }
}

/**
 * 用途：資料有沒有改變的依據：週報試算表和職事表的修改時間、今日日期。只讀修改時間，不讀內容。
 * Args: （無）
 * Returns:
 *   {string}
 */
function chatStatusSourceKey_() {
  function stamp(fileId) {
    var ms = driveFileLastUpdatedMillis_(fileId);
    return ms === null ? '讀不到' + new Date().getTime() : ms;          // 讀不到就當作有改變。
  }
  return [stamp(SpreadsheetApp.getActiveSpreadsheet().getId()), stamp(getConfig_(CONFIG_KEYS.ROSTER_SPREADSHEET_ID, '')), webAppTodayIso_().todayIso].join('|');
}

/**
 * 用途：找出「週報現況」文件，沒有才建立。核對共用名單：名單以外的一律移除，移除不到就不寫入。
 * Args:
 *   folder {Object} 交收資料夾。　docName {string}
 * Returns:
 *   {string} 檔案 ID。
 * Raises:
 *   Error 建立不到、共用名單不正確。
 */
function openChatStatusDoc_(folder, docName) {
  var fields = 'id,trashed,parents,permissions(id,type,role,emailAddress)';
  function read(id) {
    try {
      var f = driveGetFileFields_(id, fields);
      return f && !f.trashed && (f.parents || []).indexOf(folder.id) !== -1 ? f : null;
    } catch (err) {
      return null;
    }
  }
  var known = String(getConfig_(CONFIG_KEYS.CHAT_STATUS_DOC_ID, '') || '').trim();
  var file = known ? read(known) : null;
  if (!file) {
    // 建立要在鎖之內：兩次執行同時建立，就會有兩份。
    file = withScriptLock_('openChatStatusDoc_', SAVE_LOCK_WAIT_MS_, function () {
      clearConfigCache_();
      var again = String(getConfig_(CONFIG_KEYS.CHAT_STATUS_DOC_ID, '') || '').trim();
      var found = again ? read(again) : null;
      if (found) return found;
      var ids = (driveListChildrenByName_(folder.id, docName, 'file') || []);
      var id = ids.length ? ids[0] : driveCreateFile_({ name: docName, mimeType: CHAT_MIME_.DOC, parents: [folder.id], writersCanShare: false }, null);
      setConfig_(CONFIG_KEYS.CHAT_STATUS_DOC_ID, id, 'openChatStatusDoc_');
      return driveGetFileFields_(id, fields);
    });
  }
  var allowed = chatEditorEmails_();
  function extra(f) {
    return (f.permissions || []).filter(function (p) {
      return p.role !== 'owner' && (p.type !== 'user' || allowed.indexOf(String(p.emailAddress || '').toLowerCase()) === -1);
    });
  }
  var wrong = extra(file);
  if (wrong.length) {
    wrong.forEach(function (p) { driveRemovePermission_(file.id, p.id); });
    if (extra(driveGetFileFields_(file.id, fields)).length) throw new Error('「' + docName + '」共用給名單以外的人，而系統移除不到，所以沒有更新');
  }
  return file.id;
}

/**
 * 用途：更新「週報現況」（整份重寫同一個檔案）。不拋錯。
 * Args:
 *   options {{until:number=}=} 過了這個時間就不再讀下一個主日的內容。
 * Returns:
 *   {{at:number, length:number, error:string, readError:?string, sourceKey:string, textHash:string}}
 */
function refreshChatStatusDoc_(options) {
  var before = readChatStatusState_();
  var state = Object.assign({}, before, { at: new Date().getTime(), error: '' });
  try {
    var names = readChatNames_();
    var folder = requireChatFolder_();
    var docId = openChatStatusDoc_(folder, names.statusDoc);
    try {
      PropertiesService.getScriptProperties().deleteProperty(CHAT_STATUS_DIRTY_PROP_);   // 先清除：讀資料期間再有改動，會再記下。
    } catch (propErr) { /* 多更新一次無害 */ }
    state.sourceKey = chatStatusSourceKey_();
    var built = buildChatStatusText_({ nowMs: state.at, until: (options && options.until) || state.at + 150000 });
    driveUpdateFileContent_(docId, Utilities.newBlob(built.text, CHAT_MIME_.TEXT, names.statusDoc), names.statusDoc);
    state.length = built.text.length;
    if (built.skipped.length) markChatStatusDirty_();
    state.readError = checkChatDocReadable_(docId, built.text);
    var copies = driveListChildrenByName_(folder.id, names.statusDoc, 'file');
    if (copies && copies.length > 1) state.error = '資料夾內有 ' + copies.length + ' 份「' + names.statusDoc + '」，Gemini 可能讀錯；請人手刪除多餘的';
  } catch (err) {
    state.error = (err && err.message) ? err.message : String(err);
    markChatStatusDirty_();
    if ((err && err.code) !== 'CHAT_FOLDER') {
      appendErrorLog_({ source: ERROR_LOG_SOURCE.SERVER, functionName: 'refreshChatStatusDoc_', errorCode: (err && err.code) || 'CHAT_STATUS_FAILED',
        message: '「週報現況」更新失敗：' + state.error, detail: buildErrorDetail_(err) });
    }
  }
  writeChatStatusState_(state);
  return state;
}

/**
 * 用途：寫入之後讀回一次：核對有沒有寫對，同時確認系統讀得到 Google 文件的內容（自動收件要靠它）。不拋錯。
 * Args:
 *   docId {string}　text {string} 剛寫入的文字。
 * Returns:
 *   {string} 讀不到或內容不同的原因；空字串＝正常。
 */
function checkChatDocReadable_(docId, text) {
  function key(t) { return String(t).replace(/[\s﻿]+/g, ''); }
  try {
    return key(driveExportText_(docId)) === key(text) ? '' : CHAT_READBACK_DIFFERENT_;
  } catch (err) {
    return chatReadProblemText_(err);
  }
}

/** 用途：讀不到文件的原因。只用系統自己寫的訊息：Google 的錯誤訊息可能有文件內容。純函式。 */
function chatReadProblemText_(err) {
  return err && /^CHAT_DOC_/.test(String(err.code || '')) ? err.message : '讀取時出現未知的問題';
}

/**
 * 用途：〔查看狀態〕用：現在讀不讀得到「週報現況」。只讀，不拋錯。
 * Args:
 *   state {Object} `readChatStatusState_()`。
 * Returns:
 *   {string} 原因；空字串＝讀得到，或者未建立文件。
 */
function chatDocReadProblem_(state) {
  var docId = String(getConfig_(CONFIG_KEYS.CHAT_STATUS_DOC_ID, '') || '').trim();
  if (!docId) return '';
  try {
    driveExportText_(docId);
  } catch (err) {
    return chatReadProblemText_(err);
  }
  return state.readError === CHAT_READBACK_DIFFERENT_ ? CHAT_READBACK_DIFFERENT_ : '';
}

/**
 * 用途：需要才更新：處理過指令，或者資料有改變而距離上次已有 10 分鐘。未有資料夾就不做。不拋錯。
 * Args:
 *   options {{force:boolean=, until:number=}=}
 * Returns:
 *   {?Object} 更新的結果；沒有更新回 `null`。
 */
function refreshChatStatusDocIfDue_(options) {
  var o = options || {};
  try {
    if (!String(getConfig_(CONFIG_KEYS.CHAT_INBOX_FOLDER_ID, '') || '').trim()) return null;
    var state = readChatStatusState_();
    var dirty = PropertiesService.getScriptProperties().getProperty(CHAT_STATUS_DIRTY_PROP_) !== null;
    if (!o.force && !dirty) {
      if (new Date().getTime() - state.at < CHAT_STATUS_GAP_MS_ || state.sourceKey === chatStatusSourceKey_()) return null;
    }
    return refreshChatStatusDoc_({ until: o.until });
  } catch (err) {
    appendErrorLog_({ source: ERROR_LOG_SOURCE.SERVER, functionName: 'refreshChatStatusDocIfDue_', errorCode: 'CHAT_STATUS_FAILED',
      message: (err && err.message) ? err.message : String(err) });
    return null;
  }
}

/**
 * 用途：前端呼叫：更新「週報現況」（〔更新週報現況〕按鈕；貼上指令執行完之後亦在背景叫一次）。
 * Args: （無）
 * Returns:
 *   {{ok:boolean, data:{message:string, updated:boolean}, error?:Object}}
 */
function apiRefreshChatStatusDoc() {
  return withApiResult_(function () {
    var result = refreshChatStatusDocIfDue_({ force: true });
    if (!result) return { updated: false, message: '未有交收資料夾，所以沒有「週報現況」文件；可以用〔複製現況〕。' };
    return { updated: !result.error, message: result.error ? '「週報現況」未能更新：' + result.error : '「週報現況」已更新（' + result.length + ' 字）。' };
  }, { functionName: 'apiRefreshChatStatusDoc' });
}
