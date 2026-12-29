/**
 * ChatCommand.gs
 *
 * AI 助手第一階段（B 組）：逐行核對指令。**只讀，一格都不寫。**
 *
 *   系統把關，不靠 AI：只接受 `CHAT_ACTIONS_` 內的動作；每一行都核對主日、欄位、現時的值。不合格的一行不執行並
 *   寫明原因，其他合格的照樣執行。更改現有內容一定要寫「原本=」，和現時的值不同就不執行，並回覆現時的值。
 *
 *   可以填寫的欄位由 `webAppEditableWeekFieldKeys_()` 推算（填寫介面擁有的欄位）。以內容表為來源的欄位
 *   （家事報告、代禱事項、團契、財政、人數、讀經經文、講題、回應詩歌）不開放：`saveWeekFromWebApp_()` 會拒絕，
 *   而且會被內容表自動同步蓋過（docs/ai/結果_AI助手第一階段.md 第三部分）。
 */

'use strict';

/** 收到就拒絕的動作：動作名稱含這些字眼（要在填寫介面做，或者只可以由管理員做）。 */
var CHAT_REFUSED_ACTION_WORDS_ = ['發佈', '發布', '寄出', '寄給', '重設', '特別崇拜', '封存', '設定', '權限', '觸發', '範本', 'config'];

/** 填寫介面可以改、但不開放給指令的欄位（改變整份版面，或者是系統內部格式）。 */
var CHAT_EXCLUDED_WEEK_KEYS_ = ['PROGRAM_TEMPLATE_ID', 'PROGRAM_EDITS', 'LIST_ARRANGEMENT'];

/** 代表「空白」的寫法。 */
var CHAT_BLANK_WORDS_ = ['留空', '未填', '空白', '（未填）', '(未填)', '沒有'];

/** 一格最多多少字。 */
var CHAT_MAX_VALUE_CHARS_ = 2000;

/**
 * 用途：可以經指令填寫的欄位。由填寫介面的欄位清單推算，不另抄一份。
 * Args: （無）
 * Returns:
 *   {{key:string, label:string, baptismOnly:boolean}[]}
 */
function chatFillFieldDefs_() {
  var labels = webAppWeekFieldLabels_();
  var baptism = baptismBoxFieldKeys_();
  return webAppEditableWeekFieldKeys_().filter(function (key) { return CHAT_EXCLUDED_WEEK_KEYS_.indexOf(key) === -1; })
    .map(function (key) { return { key: key, label: labels[key] || key, baptismOnly: baptism.indexOf(key) !== -1 }; });
}

/**
 * 用途：不可以經指令填寫的欄位名稱 → 原因。
 * Args: （無）
 * Returns:
 *   {Object<string,string>} 鍵是 `chatKey_()` 之後的名稱。
 */
function chatClosedFieldReasons_() {
  var out = {};
  var sheetReason = '這一項的資料來源是內容表，經指令填寫會被內容表自動同步蓋過；請在內容表填寫，系統會自動匯入';
  var labels = webAppWeekFieldLabels_();
  contentSheetOwnedWeekKeys_().forEach(function (key) { out[chatKey_(labels[key] || key)] = sheetReason; });
  contentSheetOwnedListTypes_().forEach(function (type) { out[chatKey_(CONTENT_SHEET_READONLY_LABELS[type] || type)] = sheetReason; });
  ['家事報告', '代禱事項', '代禱', '團契', '團契聚會', '本週團契聚會', '奉獻', '財政', '財政報告', '月度財政報告', '人數', '崇拜人數', '上週崇拜人數', '讀經', '講題', '回應詩']
    .forEach(function (name) { out[chatKey_(name)] = sheetReason; });
  CHAT_EXCLUDED_WEEK_KEYS_.forEach(function (key) { out[chatKey_(labels[key] || key)] = '這一項會改變整份週報的版面，請在填寫介面修改'; });
  return out;
}

/**
 * 用途：一格的值 → 指令內的寫法（一行；換行寫成記號）。純函式。
 * Args:
 *   value {*}
 * Returns:
 *   {string}
 */
function chatValueText_(value) {
  var text = value instanceof Date ? formatIsoDate_(value) : String(value === null || value === undefined ? '' : value);
  return text.trim().replace(/\r\n|\r|\n/g, CHAT_LINE_BREAK_TOKEN_);
}

/**
 * 用途：讀一個主日核對指令要用的資料。**只讀。**
 * Args:
 *   isoDate {string}
 * Returns:
 *   {{isoDate:string, found:boolean, problem:string, writeBlock:string, row:Object}}
 *     `problem`＝整批都不可以做的原因；`writeBlock`＝只可以查詢、不可以更改的原因。
 */
function readChatWeek_(isoDate) {
  var row = findBulletinWeekRow_(readSheet_(SHEETS.BULLETIN_WEEKS), isoDate);
  var out = { isoDate: isoDate, found: Boolean(row), problem: '', writeBlock: '', row: row || {} };
  var sandboxQuarter = String(getConfig_(CONFIG_KEYS.SELFTEST_QUARTER_ID, '') || '').trim();
  if (!row || (sandboxQuarter && String(row.QUARTER_ID || '').trim() === sandboxQuarter)) {
    out.found = false;
    out.problem = '系統沒有 ' + isoDate + ' 這一期週報';
    return out;
  }
  if (serviceKindOf_(row) !== '') {
    out.problem = isoDate + ' 是特別崇拜，不可以經指令處理，請在填寫介面處理';
    return out;
  }
  var version = weekSelectorPublishIndex_(readSheet_(SHEETS.PUBLISH_LOG))[isoDate];
  if (version !== undefined) out.writeBlock = isoDate + ' 已經發佈（第 ' + version + ' 版），不可以經指令更改；請在填寫介面處理';
  else if (row.ARCHIVED === true) out.writeBlock = isoDate + ' 已經封存，不可以經指令更改';
  return out;
}

/**
 * 用途：讀出由指令文字組成的核對結果。**只讀。**
 * Args:
 *   text {string} 貼上的文字或檔案內容。
 *   options {{answerQueries:boolean=}=} false＝不計算查詢結果（預設計算）。
 * Returns:
 *   {{batches:Object[]}} 每批見 `planChatBatch_()`。
 */
function planChatText_(text, options) {
  var log = readChatLog_();
  return { batches: extractChatBatches_(text).map(function (b) { return planChatBatch_(b, log, options); }) };
}

/**
 * 用途：核對一批。**只讀。**
 * Args:
 *   batch {Object} `extractChatBatches_()` 其中一項。
 *   log {Object[]} `readChatLog_()`。
 *   options {{answerQueries:boolean=, resume:Object=}=} `resume`＝上次時間不夠而未做完的總結行（src/ChatInbox.gs）：
 *     只重新核對「未完成」的行，其餘照紀錄。
 * Returns:
 *   {{id:string, logId:string, isoDate:string, operator:string, error:string, hash:string, week:?Object, rows:Object[]}}
 *     每行 `{no, action, fields, raw, status, reply, lines:string[], change:?Object, code:string}`。
 */
function planChatBatch_(batch, log, options) {
  var resume = (options || {}).resume || null;
  var out = { id: batch.id, logId: batch.id, isoDate: batch.isoDate, operator: batch.operator, error: batch.error, hash: '', week: null, rows: [] };
  out.rows = batch.rows.map(function (r) {
    return { no: r.no, action: r.action, fields: r.fields, raw: r.raw || '', parseError: r.error, status: '', reply: '', lines: [], change: null, code: '' };
  });
  if (!out.error) {
    out.hash = chatBatchHash_(batch);
    var twin = resume ? null : findChatTwin_(log, batch, out.hash);
    if (twin) {
      out.error = '這一批已經在 ' + twin.UPDATED_AT + ' 處理過（批次 ' + twin.BATCH_ID + '，' + twin.STATUS + '），沒有再執行。真的要再做一次，請用新的批次編號';
    }
  }
  if (!out.error) {
    out.week = readChatWeek_(batch.isoDate);
    out.error = out.week.problem;
  }
  if (out.error) {
    out.rows.forEach(function (r) { r.status = CHAT_STATUS_.STOPPED; });
    return out;
  }
  out.logId = resume ? resume.BATCH_ID : uniqueChatBatchId_(log, batch.isoDate, batch.id);
  // 只讀的一段：同一張工作表只讀一次（例如還原幾項時不用重讀版本記錄）。
  withReadSheetMemo_(function () { out.rows.forEach(function (r) {
    var logged = resume ? log.filter(function (l) {
      return l.SERVICE_DATE === out.isoDate && l.BATCH_ID === out.logId && Number(l.LINE_NO) === r.no;
    })[0] : null;
    if (logged) r.rowNo = logged.__rowNo;
    if (logged && logged.STATUS !== CHAT_STATUS_.PARTIAL) { r.status = logged.STATUS; r.reply = logged.REPLY; return; }
    r.resumed = Boolean(logged);
    planChatRow_(out, r, log, options || {});
  }); });
  refuseChatClashes_(out.rows);
  return out;
}

/**
 * 用途：核對一行，把結果寫在 `row`。**只讀。**
 * Args:
 *   plan {Object} 這一批。　row {Object}　log {Object[]}　options {Object}
 * Returns:
 *   {void}
 */
function planChatRow_(plan, row, log, options) {
  function set(status, reply, lines) { row.status = status; row.reply = reply; row.lines = lines || []; }
  function bad(reply) { set(CHAT_STATUS_.BAD, reply); }
  var A = CHAT_ACTIONS_;
  var known = Object.keys(A).map(function (k) { return A[k]; });
  if (known.indexOf(row.action) === -1) {
    var action = row.action.toLowerCase();
    var refused = CHAT_REFUSED_ACTION_WORDS_.some(function (w) { return action.indexOf(w) !== -1; });
    bad(refused ? '「' + row.action + '」不可以經指令做，請使用填寫介面，或者聯絡系統管理員'
      : '不認識「' + row.action + '」這個動作；可以用的動作：' + known.join('、'));
    return;
  }
  if (row.parseError) { bad(row.parseError); return; }
  var writes = [A.FILL, A.ROSTER, A.RESTORE].indexOf(row.action) !== -1;
  if (writes && plan.week.writeBlock) { bad(plan.week.writeBlock); return; }

  var content = row.fields[CHAT_FIELDS_.CONTENT];
  if (row.action === A.QUERY_WEEK || row.action === A.QUERY_MISSING) {
    row.status = CHAT_STATUS_.ANSWER;
    row.reply = '結果見下面';
    if (options.answerQueries !== false) row.lines = answerChatQuery_(plan.isoDate, row.action);
    return;
  }
  if (row.action === A.FILL) { planChatFill_(plan, row); return; }
  if (row.action === A.MAIL) {
    if (content && !/word|預覽|週報/i.test(content)) { bad('現時只可以電郵這個主日的 Word 預覽，請寫「內容=Word」或者不寫內容'); return; }
    set(CHAT_STATUS_.READY, '把 ' + plan.isoDate + ' 的 Word 預覽寄給提交人');
    return;
  }
  if (row.action === A.ROSTER) { planChatRoster_(plan, row); return; }
  planChatRestore_(plan, row, log);
}

/**
 * 用途：核對「填寫欄位」一行。
 * Args:
 *   plan {Object}　row {Object}
 * Returns:
 *   {void} 合格時 `row.change`＝`{key, label, before, after}`（工作表的原值）。
 */
function planChatFill_(plan, row) {
  function bad(reply) { row.status = CHAT_STATUS_.BAD; row.reply = reply; }
  var name = row.fields[CHAT_FIELDS_.TARGET];
  if (!name) { bad('沒有寫「欄位=」'); return; }
  var defs = chatFillFieldDefs_();
  var def = defs.filter(function (d) { return chatKey_(d.label) === chatKey_(name); })[0];
  if (!def) {
    var closed = chatClosedFieldReasons_()[chatKey_(name)];
    bad(closed ? '「' + name + '」' + closed
      : '沒有「' + name + '」這個欄位；可以填寫：' + defs.map(function (d) { return d.label; }).join('、'));
    return;
  }
  if (def.baptismOnly && plan.isBaptism === undefined) plan.isBaptism = buildBulletinModel_(plan.isoDate).isBaptismSunday === true;
  if (def.baptismOnly && !plan.isBaptism) {
    bad('「' + def.label + '」只限浸禮合堂的主日填寫，這一個主日不是');
    return;
  }
  var content = row.fields[CHAT_FIELDS_.CONTENT];
  if (content === undefined || content === '') { bad('沒有寫「內容=」；要清空這一格，請寫「內容=留空」'); return; }
  if (content.length > CHAT_MAX_VALUE_CHARS_) { bad('內容太長（' + content.length + ' 字），最多 ' + CHAT_MAX_VALUE_CHARS_ + ' 字'); return; }

  var raw = plan.week.row[def.key];
  var before = raw === null || raw === undefined ? '' : String(raw);
  var now = chatValueText_(before);
  var after = CHAT_BLANK_WORDS_.indexOf(content) !== -1 ? '' : content.split(CHAT_LINE_BREAK_TOKEN_).join('\n');
  if (def.key === 'RECITATION_OVERRIDE' && after !== '' && webAppRecitationOptions_().indexOf(after) === -1) {
    bad('「' + def.label + '」只可以是：' + webAppRecitationOptions_().filter(Boolean).join('、') + '，或者留空');
    return;
  }
  if (now === chatValueText_(after)) { row.status = CHAT_STATUS_.SAME; row.reply = '現時已經是「' + (now || '（未填）') + '」'; return; }

  var was = row.fields[CHAT_FIELDS_.WAS];
  if (now !== '' && was === undefined) { bad('更改現有內容一定要寫「原本=」。現時是「' + now + '」'); return; }
  if (was !== undefined) {
    var wasBlank = was === '' || CHAT_BLANK_WORDS_.indexOf(was) !== -1;
    if (chatKey_(wasBlank ? '' : was) !== chatKey_(now)) {
      bad('「原本=」和現時的內容不同，沒有執行。現時是「' + (now || '（未填）') + '」');
      return;
    }
  }
  row.status = CHAT_STATUS_.READY;
  row.change = { key: def.key, label: def.label, before: before, after: after };
  row.reply = def.label + '：「' + (now || '（未填）') + '」→「' + (chatValueText_(after) || '（清空）') + '」';
}

/**
 * 用途：核對「更新事奉名單」一行：列出會改回職事表名字的崗位。職事表一律只讀。
 *   會取消其他人在介面改過的名字，所以分兩步，要確認碼。
 * Args:
 *   plan {Object}　row {Object}
 * Returns:
 *   {void} 合格時 `row.change`＝`{duty:[{postId, slotIndex, label, bulletinName, rosterName}]}`；`row.code` 是指令寫的確認碼。
 */
function planChatRoster_(plan, row) {
  var content = row.fields[CHAT_FIELDS_.CONTENT] || '';
  if (content) {
    var m = /^(?:確認碼)?\s*[:=]?\s*(\d{4})$/.exec(chatHalfWidth_(content).trim());
    if (!m) {
      row.status = CHAT_STATUS_.BAD;
      row.reply = '「內容=」只可以寫「確認碼」和 4 個數字；第一次提交不用寫內容';
      return;
    }
    row.code = m[1];
  }
  var items = getRosterFetchCandidates_(plan.isoDate).rows.map(function (r) {
    return { postId: r.postId, slotIndex: r.slotIndex, label: r.postLabel, bulletinName: String(r.bulletinName || ''), rosterName: String(r.rosterName || '') };
  });
  if (items.length === 0) {
    row.status = CHAT_STATUS_.SAME;
    row.reply = '這個主日的事奉名單已經和職事表相同，沒有名字要更新';
    return;
  }
  row.status = CHAT_STATUS_.READY;
  row.change = { duty: items };
  row.reply = '會有 ' + items.length + ' 個崗位改回職事表的名字；' + (row.code ? '執行時核對確認碼' : '第一次提交只回覆影響和確認碼，不會更改');
  row.lines = items.map(function (d) { return d.label + '：' + d.bulletinName + ' → ' + d.rosterName; });
}

/**
 * 用途：核對「還原批次」一行：由紀錄找出那一批改過甚麼，逐項比較現時的值。之後被人改過的不還原，並寫明現時的值。
 *   改動之前的值優先取自該批儲存時的每週版本記錄，找不到版本才用紀錄內的值。
 * Args:
 *   plan {Object}　row {Object}　log {Object[]}
 * Returns:
 *   {void} 合格時 `row.change`＝`{fields:Object[], dutyBack:Object[]}`。
 */
function planChatRestore_(plan, row, log) {
  function bad(reply) { row.status = CHAT_STATUS_.BAD; row.reply = reply; }
  var id = chatHalfWidth_(row.fields[CHAT_FIELDS_.CONTENT] || '').replace(/\s+/g, '').replace(/^批次/, '').toUpperCase();
  if (!id) { bad('沒有寫要還原哪一批，請寫「內容=B1」'); return; }
  var target = log.filter(function (r) { return r.SERVICE_DATE === plan.isoDate && r.BATCH_ID === id && Number(r.LINE_NO) > 0; });
  if (target.length === 0) { bad(plan.isoDate + ' 沒有批次 ' + id); return; }

  var fields = [];
  var dutyBack = [];
  var lines = [];
  var same = 0;
  var labels = webAppWeekFieldLabels_();
  var overrides = null;
  target.slice().reverse().forEach(function (r) {
    if (r.STATUS !== CHAT_STATUS_.DONE) return;
    var head = '第 ' + r.LINE_NO + ' 行：';
    if (r.ACTION === CHAT_ACTIONS_.MAIL) { lines.push('不會還原｜' + head + '電郵已經寄出，不可以收回'); return; }
    if (!r.CHANGES_JSON) { lines.push('不會還原｜' + head + '沒有改動記錄，請在填寫介面的「版本記錄」處理'); return; }
    JSON.parse(r.CHANGES_JSON).forEach(function (c) {
      if (c.type === 'FIELD') {
        var label = labels[c.key] || c.key;
        var raw = plan.week.row[c.key];
        var now = String(raw === null || raw === undefined ? '' : raw);
        var before = chatSnapshotValue_(plan.isoDate, c);
        if (now === before) { same++; return; }
        if (now !== c.after) {
          lines.push('不會還原｜' + head + label + '之後已經被改過，現時是「' + (chatValueText_(now) || '（未填）') + '」');
          return;
        }
        fields.push({ key: c.key, label: label, before: now, after: before });
        lines.push('會還原｜' + head + label + '：「' + (chatValueText_(now) || '（未填）') + '」→「' + (chatValueText_(before) || '（未填）') + '」');
        return;
      }
      if (overrides === null) overrides = readDutyOverrideRows_(plan.isoDate).filter(function (o) { return o.ACTIVE === true; });
      var active = overrides.filter(function (o) { return dutyOverrideKey_(o.POST_ID, o.SLOT_INDEX) === dutyOverrideKey_(c.postId, c.slotIndex); })[0];
      var activeName = active ? String(active.OVERRIDE_NAME || '') : '';
      // before／after＝介面改過的名字；空字串＝跟隨職事表。
      if (activeName === c.before) { same++; return; }
      if (activeName !== c.after) {
        lines.push('不會還原｜' + head + c.label + '之後已經被改過，現時是「' + (activeName || '跟隨職事表') + '」');
        return;
      }
      dutyBack.push({ postId: c.postId, slotIndex: c.slotIndex, label: c.label, before: activeName, after: c.before });
      lines.push('會還原｜' + head + c.label + '：' + (c.before || '跟隨職事表'));
    });
  });
  row.lines = lines;
  if (fields.length + dutyBack.length === 0) {
    row.status = same > 0 && lines.length === 0 ? CHAT_STATUS_.SAME : CHAT_STATUS_.BAD;
    row.reply = row.status === CHAT_STATUS_.SAME ? '批次 ' + id + ' 的內容已經是還原之後的樣子' : '批次 ' + id + ' 沒有可以還原的改動';
    return;
  }
  row.status = CHAT_STATUS_.READY;
  row.reply = '還原批次 ' + id + '：' + (fields.length + dutyBack.length) + ' 項';
  row.change = { fields: fields, dutyBack: dutyBack };
}

/**
 * 用途：一項欄位改動之前的值：優先取自每週版本記錄，讀不到就用紀錄內的值。
 * Args:
 *   isoDate {string}　change {{key:string, before:string, snapshotId:string}}
 * Returns:
 *   {string}
 */
function chatSnapshotValue_(isoDate, change) {
  if (change.snapshotId) {
    try {
      var group = groupWeekSnapshots_(readSheet_(SHEETS.WEEK_SNAPSHOTS), isoDate).filter(function (g) { return g.snapshotId === change.snapshotId; })[0];
      var week = group ? (parseWeekSnapshotGroup_(group).week || {}) : {};
      if (Object.prototype.hasOwnProperty.call(week, change.key)) return String(week[change.key] === null ? '' : week[change.key]);
    } catch (err) {
      // 版本讀不到（被截斷或人手改過）：用紀錄內的值。
    }
  }
  return change.before;
}

/**
 * 用途：同一批內互相矛盾的行：同一欄寫了兩次、還原和其他更改放在同一批。純函式（只改 `rows` 的狀態）。
 * Args:
 *   rows {Object[]}
 * Returns:
 *   {void}
 */
function refuseChatClashes_(rows) {
  var A = CHAT_ACTIONS_;
  function live(r) { return r.status === CHAT_STATUS_.READY || r.status === CHAT_STATUS_.SAME; }
  function clash(list, reply) { list.forEach(function (r) { r.status = CHAT_STATUS_.CONFLICT; r.reply = reply; r.change = null; }); }
  var byField = {};
  rows.filter(function (r) { return r.action === A.FILL && live(r); }).forEach(function (r) {
    var key = chatKey_(r.fields[CHAT_FIELDS_.TARGET]);
    (byField[key] = byField[key] || []).push(r);
  });
  Object.keys(byField).forEach(function (key) {
    var list = byField[key];
    if (list.length > 1) clash(list, '同一批內，第 ' + list.map(function (r) { return r.no; }).join('、') + ' 行寫了同一個欄位，不知道以哪一行為準');
  });
  [A.ROSTER, A.MAIL].forEach(function (action) {
    var list = rows.filter(function (r) { return r.action === action && live(r); });
    if (list.length > 1) clash(list, '同一批內，「' + action + '」寫了多過一次');
  });
  var restores = rows.filter(function (r) { return r.action === A.RESTORE && live(r); });
  var writes = rows.filter(function (r) { return (r.action === A.FILL || r.action === A.ROSTER) && live(r); });
  if (restores.length > 1 || (restores.length > 0 && writes.length > 0)) {
    clash(restores.concat(writes), '「還原批次」要自己一批，不可以和其他更改放在同一批');
  }
}

/**
 * 用途：「查詢主日」「查詢欠缺」的答案。**只讀。**
 * Args:
 *   isoDate {string}　action {string}
 * Returns:
 *   {string[]}
 */
function answerChatQuery_(isoDate, action) {
  var model = withRosterCacheMode_(ROSTER_CACHE_MODES_.USE, function () { return withReadSheetMemo_(function () { return buildBulletinModel_(isoDate); }); });
  if (action === CHAT_ACTIONS_.QUERY_MISSING) return chatMissingLines_(model);
  return chatWeekContentLines_(model, readChatWeek_(isoDate).row, CHAT_MAX_VALUE_CHARS_).concat(chatMissingLines_(model));
}

/**
 * 用途：欠缺項目（與填寫介面的待填清單同一份 `missing`，人數合併成一行）。純函式。
 * Args:
 *   model {Object} `buildBulletinModel_()` 的結果。
 * Returns:
 *   {string[]}
 */
function chatMissingLines_(model) {
  var split = missingSplitForWebApp_(model.missing || []).panel;
  function names(list) { return list.map(function (m) { return m.label + (m.cellCount ? '（' + m.cellCount + ' 格）' : ''); }).join('、') || '沒有'; }
  return ['欠缺=' + names(split.required), '通常空白而未填=' + names(split.optional)];
}

/**
 * 用途：一個主日的內容，每行「欄位=內容」。與草稿預覽同一份資料（`buildPreviewData_()`），所以只有週報本身會印出的內容；
 *   另加可以填寫的欄位現時的值。不用橫向大表：AI 會看錯欄。純函式。
 *   ⚠️ 可以填寫的欄位一律用工作表的原值（`weekRow`），不用資料模型的值：模型會帶入預設序樂、職事表的獻花，
 *      用來寫「原本=」就會和工作表不同。
 * Args:
 *   model {Object}　weekRow {Object} `BulletinWeeks` 那一行。　maxChars {number} 每一項最多多少字，超過就截短並寫明。
 * Returns:
 *   {string[]}
 */
function chatWeekContentLines_(model, weekRow, maxChars) {
  function clip(value) {
    var t = chatValueText_(value);
    return t.length > maxChars ? t.slice(0, maxChars) + '……（已截短）' : t;
  }
  var lines = [];
  var blank = [];
  var week = model.weekFields || {};
  chatFillFieldDefs_().forEach(function (d) {
    if (d.baptismOnly && model.isBaptismSunday !== true) return;
    var value = clip((weekRow || {})[d.key]);
    var printed = clip(week[d.key]);
    if (value) lines.push(d.label + '=' + value);
    else blank.push(d.label + (printed ? '（會印「' + printed + '」）' : ''));
  });
  if (blank.length) lines.push('可以填寫而未填=' + blank.join('、'));
  var fixed = webAppWeekFieldLabels_();
  specialServiceUiWorshipKeys_().forEach(function (key) { lines.push((fixed[key] || key) + '=' + (clip(week[key]) || '（未填）')); });
  buildPreviewData_(model, {}).sections.forEach(function (s) {
    if (s.title === '崇拜程序' || s.title === '獻花') return;          // 上面已經有；相同的資料只寫一次。
    if (s.kind === 'PAIRS') {
      var pairs = s.rows.filter(function (r) { return String(r[1] || '').trim() !== ''; });
      if (pairs.length) lines.push(s.title + '=' + pairs.map(function (r) { return r[0] + '：' + clip(r[1]); }).join('；'));
      return;
    }
    if (s.kind === 'LIST') {
      s.items.forEach(function (item, i) { if (String(item || '').trim()) lines.push(s.title + ' ' + (i + 1) + '=' + clip(item)); });
      return;
    }
    s.rows.forEach(function (r) {
      var cells = [];
      r.slice(1).forEach(function (v, i) {
        if (String(v || '').trim()) cells.push((s.columns[i + 1] ? s.columns[i + 1] + '：' : '') + clip(v));
      });
      if (cells.length) lines.push(s.title + '－' + clip(r[0]) + '=' + cells.join('；'));
    });
    (s.notes || []).forEach(function (n) { lines.push(s.title + '附註=' + clip(n)); });
  });
  return lines;
}
