#!/usr/bin/env node
/**
 * tests/chatcommand.test.js
 *
 * AI 助手第一階段 B 組：指令的格式與逐行核對（src/ChatCommandParse.gs、src/ChatCommand.gs）。
 * 執行、確認碼、還原見 tests/chatrun.test.js。全部是假資料。
 *
 * 執行方式：node tests/chatcommand.test.js
 */

'use strict';

const assert = require('assert');
const { makeChatEnv, cmd, plain, makeRunner, D1, D2, D3 } = require('./helpers/chatEnv');

const T = makeRunner();
const test = T.test;
const S = makeChatEnv().sandbox;
function parse(text) { return plain(S.extractChatBatches_(text)); }
function row(res, i) { return res.data.batches[0].rows[i || 0]; }

console.log('\n指令格式');

test('P-1 完整的一批：抽出編號、主日、操作者、各行；前後的說明文字不理會', function () {
  const b = parse('你好，以下是指令：\n' + cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲｜原文=序樂是甲']) + '\n多謝');
  assert.strictEqual(b.length, 1);
  assert.strictEqual(b[0].error, '');
  assert.strictEqual(b[0].id, 'B1');
  assert.strictEqual(b[0].isoDate, D2);
  assert.strictEqual(b[0].operator, '某同工');
  assert.deepStrictEqual(b[0].rows[0].fields, { 欄位: '序樂', 內容: '甲', 原文: '序樂是甲' });
});

test('P-2 容許空行、全形半形、多餘空格、程式碼記號、引用記號、反斜線', function () {
  const text = '```\n\n> ＃指令 | ｂ１ | ２０２７-１１-１４ | 操作者 ＝ 某同工\n\n １ ｜ 填寫 欄位 ｜ 欄位 ＝ 序樂 | 內容 = 甲 \n\n\\#完｜B1｜最後編號　１\n```';
  const b = parse(text);
  assert.strictEqual(b[0].error, '', JSON.stringify(b));
  assert.strictEqual(b[0].id, 'B1');
  assert.strictEqual(b[0].isoDate, D2);
  assert.strictEqual(b[0].rows[0].action, '填寫欄位');
  assert.strictEqual(b[0].rows[0].fields.內容, '甲');
});

test('P-3 換行全部合併成一段，仍然分得開各行；原文內的數字不當作新一行', function () {
  const b = parse(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲｜原文=2 首詩 3｜4', '查詢欠缺']).split('\n').join(' '));
  assert.strictEqual(b[0].error, '');
  assert.strictEqual(b[0].rows.length, 2);
  assert.strictEqual(b[0].rows[0].fields.原文, '2 首詩 3｜4');
});

test('P-4 欠行、編號重複、最後編號不符、沒有「#完」、沒有「#指令」、前後批次編號不同 ⇒ 整批錯誤', function () {
  const full = cmd('B1', D2, ['查詢欠缺', '查詢主日', '電郵給我']).split('\n');
  assert.ok(/欠第 2 行/.test(parse([full[0], full[1], full[3], full[4]].join('\n'))[0].error));
  assert.ok(/重複/.test(parse([full[0], full[1], full[2], full[2], full[3], full[4]].join('\n'))[0].error));
  assert.ok(/欠第 3 行/.test(parse([full[0], full[1], full[2], full[4]].join('\n'))[0].error));
  const noEnd = parse(full.slice(0, 4).join('\n'))[0];
  assert.ok(/欠「#完」/.test(noEnd.error));
  assert.strictEqual(noEnd.unfinished, true);
  assert.ok(/欠「#指令」/.test(parse(full.slice(1).join('\n'))[0].error));
  assert.ok(/前後不同/.test(parse(full.join('\n').replace('#完｜B1', '#完｜B2'))[0].error));
  assert.ok(/沒有寫最後編號/.test(parse(full.join('\n').replace('最後編號 3', ''))[0].error));
});

test('P-5 主日格式不正確、不存在的日期 ⇒ 整批錯誤，不猜', function () {
  ['14/11/2027', '2027-02-30', '2027T4', ''].forEach(function (d) {
    assert.ok(/主日/.test(parse(cmd('B1', d, ['查詢欠缺']))[0].error), d);
  });
});

test('P-6 看不懂的項目、同一項寫兩次而內容不同 ⇒ 那一行不合格', function () {
  const b = parse(cmd('B1', D2, ['填寫欄位｜姓名=甲｜內容=乙', '填寫欄位｜欄位=序樂｜內容=甲｜內容=乙', '填寫欄位｜欄位=序樂｜內容=甲｜內容=甲']));
  assert.ok(/看不懂/.test(b[0].rows[0].error));
  assert.ok(/寫了兩次/.test(b[0].rows[1].error));
  assert.strictEqual(b[0].rows[2].error, '');
});

test('P-10 Gemini 真實建立的文件：三行合併成一段；「#完」前面沒有空格、有反斜線亦分得開', function () {
  const env = makeChatEnv();
  [' #完', '#完', ' \\#完'].forEach(function (end) {
    const got = plain(env.sandbox.extractChatBatches_('#指令｜B1｜' + D2 + '｜操作者=某某 1｜查詢欠缺' + end + '｜B1｜最後編號 1'));
    assert.strictEqual(got.length, 1, end);
    assert.strictEqual(got[0].unfinished, false, end);
    assert.strictEqual(got[0].operator, '某某', end);
    assert.deepStrictEqual(got[0].rows.map(function (r) { return [r.no, r.action, r.error]; }), [[1, '查詢欠缺', '']], end);
  });
});

test('P-7 同一段文字內同一批次出現兩次，只處理第一次；內容摘要不受空白影響、內容不同就不同', function () {
  const one = cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲']);
  const b = parse(one + '\n' + one);
  assert.strictEqual(b[0].error, '');
  assert.ok(/多過一次/.test(b[1].error));
  const h = function (t) { return S.chatBatchHash_(S.extractChatBatches_(t)[0]); };
  assert.strictEqual(h(one), h(one.replace('欄位=序樂', ' 欄位 ＝ 序樂 ')));
  assert.notStrictEqual(h(one), h(one.replace('內容=甲', '內容=乙')));
});

console.log('\n逐行核對');

test('C-1 〔核對〕只讀：不寫任何工作表、不寄信', function () {
  const env = makeChatEnv();
  const writes = function () {
    return JSON.stringify(Object.keys(env.sheets).map(function (n) {
      const c = env.sheets[n].__calls;
      return c ? [n, c.setValue, c.setValues, c.clearContent] : n;
    }));
  };
  env.sandbox.getConfig_('DRY_RUN');   // 第一次讀設定會核對標題列（現有行為），不計。
  const before = writes();
  const res = env.check(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '查詢主日', '更新事奉名單', '電郵給我']));
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.strictEqual(writes(), before);
  assert.strictEqual(env.mail.calls.length, 0);
});

test('C-2 不認識的動作、不開放的動作：不合格並寫明，合格的行照樣可以執行', function () {
  const env = makeChatEnv();
  const res = env.check(cmd('B1', D2, ['封存', '更改Config', '更改權限', '更改觸發器', '更改系統設定', '更改內容表', '更改職事表', '做個蛋糕', '填寫欄位｜欄位=序樂｜內容=甲']));
  const rows = res.data.batches[0].rows;
  rows.slice(0, 7).forEach(function (r) {
    assert.strictEqual(r.status, '不合格', r.action);
    assert.ok(/填寫介面/.test(r.reply), r.reply);
  });
  assert.ok(/不認識/.test(rows[7].reply));
  assert.strictEqual(rows[8].status, '可以執行');
  assert.strictEqual(res.data.readyCount, 1);
});

test('C-3 內容表為來源的欄位一律不開放，並寫明原因；系統內部格式的欄位要用專門的動作', function () {
  const env = makeChatEnv();
  ['家事報告', '代禱事項', '團契聚會', '財政報告', '奉獻', '證道講題', '讀經經文', '回應詩歌', '英語堂崇拜人數', '人數統計日期'].forEach(function (f) {
    const r = row(env.check(cmd('B1', D2, ['填寫欄位｜欄位=' + f + '｜內容=甲'])));
    assert.strictEqual(r.status, '不合格', f);
    assert.ok(/內容表/.test(r.reply), f + '：' + r.reply);
  });
  assert.ok(/排列次序/.test(row(env.check(cmd('B1', D2, ['填寫欄位｜欄位=清單次序與刪除（這一週）｜內容=甲']))).reply));
  assert.ok(/沒有「幸運數字」/.test(row(env.check(cmd('B1', D2, ['填寫欄位｜欄位=幸運數字｜內容=7']))).reply));
});

test('C-4 開放的欄位剛好是填寫介面可以改的欄位，減去兩個系統內部格式的欄位；沒有一個由內容表接管', function () {
  const keys = plain(S.chatFillFieldDefs_()).map(function (d) { return d.key; });
  assert.deepStrictEqual(keys, plain(S.webAppEditableWeekFieldKeys_()).filter(function (k) {
    return ['PROGRAM_EDITS', 'LIST_ARRANGEMENT'].indexOf(k) === -1;
  }));
  const owned = plain(S.contentSheetOwnedWeekKeysDerived_());
  keys.forEach(function (k) { assert.strictEqual(owned.indexOf(k), -1, k + ' 由內容表匯入，不可以開放'); });
});

test('C-5 「原本=」：沒有寫、不同 ⇒ 不執行並回覆現時的值；相同（全形半形、空白不計）⇒ 可以；空格可以不寫或寫未填', function () {
  const env = makeChatEnv();
  const one = function (r) { return row(env.check(cmd('B1', D2, [r]))); };
  let r = one('填寫欄位｜欄位=詩歌頌讚｜內容=詩歌乙');
  assert.strictEqual(r.status, '不合格');
  assert.ok(/原本/.test(r.reply) && /詩歌甲/.test(r.reply));
  r = one('填寫欄位｜欄位=詩歌頌讚｜原本=詩歌丙｜內容=詩歌乙');
  assert.strictEqual(r.status, '不合格');
  assert.ok(/現時是「詩歌甲」/.test(r.reply));
  assert.strictEqual(one('填寫欄位｜欄位=詩歌頌讚｜原本= 詩歌 甲｜內容=詩歌乙').status, '可以執行');
  assert.strictEqual(one('填寫欄位｜欄位=序樂｜內容=甲').status, '可以執行');
  assert.strictEqual(one('填寫欄位｜欄位=序樂｜原本=未填｜內容=甲').status, '可以執行');
  assert.strictEqual(one('填寫欄位｜欄位=序樂｜原本=乙｜內容=甲').status, '不合格');
  assert.strictEqual(one('填寫欄位｜欄位=詩歌頌讚｜原本=詩歌甲｜內容=詩歌甲').status, '不用改');
});

test('C-6 誦讀只收 Config 的選項；浸禮欄位只限浸禮合堂主日；沒有內容不當作清空', function () {
  const env = makeChatEnv();
  const one = function (r) { return row(env.check(cmd('B1', D2, [r]))); };
  assert.strictEqual(one('填寫欄位｜欄位=誦讀（覆寫）｜內容=自創').status, '不合格');
  assert.strictEqual(one('填寫欄位｜欄位=誦讀(覆寫)｜內容=十誡').status, '可以執行');
  const baptism = plain(S.chatFillFieldDefs_()).filter(function (d) { return d.baptismOnly; })[0].label;
  assert.ok(/浸禮合堂/.test(one('填寫欄位｜欄位=' + baptism + '｜內容=甲').reply));
  assert.ok(/留空/.test(one('填寫欄位｜欄位=詩歌頌讚｜原本=詩歌甲').reply));
});

test('C-7 同一欄寫兩次 ⇒ 有矛盾，兩行都不執行；其他行不受影響', function () {
  const env = makeChatEnv();
  const rows = env.check(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '填寫欄位｜欄位=序樂｜內容=乙', '填寫欄位｜欄位=本週獻花｜內容=丙'])).data.batches[0].rows;
  assert.deepStrictEqual(rows.map(function (r) { return r.status; }), ['有矛盾', '有矛盾', '可以執行']);
});

test('C-8 系統沒有的主日、沙盒季度、已取消的特別崇拜 ⇒ 整批不執行', function () {
  const env = makeChatEnv({ weekRows: [
    { SERVICE_DATE: D1, QUARTER_ID: '2030T1', STATUS: 'DRAFT' },
    { SERVICE_DATE: D2, QUARTER_ID: '2027T4', STATUS: 'DRAFT', SERVICE_KIND: 'SPECIAL_CANCELLED', SPECIAL_TYPE: '感恩崇拜' }
  ] });
  assert.ok(/系統沒有/.test(env.check(cmd('B1', '2027-12-05', ['查詢欠缺'])).data.batches[0].error));
  assert.ok(/系統沒有/.test(env.check(cmd('B1', D1, ['查詢欠缺'])).data.batches[0].error));
  assert.ok(/特別崇拜/.test(env.check(cmd('B1', D2, ['查詢欠缺'])).data.batches[0].error));
});

test('C-9 已發佈、已封存的主日：更改一律不合格，查詢照樣可以；自測發佈不算', function () {
  const env = makeChatEnv({ weekRows: [D1, D2, D3].map(function (iso) {
    return { SERVICE_DATE: iso, QUARTER_ID: '2027T4', STATUS: 'DRAFT', ARCHIVED: iso === D2 };
  }) });
  env.sandbox.writeSheet_('PublishLog', [{ SERVICE_DATE: D1, VERSION_NO: 2, IS_SELFTEST: false }, { SERVICE_DATE: D3, VERSION_NO: 1, IS_SELFTEST: true }]);
  const go = function (iso) {
    return env.check(cmd('B1', iso, ['填寫欄位｜欄位=序樂｜內容=甲', '查詢欠缺', '更新事奉名單', '還原批次｜內容=B9'])).data.batches[0].rows;
  };
  const pub = go(D1);
  assert.ok(/已經發佈/.test(pub[0].reply) && /已經發佈/.test(pub[2].reply) && /已經發佈/.test(pub[3].reply));
  assert.strictEqual(pub[1].status, '查詢結果');
  assert.ok(/已經封存/.test(go(D2)[0].reply));
  assert.strictEqual(go(D3)[0].status, '可以執行');
});

test('C-10 查詢：內容和欠缺來自現有資料模型；欠缺和填寫介面的待填清單相同', function () {
  const env = makeChatEnv();
  const rows = env.check(cmd('B1', D2, ['查詢主日', '查詢欠缺'])).data.batches[0].rows;
  assert.ok(rows[0].lines.indexOf('詩歌頌讚=詩歌甲') !== -1, JSON.stringify(rows[0].lines));
  assert.ok(rows[0].lines.indexOf('證道講題=講題2') !== -1);
  const required = plain(env.sandbox.missingSplitForWebApp_(env.sandbox.buildBulletinModel_(D2).missing)).panel.required;
  assert.ok(required.length > 0);
  required.forEach(function (m) { assert.ok(rows[1].lines[0].indexOf(m.label) !== -1, m.label); });
});

T.done();
