#!/usr/bin/env node
/**
 * tests/auditlow1230.test.js
 *
 * 獨立審查 2026-11（docs/獨立審查_2026-11.md）餘下項目的修正（2026-12-30，docs/結果_2026-12-30_餘下修正.md）。
 * 盡量由真正入口叫下去；每一條在修正之前都會失敗。
 *
 * 執行方式：node tests/auditlow1230.test.js
 * 離開碼：0＝全部通過　1＝有測試失敗
 */

'use strict';

const assert = require('assert');
const contentEnv = require('./helpers/contentEnv');
const { makeFillEnv, QUARTER_ID } = require('./helpers/fillEnv');
const wordEnv = require('./helpers/wordEnv');
const fs = require('fs');
const path = require('path');

let pass = 0;
let fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); } catch (err) {
    fail++; console.log('  ✗ ' + name); console.log('    ' + (err && err.stack ? err.stack.split('\n').slice(0, 6).join('\n    ') : err));
  }
}
function plain(v) { return JSON.parse(JSON.stringify(v)); }
function errors(sb) { return plain(sb.readSheet_('ErrorLog')); }
/** 令某一張工作表讀取時拋錯。 */
function breakSheet(sb, sheetName) {
  const original = sb.readSheet_;
  sb.readSheet_ = function (n) { if (n === sheetName) throw new Error('讀不到 ' + n); return original(n); };
}
function makePropsStore(initial) {
  const store = Object.assign({}, initial || {});
  const props = {
    getProperty: function (k) { return store[k] === undefined ? null : store[k]; },
    setProperty: function (k, v) { store[k] = String(v); },
    deleteProperty: function (k) { delete store[k]; },
    getProperties: function () { return Object.assign({}, store); }
  };
  return { store: store, service: { getScriptProperties: function () { return props; } } };
}

console.log('\nWord 範本');

const T = function (s) { return '<w:p><w:r><w:t>' + s + '</w:t></w:r></w:p>'; };
const ROW = function (s) { return '<w:tr><w:tc>' + T(s) + '</w:tc></w:tr>'; };
const TWICE = function (inner) {
  return '<w:document><w:body><mc:AlternateContent><mc:Choice>' + inner + '</mc:Choice><mc:Fallback>' + inner
    + '</mc:Fallback></mc:AlternateContent></w:body></w:document>';
};

test('A-12 renderDocumentXml_：文字方塊的兩份（Choice／Fallback）都展開——重複列、重複段落、交錯列、副框', function () {
  const sb = makeFillEnv({ withGrid: false }).sandbox;
  const xml = TWICE('<w:tbl>' + ROW('{{#EACH:PRAYER}}{{PRAYER.CONTENT}}') + '</w:tbl>' + T('{{#EACHP:ANNOUNCEMENT}}{{ANNOUNCEMENT.CONTENT}}')
    + '<w:tbl>' + ROW('{{#EACH:PROGRAM}}{{PROGRAM.CONTENT}}') + ROW('{{#EACH:PROGRAM_FW}}全{{PROGRAM.CONTENT}}') + '</w:tbl>'
    + '<w:tbl>' + ROW('施浸：{{BOX_A}}') + ROW('見證：{{BOX_B}}') + '</w:tbl>');
  const out = sb.renderDocumentXml_(xml, {
    values: { BOX_A: '甲牧師', BOX_B: '' },
    lists: { PRAYER: [{ CONTENT: '代禱一' }, { CONTENT: '代禱二' }], ANNOUNCEMENT: [{ CONTENT: '報告一' }],
      PROGRAM: [{ CONTENT: '序樂' }, { CONTENT: '祈禱會', IS_FULL_WIDTH: true }] },
    interleavedLists: { PROGRAM: 'IS_FULL_WIDTH' }, optionalCellRows: [['BOX_A'], ['BOX_B']]
  });
  const count = function (s) { return out.xml.split(s).length - 1; };
  assert.strictEqual(count('{{'), 0, out.xml);
  ['代禱一', '代禱二', '報告一', '<w:t>序樂', '全祈禱會', '甲牧師'].forEach(function (s) { assert.strictEqual(count(s), 2, s + '：' + out.xml); });
  assert.strictEqual(count('見證'), 0, '沒有值的副框列兩份都要拿走');
  assert.strictEqual(out.stats.lists.PRAYER, 2, '數目只算一份');
});

test('A-12 清單是空的：兩份都刪；沒有標記的 XML 原樣不變', function () {
  const sb = makeFillEnv({ withGrid: false }).sandbox;
  const xml = TWICE('<w:tbl>' + ROW('標題') + ROW('{{#EACH:PRAYER}}{{PRAYER.CONTENT}}') + '</w:tbl>');
  assert.strictEqual(sb.expandEachRows_(xml, 'PRAYER', []).xml, TWICE('<w:tbl>' + ROW('標題') + '</w:tbl>'));
  const none = sb.expandEachRows_('<w:p/>', 'PRAYER', [{}]);
  assert.strictEqual(none.xml, '<w:p/>');
  assert.strictEqual(none.found, false);
});

test('A-23 yearLogoFileIdForDate_：單一 ID 照舊；按年份填用主日的年份；沒有那一年＝用範本的圖', function () {
  const f = makeFillEnv({ withGrid: false }).sandbox.yearLogoFileIdForDate_;
  assert.strictEqual(f(' ABC ', '2027-01-03'), 'ABC');
  assert.strictEqual(f('', '2027-01-03'), '');
  assert.strictEqual(f('2026=AAA, 2027=BBB', '2027-01-03'), 'BBB');
  assert.strictEqual(f('2026=AAA，2027＝BBB', '2026-12-27'), 'AAA');
  assert.strictEqual(f('2026=AAA', '2027-01-03'), '');
});

test('A-20 storeLatestBulletinDocx_：產生 Word 在鎖外，存檔與記檔案 ID 在鎖內；拿不到鎖就一個檔案都不建', function () {
  const env = wordEnv.makeWordEnv({});
  const sb = env.sandbox;
  let held = false;
  const seen = {};
  sb.LockService = { getScriptLock: function () { return { tryLock: function () { held = true; return true; }, releaseLock: function () { held = false; } }; } };
  ['generateBulletinDocx_', 'writeLatestOutputFile_', 'recordBulletinGeneration_'].forEach(function (n) {
    const original = sb[n];
    sb[n] = function () { seen[n] = held; return original.apply(null, arguments); };
  });
  assert.strictEqual(sb.storeLatestBulletinDocx_('2027-10-03').ok, true);
  assert.deepStrictEqual(seen, { generateBulletinDocx_: false, writeLatestOutputFile_: true, recordBulletinGeneration_: true });
  const busy = wordEnv.makeWordEnv({});
  busy.sandbox.LockService = { getScriptLock: function () { return { tryLock: function () { return false; }, releaseLock: function () {} }; } };
  assert.throws(function () { busy.sandbox.storeLatestBulletinDocx_('2027-10-03'); }, function (e) { return e.code === 'LOCK_TIMEOUT'; });
  assert.strictEqual(busy.drive.listAllFiles().length, 0);
});

test('A-21 批次 regenerate：已產生過的亦重新產生；中途停下，再按一次接着做；全部做完清走記錄。預設（不重新產生）照舊略過', function () {
  const props = makePropsStore();
  const env = wordEnv.makeWordEnv({});
  const sb = env.sandbox;
  sb.PropertiesService = props.service;
  const total = sb.generateQuarterBulletinsBatch_(QUARTER_ID).succeeded;
  assert.ok(total >= 2);
  assert.strictEqual(sb.generateQuarterBulletinsBatch_(QUARTER_ID).skipped >= 2, true, '預設略過');
  let made = [];
  const original = sb.storeLatestBulletinDocx_;
  sb.storeLatestBulletinDocx_ = function (iso) { made.push(iso); return original.apply(null, arguments); };
  let calls = 0;
  const first = sb.generateQuarterBulletinsBatch_(QUARTER_ID, { regenerate: true, nowFn: function () { return calls++ < 2 ? 0 : 1e9; } });
  assert.strictEqual(first.stoppedForTime, true);
  assert.strictEqual(made.length, 1);
  const second = sb.generateQuarterBulletinsBatch_(QUARTER_ID, { regenerate: true });
  assert.strictEqual(second.stoppedForTime, false);
  assert.strictEqual(new Set(made).size, made.length, '同一個主日不可以做兩次：' + made);
  assert.strictEqual(Object.keys(props.store).filter(function (k) { return /^BULLETIN_BATCH_DONE_/.test(k); }).length, 0);
});

console.log('\n寄送與觸發器');

test('A-15 installWeeklySendTrigger_：SEND_WEEKDAY 或 SEND_HOUR 寫錯 → 拋錯，原有觸發器一個都不少', function () {
  [{ SEND_WEEKDAY: 'MONNDAY' }, { SEND_HOUR: '25' }].forEach(function (cfg) {
    const env = makeFillEnv({ withGrid: false });
    env.sandbox.ScriptApp.WeekDay = { MONDAY: 'MONDAY' };
    env.sandbox.installWeeklySendTrigger_();
    const before = env.triggers.installed.length;
    assert.ok(before >= 1);
    const original = env.sandbox.getConfig_;
    env.sandbox.getConfig_ = function (k, d) { return Object.prototype.hasOwnProperty.call(cfg, k) ? cfg[k] : original(k, d); };
    assert.throws(function () { env.sandbox.installWeeklySendTrigger_(); });
    assert.strictEqual(env.triggers.installed.length, before, JSON.stringify(cfg));
    assert.strictEqual(env.triggers.deleted.length, 0);
  });
});

test('A-16 weeklyTriggerTargetSunday_：讀不到 SendLog → ok:false 並講原因（不可以當作未寄過）', function () {
  const sb = makeFillEnv({ withGrid: false }).sandbox;
  breakSheet(sb, 'SendLog');
  const r = plain(sb.weeklyTriggerTargetSunday_({ todayIso: '2027-10-04' }));
  assert.strictEqual(r.ok, false);
  assert.ok(r.reason.indexOf('SendLog') !== -1, r.reason);
});

test('A-18 選單「試寄週報」：DRY_RUN=FALSE 先問，按「否」一封都不寄', function () {
  const asked = [];
  const env = makeFillEnv({ withGrid: false, config: { DRY_RUN: 'FALSE' }, ui: {
    prompt: function () { return { getSelectedButton: function () { return 'OK'; }, getResponseText: function () { return '2027-10-03'; } }; },
    alert: function (title, body) { asked.push(title + body); return 'NO'; }
  } });
  let sent = 0;
  env.sandbox.sendBulletinForDate_ = function () { sent++; return {}; };
  env.sandbox.menuTestSendBulletin_();
  assert.strictEqual(sent, 0);
  assert.ok(asked.join('').indexOf('真的寄出') !== -1, asked.join(''));
});

console.log('\n讀不到不可以當作正常');

test('A-22 draftDutyOverrideRows_：讀不到 DutyOverride → 拋錯，不可以當作沒有覆寫', function () {
  const sb = makeFillEnv({ withGrid: false }).sandbox;
  sb.readDutyOverrideRowsWithRowNo_ = function () { throw new Error('讀不到 DutyOverride'); };
  assert.throws(function () { sb.draftDutyOverrideRows_('2027-10-03', [], []); }, /DutyOverride/);
});

test('A-25 上線前檢查：讀不到 ErrorLog → 黃燈「核對不到」，不可以報「沒有錯誤」', function () {
  const sb = contentEnv.makeEnv({}).sandbox;
  breakSheet(sb, 'ErrorLog');
  const item = plain(sb.buildGoLiveChecklist_()).filter(function (i) { return i.label === '上線前：最近 7 日的錯誤'; })[0];
  assert.strictEqual(item.status, '🟡');
  assert.ok(item.message.indexOf('核對不到') !== -1, item.message);
});

test('A-26 selfCheckMissingSummaryByDate_：算不出的主日列在 failedDates', function () {
  const sb = makeFillEnv({ withGrid: false }).sandbox;
  sb.buildBulletinModel_ = function () { throw new Error('壞了'); };
  const r = plain(sb.selfCheckMissingSummaryByDate_([{ isoDate: '2027-10-03' }, { isoDate: '2027-10-10' }]));
  assert.deepStrictEqual(r.failedDates, ['2027-10-03', '2027-10-10']);
});

test('A-28 resolveRosterAssignmentPerson_：NameMapping 姓名空白 → 用職事表快照名字並警告（人話）', function () {
  const sb = makeFillEnv({ withGrid: false }).sandbox;
  const warnings = [];
  const r = sb.resolveRosterAssignmentPerson_({ PersonID: 'P1', PostID: 'CHAIR', PersonNameSnapshot: '陳大文' }, { P1: { NameTC: '' } }, warnings, []);
  assert.strictEqual(r.personName, '陳大文');
  assert.strictEqual(warnings.length, 1);
  assert.strictEqual(warnings[0].code, 'PERSON_NAME_BLANK_IN_NAME_MAPPING');
});

test('A-29 補抓：SERVICE_DATE 空白的行略過並列出，不用今日代替', function () {
  const env = contentEnv.makeEnv({ weekRows: [
    { SERVICE_DATE: '', QUARTER_ID: contentEnv.QUARTER_ID, STATUS: 'DRAFT' },
    { SERVICE_DATE: contentEnv.SERVICE_DATES[0], QUARTER_ID: contentEnv.QUARTER_ID, STATUS: 'DRAFT' }
  ] });
  const r = env.sandbox.backfillRosterForQuarter_(contentEnv.QUARTER_ID);
  assert.ok(r.message.indexOf('有 1 行沒有主日日期') !== -1, r.message);
  const col = env.sandbox.COLUMNS.BULLETIN_WEEKS.keys.indexOf('ROSTER_STATUS') + 1;
  assert.strictEqual(env.sheets.BulletinWeeks.getRange(3, col, 1, 1).getValue(), '');
});

test('A-30 人手覆寫的名字已經帶尊稱 → 不再加一次', function () {
  const sb = makeFillEnv({ withGrid: false }).sandbox;
  assert.strictEqual(sb.appendHonorificOnce_('陳假名師母', '師母'), '陳假名師母');
  assert.strictEqual(sb.appendHonorificOnce_('陳大文', '弟兄'), '陳大文弟兄');
  const rows = [{ PERSON_ID: 'P1', NAME_TC: '陳假名師母', HONORIFIC: '師母', DISPLAY_OVERRIDE: '', ACTIVE: true, EFFECTIVE_FROM: null, EFFECTIVE_TO: null }];
  sb.findPersonDisplayRowByName_ = function () { return rows[0]; };
  assert.strictEqual(sb.resolveOverrideDisplay_('陳假名師母', { personDisplayRows: rows, withHonorific: true }), '陳假名師母');
});

console.log('\n鎖與紀錄');

test('A-24／A-27 建立空白週報、封存、取消封存都經指令碼鎖；封存先記一筆「開始」', function () {
  const env = contentEnv.makeEnv({});
  const sb = env.sandbox;
  let held = 0;
  const seen = [];
  sb.LockService = { getScriptLock: function () { return { tryLock: function () { held++; return true; }, releaseLock: function () { held--; } }; } };
  ['createBlankBulletinWeeks_', 'setQuarterArchivedFlag_'].forEach(function (n) {
    const original = sb[n];
    sb[n] = function () { seen.push(n + ':' + (held > 0)); return original.apply(null, arguments); };
  });
  sb.runCreateBlankWeeks_(contentEnv.QUARTER_ID);
  sb.archiveQuarter_(contentEnv.QUARTER_ID, { force: true });
  sb.unarchiveQuarter_(contentEnv.QUARTER_ID);
  assert.deepStrictEqual(seen, ['createBlankBulletinWeeks_:true', 'setQuarterArchivedFlag_:true', 'setQuarterArchivedFlag_:true']);
  const actions = plain(sb.readSheet_('AuditLog')).map(function (r) { return r.ACTION; });
  assert.ok(actions.indexOf('ARCHIVE_QUARTER_START') !== -1 && actions.indexOf('ARCHIVE_QUARTER_START') < actions.indexOf('ARCHIVE_QUARTER'), actions.join());
  assert.ok(actions.indexOf('UNARCHIVE_QUARTER_START') !== -1);
});

console.log('\n畫面');

test('A-31 doGet 途中出錯 → 回一頁人話、ErrorLog 有記錄；預覽頁不顯示程式錯誤原文', function () {
  const env = makeFillEnv({ withGrid: false, extraStubs: { HtmlService: { createHtmlOutput: function (h) { return { html: h }; } } } });
  const sb = env.sandbox;
  sb.isWebAppEnabled_ = function () { throw new TypeError("Cannot read properties of undefined (reading 'x')"); };
  const out = sb.doGet({ parameter: {} });
  assert.ok(out.html.indexOf('頁面暫時未能開啟') !== -1);
  assert.strictEqual(out.html.indexOf('Cannot read'), -1, out.html);
  assert.ok(errors(sb).some(function (r) { return r.FUNCTION_NAME === 'doGet'; }));

  sb.buildBulletinModel_ = function () { throw new TypeError("Cannot read properties of undefined (reading 'y')"); };
  const page = sb.buildPreviewPage_('2027-10-03');
  assert.strictEqual(page.ok, false);
  assert.strictEqual(page.html.indexOf('Cannot read'), -1);
  assert.ok(errors(sb).some(function (r) { return r.FUNCTION_NAME === 'buildPreviewPage_' && r.MESSAGE.indexOf('Cannot read') !== -1; }));
});

test('A-33 只可以看的用戶可以按「預覽這個版本」', function () {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'Script.html'), 'utf8');
  const list = /VIEW_ONLY_ALLOWED_CONTROL_IDS = \[([\s\S]*?)\];/.exec(js)[1];
  assert.ok(list.indexOf("'snapshotPreviewLink'") !== -1);
});

test('C-06 填寫介面的匯入結果不提 Diagnostics；選單照舊', function () {
  const sb = contentEnv.makeEnv({}).sandbox;
  const details = [];
  for (let i = 0; i < 30; i++) details.push({ isoDate: '2027-10-03', tabName: '家事報告', action: 'ADD', field: '', oldValue: '', newValue: '甲' + i });
  const result = { quarterId: 'Q', scope: 'QUARTER', plan: { added: 30, updated: 0, removed: 0, unchanged: 0, skippedTabs: [], warnings: ['1', '2', '3', '4', '5', '6'], details: details } };
  const web = sb.buildContentImportDialogLines_(result, { web: true }).join('\n');
  assert.strictEqual(web.indexOf('Diagnostics'), -1, web);
  assert.ok(web.indexOf('其餘 1 項未列出') !== -1, web);
  assert.ok(sb.buildContentImportDialogLines_(result, {}).join('\n').indexOf('Diagnostics') !== -1);
});

console.log('\n內容表');

test('C-09 utf8ByteLength_：中文一個字三個位元組；大過上限的「連續到」記錄不寫', function () {
  const props = makePropsStore();
  const sb = makeFillEnv({ withGrid: false, extraStubs: { PropertiesService: props.service } }).sandbox;
  assert.strictEqual(sb.utf8ByteLength_('a中'), 4);
  const text = new Array(4001).join('中'); // 四千字：字數未到上限，位元組已經超過
  assert.strictEqual(sb.storeCarryOverCache_('K', { v: '1' }, { a: text }), false);
  assert.strictEqual(sb.storeCarryOverCache_('K', { v: '1' }, { a: '中' }), true);
});

test('C-09 每日觸發器清除 40 日以上的有時限記錄；其他屬性、未過期的不碰', function () {
  const now = Date.now();
  const props = makePropsStore({
    OLD: JSON.stringify({ at: now - 41 * 86400000, value: '1' }), NEW: JSON.stringify({ at: now - 86400000, value: '1' }),
    CONTENT_SHEET_INCOMPLETE_2027T4: 'FILE_ID', OTHER_JSON: JSON.stringify({ at: 1, value: 'x', extra: 1 }), NUM: '123'
  });
  const sb = makeFillEnv({ withGrid: false, extraStubs: { PropertiesService: props.service } }).sandbox;
  ['runAutoCreateQuarters_', 'runNightlyContentSort_', 'runAdminDailyDigest_'].forEach(function (n) { sb[n] = function () { return {}; }; });
  sb.dailyQuarterAutoCreateTrigger_();
  assert.deepStrictEqual(Object.keys(props.store).sort(), ['CONTENT_SHEET_INCOMPLETE_2027T4', 'NEW', 'NUM', 'OTHER_JSON']);
});

test('C-11 同一季有效的一行在上、停用的一行在下 → 更新寫入有效的一行；全部停用時用最後一行', function () {
  const env = makeFillEnv({ withGrid: false });
  const sb = env.sandbox;
  const def = sb.COLUMNS.CONTENT_SHEETS;
  const row = function (o) { return def.keys.map(function (k) { return o[k] === undefined ? '' : o[k]; }); };
  const sheet = env.sheets.ContentSheets;
  sheet.getRange(3, 1, 2, def.keys.length).setValues([
    row({ QUARTER_ID: 'Q1', FILE_ID: 'LIVE', ACTIVE: true }), row({ QUARTER_ID: 'Q1', FILE_ID: 'OLD', ACTIVE: false })]);
  const col = def.keys.indexOf('INVITE_SENT_AT') + 1;
  sb.updateContentSheetField_('Q1', 'INVITE_SENT_AT', '2027-10-01');
  assert.strictEqual(sheet.getRange(3, col, 1, 1).getValue(), '2027-10-01');
  assert.strictEqual(sheet.getRange(4, col, 1, 1).getValue(), '');
  assert.strictEqual(sb.findContentSheetRowAnyState_('Q1').FILE_ID, 'LIVE');
  sheet.getRange(3, def.keys.indexOf('ACTIVE') + 1, 1, 1).setValue(false);
  assert.strictEqual(sb.findContentSheetRowAnyState_('Q1').FILE_ID, 'OLD');
});

test('C-12 logAutoContentSheetFailure_：同一季同一原因每日一筆', function () {
  const props = makePropsStore();
  const sb = makeFillEnv({ withGrid: false, extraStubs: { PropertiesService: props.service } }).sandbox;
  assert.strictEqual(sb.logAutoContentSheetFailure_('Q1', 'LOCK', '甲', '2027-10-04'), true);
  assert.strictEqual(sb.logAutoContentSheetFailure_('Q1', 'LOCK', '甲', '2027-10-04'), false);
  assert.strictEqual(sb.logAutoContentSheetFailure_('Q1', 'LOCK', '甲', '2027-10-11'), true);
  assert.strictEqual(errors(sb).length, 2);
});

console.log('\n審查 4-1（當時未覆核，2026-12-30 核對成立）');

test('4-1 財政報告：兩個報告都由 10 開始編次序 → 匯入與每日排序都逐個報告排，不交錯；次序不重複時照舊按次序', function () {
  const sb = contentEnv.makeEnv({}).sandbox;
  const r = function (no, seq, title, label) { return { __rowNo: no, SERVICE_DATE: '2027-10-03', SEQ_NO: seq, TITLE_OVERRIDE: title, ROW_LABEL: label }; };
  const rows = [r(3, '10', '綜合收支', '甲1'), r(4, '20', '', '甲2'), r(5, '10', '特殊海外奉獻', '乙1'), r(6, '20', '', '乙2')];
  const labels = function (list) { return plain(list).map(function (x) { return x.ROW_LABEL; }).join(); };
  assert.strictEqual(labels(sb.sortContentRowsOfDate_(rows)), '甲1,甲2,乙1,乙2');
  assert.strictEqual(sb.planContentListSort_(rows).sorted, true, '每日排序不可以打亂');
  const report = plain(sb.buildFinanceReports_(sb.sortContentRowsOfDate_(rows).map(function (x) { return { title: x.TITLE_OVERRIDE, rowLabel: x.ROW_LABEL }; }), { isoDate: '2027-10-03' }));
  assert.deepStrictEqual(report.main.rows.map(function (x) { return x.label; }), ['甲1', '甲2']);
  assert.deepStrictEqual(report.special.rows.map(function (x) { return x.label; }), ['乙1', '乙2']);
  // 次序全部不同（後來在最底補一行 15）：照舊按次序。
  const unique = [r(3, '10', '綜合收支', '甲1'), r(4, '20', '', '甲2'), r(5, '30', '特殊海外奉獻', '乙1'), r(6, '15', '', '甲1b')];
  assert.strictEqual(labels(sb.sortContentRowsOfDate_(unique)), '甲1,甲1b,甲2,乙1');
});

test('4-1 轉主日時載入失敗：下拉轉回畫面那一個主日，並在訊息講明', function () {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'Script.html'), 'utf8').replace(/\r\n/g, '\n');
  const start = js.indexOf('function keepPreviousWeekSelected(');
  const body = js.slice(start, js.indexOf('\n  }\n', start) + 4);
  const synced = [];
  const fn = new Function('state', 'syncSelectorsTo', body + '; return keepPreviousWeekSelected;')({ isoDate: '2027-10-03' }, function (d) { synced.push(d); });
  assert.ok(fn('2027-10-10').indexOf('2027-10-03') !== -1);
  assert.deepStrictEqual(synced, ['2027-10-03']);
  assert.strictEqual(fn('2027-10-03'), '');
  assert.strictEqual(js.split('+ keepPreviousWeekSelected(isoDate)').length - 1, 2, '兩條失敗路徑都要用');
});

test('4-1 時區一致：職事表試算表的時區不同 → 紅燈；讀不到 → 黃燈；一致 → 綠燈', function () {
  const sb = contentEnv.makeEnv({}).sandbox;
  const S = sb.SELF_CHECK_STATUS_;
  const base = { spreadsheet: 'Pacific/Auckland', script: 'Pacific/Auckland', config: 'Pacific/Auckland' };
  const status = function (roster) { return sb.buildTimezoneCheckItem_(Object.assign({ roster: roster }, base), S).status; };
  assert.strictEqual(status('Asia/Hong_Kong'), S.RED);
  assert.strictEqual(status(''), S.YELLOW);
  assert.strictEqual(status('Pacific/Auckland'), S.GREEN);
  assert.strictEqual(status(null), S.GREEN);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail === 0 ? 0 : 1);
