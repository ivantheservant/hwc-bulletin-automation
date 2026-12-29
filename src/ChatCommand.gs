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

/** 收到就拒絕的動作：動作名稱含這些字眼（只可以由管理員做，或者屬於另一個系統）。 */
var CHAT_REFUSED_ACTION_WORDS_ = ['封存', '設定', '權限', '觸發', '初始化', '內容表', '職事表', '季度', 'config'];

/** 系統內部格式，不可以直接填寫；要用「排列次序」「移除項目」「放回項目」「加入程序」。 */
var CHAT_EXCLUDED_WEEK_KEYS_ = ['PROGRAM_EDITS', 'LIST_ARRANGEMENT'];

/** 代表「空白」的寫法。 */
var CHAT_BLANK_WORDS_ = ['留空', '未填', '空白', '（未填）', '(未填)', '沒有'];

/** 一格最多多少字。 */
var CHAT_MAX_VALUE_CHARS_ = 2000;

/**
 * 用途：可以經指令填寫的欄位。由填寫介面的欄位清單推算，不另抄一份。
 * Args:
 *   weekRow {Object=} 那一期的資料列：特別崇拜多三欄可以填（讀經經文、證道講題、回應詩歌）。省略＝主日。
 * Returns:
 *   {{key:string, label:string, baptismOnly:boolean}[]}
 */
function chatFillFieldDefs_(weekRow) {
  var labels = webAppWeekFieldLabels_();
  var baptism = baptismBoxFieldKeys_();
  return webAppEditableWeekFieldKeys_({ specialService: isSpecialServiceRow_(weekRow || {}) }).filter(function (key) { return CHAT_EXCLUDED_WEEK_KEYS_.indexOf(key) === -1; })
    .map(function (key) { return { key: key, label: labels[key] || key, baptismOnly: baptism.indexOf(key) !== -1 }; });
}

/**
 * 用途：不可以經指令填寫的欄位名稱 → 原因。
 * Args: （無）
 * Returns:
 *   {Object<string,string>} 鍵是 `chatNameKey_()` 之後的名稱。
 */
function chatClosedFieldReasons_() {
  var out = {};
  var sheetReason = '這一項的資料來源是內容表，不經指令填寫；請在內容表填寫，系統會自動匯入';
  var labels = webAppWeekFieldLabels_();
  contentSheetOwnedWeekKeys_().forEach(function (key) { out[chatNameKey_(labels[key] || key)] = sheetReason; });
  contentSheetOwnedListTypes_().forEach(function (type) { out[chatNameKey_(CONTENT_SHEET_READONLY_LABELS[type] || type)] = sheetReason; });
  ['家事報告', '代禱事項', '代禱', '團契', '團契聚會', '本週團契聚會', '奉獻', '財政', '財政報告', '月度財政報告', '人數', '崇拜人數', '上週崇拜人數', '讀經', '講題', '回應詩']
    .forEach(function (name) { out[chatNameKey_(name)] = sheetReason; });
  CHAT_EXCLUDED_WEEK_KEYS_.forEach(function (key) { out[chatNameKey_(labels[key] || key)] = '要用「排列次序」「移除項目」「放回項目」或「加入程序」'; });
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
 *   {{isoDate:string, found:boolean, missing:boolean, problem:string, writeBlock:string, row:Object}}
 *     `missing`＝那一日未有週報（或者特別崇拜已取消），只可以「建立特別崇拜」；`problem`＝整批都不可以做的原因；`writeBlock`＝只可以查詢、不可以更改的原因。
 */
function readChatWeek_(isoDate) {
  var row = findBulletinWeekRow_(readSheet_(SHEETS.BULLETIN_WEEKS), isoDate);
  var out = { isoDate: isoDate, found: Boolean(row), missing: false, problem: '', writeBlock: '', row: row || {} };
  var sandboxQuarter = String(getConfig_(CONFIG_KEYS.SELFTEST_QUARTER_ID, '') || '').trim();
  if (!row || (sandboxQuarter && String(row.QUARTER_ID || '').trim() === sandboxQuarter)) {
    out.found = false;
    out.missing = !row;
    out.problem = '系統沒有 ' + isoDate + ' 這一期週報';
    return out;
  }
  if (isCancelledSpecialServiceRow_(row)) {
    out.missing = true;
    out.problem = isoDate + ' 的特別崇拜已經取消；要恢復請用「' + CHAT_ACTIONS_.SPECIAL_ADD + '」';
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
      out.error = twin.STATUS === CHAT_STATUS_.RUNNING || twin.STATUS === CHAT_STATUS_.BROKEN
        ? '這一批在 ' + twin.UPDATED_AT + ' 已經開始執行（批次 ' + twin.BATCH_ID + '），但未完成，可能已經做了一部分，所以沒有再執行。請先用「' + CHAT_ACTIONS_.QUERY_WEEK + '」核對，未做的才用新的批次編號再提交'
        : '這一批已經在 ' + twin.UPDATED_AT + ' 處理過（批次 ' + twin.BATCH_ID + '，' + twin.STATUS + '），沒有再執行。真的要再做一次，請用新的批次編號';
    }
  }
  if (!out.error) {
    out.week = readChatWeek_(batch.isoDate);
    // 未有週報的日子只可以建立特別崇拜；同一批的其他行會逐行寫明原因。
    var creating = out.week.missing && out.rows.some(function (r) { return r.action === CHAT_ACTIONS_.SPECIAL_ADD; });
    out.error = creating ? '' : out.week.problem;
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
  });
  refuseChatClashes_(out.rows);
  finishChatArrange_(out);
  out.rows.forEach(noteChatConfirm_); });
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
  var F = CHAT_FIELDS_;
  var specs = chatActionSpecs_();
  var spec = specs[row.action];
  if (!spec) {
    var action = chatNameKey_(row.action);
    var refused = CHAT_REFUSED_ACTION_WORDS_.some(function (w) { return action.indexOf(w) !== -1; });
    badChatRow_(row, refused ? '「' + row.action + '」不可以經指令做，請使用填寫介面，或者聯絡系統管理員'
      : '不認識「' + row.action + '」這個動作；可以用的動作：' + Object.keys(specs).join('、'));
    return;
  }
  if (row.parseError) { badChatRow_(row, row.parseError); return; }
  if (plan.week.missing && !spec.noWeek) { badChatRow_(row, plan.week.problem); return; }
  if (spec.edits && plan.week.writeBlock) { badChatRow_(row, plan.week.writeBlock); return; }
  // 寫了用不着的項目，不可以靜靜不理。
  var extra = [F.POSITION, F.POSTURE, F.RECIPIENT, F.ATTACH].filter(function (k) { return row.fields[k] !== undefined && (spec.fields || []).indexOf(k) === -1; });
  if (extra.length) { badChatRow_(row, '「' + row.action + '」不可以寫「' + extra.join('」「') + '」'); return; }
  if (row.fields[F.CODE] !== undefined && spec.confirm) {
    var code = /^\D*(\d{4})\D*$/.exec(chatHalfWidth_(row.fields[F.CODE]));
    if (!code) { badChatRow_(row, '「確認碼=」要寫 4 個數字；第一次提交不用寫'); return; }
    row.code = code[1];
  }
  if (!spec.query) {
    // 一行核對時出錯（例如 Google 逾時），不可以令其他行亦做不到。
    try { spec.plan(plan, row, log); } catch (err) {
      row.change = null;
      row.op = null;
      badChatRow_(row, '核對時出錯，這一行沒有執行：' + chatReasonText_(err) + '。請稍後再提交');
    }
    return;
  }
  row.status = CHAT_STATUS_.ANSWER;
  row.reply = '結果見下面';
  if (options.answerQueries === false) return;
  try {
    row.lines = answerChatQuery_(plan.isoDate, row.action);
  } catch (err) {
    badChatRow_(row, '查詢失敗：' + chatReasonText_(err) + '。請稍後再試');
  }
}

/**
 * 用途：要確認碼的行：算出影響的摘要（執行時和發出確認碼時的影響要相同），並在回覆寫明分兩步。純函式。
 * Args:
 *   row {Object}
 * Returns:
 *   {void}
 */
function noteChatConfirm_(row) {
  var spec = chatActionSpecs_()[row.action];
  if (row.status !== CHAT_STATUS_.READY || !spec || !spec.confirm) return;
  var fields = Object.assign({}, row.fields);
  delete fields[CHAT_FIELDS_.CODE];
  delete fields[CHAT_FIELDS_.SOURCE_TEXT];
  if (row.action === CHAT_ACTIONS_.ROSTER) delete fields[CHAT_FIELDS_.CONTENT];
  row.impact = chatHash_(JSON.stringify([fields, row.impactKey || row.lines]));
  row.reply += '。' + (row.code ? '執行時核對確認碼' : '第一次提交只回覆影響和確認碼，不會執行');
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
  var defs = chatFillFieldDefs_(plan.week.row);
  var def = defs.filter(function (d) { return chatNameKey_(d.label) === chatNameKey_(name); })[0];
  if (!def) {
    var closed = chatClosedFieldReasons_()[chatNameKey_(name)];
    if (closed && closed.indexOf('內容表') !== -1) row.lines = chatContentSheetHint_(plan.isoDate);
    bad(closed ? '「' + name + '」' + closed
      : '沒有「' + name + '」這個欄位；可以填寫：' + defs.map(function (d) { return d.label; }).join('、'));
    return;
  }
  if (def.baptismOnly && chatPlanModel_(plan).isBaptismSunday !== true) {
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
  if (def.key === 'PROGRAM_TEMPLATE_ID') {
    if (after === '自動') after = '';
    var templates = webAppFieldOptions_().programTemplateIds.filter(Boolean);
    if (after !== '' && templates.indexOf(after) === -1) { bad('「' + def.label + '」只可以是：自動、' + templates.join('、')); return; }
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
  // 第一階段的寫法「內容=確認碼 1234」仍然接受。
  var content = row.fields[CHAT_FIELDS_.CONTENT] || '';
  if (content) {
    var m = /^(?:確認碼)?\s*[:=]?\s*(\d{4})$/.exec(chatHalfWidth_(content).trim());
    if (!m) { badChatRow_(row, '這個動作不用寫「內容=」；第二次提交請寫「確認碼=」和 4 個數字'); return; }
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
  row.reply = '會有 ' + items.length + ' 個崗位改回職事表的名字，介面改過的名字會取消';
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
  var left = 0;                                            // 改過而沒有還原的項目（已寄出的電郵、已製作的檔案不算）。
  var labels = webAppWeekFieldLabels_();
  target.slice().reverse().forEach(function (r) {
    if (r.STATUS === CHAT_STATUS_.BROKEN) {
      left++;
      lines.push('不會還原｜第 ' + r.LINE_NO + ' 行：執行到一半停止，沒有完整記錄；請用「' + CHAT_ACTIONS_.QUERY_VERSIONS + '」和「' + CHAT_ACTIONS_.RESTORE_VERSION + '」處理');
      return;
    }
    // 「失敗」而有改動記錄，即是出錯之前已經寫入。
    // 「需要處理」而有改動記錄，即是只還原了一部分的「還原批次」。
    if (r.STATUS !== CHAT_STATUS_.DONE && !((r.STATUS === CHAT_STATUS_.FAILED || r.STATUS === CHAT_STATUS_.OPEN) && r.CHANGES_JSON)) return;
    var head = '第 ' + r.LINE_NO + ' 行：';
    if (r.ACTION === CHAT_ACTIONS_.MAIL || r.ACTION === CHAT_ACTIONS_.SEND) { lines.push('不會還原｜' + head + '電郵已經寄出，不可以收回'); return; }
    if (r.ACTION === CHAT_ACTIONS_.PUBLISH) { lines.push('不會還原｜' + head + '已經發佈，不可以收回；請再發佈正確的版本'); return; }
    if (r.ACTION === CHAT_ACTIONS_.FILE) { lines.push('不會還原｜' + head + '只是製作檔案，沒有改動週報'); return; }
    if (!r.CHANGES_JSON) { left++; lines.push('不會還原｜' + head + '沒有改動記錄，請在填寫介面的「版本記錄」處理'); return; }
    var changes = null;
    try { changes = JSON.parse(r.CHANGES_JSON); } catch (err) { changes = null; }
    var readable = Array.isArray(changes) && changes.every(function (c) {
      return c && (c.type === 'WITH' || (c.type === 'FIELD' && labels[c.key]) || (c.type === 'DUTY' && c.postId));
    });
    if (!readable) { left++; lines.push('不會還原｜' + head + '改動記錄讀不到，請在填寫介面的「版本記錄」處理'); return; }
    changes.forEach(function (c) {
      if (c.type === 'WITH') return;                       // 和同一批另一行一併記錄。
      if (c.type === 'FIELD') {
        var label = labels[c.key] || c.key;
        var raw = plan.week.row[c.key];
        var now = String(raw === null || raw === undefined ? '' : raw);
        var before = chatSnapshotValue_(plan.isoDate, c);
        if (now === before) { same++; return; }
        if (now !== c.after) {
          left++;
          lines.push('不會還原｜' + head + label + '之後已經被改過，現時是「' + (chatFieldText_(c.key, now) || '（未填）') + '」');
          return;
        }
        fields.push({ key: c.key, label: label, before: now, after: before });
        lines.push('會還原｜' + head + label + '：「' + (chatFieldText_(c.key, now) || '（未填）') + '」→「' + (chatFieldText_(c.key, before) || '（未填）') + '」');
        return;
      }
      // 「下週」的崗位記在下一個主日：那一個主日已經發佈或封存就不還原。
      var dutyIso = c.isoDate || plan.isoDate;
      var blocked = dutyIso === plan.isoDate ? '' : (readChatWeek_(dutyIso).problem || readChatWeek_(dutyIso).writeBlock);
      if (blocked) { left++; lines.push('不會還原｜' + head + c.label + '：' + blocked); return; }
      var activeName = chatActiveOverride_(dutyIso, c.postId, c.slotIndex);
      // before／after＝介面改過的名字；空字串＝跟隨職事表。
      if (activeName === c.before) { same++; return; }
      if (activeName !== c.after) {
        left++;
        lines.push('不會還原｜' + head + c.label + '之後已經被改過，現時是「' + (activeName || '跟隨職事表') + '」');
        return;
      }
      dutyBack.push({ postId: c.postId, slotIndex: c.slotIndex, label: c.label, isoDate: dutyIso, before: activeName, after: c.before });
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
  row.reply = '還原批次 ' + id + '：' + (fields.length + dutyBack.length) + ' 項' + (left ? '；⚠ 有 ' + left + ' 項不會還原' : '');
  row.notRestored = left;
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
 * 用途：一個欄位的值寫成給人看的文字：次序類的欄位（系統內部格式）寫成摘要，其餘照寫。純函式。
 */
function chatFieldText_(key, value) {
  return CHAT_EXCLUDED_WEEK_KEYS_.indexOf(key) !== -1 ? weekSnapshotDisplayValue_(key, value) : chatValueText_(value);
}

/**
 * 用途：同一批內互相矛盾的行：同一欄寫了兩次、同一張表排了兩次次序、要自己一批的動作和其他動作放在一起。純函式（只改狀態）。
 * Args:
 *   rows {Object[]}
 * Returns:
 *   {void}
 */
function refuseChatClashes_(rows) {
  var A = CHAT_ACTIONS_;
  var specs = chatActionSpecs_();
  function live(r) { return r.status === CHAT_STATUS_.READY || r.status === CHAT_STATUS_.SAME; }
  function clash(list, reply) { list.forEach(function (r) { r.status = CHAT_STATUS_.CONFLICT; r.reply = reply; r.change = null; r.op = null; }); }
  function numbers(list) { return list.map(function (r) { return r.no; }).join('、'); }
  function twice(list, keyOf, reply) {
    var by = {};
    list.filter(live).forEach(function (r) { var k = keyOf(r); (by[k] = by[k] || []).push(r); });
    Object.keys(by).forEach(function (k) { if (by[k].length > 1) clash(by[k], reply(by[k])); });
  }
  twice(rows.filter(function (r) { return r.action === A.FILL || r.action === A.DUTY; }), function (r) { return r.action + chatNameKey_(r.fields[CHAT_FIELDS_.TARGET]); },
    function (list) { return '同一批內，第 ' + numbers(list) + ' 行寫了同一個欄位，不知道以哪一行為準'; });
  twice(rows.filter(function (r) { return r.op && (r.op.kind === 'ORDER' || r.op.kind === 'MOVE'); }), function (r) { return r.op.type; },
    function (list) { return '同一批內，第 ' + numbers(list) + ' 行排了同一張表的次序；請合併成一行'; });
  twice(rows.filter(function (r) { return specs[r.action] && !specs[r.action].query && !specs[r.action].save; }), function (r) { return r.action; },
    function (list) { return '同一批內，「' + list[0].action + '」寫了多過一次'; });
  // 換了程序範本，程序表的編號就不同。
  var template = rows.filter(function (r) { return live(r) && r.change && r.change.key === 'PROGRAM_TEMPLATE_ID'; });
  var program = rows.filter(function (r) { return live(r) && r.op && r.op.type === 'PROGRAM'; });
  if (template.length && program.length) clash(template.concat(program), '更改程序範本和更改程序表要分兩批：先改範本，再按新的程序表排次序');
  var acting = rows.filter(function (r) { return live(r) && specs[r.action] && !specs[r.action].query; });
  var alone = acting.filter(function (r) { return specs[r.action].alone; });
  if (alone.length && acting.length > 1) clash(acting, '「' + alone[0].action + '」要自己一批，不可以和其他動作放在同一批');
}

/**
 * 用途：各個查詢動作的答案。**只讀。**
 * Args:
 *   isoDate {string}　action {string}
 * Returns:
 *   {string[]}
 */
function answerChatQuery_(isoDate, action) {
  var A = CHAT_ACTIONS_;
  if (action === A.PREVIEW) {
    var url = buildPreviewUrl_(isoDate);
    return url ? ['草稿預覽（只供閱讀，教會帳戶可以開啟）：' + url] : ['取不到預覽連結，請通知管理員'];
  }
  if (action === A.QUERY_VERSIONS) {
    var list = listWeekSnapshotsForWebApp_(isoDate).versions.slice(0, 10);
    return list.length ? list.map(function (v) { return v.createdAt + '｜' + v.reasonLabel + '｜' + v.createdBy + '｜版本編號 ' + v.snapshotId; }) : ['這個主日未有版本記錄'];
  }
  if (action === A.QUERY_PUBLISH) {
    var status = buildPublishStatusForWebApp_();
    var mine = weekSelectorPublishIndex_(readSheet_(SHEETS.PUBLISH_LOG))[isoDate];
    var notice = buildPublishWindowStatus_(isoDate, webAppTodayIso_()).notice;
    return [status.text, status.published && status.links.view ? '網站連結：' + status.links.view : '',
      isoDate + (mine === undefined ? ' 未發佈' : ' 已發佈，最新是第 ' + mine + ' 版'), notice || '這個主日現時可以發佈和寄出通知'].filter(Boolean);
  }
  if (action === A.QUERY_DIFF) {
    var diffs = buildDutyDiffNotices_(computeRosterDiff_(isoDate));
    return diffs.length ? diffs.map(function (d) {
      return d.postLabel + '：週報是「' + d.bulletinName + '」，職事表是「' + d.rosterName + '」' + (d.conflict ? '（職事表之後又改過）' : '');
    }) : ['週報的事奉名單和職事表相同'];
  }
  var model = withRosterCacheMode_(ROSTER_CACHE_MODES_.USE, function () { return withReadSheetMemo_(function () { return buildBulletinModel_(isoDate); }); });
  if (action === A.QUERY_MISSING) return chatMissingLines_(model);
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
 * 用途：一個主日的內容，每行「欄位=內容」。不用橫向大表：AI 會看錯欄。只有週報本身會印出的內容，加上這一週已移除的項目。只讀。
 *   ⚠️ 可以填寫的欄位一律用工作表的原值（`weekRow`），不用資料模型的值：模型會帶入預設序樂、職事表的獻花，
 *      用來寫「原本=」就會和工作表不同。事奉人員同樣寫原本的名字（不加尊稱）。
 *   程序表和三張清單帶編號和「次序碼」，排次序、移除、放回時要用。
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
  var row = weekRow || {};
  var week = model.weekFields || {};
  var defs = chatFillFieldDefs_(row);
  defs.forEach(function (d) {
    if (d.baptismOnly && model.isBaptismSunday !== true) return;
    var value = clip(row[d.key]);
    var printed = clip(week[d.key]);
    if (value) lines.push(d.label + '=' + value);
    else if (d.key === 'PROGRAM_TEMPLATE_ID') lines.push(d.label + '=自動（' + (model.templateId || '未定') + '）');
    else blank.push(d.label + (printed ? '（會印「' + printed + '」）' : ''));
  });
  if (blank.length) lines.push('可以填寫而未填=' + blank.join('、'));
  var fixed = webAppWeekFieldLabels_();
  specialServiceUiWorshipKeys_().forEach(function (key) {
    if (!defs.some(function (d) { return d.key === key; })) lines.push((fixed[key] || key) + '=' + (clip(week[key]) || '（未填）'));
  });

  var slots = chatDutySlots_(model);
  if (slots.length) {
    lines.push('事奉人員=' + slots.map(function (s) { return s.slotName + '：' + (s.now || '（未排定）'); }).join('；'));
  }
  var lists = chatArrangedLists_(model.isoDate, row);
  var program = chatArrangeView_('PROGRAM', model, lists);
  lines.push(program.title + '（次序碼 ' + program.code + '）=' + chatArrangeItemLines_(program.items).join('；'));
  arrangeableListTypes_().forEach(function (type) {
    var view = chatArrangeView_(type, model, lists);
    if (view.items.length === 0) return;
    lines.push(view.title + '次序碼=' + view.code);
    view.items.forEach(function (item, i) { lines.push(view.title + ' ' + (i + 1) + (item.hidden ? '（這一週已移除）' : '') + '=' + clip(item.label)); });
  });

  // 餘下的表（人數、財政報告）與草稿預覽同一份資料；上面已有的不再寫。
  buildPreviewData_(model, {}).sections.filter(function (s) { return s.kind === 'TABLE' && s.title !== '崇拜程序' && s.title !== '本週團契聚會'; }).forEach(function (s) {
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
