/**
 * ChatCommandParse.gs
 *
 * AI 助手第一階段（B 組）：由任意文字抽出「週報指令」，並核對每一批是否完整。**全部是純函式**，不讀試算表。
 *
 * 同工用 Gemini 把要做的事寫成固定格式，連同整個回覆一併貼上，或者放在一個 Google 文件內：
 *
 *   #指令｜B1｜2028-04-16｜操作者=某同工｜他的回覆=確定
 *   1｜填寫欄位｜欄位=序樂｜原本=甲｜內容=乙｜原文=序樂改為乙
 *   #完｜B1｜最後編號 1
 *
 * ⚠️ AI 會漏行、寫錯行數，所以完整性一定由這裏核對；欠行、編號不連續、沒有「#完」⇒ **整批**不執行，
 *    不可以只做讀得到的行。內容是否正確（權限、日期、欄位、現時的值）由 src/ChatCommand.gs 核對。
 */

'use strict';

/** 指令一行可以有的項目。其他名稱一律當作看不懂，不可以猜。 */
var CHAT_FIELDS_ = Object.freeze({
  TARGET: '欄位', WAS: '原本', CONTENT: '內容', SOURCE_TEXT: '原文',
  // 第二階段：加入程序的位置和立坐；寄出的收件人和附件；確認碼。
  POSITION: '位置', POSTURE: '立坐', RECIPIENT: '收件人', ATTACH: '附件', CODE: '確認碼'
});

/** 開放的動作的名稱。**唯一一份**；怎樣核對和執行見 `chatActionSpecs_()`（src/ChatActions.gs）。 */
var CHAT_ACTIONS_ = Object.freeze({
  QUERY_WEEK: '查詢主日',
  QUERY_MISSING: '查詢欠缺',
  QUERY_DIFF: '查詢職事表分歧',
  QUERY_VERSIONS: '查詢版本記錄',
  QUERY_PUBLISH: '查詢發佈狀態',
  PREVIEW: '預覽連結',
  FILL: '填寫欄位',
  DUTY: '更改事奉人員',
  ROSTER: '更新事奉名單',
  ORDER: '排列次序',
  HIDE: '移除項目',
  SHOW: '放回項目',
  ADD: '加入程序',
  IMPORT: '由內容表匯入',
  FILE: '製作檔案',
  MAIL: '電郵給我',
  SEND: '寄出通知',
  PUBLISH: '發佈',
  RESTORE: '還原批次',
  RESTORE_VERSION: '還原版本',
  RESET: '重設這一週',
  SPECIAL_ADD: '建立特別崇拜',
  SPECIAL_SOURCE: '特別崇拜內容來源',
  SPECIAL_CANCEL: '取消特別崇拜'
});

/** 一批最多多少行（免得一次貼上過多內容，超過單次執行的時間）。 */
var CHAT_MAX_ROWS_PER_BATCH_ = 60;

/**
 * 用途：全形英數及符號轉半形、去掉零闊度字元。純函式。
 * Args:
 *   text {*}
 * Returns:
 *   {string}
 */
function chatHalfWidth_(text) {
  return String(text === null || text === undefined ? '' : text)
    .replace(/[\u200b\u200c\u200d\ufeff]/g, '')
    .replace(/[\uff01-\uff5e]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xfee0); })
    .replace(/[\u3000\u00a0]/g, ' ');
}

/** 固定的簡繁對照：同一位置的字互相對應。只用於動作名稱、項目名稱和欄位標籤（見 `chatNameKey_()`）；表以外的字不會轉換。 */
var CHAT_SIMPLIFIED_ = '询职发布状态预览连结写栏员单项内制档电邮给还设这周别来确认码标题范乐经处诵读复诗颂赞称证讲应数献区块礼会体删与语粤华祷统计儿报团财录记执仪导领师传译响摄顾圣长欢车场务总钢弹灯视网络后编号汇';
var CHAT_TRADITIONAL_ = '詢職發佈狀態預覽連結寫欄員單項內製檔電郵給還設這週別來確認碼標題範樂經處誦讀覆詩頌讚稱證講應數獻區塊禮會體刪與語粵華禱統計兒報團財錄記執儀導領師傳譯響攝顧聖長歡車場務總鋼彈燈視網絡後編號匯';

/**
 * 用途：比較名稱用：`chatKey_()` 之後，簡體字按對照表轉為繁體。純函式。
 *   ⚠️ 只可以用來認動作名稱、項目名稱和欄位標籤；「內容=」等文字一律保持原樣，不可以經這裏。
 * Args:
 *   text {*}
 * Returns:
 *   {string}
 */
function chatNameKey_(text) {
  return chatKey_(text).split('').map(function (c) {
    var i = CHAT_SIMPLIFIED_.indexOf(c);
    return i === -1 ? c : CHAT_TRADITIONAL_.charAt(i);
  }).join('');
}

/** 用途：在清單內找相同的名稱（容許簡體），回傳清單內的正式寫法；找不到回空字串。純函式。 */
function findChatName_(list, text) {
  var key = chatNameKey_(text);
  return key ? (list.filter(function (n) { return chatNameKey_(n) === key; })[0] || '') : '';
}

/**
 * 用途：比較用的文字：全形轉半形、去掉全部空白與換行記號、英文轉小寫。純函式。
 * Args:
 *   text {*}
 * Returns:
 *   {string}
 */
function chatKey_(text) {
  return chatHalfWidth_(text).split(CHAT_LINE_BREAK_TOKEN_).join('').replace(/\s+/g, '').toLowerCase();
}

/** 一格內的換行，在指令與「週報現況」內寫成這個記號（指令一行只可以是一行）。 */
var CHAT_LINE_BREAK_TOKEN_ = '〔換行〕';

/**
 * 用途：一行文字去掉行首行尾的空白、引用記號、粗體、程式碼記號，以及「\#」的反斜線。純函式。
 * Args:
 *   line {*}
 * Returns:
 *   {string}
 */
function cleanChatLine_(line) {
  return String(line === null || line === undefined ? '' : line).replace(/[\u200b\u200c\u200d\ufeff]/g, '')
    .replace(/^[\s>*`]+/, '').replace(/[\s*`]+$/, '').replace(/^\\+(?=[#＃])/, '');
}

/**
 * 用途：拆成一行一行。AI 寫入文件時，有時把全部換行合併成一段，所以不可以只靠換行：「#指令」「#完」，以及
 *   「編號｜已知動作」都是一行的開始（要對到動作名稱，才不會把原文內的數字當作新一行）。「#指令」「#完」前面沒有空格亦分得開。純函式。
 * Args:
 *   text {*}
 * Returns:
 *   {string[]}
 */
function splitChatLines_(text) {
  // 每個字容許簡體寫法。
  var names = Object.keys(CHAT_ACTIONS_).map(function (k) {
    return CHAT_ACTIONS_[k].split('').map(function (c) {
      var i = CHAT_TRADITIONAL_.indexOf(c);
      return i === -1 ? c : '[' + c + CHAT_SIMPLIFIED_.charAt(i) + ']';
    }).join('');
  }).join('|');
  var row = new RegExp('(\\s)([0-9０-９]+\\s*[.、)）]?\\s*[｜|]\\s*(?:' + names + ')\\s*(?=[｜|]|\\s|$))', 'g');
  return String(text === null || text === undefined ? '' : text)
    .replace(/[\s\\]*(?=[#＃]\s*(?:指令|完)\s*[｜|]\s*[A-Za-z0-9Ａ-Ｚａ-ｚ０-９])/g, '\n')
    .replace(row, '\n$2')
    .split(/[\r\n\u000b\u2028\u2029]+/);
}

/**
 * 用途：讀一行指令的內容（編號之後的部分）。純函式。
 * Args:
 *   no {number} 編號。　parts {string[]} 以「｜」分開的各段，第一段是動作。
 * Returns:
 *   {{no:number, action:string, fields:Object<string,string>, error:string}} `error` 有字＝這一行不合格。
 */
function parseChatRow_(no, parts) {
  var out = { no: no, action: String(parts[0] || '').replace(/\s+/g, ''), fields: {}, error: '' };
  var known = Object.keys(CHAT_FIELDS_).map(function (k) { return CHAT_FIELDS_[k]; });
  out.action = findChatName_(Object.keys(CHAT_ACTIONS_).map(function (k) { return CHAT_ACTIONS_[k]; }), out.action) || out.action;
  var last = '';
  parts.slice(1).forEach(function (part) {
    if (part.trim() === '') return;
    var m = /^\s*([^=＝]+?)\s*[=＝]([\s\S]*)$/.exec(part);
    var label = m ? (findChatName_(known, m[1]) || m[1].replace(/\s+/g, '')) : '';
    // 「原文」照抄別人的說話，裏面可以有「｜」；其他項目不可以。
    if (last === CHAT_FIELDS_.SOURCE_TEXT && known.indexOf(label) === -1) {
      out.fields[last] += '｜' + part.trim();
      return;
    }
    if (m && known.indexOf(label) !== -1) {
      if (Object.prototype.hasOwnProperty.call(out.fields, label) && chatKey_(out.fields[label]) !== chatKey_(m[2])) {
        out.error = out.error || '「' + label + '」寫了兩次，而內容不同';
      }
      out.fields[label] = m[2].trim();
      last = label;
      return;
    }
    out.error = out.error || '看不懂「' + part.trim().slice(0, 40) + '」這一段';
  });
  return out;
}

/**
 * 用途：核對日期是不是真實存在的 yyyy-MM-dd（容許全形數字；不猜其他寫法）。純函式。
 * Args:
 *   text {*}
 * Returns:
 *   {string} 正確的日期；不正確回空字串。
 */
function parseChatIsoDate_(text) {
  var iso = chatHalfWidth_(text).replace(/\s+/g, '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  var d = new Date(iso + 'T00:00:00Z');
  return (!isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso) ? iso : '';
}

/** 「#指令」一行的項目：AI 照抄提交人看過全部改動之後的回覆。 */
var CHAT_REPLY_KEY_ = '他的回覆';
/** 表示確定的字眼。用戶會用口語回答，所以口語字眼亦要認得。 */
var CHAT_AGREE_RE_ = /交給系統|全部正確|沒問題|可以|確定|確認|正確|同意|照做|照辦|照加|加入|提交|執行|交啦|冇錯|goahead|confirmed|confirm|correct|right|yeah|yes|yep|sure|okay|ok|係|是|對|啱|岩|好|得|👍|✅|👌|🆗/gu;
/** 確定時常見的陪襯字眼，沒有新的改動。順帶叫系統檢查、調整、儲存等動作，不是改動清單。 */
var CHAT_AGREE_FILLER_RE_ = /麻煩|謝謝|多謝|唔該晒|唔該|辛苦|幫我|現在|立即|即刻|馬上|清楚|改動|更改|更新|清單|內容|以上|上面|全部|所有|這樣|這些|就這|咁樣|gemini|thankyou|thanks|please|pls|doit|之後|然後|跟住|跟著|順便|做完|完成後|一併|一齊|一起|同埋|檢查|調整|儲存|生成初稿|生成|初稿|製作|系統|職事表|週報|word|pdf|all|it|is|that|go|[先都晒就照按做辦改咁的嘅了啦喇呀啊吧嚕囉喎架㗎哦嗯你我請去並那嗰也埋同和及讓叫幫個份要他她佢們]/gu;

/**
 * 用途：「#指令」一行主日之後的部分：操作者，以及提交人的回覆（`CHAT_REPLY_KEY_`）。純函式。
 * Args:
 *   parts {string[]} 以「｜」分開的各段。
 * Returns:
 *   {{operator:string, said:string}}
 */
function splitChatHead_(parts) {
  var said = '';
  var rest = parts.filter(function (part) {
    var m = /^\s*([^=＝]+?)\s*[=＝]([\s\S]*)$/.exec(part);
    if (!m || m[1].replace(/\s+/g, '') !== CHAT_REPLY_KEY_) return true;
    said = m[2].trim();
    return false;
  });
  var op = /[=＝]([\s\S]*)$/.exec(rest.join('｜'));
  return { operator: op ? op[1].trim() : '', said: said };
}

/**
 * 用途：這句說話是不是**只**表示確定。取走表示確定的字眼和陪襯字眼之後，不可以還有其他內容。純函式。
 *   「確定」「係，冇問題」「5 項全部正確」是；「司琴改為某人」「確定，另外改序樂」「不對」不是。寧可多問一次，亦不可以把更正當作確定。
 * Args:
 *   text {string} 提交人的原話。
 * Returns:
 *   {boolean}
 */
function isChatAgreement_(text) {
  var t = chatHalfWidth_(text).toLowerCase().replace(/\bb\d+(?:t\d+)?(?:-\d+)*/g, '')
    .replace(/(?:這|第)?\s*(?:\d+|[一二兩三四五六七八九十]+)\s*(?:項|個|行|樣|格)/g, '').replace(/[?？]/g, '嗎')
    .replace(/[^\p{L}\p{N}\p{Extended_Pictographic}]/gu, '')
    .replace(/(?:完全)?(?:沒有|沒|冇|無)(?:甚麼|什麼|乜嘢|乜)?(?:問題|錯誤|錯|其他|補充)(?:了|喇|啦)?|無誤|(?:不用|不需要|唔使|唔駛)(?:再)?(?:改|問)(?:了|喇|啦)?/g, '好');
  if (t === '' || t.length > 40) return false;
  var left = t.replace(CHAT_AGREE_RE_, '');
  if (left === t) return false;
  // 「確定取消」：清單本身是取消；單單「取消」不是確定
  if (/確定|確認/.test(t)) left = left.replace(/取消/g, '');
  return left.replace(CHAT_AGREE_FILLER_RE_, '') === '';
}

/**
 * 用途：由任意文字抽出全部指令批次，並核對每一批是否完整。純函式。
 * Args:
 *   text {*} 貼上的文字，或者文件的內容。
 * Returns:
 *   {{id:string, isoDate:string, operator:string, rows:Object[], error:string, unfinished:boolean}[]}
 *     `error` 有字＝**整批**不可以執行；`unfinished`＝欠「#完」（檔案可能仍在寫入）。
 */
function extractChatBatches_(text) {
  var batches = [];
  var open = null;
  function start(id) {
    var b = { id: id, isoDate: '', operator: '', said: '', rows: [], error: '', unfinished: false };
    batches.push(b);
    return b;
  }
  function closeUnfinished() {
    if (!open) return;
    open.error = open.error || '欠「#完」這一行，可能未複製完整';
    open.unfinished = true;
    open = null;
  }
  function batchId(value) { return chatHalfWidth_(value).replace(/\s+/g, '').toUpperCase(); }

  splitChatLines_(text).forEach(function (raw) {
    var line = cleanChatLine_(raw);
    if (line === '') return;
    var parts = line.split(/[｜|]/);
    var head = parts[0].replace(/\s+/g, '').replace(/^＃/, '#');
    if (head === '#指令') {
      closeUnfinished();
      open = start(batchId(parts[1]));
      open.isoDate = parseChatIsoDate_(parts[2]);
      var rest = splitChatHead_(parts.slice(3));
      open.operator = rest.operator;
      open.said = rest.said;
      if (!/^[A-Z0-9][A-Z0-9-]{0,19}$/.test(open.id)) open.error = '「#指令」這一行沒有批次編號，或者編號不正確（例如 B1）';
      else if (!open.isoDate) {
        open.error = '「#指令」這一行的主日「' + String(parts[2] || '').trim().slice(0, 20) + '」不正確，要寫成 2028-04-16 這種格式';
      }
      return;
    }
    if (head === '#完') {
      var endId = batchId(parts[1]);
      if (!open) { start(endId).error = '欠「#指令」這一行，可能未複製完整'; return; }
      if (!open.error) open.error = checkChatBatchEnd_(open, endId, chatHalfWidth_(parts.slice(2).join(' ')));
      open = null;
      return;
    }
    if (!open) return;                                     // 指令以外的文字不理會。
    var no = /^\s*(\d+)\s*[.、)]?\s*$/.exec(chatHalfWidth_(parts[0]));
    if (!no || parts.length < 2) {
      open.error = open.error || '中間有一行看不懂：「' + line.slice(0, 40) + '」';
      return;
    }
    var row = parseChatRow_(Number(no[1]), parts.slice(1));
    row.raw = line;
    open.rows.push(row);
  });
  closeUnfinished();

  var seen = {};
  batches.forEach(function (b) {
    if (b.error) return;
    var key = [b.isoDate, b.id].join('|');
    if (seen[key]) b.error = '批次編號 ' + key.split('|')[1] + ' 在同一段文字中出現多過一次，只處理第一次';
    seen[key] = true;
  });
  return batches;
}

/**
 * 用途：核對「#完」這一行和前面的行是否吻合（批次編號、最後編號、有沒有欠行或重複）。純函式。
 * Args:
 *   batch {Object} 批次；完整時 `rows` 會按編號排好。
 *   endId {string} 「#完」寫的批次編號。　endText {string} 「最後編號 4」（已轉半形）。
 * Returns:
 *   {string} 不對的地方；空字串＝完整。
 */
function checkChatBatchEnd_(batch, endId, endText) {
  var startId = batch.id;
  if (endId !== startId) {
    return '批次編號前後不同：「#指令」是 ' + startId + '，「#完」是 ' + (endId || '（沒有寫）');
  }
  var m = /最[後后][編编][號号]\D*(\d+)/.exec(endText);
  if (!m) return '「#完」這一行沒有寫最後編號';
  var last = Number(m[1]);
  var count = {};
  var max = last;
  batch.rows.forEach(function (r) { count[r.no] = (count[r.no] || 0) + 1; max = Math.max(max, r.no); });
  var missing = [];
  for (var n = 1; n <= Math.min(max, 500); n++) if (!count[n]) missing.push(n);
  if (missing.length > 0) return '欠第 ' + missing.slice(0, 20).join('、') + ' 行' + (missing.length > 20 ? '（另有 ' + (missing.length - 20) + ' 行）' : '');
  var twice = Object.keys(count).filter(function (k) { return count[k] > 1 || Number(k) === 0; });
  if (twice.length > 0) return '編號 ' + twice.join('、') + ' 重複或不正確';
  if (last !== batch.rows.length) return '最後編號寫 ' + last + '，但實際有 ' + batch.rows.length + ' 行';
  if (last === 0) return '這一批沒有任何指令';
  if (last > CHAT_MAX_ROWS_PER_BATCH_) return '一批最多 ' + CHAT_MAX_ROWS_PER_BATCH_ + ' 行，請分成幾批';
  batch.rows.sort(function (a, b) { return a.no - b.no; });
  return '';
}

/**
 * 用途：內容是否仍未寫完：沒有「#指令」，或者有一批欠「#完」（Gemini 有時先建立空白檔，約 40 秒後才寫入）。純函式。
 * Args:
 *   batches {Object[]} `extractChatBatches_()` 的結果。
 * Returns:
 *   {boolean}
 */
function isChatTextUnfinished_(batches) {
  return batches.length === 0 || batches.some(function (b) { return b.unfinished === true; });
}

/**
 * 用途：一批指令的內容摘要，核對「同一批不可以執行兩次」用。空白、全形半形、項目次序不同仍然當作相同；
 *   操作者與「原文」不計。純函式（FNV-1a 兩個 32 位元，不依賴 `Utilities`）。
 * Args:
 *   batch {Object}
 * Returns:
 *   {string} 16 位十六進位。
 */
function chatBatchHash_(batch) {
  return chatHash_(JSON.stringify([batch.isoDate, batch.rows.map(function (r) {
    function text(k) { return chatHalfWidth_(r.fields[k] === undefined ? '' : r.fields[k]).replace(/\s+/g, ' ').trim(); }
    // 第二階段的項目有寫才計：第一階段記下的內容摘要要保持不變，舊批次仍然認得出。
    var more = [CHAT_FIELDS_.POSITION, CHAT_FIELDS_.POSTURE, CHAT_FIELDS_.RECIPIENT, CHAT_FIELDS_.ATTACH, CHAT_FIELDS_.CODE]
      .filter(function (k) { return text(k) !== ''; }).map(function (k) { return k + '=' + text(k); });
    return [r.no, chatKey_(r.action), r.error].concat([CHAT_FIELDS_.TARGET, CHAT_FIELDS_.WAS, CHAT_FIELDS_.CONTENT].map(text), more);
  })]));
}

/**
 * 用途：由文字計算 16 位摘要。純函式。只用來辨認「內容相同」，不是保密用途。
 * Args:
 *   text {string}
 * Returns:
 *   {string}
 */
function chatHash_(text) {
  function run(seed) {
    var h = seed >>> 0;
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }
  return run(2166136261) + run(3735928559);
}
