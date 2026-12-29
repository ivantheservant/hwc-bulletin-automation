/**
 * Constants.gs
 *
 * 全系統共用的宣告式常數：工作表名稱、欄位定義、設定鍵、Config 預設值、
 * 各種列舉，以及固定的 seed 資料（PostDisplay／MergeGroups／ProgramTemplates／
 * EmailTemplates）。本檔案不呼叫任何 SpreadsheetApp／Utilities 等 Apps Script
 * 服務，純粹是資料宣告，方便在 Node 測試內直接載入。
 *
 * 硬規則：本檔案不可以出現任何真實 ID、電郵、姓名。ID／電郵類的 Config
 * 預設值一律是空字串。
 */

'use strict';

// =====================================================================
// 系統基本資訊
// =====================================================================

/** 選單與「關於本系統」對話框使用的系統名稱。 */
var APP_NAME = '週報系統';

/** 「關於本系統」對話框顯示的版本字串。 */
// 2026-11-03（多堂會／其他教會：方便日後支援和更新）：版本號＝部署日期（yyyy.MM.dd，同一日第二次部署加 -2）。
//    每次改版要同時在 docs/更新說明.md 最上面加一段同一個版本號（tests/version.test.js 守住）。
var APP_VERSION = '2026.12.30-2';

/** 本 repo 的網址（公開）。 */
var REPO_URL = 'https://github.com/ivantheservant/hwc-bulletin-automation';

/**
 * `SendLog.BODY_PREVIEW` 最多存幾多個字元。
 *
 * ⚠️ 一定要**有**上限：整封 HTML 內文動輒幾萬字元，一格塞爆會令
 * `SendLog` 難以閱讀，而這一欄的用途只是「在不真寄的情況下核對格式」，
 * 前 2000 字元已經涵蓋主旨之後的稱呼、開頭段落與第一批內容。
 */
var SEND_LOG_BODY_PREVIEW_CHARS = 2000;

/** 姊妹專案（粵語堂職事表系統）的網址（公開）。 */
var ROSTER_REPO_URL = 'https://github.com/ivantheservant/hwc-roster-automation';

// =====================================================================
// 欄位型別列舉——readSheet_() 依此決定用哪一個 normalize*_() 函式
// =====================================================================

var COLUMN_TYPES = Object.freeze({
  TEXT: 'TEXT',
  DATE: 'DATE',
  BOOLEAN: 'BOOLEAN',
  INT: 'INT'
});

// =====================================================================
// SHEETS：工作表 key → 工作表名稱（分頁標籤文字）
// 順序即為 initializeAllSheets_() 建立分頁的順序。
// =====================================================================

var SHEETS = Object.freeze({
  README: '_README',
  CONFIG: 'Config',
  BULLETIN_WEEKS: 'BulletinWeeks',
  ANNOUNCEMENTS: 'Announcements',
  PRAYERS: 'Prayers',
  FELLOWSHIPS: 'Fellowships',
  FINANCE: 'Finance',
  PERSON_DISPLAY: 'PersonDisplay',
  HONORIFIC_LOOKUP: 'HonorificLookup',
  POST_DISPLAY: 'PostDisplay',
  MERGE_GROUPS: 'MergeGroups',
  PROGRAM_TEMPLATES: 'ProgramTemplates',
  RECIPIENTS: 'Recipients',
  EMAIL_TEMPLATES: 'EmailTemplates',
  DIAGNOSTICS: 'Diagnostics',
  AUDIT_LOG: 'AuditLog',
  SEND_LOG: 'SendLog',
  ERROR_LOG: 'ErrorLog',
  DUTY_OVERRIDE: 'DutyOverride',
  // R-043／R-045：第三種欄位模式（內容表為來源、介面可覆寫）的覆寫紀錄。
  // 與 DutyOverride 同構，規則一條都沒有改，見 src/FieldOverride.gs 檔頭。
  FIELD_OVERRIDE: 'FieldOverride',
  CONFLICT_NOTICE_LOG: 'ConflictNoticeLog',
  FELLOWSHIP_DEFAULTS: 'FellowshipDefaults',
  FILL_SNAPSHOT: 'FillSnapshot',
  FILL_BACKUP: 'FillBackup',
  CONTENT_SHEETS: 'ContentSheets',
  PUBLISH_LOG: 'PublishLog',
  // ---- 自測機（R-027）----
  NUMBER_REGISTRY: 'NumberRegistry',
  SELF_TEST_STATE: 'SelfTestState',
  SELF_TEST_REPORT: 'SelfTestReport',
  MONKEY_LOG: 'MonkeyLog',
  MONKEY_STATE: 'MonkeyState',
  // ---- 第二批階段 2：每週版本記錄（見 src/WeekSnapshots.gs）----
  WEEK_SNAPSHOTS: 'WeekSnapshots',
  // ---- 第二批階段 3：講員表格（Google Form）的答案記錄（見 src/SpeakerForm.gs）----
  SPEAKER_FORM_SUBMISSIONS: 'SpeakerFormSubmissions',
  // ---- AI 助手第一階段：指令的處理紀錄（見 src/ChatLog.gs）----
  CHAT_COMMAND_LOG: 'ChatCommandLog'
});

/**
 * 季度集中填寫表的工作表名稱前綴。實際名稱是 `Fill_<QuarterID>`
 * （例如 `Fill_2027T4`），一季一張，所以不可能列在 `SHEETS` 內。
 *
 * ⚠️ `onFillGridEdit_()` 靠這個前綴判斷「這次編輯關不關我事」，
 * 改動它等於改動觸發器的行為，一定要同步更新 docs/季度填寫表使用說明.md。
 */
var FILL_GRID_SHEET_PREFIX = 'Fill_';

// =====================================================================
// COLUMNS：工作表 key → { headers, keys, types, textFormatColumns? }
//
// headers／keys／types 三個陣列長度必須一致（tests/constants.test.js 會檢查）：
//   headers[i] = 第 1 行中文標題　keys[i] = 第 2 行機器鍵　types[i] = 正規化型別
//
// textFormatColumns（選填）：需要強制設成純文字格式（setNumberFormat('@')）
// 的機器鍵陣列——用來防止 Google Sheets 把「06-02」「--」這類值自動轉成
// 日期或數字。
// =====================================================================

var COLUMNS = Object.freeze({

  README: {
    headers: ['說明'],
    keys: ['TEXT'],
    types: ['TEXT']
  },

  CONFIG: {
    headers: ['設定鍵', '值', '說明', '可否人手修改'],
    keys: ['KEY', 'VALUE', 'NOTE', 'EDITABLE'],
    types: ['TEXT', 'TEXT', 'TEXT', 'BOOLEAN']
  },

  BULLETIN_WEEKS: {
    headers: [
      '主日日期', '季度', '當月第幾個主日', '特別主日類型', '程序表大標題',
      '程序範本', '序樂', '宣召經文', '宣召出處', '誦讀（覆寫）',
      // ⚠️ R-046：本來叫「讀經」，與事奉框那個「讀經」（是**人**）同名，
      //    2026-09-08 實測就是因此漏填了經文而以為已經填好。
      //    改名只改介面與工作表標題，Word 印出來那個字（ProgramTemplates
      //    的 ITEM_NAME）**一字不變**。
      '詩歌頌讚', '詩班項目名稱', '詩班曲名', '讀經經文', '證道講題',
      '回應詩歌', '人數表標題', '人數統計日期',
      '英語堂崇拜', '粵語堂主堂崇拜', '粵語堂北岸崇拜', '華語堂崇拜',
      '英語堂祈禱會', '粵語堂主堂祈禱會', '粵語堂北岸祈禱會', '華語堂祈禱會',
      '英語堂兒童', '粵語堂主堂兒童', '粵語堂北岸兒童', '華語堂兒童',
      '下週事奉標題', '本週獻花', '下週獻花', '代禱區塊標題', '本週讀經',
      '狀態', '使用的職事表版本', '產生的 Docs ID', '產生的 PDF ID',
      '最後產生時間', '寄出時間', '最後儲存時間', '備註',
      // ⚠️ 第六輪新增的兩欄刻意加在**最後面**（`NOTES` 之後），不是插在
      // 中間——`ensureSheet_()` 只會重寫第 1、2 行標題，不會搬動第 3 行
      // 起的資料。在中間插欄的話，既有資料的欄位位置會整排錯開，原本
      // 「備註」那一格會被當成新欄位讀出來。加在最後面是唯一不會動到
      // 既有資料的做法。
      '快照職事表版本', '快照時間',
      // prompt9 §1.6 之後新增：財務報告註腳／結餘（同樣加在最後面，
      // 理由跟上面第六輪那兩欄一樣）。
      '財務報告註腳', '財務報告結餘',
      // 浸禮合堂副框六欄（同樣加在最後面，理由同上）。前三欄是**單人**
      // 欄位（要經 PersonDisplay 尊稱機制），後三欄是**多人**欄位
      // （空格分隔、原樣輸出，不加尊稱、不排序）——分別見
      // src/BaptismBox.gs 的 baptismBoxFieldDefs_()。
      '浸禮主禮', '入會禮主禮', '孩童奉獻禮主禮',
      '受浸肢體', '入會肢體', '奉獻孩童',
      // R-036：職事表未有該季資料時仍然建立得到週報，用這一欄記住那一行的
      // 事奉資料是不是齊全。同樣加在**最尾**，理由見上面第六輪那一段。
      '職事表狀態', '已封存',
      // v3（2026-10-26）：這一週的程序增刪、丁戊己三張清單的次序與刪除（JSON，填寫介面維護）。
      //    同樣加在**最尾**，理由見上面第六輪那一段。
      '程序增刪（這一週）', '清單次序與刪除（這一週）',
      // 2026-10-30：特別崇拜（非主日）＝SPECIAL；留空＝平常的主日（src/SpecialService.gs）。加在**最尾**。
      '崇拜類別',
      // 2026-11-02（Ivan）：合堂主日之後那一期的人數表只有一欄「合堂」三格（崇拜／祈禱會／兒童），
      //    由內容表「崇拜人數」匯入，與十二格同一個規則。加在**最尾**。
      '合堂崇拜', '合堂祈禱會', '合堂兒童', '特別崇拜的家事報告等'
    ],
    keys: [
      'SERVICE_DATE', 'QUARTER_ID', 'WEEK_OF_MONTH', 'SPECIAL_TYPE', 'PAGE_TITLE',
      'PROGRAM_TEMPLATE_ID', 'PRELUDE', 'CALL_TEXT', 'CALL_REF', 'RECITATION_OVERRIDE',
      'HYMN_PRAISE', 'CHOIR_LABEL', 'CHOIR_TITLE', 'SCRIPTURE_REF', 'SERMON_TITLE',
      'RESPONSE_HYMN', 'ATTENDANCE_HEADING', 'ATTENDANCE_DATE',
      'ATT_ENG_WORSHIP', 'ATT_CANE_WORSHIP', 'ATT_CANN_WORSHIP', 'ATT_MAN_WORSHIP',
      'ATT_ENG_PRAYER', 'ATT_CANE_PRAYER', 'ATT_CANN_PRAYER', 'ATT_MAN_PRAYER',
      'ATT_ENG_CHILD', 'ATT_CANE_CHILD', 'ATT_CANN_CHILD', 'ATT_MAN_CHILD',
      'NEXT_WEEK_HEADING', 'FLOWER_THIS_WEEK', 'FLOWER_NEXT_WEEK', 'PRAYER_BLOCK_HEADING', 'WEEKLY_BIBLE_READING',
      'STATUS', 'ROSTER_VERSION_USED', 'DOC_ID', 'PDF_ID',
      'LAST_GENERATED_AT', 'SENT_AT', 'LAST_SAVED_AT', 'NOTES',
      'ROSTER_SNAPSHOT_VERSION', 'ROSTER_SNAPSHOT_AT',
      'FINANCE_NOTE', 'FINANCE_BALANCE',
      'BAPTISM_OFFICIANT', 'MEMBERSHIP_OFFICIANT', 'CHILD_DEDICATION_OFFICIANT',
      'BAPTISM_MEMBERS', 'MEMBERSHIP_MEMBERS', 'CHILD_DEDICATION_CHILDREN',
      'ROSTER_STATUS', 'ARCHIVED',
      'PROGRAM_EDITS', 'LIST_ARRANGEMENT',
      'SERVICE_KIND',
      'ATT_COMB_WORSHIP', 'ATT_COMB_PRAYER', 'ATT_COMB_CHILD',
      'SPECIAL_CONTENT_SOURCE'
    ],
    types: [
      'DATE', 'TEXT', 'INT', 'TEXT', 'TEXT',
      'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT',
      'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT',
      'TEXT', 'TEXT', 'DATE',
      // ⚠️ 以下十二個人數欄一律 TEXT：樣本出現過 '--'、'前:5 / 後:120' 這類非純數字值。
      'TEXT', 'TEXT', 'TEXT', 'TEXT',
      'TEXT', 'TEXT', 'TEXT', 'TEXT',
      'TEXT', 'TEXT', 'TEXT', 'TEXT',
      'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT',
      'TEXT', 'TEXT', 'TEXT', 'TEXT',
      'DATE', 'DATE', 'DATE', 'TEXT',
      'INT', 'DATE',
      'TEXT', 'TEXT',
      'TEXT', 'TEXT', 'TEXT',
      'TEXT', 'TEXT', 'TEXT',
      'TEXT',
      // R-035：已封存（TRUE／FALSE）。⚠️ 封存只是「預設不顯示」，一格資料都不會刪。
      'BOOLEAN',
      // v3：兩欄 JSON 一律 TEXT。
      'TEXT', 'TEXT',
      // 2026-10-30：崇拜類別。
      'TEXT',
      // 2026-11-02：合堂三格（與十二格一樣是文字，可以是「--」）。
      'TEXT', 'TEXT', 'TEXT',
      // 2026-11-04：特別崇拜的家事報告等：空白＝跟上一個主日；OWN＝在內容表另外填這一日（src/SpecialService.gs）。
      'TEXT'
    ],
    textFormatColumns: [
      'ATT_ENG_WORSHIP', 'ATT_CANE_WORSHIP', 'ATT_CANN_WORSHIP', 'ATT_MAN_WORSHIP',
      'ATT_ENG_PRAYER', 'ATT_CANE_PRAYER', 'ATT_CANN_PRAYER', 'ATT_MAN_PRAYER',
      'ATT_ENG_CHILD', 'ATT_CANE_CHILD', 'ATT_CANN_CHILD', 'ATT_MAN_CHILD',
      'ATT_COMB_WORSHIP', 'ATT_COMB_PRAYER', 'ATT_COMB_CHILD',
      // v3：JSON 不可以被試算表轉換（例如「[」開頭的不會，但保險起見一律純文字）。
      'PROGRAM_EDITS', 'LIST_ARRANGEMENT'
    ]
  },

  // 2026-11-03：最後加「內容表主日日期」「內容表連續到」（匯入時寫內容表那一行的主日日期與連續到）：
  //    填寫介面靠它講「由某日起連續」的行是由哪一日、哪一季的內容表帶入的。加在最尾，舊資料位置不變；
  //    純文字（不可以被試算表轉成日期）。
  ANNOUNCEMENTS: {
    headers: ['主日日期', '次序', '內容', '有效', '內容表主日日期', '內容表連續到'],
    keys: ['SERVICE_DATE', 'SEQ_NO', 'TEXT', 'ACTIVE', 'ORIGIN_DATE', 'ORIGIN_UNTIL'],
    types: ['DATE', 'INT', 'TEXT', 'BOOLEAN', 'TEXT', 'TEXT'],
    textFormatColumns: ['ORIGIN_DATE', 'ORIGIN_UNTIL']
  },

  PRAYERS: {
    headers: ['主日日期', '次序', '內容', '有效', '內容表主日日期', '內容表連續到'],
    keys: ['SERVICE_DATE', 'SEQ_NO', 'TEXT', 'ACTIVE', 'ORIGIN_DATE', 'ORIGIN_UNTIL'],
    types: ['DATE', 'INT', 'TEXT', 'BOOLEAN', 'TEXT', 'TEXT'],
    textFormatColumns: ['ORIGIN_DATE', 'ORIGIN_UNTIL']
  },

  FELLOWSHIPS: {
    headers: ['主日日期', '次序', '團契', '日期', '時間', '週會內容', '有效'],
    keys: ['SERVICE_DATE', 'SEQ_NO', 'FELLOWSHIP_NAME', 'MEETING_DATE', 'MEETING_TIME', 'CONTENT', 'ACTIVE'],
    // ⚠️ MEETING_DATE／MEETING_TIME 是文字，不是 DATE：樣本值如 '10/5 星期日'、'4:30pm'。
    types: ['DATE', 'INT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'BOOLEAN'],
    // 第四輪新增：填寫介面允許人手直接輸入 '10/5' 這類單純數字形狀的日期，
    // 沒有這個保護，Google Sheets 會自動把它轉成真正的 Date——強制純文字格式。
    textFormatColumns: ['MEETING_DATE', 'MEETING_TIME']
  },

  FINANCE: {
    // 2026-10-30：最後加「報告標題」「附註」「銀行結餘」（內容表「財政報告」匯入；加在最尾，舊資料位置不變）。
    headers: ['主日日期', '次序', '項目', '特殊海外奉獻', '慈惠', '欄三', '欄四', '欄五', '有效', '報告標題', '附註', '銀行結餘'],
    // ⚠️ prompt9 §1.6 新增 COL3／COL4／COL5：範本用到 FINANCE 清單的
    // LABEL、COL1、COL2、COL3、COL4 五個渲染欄位，其中 COL1／COL2 對應
    // 既有的 COL_SPECIAL_OVERSEAS／COL_HARDSHIP（沿用舊機器鍵，舊資料
    // 不受影響），COL3／COL4 對應這裡新增的 COL3／COL4。COL5 是保留欄，
    // 目前沒有對應的渲染佔位符——見 docs/待確認事項.md 的說明。
    keys: ['SERVICE_DATE', 'SEQ_NO', 'ROW_LABEL', 'COL_SPECIAL_OVERSEAS', 'COL_HARDSHIP', 'COL3', 'COL4', 'COL5', 'ACTIVE',
      'REPORT_TITLE', 'REPORT_NOTE', 'REPORT_BALANCE'],
    types: ['DATE', 'INT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'BOOLEAN', 'TEXT', 'TEXT', 'TEXT'],
    // 第一輪自測修正：金額欄設計上是**文字**，樣本值如 '42,150'、'1,234.50'。
    // 沒有這道防線，Google Sheets 會把 '42,150' 自動轉成數字 42150，
    // 於是每次匯入都覺得「值不同」而重寫一次，永遠不會冪等，週報也會
    // 印出沒有千分位的金額。見 docs/已知bug類型.md 事故二十八。
    textFormatColumns: ['COL_SPECIAL_OVERSEAS', 'COL_HARDSHIP', 'COL3', 'COL4', 'COL5', 'REPORT_TITLE', 'REPORT_NOTE', 'REPORT_BALANCE']
  },

  PERSON_DISPLAY: {
    headers: ['PersonID', '姓名', '尊稱', '顯示覆寫', '生效日', '失效日', '有效', '備註'],
    keys: ['PERSON_ID', 'NAME_TC', 'HONORIFIC', 'DISPLAY_OVERRIDE', 'EFFECTIVE_FROM', 'EFFECTIVE_TO', 'ACTIVE', 'NOTES'],
    types: ['TEXT', 'TEXT', 'TEXT', 'TEXT', 'DATE', 'DATE', 'BOOLEAN', 'TEXT']
  },

  // 第六b輪新增：Ivan 人手貼上的「姓名 → 尊稱」對照表，不是系統資料——
  // 由 seed 零行（initializeAllSheets_() 只建立標題兩行），讀取時要寬鬆
  // （見 src/HonorificSetup.gs 的說明）。
  HONORIFIC_LOOKUP: {
    headers: ['姓名', '尊稱', '出現次數', '備註'],
    keys: ['NAME_TC', 'HONORIFIC', 'OCCURRENCES', 'NOTE'],
    types: ['TEXT', 'TEXT', 'INT', 'TEXT']
  },

  POST_DISPLAY: {
    headers: [
      'PostID', '第 1 頁名稱', '第 1 頁次序', '第 1 頁顯示', '第 1 頁合併組',
      '第 3 頁名稱', '第 3 頁次序', '第 3 頁顯示', '第 3 頁合併組', '有效', '備註'
    ],
    keys: [
      'POST_ID', 'PAGE1_NAME', 'PAGE1_ORDER', 'SHOW_ON_PAGE1', 'PAGE1_MERGE_GROUP',
      'PAGE3_NAME', 'PAGE3_ORDER', 'SHOW_ON_PAGE3', 'PAGE3_MERGE_GROUP', 'ACTIVE', 'NOTES'
    ],
    types: ['TEXT', 'TEXT', 'INT', 'BOOLEAN', 'TEXT', 'TEXT', 'INT', 'BOOLEAN', 'TEXT', 'BOOLEAN', 'TEXT']
  },

  MERGE_GROUPS: {
    headers: ['合併組 ID', '顯示名稱', '連接符', '只在同一人時合併', '有效', '備註'],
    keys: ['GROUP_ID', 'DISPLAY_NAME', 'JOIN_SEPARATOR', 'MERGE_ONLY_IF_SAME_PERSON', 'ACTIVE', 'NOTES'],
    types: ['TEXT', 'TEXT', 'TEXT', 'BOOLEAN', 'BOOLEAN', 'TEXT']
  },

  PROGRAM_TEMPLATES: {
    headers: ['範本 ID', '次序', '程序項目', '內容來源', '內容值', '立坐', '整行', '出現條件', '有效', '備註'],
    keys: ['TEMPLATE_ID', 'SEQ_NO', 'ITEM_NAME', 'CONTENT_SOURCE', 'CONTENT_VALUE', 'POSTURE', 'FULL_WIDTH', 'CONDITION', 'ACTIVE', 'NOTES'],
    types: ['TEXT', 'INT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'BOOLEAN', 'TEXT', 'BOOLEAN', 'TEXT']
  },

  RECIPIENTS: {
    headers: ['收件人 ID', '姓名', '電郵', '組別', '有效', '生效日', '失效日', '備註'],
    keys: ['RECIPIENT_ID', 'NAME', 'EMAIL', 'GROUP_NAME', 'ACTIVE', 'EFFECTIVE_FROM', 'EFFECTIVE_TO', 'NOTES'],
    types: ['TEXT', 'TEXT', 'TEXT', 'TEXT', 'BOOLEAN', 'DATE', 'DATE', 'TEXT']
  },

  EMAIL_TEMPLATES: {
    headers: ['範本 ID', '主旨', '內文', '有效', '備註'],
    keys: ['TEMPLATE_ID', 'SUBJECT', 'BODY', 'ACTIVE', 'NOTES'],
    types: ['TEXT', 'TEXT', 'TEXT', 'BOOLEAN', 'TEXT']
  },

  DIAGNOSTICS: {
    headers: ['報告名稱', '行號', '內容', '產生時間'],
    keys: ['REPORT_NAME', 'ROW_NO', 'CONTENT', 'GENERATED_AT'],
    types: ['TEXT', 'INT', 'TEXT', 'DATE']
  },

  AUDIT_LOG: {
    headers: ['時間', '執行者', '動作', '工作表', '資料鍵', '欄位', '舊值', '新值', '備註'],
    keys: ['TIMESTAMP', 'ACTOR', 'ACTION', 'SHEET_NAME', 'ROW_KEY', 'FIELD', 'OLD_VALUE', 'NEW_VALUE', 'NOTES'],
    types: ['DATE', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT']
  },

  // ⚠️ `BODY_PREVIEW` 是自測機那一輪補的：`DRY_RUN=TRUE` 之下如果只記
  // 收件人而不記內容，就沒有辦法在不真寄的情況下檢查電郵格式——那正是
  // 試行模式最主要的用途。內文取前 `SEND_LOG_BODY_PREVIEW_CHARS` 個字元。
  // ⚠️ 新欄位一律加在**最後**（`ensureSheet_()` 只重寫第 1、2 行，
  // 插在中間會令既有資料整排錯位）。
  // ⚠️ 第四輪加最尾那一欄 BATCH_ID：同一次寄出寫入的每一行共用一個編號。
  //    沒有它的話，不變量 I04 唯有用**時間視窗**（90 秒）去圈「一批」——
  //    而連續兩次寄出（亂行機幾秒就一步）會被併成一批，行數變成兩倍，
  //    I04 報一個假的「預覽講的與實際做的不同」。見 docs/已知bug類型.md
  //    事故三十九。
  SEND_LOG: {
    headers: ['時間', '主日日期', '收件人', '主旨', '狀態', '是否試行', '職事表版本', '錯誤', '內文摘要', '批次編號'],
    keys: ['TIMESTAMP', 'SERVICE_DATE', 'RECIPIENT_EMAIL', 'SUBJECT', 'STATUS', 'DRY_RUN', 'ROSTER_VERSION_USED', 'ERROR', 'BODY_PREVIEW', 'BATCH_ID'],
    types: ['DATE', 'DATE', 'TEXT', 'TEXT', 'TEXT', 'BOOLEAN', 'TEXT', 'TEXT', 'TEXT', 'TEXT'],
    textFormatColumns: ['BATCH_ID']
  },

  // 第四b輪新增：把例外「看得見、留得低」——伺服器／前端／選單三種來源
  // 的錯誤統一寫進這裡，見 src/ErrorLog.gs。DETAIL 一律不可以存電郵或
  // 完整個人資料，只存堆疊頭幾行與程式碼自己組的參數摘要（見
  // docs/已知bug類型.md 事故七）。
  ERROR_LOG: {
    headers: ['時間', '使用者', '來源', '函式', '錯誤代碼', '錯誤訊息', '詳情'],
    keys: ['TIMESTAMP', 'ACTOR', 'SOURCE', 'FUNCTION_NAME', 'ERROR_CODE', 'MESSAGE', 'DETAIL'],
    types: ['DATE', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT']
  },

  // 第六輪新增：幹事在週報直接改事奉名單時的人手覆寫記錄。
  //
  // ⚠️ `OVERRIDE_NAME` 是**顯示用的姓名文字**，不是 PersonID——幹事可能
  // 填一個職事表根本沒有的人（例如臨時幫忙的訪客）。
  // ⚠️ `ROSTER_VALUE_AT_OVERRIDE` 是**覆寫當時**職事表那一格的值，衝突
  // 判斷完全靠它（見 src/RosterDiff.gs 的說明）。
  // ⚠️ **不刪行**：取消覆寫是把 `ACTIVE` 改成 FALSE。
  DUTY_OVERRIDE: {
    headers: [
      '主日日期', '崗位', '位次', '覆寫姓名', '覆寫時的職事表值',
      '覆寫時的職事表版本', '覆寫時間', '覆寫者', '原因', '有效', '備註'
    ],
    keys: [
      'SERVICE_DATE', 'POST_ID', 'SLOT_INDEX', 'OVERRIDE_NAME', 'ROSTER_VALUE_AT_OVERRIDE',
      'ROSTER_VERSION_AT_OVERRIDE', 'OVERRIDE_AT', 'OVERRIDE_BY', 'REASON', 'ACTIVE', 'NOTES'
    ],
    types: [
      'DATE', 'TEXT', 'INT', 'TEXT', 'TEXT',
      'INT', 'DATE', 'TEXT', 'TEXT', 'BOOLEAN', 'TEXT'
    ]
  },

  // R-043／R-045：第三種欄位模式的覆寫紀錄。**與 DUTY_OVERRIDE 同構**——
  // 同樣不刪行（取消覆寫是把 ACTIVE 改 FALSE）、同樣記下覆寫當時來源的值
  // （衝突判斷完全靠 SOURCE_VALUE_AT_OVERRIDE）。
  //
  // ⚠️ 與 DUTY_OVERRIDE 的分別只有一個：這裏的鍵是「主日＋欄位鍵」，
  // 那邊是「主日＋崗位＋位次」。崗位是「這一格係邊個」，欄位是「這一格
  // 係咩內容」——兩者不可以合併成一張表，否則 POST_ID 與 FIELD_KEY 會
  // 撞在同一欄，而兩者的取值來源完全不同。
  FIELD_OVERRIDE: {
    headers: [
      '主日日期', '欄位鍵', '覆寫值', '覆寫時的內容表值',
      '覆寫時間', '覆寫者', '原因', '有效', '備註'
    ],
    keys: [
      'SERVICE_DATE', 'FIELD_KEY', 'OVERRIDE_VALUE', 'SOURCE_VALUE_AT_OVERRIDE',
      'OVERRIDE_AT', 'OVERRIDE_BY', 'REASON', 'ACTIVE', 'NOTES'
    ],
    types: [
      'DATE', 'TEXT', 'TEXT', 'TEXT',
      'DATE', 'TEXT', 'TEXT', 'BOOLEAN', 'TEXT'
    ]
  },

  // 第六輪新增：已經寄過衝突提醒的「指紋」記錄，用來防止同一個衝突
  // 每星期重複轟炸收件人。指紋變了（職事表又改過）才會再寄一次。
  CONFLICT_NOTICE_LOG: {
    headers: ['時間', '主日日期', '崗位', '位次', '指紋', '職事表現值', '備註'],
    keys: ['TIMESTAMP', 'SERVICE_DATE', 'POST_ID', 'SLOT_INDEX', 'FINGERPRINT', 'ROSTER_VALUE', 'NOTES'],
    types: ['DATE', 'DATE', 'TEXT', 'INT', 'TEXT', 'TEXT', 'TEXT']
  },

  // 第八輪新增：本週團契聚會的「常設時間表」。由它自動產生整季的
  // `Fellowships` 資料列，幹事只需要改例外。
  FELLOWSHIP_DEFAULTS: {
    headers: ['團契名稱', '出現規則', '星期文字', '日期偏移', '時間', '預設週會內容', '排序', '有效'],
    keys: ['FELLOWSHIP_NAME', 'RECURRENCE', 'DAY_LABEL', 'DAY_OFFSET', 'TIME_TEXT', 'DEFAULT_CONTENT', 'SORT_ORDER', 'ACTIVE'],
    types: ['TEXT', 'TEXT', 'TEXT', 'INT', 'TEXT', 'TEXT', 'INT', 'BOOLEAN'],
    // TIME_TEXT 是 `4:30pm`／`10:00AM` 這種寫法，一定要強制純文字，
    // 否則 Sheets 會把它轉成時間值，再讀出來就變成一個 Date。
    textFormatColumns: ['TIME_TEXT']
  },

  // 第八輪新增：季度填寫表與 BulletinWeeks 之間做**三方比對**用的快照。
  //
  // ⚠️ 這張表就是「不可以用兩方比較判斷衝突」那條規則的實體。格子表現值
  // 與 BulletinWeeks 現值不同是**正常的**（其中一邊改過），一定要有
  // 「上次同步時兩邊都是什麼」這個第三方基準，才分得出「只有一邊改過」
  // 與「兩邊都改過」。跟 `DutyOverride.ROSTER_VALUE_AT_OVERRIDE` 是同一
  // 個道理，見 src/RosterDiff.gs 與 src/FillSync.gs 的說明。
  FILL_SNAPSHOT: {
    headers: ['季度', '主日日期', '欄位', '值', '快照時間'],
    keys: ['QUARTER_ID', 'SERVICE_DATE', 'FIELD_KEY', 'VALUE', 'SNAPSHOT_AT'],
    types: ['TEXT', 'DATE', 'TEXT', 'TEXT', 'DATE'],
    // VALUE 存的是使用者填的原文（可能是 `--`、`前:5 / 後:120`、
    // `2027-11-07` 這種會被 Sheets 誤判的字串），一律強制純文字。
    textFormatColumns: ['VALUE']
  },

  // 第八輪新增：季度資料的版本備份，可以還原。
  //
  // ⚠️ `PAYLOAD_JSON` 單格上限 50000 字元，超過就分拆成多行
  // （`BACKUP_ID` 相同、`PART_NO` 遞增），還原時按 `PART_NO` 串回來。
  // Google Sheets 單格硬上限是 50000 字元，超過會**靜靜截斷**，
  // 那樣備份就變成一份還原不到的假記錄——比沒有備份更危險。
  FILL_BACKUP: {
    headers: ['備份編號', '分段', '季度', '建立時間', '建立者', '觸發原因', '內容', '行數'],
    keys: ['BACKUP_ID', 'PART_NO', 'QUARTER_ID', 'CREATED_AT', 'CREATED_BY', 'REASON', 'PAYLOAD_JSON', 'ROW_COUNT'],
    types: ['TEXT', 'INT', 'TEXT', 'DATE', 'TEXT', 'TEXT', 'TEXT', 'INT'],
    textFormatColumns: ['PAYLOAD_JSON']
  },

  // R-013：每季一個「內容表」（獨立試算表，放 Shared Drive）的登記表。
  // ⚠️ 這張表只記**指向哪一個檔案**，內容本身住在那個檔案裡面，不在這裡。
  CONTENT_SHEETS: {
    headers: ['季度', '檔案 ID', '連結', '建立時間', '最後匯入時間', '邀請寄出時間', '有效'],
    keys: ['QUARTER_ID', 'FILE_ID', 'FILE_URL', 'CREATED_AT', 'LAST_IMPORTED_AT', 'INVITE_SENT_AT', 'ACTIVE'],
    types: ['TEXT', 'TEXT', 'TEXT', 'DATE', 'DATE', 'DATE', 'BOOLEAN']
  },

  // R-009：每次發佈記一行。同一個主日再發佈，`VERSION_NO` 加一。
  // ⚠️ 第二輪自測新增最後兩欄 MASTER_FILE_ID／IS_SELFTEST（一律加在**最尾**，
  //    ensureSheet_() 只會重寫第 1、2 行）。沒有這兩欄的話，發佈記錄講不出
  //    「這一次覆寫了哪一個檔案」，於是不變量 I06 唯有假設「最新一行 ＝ 正式
  //    master」——自測機發佈完沙盒 master 之後，那個假設即刻不成立，I06 由此
  //    永遠失敗，並把 S13 之後每一個情境一齊染紅。見 docs/已知bug類型.md
  //    事故三十一。
  //
  // ⚠️ 第三輪再加 CONTENT_BYTES／CONTENT_MD5：發佈當時的指紋**直接記在
  //    這一行上**，不再依賴一份共用的 Script Property。共用那一份會被
  //    下一次發佈（包括沙盒發佈）蓋走，於是 I06 拿到一份不屬於這一行的
  //    指紋，報出一個假的「內容對不上」。見事故三十三。
  PUBLISH_LOG: {
    headers: [
      '主日日期', '版本', '發佈時間', '發佈人', '存檔檔案 ID',
      '是否有寄出', '收件組別', '未填欄位數', '是否強制發佈', '強制原因',
      'master 檔案 ID', '是否自測', '內容位元組數', '內容 MD5'
    ],
    keys: [
      'SERVICE_DATE', 'VERSION_NO', 'PUBLISHED_AT', 'PUBLISHED_BY', 'ARCHIVE_FILE_ID',
      'SENT', 'SENT_GROUPS', 'MISSING_COUNT', 'FORCED', 'FORCED_REASON',
      'MASTER_FILE_ID', 'IS_SELFTEST', 'CONTENT_BYTES', 'CONTENT_MD5'
    ],
    types: [
      'DATE', 'INT', 'DATE', 'TEXT', 'TEXT',
      'BOOLEAN', 'TEXT', 'INT', 'BOOLEAN', 'TEXT',
      'TEXT', 'BOOLEAN', 'INT', 'TEXT'
    ]
  },

  // ---- 自測機（R-027）以下四張 ----

  // I03 的登記表：**每一個會在畫面顯示的數字都要在這裡登記一行**，寫明
  // 它來自哪一支函式、對應哪一張工作表的什麼條件。`runInvariantI03_()`
  // 會逐行按登記**用另一條路徑**重新數一次，對不上就紅。
  //
  // ⚠️ 這張表是「宣告」，真正兩條計算路徑寫在 `numberRegistryProbes_()`
  // （src/Invariants.gs）。兩邊的 `REGISTRY_ID` 必須一一對應——登記了
  // 但沒有實作、或者實作了但沒有登記，I03 都會報紅。
  NUMBER_REGISTRY: {
    headers: ['登記編號', '顯示位置', '產生數字的函式', '對應工作表', '重新數的條件', '有效', '備註'],
    keys: ['REGISTRY_ID', 'DISPLAY_LOCATION', 'SOURCE_FUNCTION', 'SHEET_NAME', 'RECOUNT_RULE', 'ACTIVE', 'NOTES'],
    types: ['TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'BOOLEAN', 'TEXT']
  },

  // 自測機的續跑狀態。Apps Script 有執行時間上限，所以每個情境跑完就
  // 記一行，〔繼續跑自測〕由上次停低處接住。
  SELF_TEST_STATE: {
    headers: ['執行編號', '情境編號', '狀態', '開始時間', '結束時間', '訊息'],
    keys: ['RUN_ID', 'SCENARIO_ID', 'STATUS', 'STARTED_AT', 'FINISHED_AT', 'MESSAGE'],
    types: ['TEXT', 'TEXT', 'TEXT', 'DATE', 'DATE', 'TEXT']
  },

  // 自測機的報告。**每一條紅色都要拿得出實際的值**，所以預期／實際／
  // 證據三欄分開存，不是塞成一句話。
  SELF_TEST_REPORT: {
    headers: ['執行編號', '情境編號', '情境名稱', '結果', '預期', '實際', '證據', '耗時（毫秒）', '時間'],
    keys: ['RUN_ID', 'SCENARIO_ID', 'SCENARIO_NAME', 'RESULT', 'EXPECTED', 'ACTUAL', 'EVIDENCE', 'ELAPSED_MS', 'TIMESTAMP'],
    types: ['TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'INT', 'DATE']
  },

  // 亂行機每一步一行。**最重要的一欄是 `PATH_SO_FAR`**——「走到這裏的
  // 完整步驟」，沒有它紅了也重現不到。
  MONKEY_LOG: {
    headers: ['執行編號', '亂數種子', '第幾步', '可選動作', '選了甚麼', '結果', '不變量狀態', '走到這裏的完整步驟', '時間'],
    keys: ['RUN_ID', 'SEED', 'STEP_NO', 'AVAILABLE_ACTIONS', 'CHOSEN_ACTION', 'RESULT', 'INVARIANT_STATUS', 'PATH_SO_FAR', 'TIMESTAMP'],
    types: ['TEXT', 'TEXT', 'INT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'DATE']
  },

  // ⚠️ 亂行機的續跑狀態。沒有這一張表，〔繼續亂行〕只會開新一輪：
  //    新的 RUN_ID、新的種子、STEP_NO 由 1 數起，目標步數永遠跑不滿。
  //    見 docs/已知bug類型.md 事故三十四。
  //
  // ⚠️ `RNG_STATE` 是**續跑的關鍵**：亂數產生器走到哪一步的內部狀態。
  //    只存種子不夠——由種子重新開始，等於重播頭 N 步，不是接住走。
  MONKEY_STATE: {
    headers: ['執行編號', '亂數種子', '目標步數', '已走步數', '亂數狀態', '狀態',
      '開始時間', '更新時間', '備註', '走過的路'],
    keys: ['RUN_ID', 'SEED', 'TARGET_STEPS', 'STEPS_DONE', 'RNG_STATE', 'STATUS',
      'STARTED_AT', 'UPDATED_AT', 'NOTES', 'PATH_SO_FAR'],
    types: ['TEXT', 'TEXT', 'INT', 'INT', 'TEXT', 'TEXT', 'DATE', 'DATE', 'TEXT', 'TEXT'],
    // 種子與亂數狀態是 32 位元整數，會超出試算表的顯示精度而被改寫成
    // 科學記數法——一律當文字存，見 docs/已知bug類型.md 事故二十八。
    // ⚠️ PATH_SO_FAR 用「步數:動作」的精簡格式（`1:CREATE_WEEKS,2:EDIT_FIELDS`），
    //    帶冒號與數字，不設純文字格式的話會被試算表當成時間（事故二十八）。
    textFormatColumns: ['SEED', 'RNG_STATE', 'PATH_SO_FAR']
  },

  // 第二批階段 2：每個主日的版本記錄，可以還原（見 src/WeekSnapshots.gs）。
  //
  // 內容：該主日 `BulletinWeeks` 那一行（全部欄位）、生效中的 `DutyOverride`
  // 與 `FieldOverride`；四張清單（家事報告、代禱、團契、財政）只在 `SUMMARY`
  // 記條數，不存內容——它們以內容表為準。
  //
  // ⚠️ `PAYLOAD_JSON` 單格上限 50000 字元，超過就分拆成多行（`SNAPSHOT_ID`
  // 相同、`PART_NO` 遞增），做法與 `FillBackup` 完全相同、共用同一組分拆／
  // 串回函式。每一個分段都重複寫 `SUMMARY` 等欄位，讀取時以第一個分段為準。
  //
  // ⚠️ 不刪行：舊版本一直保留，列表只顯示最新的幾個（Config
  // `SNAPSHOT_LIST_LIMIT`）。`ACTIVE` 預留給日後「隱藏某個版本」，目前一律 TRUE。
  WEEK_SNAPSHOTS: {
    headers: [
      '版本編號', '分段', '主日日期', '季度', '建立時間', '建立者', '原因', '摘要',
      '內容', 'Word 檔案 ID', '有效'
    ],
    keys: [
      'SNAPSHOT_ID', 'PART_NO', 'SERVICE_DATE', 'QUARTER_ID', 'CREATED_AT', 'CREATED_BY', 'REASON', 'SUMMARY',
      'PAYLOAD_JSON', 'DOC_FILE_ID', 'ACTIVE'
    ],
    types: [
      'TEXT', 'INT', 'DATE', 'TEXT', 'DATE', 'TEXT', 'TEXT', 'TEXT',
      'TEXT', 'TEXT', 'BOOLEAN'
    ],
    textFormatColumns: ['SNAPSHOT_ID', 'PAYLOAD_JSON']
  },

  // 第二批階段 3：講員表格（Google Form）每一份答案一行（見 src/SpeakerForm.gs）。
  //
  // ⚠️ 同一個主日有多份答案時，以最新一份為準；舊的不停用，只是不再採用
  // （`ACTIVE` 留給幹事日後手動停用某一份明顯填錯的答案，系統自己不會改它）。
  // ⚠️ `SCRIPTURE_REF`（例如「3:16」）、`SERMON_TITLE`、`NOTES` 是使用者填的原文，
  // 一律強制純文字，免得被試算表轉成時間或日期。
  SPEAKER_FORM_SUBMISSIONS: {
    headers: [
      '提交時間', '主日日期', '答題者電郵', '講員', '讀經經文', '證道講題', '備註',
      '處理結果', '處理說明', '有效'
    ],
    keys: [
      'TIMESTAMP', 'SERVICE_DATE', 'RESPONDENT_EMAIL', 'SPEAKER_NAME', 'SCRIPTURE_REF', 'SERMON_TITLE', 'NOTES',
      'RESULT', 'DETAIL', 'ACTIVE'
    ],
    types: [
      'DATE', 'DATE', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT',
      'TEXT', 'TEXT', 'BOOLEAN'
    ],
    textFormatColumns: ['SPEAKER_NAME', 'SCRIPTURE_REF', 'SERMON_TITLE', 'NOTES', 'DETAIL']
  },

  // AI 助手第一階段：每一批指令一行總結（`LINE_NO` 是 0），之後每行指令各一行（見 src/ChatLog.gs）。
  // ⚠️ 不刪行：「同一批不可以執行兩次」與「還原批次」都以這張表為準。
  // ⚠️ 確認碼不寫入這張表。
  CHAT_COMMAND_LOG: {
    headers: [
      '批次', '原批次編號', '主日日期', '行號', '動作', '欄位', '原本', '內容', '原文',
      '狀態', '系統回覆', '改動記錄', '提交人', '操作者', '檔案 ID', '檔案名稱', '內容摘要', '時間'
    ],
    keys: [
      'BATCH_ID', 'SOURCE_BATCH_ID', 'SERVICE_DATE', 'LINE_NO', 'ACTION', 'FIELD', 'WAS_VALUE', 'CONTENT', 'SOURCE_TEXT',
      'STATUS', 'REPLY', 'CHANGES_JSON', 'SUBMITTED_BY', 'OPERATOR', 'FILE_ID', 'FILE_NAME', 'CONTENT_HASH', 'UPDATED_AT'
    ],
    types: [
      'TEXT', 'TEXT', 'TEXT', 'INT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT',
      'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT', 'TEXT'
    ],
    textFormatColumns: [
      'BATCH_ID', 'SOURCE_BATCH_ID', 'SERVICE_DATE', 'ACTION', 'FIELD', 'WAS_VALUE', 'CONTENT', 'SOURCE_TEXT',
      'STATUS', 'REPLY', 'CHANGES_JSON', 'SUBMITTED_BY', 'OPERATOR', 'FILE_ID', 'FILE_NAME', 'CONTENT_HASH', 'UPDATED_AT'
    ]
  }

});

/** SHEETS 的反查表：工作表名稱 → SHEETS／COLUMNS 用的 key。 */
var SHEET_ID_BY_NAME = Object.freeze(
  Object.keys(SHEETS).reduce(function (acc, id) {
    acc[SHEETS[id]] = id;
    return acc;
  }, {})
);

// =====================================================================
// CONFIG_KEYS：Config 工作表 KEY 欄允許使用的鍵名
// =====================================================================

var CONFIG_KEYS = Object.freeze({
  ROSTER_SPREADSHEET_ID: 'ROSTER_SPREADSHEET_ID',
  ROSTER_SHEET_ASSIGNMENTS: 'ROSTER_SHEET_ASSIGNMENTS',
  ROSTER_SHEET_VERSIONS: 'ROSTER_SHEET_VERSIONS',
  ROSTER_SHEET_QUARTERS: 'ROSTER_SHEET_QUARTERS',
  ROSTER_SHEET_SERVICE_DATES: 'ROSTER_SHEET_SERVICE_DATES',
  // ⚠️ 2026-10-27 拿走 ROSTER_SHEET_SPECIAL_SUNDAYS：週報不再讀職事表的 SpecialSundays（職事表第七十五輪起
  //    特別主日拿走）。Config 工作表上舊的那一行不會被刪，可以不理。
  ROSTER_SHEET_NAME_MAPPING: 'ROSTER_SHEET_NAME_MAPPING',
  ROSTER_SHEET_POSTS: 'ROSTER_SHEET_POSTS',
  ROSTER_TEST_DATE: 'ROSTER_TEST_DATE',
  SYS_TIMEZONE: 'SYS_TIMEZONE',
  DRY_RUN: 'DRY_RUN',
  SEND_WEEKDAY: 'SEND_WEEKDAY',
  SEND_HOUR: 'SEND_HOUR',
  BULLETIN_OUTPUT_FOLDER_ID: 'BULLETIN_OUTPUT_FOLDER_ID',
  OUTPUT_GROUP_BY_QUARTER: 'OUTPUT_GROUP_BY_QUARTER',
  MAX_PAGES: 'MAX_PAGES',
  RECITATION_JAN_APR: 'RECITATION_JAN_APR',
  RECITATION_MAY_AUG: 'RECITATION_MAY_AUG',
  RECITATION_SEP_DEC: 'RECITATION_SEP_DEC',
  PRAYER_MEETING_WEEKS: 'PRAYER_MEETING_WEEKS',
  COMMUNION_WEEKS: 'COMMUNION_WEEKS',
  SHOW_WEEKLY_BIBLE_READING: 'SHOW_WEEKLY_BIBLE_READING',
  DATE_FORMAT_COVER: 'DATE_FORMAT_COVER',
  DATE_FORMAT_INLINE: 'DATE_FORMAT_INLINE',
  HONORIFIC_ON_PAGE1: 'HONORIFIC_ON_PAGE1',
  HONORIFIC_ON_PAGE3: 'HONORIFIC_ON_PAGE3',
  PERSON_NAME_SPLIT_CHARS: 'PERSON_NAME_SPLIT_CHARS',
  PRELUDE_DEFAULT: 'PRELUDE_DEFAULT',
  CANTONESE_SUBCOLUMN_LABEL: 'CANTONESE_SUBCOLUMN_LABEL',
  DIAGNOSTICS_MAX_ROWS: 'DIAGNOSTICS_MAX_ROWS',
  // ---- 第三輪新增：週報資料模型組裝用的規則設定 ----
  // 每一個都是「本來很容易寫死在程式碼裡的規則」，一律經 Config 才可以
  // 由 Ivan 自行調整而不用改程式（見 prompt3.md「不要做的事」）。
  TEMPLATE_KEYWORDS_BAPTISM: 'TEMPLATE_KEYWORDS_BAPTISM',
  TEMPLATE_KEYWORDS_ANNIVERSARY: 'TEMPLATE_KEYWORDS_ANNIVERSARY',
  TEMPLATE_DEFAULT: 'TEMPLATE_DEFAULT',
  RECITATION_MONTH_GROUPS: 'RECITATION_MONTH_GROUPS',
  CALL_TO_WORSHIP_FORMAT: 'CALL_TO_WORSHIP_FORMAT',
  DEFAULT_PAGE_TITLE: 'DEFAULT_PAGE_TITLE',
  DEFAULT_ATTENDANCE_HEADING: 'DEFAULT_ATTENDANCE_HEADING',
  DEFAULT_NEXT_WEEK_HEADING: 'DEFAULT_NEXT_WEEK_HEADING',
  DEFAULT_PRAYER_BLOCK_HEADING: 'DEFAULT_PRAYER_BLOCK_HEADING',
  // ---- 第四輪新增：填寫介面（Web App）的開關、權限與代禱標題建議清單 ----
  WEBAPP_ENABLED: 'WEBAPP_ENABLED',
  WEBAPP_ALLOWED_EMAILS: 'WEBAPP_ALLOWED_EMAILS',
  WEBAPP_URL: 'WEBAPP_URL',
  PRAYER_BLOCK_HEADING_OPTIONS: 'PRAYER_BLOCK_HEADING_OPTIONS',
  // ---- 第五輪新增：電郵與自動寄送 ----
  CHURCH_NAME: 'CHURCH_NAME',
  // 2026-11-03（多堂會：同一份程式碼、多個部署）：這一個部署屬於哪一個堂會（例如「粵語堂」）。
  CONGREGATION_NAME: 'CONGREGATION_NAME',
  SEND_MINUTE: 'SEND_MINUTE',
  SEND_GROUPS: 'SEND_GROUPS',
  SEND_INCLUDE_MISSING_LIST: 'SEND_INCLUDE_MISSING_LIST',
  SEND_BLOCK_IF_SCHEMA_OUTDATED: 'SEND_BLOCK_IF_SCHEMA_OUTDATED',
  EMAIL_TEMPLATE_ID: 'EMAIL_TEMPLATE_ID',
  // ---- 第六輪新增：週報與職事表的分歧處理 ----
  CONFLICT_NOTICE_GROUPS: 'CONFLICT_NOTICE_GROUPS',
  CONFLICT_NOTICE_EMAIL_ENABLED: 'CONFLICT_NOTICE_EMAIL_ENABLED',
  CONTENT_SHEET_INVITE_EMAIL_ENABLED: 'CONTENT_SHEET_INVITE_EMAIL_ENABLED',
  RECIPIENT_GROUP_TITLES: 'RECIPIENT_GROUP_TITLES',
  // ---- 第七輪新增：Word（OOXML）範本渲染 ----
  TEMPLATE_FILE_ID_NORMAL: 'TEMPLATE_FILE_ID_NORMAL',
  TEMPLATE_FILE_ID_COMBINED_BAPTISM: 'TEMPLATE_FILE_ID_COMBINED_BAPTISM',
  TEMPLATE_FILE_ID_ANNIVERSARY: 'TEMPLATE_FILE_ID_ANNIVERSARY',
  TEMPLATE_MISSING_VALUE_MODE: 'TEMPLATE_MISSING_VALUE_MODE',
  OUTPUT_FILE_NAME_PATTERN: 'OUTPUT_FILE_NAME_PATTERN',
  RENDER_BLOCK_IF_MISSING_FIELDS: 'RENDER_BLOCK_IF_MISSING_FIELDS',
  // ---- 第八輪新增：季度集中填寫表、雙向同步、版本備份、填寫邀請 ----
  FILL_BACKUP_KEEP: 'FILL_BACKUP_KEEP',
  FILL_INVITE_GROUPS: 'FILL_INVITE_GROUPS',
  FILL_CONFLICT_GROUPS: 'FILL_CONFLICT_GROUPS',
  FILL_RESPONSIBILITY_NOTE: 'FILL_RESPONSIBILITY_NOTE',
  FELLOWSHIP_DATE_PATTERN: 'FELLOWSHIP_DATE_PATTERN',
  PROTECTION_EDITOR_EMAILS: 'PROTECTION_EDITOR_EMAILS',
  FILL_RECONCILE_HOURS: 'FILL_RECONCILE_HOURS',
  FILL_AUTO_CREATE_NEXT_QUARTER: 'FILL_AUTO_CREATE_NEXT_QUARTER',
  // ---- prompt9 新增：編號事奉佔位符上限 ----
  DUTY_PLACEHOLDER_MAX: 'DUTY_PLACEHOLDER_MAX',
  // ---- 2026-10-27（職事表第八十二輪說明）：讀職事表的規則 ----
  ROSTER_NOT_A_PERSON_TEXTS: 'ROSTER_NOT_A_PERSON_TEXTS',
  ROSTER_NOT_APPLICABLE_RULE_FLAGS: 'ROSTER_NOT_APPLICABLE_RULE_FLAGS',
  DUTY_PRINT_EMPTY_ROWS: 'DUTY_PRINT_EMPTY_ROWS',
  // ---- prompt9 §1.6 補漏：FINANCE_TITLE 的組字樣式 ----
  FINANCE_TITLE_PATTERN: 'FINANCE_TITLE_PATTERN',
  // ---- 財政表首欄期別標籤（與 FINANCE_TITLE 用同一個月份來源）----
  FINANCE_PERIOD_LABEL_PATTERN: 'FINANCE_PERIOD_LABEL_PATTERN',
  // ---- 完成度自我檢測季度推算補漏：手動指定「本季」 ----
  WORKING_QUARTER_ID: 'WORKING_QUARTER_ID',
  // ---- 完成度自我檢測報告行數上限補漏：結論優先於明細 ----
  SELFCHECK_MAX_ROWS: 'SELFCHECK_MAX_ROWS',
  SELFCHECK_MISSING_DETAIL_ROWS: 'SELFCHECK_MISSING_DETAIL_ROWS',
  // ---- R-010／R-013／R-014／R-015：每季一個獨立的「內容表」試算表 ----
  CONTENT_SHEET_FOLDER_ID: 'CONTENT_SHEET_FOLDER_ID',
  CONTENT_SHEET_NAME_PATTERN: 'CONTENT_SHEET_NAME_PATTERN',
  CONTENT_SHEET_DOMAIN: 'CONTENT_SHEET_DOMAIN',
  CONTENT_SHEET_INVITE_GROUPS: 'CONTENT_SHEET_INVITE_GROUPS',
  CONTENT_SHEET_INVITE_LEAD_DAYS: 'CONTENT_SHEET_INVITE_LEAD_DAYS',
  CONTENT_SHEET_OWNERS: 'CONTENT_SHEET_OWNERS',
  CONTENT_SHEET_DEADLINE_NOTE: 'CONTENT_SHEET_DEADLINE_NOTE',
  CONTENT_SHEET_SEED_SAMPLE: 'CONTENT_SHEET_SEED_SAMPLE',
  // prompt 第 2 部分要求 `_說明` 分頁印「幹事聯絡方法（取自 Config，不要
  // 寫死）」，但第 4 部分嗰張新鍵表冇列到——所以另外加呢一個。
  // 見 docs/待確認事項.md J-2。
  CONTENT_SHEET_ADMIN_CONTACT: 'CONTENT_SHEET_ADMIN_CONTACT',
  // ---- R-001 至 R-009：發佈及匯出 ----
  PUBLISHED_PDF_FILE_ID: 'PUBLISHED_PDF_FILE_ID',
  PUBLISHED_PDF_FOLDER_ID: 'PUBLISHED_PDF_FOLDER_ID',
  PUBLISHED_PDF_NAME: 'PUBLISHED_PDF_NAME',
  PUBLISHED_ARCHIVE_FOLDER_ID: 'PUBLISHED_ARCHIVE_FOLDER_ID',
  PUBLISH_SEND_GROUPS: 'PUBLISH_SEND_GROUPS',
  PUBLISH_ATTACH_PDF: 'PUBLISH_ATTACH_PDF',
  PUBLISH_MAX_PDF_MB: 'PUBLISH_MAX_PDF_MB',
  // ---- 發佈修正那一輪新增 ----
  PUBLISH_DEDUP_SEC: 'PUBLISH_DEDUP_SEC',
  // ---- D11：只寄出的防重複時窗（與發佈的 PUBLISH_DEDUP_SEC 分開）----
  SEND_ONLY_DEDUP_SEC: 'SEND_ONLY_DEDUP_SEC',
  WEBAPP_CALL_TIMEOUT_SEC: 'WEBAPP_CALL_TIMEOUT_SEC',
  // ---- 使用者測試模式的保險 ----
  TEST_MODE_BANNER: 'TEST_MODE_BANNER',
  // ---- 自測機（R-027）----
  SELFTEST_QUARTER_ID: 'SELFTEST_QUARTER_ID',
  SELFTEST_ROSTER_QUARTER_ID: 'SELFTEST_ROSTER_QUARTER_ID',
  SELFTEST_MASTER_PDF_FILE_ID: 'SELFTEST_MASTER_PDF_FILE_ID',
  SELFTEST_TIME_BUDGET_SEC: 'SELFTEST_TIME_BUDGET_SEC',
  MONKEY_NO_PROGRESS_LIMIT: 'MONKEY_NO_PROGRESS_LIMIT',
  // R-036
  SEND_WHEN_ROSTER_MISSING: 'SEND_WHEN_ROSTER_MISSING',
  BULLETIN_ROSTER_PENDING_NOTE: 'BULLETIN_ROSTER_PENDING_NOTE',
  // R-030
  DST_AUTO_INSERT: 'DST_AUTO_INSERT',
  DST_ANNOUNCEMENT_SEQ: 'DST_ANNOUNCEMENT_SEQ',
  DST_START_ANNOUNCEMENT: 'DST_START_ANNOUNCEMENT',
  DST_END_ANNOUNCEMENT: 'DST_END_ANNOUNCEMENT',
  // R-033：草稿預覽網頁
  PREVIEW_ENABLED: 'PREVIEW_ENABLED',
  PREVIEW_REQUIRE_ALLOWLIST: 'PREVIEW_REQUIRE_ALLOWLIST',
  PREVIEW_NOTICE: 'PREVIEW_NOTICE',
  PREVIEW_SEND_GROUPS: 'PREVIEW_SEND_GROUPS',
  PREVIEW_WEBAPP_URL: 'PREVIEW_WEBAPP_URL',
  // R-032：內容過多的提示
  BULLETIN_CONTENT_WARN_CHARS: 'BULLETIN_CONTENT_WARN_CHARS',
  DUPLICATE_PARAGRAPH_MIN_CHARS: 'DUPLICATE_PARAGRAPH_MIN_CHARS',
  // R-035：舊季度自動封存
  RETENTION_QUARTERS_VISIBLE: 'RETENTION_QUARTERS_VISIBLE',
  CONTENT_SHEET_ARCHIVE_FOLDER_ID: 'CONTENT_SHEET_ARCHIVE_FOLDER_ID',
  // 第二批階段 2：每週版本記錄
  SNAPSHOT_THROTTLE_MINUTES: 'SNAPSHOT_THROTTLE_MINUTES',
  SNAPSHOT_LIST_LIMIT: 'SNAPSHOT_LIST_LIMIT',
  // 第二批階段 3：講員表格（Google Form）
  SPEAKER_FORM_ID: 'SPEAKER_FORM_ID',
  SPEAKER_FORM_URL: 'SPEAKER_FORM_URL',
  SPEAKER_FORM_FOLDER_ID: 'SPEAKER_FORM_FOLDER_ID',
  SPEAKER_FORM_TITLE: 'SPEAKER_FORM_TITLE',
  SPEAKER_FORM_DESCRIPTION: 'SPEAKER_FORM_DESCRIPTION',
  SPEAKER_FORM_CONFIRMATION: 'SPEAKER_FORM_CONFIRMATION',
  SPEAKER_FORM_WEEKS_AHEAD: 'SPEAKER_FORM_WEEKS_AHEAD',
  SPEAKER_FORM_NOTIFY_GROUPS: 'SPEAKER_FORM_NOTIFY_GROUPS',
  SPEAKER_FORM_Q_DATE: 'SPEAKER_FORM_Q_DATE',
  SPEAKER_FORM_Q_SPEAKER: 'SPEAKER_FORM_Q_SPEAKER',
  SPEAKER_FORM_Q_SCRIPTURE: 'SPEAKER_FORM_Q_SCRIPTURE',
  SPEAKER_FORM_Q_TITLE: 'SPEAKER_FORM_Q_TITLE',
  SPEAKER_FORM_Q_NOTES: 'SPEAKER_FORM_Q_NOTES',
  SPEAKER_FORM_DATE_SPECIAL_PATTERN: 'SPEAKER_FORM_DATE_SPECIAL_PATTERN',
  SPEAKER_FORM_NOTIFY_SUBJECT: 'SPEAKER_FORM_NOTIFY_SUBJECT',
  SPEAKER_NAME_HONORIFICS: 'SPEAKER_NAME_HONORIFICS',
  // 內容表 v2：講員表格停用時表格上顯示的一句
  SPEAKER_FORM_CLOSED_MESSAGE: 'SPEAKER_FORM_CLOSED_MESSAGE',
  // ---- v3（2026-10-26 Ivan 測試結果 A）----
  // 發佈／寄出只限「該週」（上一個主日翌日至該主日）；測試時可以把「今日」設成另一日。
  WEBAPP_SIMULATED_TODAY: 'WEBAPP_SIMULATED_TODAY',
  // 「查看／修改職事表」按鈕開啟的網址（職事表系統的填寫介面）；留空就不顯示按鈕。
  ROSTER_WEBAPP_URL: 'ROSTER_WEBAPP_URL',
  // 三堂聯合崇拜（非浸禮、非堂慶）程序範本 TPL_COMBINED。
  TEMPLATE_KEYWORDS_COMBINED: 'TEMPLATE_KEYWORDS_COMBINED',
  TEMPLATE_FILE_ID_COMBINED: 'TEMPLATE_FILE_ID_COMBINED',
  // 職事表有新季度（已生成版本）時自動建立該季週報與內容表。
  AUTO_CREATE_QUARTERS: 'AUTO_CREATE_QUARTERS',
  // 自動建立只限第一個主日在今日起 N 日之內的季度（職事表內遠期的測試季度不會被建立）。
  AUTO_CREATE_QUARTERS_LEAD_DAYS: 'AUTO_CREATE_QUARTERS_LEAD_DAYS',
  // ---- 2026-10-30（示範之後，Ivan 的決定）----
  // 星期一自動流程要不要寄週報正文（連 Word 附件）。預設 FALSE：星期一只寄草稿預覽連結＋內容表連結。
  WEEKLY_SEND_BULLETIN: 'WEEKLY_SEND_BULLETIN',
  // 獻花那一行（{{FLOWER_LINE}}）：沒有名字的那一半不印，兩邊都沒有就整行不印。
  FLOWER_THIS_WEEK_LABEL: 'FLOWER_THIS_WEEK_LABEL',
  FLOWER_NEXT_WEEK_LABEL: 'FLOWER_NEXT_WEEK_LABEL',
  FLOWER_LINE_SEPARATOR: 'FLOWER_LINE_SEPARATOR',
  // 內容表有改動時，每隔多少分鐘自動匯入週報（今日及之後的主日）。0＝不自動。
  CONTENT_AUTO_SYNC_MINUTES: 'CONTENT_AUTO_SYNC_MINUTES',
  IMPORT_TIME_BUDGET_SEC: 'IMPORT_TIME_BUDGET_SEC',
  // 財政報告兩款（src/FinanceReports.gs）：特殊海外奉獻及慈惠基金的預設標題、認出款式的關鍵詞、兩款的表頭。
  FINANCE_SPECIAL_TITLE_PATTERN: 'FINANCE_SPECIAL_TITLE_PATTERN',
  FINANCE_SPECIAL_KEYWORDS: 'FINANCE_SPECIAL_KEYWORDS',
  FINANCE_MAIN_COLUMN_LABELS: 'FINANCE_MAIN_COLUMN_LABELS',
  FINANCE_SPECIAL_COLUMN_LABELS: 'FINANCE_SPECIAL_COLUMN_LABELS',
  // 特別崇拜（非主日，src/SpecialService.gs）建立時的程序範本。
  SPECIAL_SERVICE_TEMPLATE_DEFAULT: 'SPECIAL_SERVICE_TEMPLATE_DEFAULT',
  // 2026-10-30：內容表「連續到」可以選到下一季的幾多個主日（src/ContentCarryOver.gs）。0＝只可以選本季。
  CONTENT_REPEAT_UNTIL_NEXT_QUARTER_WEEKS: 'CONTENT_REPEAT_UNTIL_NEXT_QUARTER_WEEKS',
  // 2026-10-30：職事表合堂主日（ServiceDates.CombinedKind）→ 程序範本（src/CombinedService.gs）。
  COMBINED_KIND_TEMPLATES: 'COMBINED_KIND_TEMPLATES',
  // 2026-10-30：合堂種類代號 → 顯示名稱（每週標題空白、合堂名稱亦空白時用）。
  COMBINED_KIND_NAMES: 'COMBINED_KIND_NAMES',
  // 2026-10-30：填寫介面「只可以看」的名單（src/WebAppAccess.gs）。
  WEBAPP_VIEWER_EMAILS: 'WEBAPP_VIEWER_EMAILS',
  // 2026-10-30：內容表權限（src/ContentSheetSharing.gs）：網域內連結權限、可以修改的組別、財政報告分頁可以修改的組別。
  CONTENT_SHEET_LINK_ACCESS: 'CONTENT_SHEET_LINK_ACCESS',
  CONTENT_SHEET_EDITOR_GROUPS: 'CONTENT_SHEET_EDITOR_GROUPS',
  CONTENT_SHEET_FINANCE_EDITOR_GROUPS: 'CONTENT_SHEET_FINANCE_EDITOR_GROUPS',
  // 2026-11-02：合堂主日之後那一期人數表（一欄）的欄標題（{{ATTENDANCE_COMBINED_LABEL}}）。
  ATTENDANCE_COMBINED_COLUMN_LABEL: 'ATTENDANCE_COMBINED_COLUMN_LABEL',
  // 2026-11-02：年度 logo 圖片（雲端硬碟檔案 ID）；產生 Word 時換走範本內替代文字 YEAR_LOGO 那張圖（src/YearLogo.gs）。
  YEAR_LOGO_FILE_ID: 'YEAR_LOGO_FILE_ID',
  // 2026-11-02（Ivan 第 8 項）：寄出電郵的白名單（src/MailGuard.gs）。
  EMAIL_ALLOWLIST: 'EMAIL_ALLOWLIST',
  // R-057（2026-11-17）：每日管理員摘要電郵（觸發器失敗、星期一流程沒有執行），見 src/AdminDigest.gs。
  ADMIN_DIGEST_ENABLED: 'ADMIN_DIGEST_ENABLED',
  ADMIN_DIGEST_EMAILS: 'ADMIN_DIGEST_EMAILS',
  // AI 助手第一階段：自動收件（src/ChatInbox.gs）與「週報現況」（src/ChatStatusDoc.gs）。
  CHAT_INBOX_ENABLED: 'CHAT_INBOX_ENABLED',
  CHAT_INBOX_FOLDER_ID: 'CHAT_INBOX_FOLDER_ID',
  CHAT_INBOX_FOLDER_NAME: 'CHAT_INBOX_FOLDER_NAME',
  CHAT_INBOX_FILE_PREFIX: 'CHAT_INBOX_FILE_PREFIX',
  CHAT_INBOX_LOOKBACK_HOURS: 'CHAT_INBOX_LOOKBACK_HOURS',
  CHAT_INBOX_INTERVAL_MINUTES: 'CHAT_INBOX_INTERVAL_MINUTES',
  CHAT_TIME_BUDGET_SEC: 'CHAT_TIME_BUDGET_SEC',
  CHAT_STATUS_DOC_ID: 'CHAT_STATUS_DOC_ID',
  CHAT_STATUS_DOC_NAME: 'CHAT_STATUS_DOC_NAME',
  CHAT_STATUS_PAST_WEEKS: 'CHAT_STATUS_PAST_WEEKS',
  CHAT_STATUS_FUTURE_WEEKS: 'CHAT_STATUS_FUTURE_WEEKS',
  CHAT_STATUS_MAX_CHARS: 'CHAT_STATUS_MAX_CHARS',
  // 第二階段：經指令發佈用的 PDF。
  CHAT_PDF_FILE_PREFIX: 'CHAT_PDF_FILE_PREFIX'
});

// =====================================================================
// DEFAULTS：Config 預設值。seedConfigDefaults_() 只在該 KEY 不存在時新增。
//
// ⚠️ 硬規則：ID／電郵類欄位一律 seed 成空字串，由 Ivan 自己在試算表填。
// =====================================================================

/**
 * 職事表格內「不是人」的顯示字的預設值（職事表第八十二輪說明第 3.1 節）：GRID_PENDING_LABEL、
 * GRID_GAP_LABEL、GRID_NOT_APPLICABLE_LABEL、GRID_SPECIAL_SKIP_LABEL 四個顯示字，加上舊資料可能有的
 * GRID_PLACEHOLDER_TEXTS。Config `ROSTER_NOT_A_PERSON_TEXTS` 的預設值，亦是純函式層沒有傳入時的後備
 * （同一個字串，不另抄）。
 */
var ROSTER_NOT_A_PERSON_TEXTS_DEFAULT = '（待填）,⚠ 未能安排,—,特殊主日,待確認,另行安排,-,－,N/A,n/a';

/**
 * 「這一週不設這個崗位」的 RuleFlags 代號預設值（職事表第八十二輪說明第 3 節）。Config
 * `ROSTER_NOT_APPLICABLE_RULE_FLAGS` 的預設值，亦是純函式層沒有傳入時的後備。
 */
var ROSTER_NOT_APPLICABLE_RULE_FLAGS_DEFAULT = 'HARD_COMMUNION_FIRST_SUNDAY,HARD_SPECIAL_SUNDAY_SKIP';

/** 合堂種類代號 → 名稱的預設值（Config 預設、src/CombinedService.gs、src/RosterRead.gs 共用，只寫一次）。 */
var COMBINED_KIND_NAMES_DEFAULT_ = 'COMBINED=合堂,BAPTISM=浸禮,ANNIVERSARY=堂慶';

var DEFAULTS = Object.freeze([
  { key: CONFIG_KEYS.ROSTER_SPREADSHEET_ID, value: '', note: '職事表試算表 ID，由 Ivan 填' },
  { key: CONFIG_KEYS.ROSTER_SHEET_ASSIGNMENTS, value: 'RosterAssignments', note: '職事表內「事奉分配」工作表的名稱' },
  { key: CONFIG_KEYS.ROSTER_SHEET_VERSIONS, value: 'RosterVersions', note: '職事表內「版本」工作表的名稱' },
  { key: CONFIG_KEYS.ROSTER_SHEET_QUARTERS, value: 'Quarters', note: '職事表內「季度」工作表的名稱' },
  { key: CONFIG_KEYS.ROSTER_SHEET_SERVICE_DATES, value: 'ServiceDates', note: '職事表內「主日日期」工作表的名稱' },
  { key: CONFIG_KEYS.ROSTER_SHEET_NAME_MAPPING, value: 'NameMapping', note: '職事表內「姓名對照」工作表的名稱' },
  { key: CONFIG_KEYS.ROSTER_SHEET_POSTS, value: 'Posts', note: '職事表內「崗位」工作表的名稱' },
  { key: CONFIG_KEYS.ROSTER_TEST_DATE, value: '2027-10-03', note: '「測試讀取職事表」選單預設的測試日期（yyyy-MM-dd）' },
  { key: CONFIG_KEYS.SYS_TIMEZONE, value: 'Pacific/Auckland', note: '系統時區，用於日期／時間格式化' },
  { key: CONFIG_KEYS.DRY_RUN, value: 'TRUE', note: '試行模式；TRUE 時所有寄送動作只記錄不會真的寄出' },
  { key: CONFIG_KEYS.SEND_WEEKDAY, value: 'MONDAY', note: '自動寄送週報的星期幾（英文全大寫，例如 MONDAY）' },
  { key: CONFIG_KEYS.SEND_HOUR, value: '6', note: '自動寄送週報（及草稿預覽連結）的小時（24 小時制，0-23）。改了之後要在選單重新「安裝自動寄送觸發器」才生效' },
  { key: CONFIG_KEYS.BULLETIN_OUTPUT_FOLDER_ID, value: '', note: 'PDF 存放資料夾' },
  { key: CONFIG_KEYS.OUTPUT_GROUP_BY_QUARTER, value: 'TRUE', note: '產生的 Word 檔是否放進以季度 ID 命名的子資料夾（例如 2027T4）：TRUE＝按季度分開存放，FALSE＝全部放在輸出資料夾本身。每個主日只保留一份最新的檔案，重新產生會覆寫同一份' },
  { key: CONFIG_KEYS.MAX_PAGES, value: '5', note: '超過即報錯不生成' },
  { key: CONFIG_KEYS.RECITATION_JAN_APR, value: '使徒信經', note: '1-4 月主日誦讀的預設內容' },
  { key: CONFIG_KEYS.RECITATION_MAY_AUG, value: '十誡', note: '5-8 月主日誦讀的預設內容' },
  { key: CONFIG_KEYS.RECITATION_SEP_DEC, value: '主禱文', note: '9-12 月主日誦讀的預設內容' },
  { key: CONFIG_KEYS.PRAYER_MEETING_WEEKS, value: '2,4', note: '「祈禱會」行只在每月第幾個主日出現' },
  { key: CONFIG_KEYS.COMMUNION_WEEKS, value: '1', note: '聖餐在每月第幾個主日' },
  { key: CONFIG_KEYS.SHOW_WEEKLY_BIBLE_READING, value: 'FALSE', note: '本週讀經自 2025-12-14 之後已停用' },
  { key: CONFIG_KEYS.DATE_FORMAT_COVER, value: 'yyyy 年 MM 月 dd 日', note: '封面日期' },
  { key: CONFIG_KEYS.DATE_FORMAT_INLINE, value: 'dd/MM/yyyy', note: '人數表與下週事奉標題括號內的日期' },
  { key: CONFIG_KEYS.HONORIFIC_ON_PAGE1, value: 'TRUE', note: '第 1 頁事奉框加「弟兄／姊妹」' },
  { key: CONFIG_KEYS.HONORIFIC_ON_PAGE3, value: 'FALSE', note: '第 3 頁下週事奉不加' },
  { key: CONFIG_KEYS.PERSON_NAME_SPLIT_CHARS, value: '、', note: '職事表同一格寫了幾個名字時用的分隔字（例如「李潔慈、林敏恒」）：週報逐個名字套尊稱，再用一個空格分開，與以往週報一樣（「李潔慈姊妹 林敏恒弟兄」）。可以填多個字（例如「、，」）；留空＝不拆' },
  { key: CONFIG_KEYS.PRELUDE_DEFAULT, value: '主在聖殿中 (生命聖詩 522)', note: '68 期樣本全部相同' },
  { key: CONFIG_KEYS.CANTONESE_SUBCOLUMN_LABEL, value: '主堂', note: '人數表粵語堂子欄標題' },
  { key: CONFIG_KEYS.DIAGNOSTICS_MAX_ROWS, value: '380', note: 'Diagnostics 工作表的資料行數上限，超過會被截斷' },
  { key: CONFIG_KEYS.TEMPLATE_KEYWORDS_BAPTISM, value: '浸禮,Baptism,baptism', note: '每週標題（職事表「類型」欄）含這些關鍵詞就用浸禮合堂範本（逗號分隔；分大小寫，英文要大小寫各列一次）；只在程序範本留空＝自動時用' },
  { key: CONFIG_KEYS.TEMPLATE_KEYWORDS_ANNIVERSARY, value: '堂慶,週年,Anniversary,anniversary', note: '每週標題（職事表「類型」欄）含這些關鍵詞就用堂慶合堂範本（逗號分隔；分大小寫，英文要大小寫各列一次）；只在程序範本留空＝自動時用' },
  { key: CONFIG_KEYS.TEMPLATE_DEFAULT, value: 'TPL_NORMAL', note: '推斷不到特別範本時使用的預設程序範本 ID' },
  {
    key: CONFIG_KEYS.RECITATION_MONTH_GROUPS,
    value: '1-4:RECITATION_JAN_APR,5-8:RECITATION_MAY_AUG,9-12:RECITATION_SEP_DEC',
    note: '誦讀內容的月份分組：「起月-迄月:Config鍵」，逗號分隔'
  },
  { key: CONFIG_KEYS.CALL_TO_WORSHIP_FORMAT, value: '{{text}}（{{ref}}）', note: '宣召內容的組合格式，佔位符為 {{text}} 與 {{ref}}' },
  { key: CONFIG_KEYS.DEFAULT_PAGE_TITLE, value: '崇拜程序', note: 'BulletinWeeks 的程序表大標題留空時的預設值' },
  { key: CONFIG_KEYS.DEFAULT_ATTENDANCE_HEADING, value: '上週主日崇拜人數', note: 'BulletinWeeks 的人數表標題留空時的預設值' },
  { key: CONFIG_KEYS.DEFAULT_NEXT_WEEK_HEADING, value: '下週主日崇拜聚會事奉肢體', note: 'BulletinWeeks 的下週事奉標題留空時的預設值' },
  { key: CONFIG_KEYS.DEFAULT_PRAYER_BLOCK_HEADING, value: '代禱事項', note: 'BulletinWeeks 的代禱區塊標題留空時的預設值' },
  { key: CONFIG_KEYS.WEBAPP_ENABLED, value: 'TRUE', note: '填寫介面總開關；FALSE 時 doGet 只回一頁說明，不渲染介面' },
  { key: CONFIG_KEYS.WEBAPP_ALLOWED_EMAILS, value: '', note: '可以使用填寫介面的電郵，逗號分隔；留空時只有部署者本人可用' },
  { key: CONFIG_KEYS.WEBAPP_URL, value: '', note: '填寫介面部署後的網址，由 Ivan 自行填入，選單「開啟填寫介面」會用到' },
  { key: CONFIG_KEYS.PRAYER_BLOCK_HEADING_OPTIONS, value: '代禱事項,宣教消息,宣教代禱消息,宣教代禱事項', note: '代禱區塊標題欄位的建議值清單（逗號分隔）' },
  // ---- 第五輪新增：電郵與自動寄送 ----
  { key: CONFIG_KEYS.CHURCH_NAME, value: '基督教中國佈道會奧克蘭聖道堂', note: '電郵範本 {{ChurchName}} 用；EmailTemplates 內文一直用這個佔位符但先前沒有對應設定，會渲染成空字串' },
  { key: CONFIG_KEYS.CONGREGATION_NAME, value: '粵語堂', note: '（多堂會）這一個部署屬於哪一個堂會，例如「粵語堂」「英語堂」。用在填寫介面標題、電郵範本 {{CongregationName}}、內容表邀請信標題，以及檔名樣式的 {{CONGREGATION}}。同一份程式碼部署給另一個堂會時，只要改這裏（及其他設定），不用改程式' },
  { key: CONFIG_KEYS.SEND_MINUTE, value: '0', note: '自動寄送的分鐘（0–59），配合 SEND_WEEKDAY／SEND_HOUR；大約的時間，Apps Script 的誤差是前後 15 分鐘。星期一寄送與每日自動建立季度兩個觸發器都用它（R-059）。⚠️ 改了之後要重新按「安裝自動寄送觸發器」才生效' },
  { key: CONFIG_KEYS.SEND_GROUPS, value: 'CC,DB,ADMIN', note: '要寄給哪幾個 Recipients.GROUP_NAME（逗號分隔）' },
  { key: CONFIG_KEYS.SEND_INCLUDE_MISSING_LIST, value: 'TRUE', note: '郵件內是否附上「本週待填欄位」清單' },
  { key: CONFIG_KEYS.SEND_BLOCK_IF_SCHEMA_OUTDATED, value: 'TRUE', note: '工作表結構落後時拒絕寄送' },
  { key: CONFIG_KEYS.EMAIL_TEMPLATE_ID, value: 'TPL_WEEKLY_BULLETIN', note: '用哪一個 EmailTemplates 範本' },
  // ---- 第六輪新增：週報與職事表的分歧處理 ----
  { key: CONFIG_KEYS.CONFLICT_NOTICE_GROUPS, value: 'ADMIN', note: '職事表分歧提醒信要寄給哪幾個 Recipients.GROUP_NAME（逗號分隔）' },
  { key: CONFIG_KEYS.CONFLICT_NOTICE_EMAIL_ENABLED, value: 'FALSE', note: '2026-11-04（Ivan）：星期一要不要寄職事表分歧提醒信。FALSE（預設）＝不寄，填寫介面頂部的「衝突」已經會提示；TRUE＝照舊寄給 CONFLICT_NOTICE_GROUPS' },
  { key: CONFIG_KEYS.CONTENT_SHEET_INVITE_EMAIL_ENABLED, value: 'FALSE', note: '2026-11-04（Ivan）：週報系統要不要寄季度內容表邀請信。FALSE（預設）＝不寄（由職事表系統寄）；內容表照樣自動建立。TRUE＝照舊寄給 CONTENT_SHEET_INVITE_GROUPS' },
  { key: CONFIG_KEYS.RECIPIENT_GROUP_TITLES, value: 'CC=堂委,DB=執事,ADMIN=幹事,WORSHIP=敬拜同工,IT=', note: '2026-11-04（Ivan）：電郵開頭稱呼用的組別名稱（組別代號=稱呼，逗號分隔）。例如寄給 CC、DB、ADMIN＝「各位堂委、執事、幹事：」。稱呼留空的組別（例如 IT）不寫入稱呼；全部都沒有稱呼就寫「各位同工：」' },
  // ---- 第七輪新增：Word（OOXML）範本渲染 ----
  { key: CONFIG_KEYS.TEMPLATE_FILE_ID_NORMAL, value: '', note: '平常主日 Word 範本（.docx）的雲端硬碟檔案 ID' },
  { key: CONFIG_KEYS.TEMPLATE_FILE_ID_COMBINED_BAPTISM, value: '', note: '浸禮三堂聯合崇拜 Word 範本的雲端硬碟檔案 ID' },
  { key: CONFIG_KEYS.TEMPLATE_FILE_ID_ANNIVERSARY, value: '', note: '堂慶三堂聯合崇拜 Word 範本的雲端硬碟檔案 ID' },
  { key: CONFIG_KEYS.TEMPLATE_MISSING_VALUE_MODE, value: 'BLANK', note: '範本佔位符找不到值時：BLANK 換成空字串／KEEP 原樣保留／ERROR 拋錯' },
  { key: CONFIG_KEYS.OUTPUT_FILE_NAME_PATTERN, value: '{{SERVICE_DATE}}_{{CONGREGATION}}週報.docx', note: '產生的 Word 檔名樣式，可用 {{SERVICE_DATE}}、{{CONGREGATION}}（＝CONGREGATION_NAME）佔位符' },
  { key: CONFIG_KEYS.RENDER_BLOCK_IF_MISSING_FIELDS, value: 'FALSE', note: '有待填欄位時是否拒絕產生 Word 週報' },
  // ---- 第八輪新增：季度集中填寫表、雙向同步、版本備份、填寫邀請 ----
  { key: CONFIG_KEYS.FILL_BACKUP_KEEP, value: '20', note: 'FillBackup 每一季保留幾多個備份，超過就刪最舊的' },
  { key: CONFIG_KEYS.FILL_INVITE_GROUPS, value: 'ADMIN,CC,DB,IT,WORSHIP', note: '季度填寫邀請要寄給哪幾個 Recipients.GROUP_NAME（逗號分隔）' },
  { key: CONFIG_KEYS.FILL_CONFLICT_GROUPS, value: 'ADMIN', note: '填寫表同步衝突提醒要寄給哪幾個 Recipients.GROUP_NAME（逗號分隔）' },
  {
    key: CONFIG_KEYS.FILL_RESPONSIBILITY_NOTE,
    value: '詩歌由領詩填寫；講題與經文由幹事填寫；家事報告與代禱事項由幹事整理',
    note: '填寫邀請信內說明「哪些欄位由誰負責」的那一句'
  },
  { key: CONFIG_KEYS.FELLOWSHIP_DATE_PATTERN, value: 'd/M', note: '由常設時間表產生團契聚會日期時的格式（會再接上空格與星期文字）' },
  { key: CONFIG_KEYS.PROTECTION_EDITOR_EMAILS, value: '', note: '即使在受保護的工作表也可以編輯的電郵（逗號分隔）；留空代表只有擁有者' },
  { key: CONFIG_KEYS.FILL_RECONCILE_HOURS, value: '6', note: '填寫表定時對帳觸發器每隔幾多小時跑一次' },
  { key: CONFIG_KEYS.FILL_AUTO_CREATE_NEXT_QUARTER, value: 'TRUE', note: '每週寄送流程發現職事表有未建立填寫表的季度時，是否自動建立並寄出填寫邀請' },
  { key: CONFIG_KEYS.DUTY_PLACEHOLDER_MAX, value: '20', note: 'DUTY_01..NN／NEXT_DUTY_01..NN 編號事奉佔位符的上限；超出實際事奉行數的一律輸出空字串' },
  {
    key: CONFIG_KEYS.ROSTER_NOT_A_PERSON_TEXTS,
    value: ROSTER_NOT_A_PERSON_TEXTS_DEFAULT,
    note: '職事表格內「不是人」的顯示字（逗號分隔，去頭尾空白後要一字不差）。職事表的名字是其中一個就當空白（未排定）：'
      + '不印、不帶入獻花、不算「與職事表不同」。預設照職事表第八十二輪的預設值；職事表改了顯示字（它的 Config GRID_*_LABEL），'
      + '這裏要跟着改。外部單位名稱（例如英語堂）如果在格內出現，亦可以加入'
  },
  {
    key: CONFIG_KEYS.ROSTER_NOT_APPLICABLE_RULE_FLAGS,
    value: ROSTER_NOT_APPLICABLE_RULE_FLAGS_DEFAULT,
    note: '職事表 RosterAssignments.RuleFlags 有其中一個代號（逗號分隔）＝這一週不設這個崗位，整行不印、不列入待填。'
      + '預設：HARD_COMMUNION_FIRST_SUNDAY（不是聖餐週的聖餐崗位）、HARD_SPECIAL_SUNDAY_SKIP（舊版本的特別主日跳過）'
  },
  {
    key: CONFIG_KEYS.DUTY_PRINT_EMPTY_ROWS,
    value: 'FALSE',
    note: '事奉框（第 1 頁）與下週事奉（第 3 頁）沒有名字的崗位行印不印。FALSE（預設）＝不印，整行不出現'
      + '（例如合堂那一週在職事表清空了的崗位）；TRUE＝照印崗位名、名字留空。只影響 Word、草稿預覽頁和電郵內文；'
      + '填寫介面一律顯示全部崗位，未排定的崗位仍然列入待填清單'
  },
  {
    key: CONFIG_KEYS.FINANCE_TITLE_PATTERN,
    value: '聖道堂綜合收支財務報告-{{YEAR}}年 {{MONTH}}月份',
    note: '{{FINANCE_TITLE}} 佔位符的組字樣式；{{YEAR}}／{{MONTH}} 換成該主日「上一個月」的年份與月份（財務報告照慣例滯後一個月）'
  },
  {
    key: CONFIG_KEYS.FINANCE_PERIOD_LABEL_PATTERN,
    value: '{{MONTH}}月份',
    note: '財政表首欄期別標籤樣式；{{YEAR}}／{{MONTH}} 換成該主日「上一個月」的年月，與 FINANCE_TITLE_PATTERN 用同一組數值（同一個 financeReportPreviousMonth_()）'
  },
  {
    key: CONFIG_KEYS.WORKING_QUARTER_ID,
    value: '',
    note: '手動指定系統預設使用的季度（例如 2027T4）。留空則自動推算：先試下一個要寄的主日，失敗則用 ROSTER_TEST_DATE，見 resolveWorkingQuarter_()'
  },
  { key: CONFIG_KEYS.SELFCHECK_MAX_ROWS, value: '140', note: '完成度自我檢測報告最多寫入 Diagnostics 幾多行；大於 DIAGNOSTICS_MAX_ROWS 時取兩者較小值' },
  { key: CONFIG_KEYS.SELFCHECK_MISSING_DETAIL_ROWS, value: '20', note: '完成度自我檢測「本季待填欄位總數」逐主日彙總明細最多列幾多行，其餘以「尚有 N 項」帶過；完整明細見選單「本季待填清單」' },
  // ---- 內容表（R-010／R-013／R-014／R-015）----
  { key: CONFIG_KEYS.CONTENT_SHEET_FOLDER_ID, value: '', note: '⚠️ 必填：內容表要建立在哪一個 Shared Drive 資料夾（資料夾 ID）。留空時「建立本季內容表」會停下來並說明要填哪一個鍵' },
  { key: CONFIG_KEYS.CONTENT_SHEET_NAME_PATTERN, value: '週報內容_{{QUARTER_ID}}', note: '內容表的檔名樣式；{{QUARTER_ID}} 換成季度 ID' },
  // ⚠️ 網域**一律 seed 成空字串**，不可以寫死教會的真實網域——本檔案開頭
  // 的硬規則（不可出現真實 ID／電郵／姓名）同樣涵蓋網域，`tools/scan-staged-secrets.js`
  // 亦會直接擋住 commit。留空時 createContentSpreadsheet_() 不設分享權限，
  // 由人手處理，並在對話框講明。見 docs/待確認事項.md J-8。
  { key: CONFIG_KEYS.CONTENT_SHEET_DOMAIN, value: '', note: '⚠️ 必填：內容表分享給哪一個網域（網域內任何人可編輯），例如教會的 Google Workspace 網域。留空時不會自動設定分享權限，要人手設。一律不設成「任何知道連結的人」' },
  // 內容表 v2：加上 WORSHIP（領詩）——季度填寫表停用之後，領詩改在內容表「崇拜程序」填詩歌。
  //    已有 Config 的由「季度工具 ▸ 停用舊功能」移轉一次（src/RetireLegacy.gs）。
  { key: CONFIG_KEYS.CONTENT_SHEET_INVITE_GROUPS, value: 'CC,DB,ADMIN,IT,WORSHIP', note: '「寄出內容表連結」要寄給哪幾個 Recipients.GROUP_NAME' },
  { key: CONFIG_KEYS.CONTENT_SHEET_INVITE_LEAD_DAYS, value: '21', note: '距離新一季第一個主日少於幾多日，就自動建立內容表並寄出邀請（同一季只寄一次）' },
  {
    key: CONFIG_KEYS.CONTENT_SHEET_OWNERS,
    // 內容表 v2：加上崇拜程序、移走宣召（併入崇拜程序）。已有 Config 的由「停用舊功能」移轉一次。
    value: '崇拜程序=講員、領詩、幹事,家事報告=幹事,代禱事項=堂委,團契聚會=堂委,財政報告=執事,崇拜人數=幹事',
    note: '內容表每一張分頁由誰負責，格式「分頁名稱=負責人」，逗號分隔。會印在內容表的 _說明 分頁與邀請信內'
  },
  { key: CONFIG_KEYS.CONTENT_SHEET_DEADLINE_NOTE, value: '請於該主日之前的星期三下午 5 時前填妥', note: '內容表的截止日期說明，印在 _說明 分頁與邀請信內' },
  { key: CONFIG_KEYS.CONTENT_SHEET_SEED_SAMPLE, value: 'TRUE', note: '建立內容表時，是否在該季第一個主日預填樣本資料（示範格式與長度）' },
  { key: CONFIG_KEYS.CONTENT_SHEET_ADMIN_CONTACT, value: '', note: '內容表 _說明 分頁印出來的「有問題找誰」聯絡方法（例如幹事的電郵或電話）。⚠️ 一律在這裏填，不可以寫死在原始碼' },
  // ---- 發佈及匯出（R-001 至 R-009）----
  { key: CONFIG_KEYS.PUBLISHED_PDF_FILE_ID, value: '', note: 'master 發佈檔案（固定連結那一個 PDF）的檔案 ID。⚠️ 由選單「建立 master 發佈檔案」自動填，不需要人手填' },
  { key: CONFIG_KEYS.PUBLISHED_PDF_FOLDER_ID, value: '', note: '⚠️ 必填：master 發佈檔案要建立在哪一個資料夾（資料夾 ID）' },
  { key: CONFIG_KEYS.PUBLISHED_PDF_NAME, value: '{{CONGREGATION}}週報（最新一期）.pdf', note: 'master 發佈檔案的檔名（可用 {{CONGREGATION}}）。每次發佈都會設回這個名（檔案 ID 不變，所以連結不變）' },
  { key: CONFIG_KEYS.PUBLISHED_ARCHIVE_FOLDER_ID, value: '', note: '⚠️ 必填：每次發佈存一份帶日期與版本號的副本到哪一個資料夾（資料夾 ID）' },
  { key: CONFIG_KEYS.PUBLISH_SEND_GROUPS, value: 'CC,DB,ADMIN', note: '「發佈及匯出」內收件組別的預設勾選（逗號分隔的 Recipients.GROUP_NAME）' },
  { key: CONFIG_KEYS.PUBLISH_ATTACH_PDF, value: 'TRUE', note: '發佈通知郵件要不要把 PDF 一併附上（FALSE 就只放連結）' },
  { key: CONFIG_KEYS.PUBLISH_MAX_PDF_MB, value: '10', note: '上載的 PDF 檔案大小上限（MB），超過會被拒絕' },
  { key: CONFIG_KEYS.PUBLISH_DEDUP_SEC, value: '30', note: '同一個主日在幾多秒內重複發佈會被視為「多按了一次」，直接回報上一次的版本號，不再產生新版本' },
  { key: CONFIG_KEYS.SEND_ONLY_DEDUP_SEC, value: '600', note: '只寄出（不發佈）時，同一期、同一組收件人在幾多秒內已經寄過（包括「發佈加寄出」那一次），就擋下不再寄，以免重複寄信。預設 600 秒（10 分鐘）；設成 0 等於關掉。發佈本身的防重複仍用 PUBLISH_DEDUP_SEC' },
  { key: CONFIG_KEYS.WEBAPP_CALL_TIMEOUT_SEC, value: '120', note: '填寫介面等候伺服器回應的上限（秒）；超過就顯示逾時訊息，不會一直轉圈' },
  { key: CONFIG_KEYS.TEST_MODE_BANNER, value: '', note: '填寫介面頂部要顯示的藍色提示文字（例如「這是測試系統，資料可以隨便改」）；留空就不顯示這一條橫幅' },
  { key: CONFIG_KEYS.SELFTEST_QUARTER_ID, value: '2030T1', note: '⚠️ 自測機的沙盒季度：自測機只准寫這一季。要同時滿足兩個條件：(1) 職事表沒有這一季的資料（順便測「職事表無資料」那條路）；(2) 含夏令時間轉換提示日，S22–S24 才驗得到寫入。提示登在改動當日的前一個主日，所以實際上要用 YYYYT1（4 月那一次，提示日在 3 月底）或者 YYYYT3（9 月那一次）——YYYYT2 與 YYYYT4 永遠不會含提示日。改成一個有真實資料的季度＝自測機會寫壞真資料' },
  { key: CONFIG_KEYS.SELFTEST_ROSTER_QUARTER_ID, value: '2027T4', note: '自測機需要真實職事表資料時讀哪一季。只讀不寫' },
  { key: CONFIG_KEYS.SELFTEST_MASTER_PDF_FILE_ID, value: '', note: '自測機專用的沙盒 master 發佈檔案 ID（自測機不會碰正式那一個）。留空時自測機會略過發佈相關情境並說明原因' },
  { key: CONFIG_KEYS.SELFTEST_TIME_BUDGET_SEC, value: '240', note: '自測機／亂行機每一次執行的時間預算（秒）。接近上限就乾淨停低並寫明「跑到哪一步、還有幾多個未跑」，Apps Script 本身的上限是 360 秒' },
  { key: CONFIG_KEYS.MONKEY_NO_PROGRESS_LIMIT, value: '5', note: '亂行機連續幾多步狀態完全沒有變就當成原地打轉、停手（防打轉閘）' },
  { key: CONFIG_KEYS.SEND_WHEN_ROSTER_MISSING, value: 'TRUE', note: 'R-036：職事表未有該主日資料時，仍然照樣寄出（信中會加一句「事奉資料尚未確定」）。改成 FALSE 就回復舊行為：不寄，並記一筆 ErrorLog' },
  { key: CONFIG_KEYS.BULLETIN_ROSTER_PENDING_NOTE, value: '本期事奉資料尚未確定，稍後另行通知。', note: 'R-036：職事表未有資料而仍然寄出時，加在信中的一句' },
  { key: CONFIG_KEYS.DST_AUTO_INSERT, value: 'TRUE', note: 'R-030：建立／刷新內容表時，自動加入夏令時間轉換提示（登在轉換當日的前一個主日那一期）' },
  { key: CONFIG_KEYS.DST_ANNOUNCEMENT_SEQ, value: '5', note: 'R-030：夏令時間提示在家事報告的次序（數字細者排前）' },
  { key: CONFIG_KEYS.DST_START_ANNOUNCEMENT, value: 'Daylight Saving將開始：今年Daylight Saving於下主日({{CHANGE_DATE}})開始，請於{{SATURDAY}}星期六晚上將時鐘撥前一小時。', note: 'R-030：夏令時間開始的提示範本。{{CHANGE_DATE}}＝轉換當日，{{SATURDAY}}＝之前那個星期六' },
  { key: CONFIG_KEYS.DST_END_ANNOUNCEMENT, value: '今年Daylight Saving於下主日({{CHANGE_DATE}}) 完結，請大家於本週六晚將時間回撥一小時。', note: 'R-030：夏令時間完結的提示範本。同樣支援 {{CHANGE_DATE}} 與 {{SATURDAY}}' },

  // ---- R-033：草稿預覽網頁 ----
  { key: CONFIG_KEYS.PREVIEW_ENABLED, value: 'TRUE', note: 'R-033：星期一是否自動寄出草稿預覽連結。設 FALSE 就整個關掉（預覽網頁本身仍然開得到，只是不會自動寄信）' },
  { key: CONFIG_KEYS.PREVIEW_REQUIRE_ALLOWLIST, value: 'FALSE', note: 'R-033：預覽網頁要不要受 WEBAPP_ALLOWED_EMAILS 限制。預設 FALSE——預覽頁完全唯讀，沒有任何可以改資料的入口，而它的用途正是讓 CC／DB 一堆人核對內容，逐個加進名單不切實際。要收緊就改 TRUE' },
  { key: CONFIG_KEYS.PREVIEW_NOTICE, value: '這是草稿預覽，只供核對內容。版面與正式印刷版不同，一切以正式發佈的週報為準。', note: 'R-033：預覽網頁最頂那一段提示。⚠️ 一定要說明「版面不同」——預覽頁是純 HTML，不是排版後的成品，不說清楚的話看的人會以為週報排成這樣' },
  { key: CONFIG_KEYS.PREVIEW_SEND_GROUPS, value: 'CC,DB,ADMIN', note: 'R-033：草稿預覽連結寄給 Recipients 內哪幾個組別（逗號分隔）' },
  { key: CONFIG_KEYS.PREVIEW_WEBAPP_URL, value: '', note: 'R-033：Web App 的網址，由 Ivan 部署後填入（部署 ▸ 管理部署作業 ▸ 網頁應用程式網址）。⚠️ 留空時系統會用 ScriptApp.getService().getUrl() 自己取，但那一支在觸發器情境下有機會取不到，所以填一次最穩陣。預覽連結＝這個網址 ＋ ?page=preview' },

  // ---- R-032：內容過多的提示 ----
  { key: CONFIG_KEYS.BULLETIN_CONTENT_WARN_CHARS, value: '5600', note: 'R-032：內容份量估算的提示門檻（字元數）。門檻的來歷：88 期真實週報之中，4 頁的中位數約 4,500 字元、5 頁的約 6,000 至 6,500 字元，取中間偏保守。⚠️ 這只是估算——Apps Script 算不到準確頁數，頁數要靠 Word 的排版引擎，所以超過門檻只會提示「請用 Word 開啟確認」，一定不會擋住產生' },
  // ---- R-035：舊季度自動封存 ----
  { key: CONFIG_KEYS.RETENTION_QUARTERS_VISIBLE, value: '2', note: 'R-035：保留今日所在季度連之前共幾季（2 ＝ 今日所在季度 ＋ 前一季；按真正的今日計，不看模擬今日；2026-11-17 起不再按季度編號排名）。更早的季度會被標記 ARCHIVED=TRUE、Fill_* 隱藏、內容表登記行 ACTIVE=FALSE；今日所在季度與之後的季度（包括未來的測試季度）永遠不會被自動封存。⚠️ 一格資料都不會刪——封存只是「預設不顯示」，按「顯示已封存」就會再顯示，亦可以用選單「取消封存」完全還原' },
  { key: CONFIG_KEYS.CONTENT_SHEET_ARCHIVE_FOLDER_ID, value: '', note: 'R-035：封存時把內容表檔案搬去哪一個資料夾（Shared Drive 內的子資料夾 ID）。⚠️ 留空就只改 ContentSheets 那一行的 ACTIVE，不搬檔案，並在報告說明——搬檔案是 Drive 操作，設定未填就靜靜不搬而不講，下次找不到檔案會查半日' },

  { key: CONFIG_KEYS.DUPLICATE_PARAGRAPH_MIN_CHARS, value: '25', note: 'R-032：重複段落偵測的最短長度（字元）。短過這個數的段落（例如「本週」「阿們」）重複是正常的，不當成問題' },

  // ---- 第二批階段 2：每週版本記錄 ----
  { key: CONFIG_KEYS.SNAPSHOT_THROTTLE_MINUTES, value: '15', note: '每週版本記錄：季度填寫表觸發器、手動同步與處理衝突的寫回，同一個主日在這個分鐘數之內只存一個版本，免得每改一格就多一個版本。其他動作（填寫介面儲存、內容表匯入、重設、還原等）每次都存。填 0 代表不限制' },
  { key: CONFIG_KEYS.SNAPSHOT_LIST_LIMIT, value: '20', note: '每週版本記錄：填寫介面的「版本記錄」列表最多顯示最新幾個版本。舊版本不會刪除，只是列表不顯示' },

  // ---- 第二批階段 3：講員表格（Google Form）----
  { key: CONFIG_KEYS.SPEAKER_FORM_ID, value: '', note: '講員表格：表格的檔案 ID。由填寫介面「建立講員表格」自動寫入，一般不需要人手填。留空代表還沒有建立' },
  { key: CONFIG_KEYS.SPEAKER_FORM_URL, value: '', note: '講員表格：給講員填寫的固定連結（長期使用，不是每季一個）。由系統建立表格時寫入，講員收藏這一條即可' },
  { key: CONFIG_KEYS.SPEAKER_FORM_FOLDER_ID, value: '', note: '講員表格：表格檔案放在哪一個資料夾（資料夾 ID，必須在 Shared Drive 內）。留空就用 CONTENT_SHEET_FOLDER_ID（內容表的資料夾）' },
  { key: CONFIG_KEYS.SPEAKER_FORM_TITLE, value: '{{CONGREGATION}}主日講員資料', note: '講員表格：表格標題。只在建立表格時使用；之後要改請直接在表格上改' },
  { key: CONFIG_KEYS.SPEAKER_FORM_DESCRIPTION, value: '請講員填寫主日的證道講題與讀經經文。每一份答案會直接寫進該主日的週報；填錯了可以再填一次，以最後一份為準。只限教會帳戶填寫。', note: '講員表格：表格說明文字。只在建立表格時使用' },
  { key: CONFIG_KEYS.SPEAKER_FORM_CONFIRMATION, value: '多謝填寫！你的答案已經記下，教會同工會核對。', note: '講員表格：講員按「提交」之後看到的確認文字。只在建立表格時使用' },
  { key: CONFIG_KEYS.SPEAKER_FORM_WEEKS_AHEAD, value: '16', note: '講員表格：「主日日期」下拉列出從今日起未來幾多個主日（以週報工作表內未封存的主日為準）' },
  { key: CONFIG_KEYS.SPEAKER_FORM_NOTIFY_GROUPS, value: 'ADMIN', note: '講員表格：每份答案寄通知給 Recipients 的哪些組別（逗號分隔）。遵守 DRY_RUN：試行模式只寫 SendLog，不真的寄出' },
  { key: CONFIG_KEYS.SPEAKER_FORM_Q_DATE, value: '主日日期', note: '講員表格題目字眼：主日日期（下拉，必填）。系統靠這個題目字眼認答案，建立表格之後不要在表格上改題目；要改請先改這裏再重新建立' },
  { key: CONFIG_KEYS.SPEAKER_FORM_Q_SPEAKER, value: '講員', note: '講員表格題目字眼：講員（短答，必填）。只用來核對事奉框的講員，不會改事奉框' },
  { key: CONFIG_KEYS.SPEAKER_FORM_Q_SCRIPTURE, value: '讀經經文', note: '講員表格題目字眼：讀經經文（短答，必填）。答案寫入週報的「讀經經文」' },
  { key: CONFIG_KEYS.SPEAKER_FORM_Q_TITLE, value: '證道講題', note: '講員表格題目字眼：證道講題（短答，必填）。答案寫入週報的「證道講題」' },
  { key: CONFIG_KEYS.SPEAKER_FORM_Q_NOTES, value: '備註', note: '講員表格題目字眼：備註（段落，選填）。只記在 SpeakerFormSubmissions 和通知信，不寫進週報' },
  { key: CONFIG_KEYS.SPEAKER_FORM_DATE_SPECIAL_PATTERN, value: '{{DATE}}（{{SPECIAL}}）', note: '講員表格「主日日期」下拉選項的字眼樣式。{{DATE}} 換成日期（例如 2028-04-09），{{SPECIAL}} 換成特別主日名稱；沒有特別主日的主日只顯示日期' },
  { key: CONFIG_KEYS.SPEAKER_FORM_NOTIFY_SUBJECT, value: '{{CHURCH}}週報：講員表格新答案（{{SERVICE_DATE}}，{{RESULT}}）', note: '講員表格通知信的主旨樣式。可用 {{CHURCH}}（教會名稱）、{{SERVICE_DATE}}（主日日期）、{{RESULT}}（處理結果）' },
  { key: CONFIG_KEYS.SPEAKER_NAME_HONORIFICS, value: '牧師,傳道,弟兄,姊妹,博士,老師,先生,女士,長老,執事', note: '講員核對：比較「表格填的講員」與「事奉框的講員」之前，先從名字去掉的尊稱（逗號分隔）。兩邊的空白也會先去掉。名字相同才不出警告（內容表 v2 起講員表格已停用，這一項不再使用）' },
  { key: CONFIG_KEYS.SPEAKER_FORM_CLOSED_MESSAGE, value: '講員資料改為在內容表「崇拜程序」填寫，請聯絡幹事。', note: '內容表 v2：講員表格已停用。「季度工具 ▸ 停用舊功能」關閉表格收件時，講員用舊連結打開會看到這一句。表格不會刪除' },

  // ---- v3（2026-10-26 Ivan 測試結果 A）----
  { key: CONFIG_KEYS.WEBAPP_SIMULATED_TODAY, value: '', note: '⚠️ 只供測試：填一個日期（yyyy-MM-dd），填寫介面就當今日是這一天——影響「發佈／寄出只限該週」、頂部「目前已發佈」那一行、打開時落在哪一週、自動建立季度、預覽連結（不帶日期那一條）顯示哪一週；不影響星期一自動寄送。正式使用前一定要清空（上線前檢查會是紅色）' },
  { key: CONFIG_KEYS.ROSTER_WEBAPP_URL, value: '', note: '職事表系統幹事介面的網址（以 /exec 結尾）。填了之後，週報填寫介面「本週事奉」旁邊會出現「查看／修改職事表」和「設定合堂主日」兩個按鈕；留空就不顯示' },
  { key: CONFIG_KEYS.TEMPLATE_KEYWORDS_COMBINED, value: '合堂,聯合,Combined,combined', note: '每週標題（職事表「類型」欄）含這些關鍵詞（而不是浸禮或堂慶）就用三堂聯合崇拜範本 TPL_COMBINED（逗號分隔；分大小寫，英文要大小寫各列一次）；只在程序範本留空＝自動時用' },
  { key: CONFIG_KEYS.TEMPLATE_FILE_ID_COMBINED, value: '', note: '三堂聯合崇拜（TPL_COMBINED）Word 範本的雲端硬碟檔案 ID。留空就用堂慶三堂聯合崇拜那一個（TEMPLATE_FILE_ID_ANNIVERSARY）' },
  { key: CONFIG_KEYS.AUTO_CREATE_QUARTERS, value: 'TRUE', note: '職事表某一季已經生成版本（未正式發出亦算）、而且該季未完結時，自動建立該季的週報與內容表（每日一次，以及開啟填寫介面時）。設 FALSE 就停用，改用選單人手建立' },
  { key: CONFIG_KEYS.AUTO_CREATE_QUARTERS_LEAD_DAYS, value: '90', note: '自動建立只限第一個主日在今日起多少日之內的季度（預設 90 日；0＝不限）。職事表內遠期的測試季度因此不會被自動建立；要早一點建立就用選單人手建立' },

  // ---- 2026-10-30（示範之後，Ivan 的決定）----
  { key: CONFIG_KEYS.WEEKLY_SEND_BULLETIN, value: 'FALSE', note: '星期一自動流程要不要另外寄週報正文（連 Word 附件，收件人按 SEND_GROUPS）。FALSE（預設）＝星期一只寄草稿預覽連結與內容表連結（PREVIEW_SEND_GROUPS），定稿由幹事在填寫介面按「發佈」寄出通知；TRUE＝回復舊做法，兩封都寄' },
  { key: CONFIG_KEYS.FLOWER_THIS_WEEK_LABEL, value: '本週主日獻花：', note: 'Word 範本 {{FLOWER_LINE}} 那一行「本週」部分的字眼。本週沒有獻花就連字眼一起不印' },
  { key: CONFIG_KEYS.FLOWER_NEXT_WEEK_LABEL, value: '下週主日獻花：', note: 'Word 範本 {{FLOWER_LINE}} 那一行「下週」部分的字眼。下週沒有獻花就連字眼一起不印；兩週都沒有就整行不印' },
  { key: CONFIG_KEYS.FLOWER_LINE_SEPARATOR, value: '  ', note: '{{FLOWER_LINE}} 本週與下週兩部分之間的分隔（預設兩個空格）' },
  { key: CONFIG_KEYS.CONTENT_AUTO_SYNC_MINUTES, value: '30', note: '內容表有改動時，系統每隔多少分鐘自動匯入週報（只限今日及之後、未封存的主日），預覽連結因此不用等幹事登入也會更新。只可以填 0、1、5、10、15、30 或 60；0＝不自動。改了之後要在選單重新「安裝自動寄送觸發器」才生效' },
  { key: CONFIG_KEYS.IMPORT_TIME_BUDGET_SEC, value: '240', note: '從內容表匯入（整季匯入、選單匯入、自動同步）一次最多寫多少秒；用完就在寫好一個完整主日之後停下，畫面會講「已匯入 N／M 個主日，請再按一次繼續」（自動同步則下一次觸發繼續）。Google 一次執行上限是 360 秒，預設 240 秒留餘裕。填 0＝只寫第一個主日就停。空白或者不是數字會用 240' },
  { key: CONFIG_KEYS.FINANCE_SPECIAL_TITLE_PATTERN, value: '特殊海外奉獻及慈惠基金{{YEAR}}年{{MONTH}}月份財政報告', note: '內容表「財政報告」的特殊海外奉獻及慈惠基金報告沒有填「報告標題」時用的標題；{{YEAR}}／{{MONTH}} 換成該主日上一個月（與 FINANCE_TITLE_PATTERN 相同）' },
  { key: CONFIG_KEYS.FINANCE_SPECIAL_KEYWORDS, value: '特殊海外,慈惠', note: '「報告標題」含這些詞（逗號分隔）就當作特殊海外奉獻及慈惠基金的款式（兩個數字欄）；其餘有標題的當作綜合收支（四個數字欄）。沒有標題就看有沒有填欄三、欄四' },
  { key: CONFIG_KEYS.FINANCE_MAIN_COLUMN_LABELS, value: '{{PERIOD}}實際數字,截至本月實際數字,截至本月預算,全年預算', note: '綜合收支財政表四個數字欄的表頭（逗號分隔，四項）；{{PERIOD}} 換成期別標籤（FINANCE_PERIOD_LABEL_PATTERN，例如「5月份」）。Word 範本用 {{FINANCE_MAIN_HEAD1}} 至 {{FINANCE_MAIN_HEAD4}}' },
  { key: CONFIG_KEYS.FINANCE_SPECIAL_COLUMN_LABELS, value: '特殊海外奉獻,慈惠', note: '特殊海外奉獻及慈惠基金財政表兩個數字欄的表頭（逗號分隔，兩項）。Word 範本用 {{FINANCE_SPECIAL_HEAD1}}、{{FINANCE_SPECIAL_HEAD2}}' },
  { key: CONFIG_KEYS.SPECIAL_SERVICE_TEMPLATE_DEFAULT, value: 'TPL_NORMAL', note: '填寫介面「建立特別崇拜」（非主日，例如受苦節）時預設的程序範本 ID；建立之後可以在那一期的程序範本下拉改' },
  { key: CONFIG_KEYS.CONTENT_REPEAT_UNTIL_NEXT_QUARTER_WEEKS, value: '13', note: '內容表「家事報告」「代禱事項」的「連續到」可以選到下一季的幾多個主日（下一季的週報會自動由這一季的內容表帶入）。0＝只可以選本季。改了之後要在填寫介面按「更新本季內容表…」才會更新下拉' },
  { key: CONFIG_KEYS.COMBINED_KIND_TEMPLATES, value: 'COMBINED=TPL_COMBINED,BAPTISM=TPL_COMBINED_BAPTISM,ANNIVERSARY=TPL_ANNIVERSARY', note: '職事表合堂主日的種類代號（ServiceDates.CombinedKind）→ 程序範本 ID，格式「代號=範本ID」逗號分隔。程序範本留空＝自動時，合堂種類排在每週標題關鍵詞之前；代號不在這裏會在警告說明，並改用每週標題判斷' },
  { key: CONFIG_KEYS.COMBINED_KIND_NAMES, value: COMBINED_KIND_NAMES_DEFAULT_, note: '職事表合堂種類代號 → 名稱，格式「代號=名稱」逗號分隔（應與職事表 Config 的 COMBINED_SERVICE_KINDS 一致）。合堂週的標題：職事表每週標題優先；沒有就用合堂名稱（CombinedName）；再沒有就用這裏的名稱' },
  { key: CONFIG_KEYS.WEBAPP_VIEWER_EMAILS, value: '', note: '只可以看填寫介面、不可以修改的電郵，逗號分隔。同時在 WEBAPP_ALLOWED_EMAILS 的人當作可以修改' },
  { key: CONFIG_KEYS.CONTENT_SHEET_LINK_ACCESS, value: 'VIEW', note: '內容表給教會網域的連結權限：VIEW＝網域內只可以看（CONTENT_SHEET_EDITOR_GROUPS 的人可以修改）；EDIT＝網域內任何人都可以修改（舊做法）。改了之後在填寫介面按「更新本季內容表…」才套用到現有的內容表' },
  { key: CONFIG_KEYS.CONTENT_SHEET_EDITOR_GROUPS, value: 'CC,DB,ADMIN,IT,WORSHIP', note: '內容表可以修改的 Recipients 組別（逗號分隔，按 GROUP_NAME；只計 ACTIVE=TRUE）。CONTENT_SHEET_LINK_ACCESS=VIEW 時才有作用' },
  { key: CONFIG_KEYS.CONTENT_SHEET_FINANCE_EDITOR_GROUPS, value: 'DB,ADMIN,IT', note: '內容表「財政報告」分頁可以修改的 Recipients 組別（逗號分隔）。留空＝不另外限制（與其他分頁相同）' },
  // ---- 2026-11-02 ----
  { key: CONFIG_KEYS.ATTENDANCE_COMBINED_COLUMN_LABEL, value: '合堂', note: '合堂主日之後那一期，人數表只印一欄（崇拜／祈禱會／兒童三格）時那一欄的標題（Word 範本 {{ATTENDANCE_COMBINED_LABEL}}；2025 年的週報用過「三堂聯合」）。內容表「崇拜人數」那一日填了合堂三格就印這一欄，十二格那一張表不印' },
  { key: CONFIG_KEYS.YEAR_LOGO_FILE_ID, value: '', note: '雲端硬碟上年度 logo 圖片（JPG／PNG）的檔案 ID；留空＝用範本內的圖。可以按年份填：2026=檔案ID,2027=檔案ID（用主日的年份，沒有列出的年份用範本內的圖）。圖片會縮放到範本原本的框（8.43×3.24 cm，約 2.6:1），比例不同會變形，請先裁好。' },
  // ⚠️ 預設名單不可以寫死在程式（公開 repo 不可以有真實電郵）：「初始化工作表」寫入 Config 時、以及 Config 未有這個鍵時，
  //    由 emailAllowlistSeedValue_()（src/MailGuard.gs）即時算出——本系統帳戶，加同一個網域的 hwc 信箱。
  { key: CONFIG_KEYS.EMAIL_ALLOWLIST, value: '', note: '所有寄出的電郵只會寄給這個名單內的地址；留空＝不限制。DRY_RUN 仍然是總開關' },
  // ---- 2026-11-17（R-057）----
  { key: CONFIG_KEYS.ADMIN_DIGEST_ENABLED, value: 'TRUE', note: 'R-057：每日管理員摘要電郵（觸發器失敗、星期一流程沒有執行）。有事項才寄，沒有就不寄；DRY_RUN=TRUE 時不寄，只寫 SendLog。FALSE＝不寄' },
  { key: CONFIG_KEYS.ADMIN_DIGEST_EMAILS, value: '', note: 'R-057：管理員摘要的收件人（逗號分隔）。留空＝Recipients 內 ADMIN 與 IT 組生效的收件人；兩組都沒有人就寄給本系統帳戶。仍然受 EMAIL_ALLOWLIST 限制' },
  // ---- AI 助手第一階段 ----
  { key: CONFIG_KEYS.CHAT_INBOX_ENABLED, value: 'FALSE', note: 'AI 助手自動收件：TRUE＝開啟。請用填寫介面〔貼上指令（AI 助手）〕內的〔開啟自動收件〕和〔關閉自動收件〕，不要直接改這一格（直接改不會安裝或移除定時檢查）' },
  { key: CONFIG_KEYS.CHAT_INBOX_FOLDER_ID, value: '', note: 'AI 助手：交收資料夾的 ID。由〔建立交收資料夾〕填寫' },
  { key: CONFIG_KEYS.CHAT_INBOX_FOLDER_NAME, value: '週報交收', note: 'AI 助手：交收資料夾的名稱（要和 Gemini Skill 寫的相同；不可以用職事表系統的名稱）' },
  { key: CONFIG_KEYS.CHAT_INBOX_FILE_PREFIX, value: '週報指令', note: 'AI 助手：只讀檔名以這幾個字開頭的檔案（要和 Gemini Skill 寫的相同；不可以用職事表系統的名稱）' },
  { key: CONFIG_KEYS.CHAT_INBOX_LOOKBACK_HOURS, value: '48', note: 'AI 助手：只讀多少小時之內建立的檔案' },
  { key: CONFIG_KEYS.CHAT_INBOX_INTERVAL_MINUTES, value: '5', note: 'AI 助手：每多少分鐘檢查一次收件，只可以是 5、10、15 或 30。改了之後要關閉再開啟自動收件' },
  { key: CONFIG_KEYS.CHAT_TIME_BUDGET_SEC, value: '180', note: 'AI 助手：一次執行用了多少秒之後，不再開始新的工作，留待下一次繼續（最多 240）' },
  { key: CONFIG_KEYS.CHAT_STATUS_DOC_ID, value: '', note: 'AI 助手：「週報現況」文件的 ID。由系統填寫，每次都更新同一份文件' },
  { key: CONFIG_KEYS.CHAT_STATUS_DOC_NAME, value: '週報現況', note: 'AI 助手：給 Gemini 閱讀的現況文件名稱（要和 Gemini Skill 寫的相同）' },
  { key: CONFIG_KEYS.CHAT_STATUS_PAST_WEEKS, value: '2', note: 'AI 助手：「週報現況」列出最近多少個已過的主日' },
  { key: CONFIG_KEYS.CHAT_STATUS_FUTURE_WEEKS, value: '6', note: 'AI 助手：「週報現況」列出未來多少個主日' },
  { key: CONFIG_KEYS.CHAT_STATUS_MAX_CHARS, value: '12000', note: 'AI 助手：「週報現況」最多多少字（最多 12000；教會的免費 Gemini 每個對話容量有限）' },
  { key: CONFIG_KEYS.CHAT_PDF_FILE_PREFIX, value: '週報PDF', note: 'AI 助手：經指令發佈時，只用檔名以這幾個字開頭、並有主日日期的 PDF（放在交收資料夾；要和 Gemini Skill 寫的相同）' }
]);

// =====================================================================
// 各種列舉
// =====================================================================

/** BulletinWeeks.STATUS 允許的取值。 */
/**
 * `BulletinWeeks.ROSTER_STATUS` 的取值（R-036）。
 *
 * ⚠️ 「職事表未有該季資料」**不是錯誤**，只是「未到」。舊版會令
 * 「建立本季週報」整個中止，於是幹事在職事表準備好之前完全開始不到——
 * 而週報有大量與事奉無關的欄位（講題、詩歌、家事報告）本來就填得。
 *
 * ⚠️ 三個值要分得清：
 *   `OK`　　　　該主日的事奉資料在職事表找得到；
 *   `NOT_FOUND`　整季在職事表都找不到（連主日清單都是曆法推算出來的）；
 *   `PARTIAL`　　該季有部分主日找得到，這一個找不到。
 * 把後兩者混為一談的話，「補抓」之後就講不出還差幾多。
 */
/**
 * 系統**自己種下過**的沙盒季度預設值。只有目前值仍然等於其中一個時，
 * 「初始化工作表」才會把它更新為現時的預設值。
 *
 * ⚠️ 使用者自己揀的值一律不動——就算他刻意改回其中一個也不動不了，
 * 因為分不出「使用者刻意選了它」與「系統當年種下它」。這個取捨是刻意的：
 * 寧可少更新一次，也不可以蓋走使用者的決定。
 */
/**
 * **初始化工作表唯一准許自動更新的 Config 鍵**（白名單）。
 *
 * ⚠️ 白名單以外的鍵，初始化一格都不會改——不論值是什麼。這個白名單要
 * 短到一眼數得完；每加一個鍵，就等於多開一道「系統會自己改你設定」的門。
 * 見 docs/已知bug類型.md 事故四十三。
 *
 * ⚠️ 只有現值**仍然等於 supersededValues 其中一個**時才會更新。
 * 使用者自己揀的值一律不動。
 */
var CONFIG_UPGRADABLE_DEFAULTS_ = Object.freeze([
  Object.freeze({
    key: CONFIG_KEYS.SELFTEST_QUARTER_ID,
    supersededValues: Object.freeze(['2028T4', '2030T2']),
    reason: '2028T4 職事表其實有資料、2030T2 不含夏令時間提示日，兩個都不合用'
  })
]);

/** `Config` 工作表：資料由第幾行開始（第 1 行中文標題、第 2 行機器鍵）。 */
var CONFIG_MANUAL_EDIT_FIRST_DATA_ROW_ = 3;

/** `Config` 工作表：「設定鍵」是第幾欄。 */
var CONFIG_MANUAL_EDIT_KEY_COL_ = 1;

/** `Config` 工作表：「值」是第幾欄。 */
var CONFIG_MANUAL_EDIT_VALUE_COL_ = 2;

var ROSTER_STATUS = Object.freeze({
  OK: 'OK',
  NOT_FOUND: 'NOT_FOUND',
  PARTIAL: 'PARTIAL'
});

/**
 * 內容表資料列的**來源**（R-030）。
 *
 * ⚠️ 有了它，系統才分得出「這一行是我自己加的」與「這一行是人手加的」。
 * 分不出的話，刷新內容表就只有兩種做法：全部覆寫（蓋走人手輸入）或者
 * 全部不覆寫（範本改了也更新不到）——兩種都不對。
 */
var CONTENT_ROW_SOURCE = Object.freeze({
  MANUAL: 'MANUAL',
  SYSTEM_DST: 'SYSTEM_DST'
});

var BULLETIN_WEEK_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  READY: 'READY',
  SENT: 'SENT'
});

/** PersonDisplay.HONORIFIC 允許的取值。 */
var HONORIFIC = Object.freeze({
  BROTHER: '弟兄',
  SISTER: '姊妹',
  PASTOR: '牧師',
  PASTORS_WIFE: '師母',
  MINISTER: '傳道',
  MISSIONARY: '宣教士',
  NONE: ''
});

/**
 * Recipients.GROUP_NAME 允許的取值。
 *
 * `IT` 與 `WORSHIP`（領詩）是第八輪新增的——季度填寫表的邀請要寄給
 * 領詩（填整季詩歌）與 IT，所以要有對應的組別。
 */
var RECIPIENT_GROUP = Object.freeze({
  CC: 'CC',
  DB: 'DB',
  ADMIN: 'ADMIN',
  TEST: 'TEST',
  IT: 'IT',
  WORSHIP: 'WORSHIP'
});

/**
 * `SpeakerFormSubmissions.RESULT` 的取值與中文名稱——一處定義。
 *
 * | 代碼 | 意思 |
 * |---|---|
 * | `APPLIED` | 已寫入週報（經內容表，或沒有內容表時直接寫 `BulletinWeeks`） |
 * | `UNCHANGED` | 答案與週報現在的內容一樣，沒有東西要寫 |
 * | `BLOCKED_BY_OVERRIDE` | 那一格有生效中的人手覆寫（`FieldOverride`），不蓋過 |
 * | `SKIPPED_PAST` | 主日已過去，不寫週報 |
 * | `NO_WEEK` | 週報工作表沒有這個主日的資料行 |
 * | `ERROR` | 處理過程出錯（詳情見 `DETAIL` 與 `ErrorLog`） |
 * | `RETIRED` | 內容表 v2：講員表格已停用，答案只記下，沒有寫入內容表或週報 |
 */
var SPEAKER_FORM_RESULTS = Object.freeze({
  APPLIED: '已寫入週報',
  UNCHANGED: '內容與週報相同，沒有改動',
  BLOCKED_BY_OVERRIDE: '有人手覆寫，沒有蓋過',
  SKIPPED_PAST: '主日已過，沒有寫入',
  NO_WEEK: '找不到這個主日的週報',
  ERROR: '處理出錯',
  RETIRED: '講員表格已停用，沒有寫入'
});

/**
 * `WeekSnapshots.REASON` 允許的取值與中文名稱——一處定義。程式與介面一律
 * 由這裏取，不另抄一份字眼。見 src/WeekSnapshots.gs。
 *
 * | 代碼 | 時機 |
 * |---|---|
 * | `WEBAPP_SAVE` | 填寫介面儲存（含「下週事奉」改到下一個主日的那一個） |
 * | `CONTENT_IMPORT_WEEK` / `CONTENT_IMPORT_QUARTER` | 內容表匯入（單週／整季，每個受影響的主日各一個） |
 * | `ROSTER_BACKFILL` / `ROSTER_FETCH` | 補抓空白事奉欄位／以職事表覆寫我的修改（v3 之前叫「由職事表重新取數」） |
 * | `GRID_SYNC` / `GRID_EDIT` / `GRID_CONFLICT` | 季度填寫表的寫回（同一主日有時間限制，見 `SNAPSHOT_THROTTLE_MINUTES`） |
 * | `BEFORE_RESET` / `BEFORE_RESTORE` | 重設這一週、還原到某個版本之前的安全版本 |
 * | `SPEAKER_FORM` | 講員表格答案寫入之前 |
 * | `WORD_GENERATED` | 產生 Word 之後（記下當時的內容與 Word 檔案 ID） |
 */
var WEEK_SNAPSHOT_REASONS = Object.freeze({
  WEBAPP_SAVE: '填寫介面儲存',
  CONTENT_IMPORT_WEEK: '內容表匯入（單一主日）',
  CONTENT_IMPORT_QUARTER: '內容表匯入（整季）',
  ROSTER_BACKFILL: '補抓空白的事奉欄位',
  // v3 重測（2026-10-27）：這個動作在介面叫「以職事表覆寫我的修改…」；「由職事表重新取數（不覆寫）」是另一粒、
  //    不寫任何東西的按鈕。以前版本下拉列出「由職事表重新取數」，令人以為是那一粒。
  ROSTER_FETCH: '以職事表覆寫',
  GRID_SYNC: '季度填寫表同步',
  GRID_EDIT: '季度填寫表直接編輯',
  GRID_CONFLICT: '處理填寫表衝突',
  BEFORE_RESET: '重設這一週之前',
  BEFORE_RESTORE: '還原之前',
  SPEAKER_FORM: '講員表格',
  WORD_GENERATED: '產生 Word 之後',
  // v3（2026-10-26）
  CONTENT_SHEET_UPGRADE: '更新內容表之前',
  AFTER_RESTORE: '還原之後'
});

/**
 * `FillBackup.REASON` 允許的取值——每一個都對應一個會自動備份的動作。
 * 見 src/FillBackup.gs 的說明。
 */
var FILL_BACKUP_REASON = Object.freeze({
  BEFORE_CREATE_GRID: 'BEFORE_CREATE_GRID',
  BEFORE_RESEQUENCE: 'BEFORE_RESEQUENCE',
  BEFORE_FETCH_FROM_ROSTER: 'BEFORE_FETCH_FROM_ROSTER',
  BEFORE_GENERATE_FELLOWSHIPS: 'BEFORE_GENERATE_FELLOWSHIPS',
  BEFORE_RESTORE: 'BEFORE_RESTORE',
  MANUAL: 'MANUAL'
});

/**
 * 季度填寫表三方比對的四種結果。
 *
 * | 值 | 條件 | 處理 |
 * |---|---|---|
 * | `SAME` | 兩邊都跟快照一樣 | 不做任何事 |
 * | `PUSH` | 只有格子表改過 | 寫回 `BulletinWeeks` |
 * | `PULL` | 只有 `BulletinWeeks` 改過（例如經 Web App） | 刷新格子表 |
 * | `CONFLICT` | **兩邊都改過** | 列出兩個值由使用者選，**不自動蓋任何一邊** |
 */
var FILL_SYNC_STATUS = Object.freeze({
  SAME: 'SAME',
  PUSH: 'PUSH',
  PULL: 'PULL',
  CONFLICT: 'CONFLICT'
});

/**
 * ProgramTemplates.CONTENT_SOURCE 的前綴／固定值。
 * `FIELD:` 與 `WEEK_IN:`／`IF_FIELD:`（見 CONDITION_TYPE）都是前綴，
 * 實際值要接上對應的機器鍵或數字，例如 'FIELD:PRELUDE'。
 */
/**
 * 內容表接管之後、**填寫介面與季度填寫表都不可以再寫入**的欄位。
 * 這是唯一一份真相來源，前端（`src/ui/Script.html`）與後端全部從這裡取。
 *
 * ⚠️ 第一輪自測 S09 揭出的問題：唯讀規則在三個地方各自寫過一次——
 * 前端一個寫死的陣列、後端一支由 `contentImportTargets_()` 衍生的函式、
 * 季度填寫表又完全沒有。三份不同步，等於沒有規則。
 *
 * ⚠️ 「唯讀」的意思是**不可以寫**，不是「不用讀」。這些欄位仍然要讀出來
 * 顯示給人看（見 `webAppWeekFieldKeys_()`），只是儲存時一律不接受。
 *
 * ⚠️ `WEEK` 這一份必須與 `contentImportTargets_()` 推得出來的完全一致，
 * 否則就是「匯入會寫、但介面又准人改」或者反過來。`tests/readonly.test.js`
 * 有一條測試在守這件事——日後新增匯入目標時，那條測試會紅。
 */
var CONTENT_SHEET_READONLY_FIELDS = Object.freeze({
  // BulletinWeeks 的機器鍵。
  // v3（2026-10-26 Ivan 測試結果 A）：「崇拜程序」九欄改為只可以在內容表填（13 → 22 項），次序同內容表
  //    「崇拜程序」分頁（contentSheetWorshipTabDef_()）。浸禮六欄改為只在介面填（不在這裏，亦不再可覆寫）。
  WEEK: Object.freeze([
    'ATT_ENG_WORSHIP', 'ATT_CANE_WORSHIP', 'ATT_CANN_WORSHIP', 'ATT_MAN_WORSHIP',
    'ATT_ENG_PRAYER', 'ATT_CANE_PRAYER', 'ATT_CANN_PRAYER', 'ATT_MAN_PRAYER',
    'ATT_ENG_CHILD', 'ATT_CANE_CHILD', 'ATT_CANN_CHILD', 'ATT_MAN_CHILD',
    // 2026-11-02：合堂主日之後那一期的合堂三格（內容表「崇拜人數」「有效」之前的最後三欄）。
    'ATT_COMB_WORSHIP', 'ATT_COMB_PRAYER', 'ATT_COMB_CHILD',
    // 人數統計日期跟著十二個人數欄一起由內容表決定。
    'ATTENDANCE_DATE',
    // 2026-10-30（內容表 v4，Ivan）：「崇拜程序」只留這三欄；序樂、宣召出處、宣召經文、詩歌頌讚、詩班曲名、
    //    詩班項目名稱搬回填寫介面填（不在這裏＝介面可以改）。由 contentSheetWorshipTabDef_() 的值欄決定，次序相同。
    'SCRIPTURE_REF', 'SERMON_TITLE', 'RESPONSE_HYMN'
  ]),
  // `webAppListDefs_()` 的 key。
  LISTS: Object.freeze(['announcements', 'prayers', 'fellowships', 'finance'])
});

/**
 * **第三種欄位模式**（R-043／R-045）：**內容表為來源，介面可覆寫**。
 *
 *   v3（2026-10-26）起**一欄都沒有**：「崇拜程序」九欄改為唯讀（只在內容表填），浸禮六欄改為只在介面填。
 *   清單保留（空陣列）而不刪：FieldOverride 的取值出口 `applyFieldOverrides_()`、儲存與匯入的覆寫邏輯
 *   都按這一份決定，空陣列＝舊覆寫一律不再生效（舊的覆寫行由「更新本季內容表」停用，見
 *   src/ContentSheetMigrateV3.gs）。日後真的要恢復第三種模式，把欄位加回這裏即可。
 *
 * ⚠️ 三份清單**互不重疊**、合起來覆蓋所有可寫欄位——由
 * `tests/readonly.test.js` 的三態一致性測試釘住。加欄位的時候三份都要看。
 */
var CONTENT_SHEET_OVERRIDABLE_FIELDS = Object.freeze([]);

/**
 * 唯讀欄位給人看的名稱。拒絕訊息要講得出「是哪一欄」，機器鍵對幹事
 * 來說沒有意義。沒有列出的鍵會原樣顯示機器鍵（總好過不講）。
 */
var CONTENT_SHEET_READONLY_LABELS = Object.freeze({
  // 內容表 v2：宣召兩欄已改為可覆寫，名稱移到 webAppWeekFieldLabels_() 的短表。
  ATTENDANCE_DATE: '人數統計日期',
  // v3：「崇拜程序」九欄（只在內容表填）。與 webAppWeekFieldLabels_() 那張短表、填寫介面標籤一致。
  SCRIPTURE_REF: '讀經經文',
  SERMON_TITLE: '證道講題',
  RESPONSE_HYMN: '回應詩歌',
  CHOIR_TITLE: '詩班曲名',
  PRELUDE: '序樂',
  CALL_REF: '宣召出處',
  CALL_TEXT: '宣召經文',
  HYMN_PRAISE: '詩歌頌讚',
  CHOIR_LABEL: '詩班項目名稱',
  ATT_ENG_WORSHIP: '英語堂崇拜人數',
  ATT_CANE_WORSHIP: '粵語堂主堂崇拜人數',
  ATT_CANN_WORSHIP: '粵語堂北岸崇拜人數',
  ATT_MAN_WORSHIP: '華語堂崇拜人數',
  ATT_ENG_PRAYER: '英語堂祈禱會人數',
  ATT_CANE_PRAYER: '粵語堂主堂祈禱會人數',
  ATT_CANN_PRAYER: '粵語堂北岸祈禱會人數',
  ATT_MAN_PRAYER: '華語堂祈禱會人數',
  ATT_ENG_CHILD: '英語堂兒童人數',
  ATT_CANE_CHILD: '粵語堂主堂兒童人數',
  ATT_CANN_CHILD: '粵語堂北岸兒童人數',
  ATT_MAN_CHILD: '華語堂兒童人數',
  ATT_COMB_WORSHIP: '合堂崇拜人數',
  ATT_COMB_PRAYER: '合堂祈禱會人數',
  ATT_COMB_CHILD: '合堂兒童人數',
  announcements: '家事報告',
  prayers: '代禱事項',
  fellowships: '本週團契聚會',
  finance: '月度財政報告'
});

var CONTENT_SOURCE_PREFIX = Object.freeze({
  FIELD: 'FIELD:',
  AUTO_RECITATION: 'AUTO:RECITATION',
  STATIC: 'STATIC',
  BLANK: 'BLANK'
});

/**
 * `ProgramTemplates.CONDITION` 與 `FellowshipDefaults.RECURRENCE` 共用的
 * 前綴／固定值。
 *
 * ⚠️ 兩張表刻意共用**同一個求值器**（`evaluateProgramCondition_()`），
 * 不是各自寫一套——「第 2、4 個主日」這種規則在兩處的意思必須完全一樣，
 * 各寫一套遲早會分岔。`WEEK_NOT_IN:` 是第八輪為團契常設時間表加的，
 * 程序範本同樣用得到。
 */
var CONDITION_TYPE = Object.freeze({
  ALWAYS: 'ALWAYS',
  WEEK_IN_PREFIX: 'WEEK_IN:',
  WEEK_NOT_IN_PREFIX: 'WEEK_NOT_IN:',
  IF_FIELD_PREFIX: 'IF_FIELD:',
  // 2026-11-03：`IF_DUTY:<PostID>|<後備條件>`——職事表那個崗位有人就出現、「不設」就不出現，其餘（未排定、職事表沒有這一日）
  //    按後備條件（見 evaluateProgramCondition_()）。聖餐用 `IF_DUTY:COMMUNION|WEEK_IN:1`。
  IF_DUTY_PREFIX: 'IF_DUTY:',
  NEVER: 'NEVER'
});

/** ProgramTemplates.POSTURE 允許的取值。 */
var POSTURE = Object.freeze({
  STAND: '眾 立',
  SIT: '眾 坐',
  NONE: ''
});

/** ErrorLog.SOURCE 允許的取值。 */
var ERROR_LOG_SOURCE = Object.freeze({
  SERVER: 'SERVER',
  CLIENT: 'CLIENT',
  MENU: 'MENU',
  TRIGGER: 'TRIGGER'
});

/**
 * 週報與職事表比對的四種狀態（見 src/RosterDiff.gs）。
 *
 * | 值 | 條件 | 處理 |
 * |---|---|---|
 * | `SAME` | 兩邊相同 | 不顯示、不提醒 |
 * | `FOLLOW` | 無覆寫、職事表版本比上一次比對時新 | **自動跟隨**，記一筆 AuditLog，不用問幹事 |
 * | `CONFLICT` | 有覆寫，而且職事表現值 ≠ 覆寫當時記下的職事表值 | **提醒**：職事表在覆寫之後又改過 |
 * | `OVERRIDDEN` | 有覆寫，職事表沒有再改過 | 只在比對表顯示，不算衝突 |
 */
var ROSTER_DIFF_STATUS = Object.freeze({
  SAME: 'SAME',
  FOLLOW: 'FOLLOW',
  CONFLICT: 'CONFLICT',
  OVERRIDDEN: 'OVERRIDDEN'
});

// 注意：本檔案刻意不含 Node.js `module.exports`。tests/ 內的 Node 回歸測試
// 用 tests/helpers/loadGas.js 把多個 .gs 檔案載入同一個 vm context，模擬
// Apps Script「全部檔案共用一個全域命名空間」的真實行為；如果只用
// `require()` 個別載入，SheetUtils.gs 等檔案內對 COLUMN_TYPES／SHEETS 的
// 跨檔參照會因為 Node 各模組各自獨立作用域而失敗。
