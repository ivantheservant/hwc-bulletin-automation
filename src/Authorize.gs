/**
 * Authorize.gs
 *
 * 第二批測試修正 G1：一次過要求 `appsscript.json` 列出的全部授權範圍。
 *
 * ─────────────────────────────────────────────────────────────────────
 * ⚠️ 為什麼「在編輯器隨便執行一個函式」不再出授權畫面
 * ─────────────────────────────────────────────────────────────────────
 *
 *   Google 現在是逐項授權：在 Apps Script 編輯器執行一個函式，只會為那個
 *   函式執行時真正用到、而又未授權的範圍出授權畫面。`onOpen` 用不到表單，
 *   執行它不會要求 forms 範圍，所以 2028T2 測試照舊指引執行 `onOpen` 之後，
 *   「檢查授權範圍」仍然報 `FormApp（講員表格）` 未授權。
 *
 *   `ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL)` 會檢查
 *   `appsscript.json` 的 `oauthScopes` 全部範圍，任何一項未授權就即刻要求
 *   授權（在編輯器出「Authorization required」；在選單出授權對話框）。
 *   本檔案的兩個入口都只做這一句，並共用 `requireAllScriptScopes_()`，
 *   不各寫一份。
 *
 * ⚠️ `authorizeAllScopes()` 名稱不可以用底線結尾：Apps Script 編輯器的函式
 *   下拉選單不顯示底線結尾的（私有）函式，幹事會找不到。
 *
 * ⚠️ 本檔案頂層只有字串常數，不引用其他檔案的識別碼（載入次序，見
 *   docs/已知bug類型.md 事故一）。
 */

'use strict';

/**
 * 選單項目「重新授權」的名稱。選單（`onOpen()`）與授權錯誤的指引
 * （`enrichAuthError_()`）共用這一個字串，名稱一改兩處一齊改，不會一處
 * 寫舊名、一處寫新名。
 */
var AUTHORIZE_MENU_LABEL_ = '重新授權（新增權限之後用）';

/** 在 Apps Script 編輯器函式下拉要揀的函式名稱（給指引文字用）。 */
var AUTHORIZE_FUNCTION_NAME_ = 'authorizeAllScopes';

/**
 * 用途：要求 `appsscript.json` 列出的全部授權範圍；任何一項未授權，
 *   Apps Script 會即刻要求使用者授權。編輯器入口與選單入口共用這一支。
 * Args: （無）
 * Returns:
 *   {void}
 * Raises:
 *   Error 未授權而使用者未完成授權時，`ScriptApp.requireAllScopes()` 拋出的
 *     例外原樣往外拋，不會吞掉（呼叫方要讓使用者看到失敗）。
 */
function requireAllScriptScopes_() {
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
}

/**
 * 用途：給 Apps Script 編輯器用的公開入口——在函式下拉揀 `authorizeAllScopes`
 *   再按執行，就會為全部未授權的範圍出授權畫面。完成之後在執行記錄寫一句
 *   「全部授權範圍已核准。」。
 *
 *   ⚠️ 不要在這裏加任何其他動作（例如寫工作表、開對話框）：編輯器入口沒有
 *   `SpreadsheetApp.getUi()`，而且這個函式的用途只有授權一件事。
 * Args: （無）
 * Returns:
 *   {void}
 * Raises:
 *   Error 授權未完成時，`requireAllScriptScopes_()` 的例外原樣往外拋，
 *     編輯器的執行記錄會顯示失敗。
 */
function authorizeAllScopes() {
  requireAllScriptScopes_();
  Logger.log('全部授權範圍已核准。');
}

/**
 * 用途：全部授權範圍是不是已經核准。只讀，不會要求授權。
 * Args: （無）
 * Returns:
 *   {boolean} false＝仍有未核准的，或者查不到。
 */
function allScopesGranted_() {
  try {
    return ScriptApp.getAuthorizationInfo(ScriptApp.AuthMode.FULL).getAuthorizationStatus() === ScriptApp.AuthorizationStatus.NOT_REQUIRED;
  } catch (err) {
    return false;
  }
}

/**
 * 用途：選單項目「週報系統 ▸ 重新授權（新增權限之後用）」的處理函式。先說明下一步，再呼叫 `requireAllScriptScopes_()`。
 *
 *   ⚠️ 不可以用 try/catch 包住 `requireAllScriptScopes_()`：Google 靠這個例外結束執行，然後彈出授權頁；接住了就只會
 *   顯示一句失敗，授權頁不會出現。由選單執行，Google 不一定會彈出授權頁，所以事先寫明在編輯器執行 `authorizeAllScopes`。
 * Args: （無）
 * Returns:
 *   {void}
 * Raises:
 *   Error 未授權時，`ScriptApp.requireAllScopes()` 的例外原樣往外拋。這是正常流程，不寫 `ErrorLog`。
 */
function menuAuthorizeAllScopes_() {
  var ui = SpreadsheetApp.getUi();
  if (!allScopesGranted_()) {
    ui.alert('重新授權', '按「確定」之後，Google 會彈出授權頁，請選擇帳戶，然後按 Allow。\n\n'
      + '如果沒有彈出授權頁，或者只見到錯誤訊息，請在編輯器授權：\n'
      + '1. 按試算表選單「Extensions ▸ Apps Script」；\n'
      + '2. 在頂端的函式清單選擇 ' + AUTHORIZE_FUNCTION_NAME_ + '；\n'
      + '3. 按「Run」，然後在授權頁按 Allow。\n\n'
      + '完成之後，請按「檢查授權範圍」確認。', ui.ButtonSet.OK);
  }
  requireAllScriptScopes_();
  ui.alert('重新授權', '全部授權範圍已核准。請再按「檢查授權範圍」確認。', ui.ButtonSet.OK);
}
