#!/usr/bin/env node
/**
 * tests/helpers/chatDrive.js
 *
 * AI 助手第一階段：假的雲端硬碟（進階服務 v3 的形狀），支援按查詢列出、建立、更新、匯出文字、共用。
 * 每一個檔案有擁有人、最後修改的人、建立和修改時間。找不到的檔案交給 makeWordEnv() 原來的假 Drive。
 * 讀 Google 文件的文字經假的 `UrlFetchApp`；`Drive.Files.export` 在真實環境用不到，所以一呼叫就失敗。
 */

'use strict';

const FOLDER = 'application/vnd.google-apps.folder';
const DOC = 'application/vnd.google-apps.document';

/**
 * Args:
 *   env {Object} `makeChatEnv()` 的結果；會換掉 `env.sandbox.Drive`。
 *   options {{account:string=, reply:function(string):Object=}=} `reply(檔案 ID)` 代替正常回覆：`{code, type, body}`，或者自己拋錯。
 * Returns:
 *   {{files:Object, addFile:function, exports:number, created:Object[], option:Object}}
 */
function installChatDrive(env, options) {
  const o = Object.assign({ account: 'tester@x.com', reply: null }, options || {});
  const files = {};
  const original = env.sandbox.Drive;
  const api = { files: files, created: [], updates: [], notified: [], option: o, exported: [] };
  let n = 0;

  function needShared(args, what) {
    if (!args || args.supportsAllDrives !== true) throw new Error(what + '：缺少 supportsAllDrives');
  }
  function make(f) {
    n++;
    const id = f.id || 'CHATFILE' + n;
    const now = new Date().toISOString();
    files[id] = Object.assign({
      id: id, name: '', mimeType: DOC, parents: ['root'], trashed: false, owner: o.account, editor: null, createdTime: now, modifiedTime: now, text: '', permissions: []
    }, f, { id: id });
    if (!files[id].editor) files[id].editor = files[id].owner;
    return files[id];
  }
  function view(f) {
    return {
      id: f.id, name: f.name, mimeType: f.mimeType, trashed: f.trashed, parents: f.parents.slice(), driveId: f.driveId, ownedByMe: f.owner === o.account,
      createdTime: f.createdTime, modifiedTime: f.modifiedTime, webViewLink: 'https://drive.example.invalid/' + f.id,
      owners: f.owner ? [{ emailAddress: f.owner }] : [], lastModifyingUser: f.editor ? { emailAddress: f.editor } : undefined,
      permissions: [{ id: 'owner', type: 'user', role: 'owner', emailAddress: f.owner }].concat(f.permissions.map(function (p) { return Object.assign({}, p); }))
    };
  }
  function matches(f, q) {
    if (/trashed = false/.test(q) && f.trashed) return false;
    const parent = /'([^']+)' in parents/.exec(q);
    if (parent && f.parents.indexOf(parent[1]) === -1) return false;
    if (/'me' in owners/.test(q) && f.owner !== o.account) return false;
    const name = /name = '([^']+)'/.exec(q);
    if (name && f.name !== name[1]) return false;
    const since = /createdTime > '([^']+)'/.exec(q);
    if (since && !(f.createdTime > since[1])) return false;
    if (/mimeType != 'application\/vnd\.google-apps\.folder'/.test(q) && f.mimeType === FOLDER) return false;
    const kinds = q.match(/mimeType = '([^']+)'/g);
    if (kinds && !kinds.some(function (k) { return k.indexOf("'" + f.mimeType + "'") !== -1; })) return false;
    return true;
  }

  env.sandbox.Drive = {
    Files: {
      get: function (id, args) {
        needShared(args, 'get');
        if (!files[id]) return original.Files.get(id, args);
        return view(files[id]);
      },
      list: function (args) {
        needShared(args, 'list');
        const q = String(args.q || '');
        const parent = /'([^']+)' in parents/.exec(q);
        if (parent && parent[1] !== 'root' && !files[parent[1]]) return original.Files.list(args);
        return { files: Object.keys(files).map(function (id) { return files[id]; }).filter(function (f) { return matches(f, q); }).map(view)
          .sort(function (a, b) { return a.createdTime < b.createdTime ? -1 : 1; }) };
      },
      create: function (resource, blob, args) {
        needShared(args, 'create');
        const f = make({ name: resource['name'], mimeType: resource.mimeType, parents: resource.parents || ['root'] });
        api.created.push(f);
        return { id: f.id };
      },
      update: function (resource, id, blob, args) {
        needShared(args, 'update');
        if (!files[id]) return original.Files.update(resource, id, blob, args);
        if (o.updateFails) throw new Error('假的更新失敗');
        if (resource && resource.trashed === true) { files[id].trashed = true; return { id: id }; }
        files[id].text = blob.getDataAsString();
        files[id].modifiedTime = new Date().toISOString();
        api.updates.push(id);
        return { id: id };
      },
      export: function (id, mime, args) {
        needShared(args, 'export');
        throw new Error('真實環境不可以用 Drive.Files.export');
      }
    },
    Permissions: {
      create: function (p, id, args) {
        needShared(args, 'permissions.create');
        if (args.sendNotificationEmail !== false) api.notified.push(p.emailAddress);
        n++;
        files[id].permissions.push({ id: 'P' + n, type: p.type, role: p.role, emailAddress: p.emailAddress });
      },
      remove: function (id, pid, args) {
        needShared(args, 'permissions.remove');
        if (o.removeFails) throw new Error('假的移除失敗');
        files[id].permissions = files[id].permissions.filter(function (p) { return p.id !== pid; });
      }
    }
  };
  env.sandbox.UrlFetchApp = {
    fetch: function (url, args) {
      const m = /^https:\/\/docs\.google\.com\/document\/d\/([A-Za-z0-9_-]+)\/export\?format=txt$/.exec(url);
      if (!m) throw new Error('不可以連接其他網址');
      if (!args || !args.headers || args.headers.Authorization !== 'Bearer 假的授權' || args.muteHttpExceptions !== true) throw new Error('請求的設定不正確');
      const f = files[m[1]];
      const r = o.reply ? o.reply(m[1]) : (f ? { code: 200, body: '\ufeff' + f.text } : { code: 404, type: 'text/html', body: '<html>' });
      api.exported.push(m[1]);
      return {
        getResponseCode: function () { return r.code; },
        getBlob: function () {
          return {
            getContentType: function () { return r.type || 'text/plain'; },
            getDataAsString: function (charset) { if (charset !== 'UTF-8') throw new Error('要用 UTF-8 解碼'); return r.body; }
          };
        }
      };
    },
    getRequest: function () { return {}; }
  };
  if (!env.sandbox.ScriptApp) env.sandbox.ScriptApp = {};
  env.sandbox.ScriptApp.getOAuthToken = function () { return '假的授權'; };
  api.addFile = make;
  return api;
}

module.exports = { installChatDrive, FOLDER, DOC };
