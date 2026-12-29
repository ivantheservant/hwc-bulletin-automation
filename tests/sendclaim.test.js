#!/usr/bin/env node
/**
 * tests/sendclaim.test.js
 *
 * 獨立審查 A-06：兩個帳戶都安裝了觸發器時，星期一的信與每日管理員摘要各只寄一次。
 * 由真正入口 `weeklyBulletinSendTrigger_()`、`dailyQuarterAutoCreateTrigger_()` 叫下去；
 * 兩個帳戶＝兩次執行共用同一份試算表與指令碼屬性。
 *
 * 執行方式：node tests/sendclaim.test.js
 * 離開碼：0＝全部通過　1＝有測試失敗
 */

'use strict';

const assert = require('assert');
const contentEnv = require('./helpers/contentEnv');
const { defaultFakeLockService } = require('./helpers/loadGas');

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

/** 星期一 2027-10-04 → 目標主日 2027-10-10。 */
function makeEnv(options) {
  const o = options || {};
  const env = contentEnv.makeEnv({ config: Object.assign({
    DRY_RUN: 'FALSE', PREVIEW_SEND_GROUPS: 'CC', PREVIEW_WEBAPP_URL: 'https://example.invalid/exec'
  }, o.config || {}) });
  const sb = env.sandbox;
  env.mails = [];
  env.today = '2027-10-04';
  env.onSend = null;
  sb.MailApp = {
    sendEmail: function (m) {
      env.mails.push(m.to + '｜' + m.subject);
      if (env.onSend) env.onSend();
    },
    getRemainingDailyQuota: function () { return 100; }
  };
  env.lock = defaultFakeLockService();
  sb.LockService = env.lock;
  const original = sb.Utilities.formatDate;
  sb.Utilities.formatDate = function (date, tz, pattern) {
    return pattern === 'yyyy-MM-dd' ? env.today : original(date, tz, pattern);
  };
  sb.writeSheet_(sb.SHEETS.EMAIL_TEMPLATES, sb.seedEmailTemplatesRows_());
  sb.writeSheet_(sb.SHEETS.RECIPIENTS, [
    { RECIPIENT_ID: 'R1', NAME: '假甲', EMAIL: 'a@x.com', GROUP_NAME: 'CC', ACTIVE: true },
    { RECIPIENT_ID: 'R2', NAME: '假乙', EMAIL: 'admin@x.com', GROUP_NAME: 'ADMIN', ACTIVE: true }
  ]);
  return env;
}

function setConfig(env, key, value) {
  const sheet = env.sheets.Config;
  const last = sheet.getLastRow();
  for (let r = 3; r <= last; r++) {
    if (sheet.getRange(r, 1).getValue() === key) { sheet.getRange(r, 2).setValue(value); env.sandbox.clearConfigCache_(); return; }
  }
  throw new Error('Config 沒有 ' + key);
}

function audit(env, action) {
  return env.sandbox.readSheet_('AuditLog').filter(function (r) { return r.ACTION === action; });
}

function errors(env, code) {
  return env.sandbox.readSheet_('ErrorLog').filter(function (r) { return r.ERROR_CODE === code; });
}

// =====================================================================
// 星期一流程
// =====================================================================

test('兩個帳戶先後執行：草稿預覽信只寄一次，第二次寫 WEEKLY_SEND_DUPLICATE', function () {
  const env = makeEnv();
  env.sandbox.weeklyBulletinSendTrigger_();
  const first = env.mails.length;
  assert.ok(first > 0, '第一次應該寄出：' + JSON.stringify(env.sandbox.readSheet_('ErrorLog')));
  env.sandbox.weeklyBulletinSendTrigger_();
  assert.strictEqual(env.mails.length, first, '第二次不應再寄：' + env.mails.join('、'));
  assert.strictEqual(audit(env, 'WEEKLY_SEND_DUPLICATE').length, 1);
  assert.strictEqual(audit(env, 'WEEKLY_SEND_DUPLICATE')[0].ROW_KEY, '2027-10-10');
});

test('第一次寄到一半、第二個帳戶同時執行：不重寄；寄信期間沒有拿着指令碼鎖', function () {
  const env = makeEnv();
  let nested = false;
  let heldDuringSend = null;
  env.onSend = function () {
    heldDuringSend = env.lock.held();
    if (!nested) { nested = true; env.sandbox.weeklyBulletinSendTrigger_(); }
  };
  env.sandbox.weeklyBulletinSendTrigger_();
  assert.strictEqual(env.mails.length, 1, env.mails.join('、'));
  assert.strictEqual(heldDuringSend, false, '寄信期間不可以拿着鎖，否則同工儲存會逾時');
});

test('試行之後改為正式：同一個主日仍然可以寄出', function () {
  const env = makeEnv({ config: { DRY_RUN: 'TRUE' } });
  env.sandbox.weeklyBulletinSendTrigger_();
  env.sandbox.weeklyBulletinSendTrigger_();
  assert.strictEqual(env.mails.length, 0);
  assert.strictEqual(audit(env, 'WEEKLY_SEND_DUPLICATE').length, 1, '試行的第二次亦算重複');
  setConfig(env, 'DRY_RUN', 'FALSE');
  env.sandbox.weeklyBulletinSendTrigger_();
  assert.strictEqual(env.mails.length, 1);
});

test('下一個主日不受影響', function () {
  const env = makeEnv();
  env.sandbox.weeklyBulletinSendTrigger_();
  env.today = '2027-10-11';
  env.sandbox.weeklyBulletinSendTrigger_();
  assert.strictEqual(env.mails.length, 2, env.mails.join('、'));
  assert.strictEqual(audit(env, 'WEEKLY_SEND_DUPLICATE').length, 0);
});

test('過期的登記會清除', function () {
  const env = makeEnv();
  const props = env.sandbox.PropertiesService.getScriptProperties();
  props.setProperty('SEND_CLAIM_WEEKLY_LIVE_2027-09-26', String(Date.now() - 9 * 24 * 3600 * 1000));
  props.setProperty('OTHER_KEY', '1');
  env.sandbox.weeklyBulletinSendTrigger_();
  assert.strictEqual(props.getProperty('SEND_CLAIM_WEEKLY_LIVE_2027-09-26'), null);
  assert.strictEqual(props.getProperty('OTHER_KEY'), '1');
  assert.ok(props.getProperty('SEND_CLAIM_WEEKLY_LIVE_2027-10-10'));
});

test('拿不到指令碼鎖：一封都不寄，記 ErrorLog', function () {
  const env = makeEnv();
  env.lock.getScriptLock().tryLock(0);
  env.sandbox.weeklyBulletinSendTrigger_();
  assert.strictEqual(env.mails.length, 0);
  assert.strictEqual(errors(env, 'WEEKLY_SEND_CLAIM_FAILED').length, 1);
});

test('讀不到登記：一封都不寄，記 ErrorLog', function () {
  const env = makeEnv();
  env.sandbox.PropertiesService = { getScriptProperties: function () { throw new Error('假的：讀不到屬性'); } };
  env.sandbox.weeklyBulletinSendTrigger_();
  assert.strictEqual(env.mails.length, 0);
  assert.strictEqual(errors(env, 'WEEKLY_SEND_CLAIM_FAILED').length, 1);
});

test('選單人手試寄不受登記影響', function () {
  const env = makeEnv();
  env.sandbox.weeklyBulletinSendTrigger_();
  env.sandbox.sendPreviewNotice_('2027-10-10');
  assert.strictEqual(env.mails.length, 2);
});

test('管理員摘要不把 WEEKLY_SEND_DUPLICATE 當成星期一流程已執行', function () {
  const env = makeEnv();
  const flow = env.sandbox.detectWeeklyFlowMissing_({
    todayIso: '2027-10-06', targetIso: '2027-10-10', sendWeekday: 'MONDAY', sendLogRows: [],
    auditRows: [{ ACTION: 'WEEKLY_SEND_DUPLICATE', ROW_KEY: '2027-10-10', TIMESTAMP: new Date(2027, 9, 4) }]
  });
  assert.strictEqual(flow.missing, true);
});

// =====================================================================
// 每日管理員摘要
// =====================================================================

function addTriggerError(env) {
  env.sandbox.writeSheet_(env.sandbox.SHEETS.ERROR_LOG, [{
    TIMESTAMP: new Date(), ACTOR: 'x', SOURCE: 'TRIGGER', FUNCTION_NAME: 'contentAutoSyncTrigger_',
    ERROR_CODE: 'ERROR', MESSAGE: '測試錯誤', DETAIL: ''
  }]);
}

function digestMails(env) {
  return env.mails.filter(function (m) { return m.indexOf('admin@x.com') === 0; });
}

test('管理員摘要：兩個帳戶的每日觸發器先後執行，同一日只寄一次', function () {
  const env = makeEnv();
  addTriggerError(env);
  env.sandbox.dailyQuarterAutoCreateTrigger_();
  assert.strictEqual(digestMails(env).length, 1, env.mails.join('、'));
  // 第二個帳戶仍然見到要通知的事項（清除「上一次摘要時間」，假工作表的 TIMESTAMP 只保留日期）。
  env.sandbox.PropertiesService.getScriptProperties().deleteProperty('ADMIN_DIGEST_LAST_AT');
  env.sandbox.dailyQuarterAutoCreateTrigger_();
  assert.strictEqual(digestMails(env).length, 1, env.mails.join('、'));
  assert.strictEqual(audit(env, 'ADMIN_DIGEST_DUPLICATE').length, 1);
});

test('管理員摘要：寄到一半第二個帳戶同時執行，不重寄；翌日照寄', function () {
  const env = makeEnv();
  addTriggerError(env);
  let nested = false;
  env.onSend = function () {
    if (!nested) { nested = true; env.sandbox.dailyQuarterAutoCreateTrigger_(); }
  };
  env.sandbox.dailyQuarterAutoCreateTrigger_();
  assert.strictEqual(digestMails(env).length, 1, env.mails.join('、'));
  env.onSend = null;
  env.today = '2027-10-05';
  addTriggerError(env);
  env.sandbox.dailyQuarterAutoCreateTrigger_();
  assert.strictEqual(digestMails(env).length, 2, env.mails.join('、'));
});

test('管理員摘要：第一個帳戶一封都寄不出 → 撤回登記，第二個帳戶補寄', function () {
  const env = makeEnv();
  addTriggerError(env);
  env.onSend = function () { env.mails.pop(); throw new Error('假的：額度用完'); };
  env.sandbox.dailyQuarterAutoCreateTrigger_();
  assert.strictEqual(digestMails(env).length, 0);
  env.onSend = null;
  env.sandbox.PropertiesService.getScriptProperties().deleteProperty('ADMIN_DIGEST_LAST_AT');
  addTriggerError(env);
  env.sandbox.dailyQuarterAutoCreateTrigger_();
  assert.strictEqual(digestMails(env).length, 1, env.mails.join('、'));
});

test('「查看觸發器狀態」講明移交後要移除舊帳戶的觸發器', function () {
  const env = makeEnv();
  const status = env.sandbox.buildTriggerStatusLines_({ ok: true, items: [], unknown: [], total: 0 });
  assert.ok(Array.from(status.lines).join('\n').indexOf('移交後要用舊帳戶登入，移除它自己安裝的觸發器') !== -1);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail > 0 ? 1 : 0);
