#!/usr/bin/env node
/**
 * tests/chatskill.test.js
 *
 * AI 助手：docs/ai/bulletin-chat/ 的兩個 Skill 要和程式一致（動作、項目名稱、檔名、範例指令），而且不超過 6,000 字。
 *   SKILL.md＝系統帳戶版（自動建立檔案）；SKILL_同工版.md＝同工版（只可以自己貼上）。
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
const S = makeChatEnv().sandbox;
const DIR = path.join(__dirname, '..', 'docs', 'ai', 'bulletin-chat');
const read = function (name) { return fs.readFileSync(path.join(DIR, name), 'utf8').replace(/\r\n/g, '\n'); };
const SYSTEM = read('SKILL.md');
const STAFF = read('SKILL_同工版.md');

/** 兩個版本都要通過的測試。 */
function both(name, fn) {
  T.test(name + '（系統帳戶版）', function () { fn(SYSTEM); });
  T.test(name + '（同工版）', function () { fn(STAFF); });
}

both('K-1 不超過 6,000 字；frontmatter 的名稱正確；description 有週報的字眼，沒有「職事表」和 roster', function (text) {
  assert.ok(text.length <= 6000, String(text.length));
  const front = /^---\n([\s\S]*?)\n---\n/.exec(text)[1];
  assert.ok(/^name: bulletin-chat$/m.test(front));
  const d = /^description: (.*)$/m.exec(front)[1];
  ['週報', 'bulletin', '家事報告', '代禱事項', '崇拜程序', '奉獻', '團契聚會', '特別崇拜', 'Google Drive'].forEach(function (w) { assert.ok(d.indexOf(w) !== -1, w); });
  assert.strictEqual(/職事表|roster/i.test(d), false);
  assert.strictEqual(/職事表(指令|現況|交收)/.test(text), false, '不可以提到另一個系統的檔案');
});

both('K-2 範例指令通過系統的格式核對，而且全部是開放的動作和欄位；批次編號不會被當作電話略去', function (text) {
  const b = plain(S.extractChatBatches_(text.slice(text.indexOf('```'), text.lastIndexOf('```'))));
  assert.strictEqual(b.length, 1);
  assert.strictEqual(b[0].error, '');
  assert.strictEqual(S.scrubChatText_(b[0].id), b[0].id);
  const labels = plain(S.chatFillFieldDefs_()).map(function (d) { return d.label; });
  b[0].rows.forEach(function (r) {
    assert.strictEqual(r.error, '');
    if (r.action === '填寫欄位') assert.ok(labels.indexOf(r.fields.欄位) !== -1, r.fields.欄位);
    else if (r.fields.欄位) assert.ok(S.chatArrangeType_(r.fields.欄位), r.fields.欄位);
  });
});

both('K-3 每一個開放的動作、每一個項目名稱、換行記號、資料文件的名稱都有寫', function (text) {
  Object.keys(S.CHAT_ACTIONS_).forEach(function (k) { assert.ok(text.indexOf('**' + S.CHAT_ACTIONS_[k] + '**') !== -1, S.CHAT_ACTIONS_[k]); });
  Object.keys(S.CHAT_FIELDS_).forEach(function (k) { assert.ok(text.indexOf(S.CHAT_FIELDS_[k]) !== -1, k); });
  [S.readChatNames_().statusDoc, S.CHAT_LINE_BREAK_TOKEN_].forEach(function (n) { assert.ok(text.indexOf(n) !== -1, n); });
});

both('K-4 必須有的規則：先說答案、不寫內部字眼、分兩次回覆、確認碼要使用者親自說出、可以輸入姓名、不要密碼和身分證明號碼', function (text) {
  ['先說答案', '不可以出現只有系統才明白的字眼', '一定要分兩次回覆', '下一個訊息', '親自說出 4 個數字', '連同欄頂的日期', '〔複製現況〕', '不可以搜尋 Gmail', '可以輸入真實姓名', '只有密碼和身分證明號碼不可以要']
    .forEach(function (s) { assert.ok(text.indexOf(s) !== -1, s); });
});

T.test('K-8 自動提交只在系統帳戶版；同工版只可以貼上，不可以建立檔案；兩版都不可以用 Gmail、日曆，或者自己製作 Word', function () {
  assert.ok(SYSTEM.indexOf('「' + S.readChatNames_().prefix + '_主日_批次」') !== -1 && /在 My Drive 最外層建立/.test(SYSTEM));
  assert.ok(/立即重新讀一次這個檔案/.test(SYSTEM));
  assert.ok(!/最外層/.test(STAFF) && STAFF.indexOf('不可以建立') !== -1 && STAFF.indexOf('〔貼上指令（AI 助手）〕') !== -1);
  [SYSTEM, STAFF].forEach(function (text) {
    assert.ok(/不可以用 Gmail 或 Google 日曆/.test(text) && text.indexOf('「寄給我」') !== -1 && text.indexOf('「' + S.CHAT_ACTIONS_.MAIL + '」') !== -1);
    assert.ok(text.indexOf('不可以自己製作 Word') !== -1);
  });
});

both('K-6 第一句已寫明主日和問題就直接回答；「你可以做甚麼」每項有例子；內容表項目給直接連結，不寫死連結；發佈用 PDF 的檔名正確', function (text) {
  assert.ok(/第一句已寫明主日和問題[^\n]*同一個回覆直接回答/.test(text));
  const list = text.slice(text.indexOf('**「你可以做甚麼」**'), text.indexOf('## 四'));
  const items = list.match(/^  \d+\. .*$/gm);
  assert.strictEqual(items.length, 10);
  items.forEach(function (l) { assert.ok(/：「[^」]+」$/.test(l), l); });
  const part = text.slice(text.indexOf('## 四'), text.indexOf('## 五'));
  ['家事報告', '代禱事項', '團契聚會', '財政報告', '崇拜人數', '讀經經文', '證道講題', '回應詩歌', '不可以交給系統填', '#gid=', '&range='].forEach(function (w) { assert.ok(part.indexOf(w) !== -1, w); });
  assert.ok(/「家事報告（或代禱事項、團契聚會、崇拜程序）的次序是怎樣」[^\n]*要改次序嗎/.test(text));
  assert.strictEqual(/https?:|docs\.google/.test(text), false);
  assert.ok(text.indexOf('「' + S.readChatNames_().pdfPrefix + '_主日」') !== -1);
});

both('K-7 要確認碼的動作和程式的登記表相同', function (text) {
  const line = text.split('\n').filter(function (l) { return l.indexOf('**確認碼**') === 0; })[0];
  const specs = S.chatActionSpecs_();
  Object.keys(specs).forEach(function (name) { assert.strictEqual(line.indexOf(name) !== -1, specs[name].confirm === true, name); });
});

both('K-5 用香港書面語（列出禁用口語字的一句除外）；沒有電郵和檔案 ID', function (text) {
  const checked = text.replace(/，不可以寫「唔得[^」]*」/, '');
  assert.notStrictEqual(checked, text);
  assert.deepStrictEqual(findColloquial(checked).map(function (h) { return h.context; }), []);
  assert.strictEqual(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+|[A-Za-z0-9_-]{25,}/.test(text), false);
});

T.done();
