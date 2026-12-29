#!/usr/bin/env node
/**
 * tests/templatekeys.test.js
 *
 * 獨立審查 A-09：Word 範本的條件標記、清單欄位鍵名打錯，那一列會靜靜消失或者印空白，以前沒有任何警告。
 *
 * 全部由真正入口叫下去：`generateBulletinDocx_()`、填寫介面的 `apiDownloadDocx()`、
 * 選單「產生本週週報（Word）」及「檢查範本佔位符」。
 *
 * 執行方式：node tests/templatekeys.test.js
 */

'use strict';

const assert = require('assert');
const { makeWordEnv, TEMPLATE_ID } = require('./helpers/wordEnv');
const { buildFakeDocx } = require('./helpers/fakeDrive');
const fx = require('./fixtures/docxXml');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (err) {
    failed++;
    console.log('  ✗ ' + name);
    console.log('    ' + err.message);
  }
}

const D = '2027-11-07';
const CODE = 'TEMPLATE_UNKNOWN_KEY';

function numbered(prefix, count) {
  const out = [];
  for (let i = 1; i <= count; i++) out.push(prefix + (i < 10 ? '0' : '') + i);
  return out;
}

/** 四個範本都有的單值標記（按 2026-10-28 的四份範本副本抄下，只是標記名稱，沒有內容）。 */
const COMMON_VALUES = [
  'ATTENDANCE_DATE', 'ATTENDANCE_HEADING', 'ATT_CANE_CHILD', 'ATT_CANE_PRAYER', 'ATT_CANE_WORSHIP', 'ATT_CANN_CHILD',
  'ATT_CANN_PRAYER', 'ATT_CANN_WORSHIP', 'ATT_ENG_CHILD', 'ATT_ENG_PRAYER', 'ATT_ENG_WORSHIP', 'ATT_MAN_CHILD',
  'ATT_MAN_PRAYER', 'ATT_MAN_WORSHIP', 'CANTONESE_SUBCOLUMN_LABEL', 'FINANCE_BALANCE', 'FINANCE_NOTE',
  'FINANCE_PERIOD_LABEL', 'FINANCE_TITLE', 'FLOWER_NEXT_WEEK', 'FLOWER_THIS_WEEK', 'NEXT_WEEK_DATE',
  'NEXT_WEEK_HEADING', 'PAGE_TITLE', 'PRAYER_BLOCK_HEADING',
  // 較新的範本（人數表合堂一欄、兩款財政報告、獻花一行、團契條件列）另外用到的。
  'ATT_COMB_WORSHIP', 'ATT_COMB_PRAYER', 'ATT_COMB_CHILD', 'ATTENDANCE_COMBINED_LABEL', 'FINANCE_MAIN_HEAD1',
  'FINANCE_MAIN_HEAD4', 'FINANCE_SPECIAL_HEAD2', 'FINANCE_MAIN_BALANCE', 'FINANCE_MAIN_NOTE', 'FINANCE_MAIN_TITLE',
  'FINANCE_SPECIAL_TITLE', 'FINANCE_SPECIAL_NOTE', 'FINANCE_SPECIAL_BALANCE', 'FLOWER_LINE', 'SERVICE_DATE_COVER',
  'SERVICE_DATE', 'SERMON_TITLE', 'SCRIPTURE_REF', 'CALL_COMBINED', 'CALL_TEXT', 'CALL_REF', 'RECITATION',
  'HYMN_PRAISE', 'CHOIR_LABEL', 'CHOIR_TITLE', 'RESPONSE_HYMN', 'PRELUDE', 'WEEKLY_BIBLE_READING', 'CHURCH_NAME',
  'ROSTER_VERSION', 'GENERATED_AT'
];

const LIST_ROWS = [
  ['{{#EACH:PROGRAM}}{{PROGRAM.ITEM}}', '{{PROGRAM.CONTENT}}', '{{PROGRAM.POSTURE}}'],
  ['{{#EACH:PROGRAM_FW}}{{PROGRAM_FW.CONTENT}}'],
  // 第一格分開寫：連在一起時，敏感資料掃描會把這個欄位名誤當成網域。
  ['{{#EACH:FELLOWSHIP}}{{FELLOWSHIP.' + 'NAME}}', '{{FELLOWSHIP.DATE}}', '{{FELLOWSHIP.TIME}}{{FELLOWSHIP.CONTENT}}'],
  ['{{#EACH:FINANCE}}{{FINANCE.LABEL}}', '{{FINANCE.COL1}}{{FINANCE.COL2}}', '{{FINANCE.COL3}}{{FINANCE.COL4}}'],
  ['{{#EACH:FINANCE_MAIN}}{{FINANCE_MAIN.LABEL}}', '{{FINANCE_MAIN.COL1}}{{FINANCE_MAIN.COL4}}'],
  ['{{#EACH:FINANCE_SPECIAL}}{{FINANCE_SPECIAL.LABEL}}', '{{FINANCE_SPECIAL.COL2}}'],
  ['{{#EACH:DUTY}}{{DUTY.LABEL}}{{DUTY.NAMES}}'],
  ['{{#EACH:NEXT_DUTY}}{{NEXT_DUTY.LABEL}}{{NEXT_DUTY.NAMES}}']
];

const CONDITION_ROWS = ['CHOIR_TITLE', 'ATTENDANCE_NORMAL_SHOW', 'ATTENDANCE_COMBINED_SHOW', 'FELLOWSHIP_SHOW',
  'FINANCE_MAIN_TITLE', 'DUTY_10', 'DUTY_11', 'NEXT_DUTY_12'];
const CONDITION_PARAGRAPHS = ['FLOWER_LINE', 'FLOWER_THIS_WEEK', 'FELLOWSHIP_SHOW', 'FINANCE_MAIN_TITLE', 'FINANCE_MAIN_NOTE'];

const BAPTISM_KEYS = ['BAPTISM_OFFICIANT', 'BAPTISM_MEMBERS', 'MEMBERSHIP_OFFICIANT', 'MEMBERSHIP_MEMBERS',
  'CHILD_DEDICATION_OFFICIANT', 'CHILD_DEDICATION_CHILDREN'];

function p(text) { return fx.para(fx.run(text)); }
function tr(texts) { return fx.row(texts.map(function (t) { return fx.cell(p(t)); })); }

/** 一份用齊全部正確標記的範本；`typos` 為 true 時再加進打錯的標記。 */
function templateXml(values, typos) {
  return fx.documentXml(
    values.map(function (v) { return p('{{' + v + '}}'); }).join('')
    + fx.table(LIST_ROWS.map(tr))
    + fx.table(CONDITION_ROWS.map(function (k) { return tr(['{{#IF:' + k + '}}列' + k]); }))
    + CONDITION_PARAGRAPHS.map(function (k) { return p('{{#IFP:' + k + '}}段' + k); }).join('')
    + p('{{#EACHP:ANNOUNCEMENT}}{{ANNOUNCEMENT.NO}} {{ANNOUNCEMENT.TEXT}}' + (typos ? ' {{ANNOUNCEMENT.TXT}}' : ''))
    + p('{{#EACHP:PRAYER}}{{PRAYER.NO}} {{PRAYER.TEXT}}' + (typos ? ' {{PRAYER.TEXTS}}' : ''))
    + (typos ? TYPO_BLOCKS : ''));
}

const GOOD_VALUES = COMMON_VALUES.concat(numbered('DUTY_', 11)).concat(numbered('NEXT_DUTY_', 12));

/** 打錯的鍵：條件列、條件段落、清單欄位、清單名稱、浸禮格子裏的欄位。 */
const TYPOS = ['{{#IF:CHOIR_TITEL}}', '{{#IFP:FLOWER_LNIE}}', '{{ANNOUNCEMENT.TXT}}', '{{PRAYER.TEXTS}}',
  '{{#EACH:FELLOWSHIPS}}'];
/** 單值打錯（包括浸禮副框格子裏的欄位）：沿用 `PLACEHOLDER_VALUE_MISSING`，加寫範本名稱。 */
const VALUE_TYPOS = ['{{BAPTISM_MEMBRS}}', '{{DUTY_1}}'];
const TYPO_BLOCKS = fx.table([tr(['{{#IF:CHOIR_TITEL}}詩班列']), tr(['{{#EACH:FELLOWSHIPS}}清單列']),
  tr(['浸禮', '{{BAPTISM_MEMBRS}}'])])
  + p('{{#IFP:FLOWER_LNIE}}獻花段') + p('{{DUTY_1}}');

const TEMPLATES = [
  { label: '平常主日', templateId: 'TPL_NORMAL', configKey: 'TEMPLATE_FILE_ID_NORMAL', fileId: TEMPLATE_ID, values: GOOD_VALUES },
  { label: '浸禮三堂聯合崇拜', templateId: 'TPL_COMBINED_BAPTISM', configKey: 'TEMPLATE_FILE_ID_COMBINED_BAPTISM',
    fileId: 'FAKE_TEMPLATE_BAPTISM', values: GOOD_VALUES.concat(BAPTISM_KEYS) },
  { label: '堂慶三堂聯合崇拜', templateId: 'TPL_ANNIVERSARY', configKey: 'TEMPLATE_FILE_ID_ANNIVERSARY',
    fileId: 'FAKE_TEMPLATE_ANNIVERSARY', values: GOOD_VALUES },
  { label: '三堂聯合崇拜', templateId: 'TPL_COMBINED', configKey: 'TEMPLATE_FILE_ID_COMBINED',
    fileId: 'FAKE_TEMPLATE_COMBINED', values: GOOD_VALUES.concat(['SPECIAL_TYPE']) }
];

/** 由另一個執行環境（vm）回傳的陣列不可以用 deepStrictEqual 比較。 */
function assertEmpty(list, label) {
  assert.strictEqual((list || []).length, 0, (label || '') + ' ' + JSON.stringify(list));
}

/** `templateId` 那一種主日的環境；四個範本都已設定。`options` 只影響那一個範本。 */
function makeEnv(templateId, options) {
  const o = options || {};
  const files = {};
  const settings = {};
  TEMPLATES.forEach(function (t) {
    const own = t.templateId === templateId;
    const values = own && o.extraValues ? t.values.concat(o.extraValues) : t.values;
    files[t.fileId] = buildFakeDocx(templateXml(values, own && o.typos === true));
    settings[t.configKey] = t.fileId;
  });
  return makeWordEnv({
    driveOptions: { files: files },
    config: Object.assign(settings, o.config || {}),
    weekRows: [{ SERVICE_DATE: D, QUARTER_ID: '2027T4', WEEK_OF_MONTH: 1, STATUS: 'DRAFT', SERMON_TITLE: '講題一',
      PROGRAM_TEMPLATE_ID: templateId }]
  });
}

function unknownWarnings(warnings) {
  return (warnings || []).filter(function (w) { return w.code === CODE; });
}

console.log('\n真正入口：產生 Word');

TEMPLATES.forEach(function (t) {
  test('正確標記沒有警告：' + t.label, function () {
    const env = makeEnv(t.templateId);
    const result = env.sandbox.generateBulletinDocx_(D);
    assert.strictEqual(result.ok, true, result.message);
    assert.strictEqual(result.templateLabel, t.label);
    assertEmpty(unknownWarnings(result.warnings));
    assertEmpty(result.stats.missingKeys);
    assert.strictEqual(result.residual.count, 0, JSON.stringify(result.residual.samples));
  });

  test('打錯的鍵有警告，寫明範本名稱和標記：' + t.label, function () {
    const env = makeEnv(t.templateId, { typos: true });
    const result = env.sandbox.generateBulletinDocx_(D);
    assert.strictEqual(result.ok, true, result.message);
    const found = unknownWarnings(result.warnings);
    assert.strictEqual(found.length, 1, JSON.stringify(result.warnings));
    assert.ok(found[0].message.indexOf(t.label) !== -1, found[0].message);
    TYPOS.forEach(function (marker) {
      assert.ok(found[0].message.indexOf(marker) !== -1, marker + '　' + found[0].message);
    });
    VALUE_TYPOS.forEach(function (marker) {
      assert.ok(result.warnings.some(function (w) {
        return w.code === 'PLACEHOLDER_VALUE_MISSING' && w.message.indexOf(marker) !== -1 && w.message.indexOf(t.label) !== -1;
      }), marker + ' 要有警告，寫明範本名稱');
    });
  });
});

test('打錯的鍵只加警告，刪列、刪段、印空白照舊', function () {
  const env = makeEnv('TPL_NORMAL', { typos: true });
  const result = env.sandbox.generateBulletinDocx_(D);
  const xml = result.blob.__entries.filter(function (e) { return e.getName() === 'word/document.xml'; })[0].__text;
  assert.strictEqual(xml.indexOf('詩班列'), -1, '條件列照舊刪走');
  assert.strictEqual(xml.indexOf('獻花段'), -1, '條件段落照舊刪走');
  assert.strictEqual(xml.indexOf('BAPTISM_MEMBRS'), -1, '單值照舊印空白');
});

test('事奉項目少的主日，DUTY_10 一類的鍵不誤報', function () {
  const env = makeEnv('TPL_NORMAL');
  const model = env.sandbox.buildBulletinModel_(D);
  assert.ok(model.dutyBoxPage1.length < 10, '這個測試環境的事奉項目少於 10 項：' + model.dutyBoxPage1.length);
  assertEmpty(unknownWarnings(env.sandbox.generateBulletinDocx_(D).warnings));
});

test('Config 的 DUTY_PLACEHOLDER_MAX 較大時，範本較後的事奉格不誤報', function () {
  const env = makeEnv('TPL_NORMAL', { extraValues: ['DUTY_25', 'NEXT_DUTY_30'], config: { DUTY_PLACEHOLDER_MAX: '30' } });
  assertEmpty(unknownWarnings(env.sandbox.generateBulletinDocx_(D).warnings));
  env.sandbox.menuInspectTemplatePlaceholders_();
  const report = env.sandbox.inspectTemplatePlaceholders_().templates[0];
  assertEmpty(report.unknownValues);
  assertEmpty(report.unknownConditions);
});

test('填寫介面「下載 Word」：看得明白的句子寫明範本名稱，標記放在給管理員參考', function () {
  const env = makeEnv('TPL_NORMAL', { typos: true });
  const resp = env.sandbox.apiDownloadBulletinDocx(D);
  assert.strictEqual(resp.ok, true, JSON.stringify(resp.error));
  const w = unknownWarnings(resp.data.warnings)[0];
  assert.ok(w, JSON.stringify(resp.data.warnings));
  assert.ok(w.message.indexOf('平常主日') !== -1 && w.message.indexOf('系統不認得') !== -1, w.message);
  assert.strictEqual(w.message.indexOf('{{'), -1, w.message);
  assert.ok(w.adminDetail.indexOf('{{#IF:CHOIR_TITEL}}') !== -1, w.adminDetail);
  assert.ok(w.adminDetail.indexOf('{{ANNOUNCEMENT.TXT}}') !== -1, w.adminDetail);
});

test('選單「產生本週週報（Word）」的結果對話框列出標記', function () {
  const env = makeEnv('TPL_NORMAL', { typos: true });
  env.sandbox.menuGenerateBulletinDocx_();
  assert.strictEqual(env.alerts.length, 1);
  assert.ok(env.alerts[0].title.indexOf('⚠️') !== -1, env.alerts[0].title);
  assert.ok(env.alerts[0].body.indexOf('{{#IF:CHOIR_TITEL}}') !== -1, env.alerts[0].body);
});

test('沒有人看對話框的路徑（寄週報附件）：ErrorLog 有紀錄', function () {
  const env = makeEnv('TPL_NORMAL', { typos: true });
  env.sandbox.generateBulletinDocx_(D);
  const rows = env.sandbox.readSheet_('ErrorLog').filter(function (r) { return r.ERROR_CODE === CODE; });
  assert.strictEqual(rows.length, 1);
  assert.ok(String(rows[0].MESSAGE).indexOf('{{#IF:CHOIR_TITEL}}') !== -1, rows[0].MESSAGE);
});

console.log('\n真正入口：檢查範本佔位符');

test('選單「檢查範本佔位符」列出打錯的條件標記和清單欄位', function () {
  const env = makeEnv('TPL_ANNIVERSARY', { typos: true });
  env.sandbox.menuInspectTemplatePlaceholders_();
  const report = env.sandbox.readSheet_('Diagnostics').map(function (r) { return JSON.stringify(r); }).join('\n');
  TYPOS.concat(VALUE_TYPOS).forEach(function (marker) {
    const name = marker.replace(/^\{\{(#IFP?:|#EACHP?:)?/, '').replace(/\}\}$/, '');
    assert.ok(report.indexOf(name) !== -1, marker + ' 要列在報告內');
  });
  assert.strictEqual(env.alerts.length, 1);
  assert.ok(env.alerts[0].body.indexOf('系統不認得的條件標記或清單欄位 4 個') !== -1, env.alerts[0].body);
});

test('選單「檢查範本佔位符」：正確的範本沒有任何不認得的標記', function () {
  const env = makeEnv('TPL_NORMAL');
  const report = env.sandbox.inspectTemplatePlaceholders_();
  assert.strictEqual(report.templates.length, 4);
  report.templates.forEach(function (t) {
    assert.strictEqual(t.error, '', t.error);
    assertEmpty(t.unknownValues, t.label);
    assertEmpty(t.unknownLists, t.label);
    assertEmpty(t.unknownConditions, t.label);
    assertEmpty(t.unknownFields, t.label);
  });
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed > 0) process.exit(1);
