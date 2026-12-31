#!/usr/bin/env node
/**
 * tests/chatask.test.js
 *
 * AI 未得到提交人確定，就不可以更改週報（自動收件時由系統核對「他的回覆=」）；「週報現況」寫明沒有做的原因和查詢答案。全部是假資料。
 *
 * 執行方式：node tests/chatask.test.js
 */

'use strict';

const assert = require('assert');
const { makeChatEnv, cmd, plain, makeRunner, D2, EDITOR } = require('./helpers/chatEnv');
const { installChatDrive } = require('./helpers/chatDrive');

const T = makeRunner();
const test = T.test;
const FILL = ['填寫欄位｜欄位=序樂｜內容=甲｜原文=序樂甲'];
const S = makeChatEnv().sandbox;

/** 開啟了自動收件的環境。 */
function inboxEnv() {
  const env = makeChatEnv();
  env.drive2 = installChatDrive(env);
  env.sandbox.driveFileLastUpdatedMillis_ = function () { return 1000; };
  env.sandbox.SpreadsheetApp.getActiveSpreadsheet().getId = function () { return 'FAKE_BOOK'; };
  assert.strictEqual(plain(env.sandbox.apiCreateChatFolder()).ok, true);
  assert.strictEqual(plain(env.sandbox.apiSetChatInboxEnabled(true)).ok, true);
  const folder = env.sandbox.getConfig_('CHAT_INBOX_FOLDER_ID', '');
  env.submit = function (text, name) { return env.drive2.addFile({ name: name || '週報指令_' + D2 + '_B1', parents: [folder], owner: 'editor@x.com', text: text }); };
  env.tick = function () { env.sandbox.chatInboxCheckTrigger_(); };
  env.heads = function () { return env.log().filter(function (r) { return r.LINE_NO === 0; }); };
  return env;
}

console.log('\n讀取「他的回覆=」');

test('A-1 操作者和回覆分開；次序調轉、有空格、舊寫法、整份文件擠在一行都讀得到', function () {
  function one(head) { const b = S.extractChatBatches_('#指令｜B1｜' + D2 + '｜' + head + '\n1｜查詢欠缺\n#完｜B1｜最後編號 1')[0]; return [b.operator, b.said, b.error]; }
  assert.deepStrictEqual(one('操作者=甲｜他的回覆=確定'), ['甲', '確定', '']);
  assert.deepStrictEqual(one('他的 回覆＝OK，交給系統 ｜操作者=甲'), ['甲', 'OK，交給系統', '']);
  assert.deepStrictEqual(one('操作者=甲'), ['甲', '', '']);
  const flat = S.extractChatBatches_('#指令｜B1｜' + D2 + '｜操作者=甲｜他的回覆=確定 1｜查詢欠缺 #完｜B1｜最後編號 1')[0];
  assert.deepStrictEqual([flat.operator, flat.said, flat.rows.length, flat.error], ['甲', '確定', 1, '']);
});

test('A-2 哪些說話是確定', function () {
  ['確定', '「確定」。', '係，冇問題', 'OK', 'ＯＫ', 'Yes please', 'Confirmed', '5 項全部正確', '確定，麻煩晒', '好的', '沒有錯，確定', 'OK 照 B12 做', '全部正確，交給系統', '👍', '確定取消', '確定，之後製作埋 Word']
    .forEach(function (t) { assert.strictEqual(S.isChatAgreement_(t), true, t); });
});

test('A-3 更正、疑問、否定、另加要求都不是確定', function () {
  ['', '？', '序樂改為乙', '司琴係某某', '確定，另外獻花改為乙', '不對', '唔係', '取消', '確定嗎？', 'OK？', '好，取消', '全部正確，但司琴改某某', 'no', 'not ok', '做好了嗎', '未確定', '除咗第2項都啱', '是的，不過第2項不用', '再確認一次', '確定，之後序樂改甲', '係咪', '（用戶未回覆）', '6月25日']
    .forEach(function (t) { assert.strictEqual(S.isChatAgreement_(t), false, t); });
});

console.log('\n自動收件');

test('A-4 沒有寫回覆 ⇒ 整批不執行，寫明原因和下一步，只通知一次；確定之後同樣內容照樣執行；再交一次不會做第二次', function () {
  const env = inboxEnv();
  env.submit(cmd('B1', D2, FILL, null), '週報指令 未問');
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '');
  assert.strictEqual(env.heads().length, 1);
  assert.strictEqual(env.heads()[0].STATUS, S.CHAT_STATUS_.STOPPED);
  assert.ok(/系統看不到你確定過這 1 項改動，所以沒有執行。請回到 Gemini/.test(env.heads()[0].REPLY), env.heads()[0].REPLY);
  env.tick();
  assert.strictEqual(env.heads().length, 1);

  env.submit(cmd('B1', D2, FILL), '週報指令 已確定');
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
  assert.strictEqual(env.heads().length, 2);

  env.submit(cmd('B1', D2, FILL, '好，照做'), '週報指令 再交');
  env.tick();
  assert.strictEqual(env.heads().length, 3);
  assert.ok(/已經在/.test(env.heads()[2].REPLY), env.heads()[2].REPLY);
});

test('A-5 AI 把更正當作確定 ⇒ 不執行，並引述他的回覆', function () {
  const env = inboxEnv();
  env.submit(cmd('B1', D2, FILL, '序樂改為乙'));
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '');
  assert.ok(/你的回覆「序樂改為乙」不是表示確定/.test(env.heads()[0].REPLY), env.heads()[0].REPLY);
});

test('A-6 部署之前已經做完的檔案（沒有寫回覆）⇒ 部署之後不會再通知', function () {
  const env = inboxEnv();
  env.submit(cmd('B1', D2, FILL, null));
  const real = env.sandbox.chatAskFirstProblem_;
  env.sandbox.chatAskFirstProblem_ = function () { return ''; };
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
  env.sandbox.chatAskFirstProblem_ = real;
  env.sandbox.PropertiesService.getScriptProperties().deleteProperty('CHAT_INBOX_STATE');
  env.tick();
  assert.strictEqual(env.heads().length, 1);
});

test('A-7 只有查詢 ⇒ 不用確定', function () {
  const env = inboxEnv();
  env.submit(cmd('B1', D2, ['查詢欠缺'], null));
  env.tick();
  assert.notStrictEqual(env.heads()[0].STATUS, S.CHAT_STATUS_.STOPPED);
});

test('A-8 〔貼上指令〕由人在畫面看過 ⇒ 不用寫回覆', function () {
  const env = makeChatEnv();
  const res = env.check(cmd('B1', D2, FILL, null));
  assert.ok(res.ok, JSON.stringify(res));
  assert.ok(JSON.stringify(res).indexOf('看不到你確定過') === -1);
});

console.log('\n分類和文件');

test('A-9 每一個動作都已經分類：要先問的、有確認碼的、其餘不用先問的', function () {
  const specs = S.chatActionSpecs_();
  const names = Object.keys(specs);
  assert.deepStrictEqual(names.filter(function (n) { return specs[n].askFirst; }),
    ['填寫欄位', '更改事奉人員', '排列次序', '移除項目', '放回項目', '加入程序', '建立特別崇拜', '特別崇拜內容來源']);
  assert.deepStrictEqual(names.filter(function (n) { return !specs[n].askFirst && !specs[n].confirm && !specs[n].query; }),
    ['還原批次', '由內容表匯入', '製作檔案', '電郵給我']);
});

test('A-10 「週報現況」最上面寫明先列出、等回覆、照抄回覆；沒有會被改寫的指令記號', function () {
  const lines = S.CHAT_STATUS_HOWTO_LINES_.join('\n');
  assert.ok(/先用普通說話列出全部改動/.test(lines) && /停下來等用戶回覆/.test(lines) && lines.indexOf('「' + S.CHAT_REPLY_KEY_ + '=」') !== -1);
  assert.ok(!/#指令|#完/.test(lines));
  assert.ok(lines.length < 450, String(lines.length));
});

console.log('\n最近處理結果');

test('A-11 沒有做的行寫明原因，查詢寫出答案；已執行的行不用重複；測試模式不逐批重複「電郵沒有寄出」', function () {
  const env = makeChatEnv({ config: { DRY_RUN: 'TRUE' } });
  const log = [
    { LINE_NO: 0, BATCH_ID: 'B1', SERVICE_DATE: D2, STATUS: '需要處理', REPLY: '共 2 行；不合格 1 行（結果電郵沒有寄出：現時是測試模式，沒有寄出電郵）', UPDATED_AT: '2027-11-10 09:00:00' },
    { LINE_NO: 1, BATCH_ID: 'B1', SERVICE_DATE: D2, STATUS: S.CHAT_STATUS_.DONE, ACTION: '填寫欄位', REPLY: '序樂：已改' },
    { LINE_NO: 2, BATCH_ID: 'B1', SERVICE_DATE: D2, STATUS: S.CHAT_STATUS_.BAD, ACTION: '特別崇拜內容來源', REPLY: '已經是跟上一個主日。' },
    { LINE_NO: 0, BATCH_ID: 'B1', SERVICE_DATE: '2027-11-21', STATUS: '已執行', REPLY: '共 1 行；查詢結果 1 行', UPDATED_AT: '2027-11-10 09:01:00' },
    { LINE_NO: 1, BATCH_ID: 'B1', SERVICE_DATE: '2027-11-21', STATUS: S.CHAT_STATUS_.ANSWER, ACTION: '查詢版本記錄', REPLY: '結果見下面\n2027-11-09 20:49｜填寫介面儲存｜某同工｜版本編號 2027-11-21-20271109T204949' }
  ];
  env.sandbox.readChatLog_ = function () { return log; };
  const text = env.sandbox.buildChatStatusText_({}).text;
  const recent = text.slice(text.indexOf('【最近處理結果】'), text.indexOf('【可用動作】'));
  assert.ok(recent.indexOf('第 2 行｜' + S.CHAT_STATUS_.BAD + '｜特別崇拜內容來源｜已經是跟上一個主日。') !== -1, recent);
  assert.ok(recent.indexOf('版本編號 2027-11-21-20271109T204949') !== -1, recent);
  assert.ok(recent.indexOf('序樂：已改') === -1 && recent.indexOf('結果電郵沒有寄出') === -1, recent);
  assert.strictEqual(recent.split('特別崇拜內容來源').length, 2, '另一個主日的同名批次不可以混在一起');
});

test('A-12 版本編號保留；檔案編號照樣略去', function () {
  assert.strictEqual(S.scrubChatText_('版本編號 2028-06-25-20261231T204949'), '版本編號 2028-06-25-20261231T204949');
  assert.ok(S.scrubChatText_('檔案 1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789').indexOf('1AbCd') === -1);
  assert.ok(S.scrubChatText_('2028-06-25-20261231T204949abcdef').indexOf('abcdef') === -1);
});

T.done();
