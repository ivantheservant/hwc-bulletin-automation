/**
 * ChatActions.gs
 *
 * AI 助手第二階段：全部動作的登記表，以及第二階段新加動作的核對和執行。
 *
 *   每個動作一項（`chatActionSpecs_()`）：會不會更改週報、要不要確認碼、是不是要自己一批、可以用哪些項目、
 *   怎樣核對（`plan`，只讀）、怎樣執行（`run`）。核對、執行、說明和測試都由這份表取，不另抄一份。
 *
 *   ・更改週報一律經現有函式：儲存（`saveWeekFromWebApp_()`）、以職事表覆寫、由內容表匯入、還原版本、重設、
 *     特別崇拜、發佈和寄出（`runPublishFlow_()`）。這裏不直接寫任何週報工作表。
 *   ・寄給其他人、發佈，以及一次過改變整個主日的動作：第一次只回覆影響、收件人和確認碼，不會執行。
 *   ・家事報告等四張清單的**內容**仍然只在內容表改；這裏只可以改這一週的次序，或者在這一週移除。
 */

'use strict';

/**
 * 用途：全部動作的登記表。寫成函式：各個 `plan`／`run` 在別的檔案，叫的時候才取（不受載入次序影響）。
 * Args: （無）
 * Returns:
 *   {Object<string,Object>} 動作名稱 → `{query, edits, save, confirm, alone, noWeek, askFirst, fields:string[], plan, run}`。
 *     `edits`＝已發佈或已封存的主日不可以做；`save`＝同一批的一併經一次儲存寫入；`alone`＝不可以和其他更改放在同一批；
 *     `askFirst`＝AI 要先列出全部改動，得到提交人確定才可以交來（見 `chatAskFirstProblem_()`；`confirm` 的動作另有確認碼）；
 *     `noWeek`＝那一日未有週報亦可以做；`fields`＝除了欄位、原本、內容、原文之外還可以寫的項目。
 */
function chatActionSpecs_() {
  var A = CHAT_ACTIONS_;
  var F = CHAT_FIELDS_;
  var out = {};
  [A.QUERY_WEEK, A.QUERY_MISSING, A.QUERY_DIFF, A.QUERY_VERSIONS, A.QUERY_PUBLISH, A.PREVIEW].forEach(function (name) {
    out[name] = { query: true };
  });
  out[A.FILL] = { askFirst: true, edits: true, save: true, plan: planChatFill_ };
  out[A.DUTY] = { askFirst: true, edits: true, save: true, plan: planChatDuty_ };
  out[A.ORDER] = { askFirst: true, edits: true, save: true, plan: planChatArrange_ };
  out[A.HIDE] = { askFirst: true, edits: true, save: true, plan: planChatArrange_ };
  out[A.SHOW] = { askFirst: true, edits: true, save: true, plan: planChatArrange_ };
  out[A.ADD] = { askFirst: true, edits: true, save: true, fields: [F.POSITION, F.POSTURE], plan: planChatArrange_ };
  out[A.RESTORE] = { edits: true, alone: true, plan: planChatRestore_, run: runChatRestore_ };
  out[A.ROSTER] = { edits: true, confirm: true, plan: planChatRoster_, run: runChatRoster_ };
  out[A.IMPORT] = { edits: true, plan: planChatImport_, run: runChatImport_ };
  out[A.RESTORE_VERSION] = { edits: true, confirm: true, alone: true, plan: planChatRestoreVersion_, run: runChatRestoreVersion_ };
  out[A.RESET] = { edits: true, confirm: true, alone: true, plan: planChatReset_, run: runChatReset_ };
  out[A.SPECIAL_ADD] = { askFirst: true, alone: true, noWeek: true, plan: planChatSpecialAdd_, run: runChatSpecialAdd_ };
  out[A.SPECIAL_SOURCE] = { askFirst: true, edits: true, alone: true, plan: planChatSpecialSource_, run: runChatSpecialSource_ };
  out[A.SPECIAL_CANCEL] = { edits: true, confirm: true, alone: true, plan: planChatSpecialCancel_, run: runChatSpecialCancel_ };
  out[A.FILE] = { plan: planChatFiles_, run: runChatFiles_ };
  out[A.MAIL] = { plan: planChatFiles_, run: runChatFiles_ };
  out[A.PUBLISH] = { confirm: true, alone: true, fields: [F.RECIPIENT, F.ATTACH], plan: planChatDeliver_, run: runChatDeliver_ };
  out[A.SEND] = { confirm: true, alone: true, fields: [F.RECIPIENT, F.ATTACH], plan: planChatDeliver_, run: runChatDeliver_ };
  return out;
}

/**
 * 用途：這一批由 AI 直接交來（沒有人在填寫介面看過），而系統看不到提交人確定過 ⇒ 不可以執行的原因。純函式。
 *   AI 在同一個對話談了幾句之後會忘記先問，所以一定由系統擋住，不可以只靠它記得。
 * Args:
 *   batch {Object} `extractChatBatches_()` 的一批。
 * Returns:
 *   {string} 空字串＝可以執行。
 */
function chatAskFirstProblem_(batch) {
  var specs = chatActionSpecs_();
  var count = batch.rows.filter(function (r) { return specs[r.action] && specs[r.action].askFirst; }).length;
  if (batch.error || !count || isChatAgreement_(batch.said)) return '';
  return (batch.said ? '你的回覆「' + String(batch.said).replace(/\s+/g, ' ').slice(0, 30) + '」不是表示確定，所以這 ' + count + ' 項改動沒有執行。'
    : '系統看不到你確定過這 ' + count + ' 項改動，所以沒有執行。')
    + '請回到 Gemini，請它把全部改動列出來給你看；沒有問題就回覆「確定」，不對就直接告訴它要改甚麼';
}

/** 系統轉換的 PDF：真實環境試過有符號變成方格、文字重疊和換行錯誤。 */
var CHAT_PDF_NOTICE_ = '⚠ PDF 由系統轉換，版面可能有錯，只供閱讀，列印請用 Word。';
/** 測試模式下，會寄出電郵的動作在〔核對〕時預先說明。 */
var CHAT_DRY_RUN_NOTICE_ = '⚠ 現時是測試模式，電郵只會記錄，不會真的寄出';

/** 用途：一行標為不合格。純函式（只改 `row`）。 */
function badChatRow_(row, reply) {
  row.status = CHAT_STATUS_.BAD;
  row.reply = reply;
}

/**
 * 用途：這一批用的資料模型（同一批只組一次）。只讀。
 * Args:
 *   plan {Object}
 * Returns:
 *   {Object} `buildBulletinModel_()`。
 */
function chatPlanModel_(plan) {
  if (!plan.model) {
    plan.model = withRosterCacheMode_(ROSTER_CACHE_MODES_.USE, function () { return buildBulletinModel_(plan.isoDate); });
  }
  return plan.model;
}

// =====================================================================
// 事奉人員
// =====================================================================

/**
 * 用途：這個主日可以更改的事奉格，每格一個不重複的名稱。一個崗位有幾個位置就加號碼（例如「司事1」「司事2」）；
 *   只在第 3 頁「下週事奉」出現的崗位，要在上一個主日改，名稱前加「下週」。純函式。
 * Args:
 *   model {Object} `buildBulletinModel_()`。
 * Returns:
 *   {{slotName:string, postId:string, slotIndex:number, now:string, roster:string, hasOverride:boolean, next:boolean}[]}
 */
function chatDutySlots_(model) {
  var out = [];
  var onPage1 = {};
  function add(rows, next) {
    (rows || []).forEach(function (r) {
      var slots = (r.slots || []).filter(function (s) { return !next || !onPage1[s.postId]; });
      slots.forEach(function (s, i) {
        if (!next) onPage1[s.postId] = true;
        out.push({ slotName: (next ? '下週' : '') + r.label + (slots.length > 1 ? String(i + 1) : ''), postId: s.postId, slotIndex: s.slotIndex,
          now: String(s.bulletinName || '').trim(), roster: String(s.rosterName || '').trim(), hasOverride: s.hasOverride === true, next: next });
      });
    });
  }
  add(model.dutyBoxPage1, false);
  add(model.nextWeekDuty, true);
  return out;
}

/**
 * 用途：核對「更改事奉人員」：只改週報，不改職事表。
 * Args:
 *   plan {Object}　row {Object}
 * Returns:
 *   {void} 合格時 `row.change`＝`{duty:true, isoDate, next, slotName, postId, slotIndex, before, after, edit}`；
 *     `before`／`after` 是介面覆寫的名字，空字串＝跟隨職事表。
 */
function planChatDuty_(plan, row) {
  var name = row.fields[CHAT_FIELDS_.TARGET];
  if (!name) { badChatRow_(row, '沒有寫「欄位=」（崗位名稱）'); return; }
  var slots = chatDutySlots_(chatPlanModel_(plan));
  var slot = slots.filter(function (s) { return chatNameKey_(s.slotName) === chatNameKey_(name); })[0];
  if (!slot) {
    badChatRow_(row, '這個主日沒有「' + name + '」這一格；可以更改：' + slots.map(function (s) { return s.slotName; }).join('、'));
    return;
  }
  var content = String(row.fields[CHAT_FIELDS_.CONTENT] || '').trim();
  if (!content) { badChatRow_(row, '沒有寫「內容=」（新的名字）'); return; }
  if (CHAT_BLANK_WORDS_.indexOf(content) !== -1) {
    badChatRow_(row, '事奉人員不可以清空；要改回職事表的名字，請寫「內容=跟隨職事表」');
    return;
  }
  var follow = /^(跟隨|改回)?職事表$/.test(content);
  if (!follow && /^(跟[隨随]|改回)?[職职]事表$/.test(content)) { badChatRow_(row, '要改回職事表的名字，請用繁體寫「內容=跟隨職事表」'); return; }
  if (follow ? !slot.hasOverride : content === slot.now) {
    row.status = CHAT_STATUS_.SAME;
    row.reply = slot.slotName + '現時已經是「' + (slot.now || '（未排定）') + '」' + (follow ? '，跟隨職事表' : '');
    return;
  }
  var was = row.fields[CHAT_FIELDS_.WAS];
  if (slot.now && was === undefined) { badChatRow_(row, '更改現有的名字一定要寫「原本=」。現時是「' + slot.now + '」'); return; }
  if (was !== undefined && chatKey_(CHAT_BLANK_WORDS_.indexOf(was) !== -1 ? '' : was) !== chatKey_(slot.now)) {
    badChatRow_(row, '「原本=」和現時的名字不同，沒有執行。現時是「' + (slot.now || '（未排定）') + '」');
    return;
  }
  var isoDate = plan.isoDate;
  if (slot.next) {
    isoDate = String(chatPlanModel_(plan).nextIsoDate || '');
    var nextWeek = readChatWeek_(isoDate);
    if (nextWeek.problem || nextWeek.writeBlock) { badChatRow_(row, '「' + slot.slotName + '」屬於下一個主日：' + (nextWeek.problem || nextWeek.writeBlock)); return; }
  }
  var after = follow || content === slot.roster ? '' : content;
  row.status = CHAT_STATUS_.READY;
  row.reply = slot.slotName + '：「' + (slot.now || '（未排定）') + '」→「' + (follow ? (slot.roster || '（未排定）') + '（跟隨職事表）' : content) + '」；職事表不會更改';
  if (!follow && !isKnownChatPerson_(content)) row.reply += '。⚠ 人員名單沒有「' + content + '」，請核對名字';
  var edit = { postId: slot.postId, slotIndex: slot.slotIndex, name: follow ? slot.roster : content, baseName: slot.now };
  if (follow) edit.followRoster = true;
  row.change = { duty: true, isoDate: isoDate, next: slot.next, slotName: slot.slotName, postId: slot.postId, slotIndex: slot.slotIndex,
    before: slot.hasOverride ? slot.now : '', after: after, edit: edit };
}

/**
 * 用途：人員名單（`PersonDisplay`）有沒有這個名字。只用來提醒，不阻止。名單空白或讀不到就不提醒。
 * Args:
 *   text {string}
 * Returns:
 *   {boolean}
 */
function isKnownChatPerson_(text) {
  try {
    var names = readSheet_(SHEETS.PERSON_DISPLAY).map(function (r) { return chatKey_(r.NAME_TC); }).filter(Boolean);
    return names.length === 0 || names.indexOf(chatKey_(text)) !== -1;
  } catch (err) {
    return true;
  }
}

/**
 * 用途：某一格現時生效的覆寫名字；沒有覆寫回空字串。
 * Args:
 *   isoDate {string}　postId {string}　slotIndex {number}
 * Returns:
 *   {string}
 */
function chatActiveOverride_(isoDate, postId, slotIndex) {
  var hit = readDutyOverrideRows_(isoDate).filter(function (o) {
    return o.ACTIVE === true && dutyOverrideKey_(o.POST_ID, o.SLOT_INDEX) === dutyOverrideKey_(postId, slotIndex);
  })[0];
  return hit ? String(hit.OVERRIDE_NAME || '').trim() : '';
}

// =====================================================================
// 次序、移除、放回、加入程序
// =====================================================================

/**
 * 用途：「欄位=」寫的名稱 → 哪一張表。純函式。
 * Args:
 *   text {string}
 * Returns:
 *   {string} `PROGRAM`、`announcements`、`prayers`、`fellowships`；認不出回空字串。
 */
function chatArrangeType_(text) {
  var key = chatNameKey_(text);
  if (['程序表', '程序', '崇拜程序'].indexOf(key) !== -1) return 'PROGRAM';
  if (['家事報告', '報告事項'].indexOf(key) !== -1) return 'announcements';
  if (['代禱事項', '代禱'].indexOf(key) !== -1) return 'prayers';
  if (['團契聚會', '團契', '本週團契聚會'].indexOf(key) !== -1) return 'fellowships';
  return '';
}

/**
 * 用途：這一週三張清單按現時安排排好的項目，與填寫介面同一個次序（包括這一週已移除的）。只讀。
 *   與 `loadWeekForWebApp_()` 用同一組函式：來源主日、安排的來源、`arrangeListItems_()`。
 * Args:
 *   isoDate {string}　weekRow {Object}
 * Returns:
 *   {{base:Object, items:Object<string,Object[]>}} `base` 是現時的安排（`parseListArrangement_().lists`）；
 *     `items` 每項 `{id, label, hidden, sourceIndex}`。
 */
function chatArrangedLists_(isoDate, weekRow) {
  var listIso = listSourceIsoForWeek_(weekRow, isoDate);
  var sourceIso = contentSourceIsoForWeek_(weekRow, isoDate);
  var raw = weekRow.LIST_ARRANGEMENT;
  if (isSpecialServiceRow_(weekRow) && listIso === sourceIso) {
    raw = applySpecialServiceSourceWeek_(weekRow, findBulletinWeekRow_(readSheet_(SHEETS.BULLETIN_WEEKS), sourceIso) || {}).LIST_ARRANGEMENT;
  }
  var base = parseListArrangement_(raw).lists;
  var defs = webAppListDefs_();
  var items = {};
  arrangeableListTypes_().forEach(function (type) {
    var rows = pickWebAppListItems_(readSheet_(defs[type].sheetName), listIso, defs[type].fieldKeys);
    items[type] = arrangeListItems_(type, rows, base[type]).map(function (a) {
      return { id: a.key, hidden: a.hidden === true, sourceIndex: a.sourceIndex,
        label: defs[type].fieldKeys.map(function (k) { return chatValueText_(a.item[k]); }).filter(Boolean).join(' ') };
    });
  });
  return { base: base, items: items };
}

/**
 * 用途：一張表現時的項目和「次序碼」。次序碼由項目和次序算出：指令寫的次序碼和現時不同，即是之後有改動，不可以執行。純函式。
 * Args:
 *   type {string}　model {Object}　lists {Object} `chatArrangedLists_()`。
 * Returns:
 *   {{type:string, title:string, items:Object[], code:string}}
 */
function chatArrangeView_(type, model, lists) {
  var titles = { PROGRAM: '程序表', announcements: '家事報告', prayers: '代禱事項', fellowships: '團契聚會' };
  var items = type === 'PROGRAM' ? (model.programDisplay || []).map(function (r) {
    return { id: programDisplayRowId_(r), label: String(r.itemName || ''), hidden: r.removed === true, added: r.added === true, addedId: r.addedId || '' };
  }) : lists.items[type];
  return { type: type, title: titles[type], items: items,
    code: 'S' + chatHash_(JSON.stringify([type, items.map(function (i) { return [i.id, i.hidden]; })])).slice(0, 4).toUpperCase() };
}

/** 用途：核對時取一張表（同一批只算一次）。 */
function chatPlanView_(plan, type) {
  plan.views = plan.views || {};
  if (!plan.lists) plan.lists = chatArrangedLists_(plan.isoDate, plan.week.row);
  if (!plan.views[type]) plan.views[type] = chatArrangeView_(type, type === 'PROGRAM' ? chatPlanModel_(plan) : null, plan.lists);
  return plan.views[type];
}

/**
 * 用途：「3、1、2」→ 數字；有任何一項不是數字就回 `null`。純函式。
 */
function parseChatNumbers_(text) {
  var parts = chatHalfWidth_(text).split(/[、,;\s]+/).filter(Boolean);
  if (parts.length === 0 || parts.some(function (p) { return !/^\d{1,3}$/.test(p); })) return null;
  return parts.map(Number);
}

/**
 * 用途：核對「排列次序」「移除項目」「放回項目」「加入程序」。編號一律是現時的編號（這一批之前），所以幾行可以一起寫。
 * Args:
 *   plan {Object}　row {Object}
 * Returns:
 *   {void} 合格時 `row.op`；真正的值由 `finishChatArrange_()` 合併同一批的各行算出。
 */
function planChatArrange_(plan, row) {
  var A = CHAT_ACTIONS_;
  var F = CHAT_FIELDS_;
  var add = row.action === A.ADD;
  var type = add ? 'PROGRAM' : chatArrangeType_(row.fields[F.TARGET] || '');
  if (!type) { badChatRow_(row, '「欄位=」只可以是：程序表、家事報告、代禱事項、團契聚會'); return; }
  var view = chatPlanView_(plan, type);
  var count = view.items.length;
  if (!add && count === 0) { badChatRow_(row, view.title + '現時沒有項目'); return; }
  if (chatKey_(row.fields[F.WAS] || '') !== chatKey_(view.code)) {
    badChatRow_(row, (row.fields[F.WAS] ? '「原本=」的次序碼和現時不同，即是之後有改動' : '要寫「原本=」和次序碼') + '，沒有執行。現時的次序碼是 ' + view.code);
    row.lines = chatArrangeItemLines_(view.items);
    return;
  }
  var content = String(row.fields[F.CONTENT] || '').trim();
  if (add) { planChatAddProgram_(plan, row, view, content); return; }

  var move = /^(\d{1,3})\s*(?:→|->|=>|移到|移至)\s*(\d{1,3})$/.exec(chatHalfWidth_(content));
  if (row.action === A.ORDER && move) {
    var from = Number(move[1]);
    var to = Number(move[2]);
    if (from < 1 || from > count || to < 1 || to > count) { badChatRow_(row, '編號要在 1 至 ' + count + ' 之內'); return; }
    row.op = { type: type, kind: 'MOVE', from: from, to: to };
    row.reply = view.title + '：把第 ' + from + ' 項移到第 ' + to + ' 位';
    row.status = CHAT_STATUS_.READY;
    return;
  }
  var numbers = parseChatNumbers_(content);
  if (!numbers) { badChatRow_(row, '「內容=」要寫編號，例如 ' + (row.action === A.ORDER ? '「3、1、2」或「5→2」' : '「2、5」')); return; }
  if (numbers.some(function (n) { return n < 1 || n > count; })) { badChatRow_(row, '編號要在 1 至 ' + count + ' 之內'); return; }
  if (numbers.some(function (n, i) { return numbers.indexOf(n) !== i; })) { badChatRow_(row, '編號重複'); return; }
  if (row.action === A.ORDER) {
    var left = view.items.map(function (item, i) { return { no: i + 1, hidden: item.hidden }; })
      .filter(function (x) { return !x.hidden && numbers.indexOf(x.no) === -1; });
    if (left.length) {
      badChatRow_(row, '次序要寫齊全部項目，欠第 ' + left.map(function (x) { return x.no; }).join('、') + ' 項；只移動一項可以寫「5→2」');
      return;
    }
    row.op = { type: type, kind: 'ORDER', numbers: numbers };
    row.reply = view.title + '：次序改為 ' + numbers.join('、');
  } else {
    var hide = row.action === A.HIDE;
    var wrong = numbers.filter(function (n) { return view.items[n - 1].hidden === hide; });
    if (wrong.length) { badChatRow_(row, '第 ' + wrong.join('、') + ' 項' + (hide ? '這一週已經移除' : '現時沒有移除，不用放回')); return; }
    row.op = { type: type, kind: hide ? 'HIDE' : 'SHOW', numbers: numbers };
    row.reply = view.title + '：這一週' + (hide ? '移除' : '放回') + '第 ' + numbers.join('、') + ' 項'
      + (hide && type !== 'PROGRAM' ? '；內容表不會更改，其他主日不受影響' : '');
  }
  row.lines = numbers.map(function (n) { return n + ' ' + clipChatText_(view.items[n - 1].label, 40); });
  row.status = CHAT_STATUS_.READY;
}

/** 用途：核對「加入程序」一行。見 `planChatArrange_()`。 */
function planChatAddProgram_(plan, row, view, content) {
  var F = CHAT_FIELDS_;
  var itemName = String(row.fields[F.TARGET] || '').trim();
  if (!itemName) { badChatRow_(row, '沒有寫「欄位=」（新項目的名稱，例如「特別分享」）'); return; }
  if (itemName.length > 40 || content.length > 300) { badChatRow_(row, '項目名稱最多 40 字，內容最多 300 字'); return; }
  var where = chatHalfWidth_(row.fields[F.POSITION] || '最後').replace(/\s+/g, '');
  var after = view.items.length;
  if (/^(最前|開頭|0)$/.test(where)) after = 0;
  else if (!/^(最後|最尾)$/.test(where)) {
    var m = /^第?(\d{1,3})項?(?:之後|後面)?$/.exec(where);
    if (!m || Number(m[1]) < 1 || Number(m[1]) > view.items.length) {
      badChatRow_(row, '「位置=」要寫現時的編號（放在那一項之後）、「最前」或「最後」');
      return;
    }
    after = Number(m[1]);
  }
  var postureText = String(row.fields[F.POSTURE] || '坐');
  var posture = /立|站/.test(postureText) ? POSTURE.STAND : (/坐/.test(postureText) ? POSTURE.SIT : POSTURE.NONE);
  // 識別碼要固定：核對和執行各算一次，兩次要一樣。
  row.op = { type: 'PROGRAM', kind: 'ADD', after: after,
    added: { id: 'c' + chatHash_([plan.isoDate, plan.logId, plan.hash, row.no].join('|')).slice(0, 10), itemName: itemName, content: content, posture: posture } };
  row.status = CHAT_STATUS_.READY;
  row.reply = '程序表：在' + (after === 0 ? '最前' : (after === view.items.length ? '最後' : '第 ' + after + ' 項「' + view.items[after - 1].label + '」之後'))
    + '加入「' + itemName + '」' + (content ? '（' + content + '）' : '') + (posture ? '，' + posture : '');
}

/** 用途：太長就截短。純函式。 */
function clipChatText_(text, max) {
  var t = chatValueText_(text);
  return t.length > max ? t.slice(0, max) + '…' : t;
}

/** 用途：逐項列出一張表：「1 序樂」「2（已移除）拍照」。純函式。 */
function chatArrangeItemLines_(items) {
  return items.map(function (item, i) { return (i + 1) + (item.hidden ? '（這一週已移除）' : ' ') + clipChatText_(item.label, 40); });
}

/**
 * 用途：把同一張表的幾項改動套上去。純函式。次序固定：移除和放回 → 次序 → 加入；編號一律指改動之前的編號。
 * Args:
 *   items {Object[]} `chatArrangeView_().items`。　ops {Object[]}
 * Returns:
 *   {{items:Object[], ordered:boolean}} `ordered`＝要記下整張次序。
 */
function applyChatArrangeOps_(items, ops) {
  var list = items.map(function (item, i) { return Object.assign({}, item, { no: i + 1 }); });
  var ordered = false;
  function byNo(n) { return list.filter(function (x) { return x.no === n; })[0]; }
  ops.forEach(function (op) {
    if (op.kind === 'HIDE' || op.kind === 'SHOW') op.numbers.forEach(function (n) { byNo(n).hidden = op.kind === 'HIDE'; });
  });
  ops.forEach(function (op) {
    if (op.kind === 'ORDER') {
      ordered = true;
      list = op.numbers.map(byNo).concat(list.filter(function (x) { return op.numbers.indexOf(x.no) === -1; }));
    } else if (op.kind === 'MOVE') {
      ordered = true;
      var moving = byNo(op.from);
      list.splice(list.indexOf(moving), 1);
      list.splice(op.to - 1, 0, moving);
    }
  });
  var lastAt = {};
  ops.forEach(function (op) {
    if (op.kind !== 'ADD') return;
    var anchor = op.after === 0 ? null : byNo(op.after);
    var at = anchor ? list.indexOf(anchor) + 1 : 0;
    at += lastAt[op.after] || 0;                             // 同一個位置加幾項：按寫的次序排。
    lastAt[op.after] = (lastAt[op.after] || 0) + 1;
    list.splice(at, 0, { id: 'add:' + op.added.id, label: op.added.itemName, hidden: false, added: true, addedId: op.added.id, isNew: op.added, no: 0 });
    if (op.after === 0 || lastAt[op.after] > 1) ordered = true;
  });
  return { items: list, ordered: ordered };
}

/**
 * 用途：算出「程序增刪」（`PROGRAM_EDITS`）的新值，格式與填寫介面相同。純函式。
 * Args:
 *   raw {*} 現時的值。　view {Object}　result {Object} `applyChatArrangeOps_()`。
 * Returns:
 *   {string}
 */
function buildChatProgramEdits_(raw, view, result) {
  var edits = parseProgramEdits_(raw);
  var shown = view.items.map(function (i) { return i.id; });
  // 範本換過之後，不在現時程序表內的舊記錄照樣保留。
  var hidden = edits.hidden.filter(function (k) { return shown.indexOf(k) === -1; });
  var added = edits.added.map(function (a) { return Object.assign({}, a); });
  var ids = [];
  result.items.forEach(function (item) {
    if (item.hidden && item.added) {
      // 移除一項這一週加入的程序：和介面的「×」一樣直接刪除；加在它之後的項目改為加在它原本的位置之後。
      var gone = added.filter(function (a) { return a.id === item.addedId; })[0];
      added = added.filter(function (a) { return a.id !== item.addedId; });
      added.forEach(function (a) { if (a.after === 'add:' + item.addedId) a.after = (gone && gone.after) || '__END__'; });
      return;
    }
    if (item.hidden) hidden.push(item.id);
    if (item.isNew) added.push(Object.assign({ after: ids.length ? ids[ids.length - 1] : '__END__' }, item.isNew));
    ids.push(item.id);
  });
  var payload = { v: 1, hidden: hidden, added: added };
  if (result.ordered || edits.order.length > 0) payload.order = ids;
  return hidden.length || added.length || payload.order ? JSON.stringify(payload) : '';
}

/**
 * 用途：算出「清單次序與刪除」（`LIST_ARRANGEMENT`）的新值，格式與填寫介面相同；回到原本的次序就不記。純函式。
 * Args:
 *   base {Object} 現時各張清單的安排。　results {Object<string,Object>} 清單種類 → `applyChatArrangeOps_()`。
 * Returns:
 *   {string}
 */
function buildChatListArrangement_(base, results) {
  var out = { v: 1 };
  var any = false;
  arrangeableListTypes_().forEach(function (type) {
    var entries = base[type];
    if (results[type]) {
      var items = results[type].items;
      var natural = items.every(function (item, i) { return !item.hidden && (i === 0 || item.sourceIndex > items[i - 1].sourceIndex); });
      entries = natural ? null : items.map(function (item) { return { k: item.id, h: item.hidden === true }; });
    }
    if (entries && entries.length) { out[type] = entries; any = true; }
  });
  return any ? JSON.stringify(out) : '';
}

/**
 * 用途：把同一批全部次序類的行合併成一個值（`PROGRAM_EDITS`、`LIST_ARRANGEMENT` 各一個），填入各行的 `change`。
 * Args:
 *   plan {Object}
 * Returns:
 *   {void}
 */
function finishChatArrange_(plan) {
  var rows = plan.rows.filter(function (r) { return r.op && r.status === CHAT_STATUS_.READY; });
  if (rows.length === 0) return;
  var results = {};
  rows.forEach(function (r) { results[r.op.type] = results[r.op.type] || applyChatArrangeOps_(plan.views[r.op.type].items, rows.filter(function (x) { return x.op.type === r.op.type; }).map(function (x) { return x.op; })); });
  ['PROGRAM_EDITS', 'LIST_ARRANGEMENT'].forEach(function (key) {
    var mine = rows.filter(function (r) { return (r.op.type === 'PROGRAM') === (key === 'PROGRAM_EDITS'); });
    if (mine.length === 0) return;
    var raw = plan.week.row[key];
    var before = String(raw === null || raw === undefined ? '' : raw);
    var after = key === 'PROGRAM_EDITS' ? buildChatProgramEdits_(raw, plan.views.PROGRAM, results.PROGRAM) : buildChatListArrangement_(plan.lists.base, results);
    var seen = {};
    mine.forEach(function (r) {
      if (before === after) { r.status = CHAT_STATUS_.SAME; r.reply = '現時已經是這個樣子'; r.op = null; return; }
      r.change = { key: key, label: webAppWeekFieldLabels_()[key], before: before, after: after, first: mine[0].no };
      if (!seen[r.op.type]) {
        seen[r.op.type] = true;
        r.lines = (r.lines || []).concat(['之後的次序：' + chatArrangeItemLines_(results[r.op.type].items.filter(function (i) { return !i.hidden; })).join('；')]);
      }
    });
  });
}

// =====================================================================
// 由內容表匯入、還原版本、重設這一週
// =====================================================================

/** 用途：核對「由內容表匯入」：列出會改變的項目。只讀。 */
function planChatImport_(plan, row) {
  if (isSpecialServiceRow_(plan.week.row) && !isOwnContentSpecialRow_(plan.week.row)) {
    badChatRow_(row, '這個特別崇拜的家事報告等跟上一個主日，不用匯入');
    return;
  }
  var preview = contentImportForWebApp_(plan.isoDate, false);
  if (!preview.ok) { badChatRow_(row, preview.message || '內容表暫時不可以匯入'); return; }
  var s = preview.summary;
  row.lines = (preview.lines || []).slice(0, 40);
  if (s.added + s.updated + s.removed + s.releases === 0) { row.status = CHAT_STATUS_.SAME; row.reply = s.noChangeMessage; return; }
  row.status = CHAT_STATUS_.READY;
  row.reply = '由內容表匯入：新增 ' + s.added + '、更改 ' + s.updated + '、停用 ' + s.removed + ' 項';
}

/** 用途：執行「由內容表匯入」（與填寫介面同一支函式）。 */
function runChatImport_(plan, rows) {
  var result = contentImportForWebApp_(plan.isoDate, true);
  rows[0].status = result.ok ? CHAT_STATUS_.DONE : CHAT_STATUS_.FAILED;
  if (!result.ok) rows[0].reply = result.message || '匯入失敗';
}

/** 用途：這一週的最後儲存時間（還原、重設的樂觀鎖用）。 */
function chatSaveToken_(isoDate) {
  forgetReadSheetMemo_();
  var row = findBulletinWeekRow_(readSheet_(SHEETS.BULLETIN_WEEKS), isoDate);
  return canonicalSaveToken_(row ? row.LAST_SAVED_AT : null);
}

/** 用途：核對「還原版本」：列出還原會改變的項目。只讀。 */
function planChatRestoreVersion_(plan, row) {
  var id = chatHalfWidth_(row.fields[CHAT_FIELDS_.CONTENT] || '').replace(/\s+/g, '');
  if (!id) { badChatRow_(row, '沒有寫要還原哪一個版本；請先用「' + CHAT_ACTIONS_.QUERY_VERSIONS + '」取得版本編號，寫「內容=版本編號」'); return; }
  var diff;
  try { diff = diffWeekSnapshotForWebApp_(plan.isoDate, id); } catch (err) {
    badChatRow_(row, err && err.code === 'SNAPSHOT_NOT_FOUND' ? plan.isoDate + ' 沒有版本「' + id + '」' : '讀不到這個版本：' + err.message);
    return;
  }
  if (diff.rows.length === 0) { row.status = CHAT_STATUS_.SAME; row.reply = '這個版本和現時的內容一樣'; return; }
  row.versionId = diff.snapshotId;
  row.status = CHAT_STATUS_.READY;
  row.reply = '還原到 ' + diff.createdAt + '（' + diff.reasonLabel + '），會改變 ' + diff.rows.length + ' 項，包括其他人之後的改動；還原之前會先存一個版本';
  row.lines = diff.rows.map(function (d) {
    return d.label + '：「' + (chatValueText_(d.currentValue) || '（空白）') + '」→「' + (chatValueText_(d.snapshotValue) || '（空白）') + '」';
  }).concat([diff.noteLine]);
}

/** 用途：執行「還原版本」（與填寫介面同一支函式）。 */
function runChatRestoreVersion_(plan, rows) {
  var result = restoreWeekSnapshotFromWebApp_({ isoDate: plan.isoDate, snapshotId: rows[0].versionId, lastSavedAt: chatSaveToken_(plan.isoDate) });
  rows[0].status = CHAT_STATUS_.DONE;
  rows[0].reply = chatPlainNotice_(result.message.text) + chatUndoNote_(result.safetySnapshotId);
}

/** 用途：填寫介面的結果訊息，略去括號內的英文技術訊息（例如 Google 逾時）。純函式。 */
function chatPlainNotice_(text) {
  return String(text).replace(/[：:]\s*[A-Za-z][ -~]{14,}(?=）)/g, '');
}

/** 用途：「還原到這個動作之前」要用的版本編號。純函式。 */
function chatUndoNote_(snapshotId) {
  return snapshotId ? '　要取消這次改動，可以用「' + CHAT_ACTIONS_.RESTORE_VERSION + '」，內容=' + snapshotId : '';
}

/** 用途：核對「重設這一週」：寫明會做甚麼。只讀。 */
function planChatReset_(plan, row) {
  row.status = CHAT_STATUS_.READY;
  row.reply = '重設 ' + plan.isoDate + ' 整個主日；重設之前會先存一個版本，之後可以還原';
  var defs = chatFillFieldDefs_(plan.week.row);
  var filled = defs.filter(function (d) { return chatValueText_(plan.week.row[d.key]); }).map(function (d) { return d.label; });
  var duty = readDutyOverrideRows_(plan.isoDate).filter(function (o) { return o.ACTIVE === true; }).length;
  row.lines = ['在填寫介面填的欄位改回建立時的預設值，現時有內容的是：' + (filled.join('、') || '沒有'),
    '事奉人員：' + duty + ' 格在介面改過的名字全部取消，改回職事表的名字',
    '程序增刪、清單次序全部取消；如果有內容表，會由內容表重新匯入這一週',
    '職事表、內容表、已發佈的 PDF、已寄出的電郵都不受影響'];
}

/** 用途：執行「重設這一週」（與填寫介面同一支函式）。 */
function runChatReset_(plan, rows) {
  var result = resetWeekFromWebApp_(plan.isoDate, chatSaveToken_(plan.isoDate));
  rows[0].status = CHAT_STATUS_.DONE;
  rows[0].reply = chatPlainNotice_((result.message && result.message.text) || '已重設這一週') + chatUndoNote_(result.safetySnapshotId);
}

// =====================================================================
// 特別崇拜
// =====================================================================

/** 用途：把特別崇拜計畫（只讀）的結果放入一行。 */
function fillChatSpecialRow_(row, preview, reply) {
  if (!preview.ok) { badChatRow_(row, preview.message); return; }
  row.status = CHAT_STATUS_.READY;
  row.reply = reply;
  row.lines = preview.lines || [];
}

/** 用途：核對「建立特別崇拜」。只讀。 */
function planChatSpecialAdd_(plan, row) {
  var title = String(row.fields[CHAT_FIELDS_.CONTENT] || '').trim();
  var sandbox = String(getConfig_(CONFIG_KEYS.SELFTEST_QUARTER_ID, '') || '').trim();
  if (sandbox && calendarQuarterIdForIsoDate_(plan.isoDate) === sandbox) { badChatRow_(row, plan.isoDate + ' 屬於自測用的季度，不可以經指令處理'); return; }
  fillChatSpecialRow_(row, previewSpecialServiceCreate_(plan.isoDate, title, ''), '建立特別崇拜「' + title + '」（' + plan.isoDate + '）；可以用「' + CHAT_ACTIONS_.SPECIAL_CANCEL + '」取消');
}

/** 用途：執行「建立特別崇拜」（與填寫介面同一支函式）。 */
function runChatSpecialAdd_(plan, rows) {
  finishChatSpecial_(rows[0], createSpecialService_(plan.isoDate, String(rows[0].fields[CHAT_FIELDS_.CONTENT]).trim(), ''), 'created', '已建立');
}

/** 用途：核對「特別崇拜內容來源」。只讀。 */
function planChatSpecialSource_(plan, row) {
  var content = chatKey_(row.fields[CHAT_FIELDS_.CONTENT] || '');
  if (!/另外填寫|跟上一個主日|上一個主日/.test(content)) { badChatRow_(row, '「內容=」只可以寫「另外填寫」或「跟上一個主日」'); return; }
  row.source = content.indexOf('另外填寫') !== -1 ? SPECIAL_CONTENT_SOURCE_OWN_ : '';
  fillChatSpecialRow_(row, previewSpecialContentSourceChange_(plan.isoDate, row.source), '家事報告等改為' + (row.source ? '另外填寫' : '跟上一個主日'));
}

/** 用途：執行「特別崇拜內容來源」（與填寫介面同一支函式）。 */
function runChatSpecialSource_(plan, rows) {
  finishChatSpecial_(rows[0], changeSpecialContentSource_(plan.isoDate, rows[0].source), 'changed', '已更改');
}

/** 用途：核對「取消特別崇拜」。只讀。 */
function planChatSpecialCancel_(plan, row) {
  var preview = previewSpecialServiceCancel_(plan.isoDate);
  fillChatSpecialRow_(row, preview, '取消特別崇拜「' + preview.title + '」；同一日再建立就會恢復');
}

/** 用途：執行「取消特別崇拜」（與填寫介面同一支函式）。 */
function runChatSpecialCancel_(plan, rows) {
  finishChatSpecial_(rows[0], cancelSpecialService_(plan.isoDate), 'cancelled', '已取消');
}

/** 用途：把特別崇拜的執行結果放入一行。 */
function finishChatSpecial_(row, result, flag, doneText) {
  row.status = result[flag] === true ? CHAT_STATUS_.DONE : CHAT_STATUS_.FAILED;
  row.reply = result[flag] === true ? doneText + (result.contentSheetNote ? '。⚠ ' + result.contentSheetNote : '') : (result.message || '未能完成');
}

// =====================================================================
// 製作檔案、電郵給我
// =====================================================================

/** 用途：核對「製作檔案」「電郵給我」：要 Word、PDF，還是兩樣。 */
function planChatFiles_(plan, row) {
  var content = String(row.fields[CHAT_FIELDS_.CONTENT] || 'Word').toLowerCase();
  var kinds = [];
  if (/word|docx|預覽|週報/.test(content)) kinds.push('Word');
  if (/pdf/.test(content)) kinds.push('PDF');
  if (kinds.length === 0) { badChatRow_(row, '「內容=」只可以寫 Word、PDF，或者「Word 和 PDF」'); return; }
  row.kinds = kinds;
  row.status = CHAT_STATUS_.READY;
  row.reply = row.action === CHAT_ACTIONS_.MAIL
    ? '把 ' + plan.isoDate + ' 的 ' + kinds.join(' 和 ') + ' 寄給提交人'
    : '製作 ' + plan.isoDate + ' 的 ' + kinds.join(' 和 ') + '，存到雲端硬碟，並回覆連結';
  if (kinds.indexOf('PDF') !== -1) row.lines.push(CHAT_PDF_NOTICE_ + '要發佈的 PDF，請用 Word 開啟之後另存。');
  if (row.action === CHAT_ACTIONS_.MAIL && isDryRun_()) row.lines.push(CHAT_DRY_RUN_NOTICE_);
}

/**
 * 用途：執行「製作檔案」「電郵給我」。Word 一律用現有的 `generateBulletinDocx_()`；「製作檔案」和填寫介面的「下載 Word」一樣，
 *   會更新雲端硬碟上這個主日的最新 Word。「電郵給我」只寄出，不更新雲端硬碟。
 */
function runChatFiles_(plan, rows, ctx) {
  rows.forEach(function (row) {
    var mail = row.action === CHAT_ACTIONS_.MAIL;
    var word = generateBulletinDocx_(plan.isoDate);
    if (!word.ok) { row.status = CHAT_STATUS_.FAILED; row.reply = '未能產生 Word：' + (word.message || '原因不明'); return; }
    var pdf = row.kinds.indexOf('PDF') !== -1 ? driveConvertDocxToPdf_(word.blob, String(word.fileName).replace(/\.docx$/i, '.pdf')) : null;
    if (mail) {
      var sent = sendChatSelfMail_(ctx.email, congregationName_() + '週報 ' + plan.isoDate + '（草稿預覽）',
        '附件是 ' + plan.isoDate + ' 的週報 ' + row.kinds.join(' 和 ') + '，由 AI 助手指令（批次 ' + plan.logId + '）要求。這是草稿，不是正式發佈的版本。'
          + (pdf ? '\n' + CHAT_PDF_NOTICE_ : ''),
        (row.kinds.indexOf('Word') !== -1 ? [word.blob] : []).concat(pdf ? [pdf] : []));
      row.status = sent.sent ? CHAT_STATUS_.DONE : CHAT_STATUS_.STOPPED;
      row.reply = sent.sent ? '已把 ' + row.kinds.join(' 和 ') + ' 寄給提交人' + (pdf ? '。' + CHAT_PDF_NOTICE_ : '') : sent.message;
      return;
    }
    var links = [];
    if (row.kinds.indexOf('Word') !== -1) {
      var stored = tryStoreLatestBulletinDocx_(plan.isoDate, word, { action: 'BULLETIN_DOCX_WEBAPP_SAVE', notes: 'AI 助手指令「製作檔案」更新了這個主日的最新 Word。' });
      if (!stored.wordFile) throw new Error(stored.warning ? stored.warning.message : 'Word 存不到雲端硬碟');
      links.push('Word：' + stored.wordFile.url);
    }
    if (pdf) {
      var folderId = getConfig_(CONFIG_KEYS.BULLETIN_OUTPUT_FOLDER_ID, '');
      if (!folderId) throw new Error('尚未設定輸出資料夾，PDF 存不到雲端硬碟');
      links.push('PDF：' + writeLatestOutputFile_(pdf, folderId, pdf.getName(),
        outputSubFolderName_(String(plan.week.row.QUARTER_ID || ''), getConfig_(CONFIG_KEYS.OUTPUT_GROUP_BY_QUARTER, 'TRUE'))).url);
    }
    row.status = CHAT_STATUS_.DONE;
    row.reply = '已製作。' + links.join('　') + (pdf ? '　' + CHAT_PDF_NOTICE_ : '');
  });
}

// =====================================================================
// 寄出通知、發佈
// =====================================================================

/**
 * 用途：「收件人=」→ 組別和電郵。純函式。
 * Args:
 *   text {string} 例如「CC、DB、我自己」。
 * Returns:
 *   {{groups:string[], emails:string[], unknown:string[]}}
 */
function parseChatRecipients_(text) {
  var words = { it: 'IT', cc: 'CC', '堂委': 'CC', db: 'DB', '執事': 'DB', admin: 'ADMIN', '幹事': 'ADMIN', self: PUBLISH_GROUP_SELF_, '我自己': PUBLISH_GROUP_SELF_, '自己': PUBLISH_GROUP_SELF_ };
  var out = { groups: [], emails: [], unknown: [] };
  String(text || '').split(/[、,，;；\s]+/).filter(Boolean).forEach(function (part) {
    var group = words[chatKey_(part)];
    if (group) { if (out.groups.indexOf(group) === -1) out.groups.push(group); return; }
    if (isValidEmailShape_(part)) out.emails.push(part); else out.unknown.push(part);
  });
  return out;
}

/**
 * 用途：找提交人放在交收資料夾（或系統帳戶「我的雲端硬碟」最外層）的發佈用 PDF：檔名以「週報PDF」開頭，並有這個主日的日期。
 *   只認提交人自己擁有、沒有被其他人改過的檔案；有幾個就用最新的一個。只讀。
 * Args:
 *   isoDate {string}　email {string}
 * Returns:
 *   {?Object} `describeChatInboxFile_()` 的形狀；沒有回 `null`。
 * Raises:
 *   Error 未有交收資料夾、雲端硬碟讀不到。
 */
function findChatPdf_(isoDate, email) {
  var prefix = readChatNames_().pdfPrefix;
  var owner = String(email || '').trim().toLowerCase();
  var found = [];
  ["'" + requireChatFolder_().id + "' in parents", "'root' in parents and 'me' in owners"].forEach(function (place) {
    found = found.concat(driveListFiles_(place + " and trashed = false and mimeType = 'application/pdf'", CHAT_INBOX_FILE_FIELDS_).map(describeChatInboxFile_));
  });
  return found.filter(function (f) {
    return f.name.indexOf(prefix) === 0 && f.name.indexOf(isoDate) !== -1 && f.owner === owner && f.editor === owner;
  }).sort(function (a, b) { return a.modifiedTime < b.modifiedTime ? 1 : -1; })[0] || null;
}

/**
 * 用途：核對「寄出通知」「發佈」：主日在不在可以發佈的一週、收件人、附件、PDF、未填的欄位。只讀，一封都不寄。
 *   規則全部來自填寫介面用的同一組函式；真正把關在 `runPublishFlow_()`。
 * Args:
 *   plan {Object}　row {Object}
 * Returns:
 *   {void} 合格時 `row.deliver`；`row.lines` 是影響和收件人（只在畫面和寄給提交人的電郵顯示，不寫入紀錄）。
 */
function planChatDeliver_(plan, row) {
  var F = CHAT_FIELDS_;
  var publish = row.action === CHAT_ACTIONS_.PUBLISH;
  if (plan.week.row.ARCHIVED === true) { badChatRow_(row, plan.isoDate + ' 已經封存'); return; }
  var today = webAppTodayIso_();
  if (!isWithinPublishWindow_(plan.isoDate, today.todayIso)) { badChatRow_(row, buildPublishWindowStatus_(plan.isoDate, today).notice); return; }
  var to = parseChatRecipients_(row.fields[F.RECIPIENT]);
  if (to.unknown.length) { badChatRow_(row, '看不懂收件人「' + to.unknown.join('、') + '」；可以寫：IT、堂委、執事、幹事、我自己，或者電郵地址'); return; }
  var send = to.groups.length + to.emails.length > 0;
  if (!publish && !send) { badChatRow_(row, '沒有寫「收件人=」；可以寫：IT、堂委、執事、幹事、我自己，或者電郵地址'); return; }
  var attachWord = /word/i.test(row.fields[F.ATTACH] || '');
  if (row.fields[F.ATTACH] && !attachWord) { badChatRow_(row, '「附件=」只可以寫 Word（這個主日最新已儲存的 Word）'); return; }
  if (attachWord && !String(plan.week.row.DOC_ID || '').trim()) {
    badChatRow_(row, '這個主日未有已儲存的 Word，請先用「' + CHAT_ACTIONS_.FILE + '」製作，或者不附 Word');
    return;
  }

  var lines = [];
  var key = { groups: to.groups, emails: to.emails, word: attachWord };
  if (publish) {
    var pdf = null;
    try { pdf = findChatPdf_(plan.isoDate, getCallerEmail_()); } catch (err) { badChatRow_(row, '找不到發佈用的 PDF：' + err.message); return; }
    if (!pdf) {
      badChatRow_(row, '找不到發佈用的 PDF。請用 Word 開啟週報，核對之後另存為 PDF，檔名寫「' + readChatNames_().pdfPrefix + '_' + plan.isoDate + '」，放入交收資料夾，再提交一次');
      return;
    }
    var bytes = driveReadFileBlob_(pdf.id).getBytes();
    var config = publishConfig_();
    var valid = validateUploadedPdf_(bytes, config.maxPdfMb);
    if (valid.ok) valid = checkUploadedPdfIsNew_(bytes, config, readSheet_(SHEETS.PUBLISH_LOG).length > 0);
    if (!valid.ok) { badChatRow_(row, valid.message); return; }
    var title = pdf.name;
    key.pdf = [pdf.id, pdf.modifiedTime];
    lines.push('發佈：立即取代教會網站連結的週報，不能收回；要更正只可以再發佈新版本');
    lines.push('PDF：' + title + '，' + (Math.round(bytes.length / 1024 / 102.4) / 10) + ' MB，' + chatTimeText_(new Date(pdf.modifiedTime).getTime()) + ' 更新。請先開啟看一次，確定是正確的檔案');
    row.pdfId = pdf.id;
  }
  if (send) {
    var resolved = resolvePublishRecipients_(to.groups, to.emails.join(','), getCallerEmail_());
    if (!resolved.ok) { badChatRow_(row, resolved.message); return; }
    var allow = readEmailAllowlist_();
    var blocked = allow ? resolved.recipients.filter(function (r) { return allow.indexOf(emailAddressOf_(r.email)) === -1; }) : [];
    key.to = resolved.recipients.map(function (r) { return String(r.email).toLowerCase(); });
    lines.push('寄出：' + plan.isoDate + ' 的通知信，有預覽連結和本季內容表連結' + (publish ? '、正式版連結' : '') + (attachWord ? '，附上最新已儲存的 Word' : '') + '；寄出之後不能收回');
    lines.push('收件人 ' + resolved.recipients.length + ' 位：' + resolved.recipients.map(function (r) {
      return r.name ? r.name + '（' + r.groupName + '）' : (r.groupName === PUBLISH_GROUP_SELF_ ? '我自己' : r.email);
    }).join('、'));
    if (blocked.length) lines.push('⚠ 其中 ' + blocked.length + ' 位不在寄送名單，不會收到');
    if (isDryRun_()) lines.push(CHAT_DRY_RUN_NOTICE_ + (publish ? '；但發佈是真的' : ''));
  } else if (isDryRun_()) lines.push('⚠ 測試模式只影響寄出；發佈是真的');
  var precheck = buildPublishPrecheck_(plan.isoDate, publish, {});
  lines = lines.concat(precheck.lines.slice(1).filter(Boolean));
  var stale = attachWord ? savedWordStalenessNotice_(plan.isoDate) : '';
  if (stale) lines.push('⚠ 要附上的 Word 在最後一次改動之前產生，附上的會是舊內容；想附上現時的內容，請先用「' + CHAT_ACTIONS_.FILE + '」製作');
  key.check = [precheck.forcedReason, Boolean(stale)];
  row.impactKey = key;
  row.deliver = { publish: publish, send: send, groups: to.groups, emails: to.emails, attachWord: attachWord };
  row.lines = lines;
  row.status = CHAT_STATUS_.READY;
  row.reply = (publish ? '發佈 ' + plan.isoDate + (send ? '，並寄出通知' : '') : '寄出 ' + plan.isoDate + ' 的通知');
}

/**
 * 用途：執行「寄出通知」「發佈」：確認碼已經核對，才呼叫填寫介面用的 `runPublishFlow_()`。
 */
function runChatDeliver_(plan, rows) {
  var row = rows[0];
  var d = row.deliver;
  var payload = { isoDate: plan.isoDate, doPublish: d.publish, doSend: d.send, groups: d.groups, customEmails: d.emails.join(','), attachWord: d.attachWord, confirmed: true };
  if (d.publish) {
    var blob = driveReadFileBlob_(row.pdfId);
    payload.pdfBase64 = Utilities.base64Encode(blob.getBytes());
    payload.pdfName = blob.getName();
  }
  var result = runPublishFlow_(payload);
  row.lines = (result.lines || []).filter(Boolean);
  if (!result.ok) { row.status = CHAT_STATUS_.FAILED; row.reply = result.message || '未能完成'; return; }
  if (result.duplicate) { row.status = CHAT_STATUS_.STOPPED; row.reply = '剛才已經發佈過第 ' + result.published.versionNo + ' 版，沒有再發佈'; return; }
  var said = [];
  if (result.published) said.push('已發佈第 ' + result.published.versionNo + ' 版');
  if (result.sent) said.push(result.sent.dryRun ? '測試模式：通知只有記錄，沒有寄出' : '已寄出通知給 ' + result.sent.recipientCount + ' 位'
    + (result.sent.failedCount + result.sent.blockedCount > 0 ? '，另有 ' + (result.sent.failedCount + result.sent.blockedCount) + ' 位沒有寄出' : ''));
  if (result.sendError) said.push('通知沒有寄出：' + result.sendError);
  row.reply = said.join('；');
  // 只有寄出而沒有真的寄：不可以說已執行。
  row.status = result.sendError ? CHAT_STATUS_.FAILED : (!result.published && result.sent && result.sent.dryRun ? CHAT_STATUS_.STOPPED : CHAT_STATUS_.DONE);
}
