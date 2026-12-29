#!/usr/bin/env node
/**
 * tests/chatskill.test.js
 *
 * AI 助手：docs/ai/bulletin-chat/SKILL.md 要和程式一致（動作、項目名稱、檔名、範例指令），而且不超過 6,000 字。
 *
 * 執行方式：node tests/chatskill.test.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeChatEnv, plain, makeRunner } = require('./helpers/chatEnv');
const { findColloquial } = require('./helpers/writtenChinese');

const T = makeRunner();
const test = T.test;
const S = makeChatEnv().sandbox;
const TEXT = fs.readFileSync(path.join(__dirname, '..', 'docs', 'ai', 'bulletin-chat', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
const FRONT = /^---\n([\s\S]*?)\n---\n/.exec(TEXT)[1];

test('K-1 不超過 6,000 字；frontmatter 的名稱正確；description 有週報的字眼，沒有「職事表」和 roster', function () {
  assert.ok(TEXT.length <= 6000, String(TEXT.length));
  assert.ok(/^name: bulletin-chat$/m.test(FRONT));
  const d = /^description: (.*)$/m.exec(FRONT)[1];
  ['週報', 'bulletin', '家事報告', '代禱事項', '崇拜程序', '奉獻', '團契聚會'].forEach(function (w) { assert.ok(d.indexOf(w) !== -1, w); });
  assert.strictEqual(/職事表|roster/i.test(d), false);
  assert.strictEqual(/職事表(指令|現況|交收)/.test(TEXT), false, '不可以提到另一個系統的檔案');
});

test('K-2 範例指令通過系統的格式核對，而且全部是開放的動作和欄位', function () {
  const b = plain(S.extractChatBatches_(TEXT.slice(TEXT.indexOf('```'), TEXT.lastIndexOf('```'))));
  assert.strictEqual(b.length, 1);
  assert.strictEqual(b[0].error, '');
  const labels = plain(S.chatFillFieldDefs_()).map(function (d) { return d.label; });
  b[0].rows.forEach(function (r) {
    assert.strictEqual(r.error, '');
    if (r.action === '填寫欄位') assert.ok(labels.indexOf(r.fields.欄位) !== -1, r.fields.欄位);
    else if (r.fields.欄位) assert.ok(S.chatArrangeType_(r.fields.欄位), r.fields.欄位);
  });
});

test('K-3 每一個開放的動作、每一個項目名稱、換行記號、三個檔案名稱都有寫', function () {
  Object.keys(S.CHAT_ACTIONS_).forEach(function (k) { assert.ok(TEXT.indexOf('**' + S.CHAT_ACTIONS_[k] + '**') !== -1, S.CHAT_ACTIONS_[k]); });
  Object.keys(S.CHAT_FIELDS_).forEach(function (k) { assert.ok(TEXT.indexOf(S.CHAT_FIELDS_[k]) !== -1); });
  const names = plain(S.readChatNames_());
  [names.folderName, names.prefix + '_', names.statusDoc, S.CHAT_LINE_BREAK_TOKEN_].forEach(function (n) { assert.ok(TEXT.indexOf(n) !== -1, n); });
});

test('K-4 必須有的規則：第一行格式、最後更新時間、兩個回覆、下一個訊息、系統帳戶版和同工版、確認碼要使用者親自說出', function () {
  ['你的要求：……｜主日：……', '最後更新時間', '改動清單', '下一個訊息', 'My Drive 最外層', '親自說出 4 個數字', '連同欄頂的日期', '模型選 Auto', '〔複製現況〕', '不可以搜尋 Gmail']
    .forEach(function (s) { assert.ok(TEXT.indexOf(s) !== -1, s); });
});

test('K-8 同工版只可以自己貼上，不建立檔案；自動提交只限系統帳戶版；「寄給我」只寫指令，不可以用 Gmail 或自己草擬電郵', function () {
  const lines = TEXT.split('\n');
  const only = function (start) {
    const hit = lines.filter(function (l) { return l.indexOf(start) === 0; });
    assert.strictEqual(hit.length, 1, start);
    return hit[0];
  };
  assert.ok(/My Drive 最外層/.test(only('- 系統帳戶版：')));
  const staff = only('- 同工版：');
  assert.ok(/只可以用方法乙/.test(staff) && /不可以建立任何檔案/.test(staff) && !/自動提交的位置/.test(TEXT));
  assert.ok(/在 My Drive 最外層建立/.test(only('- **甲　自動提交（只限系統帳戶版）**')));
  only('- **乙　自己貼上（同工版一律用這個）**');
  const mail = only('- **不可以用 Gmail');
  assert.ok(/草擬或寄出電郵/.test(mail) && /「寄給我」/.test(mail) && /只寫指令/.test(mail) && mail.indexOf('「' + S.CHAT_ACTIONS_.MAIL + '」指令') !== -1);
  // 兩個版本各自刪去另一行設定之後，兩項規則仍然在（不在會刪去的那一行）。
  ['- 系統帳戶版：', '- 同工版：'].forEach(function (drop) {
    const rest = lines.filter(function (l) { return l.indexOf(drop) !== 0; }).join('\n');
    assert.ok(rest.indexOf('（只限系統帳戶版）') !== -1 && rest.indexOf('同工版一律用這個') !== -1 && rest.indexOf(mail) !== -1);
  });
});

test('K-6 第一句已寫明主日和問題就同一個回覆直接回答；「你可以做甚麼」每項有例子；內容表項目只給連結和位置，不寫死連結；發佈用 PDF 的檔名正確', function () {
  assert.ok(/第一句已寫明主日和問題[^\n]*同一個回覆直接回答/.test(TEXT));
  const list = TEXT.slice(TEXT.indexOf('**你可以做甚麼**'), TEXT.indexOf('## 三'));
  const items = list.match(/^  \d+\. .*$/gm);
  assert.strictEqual(items.length, 10);
  items.forEach(function (l) { assert.ok(/：「[^」]+」$/.test(l), l); });
  const part = TEXT.slice(TEXT.indexOf('## 三'), TEXT.indexOf('## 四'));
  ['家事報告', '代禱事項', '團契聚會', '財政報告', '崇拜人數', '讀經經文', '證道講題', '回應詩歌', '一律不寫指令', '連結', '分頁', '哪一欄'].forEach(function (w) { assert.ok(part.indexOf(w) !== -1, w); });
  assert.strictEqual(/https?:|docs\.google/.test(TEXT), false);
  assert.ok(TEXT.indexOf('「' + S.readChatNames_().pdfPrefix + '_主日」') !== -1);
});

test('K-7 要確認碼的動作和程式的登記表相同', function () {
  const line = TEXT.split('\n').filter(function (l) { return l.indexOf('**確認碼**') === 0; })[0];
  const specs = S.chatActionSpecs_();
  Object.keys(specs).forEach(function (name) { assert.strictEqual(line.indexOf(name) !== -1, specs[name].confirm === true, name); });
});

test('K-5 用香港書面語；沒有電郵和檔案 ID', function () {
  assert.deepStrictEqual(findColloquial(TEXT).map(function (h) { return h.context; }), []);
  assert.strictEqual(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+|[A-Za-z0-9_-]{25,}/.test(TEXT), false);
});

T.done();
