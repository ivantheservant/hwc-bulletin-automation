#!/usr/bin/env node
/**
 * tests/generatedefault.test.js
 *
 * 獨立審查 A-19：選單「產生本週週報（Word）」留空時用下一個要寄的主日，不用 ROSTER_TEST_DATE。
 * 由選單入口 `menuGenerateBulletinDocx_()` 叫下去。
 *
 * 執行方式：node tests/generatedefault.test.js
 * 離開碼：0＝全部通過　1＝有測試失敗
 */

'use strict';

const assert = require('assert');
const { makeWordEnv, weekRowOf } = require('./helpers/wordEnv');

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

const D = '2027-11-07';
const D_NEXT = '2027-11-14';
const TEST_DATE = D;          // ROSTER_TEST_DATE 指向 D；今日定在 D 之後，下一個主日是 D_NEXT。

/**
 * Args: o {{typed:string=, today:string=, button:string=}=}
 */
function makeEnv(o) {
  const opts = o || {};
  const env = makeWordEnv({ config: { ROSTER_TEST_DATE: TEST_DATE } });
  const sb = env.sandbox;
  const today = opts.today === undefined ? '2027-11-08' : opts.today;
  const original = sb.Utilities.formatDate;
  sb.Utilities.formatDate = function (date, tz, pattern) {
    // 「現在」＝和真正的時鐘相差 5 秒之內；不可以用年份分辨，否則到了 2027 年就失效。
    return pattern === 'yyyy-MM-dd' && date && Math.abs(date.getTime() - Date.now()) < 5000 ? today : original(date, tz, pattern);
  };
  env.prompts = [];
  const ui = sb.SpreadsheetApp.getUi();
  ui.prompt = function (title, body) {
    env.prompts.push(body);
    return {
      getSelectedButton: function () { return opts.button || ui.Button.OK; },
      getResponseText: function () { return opts.typed || ''; }
    };
  };
  sb.SpreadsheetApp.getUi = function () { return ui; };
  return env;
}

function docId(env, iso) { return String(weekRowOf(env, iso).DOC_ID || ''); }

test('留空：產生下一個要寄的主日，對話框寫明日期；ROSTER_TEST_DATE 那一期不受影響', function () {
  const env = makeEnv();
  env.sandbox.menuGenerateBulletinDocx_();
  assert.ok(env.prompts[0].indexOf('留空＝' + D_NEXT) !== -1, env.prompts[0]);
  assert.ok(docId(env, D_NEXT) !== '', JSON.stringify(env.alerts));
  assert.strictEqual(docId(env, D), '', '不可以覆寫 ROSTER_TEST_DATE 那一期');
});

test('輸入日期：照輸入的日期產生', function () {
  const env = makeEnv({ typed: ' ' + D + ' ' });
  env.sandbox.menuGenerateBulletinDocx_();
  assert.ok(docId(env, D) !== '', JSON.stringify(env.alerts));
  assert.strictEqual(docId(env, D_NEXT), '');
});

test('算不出下一個主日、留空：不產生，請用戶輸入日期', function () {
  const env = makeEnv({ today: '不是日期' });
  env.sandbox.menuGenerateBulletinDocx_();
  assert.ok(env.prompts[0].indexOf('請輸入主日日期') !== -1 && env.prompts[0].indexOf('算不出') !== -1, env.prompts[0]);
  assert.strictEqual(env.prompts[0].indexOf(TEST_DATE), -1, env.prompts[0]);
  assert.strictEqual(env.drive.createdFiles.length, 0);
  assert.strictEqual(env.alerts.length, 1);
  assert.ok(env.alerts[0].body.indexOf('沒有產生任何檔案') !== -1, env.alerts[0].body);
});

test('算不出下一個主日、有輸入日期：照樣產生', function () {
  const env = makeEnv({ today: '不是日期', typed: D });
  env.sandbox.menuGenerateBulletinDocx_();
  assert.ok(docId(env, D) !== '', JSON.stringify(env.alerts));
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail > 0 ? 1 : 0);
