#!/usr/bin/env node
/**
 * tests/chatfault.test.js
 *
 * AI 助手容錯測試：不完整或寫錯的指令、重複提交、確認碼、兩人同時提交、Google 逾時、寫到一半中止、檔案有問題、重複還原。
 * 每種情況核對三點：①資料不會重複，亦不會寫了一半而不說明；②訊息寫明發生甚麼和下一步；③可以安全地再試。
 * 全部是假資料和假的 Google 服務。
 *
 * 執行方式：node tests/chatfault.test.js
 */

'use strict';

const assert = require('assert');
const { makeChatEnv, cmd, plain, makeRunner, D2, D3, EDITOR } = require('./helpers/chatEnv');
const { installChatDrive } = require('./helpers/chatDrive');
const { installSheetFaults } = require('./helpers/chatFault');

const T = makeRunner();
const test = T.test;
const HOUR = 3600 * 1000;
const OTHER = 'editor@x.com';
const PEOPLE = [{ RECIPIENT_ID: 'R1', NAME: '假堂委', EMAIL: 'cc@x.com', GROUP_NAME: 'CC', ACTIVE: true }];

function row(res, i) { assert.ok(res.data, JSON.stringify(res)); return res.data.batches[0].rows[i || 0]; }
function fill(id, value, iso, was) { return cmd(id, iso === undefined ? D2 : iso, ['填寫欄位｜欄位=序樂｜' + (was ? '原本=' + was + '｜' : '') + '內容=' + value]); }
/** 給同工看的文字不可以有英文技術訊息。 */
function friendly(text) { assert.strictEqual(/timed out|Exception|TypeError|undefined|JSON|\bnull\b/.test(text), false, text); }
function ago(ms) { return new Date(Date.now() - ms).toISOString(); }

function inboxEnv(o) {
  const env = makeChatEnv(o);
  env.drive2 = installChatDrive(env);
  env.sandbox.driveFileLastUpdatedMillis_ = function () { return 1000; };
  env.sandbox.SpreadsheetApp.getActiveSpreadsheet().getId = function () { return 'FAKE_BOOK'; };
  env.sandbox.apiCreateChatFolder();
  env.folderId = env.sandbox.getConfig_('CHAT_INBOX_FOLDER_ID', '');
  assert.strictEqual(plain(env.sandbox.apiSetChatInboxEnabled(true)).ok, true);
  env.tick = function () { env.sandbox.chatInboxCheckTrigger_(); return plain(env.sandbox.readChatInboxState_()).text; };
  env.submit = function (text, f) {
    return env.drive2.addFile(Object.assign({ name: '週報指令_測試', parents: [env.folderId], owner: OTHER, text: text }, f || {}));
  };
  env.heads = function () { return env.log().filter(function (r) { return r.LINE_NO === 0; }); };
  return env;
}

/** 一批有欄位、事奉人員、加入程序，另一批改另一個主日。重複執行的話，「加入程序」會多一項。 */
function mixedText(env) {
  const lines = row(env.check(cmd('BQ', D2, ['查詢主日']))).lines.join('\n');
  const code = /程序表（次序碼 (S\w+)）/.exec(lines)[1];
  const duty = /事奉人員=([^：]+)：([^；\n]+)/.exec(lines);
  return cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '更改事奉人員｜欄位=' + duty[1] + '｜原本=' + duty[2] + '｜內容=假乙',
    '加入程序｜欄位=特別分享｜原本=' + code + '｜內容=某同工｜位置=最後｜立坐=坐']) + '\n' + fill('B2', '乙', D3);
}
/** 各項有沒有寫入。`added` 大過 1 即是重複。 */
function written(env) {
  const w = env.week(D2);
  return { field: w.PRELUDE === '甲', duty: env.rows('DutyOverride').filter(function (r) { return r.ACTIVE === true && r.OVERRIDE_NAME === '假乙'; }).length,
    added: (String(w.PROGRAM_EDITS || '').match(/特別分享/g) || []).length, second: env.week(D3).PRELUDE === '乙' };
}
const ALL = { field: true, duty: 1, added: 1, second: true };

console.log('\n指令不完整或寫錯');

test('T-1 只複製到一半：由任何一個字截斷，整批都不執行；只有後半亦一樣', function () {
  const env = makeChatEnv();
  const full = cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '查詢欠缺', '電郵給我']);
  assert.strictEqual(plain(env.sandbox.extractChatBatches_(full))[0].error, '');
  [full, full.split('\n').join(' ')].forEach(function (text) {
    for (let i = 0; i < text.length; i++) {
      plain(env.sandbox.extractChatBatches_(text.slice(0, i))).forEach(function (b) { assert.notStrictEqual(b.error, '', '前 ' + i + ' 字'); });
      if (i > 0) plain(env.sandbox.extractChatBatches_(text.slice(i))).forEach(function (b) { assert.notStrictEqual(b.error, '', '由第 ' + i + ' 字'); });
    }
  });
  const res = env.run(full.slice(0, full.indexOf('#完')));
  assert.ok(/欠「#完」.*未複製完整/.test(res.data.batches[0].error));
  assert.strictEqual(res.data.message, '沒有執行任何指令。');
  assert.strictEqual(env.week(D2).PRELUDE, '');
  assert.strictEqual(env.run(full).data.batches[0].status, '已執行', '補齊之後，同一個批次編號可以再提交');
});

test('T-2 欠行、多行、次序調轉、編號不符：不執行並指出是哪一行；只有次序調轉可以照編號執行', function () {
  const env = makeChatEnv();
  const l = cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '查詢欠缺', '查詢主日']).split('\n');
  const error = function (list) { return env.check(list.join('\n')).data.batches[0].error; };
  assert.ok(/欠第 2 行/.test(error([l[0], l[1], l[3], l[4]])));
  assert.ok(/重複/.test(error([l[0], l[1], l[1], l[2], l[3], l[4]])));
  assert.ok(/欠第 4 行/.test(error([l[0], l[1], l[2], l[3], '#完｜B1｜最後編號 4'])));
  assert.ok(/最後編號寫 2，但實際有 3 行/.test(error([l[0], l[1], l[2], l[3], '#完｜B1｜最後編號 2'])));
  assert.ok(/前後不同/.test(error([l[0], l[1], l[2], l[3], '#完｜B2｜最後編號 3'])));
  assert.strictEqual(error([l[0], l[3], l[1], l[2], l[4]]), '');
  assert.strictEqual(env.log().length, 0);
});

test('T-3 格式寬鬆：開頭和結尾有其他文字、同一行有說明、全形、多餘空格、合併成一段 ⇒ 結果和標準寫法相同', function () {
  const env = makeChatEnv();
  const read = function (t) { return plain(env.sandbox.extractChatBatches_(t)).map(function (b) { return [b.id, b.isoDate, b.error, b.rows.map(function (r) { return [r.no, r.action, r.fields.欄位, r.fields.內容]; })]; }); };
  const std = read(fill('B1', '甲'));
  [
    '好的，以下是指令，請核對：\n' + fill('B1', '甲') + '\n以上共 1 項，謝謝。',
    '以下是指令：' + fill('B1', '甲').split('\n').join(' ') + ' 請核對',
    '＃指令｜Ｂ１｜２０２７－１１－１４｜操作者＝某同工\n１｜填寫欄位｜欄位＝序樂｜內容＝甲\n＃完｜Ｂ１｜最後編號 １',
    '  # 指令 | B1 | 2027-11-14 | 操作者 = 某同工  \n\n 1. ｜ 填寫欄位 ｜ 欄位 = 序樂 ｜ 內容 = 甲 \n\n　#完 ｜ b1 ｜ 最後編號：1　',
    '```\n' + fill('B1', '甲') + '\n```', fill('B1', '甲').split('\n').map(function (x) { return '> ' + x; }).join('\n'),
    fill('B1', '甲').replace(/\n/g, '\r\n'), fill('B1', '甲').replace(/\n/g, '\u000b')
  ].forEach(function (t, i) { assert.deepStrictEqual(read(t), std, '第 ' + (i + 1) + ' 種'); });
});

test('T-4 日期、主日、欄位、動作寫錯：指出錯在哪裏，不猜；改正之後可以再提交', function () {
  const env = makeChatEnv();
  ['14/11/2027', '2027/11/14', '2027-11-31', '11月14日', ''].forEach(function (d) {
    assert.ok(/要寫成 2028-04-16/.test(env.check(fill('B1', '甲', d)).data.batches[0].error), d);
  });
  assert.ok(/系統沒有 2027-11-15/.test(env.check(fill('B1', '甲', '2027-11-15')).data.batches[0].error), '不是主日');
  const bad = env.run(cmd('B1', D2, ['填寫欄位｜欄位=序曲｜內容=甲', '填寫攔位｜欄位=序樂｜內容=甲']));
  assert.ok(/沒有「序曲」這個欄位；可以填寫：.*序樂/.test(row(bad).reply));
  assert.ok(/不認識「填寫攔位」/.test(row(bad, 1).reply));
  assert.strictEqual(env.week(D2).PRELUDE, '');
  assert.strictEqual(row(env.run(fill('B2', '甲'))).status, '已執行');
});

test('T-5 任意刪改 2,000 次（固定種子）：核對永遠不會拋錯，亦不會寫入任何內容', function () {
  const env = makeChatEnv();
  const base = mixedText(env);
  const junk = ['｜', '\n', '#', '=', ' ', '1', '〔換行〕', '確認碼', '\u0000', '😀', '(', '*', '\\', '[壞'];
  let seed = 7;
  const next = function (n) { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let i = 0; i < 2000; i++) {
    let t = base;
    const times = 1 + next(4);
    for (let k = 0; k < times; k++) {
      const at = next(t.length);
      t = t.slice(0, at) + (next(2) ? junk[next(junk.length)] : '') + t.slice(at + next(12));
    }
    plain(env.sandbox.extractChatBatches_(t));
    if (i % 20 === 0) assert.strictEqual(env.check(t).ok, true, t);
  }
  assert.strictEqual(env.log().length, 0);
  assert.strictEqual(env.week(D2).PRELUDE, '');
});

console.log('\n重複提交、兩人同時提交');

test('T-6 同一批提交兩次：貼上兩次、檔案和貼上各一次、兩個檔案 ⇒ 只執行一次，並寫明怎樣再做', function () {
  const env = inboxEnv();
  const text = mixedText(env);
  env.submit(text);
  env.tick();
  assert.deepStrictEqual(written(env), ALL);
  env.run(text).data.batches.forEach(function (b) { assert.ok(/已經在 .* 處理過.*請用新的批次編號/.test(b.error), b.error); });
  env.submit(text, { name: '週報指令_再交' });
  env.tick();
  env.tick();
  assert.deepStrictEqual(written(env), ALL);
  // 用新的編號重複同一批：序樂已經相同；名字和次序碼已經不同，所以不執行。
  const renamed = env.run(text.replace(/B1/g, 'B8').replace(/B2/g, 'B9'));
  assert.deepStrictEqual(renamed.data.batches[0].rows.map(function (r) { return r.status; }), ['不用改', '不用改', '不合格'], JSON.stringify(renamed.data.batches[0].rows));
  assert.deepStrictEqual(written(env), ALL);
});

test('T-7 同一段文字內批次重複：只處理第一次，第二次寫明', function () {
  const env = makeChatEnv();
  const res = env.run(fill('B1', '甲') + '\n' + fill('B1', '乙', D2, '甲'));
  assert.strictEqual(res.data.batches[0].status, '已執行');
  assert.ok(/多過一次，只處理第一次/.test(res.data.batches[1].error));
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
});

test('T-8 兩人同時提交：後執行的一位不會蓋過前一位，見到現時的內容，改正「原本=」之後可以再提交', function () {
  const env = makeChatEnv();
  const mine = cmd('B1', D2, ['填寫欄位｜欄位=詩歌頌讚｜原本=詩歌甲｜內容=我的']);
  const theirs = cmd('B2', D2, ['填寫欄位｜欄位=詩歌頌讚｜原本=詩歌甲｜內容=對方的']);
  const fp1 = env.check(mine).data.fingerprint;
  env.setUser(OTHER);
  const fp2 = env.check(theirs).data.fingerprint;
  assert.strictEqual(plain(env.sandbox.apiRunChatCommand(theirs, fp2)).ok, true);
  env.setUser(EDITOR);
  const late = plain(env.sandbox.apiRunChatCommand(mine, fp1));
  assert.ok(/沒有執行。請重新按〔核對〕/.test(late.error.message), late.error.message);
  assert.ok(/現時是「對方的」/.test(row(env.check(mine)).reply));
  assert.strictEqual(env.week(D2).HYMN_PRAISE, '對方的');
  assert.strictEqual(row(env.run(cmd('B1', D2, ['填寫欄位｜欄位=詩歌頌讚｜原本=對方的｜內容=我的']))).status, '已執行');
});

test('T-9 兩次定時檢查重疊：第二次在等鎖期間，第一次已經做完 ⇒ 不會再做、不會再寄', function () {
  const env = inboxEnv();
  env.submit(mixedText(env));
  const real = env.sandbox.LockService;
  let nested = false;
  env.sandbox.LockService = { getScriptLock: function () {
    const lock = real.getScriptLock();
    return { tryLock: function (ms) {
      if (!nested) { nested = true; env.sandbox.LockService = real; env.sandbox.runChatInboxCheck_({}); }
      return lock.tryLock(ms);
    }, releaseLock: function () { lock.releaseLock(); } };
  } };
  env.sandbox.runChatInboxCheck_({});
  assert.strictEqual(nested, true);
  assert.deepStrictEqual(written(env), ALL);
  assert.strictEqual(env.heads().length, 2);
  assert.strictEqual(env.mail.calls.length, 2);
});

test('T-10 系統正忙：畫面寫明未寫入和怎樣做；同一次核對可以再按〔執行〕', function () {
  const env = makeChatEnv();
  const text = fill('B1', '甲');
  const fp = env.check(text).data.fingerprint;
  const real = env.sandbox.LockService;
  env.sandbox.LockService = { getScriptLock: function () { return { tryLock: function () { return false; }, releaseLock: function () {} }; } };
  const busy = plain(env.sandbox.apiRunChatCommand(text, fp));
  assert.strictEqual(busy.error.code, 'LOCK_TIMEOUT');
  assert.ok(/一格都沒有寫.*請稍等再按〔執行〕/.test(busy.error.message), busy.error.message);
  env.sandbox.LockService = real;
  assert.strictEqual(plain(env.sandbox.apiRunChatCommand(text, fp)).data.batches[0].status, '已執行');
});

console.log('\nGoogle 逾時、寫到一半中止');

/** 逐個寫入點製造錯誤，每次用全新的環境。 */
function sweep(forever, check) {
  const probe = makeChatEnv();
  const f = installSheetFaults(probe);
  const t = mixedText(probe);
  const fp = probe.check(t).data.fingerprint;
  f.reset();
  assert.strictEqual(plain(probe.sandbox.apiRunChatCommand(t, fp)).ok, true);
  const names = f.log.slice();
  ['BulletinWeeks', 'DutyOverride', 'ChatCommandLog', 'WeekSnapshots', 'AuditLog', 'SendLog'].forEach(function (n) { assert.ok(names.indexOf(n) !== -1, n); });
  for (let k = 1; k <= names.length; k++) {
    const env = makeChatEnv();
    const g = installSheetFaults(env);
    const text = mixedText(env);
    const print = env.check(text).data.fingerprint;
    g.reset(k, forever);
    const res = plain(env.sandbox.apiRunChatCommand(text, print));
    g.reset();
    check(env, res, '第 ' + k + ' 次寫入（' + names[k - 1] + '）', text);
  }
}

/** 已經寫入的每一項，回覆一定要寫明；沒有寫入的，不可以說已執行。 */
function assertHonest(env, res, where) {
  const now = written(env);
  assert.ok(now.duty <= 1 && now.added <= 1, where);
  if (!res.ok) {
    assert.deepStrictEqual(now, { field: false, duty: 0, added: 0, second: false }, where + '：回覆出錯，但已經寫入');
    assert.ok(/沒有執行任何指令.*請稍後再按〔核對〕/.test(res.error.message), where + res.error.message);
    friendly(res.error.message);
    return;
  }
  friendly(res.data.resultText);
  const all = res.data.batches[0].rows.concat(res.data.batches[1].rows);
  [now.field, now.duty === 1, now.added === 1, now.second].forEach(function (done, i) {
    const r = all[i];
    const said = r.status === '已執行' || /已經寫入週報，不用再提交/.test(r.reply);
    assert.ok(/未能核對/.test(r.reply) || said === done, where + ' 第 ' + (i + 1) + ' 項：' + done + ' ' + JSON.stringify(r));
    if (r.status === '失敗') assert.ok(/請稍後用新的批次編號再提交|不用再提交|請先用「查詢主日」/.test(r.reply), where + r.reply);
  });
  res.data.batches.forEach(function (b) { if (b.error) assert.ok(/這一批沒有執行.*請稍後用新的批次編號/.test(b.error), b.error); });
}

test('T-11 每一個寫入點各出錯一次（逾時）：已寫入的一定寫明，沒寫入的不會說已執行；同一批再提交不會重複', function () {
  sweep(false, function (env, res, where, text) {
    assertHonest(env, res, where);
    assert.strictEqual(env.run(text).ok, true, where);
    const now = written(env);
    assert.ok(now.duty <= 1 && now.added <= 1, where + '：重複');
    assert.strictEqual(env.log().some(function (h) { return h.STATUS === '執行中'; }), false, where + '：紀錄停在「執行中」');
  });
});

test('T-12 由任何一個寫入點起全部失敗（好像執行被中止）：同樣要寫明；之後再提交，未做的可以補做，做過的不會重複', function () {
  sweep(true, function (env, res, where, text) {
    assertHonest(env, res, where);
    env.run(text);                                                         // 同一個編號：已經開始過的不會重做。
    const before = written(env);
    const retry = env.run(text.replace(/B1/g, 'B5').replace(/B2/g, 'B6')); // 照訊息所說，用新的編號再提交。
    const now = written(env);
    const info = where + JSON.stringify([before, now, retry]);
    assert.deepStrictEqual(now, ALL, info);
    assert.strictEqual(env.sandbox.chatLogHeads_(env.sandbox.readChatLog_()).some(function (h) { return h.STATUS === '執行中'; }), false, info);
  });
});

test('T-13 出錯之前已經寫入的項目，可以用「還原批次」還原；紀錄不完整就指出用版本記錄', function () {
  const env = makeChatEnv();
  const f = installSheetFaults(env);
  const real = env.sandbox.appendAuditLogBatch_;
  env.sandbox.appendAuditLogBatch_ = function () { throw new Error('Service Spreadsheets timed out'); };
  const r = row(env.run(fill('B1', '甲')));
  assert.ok(r.status === '失敗' && /已經寫入週報/.test(r.reply), JSON.stringify(r));
  env.sandbox.appendAuditLogBatch_ = real;
  assert.strictEqual(row(env.run(cmd('B2', D2, ['還原批次｜內容=B1']))).status, '已執行');
  assert.strictEqual(env.week(D2).PRELUDE, '');

  const text = fill('B3', '丙');
  const fp = env.check(text).data.fingerprint;
  const save = env.sandbox.saveWeekFromWebApp_;
  env.sandbox.saveWeekFromWebApp_ = function (p, t) { const out = save(p, t); f.reset(1, true); return out; };
  const res = plain(env.sandbox.apiRunChatCommand(text, fp));
  f.reset();
  env.sandbox.saveWeekFromWebApp_ = save;
  assert.ok(res.data.notes.some(function (n) { return /紀錄未能完整寫入.*以這一頁為準/.test(n); }), JSON.stringify(res.data));
  assert.ok(/未完成，可能已經做了一部分.*查詢主日/.test(env.check(text).data.batches[0].error));
  env.run(cmd('B4', D3, ['查詢欠缺']));                                      // 下一次執行會把停在一半的批次標明「中斷」。
  assert.ok(env.log().some(function (h) { return h.LINE_NO === 0 && h.BATCH_ID === 'B3' && h.STATUS === '中斷'; }));
  assert.ok(row(env.check(cmd('B5', D2, ['還原批次｜內容=B3']))).lines.some(function (l) { return /查詢版本記錄.*還原版本/.test(l); }));
});

test('T-14 讀取逾時：一行核對出錯，其他行照樣可以；第二批讀不到，第一批的結果照樣列出', function () {
  const env = makeChatEnv();
  env.sandbox.getRosterFetchCandidates_ = function () { throw new Error('Service timed out: Spreadsheets'); };
  const res = env.run(cmd('B1', D2, ['更新事奉名單', '填寫欄位｜欄位=序樂｜內容=甲']));
  assert.deepStrictEqual(res.data.batches[0].rows.map(function (r) { return r.status; }), ['不合格', '已執行']);
  assert.ok(/核對時出錯，這一行沒有執行.*請稍後再提交/.test(row(res).reply));
  friendly(row(res).reply);

  const two = makeChatEnv();
  const text = fill('B1', '甲') + '\n' + fill('B2', '乙', D3);
  const fp = two.check(text).data.fingerprint;
  const real = two.sandbox.planChatBatch_;
  let n = 0;
  two.sandbox.planChatBatch_ = function (b, l, o) { n++; if (n === 3) throw new Error('Service timed out'); return real(b, l, o); };
  const out = plain(two.sandbox.apiRunChatCommand(text, fp));
  assert.strictEqual(out.data.batches[0].status, '已執行', JSON.stringify(out));
  assert.ok(/這一批沒有執行/.test(out.data.batches[1].error));
  assert.strictEqual(two.week(D3).PRELUDE, '');
  two.sandbox.planChatBatch_ = real;
  two.run(text);
  assert.strictEqual(two.week(D3).PRELUDE, '乙', '第二批可以再提交');
});

test('T-15 一批內一項不合格、一項失敗：其他照樣做；每一行有自己的結果和下一步', function () {
  const env = makeChatEnv();
  env.sandbox.generateBulletinDocx_ = function () { throw new Error('Service Drive failed'); };
  const res = env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '填寫欄位｜欄位=詩歌頌讚｜原本=不對｜內容=乙', '製作檔案', '查詢欠缺']));
  assert.deepStrictEqual(res.data.batches[0].rows.map(function (r) { return r.status; }), ['已執行', '不合格', '失敗', '查詢結果']);
  assert.ok(/週報內容沒有更改；請稍後用新的批次編號再提交/.test(row(res, 2).reply));
  assert.ok(/現時是「詩歌甲」/.test(row(res, 1).reply));
  assert.strictEqual(res.data.batches[0].status, '失敗', '有一行失敗，整批不可以說已執行');
  assert.ok(/可能已經寫入一部分/.test(env.mail.calls[0].body), '電郵不可以說失敗的項目一定沒有改動');
});

console.log('\n確認碼');

test('T-16 錯誤、過期、重用、用於其他主日、其他動作、其他人 ⇒ 都不執行；重新取得之後可以', function () {
  const env = makeChatEnv();
  env.run(fill('B0', '甲'));
  const use = function (id, code, iso, text) { return row(env.run(cmd(id, iso || D2, [(text || '重設這一週') + '｜確認碼=' + code]))); };
  let code = row(env.run(cmd('B1', D2, ['重設這一週']))).confirmCode;
  const wrong = use('B2', code === '1111' ? '2222' : '1111');
  assert.ok(wrong.status === '不合格' && /確認碼不正確，沒有執行/.test(wrong.reply));
  ['12', '12345', 'abcd', ''].forEach(function (c, i) { assert.ok(/要寫 4 個數字/.test(use('BX' + i, c).reply), c); });
  const otherWeek = use('B3', code, D3);
  assert.ok(otherWeek.status === '等候確認' && /沒有有效的確認碼/.test(otherWeek.reply));
  assert.strictEqual(use('B4', code, D2, '更新事奉名單').status, '不用改');
  env.setUser(OTHER);
  assert.strictEqual(use('B5', code).status, '等候確認');
  env.setUser(EDITOR);
  assert.strictEqual(env.week(D2).PRELUDE, '甲', '到這裏一次都沒有執行');

  // 過期。
  Object.keys(env.props).filter(function (k) { return /^CHAT_CONFIRM_/.test(k); }).forEach(function (k) {
    env.props[k] = JSON.stringify(Object.assign(JSON.parse(env.props[k]), { at: Date.now() - 25 * HOUR }));
  });
  const expired = use('B6', code);
  assert.ok(expired.status === '等候確認' && /過期/.test(expired.reply), JSON.stringify(expired));
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
  // 全形數字亦可以；用過之後不可以再用。
  code = expired.confirmCode;
  assert.strictEqual(use('B7', code.replace(/\d/g, function (d) { return String.fromCharCode(d.charCodeAt(0) + 0xfee0); })).status, '已執行');
  const reset = env.week(D2).PRELUDE;
  assert.notStrictEqual(reset, '甲');
  assert.strictEqual(row(env.run(fill('B8', '丙', D2, reset || '未填'))).status, '已執行');
  assert.strictEqual(use('B9', code).status, '等候確認');
  assert.strictEqual(env.week(D2).PRELUDE, '丙');
});

test('T-17 系統存不到或刪不到確認碼 ⇒ 不執行、不發出無效的確認碼、同一個確認碼不會用兩次', function () {
  const env = makeChatEnv();
  env.run(fill('B0', '甲'));
  const real = env.sandbox.PropertiesService.getScriptProperties();
  const use = function (p) { env.sandbox.PropertiesService = { getScriptProperties: function () { return p; } }; };
  const broken = function (name) {
    const p = Object.assign({}, real);
    p[name] = function () { throw new Error('Service invoked too many times'); };
    use(p);
  };
  broken('setProperty');
  const first = row(env.run(cmd('B1', D2, ['重設這一週'])));
  assert.ok(first.status === '失敗' && first.confirmCode === '' && /存不到確認碼.*新的批次編號/.test(first.reply), JSON.stringify(first));
  use(real);
  const code = row(env.run(cmd('B2', D2, ['重設這一週']))).confirmCode;
  broken('deleteProperty');
  const stuck = row(env.run(cmd('B3', D2, ['重設這一週｜確認碼=' + code])));
  assert.ok(stuck.status !== '已執行' && /沒有執行/.test(stuck.reply), JSON.stringify(stuck));
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
  use(real);
  assert.strictEqual(row(env.run(cmd('B4', D2, ['重設這一週｜確認碼=' + code]))).status, '已執行');
});

test('T-18 寄出中途出錯：不可以說沒有寄出，亦不可以叫人立即再試；同一個確認碼不會再寄', function () {
  const env = makeChatEnv();
  env.sandbox.writeSheet_('Recipients', PEOPLE);
  const code = row(env.run(cmd('B1', D2, ['寄出通知｜收件人=堂委']))).confirmCode;
  const real = env.sandbox.auditSendNoticeOnly_;
  env.sandbox.auditSendNoticeOnly_ = function () { throw new Error('Service Spreadsheets timed out'); };   // 信已經寄出，之後才出錯。
  const text = cmd('B2', D2, ['寄出通知｜收件人=堂委｜確認碼=' + code]);
  const r = row(env.run(text));
  const notices = function () { return env.mail.calls.filter(function (m) { return m.to === 'cc@x.com'; }).length; };
  assert.strictEqual(notices(), 1);
  assert.ok(r.status === '失敗' && /可能已經發佈或者寄出一部分。不要立即再提交.*寄送紀錄/.test(r.reply), JSON.stringify(r));
  friendly(r.reply);
  env.sandbox.auditSendNoticeOnly_ = real;
  assert.ok(/處理過/.test(env.run(text).data.batches[0].error));
  assert.strictEqual(row(env.run(text.replace(/B2/g, 'B3'))).status, '等候確認');
  assert.strictEqual(notices(), 1);
});

console.log('\n自動收件');

test('T-19 收件期間每一個寫入點出錯：之後再檢查，每一項最多寫一次，紀錄不會停在「執行中」，提交人一定收到通知', function () {
  const probe = inboxEnv();
  const pf = installSheetFaults(probe);
  probe.submit(mixedText(probe));
  pf.reset();
  probe.tick();
  const total = pf.writes;
  assert.ok(total > 20);
  [false, true].forEach(function (forever) {
    for (let k = 1; k <= total; k++) {
      const where = (forever ? '由' : '') + '第 ' + k + ' 次寫入';
      const env = inboxEnv();
      const f = installSheetFaults(env);
      env.submit(mixedText(env));
      f.reset(k, forever);
      env.tick();
      f.reset();
      env.tick();
      env.tick();
      const now = written(env);
      assert.ok(now.duty <= 1 && now.added <= 1, where + '：重複');
      assert.strictEqual(env.heads().length, 2, where + '：兩批都要有紀錄 ' + JSON.stringify(env.heads()));
      env.heads().forEach(function (h) {
        assert.ok(['已執行', '失敗', '中斷'].indexOf(h.STATUS) !== -1, where + h.STATUS);
        const done = h.SERVICE_DATE === D2 ? now.field && now.duty === 1 && now.added === 1 : now.second;
        if (h.STATUS === '已執行') assert.ok(done, where + '：說已執行，但沒有寫入');
      });
      env.log().forEach(function (r) { friendly(r.REPLY); });
      assert.ok(env.mail.calls.length >= 2, where + '：通知 ' + env.mail.calls.length);
      env.mail.calls.forEach(function (m) { assert.strictEqual(m.to, OTHER); friendly(m.body); });
    }
  });
});

test('T-20 一個檔案一再出錯，不會阻塞其他檔案；等了 30 分鐘就通知擁有人，不再試', function () {
  const env = inboxEnv();
  const bad = env.submit(fill('B1', '壞'), { name: '週報指令_壞', createdTime: ago(60000), modifiedTime: ago(60000) });
  env.submit(fill('B1', '好', D3), { name: '週報指令_好' });
  const real = env.sandbox.planChatBatch_;
  env.sandbox.planChatBatch_ = function (b, l, o) { if (b.isoDate === D2) throw new Error('Service timed out'); return real(b, l, o); };
  const text = env.tick();
  assert.strictEqual(env.week(D3).PRELUDE, '好');
  assert.ok(/「週報指令_壞」處理時出錯.*Google 服務暫時沒有回應/.test(text), text);
  friendly(text);
  env.tick();
  assert.strictEqual(env.rows('ErrorLog').filter(function (r) { return r.FUNCTION_NAME === 'processChatInboxFile_'; }).length, 1, '同一個原因只記一次');
  bad.modifiedTime = ago(40 * 60000);
  env.tick();
  env.tick();
  const mails = env.mail.calls.filter(function (m) { return /一再出錯/.test(m.body); });
  assert.strictEqual(mails.length, 1);
  assert.ok(/新的批次編號/.test(mails[0].body));
  env.sandbox.planChatBatch_ = real;
  assert.strictEqual(env.week(D2).PRELUDE, '');
  env.submit(fill('B2', '甲'), { name: '週報指令_新' });
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
});

test('T-21 檔案空白、讀不到、過時、名單外的人建立：不執行，〔現在檢查一次〕寫明；恢復正常之後照樣執行', function () {
  const env = inboxEnv();
  const now = function () { return plain(env.sandbox.apiCheckChatInboxNow()).data.message; };
  env.submit(fill('B1', '過時'), { createdTime: ago(49 * HOUR), modifiedTime: ago(49 * HOUR) });
  assert.ok(/沒有新的指令（只看 48 小時內建立的檔案）/.test(now()), now());
  const f = env.submit('');
  assert.ok(/未寫完：文件內容是空白/.test(now()));
  f.text = fill('B1', '甲');
  env.drive2.option.reply = function () { throw new Error('Address unavailable: https://docs.google.com/document/d/X'); };
  const text = now();
  assert.ok(/讀不到檔案內容：連接不到 Google 文件/.test(text) && !/https/.test(text), text);
  assert.strictEqual(env.log().length, 0);
  env.drive2.option.reply = null;
  now();
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
  const n = env.mail.calls.length;
  env.submit(fill('B9', '外人', D2, '甲'), { owner: 'stranger@x.com' });
  now();
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
  assert.strictEqual(env.mail.calls.length, n, '不會寄信給名單外的人');
  assert.ok(env.heads().some(function (h) { return /名單/.test(h.REPLY); }));
});

test('T-22 提交之後被移出名單：檔案不執行；已核對的畫面亦不可以執行；確認碼不可以用', function () {
  const env = inboxEnv();
  env.setUser(OTHER);
  const text = fill('B1', '甲');
  const fp = env.check(text).data.fingerprint;
  const code = row(env.run(cmd('B5', D2, ['重設這一週']))).confirmCode;
  env.submit(fill('B2', '乙'));
  env.setConfig('WEBAPP_ALLOWED_EMAILS', 'someone@x.com');
  assert.strictEqual(plain(env.sandbox.apiRunChatCommand(text, fp)).error.code, 'FORBIDDEN');
  assert.strictEqual(plain(env.sandbox.apiRunChatCommand(cmd('B6', D2, ['重設這一週｜確認碼=' + code]), 'x')).error.code, 'FORBIDDEN');
  env.setUser(EDITOR);
  env.tick();
  assert.strictEqual(env.week(D2).PRELUDE, '');
});

test('T-23 結果電郵寄不出：指令照樣做了，紀錄和畫面寫明電郵沒有寄出；不會因此重做', function () {
  const env = inboxEnv();
  env.sandbox.sendEmailAllowlisted_ = function () { throw new Error('Service invoked too many times for one day: email.'); };
  env.submit(fill('B1', '甲'));
  env.tick();
  env.tick();
  assert.strictEqual(env.heads().length, 1);
  assert.ok(/結果電郵沒有寄出/.test(env.heads()[0].REPLY), env.heads()[0].REPLY);
  assert.strictEqual(env.week(D2).PRELUDE, '甲');
  assert.ok(env.run(fill('B2', '乙', D3)).data.notes.some(function (n) { return /結果電郵沒有寄出/.test(n); }));
});

console.log('\n還原');

test('T-24 還原時資料已再更改：只還原未再改過的項目，其餘寫明現時的值；還原兩次、還原「還原」都安全', function () {
  const env = makeChatEnv();
  env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '填寫欄位｜欄位=詩歌頌讚｜原本=詩歌甲｜內容=詩歌乙']));
  env.run(fill('B2', '別人改的', D2, '甲'));
  const r = row(env.run(cmd('B3', D2, ['還原批次｜內容=B1'])));
  assert.strictEqual(r.status, '需要處理', '只還原了一部分');
  assert.ok(r.lines.some(function (l) { return /不會還原.*序樂之後已經被改過，現時是「別人改的」/.test(l); }), JSON.stringify(r.lines));
  assert.deepStrictEqual([env.week(D2).PRELUDE, env.week(D2).HYMN_PRAISE], ['別人改的', '詩歌甲']);
  const twice = row(env.run(cmd('B4', D2, ['還原批次｜內容=B1'])));
  assert.ok(twice.status !== '已執行' && /沒有可以還原的改動|已經是還原之後/.test(twice.reply), JSON.stringify(twice));
  assert.strictEqual(row(env.run(cmd('B5', D2, ['還原批次｜內容=B3']))).status, '已執行');
  assert.strictEqual(env.week(D2).HYMN_PRAISE, '詩歌乙');
  assert.strictEqual(row(env.run(cmd('B6', D3, ['還原批次｜內容=B1']))).status, '不合格', '其他主日的批次不可以還原');
});

test('T-25 改動記錄被人手改壞 ⇒ 寫明用版本記錄，不會顯示技術錯誤，一格都不寫', function () {
  ['[壞', '{"a":1}', 'null', '[null]', '[{"type":"不明"}]'].forEach(function (json) {
    const env = makeChatEnv();
    env.run(fill('B1', '甲'));
    env.sandbox.updateChatLogRow_(env.sandbox.readChatLog_()[1].__rowNo, { CHANGES_JSON: json });
    const r = row(env.run(cmd('B2', D2, ['還原批次｜內容=B1'])));
    assert.strictEqual(r.status, '不合格', json + JSON.stringify(r));
    assert.ok(r.lines.some(function (l) { return /版本記錄/.test(l); }), json + JSON.stringify(r));
    friendly(r.reply + r.lines.join());
    assert.strictEqual(env.week(D2).PRELUDE, '甲');
  });
});

test('T-26 還原版本時資料已再更改 ⇒ 舊確認碼不可以用；同一版本還原兩次 ⇒ 第二次不用改', function () {
  const env = makeChatEnv();
  let clock = 100000;
  env.sandbox.Utilities.formatDate = function () { return '20271107T' + clock; };
  const run = env.run;
  env.run = function (t) { clock++; return run(t); };
  env.run(fill('B1', '甲'));
  const id = /版本編號 (\S+)/.exec(row(env.check(cmd('BQ', D2, ['查詢版本記錄']))).lines[0])[1];
  const line = '還原版本｜內容=' + id;
  const code = row(env.run(cmd('B2', D2, [line]))).confirmCode;
  env.run(fill('B3', '別人改的', D2, '甲'));
  const changed = row(env.run(cmd('B4', D2, [line + '｜確認碼=' + code])));
  assert.ok(changed.status === '等候確認' && changed.lines.some(function (l) { return /別人改的/.test(l); }), JSON.stringify(changed));
  assert.strictEqual(env.week(D2).PRELUDE, '別人改的');
  assert.strictEqual(row(env.run(cmd('B5', D2, [line + '｜確認碼=' + changed.confirmCode]))).status, '已執行');
  assert.strictEqual(env.week(D2).PRELUDE, '');
  assert.strictEqual(row(env.run(cmd('B6', D2, [line + '｜確認碼=' + changed.confirmCode]))).status, '不用改');
});

test('T-27 每一個動作中途拋錯：都標明「失敗」、寫明下一步，不會說已執行', function () {
  const env = makeChatEnv();
  const specs = env.sandbox.chatActionSpecs_();
  const names = Object.keys(specs).filter(function (name) { return !specs[name].query; });
  assert.ok(names.length > 15);
  names.forEach(function (name) {
    const r = { no: 1, action: name, status: '執行中', change: specs[name].save ? { key: 'PRELUDE', label: '序樂', before: '', after: '甲' } : null, fields: {} };
    env.sandbox.explainChatFailure_({ isoDate: D2 }, [r], new Error('Service timed out'));
    assert.strictEqual(r.status, '失敗');
    assert.ok(/請先用「|請稍後用新的批次編號再提交/.test(r.reply), name + r.reply);
    friendly(r.reply);
  });
});

test('T-28 重設、還原版本寫到一半：每一個寫入點出錯都寫明；內容有改變而版本已存的，可以還原到出錯之前', function () {
  const start = function () {
    const env = makeChatEnv();
    const f = installSheetFaults(env);
    let clock = 100000;
    env.sandbox.Utilities.formatDate = function () { return '20271107T' + clock; };
    const run = env.run;
    env.run = function (t) { clock++; return run(t); };
    env.run(cmd('B1', D2, ['填寫欄位｜欄位=序樂｜內容=甲', '填寫欄位｜欄位=詩歌頌讚｜原本=詩歌甲｜內容=詩歌乙']));
    const id = /版本編號 (\S+)/.exec(row(env.check(cmd('BQ', D2, ['查詢版本記錄']))).lines[0])[1];
    return { env: env, f: f, versionId: id };
  };
  ['重設這一週', '還原版本'].forEach(function (action) {
    [false, true].forEach(function (forever) {
      for (let k = 1, total = 1; k <= total; k++) {
        const s = start();
        const line = action + (action === '還原版本' ? '｜內容=' + s.versionId : '');
        const code = row(s.env.run(cmd('B2', D2, [line]))).confirmCode;
        const text = cmd('B3', D2, [line + '｜確認碼=' + code]);
        const fp = s.env.check(text).data.fingerprint;
        const before = [s.env.week(D2).PRELUDE, s.env.week(D2).HYMN_PRAISE].join('|');
        assert.strictEqual(before, '甲|詩歌乙');
        s.f.reset(k, forever);
        const res = plain(s.env.sandbox.apiRunChatCommand(text, fp));
        if (k === 1) {
          const full = start();
          const c = row(full.env.run(cmd('B2', D2, [line.replace(s.versionId, full.versionId)]))).confirmCode;
          const t = cmd('B3', D2, [line.replace(s.versionId, full.versionId) + '｜確認碼=' + c]);
          const p = full.env.check(t).data.fingerprint;
          full.f.reset();
          assert.strictEqual(row(plain(full.env.sandbox.apiRunChatCommand(t, p))).status, '已執行');
          total = full.f.writes;
          assert.ok(total > 5);
        }
        s.f.reset();
        const where = action + (forever ? '由' : '') + '第 ' + k + ' 次寫入 ' + JSON.stringify(res).slice(0, 600);
        const after = [s.env.week(D2).PRELUDE, s.env.week(D2).HYMN_PRAISE].join('|');
        if (!res.ok || res.data.batches[0].error) { assert.strictEqual(after, before, where); continue; }
        const r = row(res);
        friendly(r.reply);
        assert.ok(['已執行', '失敗'].indexOf(r.status) !== -1, where);
        if (r.status === '已執行') assert.notStrictEqual(after, before, where);
        else assert.ok(/可能已經做了一部分。請先用「查詢主日」核對；更改之前的內容在「查詢版本記錄」/.test(r.reply), where);
        if (after === before) continue;
        // 更改之前的內容一定找得回：經版本記錄，或者訊息寫明版本存不到。
        const versions = row(s.env.check(cmd('BR', D2, ['查詢版本記錄']))).lines.map(function (l) { return (/版本編號 (\S+)/.exec(l) || [])[1]; }).filter(Boolean);
        const found = versions.some(function (v) {
          const week = s.env.sandbox.parseWeekSnapshotGroup_(s.env.sandbox.groupWeekSnapshots_(s.env.sandbox.readSheet_('WeekSnapshots'), D2).filter(function (g) { return g.snapshotId === v; })[0]).week;
          return week.PRELUDE === '甲' && week.HYMN_PRAISE === '詩歌乙';
        });
        assert.ok(found || /版本.*(存不到|沒有存|未能)/.test(r.reply), where + ' 找不回更改之前的內容 ' + versions.join());
      }
    });
  });
});

T.done();
