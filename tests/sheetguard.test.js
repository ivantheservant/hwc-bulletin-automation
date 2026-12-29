#!/usr/bin/env node
/**
 * tests/sheetguard.test.js
 *
 * 獨立審查 A-10：「初始化工作表」以前無條件改寫第 2 行機器鍵，欄位移位會被「蓋成正確」，之後讀寫全部錯欄。
 *
 * 由真正入口（選單 `menuInitializeAllSheets_`、`menuCheckSheetSchema_`、填寫介面 `apiSaveWeek`）叫下去。
 *
 * 執行方式：node tests/sheetguard.test.js
 */

'use strict';

const assert = require('assert');
const { makeFillEnv } = require('./helpers/fillEnv');
const { makeFakeSheet } = require('./helpers/fakeSpreadsheet');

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

function makeEnv() {
  const alerts = [];
  const env = makeFillEnv({
    ui: { alert: function (title, body) { alerts.push({ title: title, body: body }); return 'OK'; } }
  });
  const ss = env.sandbox.SpreadsheetApp.getActiveSpreadsheet();
  ss.insertSheet = function (name) {
    const sheet = makeFakeSheet([], [], []);
    sheet.setName(name);
    env.sheets[name] = sheet;
    return sheet;
  };
  // 先做一次，令每一張工作表都存在。
  env.sandbox.initializeAllSheets_();
  alerts.length = 0;
  return Object.assign({ alerts: alerts }, env);
}

/** 工作表第 1、2 行（照現有內容的闊度）。 */
function headerRows(sheet) {
  return sheet.getRange(1, 1, 2, sheet.getLastColumn()).getValues().map(function (r) { return Array.from(r); });
}

function defOf(env, id) {
  return env.sandbox.COLUMNS[id];
}

function sheetOf(env, id) {
  return env.sheets[env.sandbox.SHEETS[id]];
}

/** 改第 2 行第 col 欄（1 起算）。 */
function setKey(env, id, col, value) {
  sheetOf(env, id).getRange(2, col).setValue(value);
}

function snapshot(sheet) {
  return JSON.stringify(sheet.getRange(1, 1, sheet.getLastRow(), Math.max(1, sheet.getLastColumn())).getValues());
}

function auditRows(env, action) {
  return env.sandbox.readSheet_('AuditLog').filter(function (r) { return r.ACTION === action; });
}

/** 把一種改動套到 BulletinWeeks，回傳 {column, expected, actual}。 */
const CHANGES = {
  '次序不同': function (env, keys) {
    setKey(env, 'BULLETIN_WEEKS', 3, keys[3]);
    setKey(env, 'BULLETIN_WEEKS', 4, keys[2]);
    return { column: 3, expected: keys[2], actual: keys[3] };
  },
  '中間空白': function (env, keys) {
    setKey(env, 'BULLETIN_WEEKS', 5, '');
    return { column: 5, expected: keys[4], actual: '（空白）' };
  },
  '多了欄': function (env, keys) {
    setKey(env, 'BULLETIN_WEEKS', keys.length + 1, 'MY_OWN_COLUMN');
    return { column: keys.length + 1, expected: '（沒有這一欄）', actual: 'MY_OWN_COLUMN' };
  },
  '少了中間一欄': function (env, keys) {
    for (let col = 6; col <= keys.length; col++) setKey(env, 'BULLETIN_WEEKS', col, keys[col] || '');
    return { column: 6, expected: keys[5], actual: keys[6] };
  },
  '第 2 行清空但仍有資料': function (env, keys) {
    for (let col = 1; col <= keys.length; col++) setKey(env, 'BULLETIN_WEEKS', col, '');
    return { column: 1, expected: keys[0], actual: '（空白）' };
  }
};

console.log('\n選單「初始化工作表」');

test('新工作表（全空白）照舊寫入兩行標題', function () {
  const env = makeEnv();
  delete env.sheets.ContentSheets;
  env.sandbox.menuInitializeAllSheets_();
  assert.strictEqual(JSON.stringify(headerRows(env.sheets.ContentSheets)[1]), JSON.stringify(defOf(env, 'CONTENT_SHEETS').keys));
  assert.strictEqual(env.alerts[0].title, '初始化完成', env.alerts[0].body);
});

test('尾部欠欄照舊補上', function () {
  const env = makeEnv();
  const def = defOf(env, 'BULLETIN_WEEKS');
  const n = def.keys.length;
  [n - 1, n].forEach(function (col) {
    setKey(env, 'BULLETIN_WEEKS', col, '');
    sheetOf(env, 'BULLETIN_WEEKS').getRange(1, col).setValue('');
  });
  env.sandbox.menuInitializeAllSheets_();
  assert.strictEqual(JSON.stringify(headerRows(sheetOf(env, 'BULLETIN_WEEKS'))),
    JSON.stringify([def.headers, def.keys]));
  assert.strictEqual(env.alerts[0].title, '初始化完成', env.alerts[0].body);
});

test('完全相同：沒有任何拒絕', function () {
  const env = makeEnv();
  const summary = env.sandbox.initializeAllSheets_();
  assert.strictEqual(summary.refusedSheets.length, 0, JSON.stringify(summary.refusedSheets));
});

Object.keys(CHANGES).forEach(function (label) {
  test(label + '：第 1、2 行一格不寫、不套格式；對話框和 AuditLog 列明；其他工作表照樣完成', function () {
    const env = makeEnv();
    const def = defOf(env, 'BULLETIN_WEEKS');
    const sheet = sheetOf(env, 'BULLETIN_WEEKS');
    const expected = CHANGES[label](env, def.keys);
    // 同一次另一張只欠尾部欄位的工作表。
    const other = defOf(env, 'RECIPIENTS');
    setKey(env, 'RECIPIENTS', other.keys.length, '');
    const before = snapshot(sheet);
    sheet.__resetCalls();

    env.sandbox.menuInitializeAllSheets_();

    assert.strictEqual(snapshot(sheet), before, '內容不可以改變');
    assert.strictEqual(sheet.__calls.setValues + sheet.__calls.setValue + sheet.__calls.setNumberFormat + sheet.__calls.clearContent, 0,
      JSON.stringify(sheet.__calls));
    assert.strictEqual(JSON.stringify(headerRows(sheetOf(env, 'RECIPIENTS'))[1]), JSON.stringify(other.keys), '其他工作表照樣完成');

    assert.strictEqual(env.alerts.length, 1);
    const alert = env.alerts[0];
    assert.ok(alert.title.indexOf('⚠️') !== -1, alert.title);
    const line = '工作表「BulletinWeeks」第 ' + expected.column + ' 欄：預期「' + expected.expected
      + '」，實際是「' + expected.actual + '」';
    assert.ok(alert.body.indexOf(line) !== -1, line + '\n' + alert.body);
    assert.ok(alert.body.indexOf('版本記錄還原') !== -1, alert.body);

    const rows = auditRows(env, 'INITIALIZE_SHEET_REFUSED');
    assert.strictEqual(rows.length, 1, JSON.stringify(rows));
    assert.strictEqual(rows[0].SHEET_NAME, 'BulletinWeeks');
    assert.ok(rows[0].NOTES.indexOf(line) !== -1, rows[0].NOTES);
  });
});

test('Config 欄位被改動：照樣完成，不向 Config 寫任何東西', function () {
  const env = makeEnv();
  const sheet = sheetOf(env, 'CONFIG');
  setKey(env, 'CONFIG', 1, 'VALUE');
  setKey(env, 'CONFIG', 2, 'KEY');
  const before = snapshot(sheet);
  env.sandbox.menuInitializeAllSheets_();
  assert.strictEqual(snapshot(sheet), before);
  assert.strictEqual(env.alerts.length, 1);
  assert.ok(env.alerts[0].body.indexOf('工作表「Config」第 1 欄') !== -1, env.alerts[0].body);
});

test('AuditLog 欄位被改動：不向它寫入，改寫 ErrorLog', function () {
  const env = makeEnv();
  const sheet = sheetOf(env, 'AUDIT_LOG');
  setKey(env, 'AUDIT_LOG', 2, 'ACTION');
  setKey(env, 'AUDIT_LOG', 3, 'ACTOR');
  const before = snapshot(sheet);
  env.sandbox.menuInitializeAllSheets_();
  assert.strictEqual(snapshot(sheet), before);
  const errors = env.sandbox.readSheet_('ErrorLog').filter(function (r) { return r.ERROR_CODE === 'SHEET_COLUMNS_CHANGED'; });
  assert.strictEqual(errors.length, 1);
  assert.ok(errors[0].MESSAGE.indexOf('工作表「AuditLog」第 2 欄') !== -1, errors[0].MESSAGE);
});

console.log('\n讀取和結構檢查的訊息');

function readError(env) {
  try {
    env.sandbox.readSheet_('BulletinWeeks');
  } catch (err) {
    return err.message;
  }
  throw new Error('應該拋錯');
}

test('讀取：只欠尾部欄位 → 按「初始化工作表」', function () {
  const env = makeEnv();
  setKey(env, 'BULLETIN_WEEKS', defOf(env, 'BULLETIN_WEEKS').keys.length, '');
  const message = readError(env);
  assert.ok(message.indexOf('請執行「初始化工作表」補上') !== -1, message);
  assert.strictEqual(message.indexOf('版本記錄'), -1, message);
});

test('讀取：欄位被改動 → 用版本記錄還原，不要按「初始化工作表」', function () {
  const env = makeEnv();
  CHANGES['次序不同'](env, defOf(env, 'BULLETIN_WEEKS').keys);
  const message = readError(env);
  assert.ok(message.indexOf('請用版本記錄還原，不要按「初始化工作表」') !== -1, message);
});

test('選單「檢查工作表結構」：欄位被改動不叫人按「初始化工作表」', function () {
  const env = makeEnv();
  CHANGES['次序不同'](env, defOf(env, 'BULLETIN_WEEKS').keys);
  env.sandbox.menuCheckSheetSchema_();
  const body = env.alerts[0].body;
  assert.ok(body.indexOf('不要按「初始化工作表」') !== -1, body);
  assert.strictEqual(body.indexOf('請先在試算表按'), -1, body);
});

test('填寫介面「儲存」：欄位被改動時，幹事看到通知管理員，技術內容講明不要初始化', function () {
  const env = makeEnv();
  CHANGES['次序不同'](env, defOf(env, 'BULLETIN_WEEKS').keys);
  const resp = env.sandbox.apiSaveWeek({ isoDate: '2027-11-07', fields: {} });
  assert.strictEqual(resp.ok, false);
  assert.strictEqual(resp.error.code, 'SCHEMA_OUTDATED', JSON.stringify(resp.error));
  assert.strictEqual(resp.error.message.indexOf('初始化'), -1, resp.error.message);
  assert.ok(resp.error.adminDetail.indexOf('不要按「初始化工作表」') !== -1, resp.error.adminDetail);
});

test('只欠尾部欄位時，「檢查工作表結構」照舊叫人按「初始化工作表」', function () {
  const env = makeEnv();
  setKey(env, 'BULLETIN_WEEKS', defOf(env, 'BULLETIN_WEEKS').keys.length, '');
  env.sandbox.menuCheckSheetSchema_();
  assert.ok(env.alerts[0].body.indexOf('初始化工作表」。') !== -1, env.alerts[0].body);
  assert.strictEqual(env.alerts[0].body.indexOf('版本記錄'), -1, env.alerts[0].body);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed > 0) process.exit(1);
