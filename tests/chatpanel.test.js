#!/usr/bin/env node
/**
 * tests/chatpanel.test.js
 *
 * AI 助手第一階段 B、D 組：填寫介面〔貼上指令（AI 助手）〕的前端。把 Script.html 的 chat-panel 一段抽出來在假環境上執行。
 *
 * 執行方式：node tests/chatpanel.test.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeRunner } = require('./helpers/chatEnv');

const T = makeRunner();
const test = T.test;

function readUi(name) { return fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', name), 'utf8').replace(/\r\n/g, '\n'); }
const JS = readUi('Script.html');
const HTML = readUi('Index.html');
const REGION = JS.slice(JS.indexOf('// BEGIN chat-panel'), JS.indexOf('// END chat-panel'));

function makeEl(id) {
  const classes = new Set();
  const e = {
    id: id, value: '', disabled: false, children: [], handlers: {}, _text: '', style: {},
    classList: { add: function (c) { classes.add(c); }, remove: function (c) { classes.delete(c); }, contains: function (c) { return classes.has(c); } },
    addEventListener: function (type, fn) { e.handlers[type] = fn; },
    appendChild: function (c) { e.children.push(c); return c; },
    removeChild: function () {}, select: function () {}, setAttribute: function () {}
  };
  Object.defineProperty(e, 'textContent', { get: function () { return e._text; }, set: function (v) { e._text = String(v); } });
  Object.defineProperty(e, 'innerHTML', { get: function () { return ''; }, set: function () { e.children = []; } });
  e.all = function () { return e._text + e.children.map(function (c) { return c.all(); }).join('\n'); };
  return e;
}

function makeUi() {
  const els = {};
  const calls = [];
  const log = { loaded: [], asked: 0, copied: [] };
  const ctx = {
    document: { getElementById: function (id) { return els[id] || (els[id] = makeEl(id)); }, createElement: function () { return makeEl(''); },
      body: makeEl('body'), execCommand: function () { return true; } },
    navigator: { clipboard: { writeText: function (t) { log.copied.push(t); return { then: function (ok) { ok(); } }; } } },
    el: function (tag, cls) { const e = makeEl(''); e.className = cls || ''; return e; },
    state: { isoDate: '2027-11-14' },
    callServer: function (fn, args, onOk, options) { calls.push({ fn: fn, args: args, ok: onOk, options: options }); },
    confirmBeforeReloadingWeek: function (title, action, proceed) { log.asked++; proceed(); },
    loadWeek: function (iso, o) { log.loaded.push([iso, o && o.keepMessage]); },
    refreshWeekSelectorLabels: function () {}
  };
  vm.createContext(ctx);
  vm.runInContext(REGION + '\nwireChatPanel();', ctx);
  const get = function (id) { return ctx.document.getElementById(id); };
  return {
    ctx: ctx, get: get, calls: calls, log: log,
    click: function (id) { get(id).handlers.click(); },
    type: function (t) { get('chatText').value = t; get('chatText').handlers.input(); },
    reply: function (data) { calls[calls.length - 1].ok({ ok: true, data: data }); }
  };
}

const CHECKED = { fingerprint: 'fp1', readyCount: 1, resultText: '核對結果', batches: [{ id: 'B1', sourceId: 'B1', isoDate: '2027-11-14', rows: [{ no: 1, status: '可以執行', action: '填寫欄位', reply: '序樂', lines: [] }] }] };

test('F-0 結果內的 Google 連結可以按；其他網址只當作文字；確認碼寫明怎樣再提交', function () {
  const ui = makeUi();
  ui.type('#指令');
  ui.click('chatCheckBtn');
  ui.reply({ fingerprint: '', readyCount: 0, resultText: '', batches: [{ id: 'B1', isoDate: '2027-11-14', rows: [{ no: 1, status: '查詢結果', action: '預覽連結', reply: '結果見下面', confirmCode: '1234',
    lines: ['草稿預覽：https://script.google.com/a/x/exec?view=preview&date=2027-11-14', '內容表：https://docs.google.com/spreadsheets/d/FAKE/edit（各分頁）', 'https://example.com/bad'] }] }] });
  const links = [];
  (function walk(e) { if (e.href) links.push([e.href, e.textContent]); e.children.forEach(walk); })(ui.get('chatResult'));
  assert.deepStrictEqual(links, [['https://script.google.com/a/x/exec?view=preview&date=2027-11-14', '開啟預覽'], ['https://docs.google.com/spreadsheets/d/FAKE/edit', '開啟內容表']]);
  assert.ok(/「確認碼=」/.test(ui.get('chatResult').all()));
});

test('F-1 用到的每一個元素都在 Index.html；按鈕齊備；內容不經 innerHTML 填入', function () {
  const ids = new Set((REGION.match(/'chat[A-Z][A-Za-z]+'/g) || []).map(function (s) { return s.slice(1, -1); }));
  assert.ok(ids.size >= 10);
  ids.forEach(function (id) { assert.ok(HTML.indexOf('id="' + id + '"') !== -1, id); });
  ['複製現況', '核對', '執行', '最近的批次', '複製結果'].forEach(function (t) { assert.ok(HTML.indexOf('>' + t + '</button>') !== -1, t); });
  (REGION.match(/innerHTML\s*=\s*[^;]+/g) || []).forEach(function (s) { assert.ok(/innerHTML\s*=\s*''/.test(s), s); });
  assert.ok(/wireChatPanel\(\);/.test(JS.slice(JS.indexOf('  function init() {'))), 'init() 要接上面板');
});

test('F-2 未核對不可以執行；核對之後可以；文字一改就要重新核對', function () {
  const ui = makeUi();
  assert.strictEqual(ui.get('chatRunBtn').disabled, true);
  ui.type('#指令');
  assert.strictEqual(ui.get('chatRunBtn').disabled, true);
  ui.click('chatCheckBtn');
  assert.strictEqual(ui.calls[0].fn, 'apiCheckChatCommand');
  assert.strictEqual(ui.get('chatCheckBtn').disabled, true, '處理中不可以再按');
  ui.reply(CHECKED);
  assert.strictEqual(ui.get('chatRunBtn').disabled, false);
  assert.strictEqual(ui.get('chatRunBtn').textContent, '執行 1 項');
  ui.type('#指令改了');
  assert.strictEqual(ui.get('chatRunBtn').disabled, true);
});

test('F-3 執行：帶核對時的指紋；先問未儲存的改動；完成後重新載入這一週；同一次核對不可以執行兩次', function () {
  const ui = makeUi();
  ui.type('#指令');
  ui.click('chatCheckBtn');
  ui.reply(CHECKED);
  ui.click('chatRunBtn');
  assert.strictEqual(ui.log.asked, 1);
  assert.strictEqual(ui.calls[1].fn, 'apiRunChatCommand');
  assert.deepStrictEqual(Array.from(ui.calls[1].args), ['#指令', 'fp1']);
  ui.reply({ message: '批次 B1：等候確認', notes: ['結果電郵沒有寄出'], resultText: '結果', batches: [{ id: 'B1', isoDate: '2027-11-14', status: '等候確認', rows: [{ no: 1, status: '等候確認', action: '更新事奉名單', reply: '', lines: ['主席：假甲 → 假乙'], confirmCode: '1234' }] }] });
  assert.deepStrictEqual(ui.log.loaded, [['2027-11-14', true]]);
  assert.strictEqual(ui.calls[2].fn, 'apiRefreshChatStatusDoc', '執行之後在背景更新「週報現況」');
  assert.strictEqual(ui.calls[2].options.busy, 'none');
  assert.strictEqual(ui.get('chatRunBtn').disabled, true);
  assert.ok(/確認碼 1234/.test(ui.get('chatResult').all()));
  assert.ok(/結果電郵沒有寄出/.test(ui.get('chatNotice').textContent));
  ui.click('chatCopyResultBtn');
  assert.deepStrictEqual(ui.log.copied, ['結果']);
});

test('F-4 伺服器拒絕：在面板顯示原因，舊的核對結果作廢；處理中不可以關閉', function () {
  const ui = makeUi();
  ui.type('#指令');
  ui.click('chatCheckBtn');
  ui.reply(CHECKED);
  ui.click('chatPanelBtn');
  ui.click('chatRunBtn');
  ui.click('chatCloseBtn');
  assert.strictEqual(ui.get('chatDialogBackdrop').classList.contains('hidden'), false);
  ui.calls[1].ok({ ok: false, error: { code: 'CHAT_PLAN_CHANGED', message: '核對之後有改動' } });
  assert.strictEqual(ui.get('chatNotice').textContent, '核對之後有改動');
  assert.strictEqual(ui.get('chatRunBtn').disabled, true);
  ui.click('chatCloseBtn');
  assert.strictEqual(ui.get('chatDialogBackdrop').classList.contains('hidden'), true);
});

test('F-7 執行期間網絡中斷：寫明可能已經執行、先看〔最近的批次〕；要重新核對才可以再執行；讀取失敗就不用', function () {
  const ui = makeUi();
  ui.type('#指令');
  ui.click('chatCheckBtn');
  ui.reply(CHECKED);
  ui.click('chatRunBtn');
  assert.strictEqual(ui.calls[1].fn, 'apiRunChatCommand');
  ui.calls[1].options.onError('沒有收到伺服器的回應');
  assert.ok(/沒有收到伺服器的回應\n指令可能已經執行。請先按〔最近的批次〕查看/.test(ui.get('chatNotice').textContent), ui.get('chatNotice').textContent);
  assert.strictEqual(ui.get('chatRunBtn').disabled, true);
  assert.strictEqual(ui.get('chatRecentBtn').disabled, false);
  ui.click('chatCheckBtn');
  ui.reply(CHECKED);
  assert.strictEqual(ui.get('chatRunBtn').disabled, false);
  ui.click('chatRecentBtn');
  ui.calls[ui.calls.length - 1].options.onError('讀取失敗');
  assert.strictEqual(ui.get('chatNotice').textContent, '讀取失敗');
  assert.strictEqual(ui.get('chatRunBtn').disabled, false, '讀取失敗不影響已經核對的指令');
});

test('F-8 每一個介面檔案的程式，整份都通過語法核對（其他測試只抽取片段，看不到整份的語法錯誤）', function () {
  const dir = path.join(__dirname, '..', 'src', 'ui');
  let count = 0;
  fs.readdirSync(dir).filter(function (f) { return /\.html$/.test(f); }).forEach(function (f) {
    const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
    const text = readUi(f);
    let m;
    while ((m = re.exec(text))) {
      assert.doesNotThrow(function () { new vm.Script(m[1].replace(/<\?[\s\S]*?\?>/g, 'null'), { filename: f }); }, f);
      count++;
    }
  });
  assert.ok(count >= 1);
});

test('F-5 複製現況、最近的批次', function () {
  const ui = makeUi();
  ui.click('chatCopyStatusBtn');
  ui.reply({ text: '週報現況…' });
  assert.deepStrictEqual(ui.log.copied, ['週報現況…']);
  ui.click('chatRecentBtn');
  assert.strictEqual(ui.calls[1].fn, 'apiListChatBatches');
  ui.reply({ batches: [] });
  assert.ok(/未有任何批次/.test(ui.get('chatResult').all()));
});

test('F-6 自動收件：開啟、關閉、現在檢查一次，做完重新讀取狀態；設定和定時檢查不一致、讀不到文件都要提醒', function () {
  const ui = makeUi();
  ui.click('chatInboxOpenBtn');
  assert.strictEqual(ui.calls[0].fn, 'apiSetChatInboxEnabled');
  assert.strictEqual(ui.calls[0].args[0], true);
  ui.reply({ message: '已開啟' });
  assert.strictEqual(ui.calls[1].fn, 'apiGetChatInboxPanel');
  ui.reply({ enabled: true, installed: false, minutes: 5, lastCheck: '2027-11-10 10:00:00', lastText: '沒有新的指令', readError: '沒有權限', folderUrl: '' });
  const info = ui.get('chatInboxInfo').textContent;
  assert.ok(/每 5 分鐘/.test(info) && /2027-11-10 10:00:00/.test(info) && /沒有定時檢查/.test(info) && /讀不到 Google 文件/.test(info), info);
  assert.strictEqual(ui.get('chatNotice').textContent, '已開啟');
  ui.click('chatInboxCloseBtn');
  assert.strictEqual(ui.calls[2].args[0], false);
  ui.reply({ message: '已關閉' });
  ui.reply({ enabled: false, installed: false, lastCheck: '' });
  ui.click('chatInboxNowBtn');
  assert.strictEqual(ui.calls[4].fn, 'apiCheckChatInboxNow');
});

T.done();
