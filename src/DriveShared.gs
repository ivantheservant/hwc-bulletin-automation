/**
 * DriveShared.gs
 *
 * Drive **進階服務**（`Drive.Files.*`）嘅唯一呼叫點。
 *
 * ─────────────────────────────────────────────────────────────────────
 * ⚠️ 存在理由：Shared Drive ＋ `supportsAllDrives`
 * ─────────────────────────────────────────────────────────────────────
 *
 *   本系統全部檔案都喺 **Shared Drive**（共用雲端硬碟）。Drive 進階服務
 *   **預設淨係睇「我的雲端硬碟」**——對住一個明明存在嘅 Shared Drive
 *   檔案，唔加參數就會回一句
 *
 *       File not found: <fileId>
 *
 *   即係 404。呢個訊息最要命嘅地方係佢**講咗一句假話**：檔案明明喺度，
 *   權限都啱，只係你冇話畀 Drive 知「請埋共用雲端硬碟一齊搵」。
 *
 *   每一個 `Drive.Files.*` 呼叫都**一定**要帶 `supportsAllDrives: true`；
 *   列檔案／搜檔案嗰啲仲要多帶一個 `includeItemsFromAllDrives: true`
 *   （前者係「我識得處理共用雲端硬碟嘅檔案」，後者係「結果入面請包埋
 *   共用雲端硬碟嘅項目」，兩者缺一不可）。
 *
 *   ⚠️ **所以呢個檔案要獨佔全部 `Drive.` 呼叫。** 每個地方自己寫一次
 *   選項物件，就等於每個地方都有一次寫漏嘅機會，而寫漏嘅後果係一個
 *   「檔案不存在」嘅假訊息。`tools/lint-drive-shared.js` 會靜態掃描
 *   `src/`，任何 `Drive.Files.`／`Drive.Drives.` 呼叫嘅同一個語句內冇
 *   `supportsAllDrives` 就報錯。
 *
 * ─────────────────────────────────────────────────────────────────────
 * ⚠️ 呢個檔案受 `tools/lint-readonly-roster.js` 特別管制
 * ─────────────────────────────────────────────────────────────────────
 *
 *   同 `DocxIo.gs`／`ContentSheetIo.gs`／`PublishIo.gs` 一樣：准用 Drive，
 *   但**一個格都唔准出現 `ROSTER_SPREADSHEET_ID`**。Drive 理論上開得到
 *   任何檔案，包括職事表本身；靜態上證明唔到某個執行期變數唔係職事表
 *   ID，但證明得到「呢個檔案由頭到尾拎唔到職事表 ID 呢個設定鍵」。
 *
 *   亦即係話：**唔好喺呢度加任何業務邏輯**。呢度淨係「包一層、補參數」。
 */

'use strict';

/**
 * 用途：全部 `Drive.Files.*` 呼叫共用嘅選項。**單一真相來源。**
 *
 *   ⚠️ 唔好喺呼叫點自己寫 `{ supportsAllDrives: true }`——寫得越多次，
 *   寫漏嘅機會越大，而寫漏嘅表現係一句「檔案不存在」，唔會有人估到
 *   真正原因係少咗一個參數。
 * Args:
 *   extra {Object=} 額外選項，會併喺共用選項之上。
 * Returns:
 *   {Object}
 */
function driveSharedOptions_(extra) {
  var options = { supportsAllDrives: true };
  Object.keys(extra || {}).forEach(function (k) { options[k] = extra[k]; });
  return options;
}

/**
 * 用途：原地覆寫一個檔案嘅內容（檔案 ID 唔變），可以順手改檔名。
 *
 *   ⚠️ `DriveApp` 嘅 `setContent()` 只處理得到文字，餵二進位落去會寫出
 *   一個開得開但係壞嘅檔案。原地覆寫二進位內容只有呢一條路。
 * Args:
 *   fileId {string} 檔案 ID。
 *   blob {Blob} 新內容。
 *   fileName {string=} 選填；有值就一併把檔名設成佢。
 * Returns:
 *   {{fileId:string}} 回傳嘅 ID 一定同傳入嗰個一樣。
 * Raises:
 *   Error 進階服務未啟用（`ReferenceError`）、冇權限、檔案搵唔到——
 *     一律原樣拋出，由呼叫方分類成人睇得明嘅訊息。
 */
function driveUpdateFileContent_(fileId, blob, fileName) {
  var id = String(fileId || '').trim();
  var resource = {};
  var name = String(fileName || '');
  // ⚠️ Drive 進階服務在 appsscript.json 釘死在 **v3**，v3 的檔名欄位叫
  //    `name`（v2 才叫 `title`）。原本這裡寫 `title` 而註解寫「釘死在 v2」
  //    ——註解與 appsscript.json 對不上，而 v3 會靜靜忽略 `title`，於是
  //    「順手改檔名」那一步一直沒有生效（內容照樣覆寫得到，所以沒有人
  //    發現）。見 docs/已知bug類型.md 事故三十七。
  // ⚠️ 用中括號存取而不是點存取：夾在引號之間的 `.name` 會被
  //    tools/scan-staged-secrets.js 誤判成網域（name 是真實 gTLD），
  //    見 docs/已知bug類型.md 事故六。欄位名照樣是 v3 的 name。
  if (name) resource['name'] = name;

  var updated = Drive.Files.update(resource, id, blob, driveSharedOptions_());
  return { fileId: (updated && updated.id) ? updated.id : id };
}

/**
 * 用途：探測 Drive **進階服務**有冇啟用。
 *
 *   ⚠️ 未啟用時 `Drive` 呢個名根本唔存在，會拋 `ReferenceError`。呢個
 *   同「檔案搵唔到」係**兩件完全唔同嘅事**，處理方法亦完全唔同（一個要
 *   去 Apps Script 編輯器撳一次，一個要重新建立檔案），所以一定要分得出。
 * Args: （無）
 * Returns:
 *   {boolean}
 */
function driveAdvancedServiceAvailable_() {
  try {
    return typeof Drive !== 'undefined' && Boolean(Drive.Files);
  } catch (err) {
    return false;
  }
}

/**
 * 用途：2026-11-03：一個檔案的最後修改時間（毫秒）。**只讀修改時間**，不讀內容、不改任何東西。
 *   職事表快取（src/RosterCache.gs）用它判斷職事表有沒有人改過——職事表 ID 由呼叫方傳入，這個檔案仍然不引用
 *   職事表的設定鍵（tools/lint-readonly-roster.js 規則 4）。
 * Args:
 *   fileId {string}
 * Returns:
 *   {?number} 讀不到回 `null`（呼叫方當作「有改過」）。
 */
function driveFileLastUpdatedMillis_(fileId) {
  var id = String(fileId || '').trim();
  if (!id) return null;
  try {
    var updated = DriveApp.getFileById(id).getLastUpdated();
    return (updated instanceof Date && !isNaN(updated.getTime())) ? updated.getTime() : null;
  } catch (err) {
    return null;
  }
}

/**
 * 用途：讀一個檔案嘅 metadata（用嚟確認檔案存唔存在、叫咩名）。
 * Args:
 *   fileId {string} 檔案 ID。
 * Returns:
 *   {?Object} 開唔到回 `null`，**唔拋錯**——呼叫方要分得出「未建立過」
 *     同「建立過但而家開唔到」。
 */
function driveGetFileMetadata_(fileId) {
  var id = String(fileId || '').trim();
  if (!id) return null;
  try {
    return Drive.Files.get(id, driveSharedOptions_());
  } catch (err) {
    return null;
  }
}

/**
 * 用途：喺指定資料夾內，查有冇某個檔名嘅檔案（唔理已刪除嘅）。
 *
 *   ⚠️ 刻意唔用 `DriveApp` 嘅 `Folder.getFilesByName()`／
 *   `DriveApp.searchFiles()`：後者**預設唔搜共用雲端硬碟**，喺 Shared
 *   Drive 上會一律回「搵唔到」，於是「檔名有冇撞」永遠答「冇撞」，
 *   結果就係靜靜覆蓋。
 * Args:
 *   folderId {string} 資料夾 ID。
 *   fileName {string} 要查嘅檔名（完整比對）。
 * Returns:
 *   {number} 同名檔案數目；查唔到（權限、服務未啟用）一律回 `-1`。
 *     ⚠️ `-1` 同 `0` **唔可以**混為一談：`0` 係「查過，冇同名」，
 *     `-1` 係「查唔到」，呼叫方要當作「唔敢肯定，用最保守嘅做法」。
 */
function driveCountFilesByNameInFolder_(folderId, fileName) {
  var folder = String(folderId || '').trim();
  var name = String(fileName || '');
  if (!folder || !name) return -1;

  try {
    var escaped = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    var result = Drive.Files.list(driveSharedOptions_({
      // ⚠️ 兩個選項缺一不可：`supportsAllDrives` 係「我識得處理共用
      // 雲端硬碟嘅檔案」，`includeItemsFromAllDrives` 係「結果入面請
      // 包埋共用雲端硬碟嘅項目」。
      includeItemsFromAllDrives: true,
      // ⚠️ **v3 的欄位名**：查詢用 `name`（v2 是 `title`）、分頁用
      //    `pageSize`（v2 是 `maxResults`）、結果在 `files`（v2 是
      //    `items`）。見 docs/已知bug類型.md 事故三十七。
      q: "'" + folder + "' in parents and name = '" + escaped + "' and trashed = false",
      pageSize: 1,
      fields: 'files(id)'
    }));
    var items = (result && result.files) ? result.files : [];
    return items.length;
  } catch (err) {
    return -1;
  }
}

/**
 * 用途：查一個檔案現時放在哪一個資料夾，以及有沒有被丟進垃圾桶。
 *   填寫介面「開啟本季 Word 資料夾」靠它找出資料夾。
 * Args:
 *   fileId {string} 檔案 ID。
 * Returns:
 *   {?{trashed:boolean, folderId:string}} 查不到（進階服務未啟用、沒有權限、
 *     檔案已被永久刪除）回 `null`，不拋錯；`folderId` 是第一個父資料夾，
 *     沒有就是空字串。
 */
function driveGetFileLocation_(fileId) {
  var id = String(fileId || '').trim();
  if (!id) return null;
  try {
    var file = Drive.Files.get(id, driveSharedOptions_({ fields: 'id,trashed,parents' }));
    var parents = (file && file.parents) ? file.parents : [];
    return { trashed: Boolean(file && file.trashed), folderId: parents.length > 0 ? String(parents[0]) : '' };
  } catch (err) {
    return null;
  }
}

/**
 * 用途：把一個檔案搬進指定資料夾（Shared Drive 內的資料夾也可以），
 *   也就是加上新的父資料夾、並移走舊的父資料夾。
 *   講員表格建立後搬進 `SPEAKER_FORM_FOLDER_ID` 用。
 *
 *   ⚠️ 搬不到會拋錯，由呼叫方決定怎樣向使用者說明；不當成成功。
 * Args:
 *   fileId {string} 檔案 ID。
 *   folderId {string} 目標資料夾 ID。
 * Returns:
 *   {void}
 * Raises:
 *   Error 如果進階服務未啟用、沒有權限、檔案或資料夾不存在。
 */
function driveMoveFileToFolder_(fileId, folderId) {
  var id = String(fileId || '').trim();
  var target = String(folderId || '').trim();
  if (!id || !target) {
    throw new Error('driveMoveFileToFolder_：檔案 ID 與資料夾 ID 都不可以是空的。');
  }
  var current = Drive.Files.get(id, driveSharedOptions_({ fields: 'id,parents' }));
  var oldParents = (current && current.parents) ? current.parents.join(',') : '';
  var args = driveSharedOptions_({ addParents: target, fields: 'id,parents' });
  if (oldParents) args.removeParents = oldParents;
  Drive.Files.update({}, id, null, args);
}

/**
 * 用途：判斷一個檔案或資料夾是不是在 Shared Drive（共用雲端硬碟）內。
 * Args:
 *   fileId {string} 檔案或資料夾 ID。
 * Returns:
 *   {?boolean} 在 Shared Drive 內回 `true`，在「我的雲端硬碟」回 `false`；
 *     查不到（進階服務未啟用、沒有權限）回 `null`。
 *     ⚠️ `null` 與 `false` 不可以混為一談：後者是「查過，不在」，前者是「查不到」。
 */
function driveIsInSharedDrive_(fileId) {
  var id = String(fileId || '').trim();
  if (!id) return null;
  try {
    var file = Drive.Files.get(id, driveSharedOptions_({ fields: 'id,driveId' }));
    return Boolean(file && file.driveId);
  } catch (err) {
    return null;
  }
}

/** Drive 資料夾的 MIME 類型。列出子項時用來分開「檔案」與「資料夾」。 */
var DRIVE_FOLDER_MIME_TYPE_ = 'application/vnd.google-apps.folder';

/**
 * 用途：在指定資料夾內，按名稱列出直屬子項的 ID（不計已刪除的），
 *   可以指定只要「檔案」還是只要「資料夾」。
 *
 *   ⚠️ 與 `driveCountFilesByNameInFolder_()` 一樣，刻意不用 `DriveApp`
 *   的 `getFilesByName()`／`getFoldersByName()`：後者在 Shared Drive 上
 *   可能找不到，於是「已經有一份」永遠答「沒有」，結果每次都新建多一份。
 * Args:
 *   parentId {string} 父資料夾 ID。
 *   name {string} 要查的名稱（完整比對）。
 *   kind {string} `'folder'` 只要資料夾；其餘（包括 `'file'`）只要檔案。
 * Returns:
 *   {?string[]} 符合的 ID，最舊的排第一（按建立時間）；最多 20 個。
 *     查不到（權限、服務未啟用）一律回 `null`。
 *     ⚠️ `null` 與 `[]` 不可以混為一談：`[]` 是「查過，沒有」，`null`
 *     是「查不到」——呼叫方見到 `null` 就不要新建，否則會重複建立。
 */
function driveListChildrenByName_(parentId, name, kind) {
  var parent = String(parentId || '').trim();
  var childName = String(name || '');
  if (!parent || !childName) return null;

  try {
    var escaped = childName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    var result = Drive.Files.list(driveSharedOptions_({
      includeItemsFromAllDrives: true,
      q: "'" + parent + "' in parents and name = '" + escaped + "' and trashed = false and mimeType "
        + (kind === 'folder' ? '=' : '!=') + " '" + DRIVE_FOLDER_MIME_TYPE_ + "'",
      orderBy: 'createdTime',
      pageSize: 20,
      fields: 'files(id)'
    }));
    return ((result && result.files) ? result.files : []).map(function (f) { return f.id; });
  } catch (err) {
    return null;
  }
}

/**
 * 用途：試探 Drive **進階服務**是否真係用得（唔淨係「個名存唔存在」）。
 *   一次最小、唯讀、冇副作用嘅呼叫（列 1 個檔案）。
 *
 *   ⚠️ 畀「完成度自我檢測」用：進階服務未啟用會拋 `ReferenceError`，
 *   已啟用但冇授權／配額用完會拋另一種例外——兩者呢度都當「唔可用」，
 *   訊息原樣帶返出去，由呼叫方決定點樣顯示。
 * Args: （無）
 * Returns:
 *   {{ok:boolean, message:string}}
 */
function probeDriveAdvancedService_() {
  try {
    Drive.Files.list(driveSharedOptions_({ pageSize: 1, fields: 'files(id)' }));
    return { ok: true, message: '可用。' };
  } catch (err) {
    return { ok: false, message: (err && err.message) ? err.message : String(err) };
  }
}

/**
 * 用途：數一個檔案有幾多個版本記錄（Drive 嘅「版本記錄」／revisions）。
 *
 *   ⚠️ 不變量 I10 靠佢做**最終確認**：「對職事表一律唯讀」呢條紀律，
 *   靜態 lint 只證明得到「程式碼裏面冇寫入方法」，呢個函式證明「實際上
 *   真係一個版本都冇多」——兩者嘅證據等級完全唔同。
 *
 *   ⚠️ 這裡**有**帶 `supportsAllDrives`（經 `driveSharedOptions_()`）。
 *   舊註解寫「刻意不加，因為 v2 的 revisions.list 沒有這個參數，傳落去
 *   有機會拋錯」——實測推翻了那個顧慮：`driveListRevisions_()` 一直有
 *   傳，而真實環境回的錯只提到 `fields`，完全沒有提 `supportsAllDrives`。
 *   master 檔案在 Shared Drive 上，帶住它比較穩妥。
 *   `tools/lint-drive-shared.js` 只管 `Drive.Files.`／`Drive.Drives.`
 *   兩個前綴，不會誤判這一行——理由已經寫在那個工具的檔頭。
 *
 *   ⚠️ 版本記錄可能好多頁；呢度只需要**數目**，所以一頁一頁攞落去數，
 *   最多攞 `DRIVE_REVISION_MAX_PAGES_` 頁，超過就當「數唔到」回 `null`
 *   ——寧可講「數唔到」，都好過回一個截斷咗嘅數字然後被人當成真數。
 * Args:
 *   fileId {string} 檔案 ID。呼叫方負責傳入，本檔案唔會自己去攞任何
 *     試算表 ID（見檔頭規則 4）。
 * Returns:
 *   {?number} 版本記錄數目；讀唔到（進階服務未啟用、冇權限、檔案類型
 *     唔支援、頁數太多）一律回 `null`。
 *     ⚠️ `null` 同 `0` **唔可以**混為一談：`0` 係「數過，冇版本」，
 *     `null` 係「數唔到」。
 */
function driveCountRevisions_(fileId) {
  var id = String(fileId || '').trim();
  if (!id) return null;

  try {
    var total = 0;
    var pageToken = null;
    for (var page = 0; page < DRIVE_REVISION_MAX_PAGES_; page++) {
      // ⚠️ **v3 的欄位名**。appsscript.json 把 Drive 進階服務釘死在 v3，
      //    但這裡本來寫的是 v2 的 `items`／`maxResults`，於是每一次呼叫都
      //    回「Invalid field selection items」——而外面的 try/catch 把它變成
      //    `null`（「數唔到」），所以 I10 一直報「驗證不到」而沒有人發現。
      //    見 docs/已知bug類型.md 事故三十七。
      var args = driveSharedOptions_({ pageSize: 1000, fields: 'revisions(id),nextPageToken' });
      if (pageToken) args.pageToken = pageToken;

      var result = Drive.Revisions.list(id, args);
      var items = (result && result.revisions) ? result.revisions : [];
      total += items.length;

      pageToken = (result && result.nextPageToken) ? result.nextPageToken : null;
      if (!pageToken) return total;
    }
    return null; // 頁數超出上限：數唔晒，唔可以回一個截斷咗嘅數字
  } catch (err) {
    return null;
  }
}

/**
 * 用途：列出一個檔案的版本記錄（時間與大小），供「診斷 I06」報告用。
 *   **唯讀**——只叫 `Drive.Revisions.list`，一個位元組都不會寫。
 *
 *   ⚠️ 回 `ok:false` 與回「0 個版本」是**兩件事**：前者代表讀不到
 *   （進階服務未啟用、權限不足、檔案不支援版本記錄），後者代表真的沒有。
 *   混為一談的話，報告會把「未驗過」寫成「沒問題」。
 * Args:
 *   fileId {string} 檔案 ID。
 *   maxItems {number=} 最多回幾多個（預設 20，由新到舊）。
 * Returns:
 *   {{ok:boolean, revisions:Object[], total:number, message:string}}
 *     每個 revision 是 `{id, modifiedDate, fileSize}`。
 */
function driveListRevisions_(fileId, maxItems) {
  var id = String(fileId || '').trim();
  var limit = (maxItems === undefined || maxItems === null) ? 20 : Number(maxItems);
  if (!id) return { ok: false, revisions: [], total: 0, message: '檔案 ID 是空的。' };

  try {
    var all = [];
    var pageToken = null;
    for (var page = 0; page < DRIVE_REVISION_MAX_PAGES_; page++) {
      // ⚠️ v3 的欄位名：`revisions` 不是 `items`、`modifiedTime` 不是
      //    `modifiedDate`、`size` 不是 `fileSize`、修改者是一個物件
      //    `lastModifyingUser` 而不是 `lastModifyingUserName` 那個字串。
      //    見 docs/已知bug類型.md 事故三十七。
      var args = driveSharedOptions_({
        pageSize: 1000,
        fields: 'revisions(id,modifiedTime,size,lastModifyingUser(displayName)),nextPageToken'
      });
      if (pageToken) args.pageToken = pageToken;

      var result = Drive.Revisions.list(id, args);
      var items = (result && result.revisions) ? result.revisions : [];
      items.forEach(function (item) {
        all.push({
          id: String(item.id || ''),
          modifiedDate: String(item.modifiedTime || ''),
          fileSize: (item.size === undefined || item.size === null) ? null : Number(item.size),
          modifiedBy: driveRevisionModifierName_(item)
        });
      });

      pageToken = (result && result.nextPageToken) ? result.nextPageToken : null;
      if (!pageToken) break;
    }

    // 由新到舊，只回頭幾個——報告有行數上限（事故二十一）。
    var newestFirst = all.slice().reverse();
    return {
      ok: true,
      revisions: newestFirst.slice(0, limit),
      total: all.length,
      message: ''
    };
  } catch (err) {
    return {
      ok: false, revisions: [], total: 0,
      message: '讀不到版本記錄：' + ((err && err.message) ? err.message : String(err))
        + '（Drive 進階服務未啟用、權限不足，或者該檔案不支援版本記錄）'
    };
  }
}

/**
 * 用途：由 v3 的 revision 物件取出「誰改的」。**純函式。**
 *
 *   ⚠️ v3 的 `lastModifyingUser` 是一個**物件**（`{displayName, emailAddress…}`），
 *   不是 v2 那個 `lastModifyingUserName` 字串。直接當字串用會得出
 *   `[object Object]`。
 * Args:
 *   item {Object} 一個 revision。
 * Returns:
 *   {string} 取不到回空字串。
 */
function driveRevisionModifierName_(item) {
  var user = (item || {}).lastModifyingUser;
  if (!user) return '';
  if (typeof user === 'string') return user;
  return String(user.displayName || user.emailAddress || '');
}

/** `driveCountRevisions_()` 最多翻幾多頁。超過就當數唔到。 */
var DRIVE_REVISION_MAX_PAGES_ = 20;

// =====================================================================
// AI 助手第一階段：交收資料夾、指令檔、「週報現況」（src/ChatStatusDoc.gs、src/ChatInbox.gs）
// 這一組出錯一律拋出，由呼叫方決定怎樣說明——「讀不到」不可以當成「沒有檔案」。
// =====================================================================

/**
 * 用途：讀一個檔案的指定欄位。
 * Args:
 *   fileId {string}　fields {string} 例如 `'id,name,owners(emailAddress)'`。
 * Returns:
 *   {Object}
 * Raises:
 *   Error 沒有權限、檔案不存在、進階服務未啟用。
 */
function driveGetFileFields_(fileId, fields) {
  return Drive.Files.get(String(fileId || '').trim(), driveSharedOptions_({ fields: fields }));
}

/**
 * 用途：按查詢列出檔案（全部分頁），由舊至新。
 * Args:
 *   query {string} 雲端硬碟查詢。　fields {string} 每個檔案要讀的欄位。
 * Returns:
 *   {Object[]}
 * Raises:
 *   Error 同 `driveGetFileFields_()`。
 */
function driveListFiles_(query, fields) {
  var out = [];
  var token = null;
  do {
    var args = { includeItemsFromAllDrives: true, q: query, orderBy: 'createdTime', pageSize: 100, fields: 'nextPageToken,files(' + fields + ')' };
    if (token) args.pageToken = token;
    var page = Drive.Files.list(driveSharedOptions_(args));
    out = out.concat((page && page.files) ? page.files : []);
    token = (page && page.nextPageToken) ? page.nextPageToken : null;
  } while (token);
  return out;
}

/**
 * 用途：建立一個檔案或資料夾。
 * Args:
 *   resource {Object} 名稱、類型、上層等。　blob {?Blob} 內容；沒有就 `null`。
 * Returns:
 *   {string} 檔案 ID。
 * Raises:
 *   Error 同 `driveGetFileFields_()`。
 */
function driveCreateFile_(resource, blob) {
  return Drive.Files.create(resource, blob, driveSharedOptions_({ fields: 'id' })).id;
}

/**
 * 用途：把一個檔案共用給一個人修改，**不寄出通知電郵**。
 * Args:
 *   fileId {string}　email {string}
 * Returns:
 *   {void}
 * Raises:
 *   Error 共用不到。
 */
function driveAddWriter_(fileId, email) {
  Drive.Permissions.create({ type: 'user', role: 'writer', emailAddress: email }, fileId, driveSharedOptions_({ sendNotificationEmail: false }));
}

/**
 * 用途：移除一項共用。
 * Args:
 *   fileId {string}　permissionId {string}
 * Returns:
 *   {void}
 * Raises:
 *   Error 移除不到。
 */
function driveRemovePermission_(fileId, permissionId) {
  Drive.Permissions.remove(fileId, permissionId, driveSharedOptions_());
}

/**
 * 用途：讀 Google 文件失敗的錯誤。訊息由系統自己寫，不可以有文件內容、網址或檔案 ID（會顯示在填寫介面和寄給同工）。
 * Args:
 *   message {string}　code {string=} 預設 `CHAT_DOC_READ`。
 * Returns:
 *   {Error}
 */
function driveExportError_(message, code) {
  var err = new Error(message);
  err.code = code || 'CHAT_DOC_READ';
  return err;
}

/**
 * 用途：一份 Google 文件的純文字內容。**只讀。**
 *
 *   ⚠️ 不可以改回 `Drive.Files.export()`：真實環境會把文件內容當作錯誤訊息拋出（Response Code: 200，內容是亂碼）。
 *   這裏和職事表系統的做法相同，要有「連接外部服務」權限（`script.external_request`）。
 *   ⚠️ 只可以連接 docs.google.com，因為請求附有系統帳戶的授權。錯誤訊息一律由 `driveExportError_()` 寫。
 * Args:
 *   fileId {string}
 * Returns:
 *   {string} 去掉開頭的 BOM。
 * Raises:
 *   Error（`code:'CHAT_DOC_READ'`）連接不到、狀態碼不是 200、回傳的是網頁（例如登入頁面）。
 *   Error（`code:'CHAT_DOC_EMPTY'`）內容是空白。
 */
function driveExportText_(fileId) {
  var id = String(fileId || '').trim();
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw driveExportError_('檔案編號不正確');
  var res = null;
  try {
    res = UrlFetchApp.fetch('https://docs.google.com/document/d/' + id + '/export?format=txt',
      { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  } catch (err) {
    // 原來的訊息可能有網址，不可以照抄；只分辨是不是未授權。
    throw driveExportError_(/permission|authori[sz]|external_request|權限|授權/i.test(String((err && err.message) || err))
      ? '未有「連接外部服務」權限，請管理員在試算表按「' + AUTHORIZE_MENU_LABEL_ + '」' : '連接不到 Google 文件，請稍後再試');
  }
  var status = Number(res.getResponseCode());
  if (status !== 200) {
    var hint = { 401: '，授權無效，請管理員在試算表按「' + AUTHORIZE_MENU_LABEL_ + '」', 403: '，系統帳戶沒有權限閱讀', 404: '，找不到文件', 429: '，讀取次數太多，請稍後再試' }[status];
    throw driveExportError_('Google 文件回覆狀態碼 ' + status + (hint || (status >= 500 ? '，Google 暫時出現問題，請稍後再試' : '')));
  }
  var blob = res.getBlob();
  var text = String(blob.getDataAsString('UTF-8') || '').replace(/^\ufeff/, '');
  if (/html/i.test(String(blob.getContentType() || '')) || /^\s*<(?:!doctype\s+html|html)[\s>]/i.test(text)) {
    throw driveExportError_('Google 回傳的是網頁（多數是登入頁面），不是文件的文字');
  }
  if (text.replace(/[\s\ufeff]+/g, '') === '') throw driveExportError_('文件內容是空白', 'CHAT_DOC_EMPTY');
  return text;
}

/**
 * 用途：「檢查授權範圍」用：試探有沒有「連接外部服務」權限。只組成請求，不會真的連接。
 * Args: （無）
 * Returns:
 *   {void}
 * Raises:
 *   Error 未授權。
 */
function probeUrlFetchAccess_() {
  UrlFetchApp.getRequest('https://docs.google.com/');
}

/**
 * 用途：一個純文字檔案的內容。
 * Args:
 *   fileId {string}
 * Returns:
 *   {string}
 * Raises:
 *   Error 讀不到。
 */
function driveReadTextFile_(fileId) {
  return DriveApp.getFileById(String(fileId || '').trim()).getBlob().getDataAsString('UTF-8');
}

/**
 * 用途：一個檔案的內容（二進位）。
 * Args:
 *   fileId {string}
 * Returns:
 *   {Blob}
 * Raises:
 *   Error 讀不到。
 */
function driveReadFileBlob_(fileId) {
  return DriveApp.getFileById(String(fileId || '').trim()).getBlob();
}

/**
 * 用途：把 Word 轉成 PDF：先轉成一份暫時的 Google 文件，再匯出 PDF，然後把暫時的文件丟入垃圾桶。
 *
 *   ⚠️ 只用已有的雲端硬碟權限。Google 文件排版和 Word 不完全相同，所以 PDF 只供閱讀和一般列印；正式發佈仍然用同工
 *   由 Word 另存的 PDF。真實環境未驗證過（只有假環境的測試）。
 * Args:
 *   docxBlob {Blob}　pdfName {string}
 * Returns:
 *   {Blob} `application/pdf`。
 * Raises:
 *   Error 轉換不到。
 */
function driveConvertDocxToPdf_(docxBlob, pdfName) {
  var tempId = driveCreateFile_({ name: '（系統轉換 PDF 用，可以刪除）' + pdfName, mimeType: 'application/vnd.google-apps.document' }, docxBlob);
  try {
    return DriveApp.getFileById(tempId).getAs('application/pdf').setName(pdfName);
  } finally {
    try {
      Drive.Files.update({ trashed: true }, tempId, null, driveSharedOptions_());
    } catch (err) {
      // 丟不到只是多一個暫時檔案，名稱已經寫明可以刪除。
    }
  }
}
