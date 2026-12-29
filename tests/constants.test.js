#!/usr/bin/env node
/**
 * tests/constants.test.js
 *
 * src/Constants.gs 的結構性回歸測試：檢查 SHEETS／COLUMNS／CONFIG_KEYS／
 * DEFAULTS 彼此一致——headers／keys／types 陣列長度一致、機器鍵沒有重複、
 * ID／電郵類的 Config 預設值一律是空字串（硬規則：不可以寫死真實值）。
 *
 * 執行方式：node tests/constants.test.js
 * 離開碼：0＝全部通過　1＝有測試失敗
 */

'use strict';

const assert = require('assert');
const { loadAllSrcFilesInOrder } = require('./helpers/loadGas');
const { makeFakeSheet, makeFakeSpreadsheet } = require('./helpers/fakeSpreadsheet');

// 一律按 Apps Script 實際的載入次序（檔名字母序）載入全部 src/*.gs，
// 不要自己手動只列 Constants.gs、自選次序——見 tests/helpers/loadGas.js
// 檔頭的事故說明：Constants.gs 排第 4，第一輪就是因為測試把它排到最前面
// 才漏掉了 Bootstrap.gs 提前引用 Constants.gs 常數的 bug。
const GAS_STUBS = {
  Utilities: { formatDate: function () { return ''; } },
  Session: {
    getScriptTimeZone: function () { return 'Pacific/Auckland'; },
    getActiveUser: function () { return { getEmail: function () { return ''; } }; }
  },
  SpreadsheetApp: {},
  CacheService: {}
};
const sandbox = loadAllSrcFilesInOrder(GAS_STUBS);
const { SHEETS, COLUMNS, SHEET_ID_BY_NAME, CONFIG_KEYS, DEFAULTS, COLUMN_TYPES } = sandbox;

let pass = 0;
let fail = 0;

function assertArrayEqual(actual, expected, message) {
  assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected), message);
}

function test(name, fn) {
  try {
    fn();
    pass++;
    console.log('  ✓ ' + name);
  } catch (err) {
    fail++;
    console.log('  ✗ ' + name);
    console.log('    ' + err.message);
  }
}

const sheetIds = Object.keys(SHEETS);
const validTypes = Object.keys(COLUMN_TYPES).map(function (k) { return COLUMN_TYPES[k]; });

// =====================================================================
// SHEETS ⇄ COLUMNS 一致性
// =====================================================================

test('SHEETS 剛好定義 34 張工作表（30 ＋ R-043／R-045 的 FieldOverride ＋ 階段 2 的 WeekSnapshots ＋ 階段 3 的 SpeakerFormSubmissions ＋ AI 助手的 ChatCommandLog）', function () {
  assert.strictEqual(sheetIds.length, 34);
});

test('每個 SHEETS 的 key 在 COLUMNS 都有對應定義，且沒有多餘的 COLUMNS key', function () {
  sheetIds.forEach(function (id) {
    assert.ok(COLUMNS[id], '缺少 COLUMNS.' + id);
  });
  Object.keys(COLUMNS).forEach(function (id) {
    assert.ok(SHEETS[id], 'COLUMNS.' + id + ' 沒有對應的 SHEETS 定義');
  });
});

test('工作表名稱（SHEETS 的值）彼此不重複', function () {
  const names = sheetIds.map(function (id) { return SHEETS[id]; });
  assert.strictEqual(new Set(names).size, names.length);
});

test('SHEET_ID_BY_NAME 是 SHEETS 的正確反查表', function () {
  assert.strictEqual(Object.keys(SHEET_ID_BY_NAME).length, sheetIds.length);
  sheetIds.forEach(function (id) {
    assert.strictEqual(SHEET_ID_BY_NAME[SHEETS[id]], id);
  });
});

// =====================================================================
// 每張工作表的 headers／keys／types 陣列長度一致（本檔案的核心測試）
// =====================================================================

test('每張工作表的 headers／keys／types 陣列長度一致', function () {
  sheetIds.forEach(function (id) {
    const def = COLUMNS[id];
    assert.strictEqual(
      def.headers.length, def.keys.length,
      SHEETS[id] + '：headers(' + def.headers.length + ') 與 keys(' + def.keys.length + ') 長度不一致'
    );
    assert.strictEqual(
      def.keys.length, def.types.length,
      SHEETS[id] + '：keys(' + def.keys.length + ') 與 types(' + def.types.length + ') 長度不一致'
    );
  });
});

test('每張工作表的機器鍵（keys）內部沒有重複', function () {
  sheetIds.forEach(function (id) {
    const keys = COLUMNS[id].keys;
    assert.strictEqual(new Set(keys).size, keys.length, SHEETS[id] + '：keys 有重複');
  });
});

test('每一個型別都在 COLUMN_TYPES 的允許值之內（防止手寫字串打錯字）', function () {
  sheetIds.forEach(function (id) {
    COLUMNS[id].types.forEach(function (t, i) {
      assert.ok(
        validTypes.indexOf(t) !== -1,
        SHEETS[id] + ' 第 ' + (i + 1) + ' 欄（' + COLUMNS[id].keys[i] + '）的型別「' + t + '」不是合法的 COLUMN_TYPES 值'
      );
    });
  });
});

test('textFormatColumns（如果有）指到的機器鍵必須真的存在於該表', function () {
  sheetIds.forEach(function (id) {
    const def = COLUMNS[id];
    (def.textFormatColumns || []).forEach(function (key) {
      assert.ok(def.keys.indexOf(key) !== -1, SHEETS[id] + ' 的 textFormatColumns 提到不存在的機器鍵「' + key + '」');
    });
  });
});

test('BulletinWeeks 的 15 個人數欄（十二格＋2026-11-02 合堂三格）一律是 TEXT 型別，且都在 textFormatColumns 內', function () {
  const def = COLUMNS.BULLETIN_WEEKS;
  const attKeys = def.keys.filter(function (k) { return /^ATT_/.test(k); });
  assert.strictEqual(attKeys.length, 15, '人數欄應該剛好 15 個');
  attKeys.forEach(function (k) {
    const idx = def.keys.indexOf(k);
    assert.strictEqual(def.types[idx], 'TEXT', k + ' 必須是 TEXT 型別');
    assert.ok((def.textFormatColumns || []).indexOf(k) !== -1, k + ' 必須在 textFormatColumns 內（強制純文字格式）');
  });
});

test('Fellowships 的 MEETING_DATE／MEETING_TIME 是 TEXT 型別（不是 DATE）', function () {
  const def = COLUMNS.FELLOWSHIPS;
  ['MEETING_DATE', 'MEETING_TIME'].forEach(function (k) {
    const idx = def.keys.indexOf(k);
    assert.strictEqual(def.types[idx], 'TEXT');
  });
});

test('BulletinWeeks 剛好 62 欄（54 ＋ R-035 的 ARCHIVED ＋ v3 兩欄 ＋ 2026-10-30 崇拜類別 ＋ 2026-11-02 合堂三格 ＋ 2026-11-04 特別崇拜的家事報告等）', function () {
  // 2026-08-27 由 54 變 55：R-035 加了 ARCHIVED（已封存），同樣加在最後面。
  // v3（2026-10-26）由 55 變 57：PROGRAM_EDITS、LIST_ARRANGEMENT（這一週的程序增刪、清單次序與刪除）。
  // 2026-10-30 由 57 變 58：SERVICE_KIND（特別崇拜，src/SpecialService.gs）。
  // 2026-11-02 由 58 變 61：ATT_COMB_WORSHIP、ATT_COMB_PRAYER、ATT_COMB_CHILD（合堂主日之後那一期的一欄人數表）。
  // 2026-11-04 由 61 變 62：SPECIAL_CONTENT_SOURCE（特別崇拜的家事報告等：跟上一個主日／另外填寫）。
  assert.strictEqual(COLUMNS.BULLETIN_WEEKS.keys.length, 62);
});

test('BulletinWeeks：新欄位一律加在**最後面**（中間插欄會令既有資料整排錯開）', function () {
  const def = COLUMNS.BULLETIN_WEEKS;
  // 浸禮副框六欄 → R-036 的 ROSTER_STATUS → R-035 的 ARCHIVED → v3 兩欄 → 2026-10-30 崇拜類別 → 2026-11-02 合堂三格。
  // 次序不可以調轉。
  const expected = [
    'BAPTISM_OFFICIANT', 'MEMBERSHIP_OFFICIANT', 'CHILD_DEDICATION_OFFICIANT',
    'BAPTISM_MEMBERS', 'MEMBERSHIP_MEMBERS', 'CHILD_DEDICATION_CHILDREN',
    'ROSTER_STATUS', 'ARCHIVED', 'PROGRAM_EDITS', 'LIST_ARRANGEMENT', 'SERVICE_KIND',
    'ATT_COMB_WORSHIP', 'ATT_COMB_PRAYER', 'ATT_COMB_CHILD', 'SPECIAL_CONTENT_SOURCE'
  ];
  assert.strictEqual(JSON.stringify(def.keys.slice(-15)), JSON.stringify(expected));
  assert.strictEqual(JSON.stringify(def.headers.slice(-4)), JSON.stringify(['合堂崇拜', '合堂祈禱會', '合堂兒童', '特別崇拜的家事報告等']));
  // 除 ARCHIVED 以外一律 TEXT（多人欄位是一串用空格分隔的姓名，絕對不可以是 DATE／INT；v3 兩欄是 JSON 文字）。
  def.keys.slice(-15).filter(function (k) { return k !== 'ARCHIVED'; }).forEach(function (k) {
    assert.strictEqual(def.types[def.keys.indexOf(k)], 'TEXT', k + ' 必須是 TEXT 型別');
  });
  // ⚠️ ARCHIVED 刻意是 BOOLEAN 不是 TEXT：它只有兩個值，而且 UI 與
  //    planQuarterRetention_() 都靠 `=== true` 判斷。寫成 TEXT 的話，
  //    'FALSE' 這個字串是 truthy，整季會被當成已封存而消失。
  assert.strictEqual(def.types[def.keys.indexOf('ARCHIVED')], 'BOOLEAN');
});

test('BulletinWeeks：浸禮副框六欄的中文標題與機器鍵一一對應，沒有錯位', function () {
  const def = COLUMNS.BULLETIN_WEEKS;
  const expectedHeaders = ['浸禮主禮', '入會禮主禮', '孩童奉獻禮主禮', '受浸肢體', '入會肢體', '奉獻孩童'];
  assert.strictEqual(JSON.stringify(def.headers.slice(-15, -9)), JSON.stringify(expectedHeaders));
});

test('CONFIG_KEYS 剛好 153 個（與 DEFAULTS 一一對應）', function () {
  // 92 → 91：SEND_TARGET_OFFSET_DAYS 已廢棄（見 docs/已知bug類型.md 事故三十），
  // 已移出 CONFIG_KEYS／DEFAULTS，並加入 cleanupDeprecatedConfigKeys_() 的清單。
  // 2026-08-27 由 98 變 105：R-033 五個（PREVIEW_*）、R-032 兩個。
  // 同日再由 105 變 107：R-035 兩個（RETENTION_QUARTERS_VISIBLE、
  // CONTENT_SHEET_ARCHIVE_FOLDER_ID）。
  // 第二批階段 1：+1（OUTPUT_GROUP_BY_QUARTER，Word 按季度分資料夾）。
  // 第二批階段 2：+2（SNAPSHOT_THROTTLE_MINUTES、SNAPSHOT_LIST_LIMIT，每週版本記錄）。
  // 第二批階段 3：+16（SPEAKER_FORM_* 十五個、SPEAKER_NAME_HONORIFICS 一個，講員表格）。
  // D11：多了 SEND_ONLY_DEDUP_SEC（126 → 127）。
  // 內容表 v2：多了 SPEAKER_FORM_CLOSED_MESSAGE（講員表格停用時表格上的一句，127 → 128）。
  // v3：+5（WEBAPP_SIMULATED_TODAY、ROSTER_WEBAPP_URL、TEMPLATE_KEYWORDS_COMBINED、TEMPLATE_FILE_ID_COMBINED、
  //    AUTO_CREATE_QUARTERS，128 → 133）；獨立審查之後 +1（AUTO_CREATE_QUARTERS_LEAD_DAYS，133 → 134）。
  // 2026-10-27（職事表第八十二輪說明）：−1（ROSTER_SHEET_SPECIAL_SUNDAYS，不再讀 SpecialSundays）
  //    +3（ROSTER_NOT_A_PERSON_TEXTS、ROSTER_NOT_APPLICABLE_RULE_FLAGS、DUTY_PRINT_EMPTY_ROWS），134 → 136。
  // 2026-10-30（示範之後）：+5（WEEKLY_SEND_BULLETIN、FLOWER_THIS_WEEK_LABEL、FLOWER_NEXT_WEEK_LABEL、
  //    FLOWER_LINE_SEPARATOR、CONTENT_AUTO_SYNC_MINUTES），136 → 141。
  // 2026-10-30（第二批）：+7（CONTENT_REPEAT_UNTIL_NEXT_QUARTER_WEEKS、COMBINED_KIND_TEMPLATES、COMBINED_KIND_NAMES、
  //    WEBAPP_VIEWER_EMAILS、CONTENT_SHEET_LINK_ACCESS、CONTENT_SHEET_EDITOR_GROUPS、CONTENT_SHEET_FINANCE_EDITOR_GROUPS），146 → 153。
  // 2026-11-02：+1（ATTENDANCE_COMBINED_COLUMN_LABEL，合堂一欄人數表的欄標題），153 → 154。
  // 2026-11-02：+1（YEAR_LOGO_FILE_ID，年度 logo 圖片），154 → 155。
  // 2026-11-02：+1（EMAIL_ALLOWLIST，寄送名單），155 → 156。
  // 2026-11-03：+1（CONGREGATION_NAME，多堂會），156 → 157。
  // 2026-11-03：+1（PERSON_NAME_SPLIT_CHARS，同一格幾個名字逐個套尊稱），157 → 158。
  // 2026-11-04：+3（CONFLICT_NOTICE_EMAIL_ENABLED、CONTENT_SHEET_INVITE_EMAIL_ENABLED、RECIPIENT_GROUP_TITLES），158 → 161。
  // 2026-11-17：+2（ADMIN_DIGEST_ENABLED、ADMIN_DIGEST_EMAILS，R-057），161 → 163；+1（IMPORT_TIME_BUDGET_SEC，R-060），163 → 164。
  // AI 助手第一階段：+12（自動收件、週報現況），164 → 176；第二階段：+1（CHAT_PDF_FILE_PREFIX），176 → 177。
  assert.strictEqual(Object.keys(CONFIG_KEYS).length, 177);
});

test('這一輪新增的 Config 鍵 FINANCE_PERIOD_LABEL_PATTERN 有定義、有預設值', function () {
  assert.strictEqual(CONFIG_KEYS.FINANCE_PERIOD_LABEL_PATTERN, 'FINANCE_PERIOD_LABEL_PATTERN');
  const entry = DEFAULTS.filter(function (d) { return d.key === 'FINANCE_PERIOD_LABEL_PATTERN'; })[0];
  assert.ok(entry, 'DEFAULTS 應該有這個鍵');
  assert.strictEqual(entry.value, '{{MONTH}}月份');
  assert.ok(entry.note.indexOf('上一個月') !== -1, '說明欄要講明是「上一個月」：' + entry.note);
});

// =====================================================================
// CONFIG_KEYS ⇄ DEFAULTS 一致性
// =====================================================================

test('DEFAULTS 內每一個 key 都在 CONFIG_KEYS 有定義，且 DEFAULTS 內部沒有重複 key', function () {
  const configKeyValues = Object.keys(CONFIG_KEYS).map(function (k) { return CONFIG_KEYS[k]; });
  const seen = {};
  DEFAULTS.forEach(function (d) {
    assert.ok(configKeyValues.indexOf(d.key) !== -1, 'DEFAULTS 的 key「' + d.key + '」不在 CONFIG_KEYS 內');
    assert.ok(!seen[d.key], 'DEFAULTS 的 key「' + d.key + '」重複出現');
    seen[d.key] = true;
  });
});

test('CONFIG_KEYS 每一個值都有對應的 DEFAULTS 項目（不會有「有鍵沒預設值」的落單設定）', function () {
  const defaultKeys = {};
  DEFAULTS.forEach(function (d) { defaultKeys[d.key] = true; });
  Object.keys(CONFIG_KEYS).forEach(function (k) {
    assert.ok(defaultKeys[CONFIG_KEYS[k]], 'CONFIG_KEYS.' + k + ' 沒有對應的 DEFAULTS 項目');
  });
});

test('DEFAULTS 剛好 153 筆（105 ＋ R-035 兩個 ＋ 階段 1 一個 ＋ 階段 2 兩個 ＋ 階段 3 十六個 ＋ D11 一個 ＋ 內容表 v2 一個 ＋ v3 六個 ＋ 2026-10-27 淨加兩個 ＋ 2026-10-30 五個 ＋ 2026-10-30 財政報告四個 ＋ 特別崇拜一個 ＋ 2026-10-30 第二批七個 ＋ 2026-11-02 合堂人數欄標題一個 ＋ 年度 logo 一個 ＋ 寄送名單一個）', function () {
  assert.strictEqual(DEFAULTS.length, 177, '2026-11-04 加兩個電郵開關與組別稱呼；2026-11-17 加兩個管理員摘要鍵（R-057）、匯入時間預算（R-060）；AI 助手第一階段加十二個、第二階段加一個');
});

test('內容表那 14 個 Config 鍵齊備，而且 ID 類 seed 成空字串', function () {
  const contentKeys = Object.keys(CONFIG_KEYS).filter(function (k) { return k.indexOf('CONTENT_SHEET_') === 0; });
  // 2026-08-27 由 9 變 10：R-035 加了 CONTENT_SHEET_ARCHIVE_FOLDER_ID（封存資料夾）。
  // 2026-10-30 由 10 變 13：內容表權限（CONTENT_SHEET_LINK_ACCESS、CONTENT_SHEET_EDITOR_GROUPS、CONTENT_SHEET_FINANCE_EDITOR_GROUPS）。
  // 2026-11-04 由 13 變 14：CONTENT_SHEET_INVITE_EMAIL_ENABLED（邀請信由職事表系統寄，預設不寄）。
  assert.strictEqual(contentKeys.length, 14, '實際：' + contentKeys.join('、'));

  const byKey = {};
  DEFAULTS.forEach(function (d) { byKey[d.key] = d; });
  contentKeys.forEach(function (k) {
    assert.ok(byKey[k], k + ' 應該有 DEFAULTS 項目');
  });
  // ⚠️ 資料夾 ID 一律 seed 成空字串，絕對不可以寫死真實 ID（本 repo 會公開）。
  assert.strictEqual(byKey.CONTENT_SHEET_FOLDER_ID.value, '');
  assert.strictEqual(byKey.CONTENT_SHEET_ADMIN_CONTACT.value, '', '聯絡方法一樣不可以寫死');
  assert.strictEqual(byKey.CONTENT_SHEET_ARCHIVE_FOLDER_ID.value, '', '封存資料夾 ID 一樣不可以寫死');
});

test('prompt8b：DOC_TEMPLATE_ID_NORMAL／DOC_TEMPLATE_ID_COMBINED 兩個廢棄鍵已從 CONFIG_KEYS 與 DEFAULTS 移除', function () {
  assert.strictEqual(CONFIG_KEYS.DOC_TEMPLATE_ID_NORMAL, undefined);
  assert.strictEqual(CONFIG_KEYS.DOC_TEMPLATE_ID_COMBINED, undefined);
  DEFAULTS.forEach(function (d) {
    assert.notStrictEqual(d.key, 'DOC_TEMPLATE_ID_NORMAL');
    assert.notStrictEqual(d.key, 'DOC_TEMPLATE_ID_COMBINED');
  });
});

// =====================================================================
// 硬規則：ID／電郵類欄位一律 seed 成空字串
// =====================================================================

test('ID 類的 DEFAULTS 一律 seed 成空字串，不可以寫死真實值', function () {
  const idLikeKeys = [
    CONFIG_KEYS.ROSTER_SPREADSHEET_ID,
    CONFIG_KEYS.BULLETIN_OUTPUT_FOLDER_ID,
    // 第七輪新增的三個 Word 範本檔案 ID，同樣受這條硬規則約束
    CONFIG_KEYS.TEMPLATE_FILE_ID_NORMAL,
    CONFIG_KEYS.TEMPLATE_FILE_ID_COMBINED_BAPTISM,
    CONFIG_KEYS.TEMPLATE_FILE_ID_ANNIVERSARY
  ];
  const byKey = {};
  DEFAULTS.forEach(function (d) { byKey[d.key] = d.value; });
  idLikeKeys.forEach(function (k) {
    assert.strictEqual(byKey[k], '', k + ' 的預設值必須是空字串');
  });
});

test('DEFAULTS 內沒有任何一個值看起來像真實的 Google 試算表／雲端硬碟 ID（長度 25 字以上的英數字混合字串）', function () {
  const idShapePattern = /^[A-Za-z0-9_-]{25,}$/;
  DEFAULTS.forEach(function (d) {
    assert.ok(
      !idShapePattern.test(d.value),
      'DEFAULTS 的 key「' + d.key + '」的值「' + d.value + '」形狀很像真實 ID，必須是空字串'
    );
  });
});

// =====================================================================
// prompt8b 第 4 部分：cleanupDeprecatedConfigKeys_() 的一次性清理邏輯
// =====================================================================

/**
 * 用途：造一個具備 Config／AuditLog 兩張假工作表的 SpreadsheetApp，供
 *   cleanupDeprecatedConfigKeys_() 測試使用（它會讀寫 Config、並透過
 *   appendAuditLog_() 寫 AuditLog）。
 * Args:
 *   configRows {Object[]} Config 工作表的初始資料列（KEY／VALUE／NOTE／EDITABLE）。
 * Returns:
 *   {{sandbox:Object, configSheet:Object, auditSheet:Object}}
 */
function makeCleanupTestEnv_(configRows) {
  const sandboxForColumns = loadAllSrcFilesInOrder(GAS_STUBS);
  const configSheet = makeFakeSheet(
    sandboxForColumns.COLUMNS.CONFIG.headers, sandboxForColumns.COLUMNS.CONFIG.keys, configRows
  );
  const auditSheet = makeFakeSheet(
    sandboxForColumns.COLUMNS.AUDIT_LOG.headers, sandboxForColumns.COLUMNS.AUDIT_LOG.keys, []
  );
  const FakeApp = {
    getActiveSpreadsheet: function () {
      return makeFakeSpreadsheet({ Config: configSheet, AuditLog: auditSheet });
    }
  };
  const s = loadAllSrcFilesInOrder(Object.assign({}, GAS_STUBS, { SpreadsheetApp: FakeApp }));
  return { sandbox: s, configSheet: configSheet, auditSheet: auditSheet };
}

/**
 * 用途：把假 AuditLog 工作表目前的全部資料列讀成物件陣列，方便斷言。
 * Args:
 *   auditSheet {Object} makeFakeSheet() 造出的假 AuditLog 工作表。
 *   keys {string[]} AuditLog 的機器鍵順序。
 * Returns:
 *   {Object[]}
 */
function readFakeAuditRows_(auditSheet, keys) {
  const lastRow = auditSheet.getLastRow();
  if (lastRow < 3) return [];
  const raw = auditSheet.getRange(3, 1, lastRow - 2, keys.length).getValues();
  return raw.map(function (row) {
    const obj = {};
    keys.forEach(function (k, i) { obj[k] = row[i]; });
    return obj;
  });
}

test('cleanupDeprecatedConfigKeys_()：值為空的廢棄鍵會被刪除，並寫一筆 CONFIG_KEY_REMOVE', function () {
  const env = makeCleanupTestEnv_([
    { KEY: 'DRY_RUN', VALUE: 'TRUE', NOTE: '', EDITABLE: true },
    { KEY: 'DOC_TEMPLATE_ID_NORMAL', VALUE: '', NOTE: '', EDITABLE: true },
    { KEY: 'DOC_TEMPLATE_ID_COMBINED', VALUE: '', NOTE: '', EDITABLE: true }
  ]);

  const result = env.sandbox.cleanupDeprecatedConfigKeys_();

  assertArrayEqual(result.removed.slice().sort(), ['DOC_TEMPLATE_ID_COMBINED', 'DOC_TEMPLATE_ID_NORMAL']);
  assertArrayEqual(result.warnings, []);

  // Config 工作表應該只剩下 DRY_RUN 這一行資料。
  const remainingKeys = env.configSheet.getRange(3, 1, env.configSheet.getLastRow() - 2, 1)
    .getValues().map(function (r) { return r[0]; });
  assertArrayEqual(remainingKeys, ['DRY_RUN']);

  const auditRows = readFakeAuditRows_(env.auditSheet, env.sandbox.COLUMNS.AUDIT_LOG.keys);
  const removeRows = auditRows.filter(function (r) { return r.ACTION === 'CONFIG_KEY_REMOVE'; });
  assert.strictEqual(removeRows.length, 2, '兩個廢棄鍵都應該各寫一筆 CONFIG_KEY_REMOVE');
});

test('cleanupDeprecatedConfigKeys_()：值不為空的廢棄鍵不會被刪除，改為回傳警告', function () {
  const env = makeCleanupTestEnv_([
    { KEY: 'DRY_RUN', VALUE: 'TRUE', NOTE: '', EDITABLE: true },
    { KEY: 'DOC_TEMPLATE_ID_NORMAL', VALUE: '1AbCsomeRealLookingId', NOTE: '', EDITABLE: true },
    { KEY: 'DOC_TEMPLATE_ID_COMBINED', VALUE: '', NOTE: '', EDITABLE: true }
  ]);

  const result = env.sandbox.cleanupDeprecatedConfigKeys_();

  assertArrayEqual(result.removed, ['DOC_TEMPLATE_ID_COMBINED']);
  assert.strictEqual(result.warnings.length, 1);
  assert.ok(result.warnings[0].indexOf('DOC_TEMPLATE_ID_NORMAL') !== -1);

  // 有值的那一行必須保留，不可以被靜靜丟掉。
  const remainingKeys = env.configSheet.getRange(3, 1, env.configSheet.getLastRow() - 2, 1)
    .getValues().map(function (r) { return r[0]; });
  assert.ok(remainingKeys.indexOf('DOC_TEMPLATE_ID_NORMAL') !== -1, '有值的廢棄鍵不可以被刪除');

  const auditRows = readFakeAuditRows_(env.auditSheet, env.sandbox.COLUMNS.AUDIT_LOG.keys);
  const removeRows = auditRows.filter(function (r) { return r.ACTION === 'CONFIG_KEY_REMOVE'; });
  assert.strictEqual(removeRows.length, 1, '只有真的被刪除的那一個鍵才會寫 CONFIG_KEY_REMOVE');
  assert.strictEqual(removeRows[0].ROW_KEY, 'DOC_TEMPLATE_ID_COMBINED');
});

// =====================================================================

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail === 0 ? 0 : 1);
