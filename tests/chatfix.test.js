#!/usr/bin/env node
/**
 * tests/chatfix.test.js
 *
 * AI 助手小修正：真實環境測試發現的七項問題，以及不可以改壞的行為。全部是假資料。
 *
 * 執行方式：node tests/chatfix.test.js
 */

'use strict';

const assert = require('assert');
const { makeChatEnv, cmd, plain, makeRunner, D2, D3 } = require('./helpers/chatEnv');
const { installChatDrive } = require('./helpers/chatDrive');
const { makeFakeBlob } = require('./helpers/fakeDrive');
const contentEnv = require('./helpers/contentEnv');

const T = makeRunner();
const test = T.test;
function row(res, i) { assert.ok(res.data, JSON.stringify(res)); return res.data.batches[0].rows[i || 0]; }

test('H-1 分頁編號（十位數字）不可以當作電話略去；真正的電話、備註內的十位數字照樣略去', function () {
  const env = contentEnv.makeEnv({ content: { 崇拜程序: [{ SERVICE_DATE: '2027-10-10', SERMON_TITLE: '講題' }] }, config: { WEBAPP_SIMULATED_TODAY: '2027-10-05', DRY_RUN: 'TRUE' } });
  const week = env.sandbox.findBulletinWeekRow_(env.sandbox.readSheet_('BulletinWeeks'), '2027-10-10');
  assert.ok(week);
  const sheet = env.sandbox.SpreadsheetApp.getActiveSpreadsheet().getSheetByName('BulletinWeeks');
  const keys = env.sandbox.COLUMNS.BULLETIN_WEEKS.keys;
  const rowNo = env.sandbox.readRowsWithRowNo_('BulletinWeeks').filter(function (r) { return env.sandbox.weekSelectorIsoOf_(r.SERVICE_DATE) === '2027-10-10'; })[0].__rowNo;
  sheet.getRange(rowNo, keys.indexOf('PRELUDE') + 1).setValue('查詢 021 123 4567 或 1234567899');
  const text = env.sandbox.buildChatStatusText_({}).text;
  const line = text.split('\n').filter(function (l) { return /分頁編號/.test(l); })[0];
  assert.ok(line, text.slice(0, 1500));
  assert.strictEqual((line.match(/(?:崇拜程序|家事報告|代禱事項|團契聚會|財政報告|崇拜人數) \d{10}(?=、|$)/g) || []).length, 6, line);
  assert.strictEqual(/電話已略去|〔分頁編號/.test(line), false, line);
  assert.strictEqual(/021 123 4567|1234567899/.test(text), false);
  assert.ok(/序樂=查詢 （電話已略去）/.test(text));
  // 編號不是純數字就不放入，不可以用來繞過略去的規則。
  assert.strictEqual(env.sandbox.scrubChatText_('021 123 4567'), '（電話已略去）');
});

test('H-2 〔重新授權〕：未授權時先說明編輯器的做法，然後讓例外拋出（Google 才會彈出授權頁）；已授權就不用說明', function () {
  const env = makeChatEnv();
  const alerts = [];
  const S = env.sandbox;
  S.SpreadsheetApp.getUi = function () { return { ButtonSet: { OK: 'OK' }, alert: function (title, message) { alerts.push(message); } }; };
  let granted = false;
  const need = new Error('Authorization is required to perform that action.');
  S.ScriptApp.AuthMode = { FULL: 'FULL' };
  S.ScriptApp.AuthorizationStatus = { REQUIRED: 'REQUIRED', NOT_REQUIRED: 'NOT_REQUIRED' };
  S.ScriptApp.getAuthorizationInfo = function () { return { getAuthorizationStatus: function () { return granted ? 'NOT_REQUIRED' : 'REQUIRED'; } }; };
  S.ScriptApp.requireAllScopes = function () { if (!granted) throw need; };
  assert.throws(function () { S.menuAuthorizeAllScopes_(); }, function (err) { return err === need; }, '例外要原樣拋出');
  assert.strictEqual(alerts.length, 1);
  assert.ok(/沒有彈出授權頁[\s\S]*authorizeAllScopes[\s\S]*Allow/.test(alerts[0]), alerts[0]);
  assert.strictEqual(/已核准|失敗/.test(alerts[0]), false);
  granted = true;
  S.menuAuthorizeAllScopes_();
  assert.strictEqual(alerts.length, 2);
  assert.ok(/已核准/.test(alerts[1]));
});

test('H-3 系統轉換的 PDF：核對、執行結果、電郵都寫「只供閱讀，列印請用 Word」；只要 Word 就不寫', function () {
  const env = makeChatEnv();
  const drive = installChatDrive(env);
  const base = env.sandbox.DriveApp.getFileById;
  env.sandbox.DriveApp.getFileById = function (id) {
    return drive.files[id] ? { getAs: function (mime) { return makeFakeBlob('PDF', 'temp.pdf', mime); } } : base(id);
  };
  const notice = /只供閱讀，列印請用 Word/;
  const text = cmd('B1', D2, ['製作檔案｜內容=PDF', '電郵給我｜內容=PDF']);
  row(env.check(text), 0);
  [0, 1].forEach(function (i) { assert.ok(row(env.check(text), i).lines.some(function (l) { return notice.test(l); }), '核對 ' + i); });
  const res = env.run(text);
  [0, 1].forEach(function (i) { assert.ok(row(res, i).status === '已執行' && notice.test(row(res, i).reply), JSON.stringify(row(res, i))); });
  assert.ok(notice.test(env.mail.calls[0].body));
  assert.strictEqual(notice.test(JSON.stringify(env.run(cmd('B2', D2, ['製作檔案｜內容=Word'])).data)), false);
  assert.ok(notice.test(env.sandbox.buildChatStatusText_({}).text), '「週報現況」的可用動作亦要寫明');
});

test('H-4 還原批次只還原到一部分 ⇒ 寫明數目，狀態「需要處理」；畫面、電郵、〔最近的批次〕和「週報現況」一致；不覆蓋後來的改動', function () {
  const env = makeChatEnv();
  env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '填寫欄位｜欄位=詩歌頌讚｜原本=詩歌甲｜內容=詩歌乙', '填寫欄位｜欄位=本週獻花｜內容=假乙']));
  env.run(cmd('B2', D2, ['填寫欄位｜欄位=序樂｜原本=甲｜內容=別人改的']));
  const text = cmd('B3', D2, ['還原批次｜內容=B1']);
  assert.ok(/2 項；⚠ 有 1 項不會還原/.test(row(env.check(text)).reply), '核對時已經要寫明');
  const res = env.run(text);
  const said = '⚠ 還原了 2 項，有 1 項沒有還原';
  assert.strictEqual(row(res).status, '需要處理');
  assert.strictEqual(row(res).reply, said);
  assert.ok(row(res).lines.some(function (l) { return /不會還原.*別人改的/.test(l); }));
  assert.strictEqual(res.data.batches[0].status, '需要處理');
  assert.deepStrictEqual([env.week(D2).PRELUDE, env.week(D2).HYMN_PRAISE, env.week(D2).FLOWER_THIS_WEEK], ['別人改的', '詩歌甲', '']);
  const mail = env.mail.calls[env.mail.calls.length - 1];
  assert.ok(/需要處理$/.test(mail.subject) && mail.body.indexOf(said) !== -1, JSON.stringify(mail));
  const recent = plain(env.sandbox.apiListChatBatches()).data.batches[0];
  assert.ok(recent.status === '需要處理' && recent.reply.indexOf(said) !== -1, JSON.stringify(recent));
  const status = env.sandbox.buildChatStatusText_({}).text.split('\n').filter(function (l) { return /批次 B3/.test(l); })[0];
  assert.ok(/需要處理/.test(status) && status.indexOf(said) !== -1, status);
  // 這次還原本身亦可以還原；全部還原到就照舊是「已執行」。
  const back = env.run(cmd('B4', D2, ['還原批次｜內容=B3']));
  assert.strictEqual(row(back).status, '已執行', JSON.stringify(back));
  assert.deepStrictEqual([env.week(D2).PRELUDE, env.week(D2).HYMN_PRAISE, env.week(D2).FLOWER_THIS_WEEK], ['別人改的', '詩歌乙', '假乙']);
});

test('H-5 測試模式：〔核對〕預先說明「電郵給我」不會寄出，寫法和「寄出通知」相同；不是測試模式就不寫', function () {
  const lineOf = function (env, action) { return row(env.check(cmd('B1', D2, [action]))).lines.filter(function (l) { return /測試模式/.test(l); }); };
  const env = makeChatEnv({ config: { DRY_RUN: 'TRUE' } });
  env.sandbox.writeSheet_('Recipients', [{ RECIPIENT_ID: 'R1', NAME: '假堂委', EMAIL: 'cc@x.com', GROUP_NAME: 'CC', ACTIVE: true }]);
  const mine = lineOf(env, '電郵給我');
  assert.strictEqual(mine.length, 1);
  assert.ok(/不會真的寄出/.test(mine[0]));
  assert.deepStrictEqual(lineOf(env, '寄出通知｜收件人=堂委'), mine);
  assert.deepStrictEqual(lineOf(env, '製作檔案'), [], '製作檔案不涉及電郵');
  assert.deepStrictEqual(lineOf(makeChatEnv(), '電郵給我'), []);
});

test('H-6 確認碼不正確：寫明還可以試多少次和在哪裏看；不透露正確的確認碼；第三次作廢', function () {
  const env = makeChatEnv();
  const code = row(env.run(cmd('B1', D2, ['重設這一週']))).confirmCode;
  const wrong = code === '1111' ? '2222' : '1111';
  const tryOnce = function (id) { return env.run(cmd(id, D2, ['重設這一週｜確認碼=' + wrong])); };
  [['B2', 2], ['B3', 1]].forEach(function (p) {
    const res = tryOnce(p[0]);
    assert.ok(row(res).reply.indexOf('還可以試 ' + p[1] + ' 次；請看畫面或電郵內的 4 個數字') !== -1, row(res).reply);
    assert.strictEqual(JSON.stringify(res).indexOf(code), -1);
    assert.strictEqual(env.mail.calls[env.mail.calls.length - 1].body.indexOf(code), -1);
  });
  const last = tryOnce('B4');
  assert.ok(/已作廢/.test(row(last).reply) && !/還可以試/.test(row(last).reply), row(last).reply);
  assert.strictEqual(row(env.run(cmd('B5', D2, ['重設這一週｜確認碼=' + code]))).status, '等候確認', '作廢之後，原來的確認碼亦不可以用');
});

test('H-6b 〔最近的批次〕要看得到查詢的答案（測試模式沒有結果電郵，以前只寫「結果見下面」）', function () {
  const env = makeChatEnv({ config: { DRY_RUN: 'TRUE' } });
  const res = env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '查詢發佈狀態', '查詢欠缺']));
  const recent = plain(env.sandbox.apiListChatBatches()).data.batches[0];
  [1, 2].forEach(function (i) {
    const now = row(res, i);
    assert.ok(now.status === '查詢結果' && now.lines.length > 0, JSON.stringify(now));
    const later = recent.rows[i];
    assert.strictEqual(later.reply, '結果見下面');
    assert.deepStrictEqual(later.lines, now.lines);
  });
  assert.strictEqual(recent.rows[0].status, '已執行');
  assert.deepStrictEqual(recent.rows[0].lines, [], '不是查詢的行照舊');
  const long = env.sandbox.chatLoggedReply_({ status: '查詢結果', reply: '結果見下面', lines: [new Array(9000).join('字')] });
  assert.ok(long.length < 4100 && /餘下的略去/.test(long));
});

test('H-7a 簡體的動作、項目和欄位名稱照樣認得；「內容=」保持原樣；合併成一段亦可以', function () {
  const text = '#指令｜B1｜' + D2 + '｜操作者=某某\n1｜填写栏位｜栏位=本周献花｜内容=简体内容 发布\n2｜查询欠缺\n#完｜B1｜最后编号 2';
  [text, text.split('\n').join(' ')].forEach(function (t) {
    const env = makeChatEnv();
    const res = env.run(t);
    assert.deepStrictEqual(res.data.batches[0].rows.map(function (r) { return [r.action, r.status]; }), [['填寫欄位', '已執行'], ['查詢欠缺', '查詢結果']], JSON.stringify(res));
    assert.strictEqual(env.week(D2).FLOWER_THIS_WEEK, '简体内容 发布', '內容不可以轉換');
  });
});

test('H-7b 對照表齊備：每一個動作、項目、欄位名稱轉為簡體之後都認得，而且不會認錯做另一個', function () {
  const S = makeChatEnv().sandbox;
  const simp = S.CHAT_SIMPLIFIED_;
  const trad = S.CHAT_TRADITIONAL_;
  assert.strictEqual(simp.length, trad.length);
  assert.strictEqual(new Set(simp).size, simp.length);
  assert.strictEqual(new Set(trad).size, trad.length);
  const toSimple = function (t) { return t.split('').map(function (c) { const i = trad.indexOf(c); return i === -1 ? c : simp[i]; }).join(''); };
  const groups = [Object.values(plain(S.CHAT_ACTIONS_)), Object.values(plain(S.CHAT_FIELDS_)), plain(S.chatFillFieldDefs_({ SERVICE_KIND: 'SPECIAL' })).map(function (d) { return d.label; })];
  groups.forEach(function (list) {
    list.forEach(function (name) { assert.strictEqual(S.findChatName_(list, toSimple(name)), name); assert.strictEqual(S.findChatName_(list, name), name); });
    assert.strictEqual(new Set(list.map(function (n) { return S.chatNameKey_(n); })).size, list.length, '轉換之後不可以有兩個相同');
  });
  // 人手寫的簡體，不靠對照表產生（否則查不出對照表漏了字）；次序和名稱清單相同，名稱有增減時要一起改。
  const hand = [
    '查询主日 查询欠缺 查询职事表分歧 查询版本记录 查询发布状态 预览连结 填写栏位 更改事奉人员 更新事奉名单 排列次序 移除项目 放回项目 加入程序 由内容表汇入 制作档案 电邮给我 寄出通知 发布 还原批次 还原版本 重设这一周 建立特别崇拜 特别崇拜内容来源 取消特别崇拜',
    '栏位 原本 内容 原文 位置 立坐 收件人 附件 确认码'
  ];
  hand.forEach(function (text, g) {
    const list = text.split(' ');
    assert.deepStrictEqual(list.map(function (n) { return S.findChatName_(groups[g], n); }).sort(), groups[g].slice().sort());
  });
  const fields = '程序表大标题 程序范本 序乐 宣召经文 宣召出处 诵读（覆写） 诗歌颂赞 诗班项目名称 诗班曲名 读经经文 证道讲题 回应诗歌 人数表标题 本周献花 下周献花 下周事奉标题 代祷区块标题 浸礼主礼 入会礼主礼 孩童奉献礼主礼 受浸肢体 入会肢体 奉献孩童'.split(' ');
  assert.deepStrictEqual(fields.map(function (n) { return S.findChatName_(groups[2], n); }).sort(), groups[2].slice().sort());
  const closed = plain(S.chatClosedFieldReasons_());
  '家事报告 代祷事项 团契聚会 财政报告 奉献 崇拜人数 读经 讲题'.split(' ').forEach(function (n) { assert.ok(closed[S.chatNameKey_(n)], n); });
});

test('H-7c 對照表以外照舊拒絕；內容表的欄位照樣不寫入；簡體和繁體寫同一欄 ⇒ 有矛盾', function () {
  const env = makeChatEnv();
  const rows = env.check(cmd('B1', D2, ['填写欄位｜欄位=序乐｜內容=甲', '填寫欄位｜欄位=序樂｜內容=乙', '填寫欄位｜欄位=家事报告｜內容=甲', '更改权限', '填寫欄位｜欄位=诗琴｜內容=甲'])).data.batches[0].rows;
  assert.deepStrictEqual(rows.map(function (r) { return r.status; }), ['有矛盾', '有矛盾', '不合格', '不合格', '不合格'], JSON.stringify(rows));
  assert.ok(/資料來源是內容表/.test(rows[2].reply));
  assert.ok(/沒有「诗琴」這個欄位/.test(rows[4].reply));
});

test('H-7d 簡體的「确认码」：認得，但一樣不會寫入指令紀錄、〔複製結果〕和「週報現況」', function () {
  const env = makeChatEnv();
  env.run(cmd('B0', D2, ['填寫欄位｜欄位=序樂｜內容=甲']));
  const code = row(env.run(cmd('B1', D2, ['重设这一周']))).confirmCode;
  assert.ok(/^\d{4}$/.test(code));
  const wrong = code === '1111' ? '2222' : '1111';
  const bad = env.run(cmd('B2', D2, ['重设这一周｜确认码=' + wrong + '｜原文=确认码 ' + wrong]));
  assert.strictEqual(row(bad).status, '不合格');
  [bad.data.resultText, JSON.stringify(env.log().map(function (r) { return [r.CONTENT, r.SOURCE_TEXT, r.REPLY]; })), env.sandbox.buildChatStatusText_({}).text].forEach(function (t, i) {
    assert.strictEqual(t.indexOf(wrong), -1, i + t.slice(0, 400));
  });
  assert.strictEqual(row(env.run(cmd('B3', D2, ['重设这一周｜确认码=' + code]))).status, '已執行');
});

test('H-7e 事奉人員寫簡體「跟随职事表」⇒ 不可以當作人名寫入，請用繁體再寫', function () {
  const env = makeChatEnv();
  const slot = /事奉人員=([^：]+)：([^；\n]+)/.exec(row(env.check(cmd('BQ', D2, ['查詢主日']))).lines.join('\n'));
  const r = row(env.check(cmd('B1', D2, ['更改事奉人员｜栏位=' + slot[1] + '｜原本=' + slot[2] + '｜内容=跟随职事表'])));
  assert.ok(r.status === '不合格' && /請用繁體寫「內容=跟隨職事表」/.test(r.reply), JSON.stringify(r));
});

test('H-8 不可以改壞：兩個分頁同時執行，改不同的欄位，兩邊都保留；同一批執行兩次只做一次', function () {
  const env = makeChatEnv();
  const a = cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲']);
  const b = cmd('B2', D2, ['填寫欄位｜欄位=本週獻花｜內容=假乙']);
  const fa = env.check(a).data.fingerprint;
  const fb = env.check(b).data.fingerprint;
  assert.strictEqual(row(plain(env.sandbox.apiRunChatCommand(a, fa))).status, '已執行');
  assert.strictEqual(row(plain(env.sandbox.apiRunChatCommand(b, fb))).status, '已執行');
  assert.deepStrictEqual([env.week(D2).PRELUDE, env.week(D2).FLOWER_THIS_WEEK], ['甲', '假乙']);
  assert.strictEqual(plain(env.sandbox.apiRunChatCommand(a, fa)).ok, false);
  assert.ok(/處理過/.test(env.run(a).data.batches[0].error));
  assert.strictEqual(env.week(D3).PRELUDE, '');
});

T.done();
