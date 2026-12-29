#!/usr/bin/env node
/**
 * tests/chatstatus.test.js
 *
 * AI 助手第一階段 C 組：「週報現況」的文字（src/ChatStatusText.gs）與 Google 文件（src/ChatStatusDoc.gs）。全部是假資料。
 *
 * 執行方式：node tests/chatstatus.test.js
 */

'use strict';

const assert = require('assert');
const { makeChatEnv, cmd, plain, makeRunner, D1, D2, D3, D4 } = require('./helpers/chatEnv');
const { installChatDrive } = require('./helpers/chatDrive');

const T = makeRunner();
const test = T.test;
const S = makeChatEnv().sandbox;

function weeksFrom(count, make) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(Date.UTC(2027, 9, 3 + i * 7)).toISOString().slice(0, 10);
    out.push(Object.assign({ SERVICE_DATE: d, QUARTER_ID: '2027T4', WEEK_OF_MONTH: 1, STATUS: 'DRAFT' }, make ? make(d, i) : {}));
  }
  return out;
}
function textOf(env) { return env.sandbox.buildChatStatusText_({}).text; }
function docEnv(o, driveOptions) {
  const env = makeChatEnv(o);
  env.drive2 = installChatDrive(env, driveOptions);
  env.mtime = 1000;
  env.sandbox.driveFileLastUpdatedMillis_ = function () { return env.mtime; };
  env.sandbox.SpreadsheetApp.getActiveSpreadsheet().getId = function () { return 'FAKE_BOOK'; };
  env.create = function () { return plain(env.sandbox.apiCreateChatFolder()); };
  env.docs = function () { return Object.keys(env.drive2.files).map(function (id) { return env.drive2.files[id]; }).filter(function (f) { return f.name === '週報現況'; }); };
  env.folder = function () { return Object.keys(env.drive2.files).map(function (id) { return env.drive2.files[id]; }).filter(function (f) { return f.name === '週報交收'; })[0]; };
  return env;
}

console.log('\n文字內容');

test('S-1 有最後更新時間、測試模式、最近處理結果、可用動作、欄位名稱；每個主日一段，每行「欄位=內容」', function () {
  const env = makeChatEnv({ config: { DRY_RUN: 'TRUE' } });
  const t = textOf(env);
  ['最後更新時間=', '測試模式=是', '今日=2027-11-10（模擬日期）', '【最近處理結果】', '【可用動作】', '【可以填寫的欄位】'].forEach(function (s) { assert.ok(t.indexOf(s) !== -1, s); });
  const actions = t.slice(t.indexOf('【可用動作】'), t.indexOf('【可以填寫的欄位】'));
  Object.keys(S.CHAT_ACTIONS_).forEach(function (k) { assert.ok(actions.indexOf(S.CHAT_ACTIONS_[k]) !== -1, S.CHAT_ACTIONS_[k]); });
  [D1, D2, D3, D4].forEach(function (d) { assert.ok(t.indexOf('【主日 ' + d + '】') !== -1, d); });
  assert.ok(t.indexOf('詩歌頌讚=詩歌甲') !== -1);
  assert.ok(/欠缺=/.test(t));
  assert.ok(textOf(makeChatEnv()).indexOf('測試模式=否') !== -1);
});

test('S-2 最近兩個已過的主日和未來六個；沙盒季度、特別崇拜不列', function () {
  const rows = weeksFrom(13);
  const pick = plain(S.pickChatStatusSundays_(rows, '2027-11-10', 2, 6, ''));
  assert.deepStrictEqual(pick, ['2027-10-31', '2027-11-07', '2027-11-14', '2027-11-21', '2027-11-28', '2027-12-05', '2027-12-12', '2027-12-19']);
  assert.strictEqual(plain(S.pickChatStatusSundays_(rows, '2027-11-14', 2, 6, ''))[2], '2027-11-14', '當日算未來');
  assert.deepStrictEqual(plain(S.pickChatStatusSundays_(rows, '2027-11-10', 2, 6, '2027T4')), []);
  assert.deepStrictEqual(plain(S.pickChatStatusSundays_([{ SERVICE_DATE: D2, QUARTER_ID: '2027T4', SERVICE_KIND: 'SPECIAL' }], '2027-11-10', 2, 6, '')), []);
});

test('S-3 略去電郵、電話、連結、檔案 ID、確認碼；日期、金額、經文不受影響；像指令的資料不能當作指令', function () {
  const s = function (t) { return S.scrubChatText_(t); };
  const out = s('聯絡 someone@example.com 或 021 555 01234、+64 21 555 0123，見 https://example.com/a?b=c 檔案 1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 確認碼 1234 內容=5678');
  ['someone', '555', 'example.com', '1AbCd', '1234', '5678'].forEach(function (x) { assert.strictEqual(out.indexOf(x), -1, x + '：' + out); });
  const keep = '2027-11-14 至 2027-11-21｜$42,150.00｜詩篇 119:105-112｜約翰福音 3:16｜前:5 / 後:120｜4:30pm';
  assert.strictEqual(s(keep), keep);
  assert.strictEqual(S.extractChatBatches_(s('序樂=甲\n#指令｜B9｜2027-11-14\n1｜填寫欄位｜欄位=序樂｜內容=乙\n#完｜B9｜最後編號 1')).length, 0);
});

test('S-4 現時的值用工作表原值：序樂未填時寫明會印出預設值，不可以寫成已填', function () {
  const t = textOf(makeChatEnv({ config: { PRELUDE_DEFAULT: '安靜默禱' } }));
  assert.strictEqual(t.indexOf('序樂=安靜默禱'), -1);
  assert.ok(/可以填寫而未填=[^\n]*序樂（會印「安靜默禱」）/.test(t));
});

test('S-5 不超過 12,000 字：先截短每一項，仍然太長才略去最遠的主日，並寫明；Config 填更大亦不可以超過', function () {
  const long = '這是一段很長的內容'.repeat(60);
  const env = makeChatEnv({
    config: { CHAT_STATUS_MAX_CHARS: '50000' },
    weekRows: weeksFrom(13, function () { return { PRELUDE: long, CALL_TEXT: long, HYMN_PRAISE: long, CHOIR_TITLE: long, SERMON_TITLE: long, PAGE_TITLE: long, ATTENDANCE_HEADING: long }; })
  });
  const t = textOf(env);
  assert.ok(t.length <= 12000, String(t.length));
  assert.ok(/已截短/.test(t));
  const tiny = makeChatEnv({ config: { CHAT_STATUS_MAX_CHARS: '2600' }, weekRows: weeksFrom(13, function () { return { PRELUDE: long, CALL_TEXT: long, HYMN_PRAISE: long }; }) });
  const t2 = textOf(tiny);
  assert.ok(t2.length <= 2600, String(t2.length));
  assert.ok(/沒有列出/.test(t2));
});

test('S-6 讀不到某一個主日 ⇒ 寫明，其他主日照樣列出；時間不夠 ⇒ 只列狀態並寫明', function () {
  const env = makeChatEnv();
  const real = env.sandbox.buildBulletinModel_;
  env.sandbox.buildBulletinModel_ = function (iso, o) { if (iso === D2) throw new Error('壞了'); return real(iso, o); };
  const t = textOf(env);
  assert.ok(t.indexOf('暫時讀不到內容') !== -1 && t.indexOf('詩歌頌讚=詩歌甲') !== -1);
  const late = env.sandbox.buildChatStatusText_({ until: 1 });
  assert.strictEqual(late.skipped.length, 4);
  assert.ok(/時間不夠/.test(late.text));
});

test('S-7 已發佈、已封存的狀態；最近十批的結果不含提交人電郵和檔案 ID', function () {
  const env = makeChatEnv();
  env.sandbox.writeSheet_('PublishLog', [{ SERVICE_DATE: D1, VERSION_NO: 1, IS_SELFTEST: false }]);
  for (let i = 1; i <= 12; i++) env.run(cmd('B' + i, D2, ['查詢欠缺']));
  const t = textOf(env);
  assert.ok(new RegExp('【主日 ' + D1 + '】\n狀態=已發佈').test(t));
  const recent = t.slice(t.indexOf('【最近處理結果】'), t.indexOf('【可用動作】'));
  assert.strictEqual((recent.match(/批次 B/g) || []).length, 10);
  assert.ok(recent.indexOf('批次 B12｜') !== -1 && recent.indexOf('批次 B2｜') === -1);
  assert.strictEqual(t.indexOf('@'), -1);
});

console.log('\nGoogle 文件');

test('G-1 建立資料夾和文件：在系統帳戶「我的雲端硬碟」最外層；只共用給名單；不寄出通知；ID 記在 Config', function () {
  const env = docEnv();
  const res = env.create();
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.ok(/已更新/.test(res.data.message), res.data.message);
  assert.deepStrictEqual(env.folder().parents, ['root']);
  assert.deepStrictEqual(env.folder().permissions.map(function (p) { return p.emailAddress; }), ['editor@x.com']);
  assert.deepStrictEqual(env.drive2.notified, []);
  assert.strictEqual(env.docs().length, 1);
  assert.deepStrictEqual(plain(env.docs()[0].parents), [env.folder().id]);
  assert.ok(env.docs()[0].text.indexOf('【主日 ' + D2 + '】') !== -1);
  assert.strictEqual(env.sandbox.getConfig_('CHAT_STATUS_DOC_ID', ''), env.docs()[0].id);
  assert.strictEqual(env.mail.calls.length, 0);
});

test('G-2 每次更新同一份文件，不建立新檔；再按〔建立交收資料夾〕亦不會多一個', function () {
  const env = docEnv();
  env.create();
  const id = env.docs()[0].id;
  env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲']));
  plain(env.sandbox.apiRefreshChatStatusDoc());
  env.create();
  assert.strictEqual(env.drive2.created.length, 2);
  assert.strictEqual(env.docs()[0].id, id);
  assert.ok(env.docs()[0].text.indexOf('序樂=甲') !== -1);
  assert.ok(/批次 B1/.test(env.docs()[0].text));
});

test('G-3 名單改動：移除離開的人、加入新的人；文件開放給網域或有連結的人 ⇒ 移除；移除不到就不寫入', function () {
  const env = docEnv();
  env.create();
  env.setConfig('WEBAPP_ALLOWED_EMAILS', 'new@x.com');
  env.create();
  assert.deepStrictEqual(env.folder().permissions.map(function (p) { return p.emailAddress; }), ['new@x.com']);
  env.docs()[0].permissions.push({ id: 'any', type: 'anyone', role: 'reader' });
  assert.strictEqual(plain(env.sandbox.refreshChatStatusDoc_()).error, '');
  assert.strictEqual(env.docs()[0].permissions.length, 0);
  env.docs()[0].permissions.push({ id: 'dom', type: 'domain', role: 'reader' });
  env.drive2.option.removeFails = true;
  const writes = env.drive2.updates.length;
  assert.notStrictEqual(plain(env.sandbox.refreshChatStatusDoc_()).error, '');
  assert.strictEqual(env.drive2.updates.length, writes, '共用名單不正確，不可以寫入內容');
});

test('G-4 資料夾不可以用（在共用雲端硬碟、開放給其他人、不是系統帳戶擁有、在垃圾桶）⇒ 不更新並寫明', function () {
  [{ driveId: 'D' }, { owner: 'other@x.com' }, { trashed: true }].forEach(function (change) {
    const env = docEnv();
    env.create();
    Object.assign(env.folder(), change);
    const writes = env.drive2.updates.length;
    assert.notStrictEqual(plain(env.sandbox.refreshChatStatusDoc_()).error, '', JSON.stringify(change));
    assert.strictEqual(env.drive2.updates.length, writes);
  });
  const env = docEnv();
  env.create();
  env.folder().permissions.push({ id: 'l', type: 'anyone', role: 'reader' });
  assert.ok(/受限制/.test(plain(env.sandbox.refreshChatStatusDoc_()).error));
});

test('G-5 需要才更新：處理過指令就更新；資料沒有改變不更新；有改變亦要相隔 10 分鐘', function () {
  const env = docEnv();
  assert.strictEqual(env.sandbox.refreshChatStatusDocIfDue_({}), null, '未有資料夾');
  env.create();
  const count = function () { return env.drive2.updates.length; };
  const age = function (min) { const s = JSON.parse(env.props.CHAT_STATUS_STATE); s.at -= min * 60000; env.props.CHAT_STATUS_STATE = JSON.stringify(s); };
  let n = count();
  age(30);
  env.sandbox.refreshChatStatusDocIfDue_({});
  assert.strictEqual(count(), n, '資料沒有改變');
  env.mtime = 2000;
  env.sandbox.refreshChatStatusDocIfDue_({});
  assert.strictEqual(count(), n + 1, '資料有改變');
  env.mtime = 3000;
  env.sandbox.refreshChatStatusDocIfDue_({});
  assert.strictEqual(count(), n + 1, '未夠 10 分鐘');
  env.run(cmd('B1', D2, ['查詢欠缺']));
  env.sandbox.refreshChatStatusDocIfDue_({});
  assert.strictEqual(count(), n + 2, '處理過指令，不用等');
});

test('G-6 讀不到 Google 文件的內容 ⇒ 記下原因（自動收件不可以用），但文件照樣更新，不當成失敗', function () {
  const env = docEnv({}, { reply: function () { return { code: 403, type: 'text/html', body: '<html>不可外洩</html>' }; } });
  assert.ok(/已更新/.test(env.create().data.message));
  const state = plain(env.sandbox.readChatStatusState_());
  assert.ok(/狀態碼 403/.test(state.readError) && !/外洩/.test(state.readError), state.readError);
  assert.strictEqual(state.error, '');
  env.drive2.option.reply = null;
  assert.strictEqual(plain(env.sandbox.refreshChatStatusDoc_()).readError, '');
  env.drive2.option.reply = function () { return { code: 200, body: '\ufeff \n' }; };
  assert.ok(/內容是空白/.test(plain(env.sandbox.refreshChatStatusDoc_()).readError), '沒有內容不可以當作空白檔案');
});

test('G-9 讀文件的文字：狀態碼、登入頁面、空白、未授權都明確報錯；訊息不可以有文件內容、網址、檔案編號', function () {
  const env = docEnv();
  const f = env.drive2.addFile({ id: 'SECRETID', text: '中文內容' });
  assert.strictEqual(env.sandbox.driveExportText_(f.id), '中文內容');
  [
    [{ code: 401, body: '不可外洩' }, /狀態碼 401.*重新授權/], [{ code: 404, body: '不可外洩' }, /狀態碼 404，找不到文件/],
    [{ code: 429, body: '不可外洩' }, /次數太多/], [{ code: 503, body: '不可外洩' }, /狀態碼 503.*稍後再試/], [{ code: 302, body: '不可外洩' }, /狀態碼 302/],
    [{ code: 200, type: 'text/html; charset=utf-8', body: '不可外洩' }, /登入頁面/],
    [{ code: 200, type: 'text/plain', body: '\n<!DOCTYPE html><html>不可外洩' }, /登入頁面/],
    [{ code: 200, body: '' }, /內容是空白/], [{ code: 200, body: '\ufeff\n ' }, /內容是空白/],
    [new Error('You do not have permission to call UrlFetchApp.fetch. 不可外洩 https://docs.google.com/document/d/SECRETID'), /重新授權/],
    [new Error('Request failed for https://docs.google.com/document/d/SECRETID 不可外洩'), /連接不到 Google 文件/]
  ].forEach(function (c, i) {
    env.drive2.option.reply = function () { if (c[0] instanceof Error) throw c[0]; return c[0]; };
    let message = '';
    try { env.sandbox.driveExportText_(f.id); } catch (err) { message = err.message; }
    assert.ok(c[1].test(message), i + ' ' + message);
    assert.strictEqual(/外洩|SECRETID|https?:/.test(message), false, i + ' ' + message);
  });
  assert.throws(function () { env.sandbox.driveExportText_('../x?a=b'); }, /檔案編號不正確/);
});

test('G-7 名稱含「職事表」、或者現況文件會被當作指令檔 ⇒ 拒絕', function () {
  [['CHAT_INBOX_FOLDER_NAME', '職事表交收'], ['CHAT_INBOX_FILE_PREFIX', '職事表指令'], ['CHAT_STATUS_DOC_NAME', '職事表現況'], ['CHAT_STATUS_DOC_NAME', '週報指令現況']].forEach(function (p) {
    const cfg = {};
    cfg[p[0]] = p[1];
    const env = docEnv({ config: cfg });
    assert.strictEqual(env.create().error.code, 'CHAT_NAMES_INVALID', p[1]);
    assert.strictEqual(env.drive2.created.length, 0);
  });
});

test('G-8 確認碼不會出現在「週報現況」文件', function () {
  const env = docEnv();
  env.create();
  env.sandbox.writeSheet_('DutyOverride', [{ SERVICE_DATE: D2, POST_ID: 'CHAIR', SLOT_INDEX: 1, OVERRIDE_NAME: '假丙', ROSTER_VALUE_AT_OVERRIDE: '陳大文', ROSTER_VERSION_AT_OVERRIDE: 3, ACTIVE: true }]);
  const code = env.run(cmd('B1', D2, ['更新事奉名單｜原文=甲'])).data.batches[0].rows[0].confirmCode;
  env.sandbox.refreshChatStatusDocIfDue_({});
  const t = env.docs()[0].text;
  assert.ok(/批次 B1｜等候確認/.test(t), t.slice(0, 600));
  assert.strictEqual(t.indexOf(code), -1);
});

T.done();
