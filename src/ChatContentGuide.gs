/**
 * ChatContentGuide.gs
 *
 * AI 助手第二階段：告訴使用者家事報告、代禱事項、團契、奉獻、人數、讀經經文、講題、回應詩歌要去內容表哪一個分頁、哪一行、哪一欄。
 *
 *   這些項目以內容表為準，**不經指令寫入**。連結由 `ContentSheets` 登記的資料取得，只寫入「週報現況」（只共用給填寫介面
 *   「可以修改」的名單）、〔複製現況〕和寄給提交人的回覆；不寫死在程式或 Skill。
 *   分頁和欄位由 `contentSheetTabDefs_()` 推算，內容表的欄位改了，說明會一起改。全部只讀，一格都不會寫入內容表。
 */

'use strict';

/** 只接受 Google 試算表的網址。 */
var CHAT_SHEET_URL_PATTERN_ = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]+/;

/**
 * 用途：第幾欄 → 欄的字母（1＝A、27＝AA）。純函式。
 */
function chatColumnLetter_(n) {
  var out = '';
  for (var x = n; x > 0; x = Math.floor((x - 1) / 26)) out = String.fromCharCode(65 + (x - 1) % 26) + out;
  return out;
}

/**
 * 用途：內容表各分頁怎樣填：哪一欄是甚麼。純函式。
 * Args: （無）
 * Returns:
 *   {string[]} 每張分頁一行。
 */
function chatContentTabLines_() {
  return contentSheetTabDefs_().map(function (def) {
    // 系統維護的欄不用提。
    var cols = def.keys.map(function (key, i) { return ['SOURCE', 'SOURCE_SNAPSHOT'].indexOf(key) !== -1 ? '' : chatColumnLetter_(i + 1) + ' ' + def.headers[i]; }).filter(Boolean);
    var how = def.attendanceDates ? '每個崇拜日期已有一行，崇拜日期是主日減七日'
      : (def.oneRowPerDate ? '每個主日已有一行，直接改那一行' : '一個主日可以有多行；加新的一行，或者修改原有的一行，停用就把「有效」改為 FALSE');
    return '「' + def.tabName + '」分頁=' + how + '；欄：' + cols.join('、');
  });
}

/**
 * 用途：某一季內容表的連結、各分頁編號，以及指定主日在「一個日期一行」的分頁是第幾行。只讀；讀不到不拋錯。
 * Args:
 *   quarterId {string}　sundays {string[]}
 * Returns:
 *   {{url:string, tabs:{tabName:string, gid:string}[], rows:Object<string,string>}} `url` 空字串＝未有內容表；`tabs` 是分頁名稱和編號；
 *     `rows` 是主日 → 「崇拜程序第 7 行；崇拜人數第 6 行（崇拜日期 …）」。
 */
function readChatContentGuide_(quarterId, sundays) {
  var out = { url: '', tabs: [], rows: {} };
  var entry = null;
  try { entry = findContentSheetRow_(quarterId); } catch (err) { return out; }
  var url = entry ? String(entry.FILE_URL || '').trim() : '';
  if (!CHAT_SHEET_URL_PATTERN_.test(url)) return out;
  out.url = url.replace(/[#?].*$/, '');
  try {
    var book = openContentSpreadsheet_(String(entry.FILE_ID || ''));
    if (!book) return out;
    var tabs = [];
    contentSheetTabDefs_().forEach(function (def) {
      var sheet = book.getSheetByName(def.tabName);
      if (!sheet) return;
      tabs.push({ tabName: def.tabName, gid: String(sheet.getSheetId()) });
      if (!def.oneRowPerDate) return;
      var byDate = {};
      readContentTabRowsWithRowNo_(sheet, [def.keys[0]]).forEach(function (r) { byDate[normalizeContentCompareValue_(r[def.keys[0]])] = r.__rowNo; });
      sundays.forEach(function (iso) {
        var wanted = def.attendanceDates ? addDaysToIsoDate_(iso, -7) : iso;
        if (!byDate[wanted]) return;
        out.rows[iso] = (out.rows[iso] ? out.rows[iso] + '；' : '') + def.tabName + '第 ' + byDate[wanted] + ' 行' + (def.attendanceDates ? '（崇拜日期 ' + wanted + '）' : '');
      });
    });
    // 分頁編號只可以是數字：它會繞過略去電話的規則（src/ChatStatusText.gs）。
    out.tabs = tabs.filter(function (t) { return /^\d+$/.test(t.gid); });
  } catch (err) {
    // 行數和分頁編號讀不到：仍然有連結和分頁名稱，使用者可以自己找日期。
  }
  return out;
}

/**
 * 用途：使用者想經指令填寫內容表的項目時，回覆應該去哪裏填。只在畫面和寄給提交人的電郵顯示。只讀。
 * Args:
 *   isoDate {string}
 * Returns:
 *   {string[]}
 */
function chatContentSheetHint_(isoDate) {
  var link = contentSheetLinkForIsoDate_(isoDate);
  return CHAT_SHEET_URL_PATTERN_.test(link.url) ? ['內容表：' + link.url + '（各分頁怎樣填，見「週報現況」）'] : [link.text];
}
