/**
 * Trigger.gs
 *
 * 每週自動寄送的時間觸發器：入口函式 `weeklyBulletinSendTrigger_()`，以及
 * 三個選單（安裝／移除／查看狀態）。**觸發器一律要幹事自己在選單撳
 * 「安裝自動寄送觸發器」才會建立**——不會有任何程式碼自動幫你裝上。
 *
 * ⚠️ Apps Script 的時間觸發器**不保證準時**：`atHour()` 只指定小時，`nearMinute()` 指定
 * 「大約第幾分鐘」，實際執行時間在指定分鐘的**前後 15 分鐘**之內。R-059（2026-11-17）起
 * 兩個時間觸發器（星期一寄送、每日自動建立季度）都帶 `nearMinute(SEND_MINUTE)`；
 * 以前只有小時，Config `SEND_MINUTE` 只是顯示用，實際執行時間在該小時內任何時候。
 * 這件事在安裝對話框與 `docs/幹事操作說明.md` 都要講清楚，不要讓人以為是準時執行。
 */

'use strict';

/** 讓「安裝自動寄送觸發器」對話框顯示中文星期幾用。 */
var WEEKDAY_LABELS_ = Object.freeze({
  SUNDAY: '日', MONDAY: '一', TUESDAY: '二', WEDNESDAY: '三',
  THURSDAY: '四', FRIDAY: '五', SATURDAY: '六'
});

/** 獨立審查 A-06：「這一次自動寄送已由某次執行負責」的指令碼屬性鍵前綴（兩個帳戶共用同一份屬性）。 */
var SEND_CLAIM_PREFIX_ = 'SEND_CLAIM_';

/** 登記的有效期：星期一寄的主日在七日之內，八日之後的登記已經沒有作用。 */
var SEND_CLAIM_TTL_MS_ = 8 * 24 * 3600 * 1000;

/** 登記時最多等指令碼鎖多久（毫秒）。 */
var SEND_CLAIM_LOCK_WAIT_MS_ = 60000;

/**
 * 用途：獨立審查 A-06：自動寄信之前，在指令碼鎖之內登記「這一次由本次執行負責」。兩個帳戶各自安裝了觸發器時，
 *   只有第一個登記到。試行與正式分開登記；順手清除過期的登記。鎖只在登記時拿着，寄信期間不拿。
 *   拿不到鎖或者讀寫不到登記時回 `claimed:false`——寧可漏寄（管理員摘要會講、可以用選單補寄），
 *   也不要重寄（寄出了收不回）。
 * Args:
 *   kind {string} 哪一種寄送（`'WEEKLY'`、`'ADMIN_DIGEST'`）。
 *   dateIso {string} 星期一流程是目標主日；管理員摘要是當日。
 *   dryRun {boolean} 是不是試行。
 *   nowMs {number} 現在（毫秒）。
 * Returns:
 *   {{claimed:boolean, reason:string, message:string}} `reason`：`OK`／`ALREADY`（已有有效登記）／
 *     `LOCK_BUSY`／`ERROR`。
 * Raises:
 *   （無）
 */
function claimScheduledSend_(kind, dateIso, dryRun, nowMs) {
  var key = sendClaimKey_(kind, dateIso, dryRun);
  try {
    return withScriptLock_('claimScheduledSend_', SEND_CLAIM_LOCK_WAIT_MS_, function () {
      var props = PropertiesService.getScriptProperties();
      var existing = props.getProperty(key);
      if (existing && nowMs - Number(existing) < SEND_CLAIM_TTL_MS_) {
        return { claimed: false, reason: 'ALREADY', message: '' };
      }
      props.setProperty(key, String(nowMs));
      removeExpiredSendClaims_(props, nowMs);
      return { claimed: true, reason: 'OK', message: '' };
    }, function () {
      return { claimed: false, reason: 'LOCK_BUSY', message: '等了 ' + (SEND_CLAIM_LOCK_WAIT_MS_ / 1000) + ' 秒仍拿不到指令碼鎖。' };
    });
  } catch (err) {
    return { claimed: false, reason: 'ERROR', message: (err && err.message) ? err.message : String(err) };
  }
}

/** 登記用的指令碼屬性鍵。純函式。 */
function sendClaimKey_(kind, dateIso, dryRun) {
  return SEND_CLAIM_PREFIX_ + kind + '_' + (dryRun ? 'DRY' : 'LIVE') + '_' + dateIso;
}

/** 清除過期的登記。只是整理工作：失敗不影響寄送（下一次登記再清）。 */
function removeExpiredSendClaims_(props, nowMs) {
  try {
    var all = props.getProperties();
    Object.keys(all).forEach(function (k) {
      if (k.indexOf(SEND_CLAIM_PREFIX_) === 0 && !(nowMs - Number(all[k]) < SEND_CLAIM_TTL_MS_)) props.deleteProperty(k);
    });
  } catch (err) {
    // 清不到不要緊：過期的登記在 claimScheduledSend_() 內本來就當作沒有。
  }
}

/** 撤回登記（只在確定一封都沒有寄出時用）。撤不回不要緊：最多當日不再重試。 */
function releaseScheduledSend_(kind, dateIso, dryRun) {
  try {
    PropertiesService.getScriptProperties().deleteProperty(sendClaimKey_(kind, dateIso, dryRun));
  } catch (err) {
    // 撤不回就保留登記。
  }
}

/**
 * 用途：觸發器**唯一**會呼叫的入口函式。目標主日＝**真正的今日**之後（含今日）最近的一個星期日
 *   （`weeklyTriggerTargetSunday_()`）。那一期已經**真的寄過**（SendLog 有非試行的 SENT）就記一筆
 *   AuditLog、不寄草稿預覽信亦不寄週報，**不會**改寄再下一期。算不出就記一筆 `ErrorLog` 並結束。
 *   v3 重測（2026-10-27，獨立審查）：以前用 `resolveNextSendSundayIso_()`，那一期寄過就順延一週——同一個
 *   星期一跑第二次（例如移交之後兩個帳戶各有一個觸發器），或者上星期有人用選單真的試寄了這一期，
 *   星期一就會提早 13 日把再下一期寄給全部收件人。
 *   整個函式包 try/catch，任何失敗都寫 `ErrorLog`（`SOURCE='TRIGGER'`）
 *   而不是讓例外無聲無息地消失在觸發器的執行紀錄裡。
 * Args: （無，時間觸發器固定簽章：沒有參數）
 * Returns:
 *   {void}
 */
function weeklyBulletinSendTrigger_() {
  try {
    // ⚠️ 目標主日經 weeklyTriggerTargetSunday_()（數星期幾，不是加天數）。舊版是「今日 ＋
    //    SEND_TARGET_OFFSET_DAYS 天」，那條算式只在觸發日是星期一時才落在星期日（事故三十）；
    //    之後改用 resolveNextSendSundayIso_()，寄過就順延一週，會提早寄出再下一期（v3 重測獨立審查）。
    var schedule = weeklyTriggerTargetSunday_();
    var todayIso = schedule.todayIso;
    var targetIso = schedule.isoDate;

    if (!schedule.ok) {
      appendErrorLog_({
        source: ERROR_LOG_SOURCE.TRIGGER,
        functionName: 'weeklyBulletinSendTrigger_',
        errorCode: 'NEXT_SUNDAY_UNRESOLVED',
        message: schedule.reason + '　直接結束，不寄送任何郵件。'
      });
      return;
    }

    // ⚠️ 這道檢查現在**應該永遠不會觸發**（算法本身保證是星期日）。
    //    保留它是因為「目標日不是星期日就寄出去」的代價太大：寧可多一道
    //    永遠綠的檢查，也不要哪一日算法被改壞而無聲寄錯。
    if (!isIsoDateSunday_(targetIso)) {
      appendErrorLog_({
        source: ERROR_LOG_SOURCE.TRIGGER,
        functionName: 'weeklyBulletinSendTrigger_',
        errorCode: 'TARGET_NOT_SUNDAY',
        message: '算出來的目標日期（' + targetIso + '，今天 ' + todayIso
          + '）不是星期日，不猜測正確日期，直接結束，不寄送任何郵件。'
          + '這代表 weeklyTriggerTargetSunday_()／nextSundayOnOrAfter_() 被改壞了。'
      });
      return;
    }

    // 獨立審查 A-06：寄任何信之前先登記。另一個帳戶的觸發器（或重複執行）登記不到，就甚麼都不寄。
    var claim = claimScheduledSend_('WEEKLY', targetIso, isDryRun_(), new Date().getTime());
    if (!claim.claimed) {
      if (claim.reason === 'ALREADY') {
        // 不可以用 WEEKLY_SEND_SKIPPED：管理員摘要會當成流程已執行，掩蓋第一次執行中途失敗。
        appendAuditLog_({
          action: 'WEEKLY_SEND_DUPLICATE', sheetName: SHEETS.SEND_LOG, rowKey: targetIso,
          notes: '星期一自動寄送：' + targetIso + ' 已由另一次執行負責（例如兩個帳戶各安裝了觸發器），'
            + '這一次不寄任何郵件。今日 ' + todayIso + '。'
        });
        return;
      }
      appendErrorLog_({
        source: ERROR_LOG_SOURCE.TRIGGER, functionName: 'weeklyBulletinSendTrigger_',
        errorCode: 'WEEKLY_SEND_CLAIM_FAILED',
        message: '星期一自動寄送（' + targetIso + '）登記不到，為免重複寄出，這一次不寄任何郵件：' + claim.message
          + '　請確認沒有寄出之後，按選單「試寄星期一草稿預覽信」補寄。'
      });
      return;
    }

    // 先跑一次職事表分歧提醒，再寄週報。包一層 try/catch——提醒信本身
    // 失敗（例如收件人清單有問題）不應該連累週報寄不出去，那是兩件
    // 獨立的事；失敗記一筆 ErrorLog 就好。
    try {
      // 2026-11-04（Ivan）：分歧在填寫介面頂部「衝突」已經會提示，預設不寄提醒信。
      if (normalizeBoolean_(getConfig_(CONFIG_KEYS.CONFLICT_NOTICE_EMAIL_ENABLED, 'FALSE')) === true) {
        sendConflictNoticeIfNeeded_(targetIso);
      }
    } catch (noticeErr) {
      appendErrorLog_({
        source: ERROR_LOG_SOURCE.TRIGGER,
        functionName: 'weeklyBulletinSendTrigger_/sendConflictNoticeIfNeeded_',
        errorCode: (noticeErr && noticeErr.code) || 'ERROR',
        message: (noticeErr && noticeErr.message) ? noticeErr.message : String(noticeErr),
        detail: buildErrorDetail_(noticeErr, { argsSummary: 'isoDate=' + targetIso })
      });
    }

    // 內容表 v2：季度填寫表已停用，這裏不再自動建立 Fill_ 與寄出季度填寫邀請（第八輪的
    // autoCreateNextQuarterFillGrids_()）。新季度的準備改由下面的內容表那一步做。

    // R-015：新季度快到（距離第一個主日少於 CONTENT_SHEET_INVITE_LEAD_DAYS）
    // 而且未寄過內容表邀請的話，自動建立內容表並寄出。同樣包一層 try/catch
    // ——這件事失敗不應該連累週報寄送。
    try {
      autoCreateContentSheetsForUpcomingQuarters_();
    } catch (contentErr) {
      appendErrorLog_({
        source: ERROR_LOG_SOURCE.TRIGGER,
        functionName: 'weeklyBulletinSendTrigger_/autoCreateContentSheetsForUpcomingQuarters_',
        errorCode: (contentErr && contentErr.code) || 'ERROR',
        message: (contentErr && contentErr.message) ? contentErr.message : String(contentErr),
        detail: buildErrorDetail_(contentErr)
      });
    }

    // 內容表 v2：講員表格已停用，星期一不再刷新它的日期選項（第二批階段 3 的那一步）。

    // R-035：順手整理舊季度（封存超出保留範圍那幾季）。包一層 try/catch
    //    ——整理失敗不應該連累寄週報，那是兩件獨立的事。
    //
    // ⚠️ 這裏**刻意不 force**：有「未發佈但有內容」的季度就略過並記
    //    ErrorLog，等人手撳選單確認。自動流程不應該替使用者決定
    //    「那一季可以收起了」——那是判斷，不是規則。
    try {
      var retentionResult = runQuarterRetention_({});
      // R-035 修正（2026-11-17）：算不出今日所在的季度時一季都不封存，一定要講出來（不可以靜靜當作沒有事）。
      if (retentionResult.reason) {
        appendErrorLog_({
          source: ERROR_LOG_SOURCE.TRIGGER,
          functionName: 'weeklyBulletinSendTrigger_/runQuarterRetention_',
          errorCode: 'RETENTION_NO_CURRENT_QUARTER',
          message: retentionResult.reason
        });
      }
      var blockedQuarters = retentionResult.skipped.filter(function (s) {
        return s.reason === 'HAS_UNPUBLISHED_WORK';
      });
      if (blockedQuarters.length > 0) {
        appendErrorLog_({
          source: ERROR_LOG_SOURCE.TRIGGER,
          functionName: 'weeklyBulletinSendTrigger_/runQuarterRetention_',
          errorCode: 'RETENTION_NEEDS_CONFIRMATION',
          message: '有 ' + blockedQuarters.length + ' 季未封存，因為仍然有未發佈而且有內容的主日：'
            + blockedQuarters.map(function (s) { return s.quarterId; }).join('、')
            + '　請按選單「立即整理舊季度（封存，不刪資料）」人手確認。'
        });
      }
    } catch (retentionErr) {
      appendErrorLog_({
        source: ERROR_LOG_SOURCE.TRIGGER,
        functionName: 'weeklyBulletinSendTrigger_/runQuarterRetention_',
        errorCode: (retentionErr && retentionErr.code) || 'ERROR',
        message: (retentionErr && retentionErr.message) ? retentionErr.message : String(retentionErr),
        detail: buildErrorDetail_(retentionErr)
      });
    }

    // v3 重測（獨立審查）：這一期已經真的寄過 → 草稿預覽信與週報都不再寄，亦不改寄再下一期。
    if (schedule.alreadySent) {
      appendAuditLog_({
        action: 'WEEKLY_SEND_SKIPPED', sheetName: SHEETS.SEND_LOG, rowKey: targetIso,
        notes: '星期一自動寄送：' + targetIso + ' 這一期 SendLog 已經有正式寄出（SENT）的紀錄，'
          + '這一次不再寄草稿預覽信與週報（不會提早改寄再下一期）。今日 ' + todayIso + '。'
      });
      return;
    }

    // 2026-10-28（Ivan 測試結果 B）：寄出之前先由內容表自動匯入這一期（有改動才寫；失敗只記 ErrorLog，
    //    照樣寄出現有內容）。與填寫介面載入同一支 autoImportContentForWeek_()。
    autoImportContentForWeek_(targetIso, 'TRIGGER');

    // R-033：草稿預覽連結。包一層 try/catch——預覽寄不到不應該連累週報，
    //    那是兩件獨立的事；失敗記一筆 ErrorLog 就好。
    try {
      var previewResult = sendPreviewNotice_(targetIso);
      if (!previewResult.sent && previewResult.reason !== 'DISABLED') {
        appendErrorLog_({
          source: ERROR_LOG_SOURCE.TRIGGER,
          functionName: 'weeklyBulletinSendTrigger_/sendPreviewNotice_',
          errorCode: previewResult.reason,
          message: previewResult.message
        });
      }
    } catch (previewErr) {
      appendErrorLog_({
        source: ERROR_LOG_SOURCE.TRIGGER,
        functionName: 'weeklyBulletinSendTrigger_/sendPreviewNotice_',
        errorCode: (previewErr && previewErr.code) || 'ERROR',
        message: (previewErr && previewErr.message) ? previewErr.message : String(previewErr),
        detail: buildErrorDetail_(previewErr, { argsSummary: 'isoDate=' + targetIso })
      });
    }

    // 2026-10-30（Ivan）：星期一只寄草稿預覽連結＋內容表連結；週報正文（連 Word 附件）預設不再自動寄，
    //    定稿由幹事按「發佈」寄出通知。Config WEEKLY_SEND_BULLETIN=TRUE 回復舊做法。
    if (normalizeBoolean_(getConfig_(CONFIG_KEYS.WEEKLY_SEND_BULLETIN, 'FALSE')) !== true) {
      appendAuditLog_({
        action: 'WEEKLY_SEND_BULLETIN_SKIPPED', sheetName: SHEETS.SEND_LOG, rowKey: targetIso,
        notes: '星期一自動流程：只寄草稿預覽連結與內容表連結；Config ' + CONFIG_KEYS.WEEKLY_SEND_BULLETIN
          + ' 不是 TRUE，所以不寄週報正文。今日 ' + todayIso + '。'
      });
      return;
    }
    sendBulletinForDate_(targetIso, {});
  } catch (err) {
    appendErrorLog_({
      source: ERROR_LOG_SOURCE.TRIGGER,
      functionName: 'weeklyBulletinSendTrigger_',
      errorCode: (err && err.code) || 'ERROR',
      message: (err && err.message) ? err.message : String(err),
      detail: buildErrorDetail_(err)
    });
  }
}

/**
 * 用途：星期一觸發器的目標主日：**真正的今日**（Config `SYS_TIMEZONE`；不看模擬今日）之後（含今日）最近的
 *   一個星期日，並講明那一期是否已經真的寄過。**不會**順延到再下一期（見 `weeklyBulletinSendTrigger_()`）。
 * Args:
 *   options {{todayIso?:string, sentIsoList?:string[]}=} 測試用的注入點；正式流程不傳。
 * Returns:
 *   {{ok:boolean, todayIso:string, isoDate:string, alreadySent:boolean, reason:string}}
 * Raises:
 *   （無：讀不到日期改回 `ok:false` 加原因）
 */
function weeklyTriggerTargetSunday_(options) {
  var opts = options || {};
  var todayIso = opts.todayIso;
  if (!todayIso) {
    try {
      todayIso = Utilities.formatDate(new Date(), getConfig_(CONFIG_KEYS.SYS_TIMEZONE, 'Pacific/Auckland'), 'yyyy-MM-dd');
    } catch (err) {
      return { ok: false, todayIso: '', isoDate: '', alreadySent: false,
        reason: '讀不到今日日期（Config SYS_TIMEZONE 可能有誤）：' + ((err && err.message) ? err.message : String(err)) };
    }
  }
  var sunday = nextSundayOnOrAfter_(todayIso);
  if (!sunday) {
    return { ok: false, todayIso: todayIso, isoDate: '', alreadySent: false,
      reason: '今日日期不是合法的 yyyy-MM-dd：' + JSON.stringify(todayIso) };
  }
  var sent = opts.sentIsoList;
  if (!sent) {
    try {
      sent = readSentBulletinSundays_({ strict: true });
    } catch (sendLogErr) {
      return { ok: false, todayIso: todayIso, isoDate: '', alreadySent: false,
        reason: '讀不到 SendLog，不知道 ' + sunday + ' 這一期有沒有寄過，為免重寄：'
          + ((sendLogErr && sendLogErr.message) ? sendLogErr.message : String(sendLogErr)) };
    }
  }
  return { ok: true, todayIso: todayIso, isoDate: sunday, alreadySent: sent.indexOf(sunday) !== -1, reason: '' };
}

/**
 * 用途：把一個 `yyyy-MM-dd` 日期字串加減指定天數，回傳新的
 *   `yyyy-MM-dd` 字串。純函式。
 * Args:
 *   isoDate {string} 原日期，yyyy-MM-dd。
 *   days {number} 要加的天數，可以是負數。
 * Returns:
 *   {string}
 * Raises:
 *   Error 如果 `isoDate` 不是合法的 yyyy-MM-dd（`normalizeDate_()` 原樣拋出）。
 */
function addDaysToIsoDate_(isoDate, days) {
  var d = normalizeDate_(isoDate);
  var result = new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
  return formatIsoDate_(result);
}

/**
 * 用途：判斷一個 `yyyy-MM-dd` 日期字串是不是星期日。純函式。
 * Args:
 *   isoDate {string} yyyy-MM-dd。
 * Returns:
 *   {boolean}
 * Raises:
 *   Error 如果 `isoDate` 不是合法的 yyyy-MM-dd（`normalizeDate_()` 原樣拋出）。
 */
function isIsoDateSunday_(isoDate) {
  var d = normalizeDate_(isoDate);
  return d.getDay() === 0;
}

/**
 * 用途：刪除全部指向 `weeklyBulletinSendTrigger_` 的既有觸發器。
 * Args: （無）
 * Returns:
 *   {number} 刪除的觸發器數量。
 */
function removeAllSendTriggers_() {
  var triggers = ScriptApp.getProjectTriggers();
  var removed = 0;
  triggers.forEach(function (t) {
    // v3：每日自動建立季度的觸發器與自動寄送一齊安裝、一齊移除。
    var handler = t.getHandlerFunction();
    // 2026-10-30：內容表自動同步（每 N 分鐘）亦一齊安裝、一齊移除。
    if (handler === 'weeklyBulletinSendTrigger_' || handler === 'dailyQuarterAutoCreateTrigger_'
      || handler === 'contentAutoSyncTrigger_') {
      ScriptApp.deleteTrigger(t);
      removed++;
    }
  });
  return removed;
}

/**
 * 用途：把 Config 的 `SEND_WEEKDAY`（例如 `'MONDAY'`）轉成
 *   `ScriptApp.WeekDay` 列舉值。
 * Args:
 *   weekdayName {string} Config `SEND_WEEKDAY` 的原始值。
 * Returns:
 *   {*} `ScriptApp.WeekDay` 的其中一個值。
 * Raises:
 *   Error 如果不是合法的星期幾英文全大寫名稱。
 */
function resolveScriptAppWeekDay_(weekdayName) {
  var key = String(weekdayName || '').trim().toUpperCase();
  var value = ScriptApp.WeekDay[key];
  if (!value) {
    throw new Error('resolveScriptAppWeekDay_：Config 的 SEND_WEEKDAY「' + weekdayName + '」不是合法的星期幾（例如 MONDAY）。');
  }
  return value;
}

/**
 * 用途：安裝每週自動寄送觸發器。**先刪除全部既有的同名觸發器，再建立
 *   一個新的**——避免連續安裝兩次變成寄兩封（見
 *   docs/幹事操作說明.md）。
 *
 *   R-059：星期一寄送與每日自動建立季度兩個觸發器都加 `.nearMinute(minute)`（Config `SEND_MINUTE`，
 *   Apps Script 的誤差是前後 15 分鐘）。`SEND_MINUTE` 不是 0 至 59 的整數時用 0，並在回傳值講明
 *   （`minuteValid:false`），不靜靜當作沒事。部署之後要重新安裝才會生效。
 * Args: （無）
 * Returns:
 *   {{weekday:string, hour:number, minute:number, minuteValid:boolean, removedCount:number,
 *     dailyHour:number, syncMinutes:number, syncValid:boolean}}
 *     `minute` 是實際用於 `nearMinute()` 的分鐘（大約，前後 15 分鐘）。
 * Raises:
 *   Error 如果 Config 的 `SEND_WEEKDAY` 不是合法的星期幾。
 */
function installWeeklySendTrigger_() {
  // 獨立審查 A-15：先核對全部設定，最後才移除舊觸發器——設定寫錯時，原有的觸發器一個都不可以少。
  var weekdayName = getConfig_(CONFIG_KEYS.SEND_WEEKDAY, 'MONDAY');
  var hour = normalizeInt_(getConfig_(CONFIG_KEYS.SEND_HOUR, '6'));
  var minuteRaw = null;
  try {
    minuteRaw = normalizeInt_(getConfig_(CONFIG_KEYS.SEND_MINUTE, '0'));
  } catch (minuteErr) {
    minuteRaw = null;                                    // 不是整數：下面當作不合法，改用 0 並講明。
  }
  var minuteValid = minuteRaw !== null && isFinite(minuteRaw) && minuteRaw >= 0 && minuteRaw <= 59;
  var minute = minuteValid ? minuteRaw : 0;
  var weekDayEnum = resolveScriptAppWeekDay_(weekdayName);
  if (hour === null || !(hour >= 0 && hour <= 23)) {
    throw new Error('Config 的 SEND_HOUR 不是 0 至 23 的整數，沒有改動任何觸發器。');
  }
  var sync = parseContentAutoSyncMinutes_(getConfig_(CONFIG_KEYS.CONTENT_AUTO_SYNC_MINUTES, '30'));
  var removedCount = removeAllSendTriggers_();

  ScriptApp.newTrigger('weeklyBulletinSendTrigger_')
    .timeBased()
    .onWeekDay(weekDayEnum)
    .atHour(hour)
    .nearMinute(minute)
    .create();

  // v3：每日自動建立季度（職事表有新季度的版本時建立週報與內容表）。排在寄送之前一小時，
  //    星期一的草稿預覽寄出之前，新季度已經建好。
  var dailyHour = (hour + 23) % 24;
  ScriptApp.newTrigger('dailyQuarterAutoCreateTrigger_')
    .timeBased()
    .everyDays(1)
    .atHour(dailyHour)
    .nearMinute(minute)
    .create();

  // 2026-10-30：內容表有改動就每 N 分鐘自動匯入（src/ContentAutoSync.gs）。0＝不安裝；不是允許的值也不安裝，
  //    並在結果講明（不可以靜靜當作關掉）。
  if (sync.minutes > 0) {
    var syncBuilder = ScriptApp.newTrigger('contentAutoSyncTrigger_').timeBased();
    if (sync.minutes === 60) syncBuilder.everyHours(1); else syncBuilder.everyMinutes(sync.minutes);
    syncBuilder.create();
  }

  return {
    weekday: weekdayName, hour: hour, minute: minute, minuteValid: minuteValid, removedCount: removedCount, dailyHour: dailyHour,
    syncMinutes: sync.minutes, syncValid: sync.valid
  };
}

/**
 * 用途：選單項目「安裝自動寄送觸發器」的處理函式。
 * Args: （無）
 * Returns:
 *   {void}
 */
function menuInstallSendTrigger_() {
  var ui = SpreadsheetApp.getUi();
  try {
    var result = installWeeklySendTrigger_();
    var weekdayLabel = WEEKDAY_LABELS_[String(result.weekday).toUpperCase()] || result.weekday;
    ui.alert(
      '安裝自動寄送觸發器',
      [
        '已安裝：每週' + weekdayLabel + '　約 ' + result.hour + ':' + pad2Trigger_(result.minute) + ' 執行一次（前後 15 分鐘）。',
        result.minuteValid ? '' : '⚠️ Config ' + CONFIG_KEYS.SEND_MINUTE + ' 不是 0 至 59 的整數，已改用 0。',
        '另外每日約 ' + result.dailyHour + ':' + pad2Trigger_(result.minute) + ' 檢查一次職事表有沒有新季度（有就自動建立該季週報與內容表），'
          + '並把內容表的家事報告、代禱事項、財政報告按主日日期與次序排好。',
        result.syncMinutes > 0
          ? '內容表有改動時，每 ' + result.syncMinutes + ' 分鐘自動匯入今日及之後的主日（預覽連結會隨之更新）。'
          : (result.syncValid
            ? '內容表自動同步：Config ' + CONFIG_KEYS.CONTENT_AUTO_SYNC_MINUTES + ' 是 0，沒有安裝。'
            : '⚠️ Config ' + CONFIG_KEYS.CONTENT_AUTO_SYNC_MINUTES + ' 不是 0、5、10、15、30 或 60，內容表自動同步沒有安裝。'),
        (result.removedCount > 0 ? '（先移除了 ' + result.removedCount + ' 個舊的同名觸發器，避免重複寄送。）' : ''),
        '',
        '⚠️ Apps Script 的時間觸發器不保證準時：實際執行時間在上面的時間前後 15 分鐘之內，',
        '請不要當成準時執行。'
      ].filter(function (line) { return line !== ''; }).join('\n'),
      ui.ButtonSet.OK
    );
  } catch (err) {
    logMenuError_('menuInstallSendTrigger_', err);
    ui.alert('安裝自動寄送觸發器失敗', enrichAuthError_(err), ui.ButtonSet.OK);
  }
}

/**
 * 用途：把個位數的分鐘數補成兩位字串，例如 `5` → `'05'`。
 * Args:
 *   n {number}
 * Returns:
 *   {string}
 */
function pad2Trigger_(n) {
  return (n < 10 ? '0' : '') + n;
}

/**
 * 用途：選單項目「移除自動寄送觸發器」的處理函式。
 * Args: （無）
 * Returns:
 *   {void}
 */
function menuRemoveSendTrigger_() {
  var ui = SpreadsheetApp.getUi();
  try {
    var removed = removeAllSendTriggers_();
    ui.alert('移除自動寄送觸發器', '已移除 ' + removed + ' 個觸發器。', ui.ButtonSet.OK);
  } catch (err) {
    logMenuError_('menuRemoveSendTrigger_', err);
    ui.alert('移除自動寄送觸發器失敗', enrichAuthError_(err), ui.ButtonSet.OK);
  }
}

/**
 * 用途：選單項目「查看觸發器狀態」的處理函式。唯讀。內容表 v2 起每一種觸發器一行，寫明預期
 *   與實際數目及狀態（預期清單見 src/TriggerInventory.gs）；清單以外的觸發器另列。
 * Args: （無）
 * Returns:
 *   {void}
 * Raises:
 *   （無）失敗時寫 `ErrorLog` 並用對話框顯示。
 */
function menuShowTriggerStatus_() {
  var ui = SpreadsheetApp.getUi();
  try {
    // 內容表 v2：每一行寫明預期數目與狀態（src/TriggerInventory.gs，與兩個檢測同一個來源）。
    var status = buildTriggerStatusLines_(inspectProjectTriggers_());
    ui.alert(status.title, status.lines.join('\n'), ui.ButtonSet.OK);
  } catch (err) {
    logMenuError_('menuShowTriggerStatus_', err);
    ui.alert('查看觸發器狀態失敗', enrichAuthError_(err), ui.ButtonSet.OK);
  }
}
