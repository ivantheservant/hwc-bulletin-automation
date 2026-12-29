/**
 * Menu.gs
 *
 * 開啟試算表時建立「週報系統」自訂選單。第一輪三個基本項目（初始化工作表、
 * 重新載入設定、關於本系統）之後，第二輪加了兩個職事表唯讀介面的測試項目
 * （處理函式在 RosterDiagnostics.gs），第三輪加了兩個週報資料模型的項目
 * （處理函式在 BulletinDiagnostics.gs），第四輪加了一個開啟填寫介面的項目
 * （處理函式在 WebApp.gs），第四b輪加了一個檢查工作表結構的項目（處理
 * 函式同樣在 WebApp.gs），第五輪加了電郵與自動寄送相關的五個項目（處理
 * 函式在 Mailer.gs／Trigger.gs），第六輪加了一個檢查職事表分歧的項目
 * （處理函式在 RosterDiff.gs），第六b輪加了三個 PersonDisplay／尊稱設定
 * 相關的項目（處理函式在 HonorificSetup.gs），第七輪加了兩個 Word 範本
 * 渲染的項目（處理函式在 BulletinRender.gs），第八輪加了一個「季度填寫表」
 * 子選單（處理函式在 FillMenu.gs；內容表 v2 停用季度填寫表之後改名「季度工具」，
 * 只留與填寫表無關的維護項目）。Apps Script 全部檔案共用一個全域
 * 命名空間，選單引用哪個檔案定義的函式都可以。
 *
 * ⚠️ 第八輪的項目放在**子選單**：主選單已經有 16 個項目，再平鋪下去會
 * 長到看不到底。子選單一律用 `SpreadsheetApp.getUi().createMenu()` 現造，
 * 不可以寫成頂層常數（載入次序，見 docs/已知bug類型.md 事故一）。
 *
 * ⚠️ 每個 `menuXxx_()` 的 catch 分支都要呼叫 `logMenuError_()`
 * （`src/ErrorLog.gs`）寫一筆 `ErrorLog`（`SOURCE='MENU'`），再顯示
 * `ui.alert()`——不能只顯示對話框、不留記錄，見 docs/已知bug類型.md 事故七。
 */

'use strict';

/**
 * 內容表 v2：「季度填寫表」子選單停用之後改名「季度工具」。選單與各處提示（例如「初始化工作表」
 * 新建表設定保護失敗時叫人按的路徑）共用這一個字串，名稱一改兩處一齊改。
 */
var QUARTER_TOOLS_MENU_LABEL_ = '季度工具';

/**
 * 用途：Apps Script 簡易觸發器，開啟試算表時自動執行，建立「週報系統」選單。
 * Args: （無，簡易觸發器固定簽章）
 * Returns:
 *   {void}
 * Raises:
 *   Error 不在試算表介面執行（例如在 Apps Script 編輯器直接執行）時，
 *     `SpreadsheetApp.getUi()` 拋錯。
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu(APP_NAME)
    .addItem('初始化工作表', 'menuInitializeAllSheets_')
    .addItem('重新載入設定（唯讀）', 'menuReloadConfig_')
    .addItem('檢查工作表結構', 'menuCheckSheetSchema_')
    .addItem('關於本系統', 'menuAbout_')
    .addItem('設定差異檢查（唯讀）', 'menuConfigDiffReport_')
    .addItem('測試讀取職事表', 'menuTestReadRoster_')
    .addItem('測試讀取職事表（全季）', 'menuTestReadRosterQuarter_')
    .addItem('建立本季空白週報', 'menuCreateBlankBulletinWeeks_')
    // ⚠️ 名稱要答到幹事最怕那條問題：「會不會覆寫我填的東西？」
    //    見 docs/待確認事項.md Z-1。
    .addItem('補抓空白的事奉欄位（整季，不覆寫已填的）', 'menuBackfillRoster_')
    // R-035：封存只是「預設不顯示」，一格資料都不會刪。名稱要講到。
    .addItem('立即整理舊季度（封存，不刪資料）', 'menuRunQuarterRetention_')
    // R-055：清理測試季度用；列出事實、確認之後才封存。
    .addItem('封存指定季度…', 'menuArchiveQuarter_')
    .addItem('取消封存季度（完全還原）', 'menuUnarchiveQuarter_')
    // R-037：上線前檢查——答的是「今日可不可以真的上線」，
    // 與「完成度自我檢測」（設定齊不齊）是兩條不同的問題。
    .addItem('上線前檢查（唯讀）', 'menuRunGoLiveCheck_')
    .addItem('由職事表建立 PersonDisplay 骨架', 'menuBuildPersonDisplaySkeleton_')
    .addItem('套用尊稱對照表', 'menuApplyHonorificLookup_')
    .addItem('尊稱未設定報告', 'menuHonorificMissingReport_')
    .addItem('預覽本週週報資料', 'menuPreviewBulletinModel_')
    .addItem('檢查職事表分歧', 'menuCheckRosterDiff_')
    .addItem('開啟填寫介面', 'menuOpenWebApp_')
    .addItem('產生本週週報（Word）', 'menuGenerateBulletinDocx_')
    .addItem('產生本季全部週報（Word）', 'menuGenerateQuarterBulletinsBatch_')
    .addItem('檢查範本佔位符', 'menuInspectTemplatePlaceholders_')
    .addItem('全季流程演練', 'menuRunQuarterRehearsal_')
    .addItem('完成度自我檢測', 'menuRunSelfCheck_')
    .addItem('本季待填清單', 'menuShowQuarterMissingFieldsList_')
    .addItem('檢查授權範圍', 'menuCheckAuthorizationScopes_')
    // 第二批測試修正 G1：Google 逐項授權，執行用不到新範圍的函式不會出
    // 授權畫面；這一項一次過要求全部範圍（處理函式在 Authorize.gs）。
    .addItem(AUTHORIZE_MENU_LABEL_, 'menuAuthorizeAllScopes_')
    .addSeparator()
    .addItem('從內容表匯入', 'menuImportFromContentSheet_')
    .addSubMenu(SpreadsheetApp.getUi().createMenu('內容表')
      .addItem('建立本季內容表', 'menuCreateContentSheet_')
      .addItem('寄出內容表連結', 'menuSendContentSheetInvite_')
      .addItem('從內容表匯入', 'menuImportFromContentSheet_'))
    .addSeparator()
    // R-001：一次過建立 master 發佈檔案。之後每次發佈都覆寫同一個檔案，
    // 所以這一項按過一次就不用再按（再按也只會顯示三條連結，不會重建）。
    .addItem('建立 master 發佈檔案', 'menuCreateMasterPublishFile_')
    .addItem('發佈版本記錄（唯讀）', 'menuShowPublishRevisions_')
    .addSeparator()
    // R-027 自測機。⚠️ 全部只碰 Config SELFTEST_QUARTER_ID 那一季，
    // 而且開跑前一定先斷言 DRY_RUN=TRUE，見 src/SelfTest.gs 的檔頭。
    .addSubMenu(SpreadsheetApp.getUi().createMenu('測試工具')
      .addItem('跑一次不變量檢查（唯讀）', 'menuRunInvariants_')
      .addItem('診斷 I03（唯讀）', 'menuDiagnoseI03_')
      .addItem('診斷 I04（唯讀）', 'menuDiagnoseI04_')
      .addItem('診斷 I06（唯讀）', 'menuDiagnoseI06_')
      .addItem('重新對齊 I06', 'menuRealignI06_')
      .addSeparator()
      .addItem('跑自測（沙盒季度，DRY_RUN）', 'menuRunSelfTest_')
      .addItem('繼續跑自測', 'menuResumeSelfTest_')
      .addItem('查看自測報告', 'menuShowSelfTestReport_')
      .addSeparator()
      .addItem('⚠️ 亂行機（沙盒季度，DRY_RUN）', 'menuRunMonkey_')
      .addItem('繼續亂行', 'menuResumeMonkey_'))
    .addSeparator()
    // 內容表 v2：季度填寫表（Fill_<季度>）已停用，子選單改名「季度工具」，只留下與填寫表無關的
    // 維護項目。安裝／移除 onEdit 觸發器那兩項保留，因為同一個觸發器（onFillGridEdit_）同時負責
    // Config 人手改動的稽核（事故四十三），名稱改為講它現在真正做的事。
    .addSubMenu(SpreadsheetApp.getUi().createMenu(QUARTER_TOOLS_MENU_LABEL_)
      .addItem('整理清單次序', 'menuResequenceLists_')
      .addItem('修復被轉成數字的文字欄位', 'menuRepairTextColumns_')
      .addItem('由常設時間表產生本季團契', 'menuGenerateFellowships_')
      .addSeparator()
      .addItem('立即備份本季', 'menuBackupQuarter_')
      .addItem('還原到某個備份', 'menuRestoreQuarter_')
      .addSeparator()
      .addItem('設定工作表保護', 'menuApplySheetProtection_')
      .addSeparator()
      .addItem('安裝 Config 改動稽核觸發器', 'menuInstallFillEditTrigger_')
      .addItem('移除 Config 改動稽核觸發器', 'menuRemoveFillEditTrigger_')
      .addSeparator()
      // 內容表 v2：部署之後按一次（先預覽、後「是／否」，可以重複執行）。見 src/RetireLegacy.gs。
      .addItem(RETIRE_LEGACY_MENU_LABEL_, 'menuRetireLegacyFeatures_'))
    .addItem('試寄下週週報（依 DRY_RUN 設定）', 'menuTestSendBulletin_')
    .addItem('試寄星期一草稿預覽信（依 DRY_RUN 設定）', 'menuTestSendPreviewNotice_')
    .addItem('預覽週報郵件內容', 'menuPreviewBulletinEmail_')
    .addItem('安裝自動寄送觸發器', 'menuInstallSendTrigger_')
    .addItem('移除自動寄送觸發器', 'menuRemoveSendTrigger_')
    .addItem('查看觸發器狀態', 'menuShowTriggerStatus_')
    .addToUi();
}

/**
 * 用途：選單項目「初始化工作表」的處理函式。呼叫 initializeAllSheets_()，
 *   用對話框回報結果；失敗時顯示錯誤訊息，不會讓例外靜靜消失。
 * Args: （無）
 * Returns:
 *   {void}
 * Raises:
 *   （無）失敗時寫 `ErrorLog` 並用對話框顯示。
 */
function menuInitializeAllSheets_() {
  var ui = SpreadsheetApp.getUi();
  try {
    var summary = initializeAllSheets_();
    var seedRows = summary.seedRowsAdded;
    var refused = summary.refusedSheets || [];
    var lines = [];
    if (refused.length > 0) {
      lines.push('⚠️ 以下 ' + refused.length + ' 張工作表沒有改寫（第 1、2 行一格都沒有寫）：');
      refused.forEach(function (r) { lines.push('　' + refusedSheetLine_(r)); });
      lines.push('');
    }
    lines = lines.concat([
      '已建立／確認 ' + (summary.sheetsEnsured - refused.length) + ' 張工作表。',
      'Config 新增 ' + summary.configKeysAdded + ' 個設定鍵。',
      'PostDisplay 新增 ' + seedRows.POST_DISPLAY + ' 行。',
      'MergeGroups 新增 ' + seedRows.MERGE_GROUPS + ' 行。',
      'ProgramTemplates 新增 ' + seedRows.PROGRAM_TEMPLATES + ' 行。',
      'EmailTemplates 新增 ' + seedRows.EMAIL_TEMPLATES + ' 行。',
      ''
    ]);

    // ⚠️ 初始化**改寫過既有 Config 值**的話，一定要逐條列出來給人看。
    //    「系統自己幫你改了設定」如果只寫進 Diagnostics，實際上等於沒有講
    //    ——見 docs/已知bug類型.md 事故四十三。
    var upgrades = (summary.configUpgrades && summary.configUpgrades.upgrades) || [];
    if (upgrades.length > 0) {
      lines.push('⚠️ 更新了 ' + upgrades.length + ' 個系統種下的過時預設值：');
      summary.configUpgrades.lines.forEach(function (line) { lines.push(line); });
      lines.push('（只會動白名單上的鍵，而且只在現值仍然等於舊預設值時才動；'
        + '你自己改過的值一律不會被碰。已記入 AuditLog。）');
      lines.push('');
    }

    // 2026-11-04：系統電郵範本更新為新預設值（只動仍然是舊預設值的格）。
    var templateUpgrades = (summary.emailTemplateUpgrades && summary.emailTemplateUpgrades.upgrades) || [];
    if (templateUpgrades.length > 0) {
      lines.push('⚠️ 更新了 ' + templateUpgrades.length + ' 格系統電郵範本（EmailTemplates）：');
      summary.emailTemplateUpgrades.lines.forEach(function (line) { lines.push(line); });
      lines.push('（只動仍然是系統舊預設值的格；人手改過的一律不碰。已記入 AuditLog。）');
      lines.push('');
    }

    // 第二批測試修正 G8：新建的受保護工作表已即時設定保護（或設定失敗要補設）。
    var protectionLines = buildNewSheetProtectionLines_(summary.newSheetProtection);
    if (protectionLines.length > 0) {
      protectionLines.forEach(function (line) { lines.push(line); });
      lines.push('');
    }

    // 2026-10-27：程序範本改為跟每週標題的一次性清理（只在真的做了那一次才列出）。
    var templateLines = (summary.programTemplateAuto && summary.programTemplateAuto.lines) || [];
    if (templateLines.length > 0) {
      templateLines.forEach(function (line) { lines.push(line); });
      lines.push('');
    }

    lines.push('詳情見 Diagnostics 工作表。');
    ui.alert(refused.length > 0 ? '⚠️ 初始化完成，但有工作表沒有改寫' : '初始化完成', lines.join('\n'), ui.ButtonSet.OK);
  } catch (err) {
    logMenuError_('menuInitializeAllSheets_', err);
    ui.alert('初始化失敗', enrichAuthError_(err), ui.ButtonSet.OK);
  }
}

/**
 * 用途：選單項目「重新載入設定（唯讀）」的處理函式。清除 Config 快取後
 *   重新讀取，用對話框列出目前全部設定值；空白的值一律顯示「（未設定）」，
 *   不會直接印出空白（避免看起來像是讀取失敗）。這個對話框只讀不寫，
 *   不會修改 Config 工作表任何內容。
 * Args: （無）
 * Returns:
 *   {void}
 */
function menuReloadConfig_() {
  var ui = SpreadsheetApp.getUi();
  try {
    clearConfigCache_();
    var all = loadConfigCache_();
    var keys = Object.keys(all).sort();
    var lines = keys.map(function (k) {
      var v = all[k];
      return k + '：' + (v === '' ? '（未設定）' : v);
    });
    ui.alert('目前設定值（共 ' + keys.length + ' 項）', lines.join('\n'), ui.ButtonSet.OK);
  } catch (err) {
    logMenuError_('menuReloadConfig_', err);
    ui.alert('讀取設定失敗', enrichAuthError_(err), ui.ButtonSet.OK);
  }
}

/**
 * 用途：選單項目「關於本系統」的處理函式，顯示系統名稱、版本與 repo 網址。
 * Args: （無）
 * Returns:
 *   {void}
 */
function menuAbout_() {
  var ui = SpreadsheetApp.getUi();
  var lines = [
    congregationName_() + APP_NAME + '　版本 ' + APP_VERSION,
    '（更新說明：repo 的 docs/更新說明.md；設定與預設值的分別：選單「設定差異檢查」）',
    '',
    'Repo：' + REPO_URL,
    '姊妹專案（職事表系統）：' + ROSTER_REPO_URL
  ];
  ui.alert('關於本系統', lines.join('\n'), ui.ButtonSet.OK);
}
