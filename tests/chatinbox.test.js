#!/usr/bin/env node
/**
 * tests/chatinbox.test.js
 *
 * AI 助手第一階段 D 組：自動收件（src/ChatInbox.gs）。由定時檢查的入口 chatInboxCheckTrigger_() 或 api 叫下去。全部是假資料。
 *
 * 執行方式：node tests/chatinbox.test.js
 */

'use strict';

const assert = require('assert');
const { makeChatEnv, cmd, plain, makeRunner, D2, D3, EDITOR } = require('./helpers/chatEnv');
const { installChatDrive } = require('./helpers/chatDrive');

const T = makeRunner();
const test = T.test;
const HANDLER = 'chatInboxCheckTrigger_';
const FILL = cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲｜原文=序樂甲']);

/** 建立好資料夾、開啟了自動收件的環境。 */
function inboxEnv(o, options) {
  const env = makeChatEnv(o);
  env.drive2 = installChatDrive(env);
  env.sandbox.driveFileLastUpdatedMillis_ = function () { return 1000; };
  env.sandbox.SpreadsheetApp.getActiveSpreadsheet().getId = function () { return 'FAKE_BOOK'; };
  assert.strictEqual(plain(env.sandbox.apiCreateChatFolder()).ok, true);
  env.folderId = env.sandbox.getConfig_('CHAT_INBOX_FOLDER_ID', '');
  env.triggers = function () { return env.sandbox.ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); }); };
  if (!(options && options.closed)) {
    const res = plain(env.sandbox.apiSetChatInboxEnabled(true));
    assert.strictEqual(res.ok, true, JSON.stringify(res));
  }
  env.tick = function () { env.sandbox.chatInboxCheckTrigger_(); return plain(env.sandbox.readChatInboxState_()); };
  /** 同工（editor@x.com）在交收資料夾建立檔案。 */
  env.submit = function (text, f) {
    return env.drive2.addFile(Object.assign({ name: '週報指令_' + D2 + '_B1', parents: [env.folderId], owner: 'editor@x.com', text: text }, f || {}));
  };
  env.heads = function () { return env.log().filter(function (r) { return r.LINE_NO === 0; }); };
  return env;
}
function ago(min) { return new Date(Date.now() - min * 60000).toISOString(); }

console.log('\n開關');

test('I-1 預設關閉：沒有定時檢查、不收件；開啟只安裝一個；再開啟不會多一個；關閉之後一個都不留', function () {
  const env = inboxEnv({}, { closed: true });
  assert.strictEqual(env.sandbox.getConfig_('CHAT_INBOX_ENABLED', ''), 'FALSE');
  assert.strictEqual(env.triggers().indexOf(HANDLER), -1);
  env.submit(FILL);
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '');
  env.sandbox.apiSetChatInboxEnabled(true);
  env.sandbox.apiSetChatInboxEnabled(true);
  assert.strictEqual(env.triggers().filter(function (h) { return h === HANDLER; }).length, 1);
  env.sandbox.apiSetChatInboxEnabled(false);
  assert.strictEqual(env.triggers().indexOf(HANDLER), -1);
  assert.strictEqual(env.sandbox.getConfig_('CHAT_INBOX_ENABLED', ''), 'FALSE');
});

test('I-2 直接在 Config 改為關閉：下一次定時檢查不收件，並移除定時檢查', function () {
  const env = inboxEnv();
  env.setConfig('CHAT_INBOX_ENABLED', 'FALSE');
  env.submit(FILL);
  env.tick();
  assert.strictEqual(env.triggers().indexOf(HANDLER), -1);
  assert.strictEqual(env.week(D2).PRELUDE, '');
});

test('I-3 未有資料夾、讀不到 Google 文件 ⇒ 不可以開啟，並寫明原因', function () {
  const none = makeChatEnv();
  installChatDrive(none);
  assert.strictEqual(plain(none.sandbox.apiSetChatInboxEnabled(true)).error.code, 'CHAT_FOLDER');
  const env = inboxEnv({}, { closed: true });
  env.drive2.option.reply = function () { return { code: 200, type: 'text/html', body: '<html>' }; };
  const res = plain(env.sandbox.apiSetChatInboxEnabled(true));
  assert.strictEqual(res.ok, false);
  assert.ok(/讀不到 Google 文件/.test(res.error.message), JSON.stringify(res));
  assert.strictEqual(env.triggers().indexOf(HANDLER), -1);
  assert.strictEqual(env.sandbox.getConfig_('CHAT_INBOX_ENABLED', ''), 'FALSE');
});

test('I-4 觸發器預期清單認得自動收件：開啟預期 1、關閉預期 0；安裝或移除自動寄送觸發器不會移除它', function () {
  const env = inboxEnv();
  const item = function () { return plain(env.sandbox.inspectProjectTriggers_()).items.filter(function (i) { return i.handler === HANDLER; })[0]; };
  assert.strictEqual(item().expected, 1);
  assert.strictEqual(item().actual, 1);
  assert.strictEqual(plain(env.sandbox.inspectProjectTriggers_()).unknown.length, 0);
  env.sandbox.ScriptApp.WeekDay = { MONDAY: 'MONDAY' };
  env.sandbox.installWeeklySendTrigger_();
  env.sandbox.removeAllSendTriggers_();
  assert.strictEqual(item().actual, 1);
  env.sandbox.apiSetChatInboxEnabled(false);
  assert.strictEqual(item().expected, 0);
  assert.strictEqual(item().actual, 0);
});

test('I-5 狀態面板：開關、最近一次檢查；不包括任何人的電郵；只可以看的用戶不可以用', function () {
  const env = inboxEnv({ config: { WEBAPP_VIEWER_EMAILS: 'viewer@x.com' } });
  env.tick();
  const data = plain(env.sandbox.apiGetChatInboxPanel()).data;
  assert.strictEqual(data.enabled, true);
  assert.strictEqual(data.installed, true);
  assert.ok(data.lastCheck && data.lastText);
  assert.strictEqual(JSON.stringify(data).indexOf('@'), -1);
  env.setUser('viewer@x.com');
  ['apiGetChatInboxPanel', 'apiSetChatInboxEnabled', 'apiCheckChatInboxNow', 'apiCreateChatFolder', 'apiRefreshChatStatusDoc'].forEach(function (api) {
    assert.strictEqual(plain(env.sandbox[api](true)).error.code, 'VIEW_ONLY', api);
  });
});

console.log('\n收件');

test('N-1 同工在交收資料夾建立檔案：執行、以提交人身分記錄、結果只寄給提交人、更新「週報現況」', function () {
  const env = inboxEnv();
  const f = env.submit(FILL);
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
  assert.strictEqual(env.heads()[0].SUBMITTED_BY, 'editor@x.com');
  assert.strictEqual(env.heads()[0].FILE_ID, f.id);
  assert.strictEqual(env.mail.calls.length, 1);
  assert.strictEqual(env.mail.calls[0].to, 'editor@x.com');
  const save = env.rows('AuditLog').filter(function (r) { return r.ACTION === 'WEBAPP_SAVE_WEEK'; });
  assert.ok(save.length && save.every(function (r) { return r.ACTOR === 'editor@x.com'; }));
  assert.strictEqual(env.rows('WeekSnapshots')[0].CREATED_BY, 'editor@x.com');
  assert.strictEqual(env.sandbox.chatActorEmail_(), '', '做完要還原');
  const doc = env.drive2.files[env.sandbox.getConfig_('CHAT_STATUS_DOC_ID', '')].text;
  assert.ok(/批次 B1/.test(doc) && /序樂=甲/.test(doc));
});

test('N-2 系統帳戶的檔案在「我的雲端硬碟」最外層亦讀得到；純文字檔亦可以', function () {
  const env = inboxEnv();
  env.submit(FILL, { parents: ['root'], owner: EDITOR });
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
  const text = inboxEnv();
  const f = text.submit(FILL, { mimeType: 'text/plain' });
  text.sandbox.driveReadTextFile_ = function (id) { assert.strictEqual(id, f.id); return FILL; };
  text.tick();
  assert.strictEqual(text.week(D2).PRELUDE, '甲');
});

test('N-3 別的系統或不相關的檔案一律不讀：職事表指令、職事表現況、週報現況、其他檔名、其他位置、超過 48 小時、垃圾桶', function () {
  const env = inboxEnv();
  env.drive2.exported.length = 0;
  env.submit(FILL, { name: '職事表指令_2030T1_B1' });
  env.submit(FILL, { name: '職事表現況' });
  env.submit(FILL, { name: '週報現況（副本）' });
  env.submit(FILL, { name: '我的週報指令' });
  env.submit(FILL, { parents: ['別的資料夾'] });
  env.submit(FILL, { parents: ['root'] });            // 別人的檔案不會在系統帳戶的最外層當作自己的。
  env.submit(FILL, { createdTime: ago(49 * 60) });
  env.submit(FILL, { trashed: true });
  env.sandbox.runChatInboxCheck_({});
  assert.deepStrictEqual(plain(env.drive2.exported), []);
  assert.strictEqual(env.log().length, 0);
  assert.strictEqual(env.week(D2).PRELUDE, '');
});

test('N-4 沒有權限：擁有人不在名單、只可以看、讀不到擁有人 ⇒ 連內容都不讀，不執行，不寄信，只記錄一次', function () {
  ['stranger@x.com', 'viewer@x.com', ''].forEach(function (owner) {
    const env = inboxEnv({ config: { WEBAPP_VIEWER_EMAILS: 'viewer@x.com' } });
    const f = env.submit(FILL, { owner: owner });
    env.tick();
    env.props.CHAT_INBOX_STATE = '';
    env.tick();
    assert.strictEqual(env.drive2.exported.indexOf(f.id), -1);
    assert.strictEqual(env.week(D2).PRELUDE, '');
    assert.strictEqual(env.mail.calls.length, 0);
    assert.strictEqual(env.heads().length, 1, owner);
    assert.strictEqual(env.heads()[0].STATUS, '未執行');
  });
});

test('N-5 檔案被擁有人以外的人修改過 ⇒ 不執行，通知擁有人一次', function () {
  const env = inboxEnv();
  env.submit(FILL, { editor: EDITOR });
  env.tick();
  env.props.CHAT_INBOX_STATE = '';
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '');
  assert.strictEqual(env.mail.calls.length, 1);
  assert.strictEqual(env.mail.calls[0].to, 'editor@x.com');
});

test('N-6 檔案未寫完（空白、欠「#完」）⇒ 等下一次；寫完之後執行；等了 30 分鐘仍未寫完才通知', function () {
  const env = inboxEnv();
  const f = env.submit('');
  assert.ok(/未寫完/.test(env.tick().text));
  f.text = FILL.split('\n').slice(0, 2).join('\n');
  env.tick();
  assert.strictEqual(env.log().length, 0);
  assert.strictEqual(env.mail.calls.length, 0);
  f.text = FILL;
  f.modifiedTime = new Date(Date.now() + 1000).toISOString();
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '甲');

  const old = inboxEnv();
  old.submit('', { createdTime: ago(40), modifiedTime: ago(40) });
  old.tick();
  old.tick();
  assert.strictEqual(old.heads()[0].STATUS, '未執行');
  assert.strictEqual(old.mail.calls.length, 1);
});

test('N-7 同一個檔案不會執行兩次（記錄遺失亦一樣）；內容相同的另一個檔案不執行並寫明', function () {
  const env = inboxEnv();
  env.submit(FILL);
  env.tick();
  env.run(cmd('B5', D2, ['填寫欄位｜欄位=序樂｜原本=甲｜內容=留空']));
  env.tick();
  env.props.CHAT_INBOX_STATE = '';
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '', '不可以再寫一次');
  env.submit(FILL, { name: '週報指令_再交' });
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '');
  const last = env.heads().pop();
  assert.strictEqual(last.STATUS, '未執行');
  assert.ok(/已經在/.test(last.REPLY));
});

test('N-8 欠行 ⇒ 整批不執行並通知；同一編號而內容不同 ⇒ 改用新編號', function () {
  const env = inboxEnv();
  env.submit(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '查詢欠缺']).replace('2｜', '3｜').replace('最後編號 2', '最後編號 3'));
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '');
  assert.ok(/欠第 2 行/.test(env.mail.calls[0].body));
  env.submit(FILL, { name: '週報指令_更正' });
  env.tick();
  assert.strictEqual(env.heads()[1].BATCH_ID, 'B1-2');
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
});

test('N-9 鎖被佔用 ⇒ 不報錯、不漏掉，下一次照樣執行', function () {
  const env = inboxEnv();
  env.submit(FILL);
  const real = env.sandbox.LockService;
  env.sandbox.LockService = { getScriptLock: function () { return { tryLock: function () { return false; }, releaseLock: function () {} }; } };
  assert.ok(/另一個動作/.test(env.tick().text));
  assert.strictEqual(env.rows('ErrorLog').length, 0);
  env.sandbox.LockService = real;
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
});

test('N-10 時間不夠：已開始的步驟做完，其餘標明「未完成」，下一次只做未做的行；全部完成才寄出結果', function () {
  const env = inboxEnv();
  env.submit(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '電郵給我']));
  // 填寫欄位做完之後，時間就用完。
  let spent = false;
  const realFill = env.sandbox.runChatSave_;
  env.sandbox.runChatSave_ = function (a, b, c) { realFill(a, b, c); spent = true; };
  const realBudget = env.sandbox.chatTimeBudgetMs_;
  env.sandbox.chatTimeBudgetMs_ = function () { return spent ? -1 : realBudget(); };
  env.tick();
  assert.deepStrictEqual(env.log().map(function (r) { return r.STATUS; }), ['未完成', '已執行', '未完成']);
  assert.strictEqual(env.mail.calls.length, 0);
  let saves = 0;
  const realSave = env.sandbox.saveWeekFromWebApp_;
  env.sandbox.saveWeekFromWebApp_ = function (p, t) { saves++; return realSave(p, t); };
  env.sandbox.chatTimeBudgetMs_ = realBudget;
  env.tick();
  assert.strictEqual(saves, 0, '已執行的行不可以再做');
  assert.deepStrictEqual(env.log().map(function (r) { return r.STATUS; }), ['已執行', '已執行', '已執行']);
  assert.strictEqual(env.mail.calls.length, 2);
  env.tick();
  assert.strictEqual(env.mail.calls.length, 2);
});

test('N-11 上一次執行到一半停止 ⇒ 標明「中斷」、通知提交人，不重做', function () {
  const env = inboxEnv();
  const f = env.submit(FILL);
  const batch = env.sandbox.extractChatBatches_(FILL)[0];
  const plan = env.sandbox.planChatBatch_(batch, []);
  plan.rows[0].status = '執行中';
  const ctx = { fileId: f.id, fileName: f.name };
  env.sandbox.openChatBatchLog_(plan, Object.assign(ctx, { email: 'editor@x.com' }), '執行中');
  env.tick();
  assert.deepStrictEqual(env.log().map(function (r) { return r.STATUS; }), ['中斷', '中斷']);
  assert.strictEqual(env.week(D2).PRELUDE, '');
  assert.strictEqual(env.mail.calls.length, 1);
  env.tick();
  assert.strictEqual(env.mail.calls.length, 1);
});

test('N-12 〔現在檢查一次〕關閉時亦可以用，但不會安裝定時檢查；一個檔案內幾批都會處理', function () {
  const env = inboxEnv({}, { closed: true });
  env.submit(FILL + '\n\n' + cmd('B2', D3, ['填寫欄位｜欄位=序樂｜內容=乙']));
  const res = plain(env.sandbox.apiCheckChatInboxNow());
  assert.strictEqual(res.data.handled, 2, JSON.stringify(res));
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
  assert.strictEqual(env.week(D3).PRELUDE, '乙');
  assert.strictEqual(env.triggers().indexOf(HANDLER), -1);
});

test('N-13 確認碼：電郵給提交人，「週報現況」和指令紀錄都沒有；提交人用新檔案寫確認碼才執行', function () {
  const env = inboxEnv();
  env.sandbox.writeSheet_('DutyOverride', [{ SERVICE_DATE: D2, POST_ID: 'CHAIR', SLOT_INDEX: 1, OVERRIDE_NAME: '假丙', ROSTER_VALUE_AT_OVERRIDE: '陳大文', ROSTER_VERSION_AT_OVERRIDE: 3, ACTIVE: true }]);
  env.submit(cmd('B1', D2, ['更新事奉名單']));
  env.tick();
  const code = /確認碼 (\d{4})/.exec(env.mail.calls[0].body)[1];
  assert.strictEqual(env.drive2.files[env.sandbox.getConfig_('CHAT_STATUS_DOC_ID', '')].text.indexOf(code), -1);
  assert.strictEqual(new RegExp('確認碼[^0-9]{0,8}' + code).test(JSON.stringify(env.log())), false);
  const active = function () { return env.rows('DutyOverride').filter(function (r) { return r.ACTIVE === true; }).length; };
  assert.strictEqual(active(), 1);
  env.submit(cmd('B2', D2, ['更新事奉名單｜內容=確認碼 ' + code]), { name: '週報指令_B2' });
  env.tick();
  assert.strictEqual(active(), 0);
});

/** Gemini 真實建立的文件：全部換行變成空格，整批合併成一段。 */
const MERGED = '#指令｜B1｜' + D2 + '｜操作者=某某 1｜查詢欠缺 #完｜B1｜最後編號 1';

test('N-15 三行指令合併成一段（Gemini 真實建立的文件）：〔現在檢查一次〕照樣執行，操作者和行號正確', function () {
  const env = inboxEnv({}, { closed: true });
  env.submit('\ufeff' + MERGED);
  const res = plain(env.sandbox.apiCheckChatInboxNow());
  assert.strictEqual(res.data.handled, 1, JSON.stringify(res));
  assert.deepStrictEqual(env.log().map(function (r) { return r.STATUS; }), ['已執行', '查詢結果']);
  assert.ok(env.log().every(function (r) { return r.OPERATOR === '某某'; }), JSON.stringify(env.log()));
  const fill = inboxEnv();
  fill.submit(FILL.split('\n').join(' '));
  fill.tick();
  assert.strictEqual(fill.week(D2).PRELUDE, '甲');
});

test('N-16 讀不到內容 ⇒〔現在檢查一次〕寫明哪個檔案和原因，不包含檔案內容；修正之後同一個檔案照樣執行', function () {
  const env = inboxEnv();
  const f = env.submit(FILL);
  const messageOf = function () { return plain(env.sandbox.apiCheckChatInboxNow()).data.message; };
  env.drive2.option.reply = function (id) { return id === f.id ? { code: 403, type: 'text/html', body: '不可外洩' } : { code: 200, body: '甲' }; };
  const message = messageOf();
  assert.ok(/「週報指令_2027-11-14_B1」讀不到檔案內容：Google 文件回覆狀態碼 403/.test(message), message);
  assert.strictEqual(/未寫完|時間不夠|外洩/.test(message), false, message);
  assert.strictEqual(env.log().length, 0);
  env.drive2.option.reply = null;
  env.sandbox.driveGetFileFields_ = (function (real) { return function (id, fields) { if (id === f.id) throw new Error('不可外洩'); return real(id, fields); }; })(env.sandbox.driveGetFileFields_);
  assert.ok(/讀不到檔案內容：雲端硬碟沒有回覆/.test(messageOf()) && !/外洩/.test(messageOf()));

  const late = inboxEnv();
  late.submit(FILL);
  late.sandbox.chatTimeBudgetMs_ = function () { return -1; };
  assert.ok(/時間不夠，有 1 個檔案/.test(plain(late.sandbox.apiCheckChatInboxNow()).data.message));
  const half = inboxEnv();
  half.submit(FILL.split('\n')[0]);
  assert.ok(/欠最後一行「#完」/.test(plain(half.sandbox.apiCheckChatInboxNow()).data.message));

  const fixed = inboxEnv();
  fixed.submit(FILL);
  fixed.drive2.option.reply = function () { return { code: 500, body: '' }; };
  fixed.tick();
  fixed.drive2.option.reply = null;
  fixed.tick();
  assert.strictEqual(fixed.week(D2).PRELUDE, '甲');
});

test('N-17 〔查看狀態〕每次即場讀一次：不會顯示以前記下的錯誤；現在讀不到就寫明原因', function () {
  const env = inboxEnv();
  const state = JSON.parse(env.props.CHAT_STATUS_STATE);
  env.props.CHAT_STATUS_STATE = JSON.stringify(Object.assign(state, { readError: '以前的亂碼 Response Code: 200' }));
  const read = function () { return plain(env.sandbox.apiGetChatInboxPanel()).data.readError; };
  assert.strictEqual(read(), '');
  env.drive2.option.reply = function () { return { code: 404, body: '' }; };
  assert.ok(/狀態碼 404/.test(read()));
});

test('N-14 檢查出錯（雲端硬碟讀不到）⇒ 記入 ErrorLog、不拋錯，下一次照樣可以', function () {
  const env = inboxEnv();
  env.submit(FILL);
  const real = env.sandbox.Drive.Files.list;
  env.sandbox.Drive.Files.list = function () { throw new Error('假的列出失敗'); };
  assert.ok(/檢查失敗/.test(env.tick().text));
  env.tick();
  assert.strictEqual(env.rows('ErrorLog').filter(function (r) { return r.SOURCE === 'TRIGGER'; }).length, 1, '同一個原因只記一次');
  env.sandbox.Drive.Files.list = real;
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
});

T.done();
