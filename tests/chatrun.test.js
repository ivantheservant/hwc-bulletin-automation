#!/usr/bin/env node
/**
 * tests/chatrun.test.js
 *
 * AI 助手第一階段 B 組：執行、紀錄、電郵、確認碼、還原（src/ChatRun.gs、ChatLog.gs、ChatMail.gs）。
 * 一律經真正入口 apiCheckChatCommand()／apiRunChatCommand()。全部是假資料。
 *
 * 執行方式：node tests/chatrun.test.js
 */

'use strict';

const assert = require('assert');
const { makeChatEnv, cmd, plain, makeRunner, D1, D2, D3, EDITOR } = require('./helpers/chatEnv');

const T = makeRunner();
const test = T.test;
function row(res, i) { return res.data.batches[0].rows[i || 0]; }

console.log('\n執行');

test('R-1 合格的行經 saveWeekFromWebApp_() 一次寫入；不合格的行不寫；有 AuditLog、版本記錄、指令紀錄', function () {
  const env = makeChatEnv();
  let saves = 0;
  const real = env.sandbox.saveWeekFromWebApp_;
  env.sandbox.saveWeekFromWebApp_ = function (p, t) { saves++; return real(p, t); };
  const res = env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲｜原文=序樂甲', '填寫欄位｜欄位=詩歌頌讚｜原本=詩歌甲｜內容=詩歌乙', '填寫欄位｜欄位=證道講題｜內容=丙']));
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.deepStrictEqual(res.data.batches[0].rows.map(function (r) { return r.status; }), ['已執行', '已執行', '不合格']);
  assert.strictEqual(res.data.batches[0].status, '需要處理');
  assert.strictEqual(saves, 1);
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
  assert.strictEqual(env.week(D2).HYMN_PRAISE, '詩歌乙');
  assert.strictEqual(env.week(D2).SERMON_TITLE, '講題2');
  assert.strictEqual(env.week(D1).HYMN_PRAISE, '詩歌甲');
  const actions = env.rows('AuditLog').map(function (r) { return r.ACTION; });
  assert.ok(actions.indexOf('WEBAPP_SAVE_WEEK') !== -1 && actions.indexOf('CHAT_COMMAND_EXECUTED') !== -1);
  assert.strictEqual(env.rows('WeekSnapshots').length, 1);
  const log = env.log();
  assert.deepStrictEqual(log.map(function (r) { return [r.BATCH_ID, r.LINE_NO, r.STATUS]; }),
    [['B1', 0, '需要處理'], ['B1', 1, '已執行'], ['B1', 2, '已執行'], ['B1', 3, '不合格']]);
  assert.strictEqual(log[0].SUBMITTED_BY, EDITOR);
  assert.ok(JSON.parse(log[1].CHANGES_JSON)[0].snapshotId, '要記下儲存之前的版本');
});

test('R-2 換行記號寫入時變回換行；清空寫「留空」；以 = 開頭的內容經公式防護', function () {
  const env = makeChatEnv();
  env.run(cmd('B1', D2, ['填寫欄位｜欄位=宣召經文｜內容=第一行〔換行〕第二行', '填寫欄位｜欄位=詩歌頌讚｜原本=詩歌甲｜內容=留空', '填寫欄位｜欄位=序樂｜內容==1+1']));
  assert.strictEqual(env.week(D2).CALL_TEXT, '第一行\n第二行');
  assert.strictEqual(env.week(D2).HYMN_PRAISE, '');
  assert.strictEqual(env.week(D2).PRELUDE, '=1+1');
  assert.ok(env.sheets.BulletinWeeks.__escapedValues.has('=1+1'));
});

test('R-3 同一批不可以執行兩次；同一編號而內容不同就改用新編號並寫明', function () {
  const env = makeChatEnv();
  const text = cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲']);
  assert.strictEqual(row(env.run(text)).status, '已執行');
  const again = env.run(text);
  assert.ok(/已經在/.test(again.data.batches[0].error), JSON.stringify(again));
  assert.strictEqual(env.log().length, 2);
  const other = env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜原本=甲｜內容=乙']));
  assert.strictEqual(other.data.batches[0].id, 'B1-2');
  assert.ok(/B1-2（指令寫 B1，這個編號已經用過）/.test(other.data.resultText));
  assert.strictEqual(env.week(D2).PRELUDE, '乙');
  assert.strictEqual(env.run(cmd('B1', D3, ['填寫欄位｜欄位=序樂｜內容=甲'])).data.batches[0].id, 'B1', '另一個主日可以用同一編號');
});

test('R-4 沒有權限：只可以看的用戶、不在名單的人，核對和執行都不可以，一格都不寫', function () {
  const env = makeChatEnv({ config: { WEBAPP_VIEWER_EMAILS: 'viewer@x.com' } });
  const text = cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲']);
  const fp = env.check(text).data.fingerprint;
  [['viewer@x.com', 'VIEW_ONLY'], ['stranger@x.com', 'FORBIDDEN']].forEach(function (p) {
    env.setUser(p[0]);
    ['apiCheckChatCommand', 'apiRunChatCommand', 'apiListChatBatches', 'apiGetChatStatusText'].forEach(function (api) {
      const res = plain(env.sandbox[api](text, fp));
      assert.strictEqual(res.ok, false, api);
      assert.strictEqual(res.error.code, p[1], api);
    });
  });
  assert.strictEqual(env.week(D2).PRELUDE, '');
  assert.strictEqual(env.log().length, 0);
});

test('R-5 核對之後資料被別人改過 ⇒ 不執行；拿不到鎖 ⇒ 不執行並說明', function () {
  const env = makeChatEnv();
  const text = cmd('B1', D2, ['填寫欄位｜欄位=詩歌頌讚｜原本=詩歌甲｜內容=詩歌乙']);
  const fp = env.check(text).data.fingerprint;
  env.run(cmd('B7', D2, ['填寫欄位｜欄位=詩歌頌讚｜原本=詩歌甲｜內容=別人改的']));
  const res = plain(env.sandbox.apiRunChatCommand(text, fp));
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.error.code, 'CHAT_PLAN_CHANGED');
  assert.strictEqual(env.week(D2).HYMN_PRAISE, '別人改的');
  assert.strictEqual(env.rows('ErrorLog').length, 0, '這是正常的擋駕，不是故障');

  const busy = makeChatEnv();
  const busyFp = busy.check(text).data.fingerprint;
  busy.sandbox.LockService = { getScriptLock: function () { return { tryLock: function () { return false; }, releaseLock: function () {} }; } };
  const locked = plain(busy.sandbox.apiRunChatCommand(text, busyFp));
  assert.strictEqual(locked.error.code, 'LOCK_TIMEOUT');
  assert.strictEqual(busy.week(D2).HYMN_PRAISE, '詩歌甲');
});

test('R-6 儲存失敗 ⇒ 那幾行寫「失敗」，不可以說已執行；其他步驟照樣做', function () {
  const env = makeChatEnv();
  env.sandbox.saveWeekFromWebApp_ = function () { throw new Error('測試：儲存失敗'); };
  const res = env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '電郵給我']));
  assert.deepStrictEqual(res.data.batches[0].rows.map(function (r) { return r.status; }), ['失敗', '已執行'], JSON.stringify(res));
  assert.strictEqual(res.data.batches[0].status, '失敗');
});

test('R-7 儲存函式說成功、但內容沒有寫入 ⇒ 讀回核對之後寫「失敗」', function () {
  const env = makeChatEnv();
  env.sandbox.saveWeekFromWebApp_ = function () { return { changedFieldCount: 1 }; };
  assert.strictEqual(row(env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲']))).status, '失敗');
});

test('R-8 同一次貼上兩批：第二批用最新的資料再核對', function () {
  const env = makeChatEnv();
  const res = env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲']) + '\n' + cmd('B2', D2, ['填寫欄位｜欄位=序樂｜內容=乙']));
  assert.strictEqual(res.data.batches[0].rows[0].status, '已執行');
  assert.strictEqual(res.data.batches[1].rows[0].status, '不合格', '第一批寫了之後，第二批要寫「原本=」');
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
});

console.log('\n電郵');

test('M-1 結果電郵只寄給提交人；SendLog 有標記，不影響「下一個要寄的主日」和不變量 I04', function () {
  const env = makeChatEnv({ user: 'editor@x.com' });
  env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲']));
  assert.strictEqual(env.mail.calls.length, 1);
  assert.strictEqual(env.mail.calls[0].to, 'editor@x.com');
  assert.ok(env.mail.calls[0].cc === undefined && env.mail.calls[0].bcc === undefined);
  const logs = env.rows('SendLog');
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(logs[0].STATUS, 'CHAT_SENT');
  assert.deepStrictEqual(plain(env.sandbox.readSentBulletinSundays_()), []);
  assert.strictEqual(env.sandbox.invariantLatestSendLogBatch_(logs).length, 0);
});

test('M-2 電郵給我：用現有函式產生 Word，附件只寄給提交人，不更新雲端硬碟的最新 Word', function () {
  const env = makeChatEnv();
  const res = env.run(cmd('B1', D2, ['電郵給我｜內容=Word']));
  assert.strictEqual(row(res).status, '已執行', JSON.stringify(res));
  assert.strictEqual(env.mail.calls.length, 2, 'Word 一封、結果一封');
  assert.ok(env.mail.calls[0].attachments.length === 1 && env.mail.calls[0].to === EDITOR);
  assert.strictEqual(env.week(D2).DOC_ID, '');
  assert.strictEqual(row(env.check(cmd('B2', D2, ['電郵給我｜內容=相片']))).status, '不合格');
});

test('M-3 DRY_RUN=TRUE、不在寄送名單：不寄出，不可以說已寄出', function () {
  const dry = makeChatEnv({ config: { DRY_RUN: 'TRUE' } });
  let r = dry.run(cmd('B1', D2, ['電郵給我']));
  assert.strictEqual(dry.mail.calls.length, 0);
  assert.strictEqual(row(r).status, '未執行');
  assert.ok(/測試模式/.test(row(r).reply));
  const blocked = makeChatEnv({ config: { EMAIL_ALLOWLIST: 'someone@x.com' } });
  r = blocked.run(cmd('B1', D2, ['電郵給我']));
  assert.strictEqual(blocked.mail.calls.length, 0);
  assert.ok(/寄送名單/.test(row(r).reply));
});

console.log('\n更新事奉名單和確認碼');

function withOverride(o) {
  const env = makeChatEnv(o);
  env.sandbox.writeSheet_('DutyOverride', [{ SERVICE_DATE: D2, POST_ID: 'CHAIR', SLOT_INDEX: 1, OVERRIDE_NAME: '假丙', ROSTER_VALUE_AT_OVERRIDE: '陳大文',
    ROSTER_VERSION_AT_OVERRIDE: 3, OVERRIDE_BY: 'a@x.com', REASON: '', ACTIVE: true, NOTES: '' }]);
  env.activeNames = function () {
    return plain(env.rows('DutyOverride')).filter(function (r) { return r.ACTIVE === true; }).map(function (r) { return r.OVERRIDE_NAME; });
  };
  return env;
}

test('D-1 第一次只列出影響和確認碼，不更改；第二次有正確的確認碼才執行', function () {
  const env = withOverride();
  const first = env.run(cmd('B1', D2, ['更新事奉名單']));
  const r = row(first);
  assert.strictEqual(r.status, '等候確認');
  assert.ok(/^\d{4}$/.test(r.confirmCode));
  assert.ok(r.lines.some(function (l) { return /假丙 → 陳大文/.test(l); }), JSON.stringify(r.lines));
  assert.deepStrictEqual(env.activeNames(), ['假丙']);
  const second = env.run(cmd('B2', D2, ['更新事奉名單｜內容=確認碼 ' + r.confirmCode]));
  assert.strictEqual(row(second).status, '已執行', JSON.stringify(second));
  assert.deepStrictEqual(env.activeNames(), []);
  const reuse = env.run(cmd('B3', D2, ['更新事奉名單｜內容=確認碼 ' + r.confirmCode]));
  assert.strictEqual(row(reuse).status, '不用改');
});

test('D-2 確認碼錯誤不執行，錯三次作廢；另一位提交人不可以用', function () {
  const env = withOverride();
  const code = row(env.run(cmd('B1', D2, ['更新事奉名單']))).confirmCode;
  const wrong = code === '1111' ? '2222' : '1111';
  env.setUser('editor@x.com');
  assert.strictEqual(row(env.run(cmd('B2', D2, ['更新事奉名單｜內容=確認碼 ' + code]))).status, '等候確認');
  env.setUser(EDITOR);
  ['B3', 'B4', 'B5'].forEach(function (id) {
    assert.strictEqual(row(env.run(cmd(id, D2, ['更新事奉名單｜內容=確認碼 ' + wrong]))).status, '不合格', id);
  });
  assert.strictEqual(row(env.run(cmd('B6', D2, ['更新事奉名單｜內容=確認碼 ' + code]))).status, '等候確認', '舊確認碼已作廢，要重新確認');
  assert.deepStrictEqual(env.activeNames(), ['假丙']);
});

test('D-3 確認之前影響有改變 ⇒ 不執行，重新列出並發新的確認碼', function () {
  const env = withOverride();
  const code = row(env.run(cmd('B1', D2, ['更新事奉名單']))).confirmCode;
  env.sheets.DutyOverride.getRange(3, env.sandbox.COLUMNS.DUTY_OVERRIDE.keys.indexOf('OVERRIDE_NAME') + 1).setValue('假丁');
  const r = row(env.run(cmd('B2', D2, ['更新事奉名單｜內容=確認碼 ' + code])));
  assert.strictEqual(r.status, '等候確認');
  assert.ok(/不同/.test(r.reply));
  assert.deepStrictEqual(env.activeNames(), ['假丁']);
});

test('D-4 確認碼只在畫面、提交人的電郵和〔最近的批次〕顯示；不在指令紀錄、SendLog、AuditLog、〔複製結果〕和現況文字', function () {
  const env = withOverride();
  const res = env.run(cmd('B1', D2, ['更新事奉名單']));
  const code = row(res).confirmCode;
  assert.ok(env.mail.calls[0].body.indexOf(code) !== -1);
  env.run(cmd('B2', D3, ['查詢欠缺｜原文=確認碼 ' + code]));
  ['ChatCommandLog', 'SendLog', 'AuditLog'].forEach(function (s) {
    assert.strictEqual(new RegExp('確認碼[^0-9]{0,8}' + code).test(JSON.stringify(env.rows(s))), false, s);
  });
  assert.strictEqual(res.data.resultText.indexOf('確認碼 ' + code), -1);
  assert.strictEqual(plain(env.sandbox.apiGetChatStatusText()).data.text.indexOf(code), -1);
  const waiting = function () {
    return plain(env.sandbox.apiListChatBatches()).data.batches.filter(function (b) { return b.status === '等候確認'; })[0];
  };
  assert.strictEqual(waiting().confirmCode, code);
  assert.ok(waiting().rows[0].lines.length > 0, '〔最近的批次〕要列出影響，測試模式沒有電郵可以看');
  assert.ok(plain(env.sandbox.apiGetChatStatusText()).data.text.indexOf('第 1 行｜等候確認｜更新事奉名單') !== -1);
  env.setUser('editor@x.com');
  assert.strictEqual(waiting().confirmCode, '');
});

test('D-5 整個流程不寫入職事表', function () {
  const env = withOverride();
  const real = env.sandbox.SpreadsheetApp.openById;
  const opened = [];
  env.sandbox.SpreadsheetApp.openById = function (id) { const ss = real(id); opened.push(ss); return ss; };
  const code = row(env.run(cmd('B1', D2, ['更新事奉名單']))).confirmCode;
  assert.strictEqual(row(env.run(cmd('B2', D2, ['更新事奉名單｜內容=' + code]))).status, '已執行');
  assert.ok(opened.length > 0);
  opened.forEach(function (ss) {
    ['RosterAssignments', 'RosterVersions', 'Quarters', 'ServiceDates', 'NameMapping', 'Posts'].forEach(function (n) {
      const c = ss.getSheetByName(n).__calls;
      assert.strictEqual(c.setValue + c.setValues + c.clearContent + c.setNumberFormat, 0, n);
    });
  });
});

console.log('\n還原批次');

test('U-1 還原：欄位改回原來的值；值取自每週版本記錄；還原本身亦可以再還原', function () {
  const env = makeChatEnv();
  env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '填寫欄位｜欄位=詩歌頌讚｜原本=詩歌甲｜內容=詩歌乙']));
  const res = env.run(cmd('B2', D2, ['還原批次｜內容=B1']));
  assert.strictEqual(row(res).status, '已執行', JSON.stringify(res));
  assert.strictEqual(env.week(D2).PRELUDE, '');
  assert.strictEqual(env.week(D2).HYMN_PRAISE, '詩歌甲');
  env.run(cmd('B3', D2, ['還原批次｜內容=批次 b2']));
  assert.strictEqual(env.week(D2).HYMN_PRAISE, '詩歌乙');
  // 紀錄內的值被改壞，仍然以版本記錄為準；版本讀不到才用紀錄內的值。
  const change = { key: 'HYMN_PRAISE', before: '錯的值', snapshotId: JSON.parse(env.log()[2].CHANGES_JSON)[0].snapshotId };
  assert.strictEqual(env.sandbox.chatSnapshotValue_(D2, change), '詩歌甲');
  assert.strictEqual(env.sandbox.chatSnapshotValue_(D2, { key: 'HYMN_PRAISE', before: '後備', snapshotId: '沒有這個版本' }), '後備');
});

test('U-2 之後被人改過的欄不還原並寫明現時的值，其他照樣還原', function () {
  const env = makeChatEnv();
  env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '填寫欄位｜欄位=本週獻花｜內容=假乙']));
  env.run(cmd('B2', D2, ['填寫欄位｜欄位=序樂｜原本=甲｜內容=別人改的']));
  const r = row(env.run(cmd('B3', D2, ['還原批次｜內容=B1'])));
  assert.ok(r.lines.some(function (l) { return /不會還原/.test(l) && /別人改的/.test(l); }), JSON.stringify(r));
  assert.strictEqual(env.week(D2).PRELUDE, '別人改的');
  assert.strictEqual(env.week(D2).FLOWER_THIS_WEEK, '');
});

test('U-3 還原「更新事奉名單」：重新啟用介面改過的名字；沒有這一批、沒有改動 ⇒ 不合格', function () {
  const env = withOverride();
  const code = row(env.run(cmd('B1', D2, ['更新事奉名單']))).confirmCode;
  env.run(cmd('B2', D2, ['更新事奉名單｜內容=確認碼 ' + code]));
  assert.deepStrictEqual(env.activeNames(), []);
  const r = row(env.run(cmd('B3', D2, ['還原批次｜內容=B2'])));
  assert.strictEqual(r.status, '已執行', JSON.stringify(r));
  assert.deepStrictEqual(env.activeNames(), ['假丙']);
  assert.strictEqual(row(env.check(cmd('B4', D2, ['還原批次｜內容=B99']))).status, '不合格');
  assert.strictEqual(row(env.check(cmd('B4', D2, ['還原批次｜內容=B1']))).status, '不合格');
  assert.strictEqual(row(env.check(cmd('B4', D3, ['還原批次｜內容=B2']))).status, '不合格', '另一個主日的批次');
});

test('U-4 還原批次要自己一批，和其他更改放在一起 ⇒ 有矛盾', function () {
  const env = makeChatEnv();
  env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲']));
  const rows = env.check(cmd('B2', D2, ['還原批次｜內容=B1', '填寫欄位｜欄位=本週獻花｜內容=丙'])).data.batches[0].rows;
  assert.deepStrictEqual(rows.map(function (r) { return r.status; }), ['有矛盾', '有矛盾']);
});

T.done();
