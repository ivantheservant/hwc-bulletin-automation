#!/usr/bin/env node
/**
 * tests/xmlchars.test.js
 *
 * 獨立審查 A-13：由內容表貼入的控制字元（Word 的手動換行 U+000B 等）不可以原樣寫進
 * `word/document.xml`——XML 1.0 不准用的字元會令 Word 判定檔案損毀。
 *
 * 全部由真正入口 `generateBulletinDocx_()` 叫下去，核對產出的 document.xml 本身。
 *
 * 執行方式：node tests/xmlchars.test.js
 */

'use strict';

const assert = require('assert');
const { makeWordEnv, TEMPLATE_ID } = require('./helpers/wordEnv');
const { buildFakeDocx } = require('./helpers/fakeDrive');
const fx = require('./fixtures/docxXml');

let pass = 0;
let fail = 0;

function test(name, fn) {
  try {
    fn();
    pass++;
    console.log('  ✓ ' + name);
  } catch (err) {
    fail++;
    console.log('  ✗ ' + name);
    console.log('    ' + err.message);
  }
}

const D = '2027-11-07';
const BREAK = '</w:t><w:br/><w:t xml:space="preserve">';

/** XML 1.0 不准用的字元（U+0009、U+000A、U+000D 准用）與不成對的 surrogate。 */
const FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** 數字字元參照指向不准用字元的，列出來。 */
function forbiddenReferences(xml) {
  const out = [];
  const pattern = /&#(x[0-9a-fA-F]+|\d+);/g;
  let m;
  while ((m = pattern.exec(xml)) !== null) {
    const code = m[1].charAt(0) === 'x' ? parseInt(m[1].slice(1), 16) : parseInt(m[1], 10);
    const allowed = code === 9 || code === 10 || code === 13 || (code >= 0x20 && code <= 0xD7FF)
      || (code >= 0xE000 && code <= 0xFFFD) || (code >= 0x10000 && code <= 0x10FFFF);
    if (!allowed) out.push(m[0]);
  }
  return out;
}

function documentXmlOf(blob) {
  const hit = blob.__entries.filter(function (e) { return e.getName() === 'word/document.xml'; });
  assert.strictEqual(hit.length, 1);
  return hit[0].__text;
}

function generate(announcementTexts, sermonTitle) {
  const template = fx.documentXml(
    fx.para(fx.run('{{SERMON_TITLE}}'))
    + fx.para(fx.run('{{#EACHP:ANNOUNCEMENT}}{{ANNOUNCEMENT.TEXT}}'))
  );
  const env = makeWordEnv({
    driveOptions: { files: { [TEMPLATE_ID]: buildFakeDocx(template) } },
    weekRows: [{ SERVICE_DATE: D, QUARTER_ID: '2027T4', WEEK_OF_MONTH: 1, STATUS: 'DRAFT', SERMON_TITLE: sermonTitle || '講題' }],
    announcements: announcementTexts.map(function (text, i) {
      return { SERVICE_DATE: D, SEQ_NO: i + 1, TEXT: text, ACTIVE: true };
    })
  });
  const result = env.sandbox.generateBulletinDocx_(D);
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  return documentXmlOf(result.blob);
}

function assertClean(xml) {
  const bad = xml.match(FORBIDDEN);
  assert.strictEqual(bad, null, bad ? 'document.xml 有不准用的字元 U+' + bad[0].charCodeAt(0).toString(16) : '');
  assert.deepStrictEqual(forbiddenReferences(xml), [], 'document.xml 有指向不准用字元的字元參照');
}

test('X1 家事報告含 U+000B、U+0001、&#11;、「𥚃」：沒有不准用的字元，其他文字不變', function () {
  const xml = generate(['第一行\u000B第二行', '甲\u0001乙', '丙&#11;丁', '愛\u{25683}同行']);
  assertClean(xml);
  assert.ok(xml.indexOf('第一行' + BREAK + '第二行') !== -1, 'U+000B 要當換行，不可以令兩行黏在一起：' + xml);
  assert.ok(xml.indexOf('甲乙') !== -1, 'U+0001 刪走，前後文字不變');
  assert.ok(xml.indexOf('丙' + BREAK + '丁') !== -1, '&#11; 與 U+000B 一樣當換行');
  assert.ok(xml.indexOf('愛\u{25683}同行') !== -1, '成對的 surrogate 不受影響');
});

test('X2 U+000B 與 \\n 的結果相同', function () {
  const withVt = generate(['上\u000B下']);
  const withLf = generate(['上\n下']);
  assert.strictEqual(withVt, withLf);
});

test('X3 其餘不准用的字元和寫法（單值欄位、十六進位參照、落單 surrogate、U+FFFE）', function () {
  const xml = generate(
    ['一\u0000\u0008\u000C\u000E\u001F\uFFFE\uFFFF二', '三&#x0B;四&#x1;五&#0;六&#xD800;七&#1114112;八', '九\uD800十\uDC00完'],
    '講\u0007題'
  );
  assertClean(xml);
  assert.ok(xml.indexOf('一二') !== -1, xml);
  assert.ok(xml.indexOf('三' + BREAK + '四五六七八') !== -1, xml);
  assert.ok(xml.indexOf('九十完') !== -1, xml);
  assert.ok(xml.indexOf('講題') !== -1, xml);
});

test('X4 准用的字元參照與一般文字不受影響', function () {
  const xml = generate(['Tab\t後 A &amp; B <C> &#65; &#x1F600;']);
  assertClean(xml);
  assert.ok(xml.indexOf('Tab\t後 A &amp; B &lt;C&gt; &#65; &#x1F600;') !== -1, xml);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
