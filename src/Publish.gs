/**
 * Publish.gs
 *
 * 發佈及匯出（R-001 至 R-009）嘅業務邏輯：版本號、發佈前檢查、執行發佈、
 * 寄出通知、頂部狀態列。
 *
 * 分層：全部 Drive IO 喺 `src/PublishIo.gs`（嗰個檔案受 lint 特別管制），
 * 呢度只負責邏輯、讀寫本試算表、同 Config。
 *
 * ─────────────────────────────────────────────────────────────────────
 * 核心設計：條連結點解永遠唔變
 * ─────────────────────────────────────────────────────────────────────
 *
 *   master 連結 = Shared Drive 入面**一個固定嘅 PDF 檔案**，權限「知道
 *   連結的人可檢視」。每次發佈**原地覆寫佢嘅內容**，檔案 ID 唔變，所以
 *   條連結永遠唔變，可以印上教會網站。
 *
 *   PDF 由幹事喺 Word 另存——Apps Script 轉唔到忠於版面嘅 PDF（週報用咗
 *   18 款字型、文字方塊同 A5 版面，轉 Google 文件會走樣）。呢一步刻意
 *   保留人手，順便多一道覆核：發佈出去嘅嘢一定有人親眼睇過。
 *
 * ─────────────────────────────────────────────────────────────────────
 * ⚠️ 未填欄位只有一個真相來源
 * ─────────────────────────────────────────────────────────────────────
 *
 *   發佈前檢查嗰個「未填欄位」清單，一律由 `buildBulletinModel_()` 嘅
 *   `missing` 嚟——**唔可以喺呢度另寫一套判斷**。同一個狀態兩個真相來源，
 *   遲早會出現「填寫介面話填齊咗、發佈前檢查話仲差三項」呢種冇得解釋
 *   嘅情況（見 docs/已知bug類型.md 事故二十二嘅同一類問題）。
 */

'use strict';

/** 存檔副本檔名嘅格式。`{{SERVICE_DATE}}` 同 `{{VERSION_NO}}` 會被代入。 */
var PUBLISH_ARCHIVE_NAME_PATTERN_ = '{{SERVICE_DATE}}_{{CONGREGATION}}週報_v{{VERSION_NO}}.pdf';

/** `EmailTemplates` 入面發佈通知嗰個範本嘅鍵。 */
var PUBLISH_TEMPLATE_ID_ = 'PUBLISH_NOTICE';

/** `SendLog.STATUS` 裏面代表「發佈通知」（發佈加寄出）的值。 */
var PUBLISH_SEND_STATUS_ = 'PUBLISH';

/**
 * `SendLog.STATUS`：只寄出、不發佈的通知（第二批測試修正 G2）。
 *
 * ⚠️ 與 `PUBLISH` 分開，令 `SendLog` 與 `AuditLog`（`WEBAPP_SEND_NOTICE`
 * 對 `PUBLISH_BULLETIN`）講同一件事：這一次有沒有發佈。凡是由
 * `SendLog.STATUS` 反推「這是發佈通知」的地方（目前只有不變量 I04 的
 * `invariantSendGroupsForStatus_()`），兩個值都要認。
 */
var SEND_ONLY_SEND_STATUS_ = 'SEND_ONLY';

/** 「我自己」呢個收件選項嘅鍵。刻意唔係 `Recipients` 嘅組別名。 */
var PUBLISH_GROUP_SELF_ = 'SELF';

/**
 * ScriptProperties 內「某個主日最後一次成功發佈」嘅鍵前綴。
 *
 * ⚠️ 刻意**唔用 `PublishLog.PUBLISHED_AT`** 做防重複判斷：Sheets 讀返
 * 出嚟嘅日期會經過型別正規化，秒級精度唔可靠；而防重複要比嘅係「幾秒
 * 之內」。ScriptProperties 存一個純毫秒數，兩邊都冇歧義。
 */
var PUBLISH_LAST_KEY_PREFIX_ = 'PUBLISH_LAST|';

/** ScriptProperties 內「建立 master 時嗰個佔位 PDF」嘅指紋。 */
var PUBLISH_PLACEHOLDER_FINGERPRINT_KEY_ = 'PUBLISH_PLACEHOLDER_FINGERPRINT';

/**
 * ScriptProperties 內「最後一次成功發佈嘅是哪一期、第幾版、內容指紋」。
 *
 * ⚠️ 不變量 I06 靠佢：「`PublishLog` 最新一行嘅版本，對唔對得上 master
 * 檔案目前內容」。冇呢個記錄嘅話，兩者根本冇得比——`PublishLog` 只有
 * 版本號，master 只有內容，中間欠一條把兩者綁埋嘅線。
 *
 * ⚠️ 刻意存喺 ScriptProperties 而唔係加一欄落 `PublishLog`：呢個係
 * **驗證用嘅中介狀態**，唔係發佈紀錄本身嘅一部分；而且 `PublishLog`
 * 係人手唯讀嘅正式紀錄，唔應該為咗自測機而改佢嘅結構。
 */

/** 攞指令碼鎖最多等幾多毫秒。 */
var PUBLISH_LOCK_WAIT_MS_ = 20000;

// =====================================================================
// Config
// =====================================================================

/**
 * 這一次執行之內的 master 檔案覆寫。`null` ＝ 沒有覆寫，照讀 Config。
 *
 * ⚠️ **刻意是一個記憶體變數，不是 Config 的一格。** 這是
 * docs/已知bug類型.md 事故四十三的修法：自測機與亂行機要驗真實的發佈
 * 流程，又絕對不可以碰正式那個 master 檔案，舊做法是**暫時把沙盒 ID
 * 寫入 Config 的 `PUBLISHED_PDF_FILE_ID`，跑完再用 `finally` 還原**。
 *
 * 那個做法有一個 `finally` 救不到的洞：Apps Script 執行被**硬中斷**時
 * （六分鐘上限、使用者撳停、配額用盡），`finally` 根本不會執行，於是
 * 沙盒 ID 就永遠留在正式那一格——而且因為中斷發生在寫入之後，連
 * `AuditLog` 都沒有一筆。之後每一次真實發佈都會寫進沙盒檔案。
 *
 * 改成記憶體變數之後，執行一死覆寫就跟住死，Config 由頭到尾一格未動。
 */
var PUBLISH_MASTER_FILE_ID_OVERRIDE_ = null;

/**
 * 用途：設定「這一次執行之內」的 master 檔案覆寫。
 *
 *   ⚠️ 只有自測機與亂行機用。正式路徑一律讀 Config。
 * Args:
 *   fileId {?string} 檔案 ID；傳 `null`／空字串即取消覆寫。
 * Returns:
 *   {void}
 */
function setPublishMasterFileIdOverride_(fileId) {
  var id = String(fileId === null || fileId === undefined ? '' : fileId).trim();
  PUBLISH_MASTER_FILE_ID_OVERRIDE_ = id ? id : null;
}

/**
 * 用途：目前生效的 master 檔案 ID（覆寫優先，否則讀 Config）。
 * Args: （無）
 * Returns:
 *   {string}
 */
function effectivePublishMasterFileId_() {
  if (PUBLISH_MASTER_FILE_ID_OVERRIDE_) return PUBLISH_MASTER_FILE_ID_OVERRIDE_;
  return String(getConfig_(CONFIG_KEYS.PUBLISHED_PDF_FILE_ID, '') || '').trim();
}

/**
 * v3：「這一次執行之內」略過發佈時窗（只限該週）的檢查。只有自測機（沙盒季度的主日永遠不在時窗之內）
 * 經 `setPublishWindowBypass_()` 設定；與上面的 master 覆寫同一個做法：只活在記憶體，執行一死就跟住死。
 * ⚠️ 不可以由前端送來的 payload 決定（任何人開主控台就可以加一個欄位）。
 */
var PUBLISH_WINDOW_BYPASS_ = false;

/**
 * 用途：設定／取消「這一次執行之內略過發佈時窗」。只有自測機用。
 * Args:
 *   on {boolean}
 * Returns:
 *   {void}
 */
function setPublishWindowBypass_(on) {
  PUBLISH_WINDOW_BYPASS_ = on === true;
}
/**
 * 用途：一次過讀齊發佈要用嘅全部 Config。集中一處，方便測試，亦避免
 *   逐個函式各自讀（讀漏一個好難查）。
 * Args: （無）
 * Returns:
 *   {{masterFileId:string, masterFolderId:string, masterFileName:string,
 *     archiveFolderId:string, sendGroups:string[], attachPdf:boolean,
 *     maxPdfMb:number, dedupSec:number, sendOnlyDedupSec:number, timezone:string, dryRun:boolean,
 *     churchName:string}}
 *   `dedupSec` 是發佈的防重複（Config `PUBLISH_DEDUP_SEC`）；`sendOnlyDedupSec` 是只寄出的防重複
 *   （D11，Config `SEND_ONLY_DEDUP_SEC`，預設 600）。兩個讀不到或是負數都退回各自的預設值。
 */
function publishConfig_() {
  var maxMb = normalizeInt_(getConfig_(CONFIG_KEYS.PUBLISH_MAX_PDF_MB, '10'));
  var dedupSec = normalizeInt_(getConfig_(CONFIG_KEYS.PUBLISH_DEDUP_SEC, '30'));
  var sendOnlyDedupSec = normalizeInt_(getConfig_(CONFIG_KEYS.SEND_ONLY_DEDUP_SEC, '600'));
  return {
    // ⚠️ 經 effectivePublishMasterFileId_()：自測機／亂行機用記憶體覆寫，
    //    不會碰 Config 那一格。理由見 PUBLISH_MASTER_FILE_ID_OVERRIDE_。
    masterFileId: effectivePublishMasterFileId_(),
    masterFolderId: String(getConfig_(CONFIG_KEYS.PUBLISHED_PDF_FOLDER_ID, '') || '').trim(),
    masterFileName: applyCongregationToken_(getConfig_(CONFIG_KEYS.PUBLISHED_PDF_NAME, '{{CONGREGATION}}週報（最新一期）.pdf')),
    archiveFolderId: String(getConfig_(CONFIG_KEYS.PUBLISHED_ARCHIVE_FOLDER_ID, '') || '').trim(),
    sendGroups: getConfigTextList_(CONFIG_KEYS.PUBLISH_SEND_GROUPS, 'CC,DB,ADMIN'),
    attachPdf: normalizeBoolean_(getConfig_(CONFIG_KEYS.PUBLISH_ATTACH_PDF, 'TRUE')) === true,
    maxPdfMb: (maxMb === null || maxMb <= 0) ? 10 : maxMb,
    dedupSec: (dedupSec === null || dedupSec < 0) ? 30 : dedupSec,
    sendOnlyDedupSec: (sendOnlyDedupSec === null || sendOnlyDedupSec < 0) ? 600 : sendOnlyDedupSec,
    timezone: getConfig_(CONFIG_KEYS.SYS_TIMEZONE, 'Pacific/Auckland'),
    dryRun: isDryRun_(),
    churchName: getConfig_(CONFIG_KEYS.CHURCH_NAME, '')
  };
}

/**
 * 用途：由雲端硬碟檔案 ID 砌出「檢視」連結。純函式。
 *   `masterPdfLinks_()` 與 Word 最新版的連結共用這一個，網址格式只有一處。
 * Args:
 *   fileId {string} 檔案 ID。
 * Returns:
 *   {string} `fileId` 是空就回空字串（顯示一條開不到的連結比不顯示更差）。
 */
function driveFileViewUrl_(fileId) {
  var id = String(fileId || '').trim();
  return id ? ('https://drive.google.com/file/d/' + id + '/view') : '';
}

/**
 * 用途：由雲端硬碟資料夾 ID 砌出「開啟資料夾」連結。純函式。
 * Args:
 *   folderId {string} 資料夾 ID。
 * Returns:
 *   {string} `folderId` 是空就回空字串。
 */
function driveFolderViewUrl_(folderId) {
  var id = String(folderId || '').trim();
  return id ? ('https://drive.google.com/drive/folders/' + id) : '';
}

/**
 * 用途：由 master 檔案 ID 砌出三條連結。**純函式。**
 *
 *   三條各有用途：`view` 畀會眾撳、`preview` 畀網站直接嵌入 iframe、
 *   `download` 畀想存落電話嗰啲人。三條全部指住同一個檔案 ID。
 * Args:
 *   fileId {string} master 檔案 ID。
 * Returns:
 *   {{view:string, preview:string, download:string}} `fileId` 係空就三條
 *     都係空字串（顯示一條開唔到嘅連結，比唔顯示更差）。
 */
function masterPdfLinks_(fileId) {
  var id = String(fileId || '').trim();
  if (!id) return { view: '', preview: '', download: '' };
  return {
    view: driveFileViewUrl_(id),
    preview: 'https://drive.google.com/file/d/' + id + '/preview',
    download: 'https://drive.google.com/uc?export=download&id=' + id
  };
}

/**
 * 用途：砌存檔副本嘅檔名。**純函式。**
 * Args:
 *   isoDate {string} 主日日期，yyyy-MM-dd。
 *   versionNo {number} 版本號。
 * Returns:
 *   {string} 例如 `2027-11-07_粵語堂週報_v3.pdf`。
 */
function buildArchiveFileName_(isoDate, versionNo) {
  return applyCongregationToken_(PUBLISH_ARCHIVE_NAME_PATTERN_)
    .replace('{{SERVICE_DATE}}', String(isoDate || ''))
    .replace('{{VERSION_NO}}', String(versionNo || 1));
}

// =====================================================================
// 上載 PDF 嘅驗證
// =====================================================================

/**
 * 用途：驗證上載嘅檔案真係一個 PDF、而且冇超過大小上限。**純函式。**
 *
 *   ⚠️ **唔可以用副檔名判斷**：檔名純粹係使用者打嘅字，改個 `.pdf` 就
 *   呃得過。真正嘅判斷係頭四個位元組 `%PDF`（0x25 0x50 0x44 0x46）——
 *   PDF 規格要求每個檔案都以呢四個字元開頭。
 *
 *   ⚠️ Apps Script `Utilities.base64Decode()` 回嘅係 **signed byte**
 *   （-128..127）。`%PDF` 四個字元嘅碼位全部細過 128，所以直接比數字
 *   係安全嘅；但如果日後要驗其他 magic bytes，記得先 `& 0xFF`。
 * Args:
 *   bytes {number[]} 解碼之後嘅位元組陣列。
 *   maxMb {number} 大小上限（MB），Config `PUBLISH_MAX_PDF_MB`。
 * Returns:
 *   {{ok:boolean, reason:string, message:string, sizeMb:number}}
 *     `ok:true` 時 `reason`／`message` 係空字串。
 */
function validateUploadedPdf_(bytes, maxMb) {
  var list = bytes || [];
  var sizeMb = Math.round((list.length / (1024 * 1024)) * 100) / 100;
  var limit = Number(maxMb) > 0 ? Number(maxMb) : 10;

  if (list.length === 0) {
    return {
      ok: false, reason: 'EMPTY_FILE', sizeMb: 0,
      message: '上載的檔案是空的（0 個位元組），無法發佈。請確認在 Word 另存 PDF 時沒有出錯，然後重新選擇檔案。'
    };
  }

  var magic = [0x25, 0x50, 0x44, 0x46]; // %PDF
  var isPdf = list.length >= 4 && magic.every(function (expected, i) {
    return (Number(list[i]) & 0xFF) === expected;
  });
  if (!isPdf) {
    return {
      ok: false, reason: 'NOT_PDF', sizeMb: sizeMb,
      message: '這不是 PDF 檔案。系統檢查了檔案開頭的內容，發現它並不是以 PDF 的標記開始'
        + '（副檔名叫甚麼並不作準）。請在 Word 用「另存新檔」並選擇「PDF」格式，然後重新選擇那一個檔案。'
    };
  }

  if (sizeMb > limit) {
    return {
      ok: false, reason: 'TOO_LARGE', sizeMb: sizeMb,
      message: '這個 PDF 有 ' + sizeMb + ' MB，超過了上限 ' + limit + ' MB，因此拒絕發佈。'
        + '請在 Word 另存 PDF 時選擇較低的圖片解析度，或者在 Config 的 '
        + CONFIG_KEYS.PUBLISH_MAX_PDF_MB + ' 調高上限。'
    };
  }

  return { ok: true, reason: '', message: '', sizeMb: sizeMb };
}

// =====================================================================
// PublishLog：版本號與最新一行
// =====================================================================

/**
 * 用途：把 `PublishLog` 一行嘅 `SERVICE_DATE` 正規化成 yyyy-MM-dd。
 *   **純函式。**
 * Args:
 *   row {Object} `PublishLog` 一行。
 * Returns:
 *   {string} 讀唔到回空字串。
 */
function publishRowIsoDate_(row) {
  var v = (row || {}).SERVICE_DATE;
  if (Object.prototype.toString.call(v) === '[object Date]') return formatIsoDate_(v);
  return String(v || '').trim();
}

/**
 * 用途：讀 `PublishLog` 的**正式**紀錄——排除 `IS_SELFTEST=TRUE` 那些行。
 *
 *   ⚠️ R-037 §2.2：**凡是給人看的正式報表，一律要經這一支。**
 *   自測機與亂行機會在沙盒季度真的發佈，寫入 `IS_SELFTEST=TRUE` 的行。
 *   那些行混進正式報表的話：
 *     - 頂部狀態列會顯示一個沙盒主日做「目前已發佈」；
 *     - 「最近一次發佈」會指住一個根本沒有寄給會眾的期數；
 *     - 發佈前檢查會以為「上一次發佈」是某個 2030 年的主日。
 *   三者都不會報錯，只會靜靜講錯——正是最難查的一類。
 *
 *   ⚠️ 刻意用 `!== true` 而不是 `=== false`：舊資料那一欄可能是空白，
 *   空白代表「不是自測」（自測那條路一定會明確寫 TRUE）。
 * Args: （無）
 * Returns:
 *   {Object[]} 讀不到時回空陣列（**不拋錯**——狀態列只是一行提示，
 *     讀不到不應該令整個介面載入不到）。
 */
function readOfficialPublishLogRows_() {
  try {
    return readSheet_(SHEETS.PUBLISH_LOG).filter(function (r) { return r.IS_SELFTEST !== true; });
  } catch (err) {
    return [];
  }
}

/**
 * 用途：由 `PublishLog` 揀出**同一類**的行——正式的跟正式的比，自測的跟
 *   自測的比。**純函式。**
 *
 *   ⚠️ 這一支是版本號專用，不是報表用。版本號問的問題跟報表不同：
 *   報表問「這是不是正式紀錄」，版本號問「**這一行的版本號會不會跟我撞**」。
 *   兩個問題答案不同，用同一支函式就會出事——把自測的行濾走之後，
 *   自測發佈每一次都算成第 1 版，寫出兩行同樣是 v1 的紀錄。
 *   見 docs/已知bug類型.md 事故四十六。
 *
 *   空白／取不到的 `IS_SELFTEST`（欄位加入之前寫的舊行）當成**正式**，
 *   與 `readOfficialPublishLogRows_()` 一致。
 * Args:
 *   rows {Object[]} `readSheet_(SHEETS.PUBLISH_LOG)` 的輸出。
 *   isSelfTest {boolean} 要哪一類。
 * Returns:
 *   {Object[]}
 */
function publishLogRowsOfKind_(rows, isSelfTest) {
  var want = isSelfTest === true;
  return (rows || []).filter(function (r) { return (r.IS_SELFTEST === true) === want; });
}

/**
 * 用途：算出某一個主日下一次發佈應該係第幾版。**純函式。**
 *
 *   同一個主日再發佈就加一；同一個主日從來未發佈過就係第 1 版。
 *   ⚠️ 刻意**唔用「行數 + 1」**：`PublishLog` 混住唔同主日嘅記錄，
 *   版本號係「呢個主日嘅第幾版」，唔係「整張表嘅第幾行」。
 * Args:
 *   rows {Object[]} `readSheet_(SHEETS.PUBLISH_LOG)` 嘅輸出。
 *   isoDate {string} 主日日期，yyyy-MM-dd。
 * Returns:
 *   {number} 由 1 起。
 */
function nextPublishVersion_(rows, isoDate) {
  var target = String(isoDate || '').trim();
  var max = 0;
  (rows || []).forEach(function (row) {
    if (publishRowIsoDate_(row) !== target) return;
    var v = Number(row.VERSION_NO || 0);
    if (v > max) max = v;
  });
  return max + 1;
}

/**
 * 用途：揾出 `PublishLog` 最新一行（頂部狀態列 R-008 要用）。**純函式。**
 *
 *   排序準則係 `PUBLISHED_AT`；讀唔到時間就當佢最舊。同一個時間就取
 *   後面嗰行——後寫入嘅係新啲。
 *
 *   ⚠️ 唔可以淨係取最後一行：人手插咗一行、或者補寫舊記錄，最後一行
 *   就唔係最新嗰次發佈，頂部狀態列會長期顯示錯嘅版本。
 * Args:
 *   rows {Object[]} `readSheet_(SHEETS.PUBLISH_LOG)` 嘅輸出。
 * Returns:
 *   {?Object} 冇任何記錄回 `null`。
 */
function latestPublishLogRow_(rows) {
  var best = null;
  var bestTime = null;

  (rows || []).forEach(function (row) {
    var at = row.PUBLISHED_AT;
    var time = (Object.prototype.toString.call(at) === '[object Date]') ? at.getTime() : null;
    if (best === null) { best = row; bestTime = time; return; }

    // 有時間嘅一定贏冇時間嘅；兩個都有時間就比大細（相同取後者）。
    if (time === null) return;
    if (bestTime === null || time >= bestTime) { best = row; bestTime = time; }
  });

  return best;
}

/**
 * 用途：master 連結現時是哪一期——`PublishLog` 之中與目前 master 檔案
 *   同一類（正式／自測）的最新一行。第二批測試修正 G2：只寄出時，
 *   通知信的日期、寄出前檢查的提醒、「從未發佈過」的判斷，全部用這一支，
 *   不各自再讀一次。
 *
 *   ⚠️ 用 `publishLogRowsOfKind_()` 而不是 `readOfficialPublishLogRows_()`：
 *   自測機用沙盒 master 時，沙盒 master 裏面是自測那一期；正式 master
 *   裏面是正式那一期。問的是「這一個 master 檔案現在是哪一期」，所以要跟
 *   目前 master 同一類（與 `executePublish_()` 數版本號同一個判斷）。
 * Args:
 *   masterFileId {string} 目前生效的 master 檔案 ID（`publishConfig_().masterFileId`）。
 * Returns:
 *   {?{isoDate:string, versionNo:(number|null)}} 同一類一行都沒有回 `null`
 *     （代表從未發佈過）。`versionNo` 不是正整數（例如空白）時是 `null`，
 *     不會變成 0（第二批測試修正 G10）。
 * Raises:
 *   Error（`code = 'MASTER_ISSUE_UNKNOWN'`）最新一行的主日日期讀不到——
 *     不可以把空白當成一個日期寫進通知信（缺失不可以當成正常值）。
 *   讀 `PublishLog` 失敗時的例外原樣拋出。
 */
function currentMasterPublishIssue_(masterFileId) {
  var rows = readSheet_(SHEETS.PUBLISH_LOG);
  var latest = latestPublishLogRow_(publishLogRowsOfKind_(rows, isSelfTestMasterFileId_(masterFileId)));
  if (!latest) return null;

  var isoDate = publishRowIsoDate_(latest);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    var err = new Error('PublishLog 最新一行的主日日期讀不到（「' + isoDate + '」），'
      + '無法確定 master 連結現時是哪一期，因此這一次沒有寄出。請檢查 PublishLog 那一行的「主日日期」。');
    err.code = 'MASTER_ISSUE_UNKNOWN';
    throw err;
  }
  return { isoDate: isoDate, versionNo: normalizePublishVersionNo_(latest.VERSION_NO) };
}

/**
 * 用途：把 `PublishLog.VERSION_NO` 正規化成正整數。純函式。
 *
 *   ⚠️ 第二批測試修正 G10：舊寫法 `Number(x || 0)` 把空白變成 0，提醒那一行就寫
 *   「第 0 版」——缺失被當成正常值（已知 bug 類型第 2 類）。空白、0、負數、小數、
 *   文字、布林值一律回 `null`，由顯示那一邊決定不寫版本號。
 * Args:
 *   value {*} 工作表讀出來的版本號。
 * Returns:
 *   {?number} 正整數；不是正整數回 `null`。
 * Raises:
 *   （無）
 */
function normalizePublishVersionNo_(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  var n = Number(value);
  return (isFinite(n) && n > 0 && Math.floor(n) === n) ? n : null;
}

/**
 * 用途：版本號的顯示字眼「（第 N 版）」。純函式。只寄出的提醒、結果訊息與
 *   `AuditLog` 備註共用，版本號讀不到時三處一致地不寫。
 * Args:
 *   versionNo {*} 版本號（任何值，經 `normalizePublishVersionNo_()`）。
 * Returns:
 *   {string} 版本號不是正整數回空字串。
 * Raises:
 *   （無）
 */
function publishVersionSuffix_(versionNo) {
  var n = normalizePublishVersionNo_(versionNo);
  return n === null ? '' : '（第 ' + n + ' 版）';
}

// =====================================================================
// 發佈前檢查：未填欄位（R-006）
// =====================================================================

/**
 * 用途：把 `buildBulletinModel_().missing` 分門別類，方便喺確認視窗
 *   一組一行咁列出。**純函式。**
 *
 *   ⚠️ 呢度**只做分組同排版**，一項都唔會自己判斷「有冇填」——判斷
 *   一律在 `buildMissingList_()`（見檔頭的說明）。人數十二格合成一行
 *   「N 格未填（上週崇拜人數由內容表輸入）」，不逐格列出。
 * Args:
 *   missing {Object[]} `model.missing`，每項 `{field, label, reason}`。
 * Returns:
 *   {{label:string, items:string[]}[]} 只回有內容嗰啲組，次序固定。
 * Raises:
 *   （無）
 */
function groupPublishMissing_(missing) {
  var groups = [
    { label: '程序', items: [] },
    { label: '人數', items: [] },
    { label: '家事報告', items: [] },
    { label: '代禱事項', items: [] },
    { label: '團契聚會', items: [] },
    { label: '事奉人選', items: [] }
  ];
  var byLabel = {};
  var attendanceCount = 0;
  var attendanceCombined = false;
  groups.forEach(function (g) { byLabel[g.label] = g; });

  (missing || []).forEach(function (item) {
    var field = String((item || {}).field || '');
    var label = String((item || {}).label || field);
    if (field.indexOf('POST:') === 0) { byLabel['事奉人選'].items.push(label); return; }
    // 「哪些算人數」與合併後的字眼，與本季待填清單共用同一組函式（G7）。
    if (isAttendanceMissingItem_(item)) {
      // 2026-11-02：上週是合堂崇拜（待填的是合堂三格），字眼講明填合堂三格（與本季待填清單同一支）。
      if (isCombinedAttendanceMissingItem_(item)) attendanceCombined = true;
      attendanceCount++;
      return;
    }
    if (field === 'ANNOUNCEMENTS') { byLabel['家事報告'].items.push('0 條'); return; }
    if (field === 'PRAYERS') { byLabel['代禱事項'].items.push('0 條'); return; }
    if (field === 'FELLOWSHIPS') { byLabel['團契聚會'].items.push('0 條'); return; }
    byLabel['程序'].items.push(label);
  });

  // 上週崇拜人數的 12 格由內容表輸入，不是幹事要逐格填的東西：逐格列出只會
  // 把確認視窗撐得很長，改成一行總數。
  if (attendanceCount > 0) {
    byLabel['人數'].items.push(attendanceMissingSummaryText_(attendanceCount, attendanceCombined));
  }

  return groups.filter(function (g) { return g.items.length > 0; });
}

// =====================================================================
// 發佈前檢查：日期異常（R-007）
// =====================================================================

/**
 * 用途：數兩個主日之間（**包含頭尾**）一共有幾多個主日。**純函式。**
 *
 *   ⚠️ 用曆法推算（每 7 日一個主日），**唔係**數 `BulletinWeeks` 有幾多
 *   行：未建立骨架嘅季度一行都冇，用行數會數出 0，變成「冇跳過主日」
 *   ——正正就係最應該出警告嗰種情況。
 * Args:
 *   startIso {string} 起點主日，yyyy-MM-dd。
 *   endIso {string} 終點主日，yyyy-MM-dd。
 * Returns:
 *   {number} `startIso` 遲過 `endIso`、或者任何一個解析唔到，回 0。
 */
function countSundaysInclusive_(startIso, endIso) {
  var start = isoDateToTime_(startIso);
  var end = isoDateToTime_(endIso);
  if (start === null || end === null || start > end) return 0;
  return Math.floor(Math.round((end - start) / (24 * 60 * 60 * 1000)) / 7) + 1;
}

/**
 * 用途：揾出「今日之後第一個主日」。**純函式。**
 *
 *   今日就係主日就回今日——嗰日仲未過去，仲發佈得切。
 * Args:
 *   todayIso {string} 今日，yyyy-MM-dd。
 * Returns:
 *   {string} yyyy-MM-dd；解析唔到回空字串。
 */
function nextSundayOnOrAfter_(todayIso) {
  var time = isoDateToTime_(todayIso);
  if (time === null) return '';
  var d = new Date(time);
  var addDays = (7 - d.getDay()) % 7;
  return formatIsoDate_(new Date(d.getFullYear(), d.getMonth(), d.getDate() + addDays));
}

// =====================================================================
// v3：發佈／寄出只限「該週」（2026-10-26 Ivan 測試結果 A）
// =====================================================================

/**
 * 用途：算出某一日所屬的「發佈時窗」：該週的主日（今日之後第一個主日，今日是主日就是今日），
 *   以及時窗第一日（上一個主日的翌日，即星期一）。純函式。
 *
 *   例：今日 2026-10-28（星期三）→ 主日 2026-11-01，時窗 2026-10-26 至 2026-11-01（頭尾都包）。
 * Args:
 *   todayIso {string} 今日，yyyy-MM-dd。
 * Returns:
 *   {{todayIso:string, sundayIso:string, fromIso:string}} 解析不到時 `sundayIso`／`fromIso` 是空字串。
 * Raises:
 *   （無）
 */
function publishWindowForToday_(todayIso) {
  var today = String(todayIso || '').trim();
  var sunday = nextSundayOnOrAfter_(today);
  return { todayIso: today, sundayIso: sunday, fromIso: sunday ? addDaysToIsoDate_(sunday, -6) : '' };
}

/**
 * 用途：判斷一個主日是不是在今日的發佈時窗之內（即是「該週的主日」）。純函式。
 * Args:
 *   isoDate {string} 主日，yyyy-MM-dd。
 *   todayIso {string} 今日，yyyy-MM-dd。
 * Returns:
 *   {boolean} 任何一個解析不到回 false（寧可擋住，不可以放行一個日期不明的發佈）。
 * Raises:
 *   （無）
 */
function isWithinPublishWindow_(isoDate, todayIso) {
  var w = publishWindowForToday_(todayIso);
  var iso = String(isoDate || '').trim();
  if (!w.sundayIso) return false;
  if (iso === w.sundayIso) return true;
  // 2026-10-30：特別崇拜（非主日，src/SpecialService.gs）在同一個時窗之內（星期一至主日）亦可以發佈。
  //    週報只有主日與特別崇拜兩種，主日以外的日子一定是特別崇拜。
  return isIsoDateShape_(iso) && isoDateToTime_(iso) !== null && new Date(isoDateToTime_(iso)).getDay() !== 0
    && iso >= w.fromIso && iso <= w.sundayIso;
}

/**
 * 用途：填寫介面用的「今日」：Config `WEBAPP_SIMULATED_TODAY` 有合法日期就用它（測試用），
 *   否則用系統時區的真正今日。填寫介面的發佈時窗、「目前已發佈」那一行、打開時落在哪一週，以及自動建立季度
 *   （v3 重測）用它；星期一自動寄送不用它。
 * Args: （無）
 * Returns:
 *   {{todayIso:string, simulated:boolean, simulatedRaw:string}}
 *     `simulatedRaw` 是 Config 原值（填了但格式不對時用來講出來）。
 * Raises:
 *   （無）
 */
function webAppTodayIso_() {
  var raw = String(getConfig_(CONFIG_KEYS.WEBAPP_SIMULATED_TODAY, '') || '').trim();
  if (raw && isIsoDateShape_(raw) && isoDateToTime_(raw) !== null) {
    return { todayIso: raw, simulated: true, simulatedRaw: raw };
  }
  var tz = getConfig_(CONFIG_KEYS.SYS_TIMEZONE, 'Pacific/Auckland');
  return { todayIso: Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd'), simulated: false, simulatedRaw: raw };
}

/**
 * 用途：填寫介面載入某一個主日時，發佈時窗的狀態（前端靠它決定「目前已發佈」那一行與發佈、寄出
 *   能不能用）。純函式。
 * Args:
 *   isoDate {string} 畫面上的主日。
 *   today {{todayIso:string, simulated:boolean, simulatedRaw:string}} `webAppTodayIso_()` 的結果。
 * Returns:
 *   {{isCurrentWeek:boolean, sundayIso:string, fromIso:string, todayIso:string, simulated:boolean,
 *     simulatedInvalid:boolean, notice:string}}
 *     `notice` 是不在時窗時給幹事看的一句；在時窗之內是空字串。
 * Raises:
 *   （無）
 */
function buildPublishWindowStatus_(isoDate, today) {
  var t = today || { todayIso: '', simulated: false, simulatedRaw: '' };
  var w = publishWindowForToday_(t.todayIso);
  var isCurrent = isWithinPublishWindow_(isoDate, t.todayIso);
  var notice = '';
  if (!isCurrent) {
    notice = '發佈及寄出只可以在該週之內做：現在可以發佈的是 ' + (w.sundayIso || '？') + ' 那一期（'
      + (w.fromIso || '？') + ' 至 ' + (w.sundayIso || '？') + '）。這一頁是 ' + String(isoDate || '') + '，'
      + '可以下載 Word 核對，但不可以發佈或寄出。';
  }
  return {
    isCurrentWeek: isCurrent,
    sundayIso: w.sundayIso,
    fromIso: w.fromIso,
    todayIso: t.todayIso,
    simulated: t.simulated === true,
    simulatedInvalid: !t.simulated && Boolean(t.simulatedRaw),
    notice: notice
  };
}

/**
 * 用途：三種日期異常嘅判斷（R-007）。**純函式。**
 *
 *   三種可以同時出現，各自一句：
 *     1. `PAST_DATE`　　　　主日日期早過今日。
 *     2. `NOT_NEXT_SUNDAY`　唔係下一個主日。
 *     3. `SKIPPED_SUNDAYS`　上一次發佈之後有主日未發佈。
 *
 *   ⚠️ 三種都**唔會阻止發佈**，只係要求幹事親手勾一格確認。補發舊一期、
 *   預先發佈下下個星期，都係真實會發生嘅事，硬擋只會逼人繞路。
 *
 *   ⚠️ `SKIPPED_SUNDAYS` 個範圍係**頭尾都包**：由「上一次發佈嗰期之後
 *   一個主日」數到「今次呢期之前一個主日」，中間每一個主日都真係冇
 *   發佈過，所以兩頭都要計入。
 * Args:
 *   input {{isoDate:string, todayIso:string, lastPublishedIso:string}}
 *     `lastPublishedIso` 係 `PublishLog` 最新一行嘅主日；從未發佈過就傳
 *     空字串。
 * Returns:
 *   {{code:string, message:string}[]} 冇異常回空陣列。
 */
function detectPublishDateIssues_(input) {
  var o = input || {};
  var isoDate = String(o.isoDate || '').trim();
  var todayIso = String(o.todayIso || '').trim();
  var lastIso = String(o.lastPublishedIso || '').trim();
  var issues = [];

  var targetTime = isoDateToTime_(isoDate);
  var todayTime = isoDateToTime_(todayIso);
  if (targetTime === null || todayTime === null) return issues;

  if (targetTime < todayTime) {
    issues.push({ code: 'PAST_DATE', message: '這一期的主日已經過去（' + isoDate + '，今日是 ' + todayIso + '）。' });
  }

  var nextSunday = nextSundayOnOrAfter_(todayIso);
  // 2026-10-30：特別崇拜（非主日）不算「不是下一個主日」，亦不數跳過了幾個主日。
  if (new Date(targetTime).getDay() !== 0) return issues;
  if (nextSunday && nextSunday !== isoDate) {
    issues.push({ code: 'NOT_NEXT_SUNDAY', message: '這一期不是下一個主日（下一個是 ' + nextSunday + '）。' });
  }

  // 由「上一次發佈那一期的下一個主日」數到「這一期的前一個主日」。
  // 從未發佈過就由下一個主日數起——嗰陣「跳過」嘅意思係「由下星期起
  // 一路到這一期之前，全部都冇發佈過」。
  var startIso = lastIso ? addDaysToIsoDate_(lastIso, 7) : nextSunday;
  var endIso = addDaysToIsoDate_(isoDate, -7);
  var skipped = countSundaysInclusive_(startIso, endIso);
  if (skipped > 0) {
    issues.push({
      code: 'SKIPPED_SUNDAYS',
      message: startIso + ' 至 ' + endIso + ' 之間有 ' + skipped + ' 個主日未發佈。'
    });
  }

  return issues;
}

/**
 * 用途：把發佈前檢查嘅結果，濃縮成一句寫入 `PublishLog.FORCED_REASON`
 *   嘅摘要。**純函式。**
 * Args:
 *   precheck {{missingCount:number, dateIssues:Object[]}}
 * Returns:
 *   {string} 冇問題回空字串。
 */
function buildForcedReasonSummary_(precheck) {
  var o = precheck || {};
  var parts = [];
  // F6：missingCount 只數「一定要填」。
  if (Number(o.missingCount || 0) > 0) parts.push('未填欄位 ' + o.missingCount + ' 項');
  (o.dateIssues || []).forEach(function (issue) { parts.push(issue.message); });
  return parts.join('；');
}

/**
 * 用途：確認視窗的標題、勾選框字眼、確認按鈕字眼。**純函式。**
 *
 *   ⚠️ F7：只勾「寄出」時，視窗不可以講「發佈」——使用者沒有要發佈任何
 *   東西，卻要勾一句「仍然要發佈」，會以為自己即將覆寫 master 連結。
 *   有勾「發佈」（不論有沒有同時勾寄出）維持原有字眼。
 * Args:
 *   doPublish {boolean} 這次有沒有勾「發佈到 master 連結」。
 * Returns:
 *   {{title:string, checkbox:string, confirmButton:string}}
 */
function publishConfirmLabels_(doPublish) {
  if (doPublish === true) {
    return {
      title: '發佈前檢查',
      checkbox: '我明白以上情況，仍然要發佈（未填的欄位會在成品留空）',
      confirmButton: '確認發佈'
    };
  }
  return {
    title: '寄出前檢查',
    checkbox: '我明白以上情況，仍然要寄出',
    confirmButton: '確認寄出'
  };
}

/**
 * 用途：把發佈前檢查排版成確認視窗嘅內容行。**純函式。**
 *
 *   ⚠️ 未填欄位**全部列出，不截斷、不寫「等 N 項」**（R-006 明文要求）。
 *   截斷嘅話，被截走嗰幾項就係最容易漏嘅嗰幾項。
 *
 * Args:
 *   precheck {Object} `buildPublishPrecheck_()` 嘅回傳值。
 *   doPublish {boolean=} 這次有沒有發佈；`false` 時標題用「寄出前檢查」。
 *     省略當作 `true`（維持舊有字眼）。
 * Returns:
 *   {string[]}
 * Raises:
 *   （無）
 */
function buildPublishPrecheckLines_(precheck, doPublish) {
  var o = precheck || {};
  var lines = [publishConfirmLabels_(doPublish !== false).title + '：' + String(o.isoDate || '')];

  // F6：括號內的數字只數「一定要填」；通常空白的另外列出，不計入數字。
  //    分類一律經 `splitMissingList_()`，這裏不自己判斷。
  var split = splitMissingList_(o.missing);
  if (Number(o.missingCount || 0) > 0) {
    lines.push('');
    lines.push('未填欄位（' + o.missingCount + ' 項）' + missingCountSummary_(o.missing).optionalSuffix);
    groupPublishMissing_(split.required).forEach(function (group) {
      lines.push('　' + group.label + '：' + group.items.join('、'));
    });
  }
  if (split.optional.length > 0) {
    lines.push('');
    lines.push('通常空白（有就填，不計入上面的數字）：'
      + split.optional.map(function (m) { return String((m || {}).label || (m || {}).field || ''); }).join('、'));
  }

  if ((o.dateIssues || []).length > 0) {
    lines.push('');
    lines.push('日期提醒');
    o.dateIssues.forEach(function (issue) { lines.push('　⚠ ' + issue.message); });
  }

  if (lines.length === 1) lines.push('沒有發現任何問題。');
  return lines;
}

/**
 * 用途：發佈前檢查嘅**真正入口**：未填欄位（重用 `buildBulletinModel_()`）
 *   加三種日期異常。
 * Args:
 *   isoDate {string} 主日日期，yyyy-MM-dd。
 *   doPublish {boolean=} 這次有沒有發佈；`false`（只寄出）時標題改為
 *     「寄出前檢查」。省略當作 `true`。
 *   options {Object=} 保留參數（v3 起不用：通知信一律講選中的主日，不再比較 master 現時那一期）。
 * Returns:
 *   {{isoDate:string, missing:Object[], missingCount:number,
 *     dateIssues:Object[], needsConfirm:boolean, forcedReason:string, lines:string[]}}
 * Raises:
 *   Error 如果 `isoDate` 格式不對或者職事表讀取失敗（原樣拋出）。
 */
function buildPublishPrecheck_(isoDate, doPublish, options) {
  var model = buildBulletinModel_(isoDate);
  var missing = (model && model.missing) ? model.missing : [];
  // F6：「未填欄位」的數字只數「一定要填」，經 `missingCountSummary_()`。
  var missingSummary = missingCountSummary_(missing);

  // v3：與發佈時窗用同一個「今日」（測試時 Config WEBAPP_SIMULATED_TODAY 可以設成另一日）。
  var todayIso = webAppTodayIso_().todayIso;
  // ⚠️ R-037 §2.2：排除自測嘅行。混咗入去嘅話，發佈前檢查會以為
  //    「上一次發佈」係某個沙盒季度嘅主日，然後報一個假嘅日期問題。
  var latest = latestPublishLogRow_(readOfficialPublishLogRows_());
  var dateIssues = detectPublishDateIssues_({
    isoDate: isoDate,
    todayIso: todayIso,
    lastPublishedIso: latest ? publishRowIsoDate_(latest) : ''
  });

  var precheck = {
    isoDate: isoDate,
    missing: missing,
    missingCount: missingSummary.requiredCount,
    optionalCount: missingSummary.optionalCount,
    dateIssues: dateIssues,
    needsConfirm: (missingSummary.requiredCount > 0 || dateIssues.length > 0)
  };
  precheck.forcedReason = buildForcedReasonSummary_(precheck);
  precheck.lines = buildPublishPrecheckLines_(precheck, doPublish);
  return precheck;
}

// =====================================================================
// 錯誤分類
// =====================================================================

/**
 * 用途：把發佈途中攔到嘅例外，分類成一句幹事睇得明、而且講得出「係邊
 *   一種」嘅訊息。**純函式。**
 *
 *   三種最常見嘅失敗，處理方式完全唔同，所以一定要分得出：
 *     - 進階服務未啟用　→ 要去 Apps Script 編輯器撳一次。
 *     - 檔案被刪／搬走　→ 要重新建立 master 檔案。
 *     - 冇權限　　　　　→ 要叫 Shared Drive 管理員加權限。
 * Args:
 *   err {*} 攔到嘅例外。
 * Returns:
 *   {{code:string, message:string}}
 */
function classifyPublishError_(err) {
  var raw = (err && err.message) ? String(err.message) : String(err);
  var lower = raw.toLowerCase();

  if (lower.indexOf('drive is not defined') !== -1
    || (lower.indexOf('referenceerror') !== -1 && lower.indexOf('drive') !== -1)) {
    return {
      code: 'ADVANCED_SERVICE_DISABLED',
      message: '覆寫 master 檔案失敗：Drive 進階服務尚未啟用。請在 Apps Script 編輯器左邊的'
        + '「服務」按 ＋，加入「Drive API」（識別碼保持 Drive），儲存後再試一次。'
        + '原始訊息：' + raw
    };
  }
  if (lower.indexOf('not found') !== -1 || raw.indexOf('找不到') !== -1 || lower.indexOf('no item with') !== -1) {
    return {
      code: 'FILE_MISSING',
      message: '覆寫 master 檔案失敗：找不到那一個檔案，可能已被刪除或移到沒有權限的位置。'
        + '請先用選單「建立 master 發佈檔案」重新建立（⚠️ 重新建立會產生新的連結，'
        + '教會網站上的舊連結需要一併更新）。原始訊息：' + raw
    };
  }
  if (lower.indexOf('permission') !== -1 || lower.indexOf('access denied') !== -1
    || lower.indexOf('forbidden') !== -1 || raw.indexOf('權限') !== -1) {
    return {
      code: 'NO_PERMISSION',
      message: '覆寫 master 檔案失敗：沒有寫入該檔案的權限。請確認執行這個系統的帳戶，'
        + '對存放 master 檔案的 Shared Drive 有「內容管理員」或以上的權限。原始訊息：' + raw
    };
  }
  return { code: 'PUBLISH_FAILED', message: '覆寫 master 檔案失敗：' + raw };
}

// =====================================================================
// 收件人
// =====================================================================

/**
 * 用途：「發佈及匯出」區塊入面收件組別嗰幾格嘅定義。**純函式。**
 *
 *   ⚠️ `SELF` 唔係 `Recipients` 嘅組別，係「寄一份畀正在操作嘅人自己」，
 *   所以要另外處理，唔可以當成普通組別掉落 `buildRecipientList_()`。
 * Args: （無）
 * Returns:
 *   {{key:string, label:string}[]}
 */
function publishGroupOptions_() {
  return [
    { key: 'IT', label: 'IT' },
    { key: 'CC', label: 'CC 堂委' },
    { key: 'DB', label: 'DB 執事' },
    { key: 'ADMIN', label: '幹事' },
    { key: PUBLISH_GROUP_SELF_, label: '我自己' }
  ];
}

/**
 * 用途：解析「自訂電郵」欄（逗號分隔）。**純函式。**
 *
 *   ⚠️ 格式無效嘅**逐個列出**，而且**拒絕整次寄出**——唔可以靜靜跳過。
 *   靜靜跳過等於「以為寄咗畀嗰個人，其實冇」，呢種錯冇人會發現。
 * Args:
 *   text {string} 使用者輸入嘅字串。
 * Returns:
 *   {{emails:string[], invalid:string[]}}
 */
function parsePublishCustomEmails_(text) {
  var emails = [];
  var invalid = [];
  var seen = {};

  String(text || '').split(/[,，;；\s]+/).forEach(function (part) {
    var email = String(part || '').trim();
    if (!email) return;
    if (!isValidEmailShape_(email)) { invalid.push(email); return; }
    var key = email.toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    emails.push(email);
  });

  return { emails: emails, invalid: invalid };
}

/**
 * 用途：由勾選嘅組別 ＋ 自訂電郵，砌出今次發佈通知嘅收件人清單。
 * Args:
 *   groups {string[]} 勾選嘅組別鍵（可以含 `SELF`）。
 *   customText {string} 自訂電郵欄嘅原文。
 *   selfEmail {string} 操作者自己嘅電郵（`SELF` 用）。
 * Returns:
 *   {{ok:boolean, recipients:{email:string,name:string,groupName:string}[],
 *     invalid:string[], warnings:Object[], reason:(string|undefined),
 *     message:(string|undefined)}}
 */
function resolvePublishRecipients_(groups, customText, selfEmail) {
  var selected = (groups || []).map(function (g) { return String(g || '').trim(); }).filter(Boolean);
  var custom = parsePublishCustomEmails_(customText);

  if (custom.invalid.length > 0) {
    return {
      ok: false, recipients: [], invalid: custom.invalid, warnings: [],
      reason: 'INVALID_EMAIL',
      message: '自訂電郵欄有 ' + custom.invalid.length + ' 個地址格式不正確，因此整次寄出已經取消（'
        + custom.invalid.join('、') + '）。請改正之後再按一次執行。'
    };
  }

  var sheetGroups = selected.filter(function (g) { return g !== PUBLISH_GROUP_SELF_; });
  var listed = buildRecipientList_(readSheet_(SHEETS.RECIPIENTS), sheetGroups, null);

  var recipients = listed.recipients.slice();
  var seen = {};
  recipients.forEach(function (r) { seen[String(r.email).toLowerCase()] = true; });

  function push(email, name, groupName) {
    var key = String(email || '').toLowerCase();
    if (!key || seen[key]) return;
    seen[key] = true;
    recipients.push({ email: email, name: name, groupName: groupName });
  }

  if (selected.indexOf(PUBLISH_GROUP_SELF_) !== -1) {
    var me = String(selfEmail || '').trim();
    if (isValidEmailShape_(me)) push(me, '', PUBLISH_GROUP_SELF_);
  }
  custom.emails.forEach(function (email) { push(email, '', 'CUSTOM'); });

  if (recipients.length === 0) {
    return {
      ok: false, recipients: [], invalid: [], warnings: listed.warnings,
      reason: 'NO_RECIPIENTS',
      message: '一個收件人都找不到。勾選的組別是 ' + (selected.join('、') || '（沒有勾選）')
        + '，而收件人名單（試算表的 Recipients 工作表）內沒有屬於這些組別、仍然生效而且電郵格式正確的人。'
    };
  }

  return { ok: true, recipients: recipients, invalid: [], warnings: listed.warnings };
}

// =====================================================================
// 揀錯檔案嘅防線（上載內容指紋）
// =====================================================================

/**
 * 用途：把一串位元組轉成一個「長度＋MD5」嘅指紋字串。
 *
 *   ⚠️ **兩樣都要**：淨係比長度，兩份唔同內容但同樣大細嘅 PDF 會撞；
 *   淨係比 MD5，睇 log 嗰陣完全睇唔出兩個指紋差幾遠。長度放前面，
 *   人眼一睇就知係咪同一個數量級。
 * Args:
 *   bytes {number[]} 位元組陣列。
 * Returns:
 *   {string} 例如 `102400:9e107d9d372bb682`；算唔到（服務唔得、空陣列）
 *     回空字串。**空字串代表「比對唔到」，唔可以當成「唔相同」。**
 */
function pdfFingerprint_(bytes) {
  var list = bytes || [];
  if (list.length === 0) return '';
  try {
    var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, list);
    var hex = digest.map(function (b) {
      var v = (Number(b) + 256) % 256;
      return (v < 16 ? '0' : '') + v.toString(16);
    }).join('');
    return list.length + ':' + hex;
  } catch (err) {
    return '';
  }
}

/**
 * 用途：把 `pdfFingerprint_()` 的輸出（`位元組數:md5`）拆成兩件。**純函式。**
 *
 *   ⚠️ 拆開存進 `PublishLog` 兩欄，是為了令人一眼看得出「大小變了」還是
 *   「同樣大小但內容不同」——兩者的成因完全不同（見事故三十三）。
 * Args:
 *   fingerprint {string}
 * Returns:
 *   {{bytes:number, md5:string}} 拆不開就回 `{bytes:0, md5:''}`。
 */
function splitPdfFingerprint_(fingerprint) {
  var text = String(fingerprint || '').trim();
  if (!text) return { bytes: 0, md5: '' };
  var parts = text.split(':');
  if (parts.length !== 2) return { bytes: 0, md5: '' };
  var bytes = Number(parts[0]);
  if (!isFinite(bytes) || bytes < 0) return { bytes: 0, md5: '' };
  return { bytes: bytes, md5: String(parts[1] || '') };
}

/**
 * 用途：把 `PublishLog` 兩欄砌返成 `pdfFingerprint_()` 的格式。**純函式。**
 * Args:
 *   row {Object} `PublishLog` 一行。
 * Returns:
 *   {string} 兩欄有任何一個是空的就回空字串（**不可以**回 `0:` 這種
 *     看起來像有值的東西——空的意思是「這一行沒有記過」）。
 */
function publishRowFingerprint_(row) {
  var r = row || {};
  var md5 = String(r.CONTENT_MD5 || '').trim();
  var bytes = Number(r.CONTENT_BYTES);
  if (!md5 || !isFinite(bytes) || bytes <= 0) return '';
  return bytes + ':' + md5;
}

/**
 * 用途：判斷使用者上載嘅 PDF 係咪「揀錯咗檔案」。**純函式。**
 *
 *   實際發生過嘅事：幹事撳咗「下載目前已發佈的 PDF」，然後喺選檔案嗰陣
 *   揀返同一個檔案上載——等於**用舊內容覆寫自己**，而且系統會照樣回報
 *   「已發佈第 N 版」，冇任何人會發現嗰一期根本冇更新過。
 *
 *   ⚠️ 指紋係空字串一律當「比對唔到」，**唔可以當成「唔相同」**——
 *   比對唔到就放行（比對只係一道額外防線，唔應該因為讀唔到 master
 *   內容就連發佈都做唔到）。
 * Args:
 *   uploadFingerprint {string} 上載內容嘅指紋。
 *   masterFingerprint {string} master 檔案**目前**內容嘅指紋；讀唔到傳空字串。
 *   placeholderFingerprint {string} 建立 master 嗰陣個佔位 PDF 嘅指紋；
 *     未記錄過傳空字串。
 *   hasPublished {boolean} 呢個系統有冇發佈過任何一期。
 * Returns:
 *   {{ok:boolean, reason:string, message:string}}
 */
function classifyUploadedPdfSource_(uploadFingerprint, masterFingerprint, placeholderFingerprint, hasPublished) {
  var upload = String(uploadFingerprint || '');
  var master = String(masterFingerprint || '');
  var placeholder = String(placeholderFingerprint || '');

  var placeholderMessage = '你選的是佔位檔，不是週報。那一份是建立 master 發佈檔案時放進去的一頁'
    + '「本週週報尚未發佈」。請先按「下載 Word」，用 Word 開啟核對，另存為 PDF，再選那一個檔案。';

  if (!upload) return { ok: true, reason: '', message: '' };

  if (placeholder && upload === placeholder) {
    return { ok: false, reason: 'UPLOAD_IS_PLACEHOLDER', message: placeholderMessage };
  }

  if (master && upload === master) {
    // master 仲未發佈過任何一期 → 佢裏面放住嘅就係佔位檔本身。
    if (!hasPublished) {
      return { ok: false, reason: 'UPLOAD_IS_PLACEHOLDER', message: placeholderMessage };
    }
    return {
      ok: false, reason: 'UPLOAD_IS_CURRENT_MASTER',
      message: '你選的是目前已發佈的那一份，請選用 Word 另存的新 PDF。'
        + '（系統比對過檔案內容，與 master 連結裏面現在那一份一模一樣——'
        + '如果就這樣發佈，等於用舊內容覆寫自己，而且外表看不出分別。）'
    };
  }

  return { ok: true, reason: '', message: '' };
}

/**
 * 用途：上載 PDF 嘅「揀錯檔案」檢查（IO 層）。
 * Args:
 *   bytes {number[]} 上載內容。
 *   config {Object} `publishConfig_()` 嘅回傳值。
 *   hasPublished {boolean} `PublishLog` 有冇任何一行。
 * Returns:
 *   {{ok:boolean, reason:string, message:string}}
 */
function checkUploadedPdfIsNew_(bytes, config, hasPublished) {
  return classifyUploadedPdfSource_(
    pdfFingerprint_(bytes),
    pdfFingerprint_(readMasterPdfBytes_(config.masterFileId)),
    readPublishScriptProperty_(PUBLISH_PLACEHOLDER_FINGERPRINT_KEY_),
    hasPublished === true
  );
}

// =====================================================================
// 防重複發佈（ScriptProperties）
// =====================================================================

/**
 * 用途：讀一個 ScriptProperties 值。讀唔到回空字串，**唔拋錯**。
 * Args:
 *   key {string} 鍵名。
 * Returns:
 *   {string}
 */
function readPublishScriptProperty_(key) {
  try {
    return String(PropertiesService.getScriptProperties().getProperty(key) || '');
  } catch (err) {
    return '';
  }
}

/**
 * 用途：寫一個 ScriptProperties 值。寫唔到回 `false`，**唔拋錯**。
 * Args:
 *   key {string} 鍵名。
 *   value {string} 值。
 * Returns:
 *   {boolean}
 */
function writePublishScriptProperty_(key, value) {
  try {
    PropertiesService.getScriptProperties().setProperty(key, String(value));
    return true;
  } catch (err) {
    return false;
  }
}

/**
 * 用途：記低「呢個主日啱啱成功發佈咗第 N 版」，供防重複用。
 * Args:
 *   isoDate {string} 主日日期。
 *   versionNo {number} 版本號。
 *   nowMs {number} 現在嘅毫秒數。
 * Returns:
 *   {boolean} 有冇寫得入。
 */
function recordPublishStamp_(isoDate, versionNo, nowMs) {
  return writePublishScriptProperty_(
    PUBLISH_LAST_KEY_PREFIX_ + String(isoDate || ''),
    JSON.stringify({ at: Number(nowMs), versionNo: Number(versionNo) })
  );
}

/**
 * 用途：判斷一個 master 檔案 ID 是不是**自測機專用**那一個。
 *
 *   ⚠️ 刻意由「它等於 `SELFTEST_MASTER_PDF_FILE_ID`」推出來，不是靠呼叫方
 *   自己傳一個旗標下來。旗標會有人忘記傳，而忘記傳的後果是自測發佈被記成
 *   正式發佈。自測機開跑前已經斷言兩個 ID 不可以相同（見
 *   `assertSelfTestSandbox_()`），所以這個推論沒有歧義。
 * Args:
 *   masterFileId {string}
 * Returns:
 *   {boolean} 沙盒 ID 未設定時一律 `false`（空字串不等於任何檔案）。
 */
function isSelfTestMasterFileId_(masterFileId) {
  var fileId = String(masterFileId || '').trim();
  if (!fileId) return false;
  var selfTestId = String(getConfig_(CONFIG_KEYS.SELFTEST_MASTER_PDF_FILE_ID, '') || '').trim();
  if (!selfTestId) return false;
  return fileId === selfTestId;
}

/**
 * 用途：判斷「呢一次撳，係咪同一個主日喺 N 秒內撳多咗一次」。**純函式。**
 *
 *   ⚠️ 呢個唔係取代 `LockService`，而係補佢嘅漏：鎖擋得住「同時」，
 *   擋唔住「一個做完、第二個緊接住入嚟」——而使用者見唔到反應撳多一次，
 *   兩次之間隔咗成個第一次嘅執行時間，鎖早就放返出嚟。
 * Args:
 *   stampJson {string} `recordPublishStamp_()` 存落去嗰個 JSON；冇就傳空字串。
 *   nowMs {number} 現在嘅毫秒數。
 *   dedupSec {number} Config `PUBLISH_DEDUP_SEC`。
 * Returns:
 *   {?{versionNo:number, secondsAgo:number}} 唔算重複回 `null`。
 */
function findRecentPublishStamp_(stampJson, nowMs, dedupSec) {
  var seconds = Number(dedupSec);
  if (!stampJson || !(seconds > 0)) return null;

  var parsed;
  try {
    parsed = JSON.parse(stampJson);
  } catch (err) {
    return null;
  }
  if (!parsed || typeof parsed.at !== 'number') return null;

  var elapsedMs = Number(nowMs) - parsed.at;
  // 負數（時鐘倒退、指紋來自未來）一律當唔算重複——寧可多發佈一版，
  // 都好過因為一個對唔上嘅時間戳記，永遠拒絕發佈。
  if (elapsedMs < 0 || elapsedMs > seconds * 1000) return null;

  return { versionNo: Number(parsed.versionNo || 0), secondsAgo: Math.round(elapsedMs / 1000) };
}

// =====================================================================
// 執行發佈（第 6 部分）
// =====================================================================

/**
 * 用途：真正執行一次發佈——覆寫 master 檔案、存檔副本、寫 `PublishLog`。
 *   **真正入口**（由 `runPublishFlow_()` 呼叫）。
 *
 *   ⚠️ **覆寫失敗就唔可以寫 `PublishLog`**：冇成功就唔算發佈過。寫咗
 *   嘅話，頂部狀態列會話「已發佈第 3 版」，但條連結入面仲係第 2 版——
 *   一個冇人查得出嘅假象。失敗一律寫 `ErrorLog`。
 * Args:
 *   isoDate {string} 主日日期，yyyy-MM-dd。
 *   blob {Blob} 已驗證過嘅 PDF。
 *   options {{forced:boolean, forcedReason:string, missingCount:number,
 *             sent:boolean, sentGroups:string}}
 * Returns:
 *   {{ok:boolean, versionNo:number, fileId:string, links:Object,
 *     archiveFileId:string, archiveFileUrl:string, archiveFileName:string,
 *     archiveError:string, reason:(string|undefined), message:(string|undefined)}}
 */
function executePublish_(isoDate, blob, options) {
  var o = options || {};
  var config = publishConfig_();

  if (!config.masterFileId) {
    return {
      ok: false, reason: 'NO_MASTER_FILE',
      message: '尚未建立 master 發佈檔案。請先在選單「週報系統 → 建立 master 發佈檔案」按一次，'
        + '建立之後那一條連結就永遠不變，可以放上教會網站。'
    };
  }
  if (!config.archiveFolderId) {
    return {
      ok: false, reason: 'NO_ARCHIVE_FOLDER',
      message: '尚未設定存檔資料夾。請在 Config 工作表填入 ' + CONFIG_KEYS.PUBLISHED_ARCHIVE_FOLDER_ID
        + '（Shared Drive 內某個資料夾的 ID），然後再按一次執行。'
    };
  }

  // ⚠️ 版本號要喺**同一類**嘅行入面數：正式嘅同正式嘅比，自測嘅同自測
  //    嘅比。R-037 §2.2 要求正式報表排除自測，呢度**唔可以照搬**——
  //    照搬嘅話自測發佈每次都算成第 1 版，寫出兩行同樣係 v1 嘅紀錄，
  //    而外表睇落「冇被擋、版本號 1」，似防重複又唔係防重複。
  //    見 docs/已知bug類型.md 事故四十六。
  //
  // ⚠️ `isSelfTestRun` 只算一次，下面寫 `IS_SELFTEST` 嗰欄用返同一個值：
  //    數版本號同貼標籤如果各自判斷一次，就有機會對唔上——一行標住
  //    「正式」但版本號係喺自測堆入面數出嚟，事後冇人查得出。
  var isSelfTestRun = isSelfTestMasterFileId_(config.masterFileId);
  var versionNo = nextPublishVersion_(
    publishLogRowsOfKind_(readSheet_(SHEETS.PUBLISH_LOG), isSelfTestRun), isoDate);

  // ---- 1. 覆寫 master（檔案 ID 不變）----
  try {
    overwriteMasterPdf_(config.masterFileId, blob, config.masterFileName);
  } catch (err) {
    var classified = classifyPublishError_(err);
    appendErrorLog_({
      source: ERROR_LOG_SOURCE.SERVER,
      functionName: 'executePublish_',
      errorCode: classified.code,
      message: classified.message,
      detail: buildErrorDetail_(err, { argsSummary: 'isoDate=' + isoDate + ' version=' + versionNo })
    });
    return { ok: false, reason: classified.code, message: classified.message };
  }

  // ---- 2. 存檔副本 ----
  // ⚠️ 存檔失敗**唔可以**當成整次發佈失敗：master 已經換咗，會眾撳條
  // 連結睇到嘅已經係新一期。呢個時候回「發佈失敗」係講大話。改為照樣
  // 記低發佈，另外回一句「存檔副本存唔到」畀幹事人手補。
  var archive = { fileId: '', fileUrl: '' };
  var archiveError = '';
  var archiveFileName = buildArchiveFileName_(isoDate, versionNo);
  try {
    archive = saveArchivePdfCopy_(blob, archiveFileName, config.archiveFolderId);
  } catch (err2) {
    archiveError = (err2 && err2.message) ? err2.message : String(err2);
    appendErrorLog_({
      source: ERROR_LOG_SOURCE.SERVER,
      functionName: 'executePublish_',
      errorCode: 'ARCHIVE_COPY_FAILED',
      message: '存檔副本寫入失敗（master 已經成功覆寫）：' + archiveError,
      detail: buildErrorDetail_(err2, { argsSummary: 'isoDate=' + isoDate + ' version=' + versionNo })
    });
  }

  // ---- 3. 寫 PublishLog ----
  var actor = publishCurrentUserEmail_();

  // ⚠️ 指紋**直接記在這一行上**。舊版只記在一份共用的 Script Property，
  //    下一次發佈（包括沙盒發佈）就會蓋走它，於是 I06 拿到一份不屬於
  //    這一行的指紋，報出假的「內容對不上」。見事故三十三。
  var publishedFingerprint = pdfFingerprint_(blob ? blob.getBytes() : []);
  var fingerprintParts = splitPdfFingerprint_(publishedFingerprint);

  writeSheet_(SHEETS.PUBLISH_LOG, [{
    SERVICE_DATE: normalizeDate_(isoDate),
    VERSION_NO: versionNo,
    PUBLISHED_AT: new Date(),
    PUBLISHED_BY: sanitizeCellText_(actor || '（未知用戶）'),
    ARCHIVE_FILE_ID: sanitizeCellText_(archive.fileId),
    SENT: o.sent === true,
    SENT_GROUPS: sanitizeCellText_(o.sentGroups || ''),
    MISSING_COUNT: Number(o.missingCount || 0),
    FORCED: o.forced === true,
    FORCED_REASON: sanitizeCellText_(o.forcedReason || ''),
    // ⚠️ 記低「這一次實際覆寫了哪一個檔案」，令 I06 不需要靠 Config 猜。
    MASTER_FILE_ID: sanitizeCellText_(config.masterFileId),
    IS_SELFTEST: isSelfTestRun,
    CONTENT_BYTES: fingerprintParts.bytes,
    CONTENT_MD5: sanitizeCellText_(fingerprintParts.md5)
  }]);

  appendAuditLog_({
    action: 'PUBLISH_BULLETIN',
    sheetName: SHEETS.PUBLISH_LOG, rowKey: isoDate,
    field: 'VERSION_NO', oldValue: String(versionNo - 1), newValue: String(versionNo),
    notes: '已覆寫 master 發佈檔案；存檔副本：' + (archive.fileId ? archiveFileName : '（未能存檔）')
  });

  // ⚠️ 記低「呢個主日啱啱發佈咗第 N 版」，供防重複用。寫唔入去唔可以
  // 令成次發佈失敗——master 已經換咗，防重複只係一個方便，唔係正確性。
  recordPublishStamp_(isoDate, versionNo, new Date().getTime());

  // ⚠️ 發佈指紋**只記在 `PublishLog` 那一行上**（上面的 CONTENT_BYTES／
  //    CONTENT_MD5）。舊版另外存一份在 Script Property，那是錯的做法：
  //    Script Property 會被清、會遺失，而且是全 script 共用的一個袋，
  //    不可以做真相來源。實測結果是它「沒有記錄」，而 I06 把「取不到」
  //    當成「對不上」。見 docs/已知bug類型.md 事故三十六。

  return {
    ok: true,
    versionNo: versionNo,
    fileId: config.masterFileId,
    links: masterPdfLinks_(config.masterFileId),
    archiveFileId: archive.fileId,
    archiveFileUrl: archive.fileUrl,
    archiveFileName: archiveFileName,
    archiveError: archiveError
  };
}

/**
 * 用途：攞正在操作嘅人嘅電郵；攞唔到回空字串，**唔拋錯**。
 * Args: （無）
 * Returns:
 *   {string}
 */
function publishCurrentUserEmail_() {
  // AI 助手自動收件：以已核對的提交人身分執行（src/ChatLog.gs；其他情況一律是空字串）。
  var acting = chatActorEmail_();
  if (acting) return acting;
  try {
    return Session.getActiveUser().getEmail() || '';
  } catch (err) {
    return '';
  }
}

// =====================================================================
// 寄出（第 7 部分）
// =====================================================================

/**
 * 用途：寄出通知信。**真正入口**（由 `runPublishFlow_()` 呼叫）。
 *
 *   v3（Ivan 測試結果 A 第 18 項）：不論有沒有同時發佈，通知信一律講**介面選中的那一個主日**，內容是
 *   這一個主日的預覽連結、本季內容表連結；master 連結現在就是這一期（這一次發佈了，或者之前已經發佈）
 *   才放 master 連結。不再要求先發佈過（以前只寄出會指向 master 現時那一期，而從未發佈就拒絕寄）。
 *   可以選擇一併附上這個主日最新已儲存的 Word（`wordBlob`）。範本是 `SEND_NOTICE`（src/SendNotice.gs）。
 *
 *   受 `DRY_RUN` 保護，寫 `SendLog`：發佈加寄出記 `STATUS='PUBLISH'`，只寄出記 `STATUS='SEND_ONLY'`。
 *
 *   ⚠️ 第二批測試修正 G22(b)：只寄出時，同一個主日、同一組收件人在時窗之內已經寄出過（SendLog 有
 *   SEND_ONLY 或 PUBLISH 的一批），回 `reason:'DUPLICATE_SEND'`，一封都不寄（見
 *   `findRecentNoticeBatch_()`）。時窗是 Config `SEND_ONLY_DEDUP_SEC`。發佈加寄出本身由發佈的防重複負責。
 * Args:
 *   isoDate {string} 介面選中的主日，yyyy-MM-dd。
 *   options {{groups:string[], customEmails:string, blob:(Blob|null), published:boolean,
 *             masterOnThisWeek:boolean=, masterVersionNo:(number|null)=, wordBlob:(Blob|null)=}}
 *     `blob` 是這一次上載的 PDF（只在發佈時有）；`published` 一定要明確傳 `true` 或 `false`；
 *     `masterOnThisWeek`：只寄出時 master 連結現在是不是這一期（`masterIssueForSend_()`）；
 *     `wordBlob`：要附上的最新已儲存 Word（沒有就不附）。
 * Returns:
 *   {{ok:boolean, dryRun:boolean, recipientCount:number, groups:string[],
 *     attached:boolean, attachedWord:boolean, masterIncluded:boolean, status:string,
 *     noticeIsoDate:string, noticeVersionNo:(number|null),
 *     reason:(string|undefined), message:(string|undefined)}}
 * Raises:
 *   Error `published` 不是 boolean——呼叫方漏傳，不可以靜靜當成其中一種。
 */
function sendPublishNotice_(isoDate, options) {
  var o = options || {};
  var config = publishConfig_();

  if (o.published !== true && o.published !== false) {
    throw new Error('sendPublishNotice_：options.published 一定要明確傳 true 或 false。');
  }
  var sendStatus = o.published ? PUBLISH_SEND_STATUS_ : SEND_ONLY_SEND_STATUS_;
  var noticeIsoDate = isoDate;
  var masterOnThisWeek = o.published === true || o.masterOnThisWeek === true;
  // G10：版本號讀不到就是 null，不可以變成 0。
  var noticeVersionNo = (!o.published && masterOnThisWeek) ? normalizePublishVersionNo_(o.masterVersionNo) : null;

  if (o.published && !config.masterFileId) {
    return {
      ok: false, dryRun: config.dryRun, recipientCount: 0, groups: [], attached: false,
      reason: 'NO_MASTER_FILE',
      message: '尚未建立 master 發佈檔案，通知信裏面沒有連結可以放。請先用選單「建立 master 發佈檔案」建立一次。'
    };
  }

  var resolved = resolvePublishRecipients_(o.groups, o.customEmails, publishCurrentUserEmail_());
  if (!resolved.ok) {
    return {
      ok: false, dryRun: config.dryRun, recipientCount: 0, groups: o.groups || [], attached: false,
      reason: resolved.reason, message: resolved.message
    };
  }

  if (!o.published) {
    // 審查後修正 2：正式寄出時不理模擬模式的批次（見 findRecentNoticeBatch_() 的 currentDryRun）。
    var recentSend = findRecentNoticeBatch_(readSendLogRowsForDedup_(), noticeIsoDate,
      resolved.recipients.map(function (r) { return r.email; }), new Date().getTime(), config.sendOnlyDedupSec,
      config.dryRun);
    if (recentSend) {
      return {
        ok: false, dryRun: config.dryRun, recipientCount: 0, groups: (o.groups || []).slice(), attached: false,
        reason: 'DUPLICATE_SEND',
        message: buildDuplicateSendMessage_(noticeIsoDate, recentSend, config.timezone, config.sendOnlyDedupSec)
      };
    }
  }

  var attachments = [];
  var attachedPdf = Boolean(o.published && config.attachPdf && o.blob);
  if (attachedPdf) attachments.push(o.blob);
  var attachedWord = Boolean(o.wordBlob);
  if (attachedWord) attachments.push(o.wordBlob);

  var template = findSendNoticeTemplate_();
  // 2026-11-04（Ivan）：主旨加版本號（已發佈＝發佈版本；未發佈＝第幾次寄草稿）、稱呼按勾選的組別。
  var version = noticeVersionVars_(noticeIsoDate,
    o.published ? o.publishedVersionNo : (masterOnThisWeek ? o.masterVersionNo : null));
  var vars = buildSendNoticeVars_({
    churchName: config.churchName, isoDate: noticeIsoDate,
    previewUrl: buildPreviewUrl_(noticeIsoDate),
    contentSheetText: contentSheetLinkForIsoDate_(noticeIsoDate).text,
    masterUrl: config.masterFileId ? masterPdfLinks_(config.masterFileId).view : '',
    masterOnThisWeek: masterOnThisWeek,
    attachedPdf: attachedPdf, attachedWord: attachedWord
  });
  vars.Salutation = emailSalutationForGroups_(o.groups || []);
  vars.VersionNo = version.VersionNo;
  vars.VersionLabel = version.VersionLabel;
  var subject = renderEmailTemplate_(template.subject, vars, []);
  var body = tidyEmailBlankLines_(renderEmailTemplate_(template.body, vars, []));

  // 獨立審查 A-11：正式寄出時每寄一封就記一行，寄到一半被中斷，已寄出的仍然有紀錄。
  var sendLog = createSendLogger_(config.dryRun);
  var failed = [];
  // 2026-11-02：不在 Config EMAIL_ALLOWLIST 的收件人（包括「另外寄給」的電郵，src/MailGuard.gs）。
  var blocked = 0;
  resolved.recipients.forEach(function (recipient) {
    var status = sendStatus;
    var errorMessage = '';

    if (!config.dryRun) {
      try {
        var payload = { to: recipient.email, subject: subject, body: body };
        if (attachments.length > 0) payload.attachments = attachments;
        var mailOutcome = sendEmailAllowlisted_(payload, 'sendPublishNotice_');
        if (!mailOutcome.sent) {
          status = 'NOT_ALLOWED';
          errorMessage = mailOutcome.message;
          blocked++;
        }
      } catch (mailErr) {
        status = 'FAILED';
        errorMessage = (mailErr && mailErr.message) ? mailErr.message : String(mailErr);
        failed.push(errorMessage);
      }
    }

    sendLog.add({
      TIMESTAMP: new Date(),
      SERVICE_DATE: normalizeDate_(noticeIsoDate),
      RECIPIENT_EMAIL: sanitizeCellText_(recipient.email),
      SUBJECT: sanitizeCellText_(subject),
      STATUS: status,
      DRY_RUN: config.dryRun,
      ROSTER_VERSION_USED: '',
      ERROR: sanitizeCellText_(errorMessage),
      BODY_PREVIEW: buildSendLogBodyPreview_(body)
    });
  });

  sendLog.finish();

  // v3 重測（獨立審查）：全部寄不出（額度用完、地址錯）就回 ok:false——以前照樣講「已寄出：N 個收件人」。
  if (!config.dryRun && failed.length === resolved.recipients.length) {
    return {
      ok: false, reason: 'SEND_FAILED',
      message: '全部 ' + failed.length + ' 個收件人都寄不出（第一個錯誤：' + failed[0] + '），詳情見 SendLog。'
    };
  }
  // 2026-11-02：一封都沒有寄（其餘全部不在寄送名單）＝不算寄出。
  if (!config.dryRun && failed.length + blocked === resolved.recipients.length) {
    return {
      ok: false, reason: 'NOT_ALLOWED',
      message: '通知沒有寄出：' + emailAllowlistResultNote_(blocked)
        + (failed.length > 0 ? '另有 ' + failed.length + ' 個寄不出，詳情見 SendLog。' : '')
    };
  }

  // 2026-11-04（獨立審查）：草稿版本號只在真的寄出至少一封之後才加一（試行、全部寄不出都不加）。
  if (!config.dryRun && resolved.recipients.length - failed.length - blocked > 0) commitNoticeDraftSeq_(noticeIsoDate, version.draftSeq);
  return {
    ok: true,
    dryRun: config.dryRun,
    recipientCount: resolved.recipients.length - failed.length - blocked,
    failedCount: failed.length,
    blockedCount: blocked,
    allowlistNote: emailAllowlistResultNote_(blocked),
    groups: (o.groups || []).slice(),
    attached: attachedPdf,
    attachedWord: attachedWord,
    masterIncluded: Boolean(masterOnThisWeek && config.masterFileId),
    status: sendStatus,
    noticeIsoDate: noticeIsoDate,
    noticeVersionNo: noticeVersionNo
  };
}

/**
 * 用途：由 `EmailTemplates` 揾出發佈通知範本；揾唔到就用內建預設。
 *
 *   ⚠️ 揾唔到**唔可以拋錯**：範本行被人手改成 `ACTIVE=FALSE`、或者
 *   初始化未行過，都唔應該令「已經覆寫好 master」之後嗰封信寄唔出。
 * Args: （無）
 * Returns:
 *   {{subject:string, body:string, fromSheet:boolean}}
 */
function findPublishEmailTemplate_() {
  var fallback = seedPublishNoticeRow_();
  var rows = readSheet_(SHEETS.EMAIL_TEMPLATES) || [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (String(row.TEMPLATE_ID || '').trim() !== PUBLISH_TEMPLATE_ID_) continue;
    if (row.ACTIVE !== true) continue;
    return {
      subject: String(row.SUBJECT || fallback.SUBJECT),
      body: String(row.BODY || fallback.BODY),
      fromSheet: true
    };
  }
  return { subject: fallback.SUBJECT, body: fallback.BODY, fromSheet: false };
}

// =====================================================================
// 「執行」按鈕背後嘅完整流程
// =====================================================================

/**
 * 用途：Web App「發佈及匯出」區塊撳「執行」之後嘅完整流程。**真正入口。**
 *
 *   兩個勾選各自獨立（R-003）：只發佈、只寄出、兩個都做，三種都可以。
 *
 *   ⚠️ 發佈前檢查（R-006／R-007）對**兩種動作都適用**：只寄出一樣係把
 *   一期未填齊嘅週報送出去，同樣要幹事親眼確認過。
 *
 *   ⚠️ 「一格都未寫」呢件事好重要：`reason:'NEEDS_CONFIRM'` 係喺任何
 *   Drive 寫入、任何工作表寫入**之前**回嘅。前端出完確認視窗之後會帶住
 *   `confirmed:true` 再叫一次，嗰陣先至真係做嘢。
 *
 *   v3（Ivan 測試結果 A 第 18 項）：寄出不再要求先發佈過，通知信一律講選中的主日（預覽連結、本季內容表
 *   連結；這一期已發佈才放 master 連結），可以一併附上最新已儲存的 Word（`attachWord`）。以前只寄出會指向
 *   master 現時那一期、要確認那一期（審查後修正 4 的 `confirmedMasterIssue`），那一套已經拿走。
 * Args:
 *   payload {{isoDate:string, doPublish:boolean, doSend:boolean,
 *             pdfBase64:string, pdfName:string, groups:string[],
 *             customEmails:string, confirmed:boolean, attachWord:boolean=}}
 * Returns:
 *   {{ok:boolean, reason:(string|undefined), message:(string|undefined),
 *     precheck:(Object|undefined), published:(Object|undefined),
 *     sent:(Object|undefined), lines:string[]}}
 * Raises:
 *   Error 讀工作表、職事表（`buildPublishPrecheck_()`）或 `PublishLog` 失敗時原樣拋出，
 *     由 `apiRunPublish()` 的 `withApiResult_()` 轉成錯誤回應並寫 `ErrorLog`。
 */
function runPublishFlow_(payload) {
  var p = payload || {};
  var isoDate = String(p.isoDate || '').trim();
  var doPublish = p.doPublish === true;
  var doSend = p.doSend === true;

  if (!isoDate) {
    return { ok: false, reason: 'NO_DATE', message: '未選擇主日，無法執行。', lines: [] };
  }
  if (!doPublish && !doSend) {
    return {
      ok: false, reason: 'NOTHING_SELECTED', lines: [],
      message: '請至少勾選「發佈到 master 連結」或「寄出」其中一項，然後再按執行。'
    };
  }

  // ---- v3：發佈／寄出只限該週（上一個主日翌日至該主日）----
  //    前端在時窗以外已經停用兩個勾選，但後端才是把關的一方（只擋前端等於沒有擋）。
  //    排在一切讀寫之前：拒絕時一格都未寫。自測機（沙盒季度）經 setPublishWindowBypass_() 略過。
  if (!PUBLISH_WINDOW_BYPASS_) {
    var webToday = webAppTodayIso_();
    if (!isWithinPublishWindow_(isoDate, webToday.todayIso)) {
      return {
        ok: false, reason: 'OUTSIDE_PUBLISH_WINDOW', lines: [],
        message: buildPublishWindowStatus_(isoDate, webToday).notice
      };
    }
  }

  // ---- 上載嘅 PDF：先驗證，未過關就一格都唔好寫 ----
  var blob = null;
  var pdfSizeMb = 0;
  if (doPublish) {
    if (!p.pdfBase64) {
      return {
        ok: false, reason: 'NO_PDF', lines: [],
        message: '勾選了「發佈到 master 連結」，但尚未選擇 PDF 檔案。請先按「下載 Word」，'
          + '用 Word 開啟核對，另存為 PDF，然後在這裏選擇那一個 PDF。'
      };
    }
    var config = publishConfig_();
    var bytes;
    try {
      bytes = Utilities.base64Decode(String(p.pdfBase64));
    } catch (decodeErr) {
      return {
        ok: false, reason: 'BAD_UPLOAD', lines: [],
        message: '上載的檔案內容無法解讀，可能在傳送途中出錯。請重新選擇一次那個 PDF。'
      };
    }
    var check = validateUploadedPdf_(bytes, config.maxPdfMb);
    if (!check.ok) return { ok: false, reason: check.reason, message: check.message, lines: [] };

    // ⚠️ 「揀錯檔案」嘅防線（第 4 部分）。排喺呢度係刻意嘅：仲未動過
    // 任何嘢，可以乾淨咁拒絕。
    var source = checkUploadedPdfIsNew_(bytes, config, readSheet_(SHEETS.PUBLISH_LOG).length > 0);
    if (!source.ok) return { ok: false, reason: source.reason, message: source.message, lines: [] };

    pdfSizeMb = check.sizeMb;
    blob = Utilities.newBlob(bytes, 'application/pdf', String(p.pdfName || config.masterFileName));
  }

  // ---- v3：寄出時一併附上最新已儲存的 Word：先確定有那個檔，沒有就一封都不寄 ----
  //    （真正讀檔在鎖之內，見 runPublishFlowLocked_()）。
  var attachWord = doSend && p.attachWord === true;
  if (attachWord) {
    var savedWeek = findBulletinWeekRow_(readSheet_(SHEETS.BULLETIN_WEEKS), isoDate);
    if (!savedWeek || !String(savedWeek.DOC_ID || '').trim()) {
      return { ok: false, reason: 'NO_SAVED_WORD', lines: [], message: readSavedWordForSend_(isoDate).message };
    }
  }

  // ---- 發佈前檢查（R-006／R-007）----
  var precheck = buildPublishPrecheck_(isoDate, doPublish, {});

  // ⚠️ 使用者測試模式的保險（prompt-pre-usertest 第 3 部分）：`DRY_RUN`
  // 只影響「寄出」，發佈本身一樣會真的覆寫 master 連結。測試期間這一點
  // 很容易被誤會成「反正是測試系統，撳什麼都是假的」，所以**不論有沒有
  // 未填欄位／日期異常**，只要真的要發佈而且目前是 DRY_RUN，都要在確認
  // 視窗加這一句、而且一樣要勾方框才能繼續。
  //
  // ⚠️ 這一句刻意**不計入** `precheck.forcedReason`／`FORCED`——那兩個
  // 記的是 R-006／R-007 那種「資料本身有問題」的強制發佈，跟「這是測試
  // 環境」是兩件不相關的事，混在一起會令 `PublishLog.FORCED_REASON`
  // 失真（日後回頭查會以為那一次發佈資料不齊全，其實只是提醒過一句）。
  precheck.dryRunPublishNotice = (doPublish === true && config.dryRun === true);
  if (precheck.dryRunPublishNotice) {
    precheck.lines = precheck.lines.concat([
      '',
      '⚠ 測試模式（DRY_RUN=TRUE）只影響「寄出」——發佈會真的覆寫網站上那條 master 連結，不是模擬。'
    ]);
  }

  // 第二批測試修正 G2：只寄出而 master 不是選中那一期，一樣要出視窗、要勾
  // 方框——否則那一行提醒根本沒有機會被看見。與 DRY_RUN 那一句同樣不計入
  // `needsConfirm`／`forcedReason`。
  // v3（獨立審查）：要附上的 Word 在這一週最後一次改動之前產生 → 一樣要出視窗、要勾方框（不自動重新產生：
  //    雲端硬碟上那一份可能有人手改動）。不計入 needsConfirm／forcedReason。
  precheck.staleWordNotice = attachWord ? savedWordStalenessNotice_(isoDate) : '';
  if (precheck.staleWordNotice) {
    precheck.lines = precheck.lines.concat(['', precheck.staleWordNotice]);
  }
  var needsConfirmDialog = precheck.needsConfirm || precheck.dryRunPublishNotice || Boolean(precheck.staleWordNotice);
  if (needsConfirmDialog && p.confirmed !== true) {
    return {
      ok: false, reason: 'NEEDS_CONFIRM', precheck: precheck, lines: precheck.lines,
      // F7：視窗字眼跟著這次做的動作走（只寄出就不可以叫人勾「仍然要發佈」）。
      labels: publishConfirmLabels_(doPublish),
      message: publishConfirmLabels_(doPublish).title + '發現需要確認的事項，請閱讀後勾選確認方框。'
    };
  }

  var sentGroups = (p.groups || []).join(',');
  var result = { ok: true, lines: [], precheck: precheck };

  // ---- 由這裏開始會真的寫東西，所以要拿鎖（第 3 部分）----
  //
  // ⚠️ 鎖擋住「兩個請求同時進來」；下面那個防重複時間戳記擋住「一個
  // 做完、使用者見不到反應又撳一次」。兩者缺一不可——只有鎖的話，第二
  // 次會在第一次放鎖之後乖乖地再發佈一版。
  // D12：經 withScriptLock_()（放鎖之前先 flush，見 flushAndReleaseLock_()）。
  return withScriptLock_('runPublishFlow_', PUBLISH_LOCK_WAIT_MS_, function () {
    return runPublishFlowLocked_(p, {
      isoDate: isoDate, doPublish: doPublish, doSend: doSend,
      blob: blob, pdfSizeMb: pdfSizeMb, sentGroups: sentGroups,
      precheck: precheck, result: result, attachWord: attachWord
    });
  }, function () {
    return {
      ok: false, reason: 'LOCK_BUSY', lines: [],
      message: '另一個發佈或匯入正在執行中，' + Math.round(PUBLISH_LOCK_WAIT_MS_ / 1000)
        + ' 秒內都拿不到指令碼鎖，因此這一次沒有做任何事。請稍等片刻再按一次執行。'
        + '（如果剛才已經按過一次「執行」，請先等它完成，不要重複按。）'
    };
  });
}

/**
 * 用途：`runPublishFlow_()` 拿到鎖之後嘅那一段——防重複、發佈、寄出。
 *
 *   ⚠️ 抽成獨立函式純粹係為咗令 `try/finally` 只包住「真正會寫嘢」嗰段，
 *   而唔使喺十幾個 `return` 分支各自記得放鎖。
 * Args:
 *   payload {Object} 原本嘅 payload（要用 `groups`／`customEmails`）。
 *   ctx {{isoDate:string, doPublish:boolean, doSend:boolean, blob:(Blob|null),
 *        pdfSizeMb:number, sentGroups:string, precheck:Object, result:Object, attachWord:boolean}}
 *
 *   v3：只寄出時 master 連結是不是這一期，在鎖之內讀（`masterIssueForSend_()`），與發佈寫 `PublishLog`
 *   同一把鎖；要附上的 Word 亦在鎖之內讀（`readSavedWordForSend_()`）。
 * Returns:
 *   {Object} 同 `runPublishFlow_()`。
 * Raises:
 *   Error 同 `runPublishFlow_()`；寄出之後寫 `AuditLog` 失敗亦原樣拋出。
 */
function runPublishFlowLocked_(payload, ctx) {
  var p = payload || {};
  var isoDate = ctx.isoDate;
  var doPublish = ctx.doPublish;
  var doSend = ctx.doSend;
  var precheck = ctx.precheck;
  var result = ctx.result;
  var config = publishConfig_();

  // ---- 防重複：同一個主日剛剛已經成功發佈過 ----
  if (doPublish) {
    var recent = findRecentPublishStamp_(
      readPublishScriptProperty_(PUBLISH_LAST_KEY_PREFIX_ + isoDate),
      new Date().getTime(),
      config.dedupSec
    );
    if (recent) {
      return {
        ok: true, duplicate: true, precheck: precheck,
        published: {
          versionNo: recent.versionNo,
          fileId: config.masterFileId,
          links: masterPdfLinks_(config.masterFileId)
        },
        lines: [
          '剛才已經發佈過（第 ' + recent.versionNo + ' 版），因此這一次沒有再產生新版本。',
          '（' + recent.secondsAgo + ' 秒之前發佈的。如果你是因為看不到反應而多按了一次，'
            + '那一次其實已經成功了。）',
          'master 連結（永遠不變）：' + masterPdfLinks_(config.masterFileId).view
        ]
      };
    }
  }

  // ---- 發佈 ----
  if (doPublish) {
    var published = executePublish_(isoDate, ctx.blob, {
      forced: precheck.needsConfirm === true,
      forcedReason: precheck.forcedReason,
      missingCount: precheck.missingCount,
      sent: doSend,
      sentGroups: doSend ? ctx.sentGroups : ''
    });
    if (!published.ok) {
      return { ok: false, reason: published.reason, message: published.message, lines: [] };
    }
    published.pdfSizeMb = ctx.pdfSizeMb;
    result.published = published;
  }

  // ---- 寄出 ----
  if (doSend) {
    // v3：只寄出時 master 連結是不是這一期（是就放 master 連結）。在鎖之內讀，與發佈寫 PublishLog 同一把鎖。
    var masterNow = doPublish ? { onThisWeek: true, versionNo: null, unknown: false } : masterIssueForSend_(config.masterFileId, isoDate);
    if (masterNow.unknown) {
      // 只寄出才會到這裏（發佈加寄出時 master 一定是這一期）：一封都不寄。
      return { ok: false, reason: 'MASTER_ISSUE_UNKNOWN', lines: [], message: masterNow.message };
    }
    var wordBlob = null;
    if (ctx.attachWord) {
      var saved = readSavedWordForSend_(isoDate);
      if (!saved.ok) {
        if (result.published) {
          result.sendError = saved.message;
          result.lines = buildPublishResultLines_(result);
          return result;
        }
        return { ok: false, reason: saved.reason, message: saved.message, lines: [] };
      }
      wordBlob = saved.blob;
    }
    var sent = sendPublishNotice_(isoDate, {
      groups: p.groups || [],
      customEmails: p.customEmails || '',
      blob: ctx.blob,
      published: doPublish === true,
      publishedVersionNo: result.published ? result.published.versionNo : null,
      masterOnThisWeek: masterNow.onThisWeek,
      masterVersionNo: masterNow.versionNo,
      wordBlob: wordBlob
    });
    if (!sent.ok) {
      // ⚠️ 發佈已經成功嘅話，唔可以因為寄唔出就話成件事失敗——master
      // 真係換咗，會眾撳條連結已經睇到新一期。改為回 `ok:true` 加一句
      // 寄出失敗嘅說明，唔好講一句同事實相反嘅話。
      if (result.published) {
        result.sendError = sent.message;
      } else {
        return { ok: false, reason: sent.reason, message: sent.message, lines: [] };
      }
    } else {
      result.sent = sent;
      // 只寄出沒有 `PUBLISH_BULLETIN` 那一行（沒有發佈），稽核紀錄要自己寫。
      if (!doPublish) auditSendNoticeOnly_(isoDate, sent);
    }
  }

  result.lines = buildPublishResultLines_(result);
  return result;
}

/**
 * 用途：第二批測試修正 G22(b)：讀 SendLog 給只寄出的防重複用。
 *
 *   直接讀儲存格的原值（寫入時是帶時分秒的 Date），欄位位置照 COLUMNS.SEND_LOG.keys，並核對
 *   第 2 行機器鍵；只取防重複要用的六欄，其餘欄位有格式不對的格亦不會令寄出失敗。
 *   工作表不存在當作沒有記錄——寄出之後 writeSendLogRows_() 一樣寫不到，屆時會原樣拋錯。
 *
 *   G22 補充（改正）：G22(b) 第一版這裏寫「readSheet_() 會把 TIMESTAMP 正規化成當日零時」，
 *   不對。正式環境 readSheet_() 的 DATE 欄經 normalizeDate_()，遇到 Date 原樣回傳，時分秒仍在；
 *   丟失時分秒的是測試的假工作表（tests/helpers/fakeSpreadsheet.js 的 writeCellLikeSheets()
 *   把 Date 存成 yyyy-MM-dd，為了跨 realm）。所以測時間窗要用假工作表的 keepDateTime。
 * Args: （無）
 * Returns:
 *   {Object[]} 每一行 `{TIMESTAMP, SERVICE_DATE, RECIPIENT_EMAIL, STATUS, DRY_RUN, BATCH_ID}`
 *     （儲存格原值，沒有正規化）。
 * Raises:
 *   Error 如果第 2 行機器鍵與程式定義不符（結構被改過，不可以靜靜當作沒有記錄）。
 */
function readSendLogRowsForDedup_() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SEND_LOG);
  if (!sheet) return [];
  var keys = COLUMNS.SEND_LOG.keys;
  var lastRow = sheet.getLastRow();
  if (lastRow < 3) return [];
  var header = sheet.getRange(2, 1, 1, keys.length).getValues()[0];
  keys.forEach(function (key, i) {
    if (String(header[i]).trim() !== key) {
      throw new Error('readSendLogRowsForDedup_：工作表「' + SHEETS.SEND_LOG + '」第 2 行機器鍵與程式定義不符（第 '
        + (i + 1) + ' 欄，預期「' + key + '」），'
        + (compareSheetKeys_(sheet, COLUMNS.SEND_LOG).status === 'TAIL_MISSING' ? '只欠尾部的新欄位，請執行「初始化工作表」補上。' : changedColumnsAdvice_())
        + '為免重複寄信，這次沒有寄出。');
    }
  });
  return sheet.getRange(3, 1, lastRow - 2, keys.length).getValues().map(function (row) {
    var obj = {};
    ['TIMESTAMP', 'SERVICE_DATE', 'RECIPIENT_EMAIL', 'STATUS', 'DRY_RUN', 'BATCH_ID'].forEach(function (key) {
      obj[key] = row[keys.indexOf(key)];
    });
    return obj;
  });
}

/**
 * 用途：第二批測試修正 G22(b)：只寄出之前，在 SendLog 找「同一期、同一組收件人」在時窗內
 *   已經寄出的通知。純函式。
 *
 *   一次寄出是 SendLog 同一個 BATCH_ID 的幾行（每個收件人一行）。一批算數的條件：
 *   至少一行 STATUS 是 SEND_ONLY 或 PUBLISH（全部 FAILED 即是一封都沒有寄出，可以再寄）、
 *   主日日期是這一期、時間在 dedupSec 秒之內，而且那一批的收件人（不分大小寫）與這一次完全
 *   相同。收件人不同（例如這一次改寄另一組）不算重複。時間在未來（時鐘不一致）不算重複，理由同
 *   findRecentPublishStamp_()。
 *
 *   G22 補充：PUBLISH（發佈加寄出）那一批亦算。G18 的提示叫人「已經發佈而未寄出的話，再做時只勾
 *   「寄出」」——如果其實已經寄了，只寄出就會再寄一封；發佈加寄出之後只寄出，通知講的正是剛發佈
 *   那一期（master 現時那一期），主日日期相同，於是擋得到。名稱由 findRecentSendOnlyBatch_() 改為
 *   現在這個，免得名稱講的（只寄出）與實作做的（兩種寄出都算）對不上。
 *
 *   審查後修正 2：這一次是正式寄出（`currentDryRun` 是 false）時，模擬模式（DRY_RUN=TRUE）的批次不算——
 *   那一批一封信都沒有寄出，D11 把時窗加長到 10 分鐘之後，模擬寄過一次會擋住隨後的正式寄出。這一次是
 *   模擬寄出時照舊算全部批次（正式寄過的一批亦擋住模擬，免得 SendLog 多一批假的）。`currentDryRun` 不是
 *   布林（呼叫方漏傳）時照舊算全部批次：寧可多擋一次，也不可以靜靜放過重複。
 * Args:
 *   sendLogRows {Object[]} `readSendLogRowsForDedup_()` 的輸出（TIMESTAMP 要帶時分秒）。
 *   noticeIsoDate {string} 這一次通知信講的那一期，yyyy-MM-dd。
 *   recipientEmails {string[]} 這一次的收件人電郵。
 *   nowMs {number} 現在的毫秒數。
 *   dedupSec {number} Config `SEND_ONLY_DEDUP_SEC`（D11 之前是 `PUBLISH_DEDUP_SEC`）；0 或以下代表不檢查。
 *   currentDryRun {boolean=} 這一次是不是模擬寄出（Config `DRY_RUN`）；只有 `false` 才略過模擬模式的批次。
 * Returns:
 *   {?{at:Date, secondsAgo:number, recipientCount:number, dryRun:boolean}} 最近那一批；
 *     不算重複回 `null`。
 * Raises:
 *   Error 任何一行 TIMESTAMP 是 Date 而 SERVICE_DATE 不是 Date、也不是 yyyy-MM-dd
 *     （`normalizeDate_()` 拋出）；或者主日是這一期的一行，DRY_RUN 不是 TRUE／FALSE／是／否
 *     （`normalizeBoolean_()` 拋出）。SendLog 是系統寫的，正常不會出現；出現的話只寄出會失敗並
 *     講出那一格的值，不會靜靜略過防重複。
 */
function findRecentNoticeBatch_(sendLogRows, noticeIsoDate, recipientEmails, nowMs, dedupSec, currentDryRun) {
  var seconds = Number(dedupSec);
  if (!(seconds > 0)) return null;
  function emailKey(value) { return String(value || '').trim().toLowerCase(); }
  var wanted = (recipientEmails || []).map(emailKey).filter(Boolean).sort().join('\n');
  if (!wanted) return null;

  var batches = {};
  (sendLogRows || []).forEach(function (row) {
    // 不用 instanceof：工作表讀出來的 Date 未必是同一個 Date 建構子造的（同 buildPublishStatusForWebApp_()）。
    var at = Object.prototype.toString.call(row.TIMESTAMP) === '[object Date]' ? row.TIMESTAMP : null;
    if (!at || isNaN(at.getTime())) return;
    var serviceDate = normalizeDate_(row.SERVICE_DATE);
    if (!serviceDate || formatIsoDate_(serviceDate) !== noticeIsoDate) return;
    var key = String(row.BATCH_ID || '').trim() || ('@' + at.getTime());
    var batch = batches[key] || (batches[key] = { at: at, emails: [], sent: false, dryRun: false });
    if (at.getTime() > batch.at.getTime()) batch.at = at;
    batch.emails.push(emailKey(row.RECIPIENT_EMAIL));
    var status = String(row.STATUS || '');
    if (status === SEND_ONLY_SEND_STATUS_ || status === PUBLISH_SEND_STATUS_) batch.sent = true;
    if (normalizeBoolean_(row.DRY_RUN) === true) batch.dryRun = true;
  });

  var found = null;
  Object.keys(batches).forEach(function (key) {
    var b = batches[key];
    if (!b.sent) return;
    if (currentDryRun === false && b.dryRun) return;
    var elapsedMs = Number(nowMs) - b.at.getTime();
    if (elapsedMs < 0 || elapsedMs > seconds * 1000) return;
    var unique = b.emails.filter(function (e, i, all) { return e && all.indexOf(e) === i; });
    if (unique.slice().sort().join('\n') !== wanted) return;
    if (!found || b.at.getTime() > found.at.getTime()) {
      found = { at: b.at, secondsAgo: Math.round(elapsedMs / 1000), recipientCount: unique.length, dryRun: b.dryRun };
    }
  });
  return found;
}

/**
 * 用途：第二批測試修正 G22(b)：只寄出被防重複擋下時的一句。純函式（時間格式化除外）。
 * Args:
 *   noticeIsoDate {string} 通知信講的那一期。
 *   recent {{at:Date, recipientCount:number, dryRun:boolean}} `findRecentNoticeBatch_()` 的結果。
 *   timezone {string} Config `SYS_TIMEZONE`。
 *   dedupSec {number} Config `SEND_ONLY_DEDUP_SEC`。最後一句按它講「N 分鐘」或「N 秒」
 *     （`describeWaitSeconds_()`）。
 * Returns:
 *   {string}
 * Raises:
 *   （無）時間格式化失敗就不寫時間。
 */
function buildDuplicateSendMessage_(noticeIsoDate, recent, timezone, dedupSec) {
  var hhmm = '';
  try {
    hhmm = Utilities.formatDate(recent.at, timezone, 'HH:mm');
  } catch (err) {
    hhmm = '';
  }
  return '剛才已經寄出過這一期（' + noticeIsoDate + '）的通知（' + (hhmm ? hhmm + '，' : '')
    + recent.recipientCount + ' 個收件人' + (recent.dryRun ? '，模擬模式只有記錄' : '') + '），'
    + '為免重複，這次沒有再寄。如果真的要再寄一次，請 ' + describeWaitSeconds_(dedupSec) + '之後再按。';
}

/**
 * 用途：D11：把「要等幾多秒」講成幹事讀得順的一句：一分鐘或以上講「N 分鐘」（不足一分鐘的零頭進位，
 *   等足 N 分鐘一定已經過了時窗），不足一分鐘講「N 秒」。純函式。
 * Args:
 *   seconds {number} 秒數（Config `SEND_ONLY_DEDUP_SEC`）。
 * Returns:
 *   {string} 例如「10 分鐘」「2 分鐘」「30 秒」。
 * Raises:
 *   （無）不是正數當 0 秒。
 */
function describeWaitSeconds_(seconds) {
  var n = Number(seconds);
  if (!(n > 0)) n = 0;
  if (n < 60) return Math.ceil(n) + ' 秒';
  return Math.ceil(n / 60) + ' 分鐘';
}

/**
 * 用途：「只寄出、不發佈」成功之後寫一行 AuditLog（`WEBAPP_SEND_NOTICE`），
 *   記主日、收件組別、人數、是否 DRY_RUN。同時發佈的情況已有
 *   `PUBLISH_BULLETIN` 那一行，不重複寫。
 *
 *   第二批測試修正 G2：備註多記「通知指向 master 連結現時那一期」，日後查得到
 *   這一封信實際講的是哪一期（`rowKey` 仍是介面選中的主日）。
 * Args:
 *   isoDate {string} 介面選中的主日，yyyy-MM-dd。
 *   sent {{groups:string[], recipientCount:number, dryRun:boolean,
 *          noticeIsoDate:string, noticeVersionNo:(number|null)}}
 *     `sendPublishNotice_()` 成功時的回傳值。
 * Returns:
 *   {void}
 * Raises:
 *   Error 寫 `AuditLog` 失敗時（`appendAuditLog_()`）原樣拋出。
 */
function auditSendNoticeOnly_(isoDate, sent) {
  var o = sent || {};
  appendAuditLog_({
    action: 'WEBAPP_SEND_NOTICE',
    sheetName: SHEETS.BULLETIN_WEEKS,
    rowKey: isoDate,
    newValue: String(o.recipientCount || 0),
    notes: '由填寫介面只寄出（不發佈）；組別：' + ((o.groups || []).join('、') || '（無）')
      + '；收件人數：' + (o.recipientCount || 0)
      + '；通知的主日：' + (o.noticeIsoDate || '（不明）')
      + (o.masterIncluded ? '（已附 master 連結' + publishVersionSuffix_(o.noticeVersionNo) + '）' : '（未發佈，沒有 master 連結）')
      + (o.attachedWord ? '；附上最新已儲存的 Word' : '')
      + '；DRY_RUN=' + (o.dryRun ? 'TRUE' : 'FALSE') + '。'
  });
}

/**
 * 用途：把 `runPublishFlow_()` 成功之後嘅結果排版成對話框內容行。
 *   **純函式。**
 * Args:
 *   result {Object} `runPublishFlow_()` 嘅回傳值（`ok:true`）。
 * Returns:
 *   {string[]}
 * Raises:
 *   （無）
 */
function buildPublishResultLines_(result) {
  var o = result || {};
  var lines = [];

  if (o.published) {
    lines.push('已發佈：第 ' + o.published.versionNo + ' 版');
    lines.push('master 連結（永遠不變）：' + o.published.links.view);
    if (o.published.archiveFileUrl) {
      lines.push('存檔副本：' + o.published.archiveFileName);
    } else if (o.published.archiveError) {
      lines.push('⚠️ 存檔副本未能寫入：' + o.published.archiveError
        + '　master 檔案已經成功覆寫，請人手補存一份。');
    }
  }

  if (o.sent) {
    lines.push(o.sent.dryRun
      ? '⚠️ 模擬模式開啟中：已記錄 ' + o.sent.recipientCount + ' 個收件人，但沒有真的寄出。'
      : '已寄出：' + o.sent.recipientCount + ' 個收件人。'
        + (Number(o.sent.failedCount) > 0 ? '⚠️ 另有 ' + o.sent.failedCount + ' 個寄不出，詳情見 SendLog。' : '')
        // 2026-11-02：不在 Config EMAIL_ALLOWLIST 的收件人（src/MailGuard.gs）。
        + (o.sent.allowlistNote || ''));
    // v3：通知信講選中的主日：預覽連結、本季內容表連結；這一期已發佈才有 master 連結。
    lines.push('通知信內容：' + (o.sent.noticeIsoDate || '') + ' 的預覽連結、本季內容表連結'
      + (o.sent.masterIncluded ? '、master 連結（這一期已發佈）。' : '（這一期未發佈，所以沒有 master 連結）。'));
    if (o.sent.attached) lines.push('通知信已附上這一次的 PDF。');
    if (o.sent.attachedWord) lines.push('通知信已附上最新已儲存的 Word 檔。');
  } else if (o.sendError) {
    lines.push('⚠️ 寄出失敗：' + o.sendError);
  }

  // ⚠️ F7：「已記入 PublishLog」只在真的發佈成功時才講——只寄出根本沒有
  //    寫 PublishLog，聲稱已記入就是說謊。
  if (o.precheck && o.precheck.needsConfirm) {
    if (o.published) {
      lines.push('');
      lines.push('（本次是在確認「仍然要發佈」之後執行的，已記入 PublishLog。）');
    } else if (o.sent) {
      lines.push('');
      lines.push('（本次是在確認「仍然要寄出」之後執行的。）');
    }
  }

  return lines;
}

// =====================================================================
// 頂部狀態列（R-008）
// =====================================================================

/**
 * 用途：組出頂部狀態列（R-008）要用嘅資料。**真正入口。**
 * Args: （無）
 * Returns:
 *   {{hasMaster:boolean, published:boolean, isoDate:string, versionNo:number,
 *     publishedAt:string, publishedBy:string, links:Object, text:string}}
 */
function buildPublishStatusForWebApp_() {
  var config = publishConfig_();
  var links = masterPdfLinks_(config.masterFileId);
  // ⚠️ R-037 §2.2：狀態列係**正式報表**，一定要排除自測嘅行——
  //    否則自測機跑完一次，頂部就會顯示一個沙盒主日做「目前已發佈」。
  //    readOfficialPublishLogRows_() 自己已經包咗 try/catch。
  var rows = readOfficialPublishLogRows_();

  var latest = latestPublishLogRow_(rows);
  var publishedAt = '';
  if (latest && Object.prototype.toString.call(latest.PUBLISHED_AT) === '[object Date]') {
    publishedAt = Utilities.formatDate(latest.PUBLISHED_AT, config.timezone, 'yyyy-MM-dd HH:mm');
  }

  var recipientRows = [];
  try {
    recipientRows = readSheet_(SHEETS.RECIPIENTS);
  } catch (err) {
    recipientRows = [];
  }

  var status = {
    hasMaster: Boolean(config.masterFileId),
    published: Boolean(latest),
    isoDate: latest ? publishRowIsoDate_(latest) : '',
    versionNo: latest ? Number(latest.VERSION_NO || 0) : 0,
    publishedAt: publishedAt,
    publishedBy: latest ? resolvePublishActorDisplayName_(latest.PUBLISHED_BY, recipientRows) : '',
    links: links
  };
  status.text = buildPublishStatusText_(status);
  return status;
}

/**
 * 用途：把發佈人嘅電郵縮成一個顯示用嘅名（`@` 前面嗰截）。**純函式。**
 *
 *   ⚠️ 介面上唔應該長期掛住一個完整電郵地址——呢個畫面會投影出嚟示範、
 *   會截圖貼落求助訊息。前面嗰截已經夠分得出係邊個。呢個係
 *   `resolvePublishActorDisplayName_()` 揾唔到 `Recipients` 顯示名稱時嘅
 *   退回，唔係頂部狀態列直接用嘅函式（見下面嗰個）。
 * Args:
 *   value {*} `PublishLog.PUBLISHED_BY`（一個電郵地址）。
 * Returns:
 *   {string}
 */
function publishActorLabel_(value) {
  var text = String(value || '').trim();
  if (!text) return '';
  var at = text.indexOf('@');
  return at > 0 ? text.slice(0, at) : text;
}

/**
 * 用途：頂部狀態列「由 XXX 發佈」嗰個名——優先用 `Recipients` 嘅顯示
 *   名稱，查唔到先退回電郵 `@` 前半部。**純函式。**
 *
 *   ⚠️ `PublishLog.PUBLISHED_BY` 存嘅係
 *   `Session.getActiveUser().getEmail()`，即係 Google 帳戶電郵——喺
 *   Workspace 網域入面通常係 `ivantheservant@…` 呢種帳戶名，唔一定係
 *   會友慣用嘅稱呼。`Recipients` 嗰個「姓名」欄先至係人手填嘅、真正
 *   想畀人睇到嘅顯示名稱，所以優先用佢。
 * Args:
 *   email {*} `PublishLog.PUBLISHED_BY`。
 *   recipientRows {Object[]} `readSheet_(SHEETS.RECIPIENTS)` 嘅輸出。
 * Returns:
 *   {string} 兩者都揾唔到（例如 email 本身係空）就回空字串。
 */
function resolvePublishActorDisplayName_(email, recipientRows) {
  var target = String(email || '').trim().toLowerCase();
  if (!target) return '';

  var match = (recipientRows || []).filter(function (r) {
    return String(r.EMAIL || '').trim().toLowerCase() === target;
  })[0];
  if (match) {
    var name = String(match.NAME || '').trim();
    if (name) return name;
  }

  return publishActorLabel_(email);
}

/**
 * 用途：砌頂部狀態列嗰一行字。**純函式。**
 * Args:
 *   status {Object} `buildPublishStatusForWebApp_()` 嘅回傳值（未有 `text`）。
 * Returns:
 *   {string}
 */
function buildPublishStatusText_(status) {
  var o = status || {};
  if (!o.hasMaster) return '尚未建立 master 發佈檔案';
  if (!o.published) return '尚未發佈過任何一期';

  var parts = ['目前已發佈：' + o.isoDate + '（第 ' + o.versionNo + ' 版）'];
  if (o.publishedAt) {
    parts.push(o.publishedAt + (o.publishedBy ? ' 由 ' + o.publishedBy + ' 發佈' : ' 發佈'));
  }
  return parts.join('　');
}

// =====================================================================
// 選單：建立 master 發佈檔案（一次過）
// =====================================================================

/**
 * 用途：建立 master 發佈檔案。**冪等**：Config 已經有 ID 而且檔案仲開得到
 *   就**唔重建**，直接回三條連結。**真正入口。**
 *
 *   ⚠️ 重建 = 換咗檔案 ID = 換咗條連結，而條連結已經印咗上教會網站。
 *   所以「已經有就唔好再建立」係硬規則，唔係優化。
 * Args: （無）
 * Returns:
 *   {{ok:boolean, created:boolean, fileId:string, links:Object,
 *     sharingApplied:boolean, sharingError:string,
 *     reason:(string|undefined), message:(string|undefined)}}
 */
function ensureMasterPublishFile_() {
  var config = publishConfig_();

  if (config.masterFileId) {
    var probe = probeMasterPdfFile_(config.masterFileId);
    if (probe.exists) {
      return {
        ok: true, created: false, fileId: config.masterFileId,
        links: masterPdfLinks_(config.masterFileId),
        sharingApplied: true, sharingError: ''
      };
    }
    // ⚠️ 「查唔到」同「唔存在」要分開講：前者叫人去編輯器啟用服務，
    // 後者叫人重新建立——而重新建立會換咗條連結。講錯一句，人就會去
    // 做一件唔應該做嘅事。
    if (probe.serviceUnavailable) {
      return {
        ok: false, created: false, fileId: config.masterFileId,
        links: masterPdfLinks_(config.masterFileId),
        sharingApplied: false, sharingError: '', reason: 'ADVANCED_SERVICE_DISABLED',
        message: 'Drive 進階服務尚未啟用，因此無法確認 master 發佈檔案的狀況。'
          + '請在 Apps Script 編輯器左邊的「服務」按 ＋，加入「Drive API」'
          + '（識別碼保持 Drive、版本選 v2），儲存後再按一次。'
          + '⚠️ 在這之前不要清空 Config 那一格——檔案很可能好端端在，只是查不到。'
      };
    }

    return {
      ok: false, created: false, fileId: config.masterFileId,
      links: masterPdfLinks_(config.masterFileId),
      sharingApplied: false, sharingError: '', reason: 'FILE_MISSING',
      message: 'Config 的 ' + CONFIG_KEYS.PUBLISHED_PDF_FILE_ID + ' 已經有值，但那個檔案現在開不到'
        + '（可能已被刪除、移到沒有權限的位置，或者 ID 不正確）。'
        + '⚠️ 如果確定要重新建立，請先把那一格清空再按一次——但重新建立會產生新的連結，'
        + '教會網站上的舊連結需要一併更新。'
    };
  }

  if (!config.masterFolderId) {
    return {
      ok: false, created: false, fileId: '', links: masterPdfLinks_(''),
      sharingApplied: false, sharingError: '', reason: 'NO_FOLDER_ID',
      message: '尚未設定 master 發佈檔案要建立在哪一個資料夾。請在 Config 工作表填入 '
        + CONFIG_KEYS.PUBLISHED_PDF_FOLDER_ID
        + '（Shared Drive 內某個資料夾的 ID——在瀏覽器開啟該資料夾，網址 /folders/ 後面那一串就是），'
        + '然後再按一次。'
    };
  }

  var placeholderBlob = buildPlaceholderPdfBlob_(PUBLISH_PLACEHOLDER_TITLE_);
  var created = createMasterPdfFile_(config.masterFileName, config.masterFolderId, placeholderBlob);

  // ⚠️ 記低佔位檔嘅指紋：日後有人把它當成週報上載（實際發生過——先撳
  // 「開啟目前已發佈的 PDF」，再把同一個檔案選回來），就認得出並拒絕。
  writePublishScriptProperty_(
    PUBLISH_PLACEHOLDER_FINGERPRINT_KEY_,
    pdfFingerprint_(placeholderBlob.getBytes())
  );

  setConfig_(CONFIG_KEYS.PUBLISHED_PDF_FILE_ID, created.fileId, '選單「建立 master 發佈檔案」');
  appendAuditLog_({
    action: 'CREATE_MASTER_PUBLISH_FILE',
    sheetName: SHEETS.CONFIG, rowKey: CONFIG_KEYS.PUBLISHED_PDF_FILE_ID,
    field: 'VALUE', oldValue: '', newValue: maskPublishFileId_(created.fileId),
    notes: '已建立 master 發佈檔案；之後每次發佈都覆寫這一個檔案，檔案 ID 與連結不會再改變。'
  });

  return {
    ok: true, created: true, fileId: created.fileId,
    links: masterPdfLinks_(created.fileId),
    sharingApplied: created.sharingApplied, sharingError: created.sharingError
  };
}

/**
 * 用途：把檔案 ID 遮罩成「開頭幾個字元 ＋ …」，供 `AuditLog` 用。
 *   做法同 `maskContentFileId_()` 一致（嗰個專門畀內容表用，唔借用）。
 * Args:
 *   fileId {*} 檔案 ID。
 * Returns:
 *   {string}
 */
function maskPublishFileId_(fileId) {
  var id = String(fileId || '');
  if (!id) return '（空）';
  return id.slice(0, 6) + '…（共 ' + id.length + ' 字）';
}

/**
 * 用途：組出「建立 master 發佈檔案」對話框嘅內容行。**純函式。**
 * Args:
 *   result {Object} `ensureMasterPublishFile_()` 嘅回傳值（`ok:true`）。
 * Returns:
 *   {string[]}
 */
function buildMasterPublishFileLines_(result) {
  var o = result || {};
  var lines = [];

  lines.push(o.created ? '已建立 master 發佈檔案。' : 'master 發佈檔案已經存在，沒有重新建立。');
  if (o.created && !o.sharingApplied) {
    lines.push('⚠️ 未能自動設定分享權限' + (o.sharingError ? '（' + o.sharingError + '）' : '')
      + '。請人手把該檔案設為「知道連結的人可檢視」，否則會眾開不到。');
  } else if (o.created) {
    lines.push('分享權限：知道連結的人可檢視。');
  }

  lines.push('');
  lines.push('以下三條連結永遠不變，可以直接複製：');
  lines.push('檢視（一般會眾用）：' + o.links.view);
  lines.push('內嵌（放進網頁 iframe 用）：' + o.links.preview);
  lines.push('下載：' + o.links.download);
  lines.push('');
  lines.push('⚠️ 第一次發佈之前，請先在 Apps Script 編輯器啟用 Drive 進階服務（見幹事操作說明）。');
  return lines;
}

/**
 * 用途：選單項目「建立 master 發佈檔案」嘅處理函式。
 * Args: （無）
 * Returns:
 *   {void}
 */
function menuCreateMasterPublishFile_() {
  var ui = SpreadsheetApp.getUi();
  try {
    var result = ensureMasterPublishFile_();
    if (!result.ok) {
      ui.alert('未能建立 master 發佈檔案', result.message, ui.ButtonSet.OK);
      return;
    }
    ui.alert(
      result.created ? '已建立 master 發佈檔案' : 'master 發佈檔案已經存在',
      buildMasterPublishFileLines_(result).join('\n'),
      ui.ButtonSet.OK
    );
  } catch (err) {
    logMenuError_('menuCreateMasterPublishFile_', err);
    ui.alert('建立 master 發佈檔案失敗', enrichAuthError_(err), ui.ButtonSet.OK);
  }
}

// =====================================================================
// master 檔案 ID 的兩道守門（事故四十三）
// =====================================================================

/**
 * 用途：檢查 Config 的 `PUBLISHED_PDF_FILE_ID` 與 `SELFTEST_MASTER_PDF_FILE_ID`
 *   是不是同一個檔案。**純判斷，不寫任何東西。**
 *
 *   ⚠️ 為什麼這一條要紅、不是黃（docs/已知bug類型.md 事故四十三）：
 *   兩者相同的話，自測機／亂行機每一次「發佈」都會直接覆寫**教會網站那條
 *   固定連結指向的 PDF**，而且完全沒有錯誤訊息——發佈成功、`PublishLog`
 *   綠色、版本 +1。會眾下載到的是一份自測用的假週報。這不是「有機會出事」，
 *   是「正式輸出已經指向錯的地方」。
 * Args: （無）
 * Returns:
 *   {{ok:(boolean|null), published:string, selftest:string, message:string}}
 *     `ok` 為 `null` 代表沙盒那一個未設定——那是另一件事（自測機會略過發佈
 *     情境並講明），不是失敗。
 */
function checkMasterFileIdsDistinct_() {
  var published = String(getConfig_(CONFIG_KEYS.PUBLISHED_PDF_FILE_ID, '') || '').trim();
  var selftest = String(getConfig_(CONFIG_KEYS.SELFTEST_MASTER_PDF_FILE_ID, '') || '').trim();

  if (!selftest) {
    return {
      ok: null, published: published, selftest: selftest,
      message: 'Config 的 ' + CONFIG_KEYS.SELFTEST_MASTER_PDF_FILE_ID + ' 是空的，'
        + '所以比不到。⚠️ 「比不到」不等於「沒問題」——自測機會因此略過發佈相關情境。'
    };
  }
  if (published && published === selftest) {
    return {
      ok: false, published: published, selftest: selftest,
      message: '⚠️ ' + CONFIG_KEYS.PUBLISHED_PDF_FILE_ID + ' 與 '
        + CONFIG_KEYS.SELFTEST_MASTER_PDF_FILE_ID + ' 是同一個檔案（'
        + maskFileId_(published) + '）。'
        + '這代表自測機／亂行機每一次發佈都會覆寫教會網站那條連結指向的 PDF，'
        + '而且完全沒有錯誤訊息。'
        + '正確做法：用選單「建立 master 發佈檔案」另外造一個沙盒專用的檔案，'
        + '把它的 ID 填入 ' + CONFIG_KEYS.SELFTEST_MASTER_PDF_FILE_ID + '；'
        + CONFIG_KEYS.PUBLISHED_PDF_FILE_ID + ' 要填回正式那一個。'
        + '⚠️ 改之前先看 AuditLog 的 SET_CONFIG／CONFIG_MANUAL_EDIT，確認是幾時、'
        + '由什麼改成這樣的。'
    };
  }
  return {
    ok: true, published: published, selftest: selftest,
    message: '兩個 master 檔案 ID 不同（正式 ' + maskFileId_(published)
      + '、沙盒 ' + maskFileId_(selftest) + '）。'
  };
}

/**
 * 用途：檢查 Config 的 `PUBLISHED_PDF_FILE_ID`，對不對得上 `PublishLog`
 *   **最新一行非自測紀錄**的 `MASTER_FILE_ID`。**純判斷，不寫任何東西。**
 *
 *   ⚠️ 這一條是整組守門最有用的一條：**系統本來就有足夠資料自己發現
 *   「Config 那一格被人換走了」，只是從來沒有人比對過。** `PublishLog` 記住
 *   每一次真實發佈當時用的是哪一個檔案；Config 現值與它對不上，就代表
 *   兩者之間有人動過手腳（或者程式寫錯了）。
 *
 *   ⚠️ 只看**非自測**那些行。自測的行本來就指向沙盒檔案，混進去比就一定
 *   對不上，那是假警報。
 * Args: （無）
 * Returns:
 *   {{ok:(boolean|null), configValue:string, loggedValue:string,
 *     isoDate:string, message:string}}
 *     `ok` 為 `null` 代表從未正式發佈過，或者 Config 未設定——兩者都是
 *     「驗證不到」，不是失敗。
 */
function checkPublishedMasterMatchesLog_() {
  var configValue = String(getConfig_(CONFIG_KEYS.PUBLISHED_PDF_FILE_ID, '') || '').trim();
  var rows = readSheet_(SHEETS.PUBLISH_LOG).filter(function (r) { return r.IS_SELFTEST !== true; });
  var latest = latestPublishLogRow_(rows);

  if (!latest) {
    return {
      ok: null, configValue: configValue, loggedValue: '', isoDate: '',
      message: 'PublishLog 一行正式發佈紀錄都沒有，沒有東西可以對。'
        + '⚠️ 「驗證不到」不等於「沒問題」——第一次正式發佈之後這一條才驗得到。'
    };
  }

  var loggedValue = String(latest.MASTER_FILE_ID || '').trim();
  var isoDate = publishRowIsoDate_(latest);

  if (!configValue) {
    return {
      ok: null, configValue: configValue, loggedValue: loggedValue, isoDate: isoDate,
      message: 'Config 的 ' + CONFIG_KEYS.PUBLISHED_PDF_FILE_ID + ' 是空的，'
        + '但 PublishLog 最新一行（' + isoDate + '）記住用過 ' + maskFileId_(loggedValue) + '。'
        + '⚠️ 請確認 master 檔案是不是被清走了。'
    };
  }
  if (!loggedValue) {
    return {
      ok: null, configValue: configValue, loggedValue: loggedValue, isoDate: isoDate,
      message: 'PublishLog 最新一行（' + isoDate + '）沒有記 MASTER_FILE_ID（多數是舊資料），'
        + '所以比不到。⚠️ 「比不到」不等於「沒問題」。'
    };
  }
  if (configValue !== loggedValue) {
    return {
      ok: false, configValue: configValue, loggedValue: loggedValue, isoDate: isoDate,
      message: '⚠️ Config 的 ' + CONFIG_KEYS.PUBLISHED_PDF_FILE_ID + ' 是 '
        + maskFileId_(configValue) + '，但 PublishLog 最新一行正式發佈（' + isoDate
        + '）用的是 ' + maskFileId_(loggedValue) + '——兩者對不上。'
        + '這代表 Config 那一格在上一次正式發佈之後被改過。'
        + '請先看 AuditLog 的 SET_CONFIG／CONFIG_MANUAL_EDIT 確認是幾時、由什麼改成什麼，'
        + '再決定要改回舊值還是接受新值。'
        + '⚠️ 在未確認之前不要發佈——發佈會直接覆寫 Config 現在指住那一個檔案。'
    };
  }
  return {
    ok: true, configValue: configValue, loggedValue: loggedValue, isoDate: isoDate,
    message: 'Config 與 PublishLog 最新一行正式發佈（' + isoDate + '）指向同一個檔案（'
      + maskFileId_(configValue) + '）。'
  };
}

