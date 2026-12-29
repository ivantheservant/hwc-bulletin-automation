#!/usr/bin/env node
/**
 * tests/contentresume.test.js
 *
 * 獨立審查 C-04：建立內容表中途失敗，下一次要用**同一個檔案**補完，不可以多建一份，
 * 亦不可以把未完成的檔案當成正常內容表（匯入、自動同步、邀請信）。
 *
 * 在建檔之後的每個主要步驟各拋一次錯，再經真正入口（填寫介面、選單、每日觸發器）執行一次，
 * 結果要與一次做完相同。
 *
 * 執行方式：node tests/contentresume.test.js
 * 離開碼：0＝全部通過　1＝有測試失敗
 */

'use strict';

const assert = require('assert');
const { FAKE_FOLDER_ID, QUARTER_ID, SERVICE_DATES, makeEnv } = require('./helpers/contentCreateEnv');

let pass = 0;
let fail = 0;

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

/** 一次執行內中途停下：第 nth 次呼叫 name 時拋錯（只拋一次）。回傳「有沒有真的拋過」。 */
function failOnce(env, name, nth, when) {
  const original = env.sandbox[name];
  assert.strictEqual(typeof original, 'function', '沒有這個函式：' + name);
  let calls = 0;
  let fired = false;
  env.sandbox[name] = function () {
    if (!when || when.apply(null, arguments)) calls++;
    if (!fired && calls === nth) {
      fired = true;
      throw new Error('假的：' + name + ' 中途失敗');
    }
    return original.apply(this, arguments);
  };
  return function () { return fired; };
}

/** 令下一次搬資料夾拋錯。 */
function failMoveOnce(env) {
  const original = env.sandbox.DriveApp.getFileById;
  let fired = false;
  env.sandbox.DriveApp.getFileById = function (id) {
    const file = original(id);
    const move = file.moveTo;
    file.moveTo = function (folder) {
      if (!fired) { fired = true; throw new Error('假的：搬資料夾失敗'); }
      return move.call(file, folder);
    };
    return file;
  };
  return function () { return fired; };
}

/** 內容表全部看得到的狀態。 */
function snapshot(env) {
  const ss = env.contentSpreadsheet();
  return ss.getSheets().map(function (s) {
    const data = s.__data.map(function (row) {
      const copy = row.slice();
      while (copy.length && (copy[copy.length - 1] === '' || copy[copy.length - 1] === undefined)) copy.pop();
      return copy;
    });
    while (data.length && data[data.length - 1].length === 0) data.pop();
    return {
      name: s.getName(),
      data: data,
      notes: s.__notes,
      formats: Object.keys(s.__numberFormats).length,
      validations: Object.keys(s.__validations).sort().join('|'),
      protections: s.__protections.map(function (p) {
        return [p.description, p.warningOnly, p.unprotected.map(function (r) {
          return [r.getRow(), r.getColumn(), r.getNumRows(), r.getNumColumns()].join(',');
        })];
      }),
      frozen: [s.getFrozenRows(), s.getFrozenColumns()]
    };
  });
}

/** 一次做完的樣子（比較用）。 */
const reference = (function () {
  const env = makeEnv({ todayIso: '2027-10-20' });
  const result = env.sandbox.buildOrRefreshContentSheet_(QUARTER_ID);
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  return { sheets: snapshot(env), drive: env.driveFiles[result.fileId] };
})();

/** 經填寫介面「更新本季內容表…／建立內容表…」的真正入口。 */
function runFromWebApp(env) {
  const preview = env.sandbox.apiPreviewContentSheetBuild(QUARTER_ID);
  assert.strictEqual(preview.ok, true, JSON.stringify(preview));
  assert.strictEqual(preview.data.ok, true, preview.data.message);
  const run = env.sandbox.apiRunContentSheetBuild(QUARTER_ID);
  assert.strictEqual(run.ok, true, JSON.stringify(run));
  assert.strictEqual(run.data.ok, true, run.data.message);
}

function runFromMenu(env) {
  env.sandbox.menuCreateContentSheet_();
}

function runFromDailyTrigger(env) {
  env.sandbox.dailyQuarterAutoCreateTrigger_();
}

/** 補做之後：一個檔案、一行登記、內容與一次做完相同、記號清除。 */
function assertCompleted(env) {
  const files = Object.keys(env.createdSpreadsheets);
  assert.strictEqual(files.length, 1, '多建了檔案：' + files.join('、'));
  const rows = env.sandbox.readSheet_('ContentSheets').filter(function (r) { return r.QUARTER_ID === QUARTER_ID; });
  assert.strictEqual(rows.length, 1, '登記行應該只有一行，實際 ' + rows.length);
  assert.strictEqual(rows[0].FILE_ID, files[0]);
  assert.strictEqual(rows[0].ACTIVE, true);
  assert.strictEqual(env.driveFiles[files[0]].movedTo, FAKE_FOLDER_ID, '要在指定資料夾');
  assert.strictEqual(JSON.stringify(env.driveFiles[files[0]].sharing), JSON.stringify(reference.drive.sharing), '權限');
  assert.strictEqual(JSON.stringify(snapshot(env)), JSON.stringify(reference.sheets), '內容與一次做完不同');
  assert.strictEqual(env.sandbox.findContentSheetRow_(QUARTER_ID) !== null, true, '完成之後要當正常內容表');
}

/** 建檔之後的主要步驟（[名稱, 注入方法]）。 */
const STEPS = [
  ['搬資料夾', failMoveOnce],
  ['寫登記行', function (env) { return failOnce(env, 'appendContentSheetRow_', 1); }],
  ['停用舊覆寫的計畫', function (env) { return failOnce(env, 'planContentSheetV3Upgrade_', 1, function (i) { return i && i.fieldOverrides; }); }],
  ['v4 整理', function (env) { return failOnce(env, 'applyContentSheetV4_', 1); }],
  ['寫「崇拜程序」的行', function (env) { return failOnce(env, 'writeContentRows_', 1); }],
  ['套「崇拜程序」版面', function (env) { return failOnce(env, 'applyContentTabLayout_', 1); }],
  ['鎖日期欄', function (env) { return failOnce(env, 'ensureContentTabDateLock_', 1); }],
  ['寫「崇拜人數」的行', function (env) { return failOnce(env, 'writeContentRows_', 2); }],
  ['套「崇拜人數」版面', function (env) { return failOnce(env, 'applyContentTabLayout_', 2); }],
  ['套第三張分頁版面', function (env) { return failOnce(env, 'applyContentTabLayout_', 4); }],
  ['套第五張分頁版面', function (env) { return failOnce(env, 'applyContentTabLayout_', 6); }],
  ['寫示範行', function (env) { return failOnce(env, 'writeContentRows_', 3); }],
  ['第二次寫示範行', function (env) { return failOnce(env, 'writeContentRows_', 4); }],
  ['排序', function (env) { return failOnce(env, 'sortContentListTabs_', 1); }],
  ['寫 _說明', function (env) { return failOnce(env, 'applyContentInstructionsTab_', 1); }],
  ['夏令時間行', function (env) { return failOnce(env, 'applyDaylightSavingRows_', 1); }],
  ['設權限', function (env) { return failOnce(env, 'applyContentSheetSharing_', 1); }],
  ['排分頁次序', function (env) { return failOnce(env, 'arrangeContentTabs_', 1); }],
  ['清版面快取', function (env) { return failOnce(env, 'forgetContentSheetSchemaStatus_', 1); }],
  ['寫建立紀錄', function (env) {
    return failOnce(env, 'appendAuditLog_', 1, function (e) { return e && e.action === 'CONTENT_SHEET_CREATE'; });
  }]
];

/** 第一次（中途失敗）：直接叫建立函式，拋出的錯吞掉。 */
function halfBuild(env, inject) {
  const fired = inject(env);
  let threw = false;
  try {
    env.sandbox.buildOrRefreshContentSheet_(QUARTER_ID);
  } catch (err) {
    threw = true;
  }
  assert.strictEqual(fired(), true, '注入點沒有被叫到');
  assert.strictEqual(threw, true, '應該中途停下');
}

STEPS.forEach(function (step, index) {
  // 三個真正入口輪流用。
  const entry = [['填寫介面', runFromWebApp], ['選單', runFromMenu], ['每日觸發器', runFromDailyTrigger]][index % 3];
  test('中途失敗於「' + step[0] + '」→ 由' + entry[0] + '再執行一次：同一個檔案補完，與一次做完相同', function () {
    const env = makeEnv({ todayIso: '2027-10-20' });
    halfBuild(env, step[1]);
    assert.strictEqual(Object.keys(env.createdSpreadsheets).length, 1);
    entry[1](env);
    assertCompleted(env);
  });
});

test('每個步驟由每日觸發器入口亦補得完', function () {
  STEPS.forEach(function (step) {
    const env = makeEnv({ todayIso: '2027-10-20' });
    halfBuild(env, step[1]);
    runFromDailyTrigger(env);
    try {
      assertCompleted(env);
    } catch (err) {
      throw new Error('步驟「' + step[0] + '」：' + err.message);
    }
  });
});

test('第 1、2 行寫到一半（只寫了中文標題）亦補得完', function () {
  ['崇拜程序', '家事報告'].forEach(function (tabName) {
    const env = makeEnv({ todayIso: '2027-10-20' });
    const original = env.sandbox.applyContentTabLayout_;
    let fired = false;
    env.sandbox.applyContentTabLayout_ = function (sheet, def, options) {
      if (!fired && def.tabName === tabName) {
        fired = true;
        sheet.getRange(1, 1, 1, def.headers.length).setValues([def.headers]);
        throw new Error('假的：寫完第 1 行就停');
      }
      return original(sheet, def, options);
    };
    assert.throws(function () { env.sandbox.buildOrRefreshContentSheet_(QUARTER_ID); });
    runFromWebApp(env);
    assertCompleted(env);
  });
});

test('連續失敗兩次，第三次完成：仍然只有一個檔案', function () {
  const env = makeEnv({ todayIso: '2027-10-20' });
  halfBuild(env, STEPS[5][1]);
  const fired = failOnce(env, 'applyContentSheetSharing_', 1);
  runFromDailyTrigger(env);
  assert.strictEqual(fired(), true);
  runFromDailyTrigger(env);
  assertCompleted(env);
});

test('未完成之前已經有人填了：補做不清除', function () {
  const env = makeEnv({ todayIso: '2027-10-20' });
  halfBuild(env, function (e) { return failOnce(e, 'sortContentListTabs_', 1); });
  const ss = env.contentSpreadsheet();
  const news = ss.getSheetByName('家事報告');
  const newsRow = news.getLastRow() + 1;
  news.getRange(newsRow, 1, 1, 5).setValues([[SERVICE_DATES[1], '', 'TRUE', '1', '同工填的報告']]);
  const worship = ss.getSheetByName('崇拜程序');
  worship.getRange(3, 2).setValue('同工填的經文');
  runFromWebApp(env);
  assert.strictEqual(Object.keys(env.createdSpreadsheets).length, 1);
  const newsText = JSON.stringify(ss.getSheetByName('家事報告').__data);
  assert.ok(newsText.indexOf('同工填的報告') !== -1, newsText);
  assert.strictEqual(newsText.split('同工填的報告').length - 1, 1);
  assert.strictEqual(ss.getSheetByName('崇拜程序').getRange(3, 2).getValue(), '同工填的經文');
});

test('未完成期間：匯入、自動同步、邀請信都不理它，週報一格不動；狀態列講明', function () {
  const env = makeEnv({ todayIso: '2027-10-20' });
  halfBuild(env, function (e) { return failOnce(e, 'applyContentSheetSharing_', 1); });
  const sb = env.sandbox;
  // 內容表內有字：如果被當成正常內容表，匯入會寫入週報。
  env.contentSpreadsheet().getSheetByName('崇拜程序').getRange(3, 2).setValue('不應匯入');
  const before = JSON.stringify(env.sheets.BulletinWeeks.__data || sb.readSheet_('BulletinWeeks'));

  const preview = sb.previewContentImport_(QUARTER_ID);
  assert.strictEqual(preview.ok, false);
  assert.strictEqual(preview.reason, 'CONTENT_SHEET_INCOMPLETE', JSON.stringify(preview));
  assert.ok(preview.message.indexOf('未建立完成，請再按一次') !== -1, preview.message);
  const applied = sb.applyContentImport_(QUARTER_ID);
  assert.strictEqual(applied.ok, false);

  sb.Drive = { Files: { get: function () { return { modifiedTime: '2027-10-19T00:00:00Z' }; } } };
  const sync = sb.runContentAutoSync_({ source: 'TRIGGER', todayIso: '2027-10-20' });
  assert.strictEqual(sync.quarters.length, 0, JSON.stringify(sync));

  assert.strictEqual(JSON.stringify(env.sheets.BulletinWeeks.__data || sb.readSheet_('BulletinWeeks')), before);

  const status = sb.buildContentSheetStatusForWebApp_(QUARTER_ID);
  assert.strictEqual(status.incomplete, true, JSON.stringify(status));
  assert.strictEqual(status.exists, false);
  const invite = sb.sendContentSheetInvite_(QUARTER_ID);
  assert.strictEqual(invite.sent, false);
  assert.strictEqual(invite.reason, 'CONTENT_SHEET_INCOMPLETE');
  assert.strictEqual(env.mail.calls.length, 0);
});

test('狀態列（前端）：未建立完成要講「請再按一次」並有按鈕', function () {
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'ui', 'Script.html'), 'utf8');
  const at = html.indexOf('if (info.incomplete)');
  assert.ok(at !== -1, '沒有處理 incomplete');
  const block = html.slice(at, at + 600);
  assert.ok(block.indexOf('內容表未建立完成，請再按一次') !== -1);
  assert.ok(block.indexOf('startContentSheetUpgrade') !== -1);
});

test('星期一流程（checkOnly，邀請信停用）：未完成的照樣用同一個檔案補完', function () {
  const env = makeEnv({ todayIso: '2027-10-20', config: { CONTENT_SHEET_INVITE_EMAIL_ENABLED: 'FALSE' } });
  halfBuild(env, function (e) { return failOnce(e, 'applyContentSheetV4_', 1); });
  env.sandbox.autoCreateContentSheetsForUpcomingQuarters_();
  assertCompleted(env);
});

['垃圾桶', '刪除'].forEach(function (how) {
  test('未完成的檔案已' + how + '：講明，不靜靜再建', function () {
    const env = makeEnv({ todayIso: '2027-10-20' });
    halfBuild(env, function (e) { return failOnce(e, 'applyContentSheetV4_', 1); });
    const id = Object.keys(env.createdSpreadsheets)[0];
    if (how === '垃圾桶') {
      env.sandbox.DriveApp.getFileById(id);
      env.driveFiles[id].trashed = true;
    } else {
      delete env.createdSpreadsheets[id];
    }
    const preview = env.sandbox.apiPreviewContentSheetBuild(QUARTER_ID);
    assert.strictEqual(preview.data.reason, 'FILE_MISSING', JSON.stringify(preview));
    const run = env.sandbox.apiRunContentSheetBuild(QUARTER_ID);
    assert.strictEqual(run.data.reason, 'FILE_MISSING', JSON.stringify(run));
    runFromDailyTrigger(env);
    assert.strictEqual(Object.keys(env.createdSpreadsheets).length, how === '刪除' ? 0 : 1);
    assert.strictEqual(env.sandbox.readSheet_('ContentSheets').length, 1);
  });
});

test('人手把未完成那一行改為無效之後，照現有做法建一份新的', function () {
  const env = makeEnv({ todayIso: '2027-10-20' });
  halfBuild(env, function (e) { return failOnce(e, 'applyContentSheetV4_', 1); });
  env.sandbox.updateContentSheetField_(QUARTER_ID, 'ACTIVE', false);
  runFromWebApp(env);
  assert.strictEqual(Object.keys(env.createdSpreadsheets).length, 2);
  const active = env.sandbox.readSheet_('ContentSheets').filter(function (r) { return r.ACTIVE === true; });
  assert.strictEqual(active.length, 1);
  assert.strictEqual(active[0].FILE_ID, 'CONTENT_FILE_2');
  assert.ok(env.sandbox.findContentSheetRow_(QUARTER_ID), '新的一份是正常內容表');
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail > 0 ? 1 : 0);
