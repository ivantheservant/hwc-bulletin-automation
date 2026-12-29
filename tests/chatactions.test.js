#!/usr/bin/env node
/**
 * tests/chatactions.test.js
 *
 * AI 助手第二階段：新開放的動作（src/ChatActions.gs、src/ChatContentGuide.gs）。一律經真正入口 apiCheckChatCommand()／
 * apiRunChatCommand()。全部是假資料；發佈一項用替身代替 runPublishFlow_()，只核對交給它的內容（流程本身見 publish.test.js）。
 *
 * 執行方式：node tests/chatactions.test.js
 */

'use strict';

const assert = require('assert');
const contentEnv = require('./helpers/contentEnv');
const { makeChatEnv, cmd, plain, makeRunner, D1, D2, D3, EDITOR } = require('./helpers/chatEnv');
const { installChatDrive } = require('./helpers/chatDrive');
const { makeFakeBlob } = require('./helpers/fakeDrive');

const T = makeRunner();
const test = T.test;
function row(res, i) {
  assert.ok(res.data, JSON.stringify(res));
  return res.data.batches[0].rows[i || 0];
}
function statuses(res) { return res.data.batches[0].rows.map(function (r) { return r.status; }); }

/** 有家事報告、代禱事項的環境。 */
function listEnv(o) {
  const env = makeChatEnv(o);
  env.sandbox.writeSheet_('Announcements', ['報告甲', '報告乙', '報告丙'].map(function (t, i) { return { SERVICE_DATE: D2, SEQ_NO: (i + 1) * 10, TEXT: t, ACTIVE: true }; }));
  env.sandbox.writeSheet_('Prayers', ['代禱甲', '代禱乙'].map(function (t, i) { return { SERVICE_DATE: D2, SEQ_NO: (i + 1) * 10, TEXT: t, ACTIVE: true }; }));
  env.code = function (title) {
    const line = row(env.check(cmd('BQ', D2, ['查詢主日']))).lines.filter(function (l) { return l.indexOf(title) === 0 && /次序碼/.test(l); })[0];
    return /次序碼[ =]?(S[0-9A-F]{4})/.exec(line)[1];
  };
  env.printed = function () {
    const m = env.sandbox.buildBulletinModel_(D2);
    return plain({ program: m.program.map(function (r) { return r.itemName; }), announcements: m.announcements.map(function (a) { return a.text; }), prayers: m.prayerBlock.items.map(function (a) { return a.text; }) });
  };
  return env;
}

console.log('\n登記表');

test('A-1 每一個動作都有登記；登記表的項目齊備；更改週報的動作在已發佈的主日一律不可以做', function () {
  const env = makeChatEnv();
  const specs = env.sandbox.chatActionSpecs_();
  const names = Object.keys(env.sandbox.CHAT_ACTIONS_).map(function (k) { return env.sandbox.CHAT_ACTIONS_[k]; });
  assert.deepStrictEqual(Object.keys(specs).sort(), names.slice().sort());
  names.forEach(function (n) {
    const s = specs[n];
    assert.ok(s.query || typeof s.plan === 'function', n);
    assert.ok(s.query || s.save || typeof s.run === 'function', n);
  });
  env.sandbox.writeSheet_('PublishLog', [{ SERVICE_DATE: D2, VERSION_NO: 1, IS_SELFTEST: false }]);
  names.filter(function (n) { return specs[n].edits; }).forEach(function (n) {
    const r = row(env.check(cmd('B1', D2, [n + '｜欄位=序樂｜內容=1'])));
    assert.strictEqual(r.status, '不合格', n);
    assert.ok(/已經發佈/.test(r.reply), n + '：' + r.reply);
  });
});

test('A-2 要確認碼的動作剛好是這六個；要自己一批的和其他動作放在一起 ⇒ 有矛盾', function () {
  const env = makeChatEnv();
  const specs = env.sandbox.chatActionSpecs_();
  assert.deepStrictEqual(Object.keys(specs).filter(function (n) { return specs[n].confirm; }).sort(),
    ['更新事奉名單', '還原版本', '重設這一週', '取消特別崇拜', '寄出通知', '發佈'].sort());
  assert.deepStrictEqual(statuses(env.check(cmd('B1', D2, ['重設這一週', '填寫欄位｜欄位=序樂｜內容=甲', '查詢欠缺']))), ['有矛盾', '有矛盾', '查詢結果']);
});

test('A-3 寫了用不着的項目 ⇒ 不合格，不可以靜靜不理', function () {
  const env = makeChatEnv();
  assert.ok(/收件人/.test(row(env.check(cmd('B1', D2, ['電郵給我｜收件人=堂委']))).reply));
});

console.log('\n次序和程序表');

test('B-1 排列次序：全部編號，或者移動一項；印出來的次序真的改變；內容表的資料不變', function () {
  const env = listEnv();
  const res = env.run(cmd('B1', D2, ['排列次序｜欄位=家事報告｜原本=' + env.code('家事報告') + '｜內容=3、1、2', '排列次序｜欄位=代禱事項｜原本=' + env.code('代禱事項') + '｜內容=2→1']));
  assert.deepStrictEqual(statuses(res), ['已執行', '已執行'], JSON.stringify(res));
  assert.deepStrictEqual(env.printed().announcements, ['報告丙', '報告甲', '報告乙']);
  assert.deepStrictEqual(env.printed().prayers, ['代禱乙', '代禱甲']);
  assert.deepStrictEqual(plain(env.rows('Announcements')).map(function (r) { return r.TEXT; }), ['報告甲', '報告乙', '報告丙']);
  assert.strictEqual(env.rows('WeekSnapshots').length, 1, '同一批只儲存一次');
});

test('B-2 次序碼：沒有寫、之後有改動 ⇒ 不執行並回覆現時的次序碼；欠編號、重複、超出範圍 ⇒ 不合格', function () {
  const env = listEnv();
  const code = env.code('家事報告');
  assert.ok(/次序碼/.test(row(env.check(cmd('B1', D2, ['排列次序｜欄位=家事報告｜內容=3、1、2']))).reply));
  assert.ok(/欠第 3 項/.test(row(env.check(cmd('B1', D2, ['排列次序｜欄位=家事報告｜原本=' + code + '｜內容=2、1']))).reply));
  assert.ok(/重複/.test(row(env.check(cmd('B1', D2, ['排列次序｜欄位=家事報告｜原本=' + code + '｜內容=1、1、2']))).reply));
  assert.ok(/1 至 3/.test(row(env.check(cmd('B1', D2, ['移除項目｜欄位=家事報告｜原本=' + code + '｜內容=4']))).reply));
  env.sandbox.writeSheet_('Announcements', [{ SERVICE_DATE: D2, SEQ_NO: 40, TEXT: '新加的報告', ACTIVE: true }]);
  const stale = row(env.check(cmd('B1', D2, ['移除項目｜欄位=家事報告｜原本=' + code + '｜內容=1'])));
  assert.strictEqual(stale.status, '不合格');
  assert.ok(stale.reply.indexOf(env.code('家事報告')) !== -1);
});

test('B-3 移除、放回：只影響這一週；和填寫介面的格式相同；放回之後回到原本就不留記錄', function () {
  const env = listEnv();
  env.run(cmd('B1', D2, ['移除項目｜欄位=家事報告｜原本=' + env.code('家事報告') + '｜內容=2']));
  assert.deepStrictEqual(env.printed().announcements, ['報告甲', '報告丙']);
  const saved = JSON.parse(env.week(D2).LIST_ARRANGEMENT);
  assert.deepStrictEqual(Object.keys(saved), ['v', 'announcements']);
  // 介面讀出來的次序和已移除的標記要和指令看到的一樣。
  const ui = plain(env.sandbox.loadWeekForWebApp_(D2)).lists.announcements;
  const mine = plain(env.sandbox.chatArrangedLists_(D2, env.week(D2))).items.announcements;
  assert.deepStrictEqual(mine.map(function (i) { return [i.id, i.hidden]; }), ui.map(function (i) { return [i.arrangeKey, i.hidden]; }));
  assert.strictEqual(row(env.check(cmd('B2', D2, ['移除項目｜欄位=家事報告｜原本=' + env.code('家事報告') + '｜內容=2']))).status, '不合格');
  env.run(cmd('B3', D2, ['放回項目｜欄位=家事報告｜原本=' + env.code('家事報告') + '｜內容=2']));
  assert.strictEqual(env.week(D2).LIST_ARRANGEMENT, '');
});

test('B-4 程序表：加入、移除、排次序一併執行；加入的位置正確；移除自己加入的一項會直接刪除', function () {
  const env = listEnv();
  const before = env.printed().program;
  const code = env.code('程序表');
  const res = env.run(cmd('B1', D2, ['加入程序｜欄位=特別分享｜內容=假甲｜位置=1｜立坐=立｜原本=' + code, '加入程序｜欄位=默禱｜位置=最前｜原本=' + code, '移除項目｜欄位=程序表｜原本=' + code + '｜內容=2']));
  assert.deepStrictEqual(statuses(res), ['已執行', '已執行', '已執行'], JSON.stringify(res));
  assert.deepStrictEqual(env.printed().program, ['默禱', before[0], '特別分享'].concat(before.slice(2)));
  assert.strictEqual(plain(env.sandbox.buildBulletinModel_(D2)).program[2].posture, '眾 立');
  const again = env.run(cmd('B2', D2, ['移除項目｜欄位=程序表｜原本=' + env.code('程序表') + '｜內容=1']));
  assert.strictEqual(row(again).status, '已執行', JSON.stringify(again));
  assert.strictEqual(env.printed().program[0], before[0]);
  assert.strictEqual(JSON.parse(env.week(D2).PROGRAM_EDITS).added.length, 1);
});

test('B-5 還原批次：次序、程序增刪一併還原；幾行合併的改動只算一次', function () {
  const env = listEnv();
  const before = env.printed();
  const code = env.code('程序表');
  env.run(cmd('B1', D2, ['加入程序｜欄位=特別分享｜位置=最後｜原本=' + code, '移除項目｜欄位=程序表｜原本=' + code + '｜內容=1', '排列次序｜欄位=家事報告｜原本=' + env.code('家事報告') + '｜內容=1→3']));
  assert.notDeepStrictEqual(env.printed(), before);
  const res = env.run(cmd('B2', D2, ['還原批次｜內容=B1']));
  assert.strictEqual(row(res).status, '已執行', JSON.stringify(res));
  assert.strictEqual(row(res).lines.filter(function (l) { return /^會還原/.test(l); }).length, 2);
  assert.strictEqual(/"v":1/.test(row(res).lines.join('')), false, '不可以把系統內部格式寫給使用者看');
  assert.deepStrictEqual(env.printed(), before);
});

test('B-6 同一批排兩次同一張表、更改程序範本同時改程序表 ⇒ 有矛盾；程序範本只收現有的範本', function () {
  const env = listEnv();
  const code = env.code('家事報告');
  assert.deepStrictEqual(statuses(env.check(cmd('B1', D2, ['排列次序｜欄位=家事報告｜原本=' + code + '｜內容=1→2', '排列次序｜欄位=家事報告｜原本=' + code + '｜內容=2→3']))), ['有矛盾', '有矛盾']);
  assert.deepStrictEqual(statuses(env.check(cmd('B1', D2, ['填寫欄位｜欄位=程序範本｜內容=TPL_ANNIVERSARY', '移除項目｜欄位=程序表｜原本=' + env.code('程序表') + '｜內容=1']))), ['有矛盾', '有矛盾']);
  assert.ok(/TPL_NORMAL/.test(row(env.check(cmd('B1', D2, ['填寫欄位｜欄位=程序範本｜內容=甲']))).reply));
  assert.strictEqual(row(env.run(cmd('B1', D2, ['填寫欄位｜欄位=程序範本｜內容=TPL_ANNIVERSARY']))).status, '已執行');
  assert.strictEqual(env.week(D2).PROGRAM_TEMPLATE_ID, 'TPL_ANNIVERSARY');
});

console.log('\n事奉人員');

test('C-1 更改、改回跟隨職事表、還原；「原本=」不同不執行；職事表一格都不寫', function () {
  const env = makeChatEnv();
  const slot = env.sandbox.chatDutySlots_(env.sandbox.buildBulletinModel_(D2))[0];
  const active = function () { return plain(env.rows('DutyOverride')).filter(function (r) { return r.ACTIVE === true; }).map(function (r) { return r.OVERRIDE_NAME; }); };
  assert.strictEqual(slot.now, '陳大文');
  assert.ok(/現時是「陳大文」/.test(row(env.check(cmd('B1', D2, ['更改事奉人員｜欄位=' + slot.slotName + '｜原本=假甲｜內容=假乙']))).reply));
  const done = env.run(cmd('B1', D2, ['更改事奉人員｜欄位=' + slot.slotName + '｜原本=陳大文｜內容=假乙']));
  assert.strictEqual(row(done).status, '已執行', JSON.stringify(done));
  assert.deepStrictEqual(active(), ['假乙']);
  env.run(cmd('B2', D2, ['還原批次｜內容=B1']));
  assert.deepStrictEqual(active(), []);
  env.run(cmd('B3', D2, ['更改事奉人員｜欄位=' + slot.slotName + '｜原本=陳大文｜內容=假丙']));
  assert.strictEqual(row(env.run(cmd('B4', D2, ['更改事奉人員｜欄位=' + slot.slotName + '｜原本=假丙｜內容=跟隨職事表']))).status, '已執行');
  assert.deepStrictEqual(active(), []);
  assert.strictEqual(row(env.check(cmd('B5', D2, ['更改事奉人員｜欄位=' + slot.slotName + '｜原本=陳大文｜內容=留空']))).status, '不合格');
});

test('C-2 一個崗位有幾個位置：名稱加號碼，不重複；只在下週事奉出現的崗位加「下週」；人員名單沒有的名字會提醒', function () {
  const model = { dutyBoxPage1: [{ label: '主席', slots: [{ postId: 'CHAIR', slotIndex: 1, bulletinName: '甲' }] },
    { label: '司事', slots: [{ postId: 'USHER', slotIndex: 1, bulletinName: '乙' }, { postId: 'USHER', slotIndex: 2, bulletinName: '' }] }],
  nextWeekDuty: [{ label: '主席', slots: [{ postId: 'CHAIR', slotIndex: 1 }] }, { label: '司數', slots: [{ postId: 'COUNT', slotIndex: 1, bulletinName: '丙' }] }] };
  const env = makeChatEnv();
  assert.deepStrictEqual(plain(env.sandbox.chatDutySlots_(model)).map(function (s) { return s.slotName; }), ['主席', '司事1', '司事2', '下週司數']);
  env.sandbox.writeSheet_('PersonDisplay', [{ PERSON_ID: 'P1', NAME_TC: '陳大文', ACTIVE: true }]);
  const name = env.sandbox.chatDutySlots_(env.sandbox.buildBulletinModel_(D2))[0].slotName;
  assert.ok(/人員名單沒有「陳大丈」/.test(row(env.check(cmd('B1', D2, ['更改事奉人員｜欄位=' + name + '｜原本=陳大文｜內容=陳大丈']))).reply));
});

console.log('\n版本、重設、特別崇拜');

test('V-1 還原版本：查詢取得編號；第一次只列出影響；有確認碼才還原，並寫明怎樣取消', function () {
  const env = makeChatEnv();
  // 替身的日期有空格；真實的版本編號沒有。
  env.sandbox.Utilities.formatDate = function () { return '20271107T090000'; };
  env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲']));
  const id = /版本編號 (\S+)/.exec(row(env.check(cmd('BQ', D2, ['查詢版本記錄']))).lines[0])[1];
  const first = row(env.run(cmd('B2', D2, ['還原版本｜內容=' + id])));
  assert.strictEqual(first.status, '等候確認');
  assert.ok(first.lines.some(function (l) { return /序樂/.test(l); }), JSON.stringify(first));
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
  const done = row(env.run(cmd('B3', D2, ['還原版本｜內容=' + id + '｜確認碼=' + first.confirmCode])));
  assert.strictEqual(done.status, '已執行', JSON.stringify(done));
  assert.ok(/還原版本/.test(done.reply));
  assert.strictEqual(env.week(D2).PRELUDE, '');
  assert.ok(/沒有版本/.test(row(env.check(cmd('B4', D2, ['還原版本｜內容=沒有這個']))).reply));
});

test('V-2 重設這一週：要確認碼；發出確認碼之後有改動 ⇒ 不執行，發新的確認碼', function () {
  const env = makeChatEnv();
  const code = row(env.run(cmd('B1', D2, ['重設這一週']))).confirmCode;
  assert.strictEqual(env.week(D2).HYMN_PRAISE, '詩歌甲');
  env.run(cmd('B2', D2, ['填寫欄位｜欄位=本週獻花｜內容=假乙']));
  const changed = row(env.run(cmd('B3', D2, ['重設這一週｜確認碼=' + code])));
  assert.strictEqual(changed.status, '等候確認');
  assert.strictEqual(env.week(D2).HYMN_PRAISE, '詩歌甲');
  const done = row(env.run(cmd('B4', D2, ['重設這一週｜確認碼=' + changed.confirmCode])));
  assert.strictEqual(done.status, '已執行', JSON.stringify(done));
  assert.strictEqual(env.week(D2).HYMN_PRAISE, '');
});

test('V-3 特別崇拜：建立、填寫（包括讀經經文）、更改內容來源、取消要確認碼、再建立就恢復', function () {
  const env = makeChatEnv();
  const day = '2027-11-17';
  assert.ok(/系統沒有/.test(env.check(cmd('B1', day, ['填寫欄位｜欄位=序樂｜內容=甲'])).data.batches[0].error));
  assert.ok(/是主日/.test(row(env.check(cmd('B1', '2027-12-05', ['建立特別崇拜｜內容=感恩崇拜']))).reply));
  assert.strictEqual(row(env.run(cmd('B1', day, ['建立特別崇拜｜內容=感恩崇拜']))).status, '已執行');
  assert.strictEqual(env.week(day).SPECIAL_TYPE, '感恩崇拜');
  assert.strictEqual(row(env.run(cmd('B2', day, ['填寫欄位｜欄位=讀經經文｜內容=詩篇 100 篇']))).status, '已執行');
  assert.strictEqual(env.week(day).SCRIPTURE_REF, '詩篇 100 篇');
  assert.strictEqual(row(env.run(cmd('B3', day, ['特別崇拜內容來源｜內容=另外填寫']))).status, '已執行');
  const first = row(env.run(cmd('B4', day, ['取消特別崇拜'])));
  assert.strictEqual(first.status, '等候確認');
  assert.strictEqual(row(env.run(cmd('B5', day, ['取消特別崇拜｜確認碼=' + first.confirmCode]))).status, '已執行');
  assert.ok(/已經取消/.test(env.check(cmd('B6', day, ['查詢主日'])).data.batches[0].error));
  assert.strictEqual(row(env.run(cmd('B7', day, ['建立特別崇拜｜內容=感恩崇拜']))).status, '已執行');
  assert.strictEqual(env.week(day).SCRIPTURE_REF, '詩篇 100 篇');
  assert.strictEqual(row(env.check(cmd('B8', D2, ['取消特別崇拜']))).status, '不合格', '主日不可以取消');
});

console.log('\n檔案、預覽、查詢');

test('F-1 製作 Word：更新雲端硬碟的最新 Word 並回覆連結；測試模式亦可以；「週報現況」內沒有這個連結', function () {
  const env = makeChatEnv({ config: { DRY_RUN: 'TRUE' } });
  const r = row(env.run(cmd('B1', D2, ['製作檔案｜內容=Word'])));
  assert.strictEqual(r.status, '已執行', JSON.stringify(r));
  assert.ok(/https:\/\/drive\.google\.com\/file\/d\//.test(r.reply));
  assert.notStrictEqual(env.week(D2).DOC_ID, '');
  assert.strictEqual(/drive\.google\.com/.test(env.sandbox.buildChatStatusText_({}).text), false);
});

test('F-2 製作 PDF、電郵 PDF：由 Word 轉換；暫時的文件會丟入垃圾桶；寫明版面可能有分別；轉換不到就寫「失敗」', function () {
  const env = makeChatEnv();
  const drive = installChatDrive(env);
  const base = env.sandbox.DriveApp.getFileById;
  env.sandbox.DriveApp.getFileById = function (id) {
    if (!drive.files[id]) return base(id);
    return { getAs: function (mime) { return makeFakeBlob('PDF', 'temp.pdf', mime); } };
  };
  const res = env.run(cmd('B1', D2, ['製作檔案｜內容=PDF', '電郵給我｜內容=Word 和 PDF']));
  assert.deepStrictEqual(statuses(res), ['已執行', '已執行'], JSON.stringify(res));
  assert.ok(/PDF：https/.test(row(res).reply));
  assert.ok(row(env.check(cmd('B2', D2, ['製作檔案｜內容=PDF']))).lines.some(function (l) { return /版面/.test(l); }));
  assert.strictEqual(env.mail.calls[0].attachments.length, 2);
  assert.ok(drive.created.length === 2 && drive.created.every(function (f) { return f.trashed === true; }));
  env.sandbox.DriveApp.getFileById = function () { throw new Error('轉換不到'); };
  assert.strictEqual(row(env.run(cmd('B3', D2, ['製作檔案｜內容=PDF']))).status, '失敗');
});

test('F-3 預覽連結、發佈狀態、職事表分歧、版本記錄都只讀', function () {
  const env = makeChatEnv({ config: { PREVIEW_WEBAPP_URL: 'https://script.google.com/macros/s/x/exec' } });
  const rows = env.check(cmd('B1', D2, ['預覽連結', '查詢發佈狀態', '查詢職事表分歧', '查詢版本記錄'])).data.batches[0].rows;
  assert.ok(/https:\/\/script\.google\.com.*2027-11-14/.test(rows[0].lines[0]), JSON.stringify(rows));
  assert.ok(rows[1].lines.some(function (l) { return /未發佈/.test(l); }));
  assert.ok(/相同/.test(rows[2].lines[0]));
  assert.ok(/未有版本記錄/.test(rows[3].lines[0]));
});

console.log('\n寄出和發佈');

const PEOPLE = [{ RECIPIENT_ID: 'R1', NAME: '假堂委', EMAIL: 'cc@x.com', GROUP_NAME: 'CC', ACTIVE: true }, { RECIPIENT_ID: 'R2', NAME: '假執事', EMAIL: 'db@x.com', GROUP_NAME: 'DB', ACTIVE: true }];

test('W-1 寄出通知：第一次只列出收件人和影響，一封通知都不寄；確認碼正確才寄，而且只寄給列出的人', function () {
  const env = makeChatEnv();
  env.sandbox.writeSheet_('Recipients', PEOPLE);
  const first = row(env.run(cmd('B1', D2, ['寄出通知｜收件人=堂委、執事'])));
  assert.strictEqual(first.status, '等候確認', JSON.stringify(first));
  assert.ok(first.lines.some(function (l) { return /收件人 2 位：假堂委（CC）、假執事（DB）/.test(l); }), JSON.stringify(first.lines));
  const notices = function () { return env.mail.calls.map(function (m) { return m.to; }).filter(function (t) { return t !== EDITOR; }); };
  assert.deepStrictEqual(notices(), []);
  const other = row(env.run(cmd('B2', D2, ['寄出通知｜收件人=堂委｜確認碼=' + first.confirmCode])));
  assert.strictEqual(other.status, '等候確認', '收件人和之前列出的不同');
  assert.deepStrictEqual(notices(), []);
  const done = row(env.run(cmd('B3', D2, ['寄出通知｜收件人=堂委｜確認碼=' + other.confirmCode])));
  assert.strictEqual(done.status, '已執行', JSON.stringify(done));
  assert.deepStrictEqual(notices(), ['cc@x.com']);
  assert.strictEqual(JSON.stringify(env.log()).indexOf('cc@x.com'), -1, '指令紀錄不寫收件人電郵');
});

test('W-2 測試模式不寄出，不可以說已寄出；不在當週、看不懂的收件人、未有 Word 而要附上 ⇒ 不合格', function () {
  const env = makeChatEnv({ config: { DRY_RUN: 'TRUE' } });
  env.sandbox.writeSheet_('Recipients', PEOPLE);
  const code = row(env.run(cmd('B1', D2, ['寄出通知｜收件人=堂委']))).confirmCode;
  const done = row(env.run(cmd('B2', D2, ['寄出通知｜收件人=堂委｜確認碼=' + code])));
  assert.strictEqual(done.status, '未執行', JSON.stringify(done));
  assert.strictEqual(env.mail.calls.length, 0);
  assert.strictEqual(row(env.check(cmd('B3', D3, ['寄出通知｜收件人=堂委']))).status, '不合格');
  assert.ok(/看不懂收件人/.test(row(env.check(cmd('B3', D2, ['寄出通知｜收件人=全教會']))).reply));
  assert.ok(/製作檔案/.test(row(env.check(cmd('B3', D2, ['寄出通知｜收件人=堂委｜附件=Word']))).reply));
  assert.strictEqual(row(env.check(cmd('B3', D2, ['寄出通知']))).status, '不合格');
});

function publishEnv() {
  const env = makeChatEnv();
  env.drive2 = installChatDrive(env);
  env.sandbox.driveFileLastUpdatedMillis_ = function () { return 1; };
  env.sandbox.SpreadsheetApp.getActiveSpreadsheet().getId = function () { return 'BOOK'; };
  assert.strictEqual(plain(env.sandbox.apiCreateChatFolder()).ok, true);
  const folder = env.sandbox.getConfig_('CHAT_INBOX_FOLDER_ID', '');
  env.pdf = function (f) { return env.drive2.addFile(Object.assign({ name: '週報PDF_' + D2, mimeType: 'application/pdf', parents: [folder], owner: EDITOR }, f)); };
  env.sandbox.driveReadFileBlob_ = function (id) {
    return { getBytes: function () { return Array.from(Buffer.from('%PDF-1.4 ' + id)); }, getName: function () { return env.drive2.files[id].name; } };
  };
  env.sandbox.validateUploadedPdf_ = function () { return { ok: true }; };
  env.sandbox.checkUploadedPdfIsNew_ = function () { return { ok: true }; };
  env.flow = [];
  env.sandbox.runPublishFlow_ = function (p) { env.flow.push(plain(p)); return { ok: true, published: { versionNo: 1 }, lines: ['已發佈'] }; };
  return env;
}

test('W-3 發佈：沒有 PDF、別人的 PDF、日期不同、被人改過 ⇒ 不合格，並寫明怎樣做', function () {
  const env = publishEnv();
  const check = function () { return row(env.check(cmd('B1', D2, ['發佈']))); };
  assert.ok(new RegExp('週報PDF_' + D2).test(check().reply), check().reply);
  env.pdf({ owner: 'editor@x.com' });
  env.pdf({ name: '週報PDF_' + D3 });
  env.pdf({ editor: 'editor@x.com' });
  env.pdf({ name: '職事表PDF_' + D2 });
  assert.strictEqual(check().status, '不合格');
  assert.strictEqual(env.flow.length, 0);
});

test('W-4 發佈：第一次列出檔案、時間和「不能收回」；換了檔案要重新確認；確認碼正確才交給現有的發佈流程', function () {
  const env = publishEnv();
  env.pdf({ modifiedTime: '2027-11-10T01:00:00.000Z' });
  const first = row(env.run(cmd('B1', D2, ['發佈'])));
  assert.strictEqual(first.status, '等候確認', JSON.stringify(first));
  assert.ok(first.lines.some(function (l) { return /不能收回/.test(l); }) && first.lines.some(function (l) { return /週報PDF_2027-11-14/.test(l); }));
  env.pdf({ modifiedTime: '2027-11-10T02:00:00.000Z' });
  const changed = row(env.run(cmd('B2', D2, ['發佈｜確認碼=' + first.confirmCode])));
  assert.strictEqual(changed.status, '等候確認');
  assert.strictEqual(env.flow.length, 0);
  const done = row(env.run(cmd('B3', D2, ['發佈｜確認碼=' + changed.confirmCode])));
  assert.strictEqual(done.status, '已執行', JSON.stringify(done));
  assert.strictEqual(env.flow.length, 1);
  assert.strictEqual(env.flow[0].doPublish, true);
  assert.strictEqual(env.flow[0].doSend, false);
  assert.ok(env.flow[0].pdfBase64);
  assert.ok(/不可以收回/.test(row(env.check(cmd('B4', D2, ['還原批次｜內容=B3']))).lines[0]));
});

console.log('\n內容表');

test('X-1 內容表的項目：不寫入，回覆內容表的連結', function () {
  const env = makeChatEnv();
  const url = 'https://docs.google.com/spreadsheets/d/FAKE_BOOK/edit';
  env.sandbox.writeSheet_('ContentSheets', [{ QUARTER_ID: '2027T4', FILE_ID: 'FAKE_BOOK', FILE_URL: url, ACTIVE: true }]);
  const r = row(env.check(cmd('B1', D2, ['填寫欄位｜欄位=證道講題｜內容=甲'])));
  assert.strictEqual(r.status, '不合格');
  assert.ok(r.lines[0].indexOf(url) !== -1);
});

/** 有真正（假替身）內容表的環境。 */
function sheetEnv(content) {
  const env = contentEnv.makeEnv({ content: content, config: { WEBAPP_SIMULATED_TODAY: '2027-10-05', DRY_RUN: 'TRUE' } });
  const store = {};
  env.sandbox.PropertiesService = { getScriptProperties: function () {
    return { getProperty: function (k) { return k in store ? store[k] : null; }, setProperty: function (k, v) { store[k] = String(v); }, deleteProperty: function (k) { delete store[k]; } };
  } };
  env.sandbox.SpreadsheetApp.flush = function () {};
  return env;
}

test('X-2 「週報現況」有內容表的連結、分頁、欄和行；連結只有內容表這一種；欄的字母和分頁定義一致', function () {
  const env = sheetEnv({ 崇拜程序: [{ SERVICE_DATE: '2027-10-03' }, { SERVICE_DATE: '2027-10-10', SERMON_TITLE: '講題' }], 崇拜人數: [{ SERVICE_DATE: '2027-10-03' }] });
  const text = env.sandbox.buildChatStatusText_({}).text;
  const urls = text.match(/https?:\/\/[^\s；]+/g) || [];
  assert.ok(urls.length === 1 && /^https:\/\/docs\.google\.com\/spreadsheets\/d\//.test(urls[0]), JSON.stringify(urls));
  assert.ok(/內容表=2027T4；崇拜程序第 4 行；崇拜人數第 3 行（崇拜日期 2027-10-03）/.test(text), text.slice(0, 3000));
  assert.ok(/「崇拜程序」分頁=[^\n]*B 讀經經文?[^\n]*C 證道講題/.test(text), text);
  assert.ok(/「家事報告」分頁=[^\n]*E 內容/.test(text));
  assert.strictEqual(env.sandbox.chatColumnLetter_(28), 'AB');
});

test('X-3 內容表的網址不正確、讀不到 ⇒ 寫「未有，或者讀不到」，其他內容照樣列出', function () {
  const env = makeChatEnv();
  env.sandbox.writeSheet_('ContentSheets', [{ QUARTER_ID: '2027T4', FILE_ID: 'X', FILE_URL: 'https://example.com/x', ACTIVE: true }]);
  const text = env.sandbox.buildChatStatusText_({}).text;
  assert.ok(/2027T4 內容表=未有，或者讀不到/.test(text));
  assert.strictEqual(/example\.com/.test(text), false);
});

test('X-4 由內容表匯入：先列出改動，執行之後週報更新；內容表一格都不寫；再做一次沒有改動', function () {
  const env = sheetEnv({ 崇拜程序: [{ SERVICE_DATE: '2027-10-10', SERMON_TITLE: '新講題' }] });
  const run = function (id) {
    const text = cmd(id, '2027-10-10', ['由內容表匯入']);
    const checked = plain(env.sandbox.apiCheckChatCommand(text));
    return row(row(checked).status === '可以執行' ? plain(env.sandbox.apiRunChatCommand(text, checked.data.fingerprint)) : checked);
  };
  const first = run('B1');
  assert.strictEqual(first.status, '已執行', JSON.stringify(first));
  assert.strictEqual(env.sandbox.findBulletinWeekRow_(env.sandbox.readSheet_('BulletinWeeks'), '2027-10-10').SERMON_TITLE, '新講題');
  assert.strictEqual(run('B2').status, '不用改');
});

T.done();
