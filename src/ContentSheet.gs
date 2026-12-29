/**
 * ContentSheet.gs
 *
 * 每季一個「內容表」——一個**獨立的試算表**，放在 Shared Drive，交給講員、領詩、堂委、
 * 執事與幹事輸入週報內容。內容表 v2（2026-10）起六張資料分頁：崇拜程序（一個主日一行，
 * 宣召與浸禮合堂兩張舊分頁已併入）、家事報告、代禱事項、團契聚會、財政報告、崇拜人數。
 * 實作 R-010／R-013／R-014／R-015、R-054。
 *
 * ─────────────────────────────────────────────────────────────────────
 * 分層
 * ─────────────────────────────────────────────────────────────────────
 *
 *   - 本檔案：**結構與純函式**——每張分頁有咩欄、下拉選單有咩選項、
 *     樣本資料長咩樣、邀請信點寫。完全不碰 `DriveApp`／`openById()`。
 *   - `src/ContentSheetIo.gs`：全部 Drive 與跨試算表 IO，鎖死喺嗰一個檔案
 *     （見 `tools/lint-readonly-roster.js` 規則 1／3／4）。
 *
 * ⚠️ 這一階段**只做內容表本身**，唔做匯入（R-011／R-012 下一輪先做）。
 * 週報試算表現有的 `Announcements`／`Prayers`／`Fellowships`／`Finance`／
 * `BulletinWeeks` 五張表，這一輪**一個欄都冇改**。
 */

'use strict';

/** 內容表每張分頁的標題行數：第 1 行中文、第 2 行機器鍵，資料由第 3 行開始。 */
var CONTENT_SHEET_HEADER_ROWS_ = 2;

/** 資料由第幾行開始。 */
var CONTENT_SHEET_FIRST_DATA_ROW_ = CONTENT_SHEET_HEADER_ROWS_ + 1;

/** 每張分頁預留幾多行空白（連下拉選單），唔係只做到有資料嗰幾行。 */
var CONTENT_SHEET_BLANK_ROWS_ = 200;

/** `_說明` 分頁的名稱（第一張）。 */
var CONTENT_SHEET_INSTRUCTIONS_TAB_ = '_說明';

/**
 * 用途：內容表六張資料分頁的完整定義——**這是唯一真相來源**。分頁次序、
 *   欄位、邊幾欄要下拉選主日、邊幾欄要強制純文字、邊幾欄要自動換行，
 *   全部喺呢度定；建立、刷新、日後匯入都由呢一份衍生。
 *
 *   寫成函式延遲求值，唔依賴 `.gs` 載入次序（見 docs/已知bug類型.md 事故一）。
 *
 *   欄位說明：
 *     - `dateColumns`　要套「該季主日」下拉選單嘅機器鍵。
 *     - `attendanceDates`　`true` 代表下拉要**額外加該季第一個主日減七天**
 *       （崇拜人數表填嘅係崇拜當日，唔係週報日期）。
 *     - `plainTextColumns`　要 `setNumberFormat('@')` 強制純文字嘅機器鍵。
 *     - `wrapColumns`　要自動換行 ＋ 指定欄寬嘅機器鍵。
 *     - `activeKey`　「有效」欄嘅機器鍵（會套 TRUE／FALSE 下拉）。
 *     - `note`　凍結區下面嗰句灰色說明（會再接上負責人與截止日期）。
 *
 *   ⚠️ 分頁名稱嗰個屬性刻意叫 `tabName` 而唔係更短嗰個名——嗰個較短嘅
 *   屬性名啱啱好又係一個真實嘅頂層網域，`tools/scan-staged-secrets.js`
 *   會把字串串接裡嘅「物件.該屬性」誤判成網域而擋住 commit。同一個理由
 *   見 `src/BulletinModel.gs` 嘅 `fellowshipName`。
 * Args: （無）
 * Returns:
 *   {{tabName:string, headers:string[], keys:string[], dateColumns:string[],
 *     attendanceDates:boolean, plainTextColumns:string[],
 *     wrapColumns:{key:string,width:number}[], activeKey:string,
 *     note:string}[]}
 */
function contentSheetTabDefs_() {
  return [
    contentSheetWorshipTabDef_(),
    {
      tabName: '家事報告',
      // ⚠️ R-030 在**最尾**加了兩欄。系統會自動加夏令時間轉換提示，而
      //    「這一行是系統加的還是人手加的」一定要分得出——分不出的話，
      //    刷新內容表就只有兩種做法：全部覆寫（蓋走人手輸入）或者全部
      //    不覆寫（範本改了也更新不到），兩種都不對。
      //
      //    ⚠️ `原文備份` 是系統寫入時的內容快照，用來判斷「有沒有被人手
      //    改過」——不是靠時間戳（人手改一個字不會動時間戳，而重新整理
      //    會）。請不要改這一欄。
      // 2026-10-30（Ivan）：「連續到」搬到 B 欄、「有效」搬到 C 欄（v4）。舊次序見
      //    contentSheetListKeysV3_()；「更新本季內容表」用搬欄的方法改，資料、格式跟住欄走。
      headers: ['主日日期', '連續到', '有效', '次序', '內容', '來源', '原文備份'],
      keys: ['SERVICE_DATE', 'REPEAT_UNTIL', 'ACTIVE', 'SEQ_NO', 'TEXT', 'SOURCE', 'SOURCE_SNAPSHOT'],
      // ⚠️ REPEAT_UNTIL 一樣要下拉選主日：連登到邊一個主日為止。
      dateColumns: ['SERVICE_DATE', 'REPEAT_UNTIL'],
      attendanceDates: false,
      // SOURCE／SOURCE_SNAPSHOT 一定要純文字：兩者都是拿來逐字比對的，
      // 一被試算表自動轉換（例如把純數字的內容轉成數字）就對不上，
      // 系統會以為那一行被人手改過而從此不再更新。
      plainTextColumns: ['SOURCE', 'SOURCE_SNAPSHOT'],
      wrapColumns: [{ key: 'TEXT', width: 600 }],
      activeKey: 'ACTIVE',
      // 2026-10-30：每日清晨（每日觸發器）系統按主日日期、次序自動排一次（src/ContentSheetV4.gs）。
      nightlySort: true,
      note: '一個主日可以有多行，用「次序」排先後（10、20、30 這樣跳號，方便日後在中間插入）；次序留空的排在有次序的後面，'
        + '幹事亦可以在填寫介面拖動，改這一個主日的次序。「有效」留空當作 TRUE。系統每日清晨按主日日期、次序自動排列一次。'
        + '「來源」與「原文備份」兩欄由系統維護：夏令時間轉換提示會自動加一行（來源＝SYSTEM_DST）。'
        + '你改動那一行的內容、或者把「有效」設成 FALSE 之後，系統就不會再覆寫它。請不要改「原文備份」。'
        + '「連續到」：需要連續刊登多個星期的報告只需輸入一次——在「主日日期」填第一次出現的主日，'
        + '在「連續到」選最後一次出現的主日。留空即表示只在「主日日期」那一週出現。'
        + '「連續到」可以選到下一季的頭幾個主日：下一季的週報會自動由這一行帶入（下一季的內容表不會出現這一行；'
        + '要改內容或停用，改這一行就可以）。'
    },
    {
      tabName: '代禱事項',
      headers: ['主日日期', '連續到', '有效', '次序', '內容'],
      keys: ['SERVICE_DATE', 'REPEAT_UNTIL', 'ACTIVE', 'SEQ_NO', 'TEXT'],
      dateColumns: ['SERVICE_DATE', 'REPEAT_UNTIL'],
      attendanceDates: false,
      plainTextColumns: [],
      wrapColumns: [{ key: 'TEXT', width: 600 }],
      activeKey: 'ACTIVE',
      nightlySort: true,
      note: '欄位與「家事報告」相同，「連續到」與「次序」的用法亦相同。系統每日清晨按主日日期、次序自動排列一次。'
    },
    {
      tabName: '團契聚會',
      headers: ['主日日期', '次序', '團契', '日期', '時間', '週會內容', '有效'],
      keys: ['SERVICE_DATE', 'SEQ_NO', 'NAME', 'DATE_TEXT', 'TIME_TEXT', 'CONTENT', 'ACTIVE'],
      dateColumns: ['SERVICE_DATE'],
      attendanceDates: false,
      // ⚠️「日期」「時間」係**文字**，唔係日期／時間格式。實際週報寫成
      // 「28/11 星期日」「4:30pm」「10:00AM」，一畀試算表自動轉換就變咗
      // 真正嘅 Date／Time，印出嚟完全唔同樣。
      plainTextColumns: ['DATE_TEXT', 'TIME_TEXT'],
      wrapColumns: [{ key: 'CONTENT', width: 400 }],
      activeKey: 'ACTIVE',
      note: '「日期」「時間」兩欄為純文字，請按希望印出來的樣式直接輸入'
        + '（例如「28/11 星期日」、「4:30pm」、「10:00AM」），系統不會自動轉換格式。'
    },
    {
      tabName: '財政報告',
      // 2026-10-30（Ivan）：最後加「附註」「銀行結餘」兩欄（v4；新欄只加在最後，匯入按位置讀）。
      //    一期可以有兩個報告（綜合收支、特殊海外奉獻及慈惠基金），分組與款式見 src/FinanceReports.gs。
      headers: ['主日日期', '次序', '報告標題', '項目', '欄一', '欄二', '欄三', '欄四', '有效', '附註', '銀行結餘'],
      keys: ['SERVICE_DATE', 'SEQ_NO', 'TITLE_OVERRIDE', 'ROW_LABEL', 'COL1', 'COL2', 'COL3', 'COL4', 'ACTIVE',
        'FINANCE_NOTE', 'FINANCE_BALANCE'],
      dateColumns: ['SERVICE_DATE'],
      attendanceDates: false,
      // 五個數字欄全部純文字：實際內容有 `$6.42`、`$3,491.40`、`--`。
      plainTextColumns: ['COL1', 'COL2', 'COL3', 'COL4', 'TITLE_OVERRIDE', 'FINANCE_NOTE', 'FINANCE_BALANCE'],
      nightlySort: true,
      wrapColumns: [{ key: 'ROW_LABEL', width: 220 }],
      activeKey: 'ACTIVE',
      note: '一期可以有兩個報告：綜合收支（「欄一」至「欄四」全部填）與特殊海外奉獻及慈惠基金（只填「欄一」「欄二」）。'
        + '每個報告的第一行填「報告標題」（照週報要印的字）；同一個報告其餘各行的「報告標題」留空。'
        + '「報告標題」留空時用系統預設標題（月份＝這個主日的上一個月）；標題含「特殊海外」或「慈惠」就當作特殊海外奉獻及慈惠基金。'
        + '「附註」「銀行結餘」填在那個報告其中一行就可以（照週報要印的整句填，例如「截至5月份/2026 銀行結餘：$123,456。」）。'
        + '數字欄全部為純文字，可以直接輸入 $6.42、--。系統每日清晨按主日日期、次序自動排列一次。'
    },
    {
      tabName: '崇拜人數',
      headers: [
        '崇拜日期',
        '英語堂崇拜', '粵語堂東區崇拜', '粵語堂北岸崇拜', '華語堂崇拜',
        '英語堂祈禱會', '粵語堂東區祈禱會', '粵語堂北岸祈禱會', '華語堂祈禱會',
        '英語堂兒童', '粵語堂東區兒童', '粵語堂北岸兒童', '華語堂兒童',
        // 2026-11-02（Ivan）：合堂主日（宣教月、浸禮、堂慶三堂聯合）那一日只填這三格，十二格留空。
        //    2026-11-03：「崇拜人數」改回一個崇拜日期一行，這三格是「有效」之前的最後三欄（第 N 至 P 欄）。
        '合堂崇拜', '合堂祈禱會', '合堂兒童',
        '有效'
      ],
      // ⚠️ 機器鍵沿用週報系統現有嘅 ATT_* 十二個鍵，次序一致——下一輪匯入
      // 就唔使任何對照表（多一層對照就多一個會唔同步嘅地方）。
      keys: [
        'SERVICE_DATE',
        'ATT_ENG_WORSHIP', 'ATT_CANE_WORSHIP', 'ATT_CANN_WORSHIP', 'ATT_MAN_WORSHIP',
        'ATT_ENG_PRAYER', 'ATT_CANE_PRAYER', 'ATT_CANN_PRAYER', 'ATT_MAN_PRAYER',
        'ATT_ENG_CHILD', 'ATT_CANE_CHILD', 'ATT_CANN_CHILD', 'ATT_MAN_CHILD',
        'ATT_COMB_WORSHIP', 'ATT_COMB_PRAYER', 'ATT_COMB_CHILD',
        'ACTIVE'
      ],
      // 2026-11-02：2026-10-30 之前「一個崇拜日期一行」分頁第 2 行的機器鍵（凍結，認出舊版與讀舊版資料用）。
      //    合堂三格是之後才加的，那時的分頁沒有那三欄（「有效」在第 N 欄）。
      legacyRowKeys: [
        'SERVICE_DATE',
        'ATT_ENG_WORSHIP', 'ATT_CANE_WORSHIP', 'ATT_CANN_WORSHIP', 'ATT_MAN_WORSHIP',
        'ATT_ENG_PRAYER', 'ATT_CANE_PRAYER', 'ATT_CANN_PRAYER', 'ATT_MAN_PRAYER',
        'ATT_ENG_CHILD', 'ATT_CANE_CHILD', 'ATT_CANN_CHILD', 'ATT_MAN_CHILD',
        'ACTIVE'
      ],
      dateColumns: ['SERVICE_DATE'],
      // 2026-10-30（Ivan）：每一個崇拜日期一行，由系統預先開好、日期鎖住（v4，src/ContentSheetV4.gs）。
      //    同日曾經改為日子橫放（第 1 行是日期、每一日一欄）；2026-11-03（Ivan）決定改回一個崇拜日期一行，
      //    與家事報告、代禱事項一致。`formerlyTransposed`＝這張分頁可能仍然是 2026-10-30 至 11-03 建的橫放版面：
      //    照讀（src/ContentSheetTransposed.gs），「更新本季內容表…」先預覽再改回一個日期一行。
      oneRowPerDate: true,
      formerlyTransposed: true,
      // ⚠️ 崇拜人數填嘅係**崇拜當日**，唔係週報日期。週報自己會搵「該主日
      // 減七天」嗰一行。所以下拉要額外加該季第一個主日之前七天嗰個日期，
      // 否則該季第一期嘅人數無處可填。
      attendanceDates: true,
      plainTextColumns: [
        'ATT_ENG_WORSHIP', 'ATT_CANE_WORSHIP', 'ATT_CANN_WORSHIP', 'ATT_MAN_WORSHIP',
        'ATT_ENG_PRAYER', 'ATT_CANE_PRAYER', 'ATT_CANN_PRAYER', 'ATT_MAN_PRAYER',
        'ATT_ENG_CHILD', 'ATT_CANE_CHILD', 'ATT_CANN_CHILD', 'ATT_MAN_CHILD',
        'ATT_COMB_WORSHIP', 'ATT_COMB_PRAYER', 'ATT_COMB_CHILD'
      ],
      wrapColumns: [],
      activeKey: 'ACTIVE',
      note: '⚠️ 「崇拜日期」是崇拜當日，並非週報那一個主日——週報會自動對應到「崇拜日期加七天」那一期。'
        + '每個崇拜日期已經預先開好一行（日期欄鎖住，不可以插入行），請直接在那一行填十二格人數。'
        + '合堂主日（三堂聯合崇拜）那一行只填最後的合堂三格（合堂崇拜、合堂祈禱會、合堂兒童），其餘留空；'
        + '週報那一期就只印一欄「合堂」。'
        + '全部格為純文字，可以輸入「--」、「前:5 / 後:120」。'
    }
  ];
}

/**
 * 用途：「崇拜程序」分頁定義（v3，2026-10-26）——一個主日一行。由 `contentSheetTabDefs_()` 放在第一張。
 *
 *   v3 與 v2 的分別（Ivan 測試結果 A）：
 *     - 序樂、宣召出處、宣召經文、讀經經文、證道講題、回應詩歌、詩歌頌讚、詩班曲名，加上新加的
 *       「詩班項目名稱」，九欄**只可以在這裏填**（填寫介面只顯示，見 CONTENT_SHEET_READONLY_FIELDS）；
 *     - 浸禮副框六欄**拿走**，改為只在填寫介面填（v2 的第 L 至 Q 欄，「更新本季內容表」時先把資料搬入
 *       週報，再刪走那六欄，見 src/ContentSheetMigrateV3.gs）。
 *
 *   欄位次序：v1 原有七欄位置不變，之後是 v2 的四欄（序樂、宣召出處、宣召經文、詩歌頌讚），第 12 欄是
 *   v3 新加的「詩班項目名稱」——匯入按位置讀，新欄只可以加在最後（決定 6，方案 A）。中文標題由
 *   `COLUMNS.BULLETIN_WEEKS` 衍生，不另抄一份。
 *
 *   純文字欄只列 v1 之後加的欄（建立或移轉時那幾欄是空白的）。原有四欄不列：已有內容的格改成純文字，
 *   被試算表轉成時間的值（例如「3:16」）會變成一個數字，匯入就會靜靜寫入那個數字；保持原狀的話
 *   匯入讀到日期／時間會略過並警告（`classifyContentTypeIssues_()`）。系統自己寫入這一張分頁時
 *   一律先把那一格設成純文字。
 * Args: （無）
 * Returns:
 *   {Object} 形狀同 `contentSheetTabDefs_()` 其中一項。
 * Raises:
 *   （無）
 */
function contentSheetWorshipTabDefV3_() {
  var v1 = legacyWorshipTabDefV1_();
  var addedKeys = ['PRELUDE', 'CALL_REF', 'CALL_TEXT', 'HYMN_PRAISE', 'CHOIR_LABEL'];
  var weekKeys = COLUMNS.BULLETIN_WEEKS.keys;
  var weekHeaders = COLUMNS.BULLETIN_WEEKS.headers;
  var addedHeaders = addedKeys.map(function (key) { return weekHeaders[weekKeys.indexOf(key)]; });
  return {
    tabName: '崇拜程序',
    headers: v1.headers.concat(addedHeaders),
    keys: v1.keys.concat(addedKeys),
    dateColumns: ['SERVICE_DATE'],
    attendanceDates: false,
    plainTextColumns: addedKeys.slice(),
    wrapColumns: [
      { key: 'SERMON_TITLE', width: 260 }, { key: 'NOTES', width: 260 }, { key: 'CALL_TEXT', width: 600 }
    ],
    activeKey: 'ACTIVE',
    frozenColumns: 1,
    note: '一個主日一行，每個主日已經預先開好一行，請直接修改，不要另加一行。'
      + '「讀經經文」是經文出處（例如「約翰福音 3:16」），不是讀經的人——讀經那位肢體由職事表決定。'
      + '序樂留空時週報印預設序樂；詩班曲名留空時週報那一行整行不會出現；'
      + '「詩班項目名稱」是程序表詩班那一行左邊的名稱（例如「詩班獻唱」），留空就用範本預設值。'
      + '這一張的各欄只可以在這裏填，填寫介面只會顯示；改好之後請在填寫介面按「重新匯入」。'
      + '浸禮合堂副框（浸禮主禮、受浸肢體等）改在填寫介面填，不在這裏。'
  };
}

/**
 * 用途：2026-10-30（Ivan，示範之後）：「崇拜程序」分頁定義 v4——只留讀經經文、證道講題、回應詩歌，加備註；
 *   拿走「有效」（一個主日一行，由系統預先開好，日期欄鎖住、不可以插入行）。序樂、宣召出處、宣召經文、
 *   詩歌頌讚、詩班曲名、詩班項目名稱六欄搬回填寫介面填。
 *
 *   舊版（v3，十二欄）由「更新本季內容表」轉成 v4：六欄的值先搬入週報，舊分頁改名「崇拜程序（舊版 v3，已停用）」
 *   保留不刪，再建一張新的 v4 分頁（src/ContentSheetV4.gs）。v1、v2 先經原有的移轉變成 v3（用凍結的
 *   `contentSheetWorshipTabDefV3_()`），再轉成 v4。
 * Args: （無）
 * Returns:
 *   {Object} 形狀同 `contentSheetTabDefs_()` 其中一項，另有 `oneRowPerDate:true`。
 * Raises:
 *   （無）
 */
function contentSheetWorshipTabDef_() {
  var keys = ['SERVICE_DATE', 'SCRIPTURE_REF', 'SERMON_TITLE', 'RESPONSE_HYMN', 'NOTES'];
  var v1 = legacyWorshipTabDefV1_();
  return {
    tabName: '崇拜程序',
    headers: keys.map(function (k) { return v1.headers[v1.keys.indexOf(k)]; }),
    keys: keys,
    dateColumns: ['SERVICE_DATE'],
    attendanceDates: false,
    // v4 的分頁一律由系統新建，四欄都可以先設純文字（「3:16」不會被轉成時間）。
    plainTextColumns: ['SCRIPTURE_REF', 'SERMON_TITLE', 'RESPONSE_HYMN', 'NOTES'],
    wrapColumns: [{ key: 'SERMON_TITLE', width: 260 }, { key: 'NOTES', width: 260 }],
    activeKey: '',
    frozenColumns: 1,
    oneRowPerDate: true,
    note: '一個主日一行，每個主日已經預先開好一行（日期欄鎖住，不可以插入行），請直接修改那一行。'
      + '「讀經經文」是經文出處（例如「約翰福音 3:16」），不是讀經的人——讀經那位肢體由職事表決定。'
      + '序樂、宣召、詩歌頌讚、詩班等改在週報系統的填寫介面填。'
      + '「備註」只供這裏留言，不會印在週報。'
      + '改好之後，系統定時自動更新之後的週報（間隔見「_說明」）；幹事打開填寫介面亦會即時更新。'
  };
}

/**
 * 用途：v3「崇拜程序」的十二個機器鍵（凍結）。v4 轉換時用來認出「這一份仍然是 v3」。
 * Args: （無）
 * Returns:
 *   {string[]}
 * Raises:
 *   （無）
 */
function contentSheetWorshipKeysV3_() {
  return contentSheetWorshipTabDefV3_().keys.slice();
}

/**
 * 用途：v3「家事報告」「代禱事項」的欄位次序（凍結）。v4 把「連續到」「有效」搬到 B、C 欄；轉換時用來認出舊次序。
 * Args:
 *   tabName {string} 「家事報告」或「代禱事項」。
 * Returns:
 *   {?string[]} 其他分頁回 `null`。
 * Raises:
 *   （無）
 */
function contentSheetListKeysV3_(tabName) {
  if (tabName === '家事報告') return ['SERVICE_DATE', 'SEQ_NO', 'TEXT', 'REPEAT_UNTIL', 'ACTIVE', 'SOURCE', 'SOURCE_SNAPSHOT'];
  if (tabName === '代禱事項') return ['SERVICE_DATE', 'SEQ_NO', 'TEXT', 'REPEAT_UNTIL', 'ACTIVE'];
  return null;
}

/**
 * 用途：v2「崇拜程序」分頁的機器鍵（十七欄，第 L 至 Q 欄是浸禮副框六欄），凍結。v3 移轉時用來認出
 *   「這一份仍然是 v2」（第 2 行頭十七格完全相同）。內容以後不可以再改。
 * Args: （無）
 * Returns:
 *   {string[]}
 * Raises:
 *   （無）
 */
function contentSheetWorshipKeysV2_() {
  return [
    'SERVICE_DATE', 'SCRIPTURE_REF', 'SERMON_TITLE', 'RESPONSE_HYMN', 'CHOIR_TITLE', 'ACTIVE', 'NOTES',
    'PRELUDE', 'CALL_REF', 'CALL_TEXT', 'HYMN_PRAISE',
    'BAPTISM_OFFICIANT', 'MEMBERSHIP_OFFICIANT', 'CHILD_DEDICATION_OFFICIANT',
    'BAPTISM_MEMBERS', 'MEMBERSHIP_MEMBERS', 'CHILD_DEDICATION_CHILDREN'
  ];
}

/**
 * 用途：v1「崇拜程序」分頁（七欄）的定義，凍結。v2 的頭七欄就是這七欄；移轉時用來判斷
 *   「第 2 行仍然是 v1」。寫成函式延遲求值（事故一），內容以後不可以再改。
 * Args: （無）
 * Returns:
 *   {{tabName:string, headers:string[], keys:string[]}}
 * Raises:
 *   （無）
 */
function legacyWorshipTabDefV1_() {
  return {
    tabName: '崇拜程序',
    headers: ['主日日期', '讀經經文', '證道講題', '回應詩歌', '詩班曲名', '有效', '備註'],
    keys: ['SERVICE_DATE', 'SCRIPTURE_REF', 'SERMON_TITLE', 'RESPONSE_HYMN', 'CHOIR_TITLE', 'ACTIVE', 'NOTES']
  };
}

/** 已併入「崇拜程序」的舊分頁改名時加的字尾（決定 14）。 */
var CONTENT_SHEET_RETIRED_TAB_SUFFIX_ = '（已停用）';

/**
 * 用途：v1 兩張已併入「崇拜程序」的舊分頁（宣召、浸禮合堂）的定義，凍結。移轉時按這份定義讀舊
 *   分頁（第 2 行要完全相同才讀），改名、隱藏之後亦認得出來。內容以後不可以再改。
 * Args: （無）
 * Returns:
 *   {{kind:string, tabName:string, headers:string[], keys:string[], valueKeys:string[]}[]}
 *     `kind`：`'CALL'`／`'BAPTISM'`；`valueKeys` 是要搬入崇拜程序的欄（機器鍵兩邊相同）。
 * Raises:
 *   （無）
 */
function legacyMergedTabDefs_() {
  return [
    {
      kind: 'CALL', tabName: '宣召',
      headers: ['主日日期', '宣召出處', '宣召經文', '有效'],
      keys: ['SERVICE_DATE', 'CALL_REF', 'CALL_TEXT', 'ACTIVE'],
      valueKeys: ['CALL_REF', 'CALL_TEXT']
    },
    {
      kind: 'BAPTISM', tabName: '浸禮合堂',
      headers: ['主日日期', '浸禮主禮', '入會禮主禮', '孩童奉獻禮主禮', '受浸肢體', '入會肢體', '奉獻孩童', '有效', '備註'],
      keys: ['SERVICE_DATE', 'BAPTISM_OFFICIANT', 'MEMBERSHIP_OFFICIANT', 'CHILD_DEDICATION_OFFICIANT',
        'BAPTISM_MEMBERS', 'MEMBERSHIP_MEMBERS', 'CHILD_DEDICATION_CHILDREN', 'ACTIVE', 'NOTES'],
      valueKeys: ['BAPTISM_OFFICIANT', 'MEMBERSHIP_OFFICIANT', 'CHILD_DEDICATION_OFFICIANT',
        'BAPTISM_MEMBERS', 'MEMBERSHIP_MEMBERS', 'CHILD_DEDICATION_CHILDREN']
    }
  ];
}

/**
 * 用途：內容表全部分頁嘅名稱，**次序就係實際分頁次序**（`_說明` 排第一）。
 * Args: （無）
 * Returns:
 *   {string[]}
 */
function contentSheetTabNames_() {
  return [CONTENT_SHEET_INSTRUCTIONS_TAB_].concat(
    contentSheetTabDefs_().map(function (d) { return d.tabName; })
  );
}

/**
 * 用途：解析 Config `CONTENT_SHEET_OWNERS`（格式 `分頁名稱=負責人`，逗號
 *   分隔）。純函式。
 * Args:
 *   raw {string} 原始設定值。
 * Returns:
 *   {Object<string,string>} 分頁名稱 → 負責人。格式不符嘅項目一律略過
 *     （唔拋錯——呢個係人手填嘅設定，一個打錯字唔應該令成個建立流程失敗）。
 */
function parseContentSheetOwners_(raw) {
  var out = {};
  String(raw || '').split(/[,，]/).forEach(function (part) {
    var pair = part.split('=');
    if (pair.length !== 2) return;
    var tab = pair[0].trim();
    var owner = pair[1].trim();
    if (tab && owner) out[tab] = owner;
  });
  return out;
}

/**
 * 用途：算出「崇拜人數」分頁下拉選單要用嘅日期清單——該季全部主日，
 *   **再加該季第一個主日之前七天**嗰一日。純函式。
 *
 *   ⚠️ 冇最後嗰一項嘅話，該季**第一期**週報嘅上週人數無處可填：嗰期要
 *   填嘅係上一季最後一個主日嘅人數。
 * Args:
 *   serviceDates {string[]} 該季全部主日，yyyy-MM-dd，已排序。
 * Returns:
 *   {string[]} 由細到大排序；`serviceDates` 為空時回空陣列。
 */
function contentSheetAttendanceDateOptions_(serviceDates) {
  var dates = (serviceDates || []).slice();
  if (dates.length === 0) return [];
  var firstMinus7 = addDaysToIsoDate_(dates[0], -7);
  return [firstMinus7].concat(dates);
}

/**
 * 用途：組出一張分頁凍結區下面嗰句灰色說明——分頁自己嘅說明 ＋ 負責人
 *   ＋ 截止日期。純函式。
 * Args:
 *   tabDef {Object} `contentSheetTabDefs_()` 其中一項。
 *   owners {Object<string,string>} `parseContentSheetOwners_()` 嘅輸出。
 *   deadlineNote {string} Config `CONTENT_SHEET_DEADLINE_NOTE`。
 * Returns:
 *   {string}
 */
function buildContentSheetTabNote_(tabDef, owners, deadlineNote) {
  var owner = (owners || {})[tabDef.tabName];
  var parts = [];
  parts.push('負責：' + (owner || '（未指定）'));
  if (deadlineNote) parts.push(deadlineNote);
  parts.push(tabDef.note);
  return parts.join('　｜　');
}

/**
 * 用途：組出 `_說明` 分頁的全部文字行。純函式。內容表 v2 重寫（docs/待確認事項.md 內容表 v2）：
 *   用途（填寫介面＋內容表兩處）、各分頁與負責人、「崇拜程序」一個主日一行與誰填哪幾欄、
 *   「讀經經文」不是讀經的人、填寫介面改過的格、四條規則（新增：不插入、刪除或移動欄）、
 *   家事報告不要填「熱烈歡迎來賓」、已停用的舊分頁（有才印）、本季主日、樣本、聯絡方法。
 *   全部書面語（tests/contentimport.test.js 25 有檢查）。
 * Args:
 *   input {{quarterId:string, serviceDates:string[], owners:Object<string,string>,
 *          deadlineNote:string, adminContact:string, seededSample:boolean, retiredTabs:string[]=,
 *          autoSyncMinutes:number=}}
 *     `autoSyncMinutes` 是內容表自動同步的間隔（分鐘，0 或沒有＝沒有自動同步）；
 *     `adminContact` 是幹事聯絡方法（由 Config 讀，不可以寫死）；`seededSample` 為 true 時多印一段
 *     講明首個主日那幾行是樣本；`retiredTabs` 是內容表內已停用的舊分頁名稱（沒有就不印那一段）。
 * Returns:
 *   {string[]} 一行一個元素。
 * Raises:
 *   （無）
 */
function buildContentSheetInstructionLines_(input) {
  var lines = [];
  lines.push('週報內容表　' + input.quarterId);
  lines.push('');
  lines.push('週報內容分兩處填：大部分內容在這個檔案填（講員、領詩、堂委、執事與幹事），'
    + '其餘版面設定由幹事在週報系統的填寫介面填。填妥之後，幹事會在填寫介面由內容表匯入。');
  lines.push('');

  lines.push('【各分頁與負責人】');
  contentSheetTabDefs_().forEach(function (def) {
    var owner = (input.owners || {})[def.tabName];
    lines.push('　' + def.tabName + '：' + (owner || '（未指定）'));
  });
  lines.push('');

  lines.push('【截止日期】');
  lines.push('　' + (input.deadlineNote || '（未設定）'));
  lines.push('');

  // v4（2026-10-30）：「崇拜程序」只留三欄；序樂、宣召、詩歌頌讚、詩班改在填寫介面填。
  lines.push('【「崇拜程序」：一個主日一行】');
  lines.push('　每個主日已經預先開好一行，請直接修改那一行，不要另加一行（日期欄已經鎖住，亦不可以插入行）。');
  lines.push('　講員：填「讀經經文」與「證道講題」。多數講員已經有權限，可以自己開這個檔案填；');
  lines.push('　　沒有權限的，請把讀經經文與講題交給幹事代填。');
  lines.push('　領詩：填「回應詩歌」。');
  lines.push('　序樂、宣召、詩歌頌讚、詩班曲名與詩班項目名稱不在這裏填：由幹事在週報系統的填寫介面填，');
  lines.push('　　領詩與詩班負責人請把資料交給幹事。');
  lines.push('　「誦讀」不在這裏填：由幹事在填寫介面處理（留空＝按月份自動選）。');
  lines.push('　浸禮合堂副框（浸禮主禮、受浸肢體等）不在這裏填：由幹事在填寫介面填。');
  lines.push('');

  lines.push('【「讀經經文」不是讀經的人】');
  lines.push('　「讀經經文」填經文出處（例如「約翰福音 3:16」）。讀經那位肢體由職事表決定，');
  lines.push('　在週報的事奉框顯示為「讀經」，不在這裏填。');
  lines.push('');

  lines.push('【「崇拜人數」：一個崇拜日期一行】');
  lines.push('　每個崇拜日期（主日之前一個星期）已經預先開好一行，請直接填那一行的十二格人數；人數會登在之後一個主日的週報。');
  lines.push('　合堂主日（三堂聯合崇拜）那一行只填最後的合堂三格（合堂崇拜、合堂祈禱會、合堂兒童），其餘留空；');
  lines.push('　　之後一個主日的週報就只印一欄「合堂」。');
  lines.push('　日期欄鎖住，不可以插入或刪除行。');
  lines.push('');

  // v3（2026-10-26）：「崇拜程序」各欄只可以在這裏填，填寫介面只顯示。
  // 2026-10-30：內容表改了之後由系統定時自動匯入（Config CONTENT_AUTO_SYNC_MINUTES）。
  lines.push('【改了之後】');
  lines.push('　這個檔案的內容只可以在這裏改，週報填寫介面只會顯示。');
  var syncMinutes = Number(input.autoSyncMinutes) || 0;
  if (syncMinutes > 0) {
    lines.push('　改好之後，系統大約每 ' + syncMinutes + ' 分鐘檢查一次，有改動就自動更新之後的週報；');
    lines.push('　幹事打開填寫介面時亦會即時更新。');
  } else {
    lines.push('　改好之後，幹事打開填寫介面時會自動更新；亦可以在填寫介面按「重新匯入」。');
  }
  lines.push('');

  lines.push('【四條規則，請務必遵守】');
  lines.push('　1. 請勿刪除任何一行。不需要的一行，請將「有效」改為 FALSE，');
  lines.push('　   不要整行刪去——刪去之後，系統無法對照之前匯入過的內容。「有效」留空＝TRUE。');
  lines.push('　2. 請勿修改第 1、2 行。第 1 行是中文標題，第 2 行是系統使用的代號；');
  lines.push('　   任何一格被改動，整份內容表都會無法匯入。資料請由第 3 行開始填寫。');
  lines.push('　3. 日期只可以用下拉選單選擇。手動輸入的日期系統無法辨識，會被拒絕。');
  lines.push('　4. 請勿插入、刪除或移動欄。系統按欄位位置讀，欄的位置一變，整份內容表都會無法匯入。');
  lines.push('');

  lines.push('【財政報告：兩款報告】');
  lines.push('　綜合收支：「欄一」至「欄四」全部填。特殊海外奉獻及慈惠基金：只填「欄一」「欄二」。兩款可以在同一個主日。');
  lines.push('　每個報告的第一行填「報告標題」（照週報要印的字），其餘各行留空；留空＝用系統預設標題。');
  lines.push('　「附註」「銀行結餘」填在那個報告其中一行，照週報要印的整句填。');
  lines.push('');

  lines.push('【家事報告、代禱事項、財政報告：次序與排列】');
  lines.push('　新的一項加在最底的空行就可以，不用插入行。系統每日清晨會按主日日期、次序自動排好。');
  lines.push('　「次序」可以留空：留空的排在有次序的後面；幹事可以在填寫介面拖動，改這一個主日的次序。');
  lines.push('');

  // ⚠️ R-047：「熱烈歡迎來賓」那一句**三個 Word 範本本身已經硬寫住**，
  //    位置固定、無編號。在家事報告再填一次就會印兩次——2026-09-08 兩次
  //    實測都中招。
  lines.push('【家事報告：有一句不要填】');
  lines.push('　「熱烈歡迎來賓，請留下姓名、通訊地址和電話以便聯絡。」');
  lines.push('　這一句週報範本已經印住（在家事報告上面，沒有編號），請不要再填一次。');
  lines.push('　填了的話，同一句會在同一頁出現兩次。');
  lines.push('');

  var retired = input.retiredTabs || [];
  // v4（2026-10-30）：重新整理之前的舊分頁（「崇拜程序（舊版 v3，已停用）」等）另外一句。
  var v4Bases = [CONTENT_SHEET_V4_WORSHIP_RETIRED_BASE_, CONTENT_SHEET_V4_WORSHIP_RESHAPE_BASE_,
    CONTENT_SHEET_V4_ATTENDANCE_RESHAPE_BASE_];
  var isV4Retired = function (name) { return v4Bases.some(function (b) { return name.indexOf(b) === 0; }); };
  var mergedRetired = retired.filter(function (name) { return !isV4Retired(name); });
  var v4Retired = retired.filter(isV4Retired);
  if (retired.length > 0) {
    lines.push('【已停用的舊分頁】');
    if (mergedRetired.length > 0) {
      lines.push('　' + mergedRetired.map(function (name) { return '「' + name + '」'; }).join('')
        + '已經隱藏，資料已經搬走（宣召搬入「崇拜程序」，浸禮合堂搬入週報填寫介面），請不要再填。分頁保留只作記錄，沒有刪除。');
    }
    if (v4Retired.length > 0) {
      lines.push('　' + v4Retired.map(function (name) { return '「' + name + '」'; }).join('')
        + '是重新整理之前的分頁，已經隱藏，請不要再填（序樂、宣召、詩歌頌讚、詩班的值已經搬入週報）。分頁保留只作記錄，沒有刪除。');
    }
    lines.push('');
  }

  lines.push('【本季主日（共 ' + (input.serviceDates || []).length + ' 個）】');
  (input.serviceDates || []).forEach(function (d) { lines.push('　' + d); });
  lines.push('');

  if (input.seededSample) {
    lines.push('【關於首個主日的幾行資料】');
    lines.push('　首個主日開頭寫著「示範行（有效＝FALSE，不會印出）」的幾行只用來示範格式與長度，「有效」是 FALSE，');
    lines.push('　不會匯入週報，亦不會印出。要用的話，另加一行照樣填；示範行可以留着，不用刪。');
    lines.push('');
  }

  lines.push('【如有疑問，請聯絡】');
  lines.push('　' + (input.adminContact || '把這個檔案分享給你的同工'));

  return lines;
}

/** 2026-11-02：示範行每一行開頭的一句（示範行「有效」＝FALSE，不會匯入、不會印）。 */
var CONTENT_SHEET_SAMPLE_PREFIX_ = '示範行（有效＝FALSE，不會印出）：';

/**
 * 用途：組出「建立內容表時預填嘅樣本資料」。純函式。
 *
 *   ⚠️ 樣本一律填喺**該季第一個主日**。2026-11-02 起「有效」全部 `FALSE`（以前是 `TRUE`，示範行被匯入真週報），
 *   每一行開頭寫「示範行（有效＝FALSE，不會印出）」；格式照樣看得到。`_說明` 會註明嗰幾行係示範行。
 *
 *   ⚠️ 樣本內容係**通用嘅教會用語**，冇任何真實姓名、電郵、日期——本 repo
 *   會公開上 GitHub（見 Constants.gs 檔頭嘅硬規則）。
 * Args:
 *   serviceDates {string[]} 該季全部主日，yyyy-MM-dd，已排序。
 * Returns:
 *   {Object<string,Object[]>} 分頁名稱 → 資料列陣列（以機器鍵為 key）。
 *     `serviceDates` 為空時回空物件。
 */
function buildContentSheetSampleRows_(serviceDates) {
  var dates = (serviceDates || []).slice();
  if (dates.length === 0) return {};

  var first = dates[0];
  // 「連續到」示範連登四週：冇咁多個主日就用最後嗰個，唔好指去一個唔存在嘅日期。
  var fourth = dates.length >= 4 ? dates[3] : dates[dates.length - 1];
  var attendanceDate = addDaysToIsoDate_(first, -7);

  var rows = {};
  // 2026-11-02：示範行一律「有效」＝FALSE（以前是 TRUE，2027-01-03 那一期把示範行匯入了真週報）。內容照樣看得到格式，
  //    但不會匯入、不會印；每一行開頭講明。
  var SAMPLE_PREFIX = CONTENT_SHEET_SAMPLE_PREFIX_;

  // ⚠️ R-047：第一行本來播種住「熱烈歡迎來賓，請留下姓名、通訊地址和
  //    電話以便聯絡。」——而**三個 Word 範本本身已經硬寫住同一句**
  //    （無編號，固定位置）。結果每一期都印兩次，2026-09-08 兩次實測都
  //    中招。
  //
  //    真正成因不是「幹事自然會填」，是**系統自己幫佢填咗**。所以只在
  //    `_說明` 寫「不要再填」是沒有用的——一定要把這一行換走，那才是唯一
  //    真正解決問題的一步。
  rows['家事報告'] = [
    {
      SERVICE_DATE: first, SEQ_NO: 10, ACTIVE: false, REPEAT_UNTIL: '',
      TEXT: SAMPLE_PREFIX + '差傳部主日下午二時舉行祈禱會，'
        + '地點：副堂，歡迎各位弟兄姊妹參加。'
    },
    {
      SERVICE_DATE: first, SEQ_NO: 20, ACTIVE: false, REPEAT_UNTIL: '',
      TEXT: SAMPLE_PREFIX + '關顧部於下主日舉辦愛筵，請大家到司事枱報名，今天截止報名，歡迎會眾踴躍參加，'
        + '在這家裡共享午餐，分享主愛。費用：自由奉獻。注意：請自備餐具！'
    },
    {
      SERVICE_DATE: first, SEQ_NO: 30, ACTIVE: false, REPEAT_UNTIL: fourth,
      TEXT: SAMPLE_PREFIX + '主日學課程：《信徒關係建立：個人》。日期：主日早上9:15 – 10:15（共4堂）；'
        + '導師：林立文牧師；對象：所有信徒。'
    }
  ];

  rows['代禱事項'] = [
    {
      SERVICE_DATE: first, SEQ_NO: 10, ACTIVE: false, REPEAT_UNTIL: '',
      TEXT: SAMPLE_PREFIX + '為各堂申請浸禮、入會、轉會及孩童奉獻禮的肢體禱告，求主堅固他們的信心，'
        + '使他們更明白這些屬靈禮儀的意義，甘心將自己及兒女獻上歸主。'
    },
    {
      SERVICE_DATE: first, SEQ_NO: 20, ACTIVE: false, REPEAT_UNTIL: '',
      TEXT: SAMPLE_PREFIX + '為身心靈軟弱的肢體禱告，求主施恩醫治，賜下平安與力量。'
    }
  ];

  rows['崇拜人數'] = [{
    SERVICE_DATE: attendanceDate, ACTIVE: false,
    ATT_ENG_WORSHIP: '57', ATT_CANE_WORSHIP: '156', ATT_CANN_WORSHIP: '25', ATT_MAN_WORSHIP: '43',
    ATT_ENG_PRAYER: '--', ATT_CANE_PRAYER: '8', ATT_CANN_PRAYER: '5', ATT_MAN_PRAYER: '15',
    ATT_ENG_CHILD: '27', ATT_CANE_CHILD: '--', ATT_CANN_CHILD: '5', ATT_MAN_CHILD: '10'
  }];

  // 內容表 v2（決定 12）：不再預填宣召樣本——宣召併入「崇拜程序」之後，樣本行會被匯入真週報，
  //    而且會令那個主日多一行，與系統預先開好的那一行重複。

  rows['財政報告'] = [
    {
      SERVICE_DATE: first, SEQ_NO: 10, ACTIVE: false, TITLE_OVERRIDE: '',
      ROW_LABEL: SAMPLE_PREFIX + '奉獻收入', COL1: '42,150', COL2: '380,220', COL3: '375,000', COL4: '500,000'
    },
    {
      SERVICE_DATE: first, SEQ_NO: 20, ACTIVE: false, TITLE_OVERRIDE: '',
      ROW_LABEL: SAMPLE_PREFIX + '支出總額', COL1: '38,900', COL2: '352,110', COL3: '360,000', COL4: '480,000'
    }
  ];

  rows['團契聚會'] = [];

  return rows;
}

/**
 * 用途：把內容表檔名樣式（Config `CONTENT_SHEET_NAME_PATTERN`）內嘅
 *   `{{QUARTER_ID}}` 換成實際季度。純函式。
 * Args:
 *   pattern {string} 樣式字串。
 *   quarterId {string} 季度 ID。
 * Returns:
 *   {string} 樣式為空時退回 `週報內容_<季度>`，唔會回一個空檔名。
 */
function buildContentSheetFileName_(pattern, quarterId) {
  var raw = String(pattern || '').trim();
  if (!raw) raw = '週報內容_{{QUARTER_ID}}';
  return raw.split('{{QUARTER_ID}}').join(String(quarterId || ''));
}

// =====================================================================
// ContentSheets 登記表（喺週報試算表）
// =====================================================================

/**
 * 用途：喺 `ContentSheets` 揾指定季度嗰一行。
 * Args:
 *   quarterId {string} 季度 ID。
 * Returns:
 *   {?Object} 找到嘅資料列（`ACTIVE` 唔係 true 嗰啲一律當冇）；冇就回 `null`。
 */
function findContentSheetRow_(quarterId) {
  var row = findRegisteredContentSheetRow_(quarterId);
  // 獨立審查 C-04：建立未完成的內容表一律當作未有（匯入、同步、邀請信等都不理它）。
  return row && !isContentSheetRowIncomplete_(row) ? row : null;
}

/**
 * 用途：`ContentSheets` 指定季度有效的一行，**包括建立未完成的**。只有建立內容表與講明狀態的地方要用；
 *   其他地方一律用 `findContentSheetRow_()`。
 * Args:
 *   quarterId {string} 季度 ID。
 * Returns:
 *   {?Object} 沒有就回 `null`。
 */
function findRegisteredContentSheetRow_(quarterId) {
  var target = String(quarterId || '').trim();
  if (!target) return null;
  var matches = readSheet_(SHEETS.CONTENT_SHEETS).filter(function (r) {
    return String(r.QUARTER_ID || '').trim() === target && r.ACTIVE === true;
  });
  return matches.length > 0 ? matches[matches.length - 1] : null;
}

/** 獨立審查 C-04：「內容表建立未完成」的指令碼屬性鍵前綴（後接季度 ID，值是內容表檔案 ID，沒有時限）。 */
var CONTENT_SHEET_INCOMPLETE_PREFIX_ = 'CONTENT_SHEET_INCOMPLETE_';

/**
 * 用途：讀「建立未完成」的記號。讀不到時原樣拋出——當作「已完成」的話，空白的內容表會匯入週報。
 * Args:
 *   quarterId {string} 季度 ID。
 * Returns:
 *   {string} 未完成的內容表檔案 ID；沒有就空字串。
 */
function readContentSheetIncompleteFileId_(quarterId) {
  var key = CONTENT_SHEET_INCOMPLETE_PREFIX_ + String(quarterId || '').trim();
  return String(PropertiesService.getScriptProperties().getProperty(key) || '').trim();
}

/** 用途：記下「這一季的內容表建立未完成」。 */
function markContentSheetIncomplete_(quarterId, fileId) {
  PropertiesService.getScriptProperties()
    .setProperty(CONTENT_SHEET_INCOMPLETE_PREFIX_ + String(quarterId || '').trim(), String(fileId || '').trim());
}

/** 用途：建立的全部步驟完成（或者記號已經作廢），清除「建立未完成」。 */
function clearContentSheetIncomplete_(quarterId) {
  PropertiesService.getScriptProperties()
    .deleteProperty(CONTENT_SHEET_INCOMPLETE_PREFIX_ + String(quarterId || '').trim());
}

/**
 * 用途：`ContentSheets` 這一行的檔案是不是仍然建立未完成。
 * Args:
 *   row {Object} `ContentSheets` 一行。
 * Returns:
 *   {boolean}
 */
function isContentSheetRowIncomplete_(row) {
  var pending = readContentSheetIncompleteFileId_(row && row.QUARTER_ID);
  return pending !== '' && pending === String((row && row.FILE_ID) || '').trim();
}

/** 用途：這一季是不是有一份登記了、但建立未完成的內容表。 */
function isContentSheetCreationIncomplete_(quarterId) {
  var row = findRegisteredContentSheetRow_(quarterId);
  return Boolean(row) && isContentSheetRowIncomplete_(row);
}

/** 用途：「內容表未建立完成」的說明（各個入口共用一句）。純函式。 */
function contentSheetIncompleteMessage_(quarterId) {
  return '季度「' + quarterId + '」的內容表未建立完成，請再按一次建立（會用同一個檔案補做，不會另建新檔）。';
}

/**
 * 用途：喺 `ContentSheets` 新增一行（建立咗新內容表之後）。
 * Args:
 *   entry {{quarterId:string, fileId:string, fileUrl:string}}
 * Returns:
 *   {void}
 */
function appendContentSheetRow_(entry) {
  writeSheet_(SHEETS.CONTENT_SHEETS, [{
    QUARTER_ID: sanitizeCellText_(entry.quarterId),
    FILE_ID: sanitizeCellText_(entry.fileId),
    FILE_URL: sanitizeCellText_(entry.fileUrl),
    CREATED_AT: new Date(),
    LAST_IMPORTED_AT: '',
    INVITE_SENT_AT: '',
    ACTIVE: true
  }]);
}

/**
 * 用途：更新 `ContentSheets` 指定季度嗰一行嘅其中一個日期欄。
 *
 *   ⚠️ 用 `getRange().setValue()` 逐格寫，唔係整張重寫——呢張表可能同時
 *   有幾季嘅記錄，整張重寫會有覆蓋別人嘅風險。
 * Args:
 *   quarterId {string} 季度 ID。
 *   fieldKey {string} 要更新嘅機器鍵（例如 `'INVITE_SENT_AT'`）。
 *   value {*} 新值。
 * Returns:
 *   {boolean} 有冇真係揾到嗰一行並寫入。
 */
function updateContentSheetField_(quarterId, fieldKey, value) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEETS.CONTENT_SHEETS);
  if (!sheet) return false;

  var def = COLUMNS.CONTENT_SHEETS;
  var quarterCol = def.keys.indexOf('QUARTER_ID') + 1;
  var targetCol = def.keys.indexOf(fieldKey) + 1;
  if (quarterCol <= 0 || targetCol <= 0) return false;

  var lastRow = sheet.getLastRow();
  if (lastRow < CONTENT_SHEET_FIRST_DATA_ROW_) return false;

  var target = String(quarterId || '').trim();
  var values = sheet.getRange(CONTENT_SHEET_FIRST_DATA_ROW_, quarterCol,
    lastRow - CONTENT_SHEET_HEADER_ROWS_, 1).getValues();

  var activeValues = sheet.getRange(CONTENT_SHEET_FIRST_DATA_ROW_, def.keys.indexOf('ACTIVE') + 1,
    lastRow - CONTENT_SHEET_HEADER_ROWS_, 1).getValues();

  // 獨立審查 C-11：與 pickContentSheetRow_() 同一個定義——有效的優先，沒有有效的才用最後一行。
  var lastAny = -1;
  var lastActive = -1;
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0] || '').trim() !== target) continue;
    lastAny = i;
    if (normalizeBoolean_(activeValues[i][0]) === true) lastActive = i;
  }
  var pick = lastActive !== -1 ? lastActive : lastAny;
  if (pick === -1) return false;
  sheet.getRange(CONTENT_SHEET_FIRST_DATA_ROW_ + pick, targetCol).setValue(value);
  return true;
}

/**
 * 用途：同一季有多過一行時，選哪一行：有效的優先（多過一行就最後一行），沒有有效的才用最後一行。純函式。
 * Args:
 *   rows {Object[]} `ContentSheets` 的資料行　quarterId {string}
 * Returns:
 *   {?Object}
 */
function pickContentSheetRow_(rows, quarterId) {
  var target = String(quarterId || '').trim();
  if (!target) return null;
  var matches = (rows || []).filter(function (r) { return String(r.QUARTER_ID || '').trim() === target; });
  var active = matches.filter(function (r) { return r.ACTIVE === true; });
  return active[active.length - 1] || matches[matches.length - 1] || null;
}

// =====================================================================
// 邀請信
// =====================================================================

/**
 * 用途：組出「寄出內容表連結」邀請信嘅 HTML 內文。純函式。
 * Args:
 *   input {{quarterId:string, fileUrl:string, serviceDates:string[],
 *          owners:Object<string,string>, deadlineNote:string,
 *          churchName:string}}
 * Returns:
 *   {string} HTML。
 */
function buildContentSheetInviteHtml_(input) {
  function esc(s) { return escapeHtmlEmail_(String(s === null || s === undefined ? '' : s)); }

  var parts = [];
  parts.push('<p>各位主內肢體：</p>');
  parts.push('<p>平安！' + esc(input.quarterId) + ' 季度的週報內容表已經建立，'
    + '敬請各位在截止日期之前填妥自己負責的分頁。</p>');

  parts.push('<p><a href="' + esc(input.fileUrl) + '" style="font-size:16px;font-weight:bold;">'
    + '➜ 開啟 ' + esc(input.quarterId) + ' 週報內容表</a></p>');

  parts.push('<h3 style="margin:1.2em 0 0.4em;">各分頁的負責人</h3>');
  parts.push('<table style="border-collapse:collapse;"><tbody>');
  contentSheetTabDefs_().forEach(function (def) {
    var owner = (input.owners || {})[def.tabName] || '（未指定）';
    parts.push('<tr>'
      + '<td style="border:1px solid #ccc;padding:4px 10px;">' + esc(def.tabName) + '</td>'
      + '<td style="border:1px solid #ccc;padding:4px 10px;">' + esc(owner) + '</td>'
      + '</tr>');
  });
  parts.push('</tbody></table>');

  parts.push('<h3 style="margin:1.2em 0 0.4em;">截止日期</h3>');
  parts.push('<p>' + esc(input.deadlineNote || '（未設定）') + '</p>');

  parts.push('<h3 style="margin:1.2em 0 0.4em;">本季主日（共 '
    + (input.serviceDates || []).length + ' 個）</h3>');
  parts.push('<p style="font-family:monospace;">'
    + (input.serviceDates || []).map(esc).join('　') + '</p>');

  // 內容表 v2：講員改在「崇拜程序」填讀經經文與證道講題（講員表格已停用）。
  parts.push('<p>講員可以直接在「崇拜程序」分頁填讀經經文與證道講題（每個主日已經預先開好一行）；'
    + '沒有權限開這個檔案的，請交給幹事代填。</p>');

  parts.push('<p style="color:#8c231c;font-weight:bold;margin-top:1.2em;">'
    + '⚠️ 務請注意：請勿刪除任何一行（不需要的一行請將「有效」改為 FALSE）；'
    + '「崇拜程序」「崇拜人數」每個日期已經預先開好一行，請直接填那一行，不可以插入行；'
    + '請勿修改首兩行（第 1 行中文標題、第 2 行系統代號）；請勿插入、刪除或移動欄。'
    + '日期請用下拉選單選擇，手動輸入的系統無法辨識。</p>');

  parts.push('<p style="color:#666;font-size:13px;">詳細說明載於內容表第一張分頁「'
    + esc(CONTENT_SHEET_INSTRUCTIONS_TAB_) + '」。</p>');

  return parts.join('\n');
}
