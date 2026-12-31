#!/usr/bin/env node
/**
 * tests/helpers/chatEnv.js
 *
 * AI 助手第一階段共用的測試環境：makeWordEnv()（假試算表、假職事表、假 Drive、假範本、假寄信）加假的 Script Property。
 * 全部是假資料。
 */

'use strict';

const { makeWordEnv } = require('./wordEnv');

const D1 = '2027-11-07';
const D2 = '2027-11-14';
const D3 = '2027-11-21';
const D4 = '2027-11-28';
const EDITOR = 'tester@x.com';

function plain(v) { return JSON.parse(JSON.stringify(v)); }

function makeProps() {
  const store = {};
  return {
    store: store,
    service: {
      getScriptProperties: function () {
        return {
          getProperty: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
          setProperty: function (k, v) { store[k] = String(v); },
          deleteProperty: function (k) { delete store[k]; }
        };
      }
    }
  };
}

/**
 * Args:
 *   o {{config:Object=, weekRows:Object[]=, user:string=}=} `user` 是登入者（預設部署者）。
 */
function makeChatEnv(o) {
  const opts = o || {};
  const env = makeWordEnv({
    config: Object.assign({ DRY_RUN: 'FALSE', WEBAPP_SIMULATED_TODAY: '2027-11-10', WEBAPP_ALLOWED_EMAILS: 'editor@x.com' }, opts.config || {}),
    weekRows: opts.weekRows || [D1, D2, D3, D4].map(function (iso, i) {
      return { SERVICE_DATE: iso, QUARTER_ID: '2027T4', WEEK_OF_MONTH: i + 1, STATUS: 'DRAFT', HYMN_PRAISE: '詩歌甲', SERMON_TITLE: '講題' + (i + 1) };
    })
  });
  const props = makeProps();
  env.sandbox.PropertiesService = props.service;
  if (!env.sandbox.SpreadsheetApp.flush) env.sandbox.SpreadsheetApp.flush = function () {};
  let user = opts.user || EDITOR;
  env.sandbox.Session = {
    getScriptTimeZone: function () { return 'Pacific/Auckland'; },
    getActiveUser: function () { return { getEmail: function () { return user; } }; },
    getEffectiveUser: function () { return { getEmail: function () { return EDITOR; } }; }
  };
  env.setUser = function (email) { user = email; };
  env.props = props.store;
  env.rows = function (sheet) { return env.sandbox.readSheet_(sheet); };
  env.week = function (iso) { return env.sandbox.findBulletinWeekRow_(env.sandbox.readSheet_('BulletinWeeks'), iso); };
  env.log = function () { return plain(env.sandbox.readChatLog_()); };
  env.setConfig = function (key, value) { env.sandbox.setConfig_(key, value, '測試'); env.sandbox.clearConfigCache_(); };
  /** 經真正的 api 核對再執行。 */
  env.run = function (text) {
    const checked = env.sandbox.apiCheckChatCommand(text);
    if (!checked.ok) return plain(checked);
    return plain(env.sandbox.apiRunChatCommand(text, checked.data.fingerprint));
  };
  env.check = function (text) { return plain(env.sandbox.apiCheckChatCommand(text)); };
  return env;
}

/** 組一批指令。`reply`＝提交人看過全部改動之後的回覆，預設「確定」；`null`＝沒有寫這一項。 */
function cmd(id, iso, rows, reply) {
  return ['#指令｜' + id + '｜' + iso + '｜操作者=某同工' + (reply === null ? '' : '｜他的回覆=' + (reply || '確定'))].concat(rows.map(function (r, i) { return (i + 1) + '｜' + r; }),
    ['#完｜' + id + '｜最後編號 ' + rows.length]).join('\n');
}

function makeRunner() {
  const r = { pass: 0, fail: 0 };
  r.test = function (name, fn) {
    try { fn(); r.pass++; console.log('  ✓ ' + name); } catch (err) {
      r.fail++;
      console.log('  ✗ ' + name);
      console.log('    ' + (err && err.stack ? err.stack.split('\n').slice(0, 8).join('\n    ') : err));
    }
  };
  r.done = function () {
    console.log('\n通過 ' + r.pass + ' 項，失敗 ' + r.fail + ' 項。');
    process.exit(r.fail === 0 ? 0 : 1);
  };
  return r;
}

module.exports = { makeChatEnv, cmd, plain, makeRunner, D1, D2, D3, D4, EDITOR };
