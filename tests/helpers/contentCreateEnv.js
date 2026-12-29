#!/usr/bin/env node
/**
 * tests/helpers/contentCreateEnv.js
 *
 * 可以經真正入口**建立**內容表的測試環境（`SpreadsheetApp.create()`、`DriveApp` 搬檔設權限）。
 * 原本寫在 tests/contentsheet.test.js 裏面，獨立審查 C-04 的測試也要用，所以抽成共用工具。
 */

'use strict';

const { loadAllSrcFilesInOrder } = require('./loadGas');
const { makeFakeSheet, makeFakeSpreadsheet } = require('./fakeSpreadsheet');

const FAKE_ROSTER_ID = 'FAKE_ROSTER_ID_FOR_CONTENT_SHEET_TESTS';
const FAKE_FOLDER_ID = 'FAKE_CONTENT_FOLDER';
const QUARTER_ID = '2027T4';
const SERVICE_DATES = ['2027-11-07', '2027-11-14', '2027-11-21', '2027-11-28', '2027-12-05'];

// =====================================================================
// 假替身：一個「另一個試算表」要用到嘅全部 Sheets API
// =====================================================================

/**
 * 造一張功能齊備嘅假分頁：除咗值，仲要記低格式、下拉、註解、欄寬、
 * 換行——測試就係要驗證呢啲嘢有冇真係套落去。
 */
function makeRichSheet(name) {
  const data = [];
  const numberFormats = {};   // 'r,c' → format
  const validations = {};     // 'r,c' → validation
  const notes = {};           // 'r,c' → note
  const wraps = {};           // 'r,c' → boolean
  const columnWidths = {};
  let frozenRows = 0;
  let frozenColumns = 0;
  const hiddenColumns = {};
  // 內容表 v2 Commit 1：真的新分頁有 26 欄，超出就拋錯；可以隱藏、可以保護（移轉要用）。
  let maxColumns = 26;
  let hidden = false;
  const protections = [];

  function ensureCell(r, c) {
    while (data.length < r) data.push([]);
    const row = data[r - 1];
    while (row.length < c) row.push('');
  }

  const sheet = {
    __name: name,
    __data: data,
    __numberFormats: numberFormats,
    __validations: validations,
    __notes: notes,
    __wraps: wraps,
    __columnWidths: columnWidths,
    getName: function () { return sheet.__name; },
    setName: function (n) { sheet.__name = n; return sheet; },
    getLastRow: function () {
      for (let r = data.length; r >= 1; r--) {
        const row = data[r - 1] || [];
        if (row.some(function (v) { return v !== '' && v !== null && v !== undefined; })) return r;
      }
      return 0;
    },
    getLastColumn: function () {
      let max = 0;
      data.forEach(function (row) {
        for (let c = row.length; c >= 1; c--) {
          if (row[c - 1] !== '' && row[c - 1] !== null && row[c - 1] !== undefined) { max = Math.max(max, c); break; }
        }
      });
      return max;
    },
    getMaxRows: function () { return Math.max(data.length, 1000); },
    getMaxColumns: function () { return maxColumns; },
    insertColumnsAfter: function (afterCol, howMany) { maxColumns += Number(howMany) || 0; return sheet; },
    getFrozenRows: function () { return frozenRows; },
    setFrozenRows: function (n) { frozenRows = n; return sheet; },
    getFrozenColumns: function () { return frozenColumns; },
    setFrozenColumns: function (n) { frozenColumns = n; return sheet; },
    // 2026-10-30：崇拜人數日子橫放，機器鍵欄（B）隱藏。
    hideColumns: function (col, n) { for (let i = 0; i < (n || 1); i++) hiddenColumns[col + i] = true; return sheet; },
    isColumnHiddenByUser: function (col) { return hiddenColumns[col] === true; },
    setColumnWidth: function (col, width) { columnWidths[col] = width; return sheet; },
    getColumnWidth: function (col) { return columnWidths[col] || 100; },
    hideSheet: function () { hidden = true; return sheet; },
    showSheet: function () { hidden = false; return sheet; },
    isSheetHidden: function () { return hidden; },
    __protections: protections,
    // v4（2026-10-30）：getProtections() 回 Protection 物件（與真的一樣），記錄在 __protections。
    getProtections: function () { return protections.map(function (record) { return record.handle; }); },
    protect: function () {
      const record = { description: '', warningOnly: false, unprotected: [], domainEdit: true };
      protections.push(record);
      const p = {
        setDescription: function (d) { record.description = d; return p; },
        getDescription: function () { return record.description; },
        setWarningOnly: function (b) { record.warningOnly = b === true; return p; },
        isWarningOnly: function () { return record.warningOnly; },
        getEditors: function () { return []; },
        removeEditors: function () { return p; },
        addEditors: function () { return p; },
        addEditor: function () { return p; },
        canDomainEdit: function () { return record.domainEdit; },
        setDomainEdit: function (b) { record.domainEdit = b === true; return p; },
        setUnprotectedRanges: function (ranges) { record.unprotected = (ranges || []).slice(); return p; },
        canEdit: function () { return true; },
        remove: function () { const i = protections.indexOf(record); if (i !== -1) protections.splice(i, 1); }
      };
      record.handle = p;
      return p;
    },
    getRange: function (r, c, numRows, numCols) {
      numRows = numRows || 1;
      numCols = numCols || 1;
      if (c + numCols - 1 > maxColumns) {
        throw new Error('假替身：範圍超出分頁「' + sheet.__name + '」的欄數（要到第 ' + (c + numCols - 1)
          + ' 欄，分頁只有 ' + maxColumns + ' 欄）。');
      }
      const range = {
        getRow: function () { return r; },
        getColumn: function () { return c; },
        getNumRows: function () { return numRows; },
        getNumColumns: function () { return numCols; },
        // v4：按一欄排序（每晚排序用排名欄）。
        sort: function (spec) {
          const col = typeof spec === 'number' ? spec : spec.column;
          const idx = [];
          for (let i = 0; i < numRows; i++) idx.push(i);
          const keyOf = function (i) { const src = data[r - 1 + i]; return src ? src[col - 1] : ''; };
          idx.sort(function (a, b) {
            const ka = keyOf(a); const kb = keyOf(b);
            if (ka === kb) return a - b;
            if (ka === '' || ka === undefined) return 1;
            if (kb === '' || kb === undefined) return -1;
            return ka < kb ? -1 : 1;
          });
          const rows = idx.map(function (i) { return (data[r - 1 + i] || []).slice(); });
          rows.forEach(function (rowArr, i) {
            ensureCell(r + i, c + numCols - 1);
            for (let j = 0; j < numCols; j++) data[r - 1 + i][c - 1 + j] = rowArr[c - 1 + j] === undefined ? '' : rowArr[c - 1 + j];
          });
          return range;
        },
        getValues: function () {
          const out = [];
          for (let i = 0; i < numRows; i++) {
            const row = [];
            for (let j = 0; j < numCols; j++) {
              const src = data[r - 1 + i];
              row.push(src && src[c - 1 + j] !== undefined ? src[c - 1 + j] : '');
            }
            out.push(row);
          }
          return out;
        },
        setValues: function (values) {
          for (let i = 0; i < values.length; i++) {
            for (let j = 0; j < values[i].length; j++) {
              ensureCell(r + i, c + j);
              data[r + i - 1][c + j - 1] = values[i][j];
            }
          }
          return range;
        },
        getValue: function () {
          const src = data[r - 1];
          return src && src[c - 1] !== undefined ? src[c - 1] : '';
        },
        setValue: function (v) { ensureCell(r, c); data[r - 1][c - 1] = v; return range; },
        clearContent: function () {
          for (let i = 0; i < numRows; i++) {
            const src = data[r - 1 + i];
            if (src) for (let j = 0; j < numCols; j++) src[c - 1 + j] = '';
          }
          return range;
        },
        setNumberFormat: function (f) {
          for (let i = 0; i < numRows; i++) for (let j = 0; j < numCols; j++) numberFormats[(r + i) + ',' + (c + j)] = f;
          return range;
        },
        setDataValidation: function (v) {
          for (let i = 0; i < numRows; i++) for (let j = 0; j < numCols; j++) validations[(r + i) + ',' + (c + j)] = v;
          return range;
        },
        clearDataValidations: function () {
          for (let i = 0; i < numRows; i++) for (let j = 0; j < numCols; j++) delete validations[(r + i) + ',' + (c + j)];
          return range;
        },
        setNote: function (t) { notes[r + ',' + c] = t; return range; },
        getNote: function () { return notes[r + ',' + c] || ''; },
        setWrap: function (b) {
          for (let i = 0; i < numRows; i++) for (let j = 0; j < numCols; j++) wraps[(r + i) + ',' + (c + j)] = b;
          return range;
        },
        setFontWeight: function () { return range; },
        setBackground: function () { return range; },
        setFontColor: function () { return range; },
        setFontSize: function () { return range; },
        merge: function () { return range; }
      };
      return range;
    }
  };
  return sheet;
}

/** 造一個假嘅「內容表」試算表（支援插入／刪除／排序分頁）。 */
function makeFakeContentSpreadsheet(id, url) {
  let sheets = [makeRichSheet('Sheet1')]; // 模擬 Google 建立時嗰張預設空白分頁
  let activeSheet = sheets[0];

  const ss = {
    __sheets: sheets,
    getId: function () { return id; },
    getUrl: function () { return url; },
    getName: function () { return '內容表'; },
    getSheetByName: function (name) {
      return sheets.filter(function (s) { return s.getName() === name; })[0] || null;
    },
    getSheets: function () { return sheets.slice(); },
    insertSheet: function (name) {
      const s = makeRichSheet(name);
      sheets.push(s);
      return s;
    },
    deleteSheet: function (sheet) {
      if (sheets.length <= 1) throw new Error('不可以刪走最後一張分頁');
      sheets = sheets.filter(function (s) { return s !== sheet; });
      ss.__sheets = sheets;
    },
    setActiveSheet: function (s) { activeSheet = s; return s; },
    moveActiveSheet: function (pos) {
      const idx = sheets.indexOf(activeSheet);
      if (idx === -1) return;
      sheets.splice(idx, 1);
      sheets.splice(Math.max(0, pos - 1), 0, activeSheet);
      ss.__sheets = sheets;
    },
    __tabNames: function () { return sheets.map(function (s) { return s.getName(); }); }
  };
  return ss;
}

/**
 * 造一個完整測試環境。
 * options：
 *   config          覆寫 Config
 *   weekRows        BulletinWeeks 資料（預設本季五個主日）
 *   serviceDates    職事表本季主日
 *   recipients      Recipients 資料
 *   contentSheets   ContentSheets 現有資料
 *   folderMissing   true → DriveApp.getFolderById 拋錯
 *   todayIso        「今日」（自動提前寄那幾條要用）
 */
function makeEnv(options) {
  const o = options || {};
  const todayIso = o.todayIso || '2027-11-01';
  const boot = loadAllSrcFilesInOrder(baseStubs(todayIso));

  const cfg = {};
  boot.DEFAULTS.forEach(function (d) { cfg[d.key] = d.value; });
  // 2026-11-02：舊測試的收件人不在預設寄送名單（Config EMAIL_ALLOWLIST）；寄送名單本身見 tests/mailguard.test.js。
  cfg.EMAIL_ALLOWLIST = '';
  cfg.ROSTER_SPREADSHEET_ID = FAKE_ROSTER_ID;
  cfg.CONTENT_SHEET_FOLDER_ID = FAKE_FOLDER_ID;
  cfg.CONTENT_SHEET_ADMIN_CONTACT = '幹事（測試用聯絡方法）';
  // ⚠️ 網域喺 DEFAULTS 係空字串（唔可以寫死真實網域），所以測試自己填一個
  // 假嘅——測試要驗證嘅係「有填就設 DOMAIN 權限」。
  cfg.CONTENT_SHEET_DOMAIN = 'example.invalid';
  // 2026-11-04：邀請信預設不寄（由職事表系統寄）；這裏測的是開了之後的寄法。預設不寄見 tests/emailtemplates1104.test.js。
  cfg.CONTENT_SHEET_INVITE_EMAIL_ENABLED = 'TRUE';
  Object.assign(cfg, o.config || {});

  function ownSheet(sheetId, rows) {
    const def = boot.COLUMNS[sheetId];
    return makeFakeSheet(def.headers, def.keys, rows || []);
  }

  const serviceDates = o.serviceDates || SERVICE_DATES;

  const ownSheets = {};
  Object.keys(boot.SHEETS).forEach(function (id) { ownSheets[boot.SHEETS[id]] = ownSheet(id, []); });
  ownSheets.Config = ownSheet('CONFIG', Object.keys(cfg).map(function (k) {
    return { KEY: k, VALUE: cfg[k], NOTE: '', EDITABLE: true };
  }));
  ownSheets.BulletinWeeks = ownSheet('BULLETIN_WEEKS', o.weekRows || serviceDates.map(function (iso, i) {
    return { SERVICE_DATE: iso, QUARTER_ID: QUARTER_ID, WEEK_OF_MONTH: (i % 4) + 1, STATUS: 'DRAFT' };
  }));
  ownSheets.ContentSheets = ownSheet('CONTENT_SHEETS', o.contentSheets || []);
  ownSheets.Recipients = ownSheet('RECIPIENTS', o.recipients || [
    { RECIPIENT_ID: 'R1', NAME: '假甲', EMAIL: 'cc@x.com', GROUP_NAME: 'CC', ACTIVE: true, EFFECTIVE_FROM: '', EFFECTIVE_TO: '', NOTES: '' },
    { RECIPIENT_ID: 'R2', NAME: '假乙', EMAIL: 'db@x.com', GROUP_NAME: 'DB', ACTIVE: true, EFFECTIVE_FROM: '', EFFECTIVE_TO: '', NOTES: '' }
  ]);

  function rosterSheet(defKey, rows) {
    const keys = Object.keys(boot.ROSTER_TABLE_DEFS_[defKey].columns).concat(Object.keys(boot.ROSTER_TABLE_DEFS_[defKey].optionalColumns || {}));
    return makeFakeSheet(keys, keys, rows || []);
  }

  const rosterSheets = {
    RosterAssignments: rosterSheet('ASSIGNMENTS', []),
    RosterVersions: rosterSheet('VERSIONS', [{ QuarterID: QUARTER_ID, VersionNo: 1 }]),
    Quarters: rosterSheet('QUARTERS', [{ QuarterID: QUARTER_ID, Stage: 'OFFICIAL_SENT' }]),
    ServiceDates: rosterSheet('SERVICE_DATES', serviceDates.map(function (iso, i) {
      return {
        ServiceDateID: 'SD' + (i + 1), QuarterID: QUARTER_ID, ServiceDate: iso,
        WeekIndex: i + 1, IsFirstSundayOfMonth: i === 0, ServiceType: '主日崇拜', SpecialID: ''
      };
    })),
    NameMapping: rosterSheet('NAME_MAPPING', []),
    Posts: rosterSheet('POSTS', [])
  };

  // ---- 內容表（另一個試算表）----
  const createdSpreadsheets = {};
  let createdCount = 0;
  const driveFiles = {};

  const FakeDriveApp = {
    Access: { DOMAIN: 'DOMAIN', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK' },
    Permission: { EDIT: 'EDIT', VIEW: 'VIEW' },
    getFileById: function (fileId) {
      if (!driveFiles[fileId]) driveFiles[fileId] = { movedTo: null, sharing: null };
      const rec = driveFiles[fileId];
      return {
        moveTo: function (folder) { rec.movedTo = folder.__id; return this; },
        setSharing: function (access, permission) { rec.sharing = { access: access, permission: permission }; return this; },
        getId: function () { return fileId; },
        // 獨立審查 C-04：openById() 仍然開得到垃圾桶內的檔案，要另外查。
        isTrashed: function () { return rec.trashed === true; }
      };
    },
    getFolderById: function (folderId) {
      if (o.folderMissing) throw new Error('假的：揾唔到資料夾 ' + folderId);
      return { __id: folderId, getId: function () { return folderId; } };
    }
  };

  const mail = { calls: [], sendEmail: function (m) { mail.calls.push(m); }, getRemainingDailyQuota: function () { return 1000; } };

  const uiPrompts = [];
  const uiAlerts = [];

  const FakeSpreadsheetApp = {
    getActiveSpreadsheet: function () { return makeFakeSpreadsheet(ownSheets); },
    openById: function (id) {
      if (id === FAKE_ROSTER_ID) return makeFakeSpreadsheet(rosterSheets);
      if (createdSpreadsheets[id]) return createdSpreadsheets[id];
      throw new Error('openById: 揾唔到 ' + id);
    },
    create: function (name) {
      createdCount++;
      const id = 'CONTENT_FILE_' + createdCount;
      const ss = makeFakeContentSpreadsheet(id, 'https://docs.google.com/spreadsheets/d/' + id + '/edit');
      ss.__name = name;
      ss.getName = function () { return name; };
      createdSpreadsheets[id] = ss;
      return ss;
    },
    newDataValidation: function () {
      const builder = {
        __values: null, __allowInvalid: true,
        requireValueInList: function (values) { builder.__values = values.slice(); return builder; },
        setAllowInvalid: function (b) { builder.__allowInvalid = b; return builder; },
        build: function () {
          return {
            __values: builder.__values,
            __allowInvalid: builder.__allowInvalid,
            getCriteriaValues: function () { return [builder.__values]; }
          };
        }
      };
      return builder;
    },
    ProtectionType: { SHEET: 'SHEET' },
    getUi: function () {
      return {
        createMenu: function () {
          const menu = {
            addItem: function () { return menu; }, addSeparator: function () { return menu; },
            addSubMenu: function () { return menu; }, addToUi: function () { return menu; }
          };
          return menu;
        },
        // 內容表 v2：「建立本季內容表」選單先預覽再問「是／否」；預設答「是」（o.uiConfirm 可以改）。
        alert: function (a, b, buttons) {
          uiAlerts.push({ title: a, body: b });
          return buttons === 'YES_NO' ? (o.uiConfirm === undefined ? 'YES' : o.uiConfirm) : 'OK';
        },
        prompt: function (title) {
          uiPrompts.push(title);
          return {
            getSelectedButton: function () { return o.uiButton === undefined ? 'OK' : o.uiButton; },
            getResponseText: function () { return o.uiText === undefined ? QUARTER_ID : o.uiText; }
          };
        },
        showModalDialog: function () {},
        ButtonSet: { OK: 'OK', OK_CANCEL: 'OK_CANCEL', YES_NO: 'YES_NO' },
        Button: { OK: 'OK', CANCEL: 'CANCEL', YES: 'YES', NO: 'NO' }
      };
    }
  };

  const sandbox = loadAllSrcFilesInOrder(Object.assign({}, baseStubs(todayIso), {
    SpreadsheetApp: FakeSpreadsheetApp,
    DriveApp: FakeDriveApp,
    MailApp: mail,
    ScriptApp: { getProjectTriggers: function () { return []; } }
  }));

  return {
    sandbox: sandbox, sheets: ownSheets, mail: mail,
    createdSpreadsheets: createdSpreadsheets, driveFiles: driveFiles,
    uiAlerts: uiAlerts, uiPrompts: uiPrompts,
    contentSpreadsheet: function () {
      const ids = Object.keys(createdSpreadsheets);
      return ids.length > 0 ? createdSpreadsheets[ids[ids.length - 1]] : null;
    }
  };
}

function baseStubs(todayIso) {
  return {
    Utilities: {
      formatDate: function (date, tz, pattern) {
        // 「今日」固定成測試指定嗰日，令自動提前寄嗰幾條測得準。
        if (String(pattern) === 'yyyy-MM-dd') return todayIso;
        const y = date.getFullYear();
        const mo = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${mo}-${d}`;
      }
    },
    Session: {
      getScriptTimeZone: function () { return 'Pacific/Auckland'; },
      getActiveUser: function () { return { getEmail: function () { return 'tester@x.com'; } }; },
      getEffectiveUser: function () { return { getEmail: function () { return 'tester@x.com'; } }; }
    },
    CacheService: {}, HtmlService: {}
  };
}

module.exports = {
  FAKE_ROSTER_ID: FAKE_ROSTER_ID,
  FAKE_FOLDER_ID: FAKE_FOLDER_ID,
  QUARTER_ID: QUARTER_ID,
  SERVICE_DATES: SERVICE_DATES,
  makeEnv: makeEnv,
  baseStubs: baseStubs,
  makeRichSheet: makeRichSheet,
  makeFakeContentSpreadsheet: makeFakeContentSpreadsheet
};
