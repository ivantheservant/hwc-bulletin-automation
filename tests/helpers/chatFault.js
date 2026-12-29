#!/usr/bin/env node
/**
 * tests/helpers/chatFault.js
 *
 * AI 助手容錯測試：令假試算表在第 N 次寫入時出錯，模仿 Google 逾時，或者執行到一半被中止。
 */

'use strict';

/**
 * Args:
 *   env {Object} `makeChatEnv()` 的結果；會包住 `getSheetByName()` 回傳的每一張工作表。
 * Returns:
 *   {{writes:number, at:number, forever:boolean, reset:function(number=, boolean=):void, log:string[]}}
 *     `at`＝第幾次寫入出錯（0＝不出錯）；`forever`＝由那一次起全部寫入都失敗（好像執行被中止）；`log`＝每次寫入的工作表名稱。
 */
function installSheetFaults(env) {
  const f = { writes: 0, at: 0, forever: false, log: [] };
  f.reset = function (at, forever) { f.writes = 0; f.at = at || 0; f.forever = forever === true; f.log = []; };
  const book = env.sandbox.SpreadsheetApp.getActiveSpreadsheet();
  const real = book.getSheetByName.bind(book);
  function wrapRange(range, name) {
    ['setValue', 'setValues', 'clearContent'].forEach(function (m) {
      if (typeof range[m] !== 'function') return;
      const fn = range[m];
      range[m] = function () {
        f.writes++;
        f.log.push(name);
        if (f.at > 0 && (f.writes === f.at || (f.forever && f.writes > f.at))) throw new Error('Service Spreadsheets timed out while accessing document.');
        return fn.apply(range, arguments);
      };
    });
    return range;
  }
  const seen = new Set();
  book.getSheetByName = function (name) {
    const sheet = real(name);
    if (sheet && !seen.has(sheet)) {
      seen.add(sheet);
      const getRange = sheet.getRange;
      sheet.getRange = function () { return wrapRange(getRange.apply(sheet, arguments), name); };
    }
    return sheet;
  };
  return f;
}

module.exports = { installSheetFaults };
